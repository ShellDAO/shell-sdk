/**
 * Transaction builders for Shell Chain.
 *
 * Provides typed helpers for constructing `ShellTransactionRequest` objects
 * for common operations: token transfers, system contract calls, key rotation,
 * custom validation code management, and AA batch/sponsored transactions.
 *
 * @module transactions
 */
import { blake3 } from "@noble/hashes/blake3";
import { bytesToHex, toRlp, hexToBytes } from "viem";

import type {
  AaBundle,
  AaInnerCall,
  AddressLike,
  HexString,
  HexQuantity,
  SessionAuth,
  ShellSignature,
  ShellTransactionRequest,
  SignedShellTransaction,
  SignatureTypeName,
} from "./types.js";
import {
  AA_BUNDLE_TX_TYPE,
  AA_MAX_INNER_CALLS,
  AA_MAX_PAYMASTER_CONTEXT,
  AA_SESSION_KEY_GAS_SURCHARGE,
} from "./types.js";
import { MAX_SESSION_SIGNATURE_BYTES, validateSessionAuthShape } from "./session.js";
export { AA_BUNDLE_TX_TYPE, AA_MAX_INNER_CALLS };

// Domain separator for batch (AA bundle) signing hash (matches node PQTX_BUNDLE_V1\0\0).
const BATCH_SIGNING_HASH_DOMAIN = new Uint8Array([
  0x50, 0x51, 0x54, 0x58, 0x5f, 0x42, 0x55, 0x4e,
  0x44, 0x4c, 0x45, 0x5f, 0x56, 0x31, 0x00, 0x00,
]); // b"PQTX_BUNDLE_V1\0\0"

// Domain separator for paymaster signing hash (matches node PQTX_PAYMASTER_V).
const PAYMASTER_SIGNING_HASH_DOMAIN = new Uint8Array([
  0x50, 0x51, 0x54, 0x58, 0x5f, 0x50, 0x41, 0x59,
  0x4d, 0x41, 0x53, 0x54, 0x45, 0x52, 0x5f, 0x56,
]); // b"PQTX_PAYMASTER_V"

const SIGNATURE_TYPE_IDS: Record<SignatureTypeName, number> = {
  "ML-DSA-65": 1,
  Dilithium3: 0,
  MlDsa65: 1,
  SphincsSha2256f: 2,
};
import {
  accountManagerAddress,
  encodeClearValidationCodeCalldata,
  encodeRotateKeyCalldata,
  encodeSetValidationCodeCalldata,
} from "./system-contracts.js";
import { shellAddressToBytes } from "./address.js";
import { validateAddress, validateNonNegativeBigInt, validateNonNegativeInteger } from "./validation.js";

/** Default transaction type: `2` (Shell PQTx format with EIP-1559 fee fields). */
export const DEFAULT_TX_TYPE = 2;

/** Default gas limit for simple SHELL token transfers (`21_000`). */
export const DEFAULT_TRANSFER_GAS_LIMIT = 21_000;

/** Default gas limit for system contract calls (`100_000`). */
export const DEFAULT_SYSTEM_GAS_LIMIT = 100_000;

/** Default EIP-1559 max fee per gas: `1_000_000_000` wei (1 Gwei). */
export const DEFAULT_MAX_FEE_PER_GAS = 1_000_000_000;

/** Default EIP-1559 priority fee (tip) per gas: `100_000_000` wei (0.1 Gwei). */
export const DEFAULT_MAX_PRIORITY_FEE_PER_GAS = 100_000_000;

/** Options accepted by {@link buildTransaction}. */
export interface BuildTransactionOptions {
  /** EIP-155 chain ID (Shell Chain). Default devnet = 1337. */
  chainId: number;
  /** Sender account nonce. */
  nonce: number;
  /** Recipient address, or `null` for contract deployment. */
  to: AddressLike | null;
  /** Transfer value in wei. Defaults to `0n`. */
  value?: bigint;
  /** ABI-encoded calldata. Defaults to `"0x"`. */
  data?: HexString;
  /** Gas limit. Defaults to {@link DEFAULT_TRANSFER_GAS_LIMIT}. */
  gasLimit?: number;
  /** EIP-1559 max fee per gas in wei. Defaults to {@link DEFAULT_MAX_FEE_PER_GAS}. */
  maxFeePerGas?: number;
  /** EIP-1559 priority fee in wei. Defaults to {@link DEFAULT_MAX_PRIORITY_FEE_PER_GAS}. */
  maxPriorityFeePerGas?: number;
  /** Transaction type. Defaults to {@link DEFAULT_TX_TYPE}. */
  txType?: number;
  /** Optional EIP-2930 access list. */
  accessList?: ShellTransactionRequest["access_list"];
  /** EIP-4844 max fee per blob gas. */
  maxFeePerBlobGas?: number | null;
  /** EIP-4844 blob versioned hashes. */
  blobVersionedHashes?: HexString[] | null;
}

