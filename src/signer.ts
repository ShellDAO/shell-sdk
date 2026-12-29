/**
 * ShellSigner and SignerAdapter — the signing layer for Shell Chain transactions.
 *
 * `SignerAdapter` is a minimal interface for plugging in any PQ signing
 * implementation. Concrete adapters live in `adapters.ts`.
 *
 * `ShellSigner` wraps an adapter and adds address derivation, transaction
 * building, and Shell-specific helpers.
 *
 * @module signer
 */
import { hexToBytes } from "viem";

import { deriveShellAddressFromPublicKey, normalizeShellAddress } from "./address.js";
import {
  buildSignature,
  buildSignedTransaction,
  hashBatchTransaction,
  hashTransaction,
  type BuildSignedTransactionOptions,
} from "./transactions.js";
import type { SignedShellTransaction, SignatureTypeName } from "./types.js";

/**
 * Maps each {@link SignatureTypeName} to its numeric algorithm ID used in
 * address derivation and on-chain records.
 *
 * - `"Dilithium3"` → `0` (Round 3 Dilithium, legacy compat)
 * - `"ML-DSA-65"` / `"MlDsa65"` → `1` (FIPS 204 ML-DSA-65, canonical)
 * - `"SphincsSha2256f"` → `2`
 */
export const SIGNATURE_TYPE_IDS: Record<SignatureTypeName, number> = {
  "ML-DSA-65": 1,
  Dilithium3: 0,
  MlDsa65: 1,
  SphincsSha2256f: 2,
};

/**
 * Maps the `key_type` strings found in Shell keystore files to their
 * corresponding {@link SignatureTypeName}.
 *
 * Keys are lowercase; matching is done after calling `.toLowerCase()`.
 */
export const KEY_TYPE_TO_SIGNATURE_TYPE: Record<string, SignatureTypeName> = {
  "ml-dsa-65": "ML-DSA-65",
  mldsa65: "ML-DSA-65",
  dilithium3: "Dilithium3",
  "sphincs-sha2-256f": "SphincsSha2256f",
};

export function canonicalSignatureType(signatureType: SignatureTypeName): SignatureTypeName {
  return signatureType === "MlDsa65" ? "ML-DSA-65" : signatureType;
}

/**
 * Minimal interface that any post-quantum signing implementation must satisfy
 * to be used with {@link ShellSigner}.
 *
 * @example
 * ```typescript
 * import type { SignerAdapter } from "shell-sdk";
 *
 * export function createAdapter(publicKey: Uint8Array, sign: SignerAdapter["sign"]): SignerAdapter {
 *   return { getPublicKey: () => publicKey.slice(), sign };
 * }
 * ```
 */
export interface SignerAdapter {
  /**
   * Sign a raw message (the transaction hash bytes) and return the signature.
   *
   * @param message - The bytes to sign (typically a Shell signing hash).
   * @returns The raw signature bytes.
   */
  sign(message: Uint8Array): Promise<Uint8Array>;

  /** Return the raw public key bytes for this signer. */
  getPublicKey(): Uint8Array;

  /** Zero in-memory secret material when the signer is no longer needed. */
  dispose?(): void;
}

/**
 * High-level Shell Chain signer.
 *
 * Wraps a {@link SignerAdapter} and provides address derivation, signing, and
 * transaction assembly for Shell Chain.
 *
 * @example
 * ```typescript
 * import { MlDsa65Adapter } from "shell-sdk/adapters";
 * import { ShellSigner } from "shell-sdk/signer";
 *
 * const signer = new ShellSigner("ML-DSA-65", MlDsa65Adapter.generate());
 * try {
 *   console.log(signer.getAddress());
 * } finally {
 *   signer.dispose();
 * }
 * ```
 */
export class ShellSigner {
  /** The signature algorithm this signer uses. */
  readonly signatureType: SignatureTypeName;
  /** The underlying adapter that performs the actual cryptographic operations. */
  readonly adapter: SignerAdapter;
  private disposed = false;
  private readonly accountAddress?: string;

  /**
   * @param signatureType - The PQ algorithm name.
   * @param adapter - An adapter providing `sign` and `getPublicKey`.
   * @param accountAddress - Existing account address after key rotation. The node
   * still verifies that this key is authorized for the account. Omit for a new account.
   */
  constructor(signatureType: SignatureTypeName, adapter: SignerAdapter, accountAddress?: string) {
    this.signatureType = canonicalSignatureType(signatureType);
    this.adapter = adapter;
    this.accountAddress = accountAddress === undefined ? undefined : normalizeShellAddress(accountAddress);
  }

  /**
   * Numeric algorithm ID for this signer's signature type.
   *
   * Used in address derivation and in `rotateKey` calldata.
   */
  get algorithmId(): number {
    return SIGNATURE_TYPE_IDS[this.signatureType];
  }

  /** Return the raw public key bytes from the underlying adapter. */
  getPublicKey(): Uint8Array {
    return this.adapter.getPublicKey();
  }

