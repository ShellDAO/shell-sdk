/**
 * Concrete SignerAdapter implementations for each PQ algorithm.
 *
 * `@noble/post-quantum` provides ML-DSA-65 and SLH-DSA-SHA2-256f via
 * WebAssembly-accelerated pure-JS implementations.
 *
 * **Algorithm distinction**: `"Dilithium3"` (type_id=0) and `"ML-DSA-65"` /
 * `"MlDsa65"` (type_id=1) are now separate algorithms on chain with distinct
 * address derivation. `generateAdapter` uses `MlDsa65Adapter` for both names
 * and the same underlying `ml_dsa65` crypto (FIPS 204). `ShellSigner` applies
 * the selected algorithm identifier when deriving the address.
 *
 * @module adapters
 */

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_256f } from "@noble/post-quantum/slh-dsa.js";

import type { SignerAdapter } from "./signer.js";
import type { SignatureTypeName } from "./types.js";

/** Key pair produced by {@link generateMlDsa65KeyPair}. */
export interface MlDsa65KeyPair { publicKey: Uint8Array; secretKey: Uint8Array; }

/** Key pair produced by {@link generateSlhDsaKeyPair}. */
export interface SlhDsaKeyPair { publicKey: Uint8Array; secretKey: Uint8Array; }

/**
 * Generate a fresh ML-DSA-65 key pair.
 *
 * @param seed - Optional 32-byte deterministic seed. A random seed is used when omitted.
 * @returns `{ publicKey, secretKey }` — public key is 1952 bytes, secret key is 4032 bytes.
 *
 * @example
 * ```typescript
 * import { generateMlDsa65KeyPair } from "shell-sdk";
 *
 * const { publicKey, secretKey } = generateMlDsa65KeyPair();
 * // Clear the secret buffer when you are finished with it.
 * secretKey.fill(0);
 * ```
 */
export function generateMlDsa65KeyPair(seed?: Uint8Array): MlDsa65KeyPair {
  const s = seed ?? crypto.getRandomValues(new Uint8Array(32));
  return ml_dsa65.keygen(s);
}

/**
 * Generate a fresh SLH-DSA-SHA2-256f key pair.
 *
 * @param seed - Optional 96-byte deterministic seed. A random seed is used when omitted.
 * @returns `{ publicKey, secretKey }` — public key is 64 bytes, secret key is 128 bytes.
 *
 * @example
 * ```typescript
 * import { generateSlhDsaKeyPair } from "shell-sdk";
 *
 * const { publicKey, secretKey } = generateSlhDsaKeyPair();
 * // Clear the secret buffer when you are finished with it.
 * secretKey.fill(0);
 * ```
 */
export function generateSlhDsaKeyPair(seed?: Uint8Array): SlhDsaKeyPair {
  const s = seed ?? crypto.getRandomValues(new Uint8Array(96));
  return slh_dsa_sha2_256f.keygen(s);
}

/**
 * {@link SignerAdapter} for ML-DSA-65 (NIST FIPS 204).
 *
 * This is the primary signing adapter for Shell Chain. It is also used for
 * `"Dilithium3"` keys since `pqcrypto-dilithium` v0.5 (the Rust crate used
 * by shell-chain) implements FIPS 204 ML-DSA-65 — producing byte-identical
 * keys and signatures (pk=1952 bytes, sk=4032 bytes, sig=3309 bytes).
 *
 * @example
 * ```typescript
 * import { MlDsa65Adapter, type MlDsa65KeyPair } from "shell-sdk";
 *
 * const fresh = MlDsa65Adapter.generate();
 * fresh.dispose();
 *
 * // To use an existing pair instead, pass its raw bytes.
 * export function loadAdapter(pair: MlDsa65KeyPair) {
 *   return MlDsa65Adapter.fromKeyPair(pair.publicKey, pair.secretKey);
 * }
 * ```
 */
export class MlDsa65Adapter implements SignerAdapter {
  private readonly _publicKey: Uint8Array;
  private _secretKey: Uint8Array | null;

  constructor(
    publicKey: Uint8Array,
    secretKey: Uint8Array,
  ) {
    this._publicKey = new Uint8Array(publicKey);
    this._secretKey = new Uint8Array(secretKey);
  }

  /**
   * Generate a fresh ML-DSA-65 key pair and wrap it in an adapter.
   *
   * @param seed - Optional 32-byte deterministic seed.
   */
  static generate(seed?: Uint8Array): MlDsa65Adapter {
    const kp = generateMlDsa65KeyPair(seed);
    try {
      return new MlDsa65Adapter(kp.publicKey, kp.secretKey);
    } finally {
      kp.secretKey.fill(0);
    }
  }

  /**
   * Wrap an existing ML-DSA-65 key pair in an adapter.
   *
   * @param pk - Raw public key bytes (1952 bytes).
   * @param sk - Raw secret key bytes (4032 bytes).
   */
  static fromKeyPair(pk: Uint8Array, sk: Uint8Array): MlDsa65Adapter {
    return new MlDsa65Adapter(pk, sk);
  }

  /** Return the raw ML-DSA-65 public key bytes (1952 bytes). */
  getPublicKey(): Uint8Array { return new Uint8Array(this._publicKey); }

  /** Zero the in-memory secret key buffer. */
  dispose(): void {
    this._secretKey?.fill(0);
    this._secretKey = null;
  }

  /**
   * Sign `message` with ML-DSA-65 and return the raw signature bytes.
   *
   * @param message - The bytes to sign (typically a Shell signing hash).
   */
  async sign(message: Uint8Array): Promise<Uint8Array> {
    if (!this._secretKey) {
      throw new Error("adapter secret key has been disposed");
    }
    return ml_dsa65.sign(message, this._secretKey);
  }
}