/** Options accepted by {@link buildSignedTransaction}. */
export interface BuildSignedTransactionOptions {
  /** Sender address (0x… hex form). */
  from: AddressLike;
  /** The unsigned transaction payload. */
  tx: ShellTransactionRequest;
  /** Raw signature bytes. */
  signature: Uint8Array | number[];
  /** Algorithm that produced the signature. */
  signatureType: SignatureTypeName;
  /** Optional public key bytes to embed as `sender_pubkey`. */
  senderPubkey?: Uint8Array | number[];
  /** AA bundle to attach when `tx.tx_type === AA_BUNDLE_TX_TYPE`. */
  aaBundle?: AaBundle;
  /** @deprecated Use {@link aaBundle} (typo alias kept for backward compatibility). */
  aaBbundle?: AaBundle;
}

function toByteArray(bytes: Uint8Array | number[]): number[] {
  return Array.from(bytes);
}

function toHexData(data?: HexString): HexString {
  return data ?? "0x";
}

function toRlpUint(value: number | bigint | string): HexString {
  const numeric = typeof value === "string" ? BigInt(value) : BigInt(value);
  if (numeric === 0n) {
    return "0x";
  }
  return `0x${numeric.toString(16)}`;
}

function signatureTypeToId(signatureType: SignatureTypeName | number): number {
  if (typeof signatureType === "number") {
    if (!Number.isSafeInteger(signatureType) || signatureType < 0 || signatureType > 255) {
      throw new RangeError(`signatureType id must be a byte, got: ${signatureType}`);
    }
    return signatureType;
  }

  const id = SIGNATURE_TYPE_IDS[signatureType];
  if (id == null) {
    throw new Error(`unsupported signature type: ${signatureType}`);
  }
  return id;
}

