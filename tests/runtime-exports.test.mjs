import assert from 'node:assert/strict';
import test from 'node:test';

import * as root from 'shell-sdk';
import * as adapters from 'shell-sdk/adapters';
import * as address from 'shell-sdk/address';
import * as keystore from 'shell-sdk/keystore';
import * as provider from 'shell-sdk/provider';
import * as signer from 'shell-sdk/signer';
import * as transactions from 'shell-sdk/transactions';

test('stable root exports match the public subpath implementations', () => {
  const stableExports = {
    MlDsa65Adapter: adapters.MlDsa65Adapter,
    ShellSigner: signer.ShellSigner,
    assertSignerMatchesKeystore: keystore.assertSignerMatchesKeystore,
    buildTransferTransaction: transactions.buildTransferTransaction,
    createShellProvider: provider.createShellProvider,
    decryptKeystore: keystore.decryptKeystore,
    generateMlDsa65KeyPair: adapters.generateMlDsa65KeyPair,
    hashTransaction: transactions.hashTransaction,
    normalizePqAddress: address.normalizePqAddress,
    parseEncryptedKey: keystore.parseEncryptedKey,
    signatureTypeFromKeyType: signer.signatureTypeFromKeyType,
  };

  for (const [name, implementation] of Object.entries(stableExports)) {
    assert.equal(typeof implementation, 'function', `expected public function or class ${name}`);
    assert.equal(Reflect.get(root, name), implementation, `mismatched root export ${name}`);
  }
});

test('stable root exports exclude low-level internals', () => {
  assert.equal('hexBytes' in root, false);
  assert.equal('KEY_TYPE_TO_SIGNATURE_TYPE' in root, false);
  assert.equal('SIGNATURE_TYPE_IDS' in root, false);
});

test('subpath exports retain advanced helpers', () => {
  assert.equal(typeof transactions.hexBytes, 'function');
  assert.equal(typeof signer.KEY_TYPE_TO_SIGNATURE_TYPE, 'object');
  assert.equal(typeof signer.SIGNATURE_TYPE_IDS, 'object');
});
