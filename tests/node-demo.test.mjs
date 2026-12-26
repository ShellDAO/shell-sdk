import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

test('the Node demo queries SHELL_RPC_URL and signs a verifiable transaction without broadcasting', () => {
  const endpoint = 'http://127.0.0.1:19545/demo';
  const result = spawnSync(process.execPath, ['--input-type=module'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, SHELL_RPC_URL: endpoint },
    encoding: 'utf8',
    input: `
      import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
      import { ShellSigner, hashTransaction } from 'shell-sdk';

      const build = ShellSigner.prototype.buildSignedTransaction;
      ShellSigner.prototype.buildSignedTransaction = async function (options) {
        const signed = await build.call(this, options);
        const hash = hashTransaction(signed.tx, signed.signature.sig_type);
        const valid = ml_dsa65.verify(
          Uint8Array.from(signed.signature.data), hash, Uint8Array.from(signed.sender_pubkey),
        );
        console.log('Verified', signed.signature.sig_type, valid);
        return signed;
      };

      globalThis.fetch = async (url, init) => {
        const { id, method } = JSON.parse(init.body);
        console.log('RPC', method, String(url));
        return Response.json({ jsonrpc: '2.0', id, result: '0x2a' });
      };
      await import('./examples/minimal-dapp/node-demo.mjs');
    `,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.match(/^RPC .+$/gm), [`RPC eth_getBalance ${endpoint}`]);
  assert.match(result.stdout, /^Verified ML-DSA-65 true$/m);
  assert.match(result.stdout, /Balance \(wei\): 42/);
});

test('the README Quick start signs a transfer offline', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const section = readme.split(/^## Quick start\r?$/m)[1]?.split(/^## /m)[0];
  const example = section?.match(/^```javascript\r?\n([\s\S]*?)\r?\n```\r?$/m);
  assert.ok(example, 'expected a JavaScript example in the Quick start section');

  const result = spawnSync(process.execPath, ['--input-type=module'], {
    cwd: new URL('../', import.meta.url),
    env: {},
    encoding: 'utf8',
    timeout: 10_000,
    input: `
      globalThis.fetch = () => { throw new Error('Unexpected fetch in offline example'); };
      console.log = (value) => process.stdout.write(JSON.stringify(value));
      ${example[1]}
    `,
  });

  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const { from, to, signatureBytes } = JSON.parse(result.stdout);
  assert.match(from, /^0x[0-9a-f]{64}$/);
  assert.match(to, /^0x[0-9a-f]{64}$/);
  assert.notEqual(from, to);
  assert.ok(Number.isSafeInteger(signatureBytes) && signatureBytes > 0);
});

async function readTypeScriptExample(heading) {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const section = readme.split(`**${heading}**`)[1]?.split(/^\*\*/m)[0];
  const example = section?.match(/^```typescript\r?\n([\s\S]*?)\r?\n```\r?$/m);
  assert.ok(example, `expected a TypeScript example in the ${heading} section`);
  return ts.transpile(example[1], { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 });
}

test('the README read-only example reuses the history range and skips empty lookups', async () => {
  const code = await readTypeScriptExample('Read-only example');
  const hash = '0x' + '55'.repeat(32);
  const cursor = '0x000000000000002900000001';

  for (const populated of [false, true]) {
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      cwd: new URL('../', import.meta.url),
      env: {},
      encoding: 'utf8',
      timeout: 10_000,
      input: `
        import { createJsonRpcFetchMock } from './tests/helpers.mjs';
        const { fetchMock } = createJsonRpcFetchMock();
        const history = [];
        const summaries = [];
        globalThis.fetch = async (url, init) => {
          const { id, method, params } = JSON.parse(init.body);
          if (method === 'eth_blockNumber' || method === 'eth_getBalance') {
            return Response.json({ jsonrpc: '2.0', id, result: '0x2a' });
          }
          if (method === 'shell_getTransactionSummary') summaries.push(params);
          if (method === 'shell_getTransactionsByAddressV2') {
            history.push(params);
            if (${populated} && history.length === 1) {
              return Response.json({ jsonrpc: '2.0', id, result: {
                fromBlock: '0x0', toBlock: '0x2a', items: [{ hash: '${hash}' }],
                nextCursor: '${cursor}', hasMore: true,
              } });
            }
          }
          return fetchMock(url, init);
        };
        ${code}
        console.log(JSON.stringify({ history, summaries }));
      `,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    const { history, summaries } = JSON.parse(result.stdout);
    assert.equal(history.length, populated ? 2 : 1);
    assert.deepEqual(summaries, populated ? [[hash, { includeReceipt: true }]] : []);
    if (populated) {
      const [address, options] = history[0];
      assert.deepEqual(history[1], [address, { ...options, cursor, fromBlock: 0, toBlock: 42 }]);
    }
  }
});

