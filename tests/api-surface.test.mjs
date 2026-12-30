import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as root from 'shell-sdk';
import * as signer from 'shell-sdk/signer';
import * as transactions from 'shell-sdk/transactions';

test('stable root exports exclude low-level internals', () => {
  const stableExports = [
    'MlDsa65Adapter',
    'ShellSigner',
    'assertSignerMatchesKeystore',
    'buildTransferTransaction',
    'createShellProvider',
    'decryptKeystore',
    'generateMlDsa65KeyPair',
    'hashTransaction',
    'normalizePqAddress',
    'parseEncryptedKey',
    'signatureTypeFromKeyType',
  ];

  for (const exportName of stableExports) {
    assert.ok(exportName in root, `expected root export ${exportName}`);
  }

  assert.equal('hexBytes' in root, false);
  assert.equal('KEY_TYPE_TO_SIGNATURE_TYPE' in root, false);
  assert.equal('SIGNATURE_TYPE_IDS' in root, false);
});

test('subpath exports retain advanced helpers', () => {
  assert.equal(typeof transactions.hexBytes, 'function');
  assert.equal(typeof signer.KEY_TYPE_TO_SIGNATURE_TYPE, 'object');
  assert.equal(typeof signer.SIGNATURE_TYPE_IDS, 'object');
});

test('root type declarations re-export provider public types', async () => {
  const declarations = await readFile(new URL('../dist/index.d.ts', import.meta.url), 'utf8');

  assert.match(declarations, /type ShellChainConfig/);
  assert.match(declarations, /type ShellPublicClient/);
});