function encodeU64Be(value: number | bigint | string, fieldName: string): Uint8Array {
  const numeric = typeof value === "string" ? BigInt(value) : BigInt(value);
  if (numeric < 0n || numeric > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`${fieldName} must fit in u64, got: ${value}`);
  }

  const bytes = new Uint8Array(8);
  let remaining = numeric;
  for (let index = 7; index >= 0; index -= 1) {
    bytes[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

function encodeU256Be(value: number | bigint | string, fieldName: string): Uint8Array {
  const numeric = typeof value === "string" ? BigInt(value) : BigInt(value);
  if (numeric < 0n || numeric > ((1n << 256n) - 1n)) {
    throw new RangeError(`${fieldName} must fit in u256, got: ${value}`);
  }

  const bytes = new Uint8Array(32);
  let remaining = numeric;
  for (let index = 31; index >= 0; index -= 1) {
    bytes[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    combined.set(part, offset);
    offset += part.length;
  }
  return combined;
}

function toRlpAccessList(
  accessList?: ShellTransactionRequest["access_list"] | null,
): Array<[HexString, HexString[]]> {
  if (!accessList || accessList.length === 0) {
    return [];
  }

  return accessList.map((item) => [
    bytesToHex(shellAddressToBytes(item.address)),
    item.storage_keys.map((key) => key as HexString),
  ]);
}

/**
 * Low-level transaction builder that maps camelCase options to the
 * snake_case wire format expected by the Shell node.
 *
 * Prefer the higher-level helpers ({@link buildTransferTransaction},
 * {@link buildRotateKeyTransaction}, etc.) for common use cases.
 *
 * @param options - Transaction fields; all optional fields fall back to safe defaults.
 * @returns A `ShellTransactionRequest` ready for signing.
 */
export function buildTransaction(options: BuildTransactionOptions): ShellTransactionRequest {
  // Validate inputs
  validateNonNegativeInteger(options.chainId, "chainId");
  validateNonNegativeInteger(options.nonce, "nonce");
  validateAddress(options.to, "to");
  if (options.value !== undefined) {
    validateNonNegativeBigInt(options.value, "value");
  }
  if (options.gasLimit !== undefined) {
    validateNonNegativeInteger(options.gasLimit, "gasLimit");
  }
  if (options.maxFeePerGas !== undefined) {
    validateNonNegativeInteger(options.maxFeePerGas, "maxFeePerGas");
  }
  if (options.maxPriorityFeePerGas !== undefined) {
    validateNonNegativeInteger(options.maxPriorityFeePerGas, "maxPriorityFeePerGas");
  }
  const maxFeePerGas = options.maxFeePerGas ?? DEFAULT_MAX_FEE_PER_GAS;
  const maxPriorityFeePerGas =
    options.maxPriorityFeePerGas ?? DEFAULT_MAX_PRIORITY_FEE_PER_GAS;
  if (maxPriorityFeePerGas > maxFeePerGas) {
    throw new RangeError("maxPriorityFeePerGas must not exceed maxFeePerGas");
  }
  if (options.txType !== undefined) {
    validateNonNegativeInteger(options.txType, "txType");
  }
  if (options.maxFeePerBlobGas !== undefined && options.maxFeePerBlobGas !== null) {
    validateNonNegativeInteger(options.maxFeePerBlobGas, "maxFeePerBlobGas");
  }
  const txType = options.txType ?? DEFAULT_TX_TYPE;
  const hasBlobFee = options.maxFeePerBlobGas !== undefined && options.maxFeePerBlobGas !== null;
  const hasBlobHashes =
    options.blobVersionedHashes !== undefined && options.blobVersionedHashes !== null;
  if (txType === 3) {
    if (!hasBlobFee) {
      throw new RangeError("type-3 transactions require maxFeePerBlobGas");
    }
    if (!hasBlobHashes || options.blobVersionedHashes?.length === 0) {
      throw new RangeError("type-3 transactions require at least one blobVersionedHash");
    }
    if ((options.blobVersionedHashes?.length ?? 0) > 6) {
      throw new RangeError("type-3 transactions support at most 6 blobVersionedHashes");
    }
    if (options.to === null) {
      throw new RangeError("type-3 transactions cannot create contracts");
    }
  } else {
    if (hasBlobFee) {
      throw new RangeError("non-blob transactions cannot set maxFeePerBlobGas");
    }
    if (hasBlobHashes) {
      throw new RangeError("non-blob transactions cannot set blobVersionedHashes");
    }
  }

  return {
    chain_id: options.chainId,
    nonce: options.nonce,
    to: options.to,
    value: `0x${(options.value ?? 0n).toString(16)}`,
    data: toHexData(options.data),
    gas_limit: options.gasLimit ?? DEFAULT_TRANSFER_GAS_LIMIT,
    max_fee_per_gas: maxFeePerGas,
    max_priority_fee_per_gas: maxPriorityFeePerGas,
    access_list: options.accessList ?? null,
    tx_type: txType,
    max_fee_per_blob_gas: options.maxFeePerBlobGas ?? null,
    blob_versioned_hashes: options.blobVersionedHashes ?? null,
  };
}

/**
 * Build a SHELL token transfer transaction (type-2 EIP-1559).
 *
 * Sets `data` to `"0x"` and applies the transfer gas limit default.
 *
 * @param options - Transfer options. `to` is required; `value` defaults to `0n`.
 * @returns A `ShellTransactionRequest` for a plain token transfer.
 *
 * @example
 * ```typescript
 * import { buildTransferTransaction } from "shell-sdk";
 * import { parseEther } from "viem";
 *
 * const tx = buildTransferTransaction({
 *   chainId: 1337,
 *   nonce: 0,
 *   to: `0x${"11".repeat(32)}`,
 *   value: parseEther("1.5"),
 * });
 * ```
 */
export function buildTransferTransaction(options: Omit<BuildTransactionOptions, "data" | "to"> & {
  to: AddressLike;
}): ShellTransactionRequest {
  return buildTransaction({
    ...options,
    data: "0x",
    gasLimit: options.gasLimit ?? DEFAULT_TRANSFER_GAS_LIMIT,
  });
}

/**
 * Build a transaction directed at the AccountManager system contract.
 *
 * Sets `to` to {@link accountManagerAddress}, `value` to `0n`, and applies
 * the system gas limit default. Used internally by the higher-level system
 * transaction builders.
 *
 * @param options - Must include `data` (ABI-encoded calldata); `to` and `value` are fixed.
 * @returns A `ShellTransactionRequest` targeting the AccountManager.
 */
export function buildSystemTransaction(
  options: Omit<BuildTransactionOptions, "to" | "value"> & { data: HexString },
): ShellTransactionRequest {
  return buildTransaction({
    ...options,
    to: accountManagerAddress,
    value: 0n,
    gasLimit: options.gasLimit ?? DEFAULT_SYSTEM_GAS_LIMIT,
  });
}

/**
 * Build a `rotateKey` transaction that replaces the signing key for the
 * sender's account.
 *
 * After this transaction is confirmed, the account can only be controlled
 * by the new private key.
 *
 * @param options.chainId - EIP-155 chain ID.
 * @param options.nonce - Sender nonce.
 * @param options.publicKey - New public key bytes.
 * @param options.algorithmId - Numeric algorithm ID for the new key (0/1/2).
 * @param options.gasLimit - Override the default system gas limit.
 * @returns A `ShellTransactionRequest` that calls `rotateKey(bytes,uint8)` on AccountManager.
 *
 * @example
 * ```typescript
 * import { buildRotateKeyTransaction, type ShellSigner } from "shell-sdk";
 *
 * export function buildRotation(newSigner: ShellSigner) {
 *   return buildRotateKeyTransaction({
 *     chainId: 1337,
 *     nonce: 5,
 *     publicKey: newSigner.getPublicKey(),
 *     algorithmId: newSigner.algorithmId,
 *   });
 * }
 * ```
 */
export function buildRotateKeyTransaction(options: {
  chainId: number;
  nonce: number;
  publicKey: Uint8Array;
  algorithmId: number;
  gasLimit?: number;
}): ShellTransactionRequest {
  return buildSystemTransaction({
    chainId: options.chainId,
    nonce: options.nonce,
    data: encodeRotateKeyCalldata(options.publicKey, options.algorithmId),
    gasLimit: options.gasLimit ?? DEFAULT_SYSTEM_GAS_LIMIT,
  });
}

/**
 * Build a `setValidationCode` transaction that attaches a custom EVM
 * validation contract to the sender's account (smart account / AA).
 *
 * @param options.chainId - EIP-155 chain ID.
 * @param options.nonce - Sender nonce.
 * @param options.codeHash - `bytes32` hash of the validation contract.
 * @param options.gasLimit - Override the default system gas limit.
 * @returns A `ShellTransactionRequest` that calls `setValidationCode(bytes32)`.
 */
export function buildSetValidationCodeTransaction(options: {
  chainId: number;
  nonce: number;
  codeHash: HexString;
  gasLimit?: number;
}): ShellTransactionRequest {
  return buildSystemTransaction({
    chainId: options.chainId,
    nonce: options.nonce,
    data: encodeSetValidationCodeCalldata(options.codeHash),
    gasLimit: options.gasLimit ?? DEFAULT_SYSTEM_GAS_LIMIT,
  });
}

/**
 * Build a `clearValidationCode` transaction that removes the custom
 * validation contract and reverts the account to default PQ key validation.
 *
 * @param options.chainId - EIP-155 chain ID.
 * @param options.nonce - Sender nonce.
 * @param options.gasLimit - Override the default system gas limit.
 * @returns A `ShellTransactionRequest` that calls `clearValidationCode()`.
 */
export function buildClearValidationCodeTransaction(options: {
  chainId: number;
  nonce: number;
  gasLimit?: number;
}): ShellTransactionRequest {
  return buildSystemTransaction({
    chainId: options.chainId,
    nonce: options.nonce,
    data: encodeClearValidationCodeCalldata(),
    gasLimit: options.gasLimit ?? DEFAULT_SYSTEM_GAS_LIMIT,
  });
}

/**
 * Build a {@link ShellSignature} object from raw signature bytes.
 *
 * @param signatureType - The algorithm that produced the signature.
 * @param signature - Raw signature bytes (Uint8Array or number[]).
 * @returns A `ShellSignature` with `sig_type` and `data`.
 */
export function buildSignature(
  signatureType: SignatureTypeName,
  signature: Uint8Array | number[],
): ShellSignature {
  return {
    sig_type: signatureType,
    data: toByteArray(signature),
  };
}

/**
 * Assemble a {@link SignedShellTransaction} from individual components.
 *
 * In practice, use {@link ShellSigner.buildSignedTransaction} which handles
 * signing and assembly in one step.
 *
 * @param options - Sender address, unsigned tx, raw signature bytes, and algorithm name.
 * @returns A complete `SignedShellTransaction` ready to broadcast.
 */
export function buildSignedTransaction(
  options: BuildSignedTransactionOptions,
): SignedShellTransaction {
  return {
    from: options.from,
    tx: options.tx,
    signature: buildSignature(options.signatureType, options.signature),
    sender_pubkey: options.senderPubkey ? toByteArray(options.senderPubkey) : null,
    aa_bundle: options.aaBundle ?? options.aaBbundle ?? null,
  };
}

/**
 * Encode a `Uint8Array` as a `0x`-prefixed hex string.
 *
 * @param bytes - Bytes to encode.
 * @returns A `HexString`.
 */
export function hexBytes(bytes: Uint8Array): HexString {
  return bytesToHex(bytes);
}

/**
 * Compute the canonical Shell transaction signing hash.
 *
 * Shell-chain v0.27.5 signs `blake3` over the structured preimage from
 * `shell-chain/crates/core/src/transaction.rs::Transaction::signing_hash`:
 *
 * `PQTX_SIGNING_V2\0(16B) || chain_id(8B BE) || nonce(8B BE) || to(32B|zero) || value(32B BE) || data ||`
 * `gas_limit(8B BE) || max_fee_per_gas(8B BE) || max_priority_fee_per_gas(8B BE) ||`
 * `rlp(access_list) || sig_type(1B) || tx_type(1B)`
 *
 * Blob transactions (`tx_type === 3`) append
 * `max_fee_per_blob_gas(8B BE) || blob_hash_0(32B) || ...`.
 *
 * @param tx - The unsigned transaction to hash.
 * @param signatureType - Signature algorithm name or numeric id. Defaults to Dilithium3 (`0`).
 * @returns 32-byte BLAKE3 signing hash as a `Uint8Array`.
 */

/** Domain separator prepended to every transaction signing preimage (matches node constant). */
const PQTX_SIGNING_DOMAIN = new Uint8Array([
  0x50, 0x51, 0x54, 0x58, 0x5f, 0x53, 0x49, 0x47,
  0x4e, 0x49, 0x4e, 0x47, 0x5f, 0x56, 0x32, 0x00,
]); // b"PQTX_SIGNING_V2\0"

export function hashTransaction(
  tx: ShellTransactionRequest,
  signatureType: SignatureTypeName | number = "Dilithium3",
): Uint8Array {
  const txType = tx.tx_type ?? DEFAULT_TX_TYPE;
  const preimageParts = [
    PQTX_SIGNING_DOMAIN,
    encodeU64Be(tx.chain_id, "chain_id"),
    encodeU64Be(tx.nonce, "nonce"),
    tx.to ? shellAddressToBytes(tx.to) : new Uint8Array(32),
    encodeU256Be(tx.value, "value"),
    hexToBytes(tx.data),
    encodeU64Be(tx.gas_limit, "gas_limit"),
    encodeU64Be(tx.max_fee_per_gas, "max_fee_per_gas"),
    encodeU64Be(tx.max_priority_fee_per_gas, "max_priority_fee_per_gas"),
    hexToBytes(toRlp(toRlpAccessList(tx.access_list))),
    new Uint8Array([signatureTypeToId(signatureType)]),
    new Uint8Array([txType]),
  ];

  if (txType === 3) {
    preimageParts.push(
      encodeU64Be(tx.max_fee_per_blob_gas ?? 0, "max_fee_per_blob_gas"),
      ...((tx.blob_versioned_hashes ?? []).map((hash, index) => {
        const bytes = hexToBytes(hash);
        if (bytes.length !== 32) {
          throw new RangeError(`blob_versioned_hashes[${index}] must be 32 bytes, got ${bytes.length}`);
        }
        return bytes;
      })),
    );
  }

  return blake3(concatBytes(...preimageParts));
}

// ---------------------------------------------------------------------------
// AA batch & sponsored transaction builders (v0.18.0)
// ---------------------------------------------------------------------------

/**
 * Options for {@link buildBatchTransaction}.
 */
export interface BuildBatchTransactionOptions {
  /** EIP-155 chain ID. */
  chainId: number;
  /** Sender account nonce. */
  nonce: number;
  /** Inner calls to include in the batch. Max {@link AA_MAX_INNER_CALLS}. */
  innerCalls: AaInnerCall[];
  /**
   * Total gas budget for the outer transaction.
   * Must cover the 53 000-gas AA envelope, every inner gas limit, 4 000 gas
   * for each call after the first, and any authorization surcharge.
   * Defaults to `200_000`.
   */
  gasLimit?: number;
  /** EIP-1559 max fee per gas. Defaults to {@link DEFAULT_MAX_FEE_PER_GAS}. */
  maxFeePerGas?: number;
  /** EIP-1559 priority fee. Defaults to {@link DEFAULT_MAX_PRIORITY_FEE_PER_GAS}. */
  maxPriorityFeePerGas?: number;
}

/**
 * Options for {@link buildSponsoredTransaction}.
 *
 * Extends {@link BuildBatchTransactionOptions} with paymaster fields.
 */
export interface BuildSponsoredTransactionOptions extends BuildBatchTransactionOptions {
  /** Paymaster address that will pay the gas cost. */
  paymaster: AddressLike;
  /**
   * Paymaster's PQ signature over the `paymaster_signing_hash`.
   * Obtain this from the paymaster service before building the transaction.
   */
  paymasterSignature: Uint8Array | number[];
}

/** Default outer gas budget for AA batch transactions. */
export const DEFAULT_AA_GAS_LIMIT = 200_000;

const MAX_AA_INNER_CALLDATA_BYTES = 128 * 1024;
const MAX_U256 = (1n << 256n) - 1n;
// AA envelopes use `to: null`, so the node charges the 21k transaction base
// plus the 32k contract-creation surcharge before bundle-specific gas.
const BASE_AA_OUTER_INTRINSIC_GAS = 53_000n;
const AA_INNER_CALL_INTRINSIC_GAS = 4_000n;

function validateProtocolBytes(
  value: Uint8Array | number[],
  fieldName: string,
  maxLength: number,
): void {
  if (value.length === 0) {
    throw new Error(`${fieldName} must not be empty`);
  }
  if (value.length > maxLength) {
    throw new Error(`${fieldName} exceeds maximum size of ${maxLength} bytes`);
  }
  if (Array.from(value).some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error(`${fieldName} must contain only byte values (0..255)`);
  }
}

/**
 * Build a native AA batch transaction (`tx_type = 0x7E`).
 *
 * Pass the bundle as `aaBundle` to `ShellSigner.buildSignedTransaction`.
 * Omit `txHash` so the signer computes the batch hash using its signature type.
 *
 * @param options - Batch transaction options including inner calls.
 * @returns `{ tx, aa_bundle }` — an unsigned transaction and its bundle.
 *
 * @example
 * ```typescript
 * import { buildBatchTransaction, buildInnerTransfer, type ShellSigner } from "shell-sdk";
 *
 * export function signBatch(signer: ShellSigner) {
 *   const { tx, aa_bundle } = buildBatchTransaction({
 *     chainId: 1337,
 *     nonce: 0,
 *     innerCalls: [buildInnerTransfer(`0x${"11".repeat(32)}`, 1000n)],
 *   });
 *   return signer.buildSignedTransaction({ tx, aaBundle: aa_bundle, includePublicKey: true });
 * }
 * ```
 */
export function buildBatchTransaction(options: BuildBatchTransactionOptions): {
  tx: ShellTransactionRequest;
  aa_bundle: AaBundle;
} {
  if (options.innerCalls.length === 0) {
    throw new Error("buildBatchTransaction: innerCalls must not be empty");
  }
  if (options.innerCalls.length > AA_MAX_INNER_CALLS) {
    throw new Error(
      `buildBatchTransaction: innerCalls length ${options.innerCalls.length} exceeds AA_MAX_INNER_CALLS (${AA_MAX_INNER_CALLS})`,
    );
  }

  let innerValueSum = 0n;
  let innerGasSum = 0n;
  options.innerCalls.forEach((call, index) => {
    const fieldPrefix = `innerCalls[${index}]`;
    validateAddress(call.to, `${fieldPrefix}.to`);
    validateHexQuantity(call.value, `${fieldPrefix}.value`, MAX_U256, "u256");
    validateHexData(call.data, `${fieldPrefix}.data`);
    if ((call.data.length - 2) / 2 > MAX_AA_INNER_CALLDATA_BYTES) {
      throw new RangeError(
        `${fieldPrefix}.data exceeds maximum size of ${MAX_AA_INNER_CALLDATA_BYTES} bytes`,
      );
    }
    validateHexQuantity(
      call.gas_limit,
      `${fieldPrefix}.gas_limit`,
      0xffff_ffff_ffff_ffffn,
      "u64",
    );
    innerValueSum += BigInt(call.value);
    innerGasSum += BigInt(call.gas_limit);
  });

  if (innerValueSum > MAX_U256) {
    throw new RangeError("sum(innerCalls[].value) must fit in u256");
  }
  const gasLimit = options.gasLimit ?? DEFAULT_AA_GAS_LIMIT;
  validateNonNegativeInteger(gasLimit, "gasLimit");
  validateAaGasBudget(options.innerCalls.length, innerGasSum, gasLimit, 0);

  const tx = buildTransaction({
    chainId: options.chainId,
    nonce: options.nonce,
    to: null,
    value: innerValueSum,
    data: "0x",
    gasLimit,
    maxFeePerGas: options.maxFeePerGas ?? DEFAULT_MAX_FEE_PER_GAS,
    maxPriorityFeePerGas: options.maxPriorityFeePerGas ?? DEFAULT_MAX_PRIORITY_FEE_PER_GAS,
    txType: AA_BUNDLE_TX_TYPE,
  });

  const aa_bundle: AaBundle = {
    inner_calls: options.innerCalls,
    paymaster: null,
    paymaster_signature: null,
  };

  return { tx, aa_bundle };
}

/**
 * Build a sponsored AA batch transaction (`tx_type = 0x7E`) with a paymaster.
 *
 * Identical to {@link buildBatchTransaction} but also sets `paymaster` and
 * `paymaster_signature` in the bundle.
 *
 * @param options - Sponsored transaction options including paymaster address and signature.
 * @returns `{ tx, aa_bundle }` — an unsigned transaction and its sponsored bundle.
 *
 * @example
 * ```typescript
 * import { buildSponsoredTransaction, type BuildBatchTransactionOptions, type ShellSigner } from "shell-sdk";
 *
 * export function signSponsoredBatch(
 *   signer: ShellSigner,
 *   batch: BuildBatchTransactionOptions,
 *   paymaster: string,
 *   paymasterSignature: Uint8Array,
 * ) {
 *   // Use the paymaster signature issued for this batch and sender.
 *   const { tx, aa_bundle } = buildSponsoredTransaction({ ...batch, paymaster, paymasterSignature });
 *   return signer.buildSignedTransaction({ tx, aaBundle: aa_bundle, includePublicKey: true });
 * }
 * ```
 */
export function buildSponsoredTransaction(options: BuildSponsoredTransactionOptions): {
  tx: ShellTransactionRequest;
  aa_bundle: AaBundle;
} {
  validateAddress(options.paymaster, "paymaster");
  validateProtocolBytes(
    options.paymasterSignature,
    "paymasterSignature",
    MAX_SESSION_SIGNATURE_BYTES,
  );
  const { tx, aa_bundle } = buildBatchTransaction(options);
  aa_bundle.paymaster = options.paymaster;
  aa_bundle.paymaster_signature = Array.from(options.paymasterSignature);
  return { tx, aa_bundle };
}

/**
 * Compute the sender's canonical AA bundle signing hash.
 *
 * Matches `shell-chain/crates/core/src/transaction.rs::SignedTransaction::batch_signing_hash`:
 * `blake3( PQTX_BUNDLE_V1\0\0(16B) || tx_signing_hash || rlp(aa_bundle_for_signing) )`.
 *
 * The signing-form bundle omits `paymaster_signature`, `session_auth.root_signature`,
 * and `session_auth.session_signature`, but commits to `paymaster_context` and
 * every non-signature session authorization field.
 *
 * @param tx - The outer unsigned transaction (must have `tx_type = 0x7E`).
 * @param bundle - The AA bundle that will be attached.
 * @param signatureType - Signature algorithm name or numeric id. Defaults to Dilithium3 (`0`).
 * @returns 32-byte BLAKE3 batch signing hash as a `Uint8Array`.
 */
export function hashBatchTransaction(
  tx: ShellTransactionRequest,
  bundle: AaBundle,
  signatureType: SignatureTypeName | number = "Dilithium3",
): Uint8Array {
  if (tx.tx_type !== AA_BUNDLE_TX_TYPE) {
    throw new Error(
      `hashBatchTransaction: tx.tx_type must be AA_BUNDLE_TX_TYPE (0x7E), got ${tx.tx_type}`,
    );
  }

  const innerCallsRlp = bundle.inner_calls.map((call) => [
    call.to ? bytesToHex(shellAddressToBytes(call.to)) : "0x",
    toRlpUint(call.value),
    call.data,
    toRlpUint(call.gas_limit),
  ]);
  const paymasterField = bundle.paymaster
    ? (bytesToHex(shellAddressToBytes(bundle.paymaster)) as HexString)
    : ("0x" as HexString);
  const paymasterContextField: HexString =
    bundle.paymaster_context && bundle.paymaster_context.length > 0
      ? (bytesToHex(new Uint8Array(bundle.paymaster_context)) as HexString)
      : ("0x" as HexString);
  const sessionAuthFields = bundle.session_auth
    ? [
        bytesToHex(new Uint8Array(bundle.session_auth.session_pubkey)),
        toRlpUint(bundle.session_auth.session_algo),
        bundle.session_auth.target
          ? bytesToHex(shellAddressToBytes(bundle.session_auth.target))
          : "0x",
        toRlpUint(bundle.session_auth.value_cap),
        toRlpUint(bundle.session_auth.expiry_block),
      ] as const
    : undefined;
  const bundleSigningFields = sessionAuthFields
    ? [innerCallsRlp, paymasterField, paymasterContextField, sessionAuthFields] as const
    : [innerCallsRlp, paymasterField, paymasterContextField] as const;

  return blake3(
    concatBytes(
      BATCH_SIGNING_HASH_DOMAIN,
      hashTransaction(tx, signatureType),
      hexToBytes(toRlp(bundleSigningFields)),
    ),
  );
}

/**
 * Compute the paymaster authorization hash for a sponsored AA bundle.
 *
 * Matches `shell-chain/crates/core/src/transaction.rs::SignedTransaction::paymaster_signing_hash`:
 * `blake3( PQTX_PAYMASTER_V(16B) || from || batch_signing_hash )`.
 *
 * @param from - Sender address bound into the paymaster authorization.
 * @param tx - The outer unsigned AA transaction.
 * @param bundle - AA bundle containing a paymaster address.
 * @param signatureType - Signature algorithm name or numeric id. Defaults to Dilithium3 (`0`).
 * @returns 32-byte BLAKE3 paymaster hash as a `Uint8Array`.
 */
export function hashPaymasterTransaction(
  from: AddressLike,
  tx: ShellTransactionRequest,
  bundle: AaBundle,
  signatureType: SignatureTypeName | number = "Dilithium3",
): Uint8Array {
  if (!bundle.paymaster) {
    throw new Error("hashPaymasterTransaction: bundle.paymaster must be set");
  }

  return blake3(
    concatBytes(
      PAYMASTER_SIGNING_HASH_DOMAIN,
      shellAddressToBytes(from),
      hashBatchTransaction(tx, bundle, signatureType),
    ),
  );
}

/**
 * Validate and encode a gas limit as a JSON-RPC hex quantity.
 * Throws if `gasLimit` is not a non-negative safe integer.
 */
function toHexGasLimit(gasLimit: number): HexQuantity {
  if (!Number.isSafeInteger(gasLimit) || gasLimit < 0) {
    throw new RangeError(
      `gasLimit must be a non-negative safe integer, got: ${gasLimit}`,
    );
  }
  return ("0x" + gasLimit.toString(16)) as HexQuantity;
}

function toHexValue(value: bigint, fieldName: string): HexString {
  validateNonNegativeBigInt(value, fieldName);
  if (value > (1n << 256n) - 1n) {
    throw new RangeError(`${fieldName} must fit in u256, got: ${value}`);
  }
  return `0x${value.toString(16)}` as HexString;
}

function validateHexData(data: HexString, fieldName: string): void {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(data)) {
    throw new Error(`${fieldName} must be 0x-prefixed byte-aligned hex data`);
  }
}

function validateHexQuantity(
  value: HexQuantity,
  fieldName: string,
  maxValue: bigint,
  integerType: string,
): void {
  if (!/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value)) {
    throw new Error(`${fieldName} must be a canonical 0x-prefixed hex quantity`);
  }
  if (BigInt(value) > maxValue) {
    throw new RangeError(`${fieldName} must fit in ${integerType}, got: ${value}`);
  }
}

/**
 * Convenience helper: build a minimal `AaInnerCall` for a SHELL token transfer.
 *
 * @param to - Recipient address.
 * @param value - Amount in wei to send.
 * @param gasLimit - Gas limit for this inner call. Defaults to `21_000`.
 * @returns An `AaInnerCall` ready for use in {@link buildBatchTransaction}.
 */
export function buildInnerTransfer(
  to: AddressLike,
  value: bigint,
  gasLimit = 21_000,
): AaInnerCall {
  validateAddress(to, "to");
  return {
    to,
    value: toHexValue(value, "value"),
    data: "0x",
    gas_limit: toHexGasLimit(gasLimit),
  };
}

/**
 * Convenience helper: build a contract-call `AaInnerCall`.
 *
 * @param to - Target contract address.
 * @param data - ABI-encoded calldata.
 * @param gasLimit - Gas limit for this inner call.
 * @param value - Optional ETH value. Defaults to `0n`.
 * @returns An `AaInnerCall` ready for use in {@link buildBatchTransaction}.
 */
export function buildInnerCall(
  to: AddressLike,
  data: HexString,
  gasLimit: number,
  value = 0n,
): AaInnerCall {
  validateAddress(to, "to");
  validateHexData(data, "data");
  return {
    to,
    value: toHexValue(value, "value"),
    data,
    gas_limit: toHexGasLimit(gasLimit),
  };
}

// ---------------------------------------------------------------------------
// AA Phase 2 helpers (v0.19.0-dev)
// ---------------------------------------------------------------------------

/**
 * Options for {@link buildContractPaymasterTransaction}.
 *
 * Extends {@link BuildBatchTransactionOptions} with contract paymaster fields.
 */
export interface BuildContractPaymasterTransactionOptions extends BuildBatchTransactionOptions {
  /** Contract paymaster address. */
  paymaster: AddressLike;
  /**
   * Opaque context bytes forwarded to `IPaymaster.validatePaymasterOp`.
   * Max 4096 bytes.
   */
  paymasterContext: Uint8Array | number[];
}

/**
 * Build an AA batch transaction using a **contract paymaster** (Phase 2).
 *
 * Unlike {@link buildSponsoredTransaction} (off-chain paymaster), a contract
 * paymaster implements `IPaymaster.validatePaymasterOp` on-chain and receives
 * `paymasterContext` as input. The bundle must NOT include `paymaster_signature`.
 *
 * @param options - Options including contract paymaster address and context bytes.
 * @returns `{ tx, aa_bundle }` — an unsigned transaction skeleton plus bundle.
 *
 * @example
 * ```typescript
 * import { buildContractPaymasterTransaction, type BuildBatchTransactionOptions, type ShellSigner } from "shell-sdk";
 *
 * export function signContractBatch(
 *   signer: ShellSigner,
 *   batch: BuildBatchTransactionOptions,
 *   paymaster: string,
 *   paymasterContext: Uint8Array,
 * ) {
 *   const { tx, aa_bundle } = buildContractPaymasterTransaction({
 *     ...batch, paymaster, paymasterContext,
 *   });
 *   return signer.buildSignedTransaction({ tx, aaBundle: aa_bundle, includePublicKey: true });
 * }
 * ```
 */
export function buildContractPaymasterTransaction(
  options: BuildContractPaymasterTransactionOptions,
): {
  tx: ShellTransactionRequest;
  aa_bundle: AaBundle;
} {
  validateAddress(options.paymaster, "paymaster");
  validateProtocolBytes(
    options.paymasterContext,
    "paymasterContext",
    AA_MAX_PAYMASTER_CONTEXT,
  );
  const { tx, aa_bundle } = buildBatchTransaction(options);
  aa_bundle.paymaster = options.paymaster;
  aa_bundle.paymaster_context = Array.from(options.paymasterContext);
  return { tx, aa_bundle };
}

/**
 * Options for {@link buildSessionKeyTransaction}.
 *
 * Extends {@link BuildBatchTransactionOptions} with session key authorization.
 */
export interface BuildSessionKeyTransactionOptions extends BuildBatchTransactionOptions {
  /** Pre-built session key authorization. */
  sessionAuth: SessionAuth;
}

/**
 * Build an AA batch transaction authorized by a **session key** (Phase 2).
 *
 * The session key must have been authorized by the root account via a
 * `root_signature` over its `auth_hash`. The transaction is then signed
 * by the session key via `session_signature`.
 *
 * @param options - Options including the session key authorization struct.
 * @returns `{ tx, aa_bundle }` — an unsigned transaction skeleton plus bundle.
 *
 * @example
 * ```typescript
 * import { buildSessionKeyTransaction, type BuildBatchTransactionOptions, type SessionAuth } from "shell-sdk";
 *
 * export function buildSessionBatch(batch: BuildBatchTransactionOptions, sessionAuth: SessionAuth) {
 *   // Use the authorization returned by finalizeSessionAuth for this exact batch.
 *   return buildSessionKeyTransaction({ ...batch, sessionAuth });
 * }
 * ```
 */
export function buildSessionKeyTransaction(options: BuildSessionKeyTransactionOptions): {
  tx: ShellTransactionRequest;
  aa_bundle: AaBundle;
} {
  validateSessionAuthShape(options.sessionAuth);
  const { tx, aa_bundle } = buildBatchTransaction(options);
  const innerGasSum = options.innerCalls.reduce(
    (sum, call) => sum + BigInt(call.gas_limit),
    0n,
  );
  validateAaGasBudget(
    options.innerCalls.length,
    innerGasSum,
    tx.gas_limit,
    AA_SESSION_KEY_GAS_SURCHARGE,
  );
  aa_bundle.session_auth = options.sessionAuth;
  return { tx, aa_bundle };
}

function validateAaGasBudget(
  innerCallCount: number,
  innerGasSum: bigint,
  gasLimit: number,
  sessionSurcharge: number,
): void {
  const additionalCalls = BigInt(Math.max(0, innerCallCount - 1));
  const required =
    BASE_AA_OUTER_INTRINSIC_GAS +
    innerGasSum +
    additionalCalls * AA_INNER_CALL_INTRINSIC_GAS +
    BigInt(sessionSurcharge);
  if (BigInt(gasLimit) < required) {
    throw new RangeError(
      `gasLimit must cover AA intrinsic gas (${required}), got: ${gasLimit}`,
    );
  }
}