function runProviderExample(code, responses) {
  const queues = Object.entries(responses).map(([method, reply]) => [method, Array.isArray(reply) ? reply : [reply]]);
  const result = spawnSync(process.execPath, ['--input-type=module'], {
    cwd: new URL('../', import.meta.url),
    env: {},
    encoding: 'utf8',
    timeout: 10_000,
    input: `
      import assert from 'node:assert/strict';
      const replies = new Map(${JSON.stringify(queues)});
      globalThis.fetch = async (_, init) => {
        const { id, method, params } = JSON.parse(init.body);
        assert.ok(replies.has(method), 'Unexpected RPC method ' + method);
        const queue = replies.get(method);
        // viem omits params for eth_blockNumber. The SDK sends [] for its no-argument methods.
        const { params: expectedParams = method === 'eth_blockNumber' ? undefined : [], ...reply } = queue.shift();
        assert.deepEqual(params, expectedParams);
        if (!queue.length) replies.delete(method);
        return Response.json({ jsonrpc: '2.0', id, ...reply });
      };
      console.log = (value) => process.stdout.write(JSON.stringify(value));
      ${code}
      assert.deepEqual([...replies.keys()], []);
    `,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('the README pins the legacy history range and requests page one only when needed', async () => {
  const code = await readTypeScriptExample('Paginating address history on older nodes');
  const address = '0x' + '0'.repeat(63) + '1';
  for (const [total, pages] of [[0, [0]], [50, [0]], [51, [0, 1]]]) {
    // Older nodes can omit both block bounds from the response.
    const history = pages.map((page) => ({
      params: [address, 0, 42, page, 50],
      result: {
        address, page, limit: 50, total,
        transactions: Array.from({ length: Math.min(50, total - page * 50) }, (_, i) => ({
          hash: '0x' + (page * 50 + i).toString(16).padStart(64, '0'),
        })),
      },
    }));
    assert.equal(runProviderExample(code + '\nconsole.log(second?.page ?? null);', {
      eth_blockNumber: { result: '0x2a' },
      shell_getTransactionsByAddress: history,
    }), pages[1] ?? null);
  }
});

test('the README queries receipts by block hash and skips missing blocks', async () => {
  const code = await readTypeScriptExample('Block receipts');
  const hash = '0x' + 'ab'.repeat(32);
  const params = ['latest', 'summary'];
  for (const result of [null, { hash: null }]) {
    assert.deepEqual(runProviderExample(code, {
      shell_getBlockByNumber: { params, result },
    }), { blockHash: null, receiptCount: null });
  }
  for (const receipts of [[], [{ blockHash: hash }]]) {
    assert.deepEqual(runProviderExample(code, {
      shell_getBlockByNumber: { params, result: { hash } },
      eth_getBlockReceipts: { params: [hash], result: receipts },
    }), { blockHash: hash, receiptCount: receipts.length });
  }
});

test('the README node metrics example distinguishes missing values from zero and false', async () => {
  const code = await readTypeScriptExample('Node runtime metrics');
  const legacy = { version: 'ShellChain/v0.18.0/rust', chain_id: '42', block_height: 12, peer_id: '', peer_count: 3 };
  const cases = [
    {
      node: legacy,
      profile: { error: { code: -32003, message: 'storage profile not configured on this node' } },
      expected: { height: 12, pending: 'unknown', uptimeSeconds: 'unknown', mining: 'unknown', baseFee: 'unknown', storageProfile: 'unknown' },
    },
    {
      node: { ...legacy, blockHeight: 12, txPoolSize: 0, uptime: 0, isMining: false, baseFee: '0x3b9aca00' },
      profile: { result: { profile: 'pruned' } },
      expected: { height: 12, pending: 0, uptimeSeconds: 0, mining: false, baseFee: '0x3b9aca00', storageProfile: 'pruned' },
    },
  ];

  for (const { node, profile, expected } of cases) {
    assert.deepEqual(runProviderExample(code, {
      shell_getNodeInfo: { result: node },
      shell_getStorageProfile: profile,
    }), expected);
  }
});

test('the README statistics example preserves large gas totals and legacy metrics', async () => {
  const code = await readTypeScriptExample('Network and chain statistics');
  assert.deepEqual(runProviderExample(code, {
    shell_getNetworkStats: { result: { peerCount: 0 } },
    shell_getChainStats: { result: { totalTransactions: 42, avgBlockTime: 2.5, gasUsedTotal: '0x20000000000001' } },
  }), { peers: 0, transactions: 42, averageBlockSeconds: 2.5, gasUsed: '9007199254740993' });

  assert.deepEqual(runProviderExample(code, {
    shell_getNetworkStats: { result: { peer_count: 3 } },
    shell_getChainStats: { result: { total_transactions: 0, avg_block_time: 0 } },
  }), { peers: 3, transactions: 0, averageBlockSeconds: 0, gasUsed: 'unknown' });
});
