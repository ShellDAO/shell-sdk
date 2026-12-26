import assert from 'node:assert/strict';
import test from 'node:test';

import {
  derivePqAddressFromPublicKey,
  deriveShellAddressFromPublicKey,
  isShellAddress,
  normalizeShellAddress,
  shellAddressToBytes,
} from '../dist/address.js';

test('address decoding rejects a single-element array instead of returning zero bytes', () => {
  const address = '0x' + 'Ab'.repeat(32);
  assert.deepEqual(shellAddressToBytes(address), new Uint8Array(32).fill(0xab));
  assert.equal(normalizeShellAddress(address), address.toLowerCase());
  assert.throws(() => shellAddressToBytes([address]), /expected 0x \+ 64-char hex address/);
});

test('address helpers reject non-strings without converting them to text', () => {
  const address = '0x' + 'ab'.repeat(32);
  const coercible = { toString: () => assert.fail('unexpected address coercion') };
  for (const value of [[address], new String(address), coercible, null, undefined]) {
    assert.equal(isShellAddress(value), false);
    assert.throws(() => normalizeShellAddress(value), /expected a 0x \+ 64-char hex address/);
    assert.throws(() => shellAddressToBytes(value), /expected 0x \+ 64-char hex address/);
  }
});

test('deriveShellAddressFromPublicKey rejects non-byte algorithm ids', () => {
  const publicKey = new Uint8Array([1, 2, 3]);

  assert.throws(() => deriveShellAddressFromPublicKey(publicKey, -1), /invalid algorithm id/);
  assert.throws(() => deriveShellAddressFromPublicKey(publicKey, 256), /invalid algorithm id/);
  assert.throws(() => deriveShellAddressFromPublicKey(publicKey, 1.5), /invalid algorithm id/);
  assert.throws(() => deriveShellAddressFromPublicKey(publicKey, Number.NaN), /invalid algorithm id/);
});

test('derivePqAddressFromPublicKey legacy alias keeps algorithm id validation', () => {
  const publicKey = new Uint8Array([1, 2, 3]);

  assert.throws(() => derivePqAddressFromPublicKey(publicKey, 1.5), /invalid algorithm id/);
});
