/**
 * Encrypted keystore utilities for Shell Chain.
 *
 * Shell keystore files are JSON objects that store a post-quantum private key
 * encrypted with:
 * - **KDF**: argon2id (memory-hard password derivation)
 * - **Cipher**: xchacha20-poly1305 (authenticated encryption)
 *
 * ## Keystore format (v1 — canonical)
 *
 * The **ciphertext** contains **only the secret key bytes** (sk-only format).
 * The public key is stored separately in the `public_key` field as plain hex.
 * This matches the format produced by `shell-node key generate`.
 *
 * Previous SDK versions expected `sk || pk` in the ciphertext. That format
 * is no longer produced or accepted; all new keystores use sk-only.
 *
 * @module keystore
 */
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { argon2id } from "hash-wasm";

import { deriveShellAddressFromPublicKey, normalizeShellAddress } from "./address.js";
import { adapterFromKeyPair } from "./adapters.js";
import {
  ShellSigner,
  canonicalSignatureType,
  publicKeyFromHex,
  signatureTypeFromKeyType,
} from "./signer.js";
import type { ShellEncryptedKey, SignatureTypeName } from "./types.js";

/**
 * Parsed metadata from an encrypted Shell keystore file.
 *
 * Produced by {@link parseEncryptedKey}; does **not** contain the decrypted private key.
 */
export interface ParsedShellKeystore {
  /** The raw keystore object as parsed from JSON. */
  raw: ShellEncryptedKey;
  /** Resolved signature algorithm name. */
  signatureType: SignatureTypeName;
  /** Numeric algorithm ID (0/1/2). */
  algorithmId: number;
  /** Raw public key bytes decoded from `raw.public_key`. */
  publicKey: Uint8Array;
  /** Canonical `0x…` address derived from `publicKey`. */
  canonicalAddress: string;
}

const SIG_IDS: Record<SignatureTypeName, number> = { "ML-DSA-65": 1, Dilithium3: 0, MlDsa65: 1, SphincsSha2256f: 2 };
const MAX_KDF_MEMORY_KIB = 131_072;
const MAX_KDF_TIME_COST = 10;
const MAX_KDF_PARALLELISM = 16;
const MIN_SALT_HEX_LENGTH = 16;
const MAX_SALT_HEX_LENGTH = 64;
const NONCE_HEX_LENGTH = 48;
const MAX_CIPHERTEXT_HEX_LENGTH = 8_192;
const MAX_PUBLIC_KEY_HEX_LENGTH = 4_096;

function parseRawEncryptedKey(input: string | ShellEncryptedKey): ShellEncryptedKey {
  return typeof input === "string" ? (JSON.parse(input) as ShellEncryptedKey) : input;
}