  /** Zero in-memory secret material held by the underlying adapter. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.adapter.dispose?.();
  }

  /**
   * Return the existing account address, or derive a new account address from
   * the public key and algorithm ID when no account address was supplied.
   */
  getAddress(): string {
    return this.accountAddress ?? deriveShellAddressFromPublicKey(this.getPublicKey(), this.algorithmId);
  }

  /**
   * Sign a raw byte message with the underlying adapter.
   *
   * @param message - Bytes to sign (e.g. RLP-encoded transaction hash).
   * @returns Raw signature bytes.
   */
  async sign(message: Uint8Array): Promise<Uint8Array> {
    if (this.disposed) {
      throw new Error("signer has been disposed");
    }
    return this.adapter.sign(message);
  }

  /**
   * Sign a transaction hash and assemble a complete {@link SignedShellTransaction}.
   *
   * @param options.tx - The unsigned `ShellTransactionRequest` to embed.
   * @param options.txHash - Optional precomputed Shell signing hash. When omitted,
   *   the SDK derives the correct BLAKE3 transaction or AA bundle hash automatically.
   * @param options.includePublicKey - When `true`, embeds `sender_pubkey` in the
   *   result. Required for accounts that have not yet appeared on-chain.
   * @returns A fully-signed transaction ready for {@link ShellProvider.sendTransaction}.
   *
   * @example
   * ```typescript
   * import type { ShellSigner, ShellTransactionRequest } from "shell-sdk";
   *
   * export function signTransfer(signer: ShellSigner, tx: ShellTransactionRequest) {
   *   // Omit txHash so the signer computes the Shell signing hash.
   *   return signer.buildSignedTransaction({ tx, includePublicKey: true });
   * }
   * ```
   */
  async buildSignedTransaction(
    options: Omit<BuildSignedTransactionOptions, "from" | "signature" | "signatureType"> & {
      txHash?: Uint8Array;
      includePublicKey?: boolean;
      aaBundle?: import("./types.js").AaBundle;
    },
  ): Promise<SignedShellTransaction> {
    if (options.tx.tx_type === 0x7e && !options.aaBundle) {
      throw new Error("aaBundle is required when signing AA bundle transactions");
    }

    const txHash = options.txHash
      ?? (options.aaBundle
        ? hashBatchTransaction(options.tx, options.aaBundle, this.signatureType)
        : hashTransaction(options.tx, this.signatureType));
    const signature = await this.sign(txHash);

    return buildSignedTransaction({
      from: normalizeShellAddress(this.getAddress()),
      tx: options.tx,
      signature,
      signatureType: this.signatureType,
      senderPubkey: options.includePublicKey ? this.getPublicKey() : undefined,
      aaBundle: options.aaBundle,
    });
  }
}

/**
 * Convert a keystore `key_type` string to a {@link SignatureTypeName}.
 *
 * Matching is case-insensitive and ignores leading/trailing whitespace.
 *
 * @param keyType - The `key_type` field from a Shell keystore file (e.g. `"mldsa65"`).
 * @returns The corresponding `SignatureTypeName`.
 * @throws {Error} If the key type is not recognised.
 *
 * @example
 * ```typescript
 * import { signatureTypeFromKeyType } from "shell-sdk/signer";
 *
 * signatureTypeFromKeyType("mldsa65");          // "ML-DSA-65"
 * signatureTypeFromKeyType("sphincs-sha2-256f"); // "SphincsSha2256f"
 * ```
 */
export function signatureTypeFromKeyType(keyType: string): SignatureTypeName {
  const normalized = keyType.trim().toLowerCase();
  const value = KEY_TYPE_TO_SIGNATURE_TYPE[normalized];
  if (!value) {
    throw new Error(`unsupported key type: ${keyType}`);
  }
  return value;
}

/**
 * Convert a hex-encoded public key string to a `Uint8Array`.
 *
 * Accepts both `0x`-prefixed and bare hex strings.
 *
 * @param publicKeyHex - Hex-encoded public key (with or without `0x` prefix).
 * @returns The decoded public key bytes.
 *
 * @example
 * ```typescript
 * import { publicKeyFromHex } from "shell-sdk/signer";
 *
 * // Both inputs decode to the same three example bytes.
 * const prefixed = publicKeyFromHex("0xabcdef");
 * const unprefixed = publicKeyFromHex("abcdef");
 * ```
 */
export function publicKeyFromHex(publicKeyHex: string): Uint8Array {
  return hexToBytes(`0x${publicKeyHex.replace(/^0x/i, "")}`);
}

/**
 * Build a {@link ShellSignature} object from raw signature bytes.
 *
 * A thin wrapper around {@link buildSignature} from `transactions.ts`.
 *
 * @param signatureType - The algorithm that produced the signature.
 * @param signature - Raw signature bytes.
 * @returns A `ShellSignature` with `sig_type` and `data` fields.
 */
export function buildShellSignature(signatureType: SignatureTypeName, signature: Uint8Array) {
  return buildSignature(signatureType, signature);
}