/**
 * {@link SignerAdapter} for SLH-DSA-SHA2-256f (NIST FIPS 205).
 *
 * Corresponds to the `"SphincsSha2256f"` signature type. Produces much larger
 * signatures (~49 KB) than ML-DSA-65 but offers stronger security assumptions.
 *
 * @example
 * ```typescript
 * import { SlhDsaAdapter, type SlhDsaKeyPair } from "shell-sdk";
 *
 * const fresh = SlhDsaAdapter.generate();
 * fresh.dispose();
 *
 * // To use an existing pair instead, pass its raw bytes.
 * export function loadAdapter(pair: SlhDsaKeyPair) {
 *   return SlhDsaAdapter.fromKeyPair(pair.publicKey, pair.secretKey);
 * }
 * ```
 */
export class SlhDsaAdapter implements SignerAdapter {
  private readonly _publicKey: Uint8Array;
  private _secretKey: Uint8Array | null;

  constructor(
    publicKey: Uint8Array,
    secretKey: Uint8Array,
  ) {
    this._publicKey = new Uint8Array(publicKey);
    this._secretKey = new Uint8Array(secretKey);
  }

  /**
   * Generate a fresh SLH-DSA-SHA2-256f key pair and wrap it in an adapter.
   *
   * @param seed - Optional 96-byte deterministic seed.
   */
  static generate(seed?: Uint8Array): SlhDsaAdapter {
    const kp = generateSlhDsaKeyPair(seed);
    try {
      return new SlhDsaAdapter(kp.publicKey, kp.secretKey);
    } finally {
      kp.secretKey.fill(0);
    }
  }

  /**
   * Wrap an existing SLH-DSA-SHA2-256f key pair in an adapter.
   *
   * @param pk - Raw public key bytes (64 bytes).
   * @param sk - Raw secret key bytes (128 bytes).
   */
  static fromKeyPair(pk: Uint8Array, sk: Uint8Array): SlhDsaAdapter {
    return new SlhDsaAdapter(pk, sk);
  }

  /** Return the raw SLH-DSA public key bytes (64 bytes). */
  getPublicKey(): Uint8Array { return new Uint8Array(this._publicKey); }

  /** Zero the in-memory secret key buffer. */
  dispose(): void {
    this._secretKey?.fill(0);
    this._secretKey = null;
  }

  /**
   * Sign `message` with SLH-DSA-SHA2-256f and return the raw signature bytes.
   *
   * @param message - The bytes to sign (typically a Shell signing hash).
   */
  async sign(message: Uint8Array): Promise<Uint8Array> {
    if (!this._secretKey) {
      throw new Error("adapter secret key has been disposed");
    }
    return slh_dsa_sha2_256f.sign(message, this._secretKey);
  }
}

/**
 * Generate a fresh {@link SignerAdapter} for the given algorithm.
 *
 * A convenience factory that dispatches to the correct adapter class.
 *
 * @param algorithm - The PQ algorithm to use.
 * @param seed - Optional deterministic seed (32 bytes for ML-DSA-65, 96 bytes for SLH-DSA).
 * @returns A ready-to-use `SignerAdapter`.
 * @throws {Error} If `algorithm` is not one of the supported values.
 *
 * @example
 * ```typescript
 * import { generateAdapter } from "shell-sdk";
 *
 * const adapter = generateAdapter("ML-DSA-65");
 * adapter.dispose?.();
 *
 * // For deterministic generation, supply a 96-byte seed for SLH-DSA.
 * export function fromSeed(seed: Uint8Array) {
 *   return generateAdapter("SphincsSha2256f", seed);
 * }
 * ```
 */
export function generateAdapter(algorithm: SignatureTypeName, seed?: Uint8Array): SignerAdapter {
  switch (algorithm) {
    case "ML-DSA-65":
    case "Dilithium3":
    case "MlDsa65":
      return MlDsa65Adapter.generate(seed);
    case "SphincsSha2256f":
      return SlhDsaAdapter.generate(seed ? seed.slice(0, 96) : undefined);
    default:
      throw new Error("unsupported algorithm: " + algorithm);
  }
}

/**
 * Build a {@link SignerAdapter} from an existing key pair (e.g. loaded from a keystore).
 *
 * @param algorithm - The PQ algorithm.
 * @param publicKey - Raw public key bytes.
 * @param secretKey - Raw secret key bytes.
 * @returns A `SignerAdapter` backed by the provided key pair.
 * @throws {Error} If `algorithm` is not one of the supported values.
 *
 * @example
 * ```typescript
 * import { adapterFromKeyPair, type MlDsa65KeyPair } from "shell-sdk";
 *
 * export function loadAdapter(pair: MlDsa65KeyPair) {
 *   return adapterFromKeyPair("ML-DSA-65", pair.publicKey, pair.secretKey);
 * }
 * ```
 */
export function adapterFromKeyPair(
  algorithm: SignatureTypeName,
  publicKey: Uint8Array,
  secretKey: Uint8Array,
): SignerAdapter {
  switch (algorithm) {
    case "ML-DSA-65":
    case "Dilithium3":
    case "MlDsa65":
      return MlDsa65Adapter.fromKeyPair(publicKey, secretKey);
    case "SphincsSha2256f":
      return SlhDsaAdapter.fromKeyPair(publicKey, secretKey);
    default:
      throw new Error("unsupported algorithm: " + algorithm);
  }
}