test('TypeScript checks public API fixtures, README examples and selected JSDoc examples', async (t) => {
  // Keep each marked example in its own module inside the package for self-referencing imports.
  const dir = await mkdtemp(fileURLToPath(new URL('./examples-', import.meta.url)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const examples = [];
  for (const name of [
    'README', 'provider', 'address', 'adapters', 'keystore', 'signer',
    'hdwallet', 'types', 'session', 'system-contracts', 'transactions',
  ]) {
    const isReadme = name === 'README';
    const path = isReadme ? '../README.md' : `../dist/${name}.d.ts`;
    const text = await readFile(new URL(path, import.meta.url), 'utf8');
    const source = isReadme ? text : text.replace(/^[ \t]*\* ?/gm, '');
    const marker = isReadme ? /<!-- typecheck -->/g : /@example\b/g;
    const matches = [...source.matchAll(marker)];
    assert.ok(matches.length > 0, `expected standalone TypeScript examples in ${name}`);
    for (const match of matches) {
      const line = source.slice(0, match.index).split('\n').length;
      const section = source.slice(match.index + match[0].length);
      const block = section.match(/^\s*```typescript\r?\n([\s\S]*?)\r?\n```/);
      assert.ok(block, `expected a TypeScript block at ${name} line ${line}`);
      const file = join(dir, `${name}-L${line}.mts`);
      await writeFile(file, block[1]);
      examples.push(file);
    }
  }

  const result = spawnSync(process.execPath, [
    fileURLToPath(import.meta.resolve('typescript/bin/tsc')),
    '--strict', '--noEmit', '--target', 'ES2022', '--module', 'NodeNext',
    '--allowJs', '--checkJs', fileURLToPath(import.meta.url),
    fileURLToPath(new URL('./fixtures/provider-types.mts', import.meta.url)),
    ...examples,
  ], { encoding: 'utf8' });

  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('formatShellRpcTxType labels starkReward correctly', () => {
  const { formatShellRpcTxType } = root;
  assert.equal(formatShellRpcTxType({ shellType: 'starkReward' }), 'STARK Reward');
  assert.equal(formatShellRpcTxType({ shellType: 'blockGasReward' }), 'Block Reward');
  assert.equal(formatShellRpcTxType({ shellType: 'transfer' }), 'Transfer');
});

test('formatShellRpcTxType recognizes both hex cases for AA batches without overriding metadata', () => {
  for (const type of ['0x7e', '0x7E']) {
    assert.equal(root.formatShellRpcTxType({ type }), 'AA Batch');
    assert.equal(root.formatShellRpcTxType({ type, to: null }), 'AA Batch');
    assert.equal(root.formatShellRpcTxType({ type, hasInput: true }), 'AA Batch');
    assert.equal(root.formatShellRpcTxType({ type, shellType: 'transfer' }), 'Transfer');
  }
});

test('formatShellRpcTxType recognizes block rewards without Shell metadata', () => {
  assert.equal(root.formatShellRpcTxType({ type: '0x80' }), 'Block Reward');
  assert.equal(root.formatShellRpcTxType({ type: '0x80', to: null }), 'Block Reward');
});

test('formatShellRpcTxType recognizes STARK rewards even with proof input', () => {
  assert.equal(root.formatShellRpcTxType({ type: '0x81', input: '0x01' }), 'STARK Reward');
  assert.equal(root.formatShellRpcTxType({ type: '0x81', hasInput: true }), 'STARK Reward');
});

test('formatShellRpcTxType prefers explicit metadata to reward type codes', () => {
  assert.equal(root.formatShellRpcTxType({ type: '0x80', rewardKind: 'starkReward' }), 'STARK Reward');
  assert.equal(root.formatShellRpcTxType({ type: '0x81', shellType: 'transfer' }), 'Transfer');
});

test('ShellRpcTransaction accepts decodedInput field (v0.22+ fixture)', () => {
  /** @type {import('shell-sdk').ShellRpcTransaction} */
  const settlementTx = {
    hash: '0xabcdef01',
    from: '0x1111111111111111111111111111111111111111111111111111111111111111',
    to: null,
    value: '0x0',
    gas: '0x0',
    gasPrice: '0x0',
    nonce: '0x0',
    input: '0x01000000',
    chainId: '0x67932',
    type: '0x80',
    shellType: 'starkReward',
    rewardKind: 'starkReward',
    rewardLayer: '0x1',
    rewardSourceHash: '0xdeadbeef',
    originalSize: '0x1000',
    compressedSize: '0x400',
    decodedInput: {
      layer: 1,
      blockNumber: 58,
      startBlock: 0,
      endBlock: 58,
      nSigs: 120,
      compressedSize: 1024,
      originalSize: 4096,
      settlementTxHash: '0xabcdef01',
    },
  };

  assert.equal(settlementTx.decodedInput?.layer, 1);
  assert.equal(settlementTx.decodedInput?.startBlock, 0);
  assert.equal(settlementTx.decodedInput?.endBlock, 58);
  assert.equal(settlementTx.decodedInput?.compressedSize, 1024);
  assert.equal(settlementTx.decodedInput?.originalSize, 4096);
});

test('ShellRpcTransaction allows null decodedInput for non-settlement txs', () => {
  /** @type {import('shell-sdk').ShellRpcTransaction} */
  const transferTx = {
    hash: '0x1234',
    from: '0x2222222222222222222222222222222222222222222222222222222222222222',
    to: '0x3333333333333333333333333333333333333333333333333333333333333333',
    value: '0xde0b6b3a7640000',
    gas: '0x5208',
    gasPrice: '0x1',
    nonce: '0x1',
    input: '0x',
    chainId: '0x67932',
    type: '0x2',
    decodedInput: null,
  };
  assert.equal(transferTx.decodedInput, null);
});


// ---------------------------------------------------------------------------
// validateRpcUrl — SSRF guard (IPv4 + IPv6)
// ---------------------------------------------------------------------------

test('validateRpcUrl rejects malformed endpoints without echoing the URL', () => {
  const url = 'https://rpc.example.com:invalid/private-path?key=example-value';
  assert.throws(() => root.validateRpcUrl(url), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /Invalid RPC URL/);
    assert.doesNotMatch(error.message, /rpc\.example\.com|private-path|example-value/);
    return true;
  });
});

test('validateRpcUrl accepts valid https URLs', () => {
  assert.doesNotThrow(() => root.validateRpcUrl('https://mainnet.shell.org'));
  assert.doesNotThrow(() => root.validateRpcUrl('https://rpc.example.com:8545'));
  assert.doesNotThrow(() => root.validateRpcUrl('wss://rpc.example.com:8547'));
});

test('validateRpcUrl accepts http/ws for localhost', () => {
  assert.doesNotThrow(() => root.validateRpcUrl('http://localhost:8545'));
  assert.doesNotThrow(() => root.validateRpcUrl('http://127.0.0.1:8545'));
  assert.doesNotThrow(() => root.validateRpcUrl('ws://localhost:8547'));
  assert.doesNotThrow(() => root.validateRpcUrl('http://[::1]:8545'));
});

test('validateRpcUrl blocks IPv4 private ranges', () => {
  assert.throws(() => root.validateRpcUrl('https://10.0.0.1:8545'),    /private IP/);
  assert.throws(() => root.validateRpcUrl('https://172.16.0.1:8545'),  /private IP/);
  assert.throws(() => root.validateRpcUrl('https://192.168.1.1:8545'), /private IP/);
  assert.throws(() => root.validateRpcUrl('https://169.254.169.254'),  /private IP/);
});

test('validateRpcUrl blocks IPv6 link-local and unique-local addresses', () => {
  // Link-local fe80::/10
  assert.throws(() => root.validateRpcUrl('https://[fe80::1]:8545'),   /private IP/);
  assert.throws(() => root.validateRpcUrl('https://[fe80::dead:beef]:8545'), /private IP/);
  // Unique-local fc00::/7
  assert.throws(() => root.validateRpcUrl('https://[fc00::1]:8545'),   /private IP/);
  assert.throws(() => root.validateRpcUrl('https://[fd00::1]:8545'),   /private IP/);
  // IPv4-mapped link-local
  assert.throws(() => root.validateRpcUrl('https://[::ffff:169.254.169.254]'), /private IP/);
});

test('an empty rpcWsUrl override is rejected even when the chain has a default', () => {
  assert.throws(() => root.createShellWsClient({ rpcWsUrl: '' }), /rpcWsUrl must not be empty/);
});

test('WebSocket overrides reject URL fragments without echoing the endpoint', () => {
  for (const rpcWsUrl of ['ws://localhost:8546/#', 'wss://rpc.example.com/private?key=secret#section']) {
    assert.throws(() => root.createShellWsClient({ rpcWsUrl }), {
      message: 'rpcWsUrl must not contain a URL fragment.',
    });
  }
});

test('WebSocket fragment checks apply only to the selected endpoint', () => {
  const chain = {
    ...root.shellDevnet,
    rpcUrls: { default: { http: [], webSocket: ['wss://rpc.example.com/#section'] } },
  };
  assert.throws(() => root.createShellWsClient({ chain }), /rpcWsUrl.*fragment/);
  const rpcWsUrl = 'wss://rpc.example.com/path%23value?channel=a%23b';
  assert.doesNotThrow(() => root.createShellWsClient({ chain, rpcWsUrl }));
});

test('a custom HTTP-only chain needs an explicit WebSocket endpoint', () => {
  const chain = {
    ...root.shellDevnet,
    rpcUrls: { default: { http: ['https://rpc.example.com', 'https://backup.example.com'] } },
  };

  assert.equal(root.createShellProvider({ chain }).rpcHttpUrl, 'https://rpc.example.com');
  assert.throws(() => root.createShellWsClient({ chain }), /does not define a default WebSocket RPC URL.*rpcWsUrl/);
  assert.doesNotThrow(() => root.createShellWsClient({ chain, rpcWsUrl: 'wss://rpc.example.com' }));
});

test('a chain without a default HTTP endpoint needs an explicit rpcHttpUrl', () => {
  const chain = {
    ...root.shellDevnet,
    rpcUrls: { default: { http: [], webSocket: ['wss://rpc.example.com'] } },
  };
  const rpcHttpUrl = 'https://rpc.example.com';

  for (const create of [root.createShellPublicClient, root.createShellProvider]) {
    assert.throws(() => create({ chain }), /default HTTP RPC URL.*rpcHttpUrl/);
  }
  assert.equal(root.createShellPublicClient({ chain, rpcHttpUrl }).transport.url, rpcHttpUrl);
  assert.equal(root.createShellProvider({ chain, rpcHttpUrl }).rpcHttpUrl, rpcHttpUrl);
});

test('HTTP factories reject WebSocket overrides without echoing the URL', () => {
  for (const rpcHttpUrl of ['ws://localhost:8546', 'wss://rpc.example.com/private-path']) {
    for (const create of [root.createShellPublicClient, root.createShellProvider]) {
      assert.throws(() => create({ rpcHttpUrl }), (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /rpcHttpUrl must use http or https/);
        assert.doesNotMatch(error.message, /localhost|rpc\.example\.com|private-path/);
        return true;
      });
    }
    assert.doesNotThrow(() => root.createShellWsClient({ rpcWsUrl: rpcHttpUrl }));
  }
});

test('HTTP factories validate the selected endpoint when the chain default is a WebSocket URL', () => {
  const chain = {
    ...root.shellDevnet,
    rpcUrls: { default: { http: ['wss://rpc.example.com'] } },
  };
  for (const create of [root.createShellPublicClient, root.createShellProvider]) {
    assert.throws(() => create({ chain }), /rpcHttpUrl must use http or https/);
    assert.doesNotThrow(() => create({ chain, rpcHttpUrl: 'https://rpc.example.com' }));
  }
});