function assertBoundedInteger(name: string, value: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`);
  }
}

function assertHexField(name: string, value: string, minimum: number, maximum: number): void {
  if (
    typeof value !== "string" ||
    value.length < minimum ||
    value.length > maximum ||
    value.length % 2 !== 0 ||
    !/^[0-9a-fA-F]*$/.test(value)
  ) {
    throw new Error(`${name} must be an even-length hex string of ${minimum} to ${maximum} characters`);
  }
}

function validateDecryptEnvelope(keystore: ShellEncryptedKey): void {
  if (keystore.version !== 1) throw new Error(`unsupported keystore version: ${keystore.version}`);
  if (keystore.kdf !== "argon2id") throw new Error("unsupported kdf: " + keystore.kdf);
  if (keystore.cipher !== "xchacha20-poly1305") {
    throw new Error("unsupported cipher: " + keystore.cipher);
  }
  assertBoundedInteger("argon2 memory cost", keystore.kdf_params.m_cost, MAX_KDF_MEMORY_KIB);
  assertBoundedInteger("argon2 time cost", keystore.kdf_params.t_cost, MAX_KDF_TIME_COST);
  assertBoundedInteger("argon2 parallelism", keystore.kdf_params.p_cost, MAX_KDF_PARALLELISM);
  assertHexField("salt", keystore.kdf_params.salt, MIN_SALT_HEX_LENGTH, MAX_SALT_HEX_LENGTH);
  assertHexField("nonce", keystore.cipher_params.nonce, NONCE_HEX_LENGTH, NONCE_HEX_LENGTH);
  assertHexField("ciphertext", keystore.ciphertext, 0, MAX_CIPHERTEXT_HEX_LENGTH);
  assertHexField("public key", keystore.public_key, 0, MAX_PUBLIC_KEY_HEX_LENGTH);
}

/**
 * Parse a Shell keystore file (string or object) and extract public metadata.
 *
 * Does **not** decrypt the private key. Use {@link decryptKeystore} for full
 * decryption.
 *
 * @param input - Keystore JSON string or already-parsed {@link ShellEncryptedKey} object.
 * @returns {@link ParsedShellKeystore} with algorithm info, public key, and derived addresses.
 * @throws {Error} If `key_type` is not a recognised algorithm.
 *
 * @example
 * ```typescript
 * import { readFileSync } from "node:fs";
 * import { parseEncryptedKey } from "shell-sdk";
 *
 * const parsed = parseEncryptedKey(readFileSync("key.json", "utf8"));
 * console.log(parsed.canonicalAddress, parsed.signatureType);
 * ```
 */
export function parseEncryptedKey(input: string | ShellEncryptedKey): ParsedShellKeystore {
  const raw = parseRawEncryptedKey(input);
  assertHexField("public key", raw.public_key, 0, MAX_PUBLIC_KEY_HEX_LENGTH);
  const signatureType = signatureTypeFromKeyType(raw.key_type);
  const algorithmId = SIG_IDS[signatureType];
  const publicKey = publicKeyFromHex(raw.public_key);
  const canonicalAddress = deriveShellAddressFromPublicKey(publicKey, algorithmId);
  return { raw, signatureType, algorithmId, publicKey, canonicalAddress };
}

/**
 * Parse a keystore and verify that the declared address matches the public key.
 *
 * @param input - Keystore JSON string or object.
 * @returns {@link ParsedShellKeystore} if validation passes.
 * @throws {Error} If the declared address does not match the address derived from the public key.
 *
 * @example
 * ```typescript
 * import { readFileSync } from "node:fs";
 * import { validateEncryptedKeyAddress } from "shell-sdk";
 *
 * const json = readFileSync("key.json", "utf8");
 * const parsed = validateEncryptedKeyAddress(json); // Throws on an address mismatch.
 * ```
 */
export function validateEncryptedKeyAddress(input: string | ShellEncryptedKey): ParsedShellKeystore {
  const parsed = parseEncryptedKey(input);
  const declared = normalizeShellAddress(parsed.raw.address);
  if (declared !== parsed.canonicalAddress) {
    throw new Error("keystore address mismatch: declared=" + declared + " derived=" + parsed.canonicalAddress);
  }
  return parsed;
}

/**
 * Serialise a keystore to a pretty-printed JSON string.
 *
 * @param input - Keystore JSON string or object.
 * @returns Indented JSON string (2-space indent).
 */
export function exportEncryptedKeyJson(input: string | ShellEncryptedKey): string {
  return JSON.stringify(typeof input === "string" ? JSON.parse(input) : input, null, 2);
}

/**
 * Assert that a {@link ShellSigner} corresponds to the given keystore.
 *
 * Checks that the signature algorithm and derived address both match.
 *
 * @param signer - The signer to verify.
 * @param keystore - The parsed keystore to compare against.
 * @throws {Error} If the algorithm or address does not match.
 *
 * @example
 * ```typescript
 * import { assertSignerMatchesKeystore, validateEncryptedKeyAddress, type ShellSigner } from "shell-sdk";
 *
 * export function checkSigner(signer: ShellSigner, json: string) {
 *   const parsed = validateEncryptedKeyAddress(json);
 *   assertSignerMatchesKeystore(signer, parsed);
 * }
 * ```
 */
export function assertSignerMatchesKeystore(signer: ShellSigner, keystore: ParsedShellKeystore): void {
  if (canonicalSignatureType(signer.signatureType) !== keystore.signatureType) {
    throw new Error("algorithm mismatch: signer=" + signer.signatureType + " keystore=" + keystore.signatureType);
  }
  const addr = signer.getAddress();
  if (addr !== keystore.canonicalAddress) {
    throw new Error("address mismatch: signer=" + addr + " keystore=" + keystore.canonicalAddress);
  }
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error("invalid hex");
  const buf = new Uint8Array(hex.length / 2);
  for (let i = 0; i < buf.length; i++) buf[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return buf;
}

/**
 * Decrypt a Shell keystore file and return a ready-to-use {@link ShellSigner}.
 *
 * **KDF**: argon2id (parameters from `kdf_params`)
 * **Cipher**: xchacha20-poly1305 (24-byte nonce from `cipher_params`)
 * **Plaintext layout (v1)**: secret key bytes only (sk-only format).
 * The public key is read from the `public_key` JSON field directly.
 *
 * @param input - Keystore JSON string or object.
 * @param password - The passphrase used to encrypt the key.
 * @returns A fully configured `ShellSigner` ready for signing transactions.
 * @throws {Error} If the KDF or cipher is unsupported.
 * @throws {Error} If decryption fails (wrong password or corrupt ciphertext).
 *
 * Call `signer.dispose()` as soon as you are done signing so the in-memory
 * secret key copy can be zeroed. For one-shot workflows, prefer
 * {@link withDecryptedKeystoreSigner} to decrypt, sign, and dispose in one pass.
 *
 * @example
 * ```typescript
 * import { decryptKeystore, type ShellTransactionRequest } from "shell-sdk";
 *
 * export async function signTransfer(json: string, password: string, tx: ShellTransactionRequest) {
 *   const signer = await decryptKeystore(json, password);
 *   try {
 *     // Wait for signing to finish before disposing of the signer.
 *     return await signer.buildSignedTransaction({ tx, includePublicKey: true });
 *   } finally {
 *     signer.dispose();
 *   }
 * }
 * ```
 */
export async function decryptKeystore(
  input: string | ShellEncryptedKey,
  password: string,
): Promise<ShellSigner> {
  const raw = parseRawEncryptedKey(input);
  validateDecryptEnvelope(raw);
  const parsed = validateEncryptedKeyAddress(raw);
  const ek = parsed.raw;

  const salt = hexToBytes(ek.kdf_params.salt);
  const nonce = hexToBytes(ek.cipher_params.nonce);
  const ciphertext = hexToBytes(ek.ciphertext);

  // Convert password to Uint8Array so the sensitive bytes can be zeroed after
  // use. (The original immutable string cannot be wiped, but we avoid keeping a
  // mutable copy alive and feed the byte view directly into the KDF.)
  const passwordBytes = new TextEncoder().encode(password);

  try {
    // Derive as binary (not hex) so the key material exists only as a clearable
    // Uint8Array and never as an immutable hex string.
    const derivedKey = await argon2id({
      password: passwordBytes,
      salt,
      iterations: ek.kdf_params.t_cost,
      memorySize: ek.kdf_params.m_cost,
      parallelism: ek.kdf_params.p_cost,
      hashLength: 32,
      outputType: "binary",
    });

    try {
      const chacha = xchacha20poly1305(derivedKey, nonce);
      // Plaintext is sk-only; public key comes from the JSON `public_key` field.
      const secretKey = chacha.decrypt(ciphertext);
      try {
        const adapter = adapterFromKeyPair(parsed.signatureType, parsed.publicKey, secretKey);
        return new ShellSigner(parsed.signatureType, adapter);
      } finally {
        secretKey.fill(0);
      }
    } finally {
      derivedKey.fill(0);
    }
  } finally {
    // Clear the password from memory
    passwordBytes.fill(0);
  }
}

/**
 * Decrypt a keystore, run a callback, then dispose the signer in a `finally` block.
 *
 * This is the preferred pattern for short-lived signing operations because the
 * decrypted secret key only lives for the duration of the callback.
 */
export async function withDecryptedKeystoreSigner<T>(
  input: string | ShellEncryptedKey,
  password: string,
  fn: (signer: ShellSigner) => Promise<T> | T,
): Promise<T> {
  const signer = await decryptKeystore(input, password);
  try {
    return await fn(signer);
  } finally {
    signer.dispose();
  }
}
