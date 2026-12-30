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
  const section = readme.split(/^(?=#|\*\*)/m).find((part) => {
    const title = part.split('\n', 1)[0].trim();
    return title === `**${heading}**` || title === `### ${heading}`;
  });
  const example = section?.match(/^```typescript\r?\n([\s\S]*?)\r?\n```\r?$/m);
  assert.ok(example, `expected a TypeScript example in the ${heading} section`);
  return ts.transpile(example[1], { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 });
}

test('the README read-only example reuses the history range and skips empty lookups', async () => {
  const code = await readTypeScriptExample('Read-only example');
  const hash = '0x' + '55'.repeat(32);
  const cursor = '0x000000000000002900000001';

  // An indexed page can have a continuation even if no transactions resolved.
  for (const [populatedPage, hasMore] of [[null, false], [1, true], [2, true], [null, true]]) {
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
          if (method === 'shell_getAddressSummary' || method === 'shell_getTransactionsByAddressV2') {
            const isSummary = method === 'shell_getAddressSummary';
            if (!isSummary) history.push(params);
            const hasMore = isSummary && ${hasMore};
            const page = {
              address: params[0], fromBlock: '0x0', toBlock: '0x2a', direction: 'desc',
              limit: isSummary ? params[1].recentLimit : params[1].limit,
              items: (isSummary ? 1 : 2) === ${populatedPage} ? [{ hash: '${hash}' }] : [],
              nextCursor: hasMore ? '${cursor}' : null, hasMore,
            };
            const result = isSummary ? { recentTransactions: page } : page;
            return Response.json({ jsonrpc: '2.0', id, result });
          }
          return fetchMock(url, init);
        };
        ${code}
        console.log(JSON.stringify({ address, history, summaries, blockTimestamp }));
      `,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    const { address, history, summaries, blockTimestamp } = JSON.parse(result.stdout);
    const populated = populatedPage !== null;
    assert.equal(blockTimestamp, populated ? '0x1' : null);
    const needsNextPage = hasMore && populatedPage !== 1;
    assert.deepEqual(history, needsNextPage ? [[address, {
      cursor, fromBlock: 0, toBlock: 42, direction: 'desc', limit: 50, detail: 'summary', includeTotal: false,
    }]] : []);
    assert.deepEqual(summaries, populated ? [[hash, { includeReceipt: true }]] : []);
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

test('the README minimal dApp requests only the first page and reports the full total', async () => {
  const code = await readTypeScriptExample('Minimal dApp flow');
  const address = '0x' + '9a3f'.repeat(16);
  for (const total of [0, 12]) {
    const transactions = Array.from({ length: Math.min(total, 10) }, (_, i) => ({
      hash: '0x' + (total - i).toString(16).padStart(64, '0'),
    }));
    assert.deepEqual(runProviderExample(code, {
      shell_getTransactionsByAddress: {
        params: [address, null, null, 0, 10],
        result: { address, page: 0, limit: 10, total, transactions },
      },
    }), { recent: transactions, total });
  }
});

test('the README requests address history hashes and preserves pagination on V2 and legacy nodes', async () => {
  const code = await readTypeScriptExample('Fetching address history as hashes');
  const address = '0x' + '1'.padStart(64, '0');
  const hashes = ['0x' + 'bb'.repeat(32), '0x' + 'aa'.repeat(32)];
  const cursor = '0x000000000000002900000001';
  const params = [address, {
    fromBlock: null, toBlock: null, cursor: null, limit: 2,
    direction: 'desc', detail: 'hashes', includeTotal: false,
  }];

  assert.deepEqual(runProviderExample(code, {
    shell_getTransactionsByAddressV2: {
      params, result: { address, items: hashes, hasMore: true, nextCursor: cursor },
    },
  }), { hashes, hasMore: true, nextCursor: cursor });

  assert.deepEqual(runProviderExample(code, {
    shell_getTransactionsByAddressV2: { params, error: { code: -32601, message: 'Method not found' } },
    shell_getTransactionsByAddress: {
      params: [address, null, null, 0, 2],
      result: { address, limit: 2, total: 3, transactions: hashes.map((hash) => ({ hash })) },
    },
  }), { hashes, hasMore: true, nextCursor: null });
});

test('the README pins the legacy history range and visits every indexed page', async () => {
  const code = await readTypeScriptExample('Paginating address history on older nodes');
  const address = '0x' + '0'.repeat(63) + '1';
  for (const [total, pageSizes, fields, limit = 50] of [
    [0, [0], {}],
    [50, [50], {}],
    [51, [50, 1], { timestamp: '0x2a', gasPrice: '0x0' }],
    // The node caps the limit and cannot resolve the middle page's hashes.
    [6, [2, 0, 2], {}, 2],
  ]) {
    // Older nodes can omit both block bounds from the response.
    const history = pageSizes.map((length, page) => ({
      params: [address, 0, 42, page, 50],
      result: {
        address, page, limit, total,
        transactions: Array.from({ length }, (_, i) => ({
          hash: '0x' + (page * limit + i).toString(16).padStart(64, '0'),
          ...fields,
        })),
      },
    }));
    assert.deepEqual(runProviderExample(code, {
      eth_blockNumber: { result: '0x2a' },
      shell_getTransactionsByAddress: history,
    }), {
      indexed: total,
      resolved: pageSizes.reduce((sum, size) => sum + size, 0),
      timestamp: fields.timestamp ?? null,
      gasPrice: fields.gasPrice ?? null,
    });
  }
});

test('the README follows nextStart exactly and stops without a continuation', async () => {
  const code = await readTypeScriptExample('Paginating block ranges');
  const options = { direction: 'desc', limit: 2, txDetail: 'summary', txLimit: 0 };
  for (const nextStart of [null, undefined, '0x0', '0x20000000000001']) {
    const start = BigInt(nextStart ?? 0) + (nextStart == null ? 1n : 2n);
    const blocks = [
      { number: '0x' + start.toString(16), size: '0x400', sigAggregateProofSize: 128 },
      { number: '0x' + (start - 1n).toString(16) },
    ];
    const pages = [{
      params: ['latest', options],
      result: { start: 'latest', direction: 'desc', limit: 2, blocks, nextStart },
    }];
    if (nextStart != null) {
      pages.push({
        params: [nextStart, options],
        result: { start: nextStart, direction: 'desc', limit: 2, blocks: [{ number: nextStart }] },
      });
    }
    assert.deepEqual(runProviderExample(code + '\nconsole.log([second?.start ?? null, sizes]);', {
      shell_getBlocksRange: pages,
    }), [nextStart ?? null, [
      { blockBytes: '1024', proofBytes: 128 },
      { blockBytes: null, proofBytes: null },
    ]]);
  }
});

test('the README loads full transactions only for the newest nonempty block with a hash', async () => {
  const code = await readTypeScriptExample('Loading a block by hash');
  const params = ['latest', { direction: 'desc', limit: 10, txDetail: 'summary', txLimit: 1 }];
  const hash = '0x' + 'ab'.repeat(32);
  const txHash = '0x' + '55'.repeat(32);
  const empty = { hash: '0x' + 'cc'.repeat(32), transactions: [] };
  const missingHash = { transactions: [{ hash: txHash }] };
  assert.equal(runProviderExample(code, {
    shell_getBlocksRange: { params, result: { start: 'latest', direction: 'desc', blocks: [empty, missingHash] } },
  }), null);

  const blocks = [
    empty,
    { hash, transactions: [{ hash: txHash }] },
    { hash: '0x' + 'dd'.repeat(32), transactions: [{ hash: '0x' + '66'.repeat(32) }] },
  ];
  const fullBlock = { hash, transactions: [{ hash: txHash }, { hash: '0x' + '77'.repeat(32) }] };
  for (const result of [null, fullBlock]) {
    assert.deepEqual(runProviderExample(code, {
      shell_getBlocksRange: { params, result: { start: 'latest', direction: 'desc', blocks } },
      shell_getBlockByHash: { params: [hash, 'full'], result },
    }), result?.transactions ?? null);
  }
});

test('the README queries receipts by block hash and skips missing blocks', async () => {
  const code = await readTypeScriptExample('Block receipts');
  const hash = '0x' + 'ab'.repeat(32);
  const params = ['latest', { direction: 'desc', limit: 1, txDetail: 'summary', txLimit: 0 }];
  for (const blocks of [[], [{ hash: null }]]) {
    assert.deepEqual(runProviderExample(code, {
      shell_getBlocksRange: { params, result: { start: 'latest', direction: 'desc', blocks } },
    }), { blockHash: null, receiptCount: null, emitter: null, firstTopic: null });
  }
  const address = '0x' + '44'.repeat(32);
  const topic = '0x' + '55'.repeat(32);
  const empty = { blockHash: hash, logs: [] };
  const withLog = (topics) => ({ blockHash: hash, logs: [{ address, topics, data: '0x' }] });
  for (const [receipts, emitter, firstTopic] of [
    [[], null, null],
    [[empty], null, null],
    [[withLog([])], address, null],
    [[empty, withLog([topic])], address, topic],
  ]) {
    assert.deepEqual(runProviderExample(code, {
      shell_getBlocksRange: { params, result: { start: 'latest', direction: 'desc', blocks: [{ hash, transactions: [] }] } },
      eth_getBlockReceipts: { params: [hash], result: receipts },
    }), { blockHash: hash, receiptCount: receipts.length, emitter, firstTopic });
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

test('the README block production example keeps idle rows and exact last heights', async () => {
  const code = await readTypeScriptExample('Recent block production');
  const active = '0x' + 'ab'.repeat(32);
  const idle = '0x' + 'cd'.repeat(32);
  const validators = [
    { address: active, blocksProduced: 200, lastBlockProduced: '0x20000000000001', uptime: null },
    { address: idle, blocksProduced: 0, lastBlockProduced: null, uptime: null },
  ];
  assert.deepEqual(runProviderExample(code, { shell_getValidatorVotes: { result: { validators } } }), [
    { address: active, blocksProduced: 200, lastHeight: '9007199254740993' },
    { address: idle, blocksProduced: 0, lastHeight: null },
  ]);
});

test('the README epoch example distinguishes an epoch boundary from disabled epochs', async () => {
  const code = await readTypeScriptExample('Current epoch');
  const read = (result) => runProviderExample(code, { shell_getEpochInfo: { result } });

  assert.deepEqual(read({ currentEpoch: 0, epochLength: 5, blocksInEpoch: 0, currentBlockTime: 0, activeValidators: 2 }),
    { epoch: 0, offset: 0, validators: 2, averageBlockSeconds: 0 });
  assert.deepEqual(read({ currentEpoch: 1, epochLength: 5, blocksInEpoch: 0, currentBlockTime: 2.5, activeValidators: 2 }),
    { epoch: 1, offset: 0, validators: 2, averageBlockSeconds: 2.5 });
  assert.deepEqual(read({ currentEpoch: 0, epochLength: 0, blocksInEpoch: 6, currentBlockTime: 2, activeValidators: 1 }),
    { epoch: null, offset: null, validators: 1, averageBlockSeconds: 2 });
});

test('the README finality example preserves exact heights and distinguishes zero lag from missing data', async () => {
  const code = await readTypeScriptExample('Finality lag');
  const read = (result) => runProviderExample(code, {
    shell_getFinalityInfo: { params: [], result },
  });

  assert.deepEqual(read({ currentHead: '0x20000000000001', lastFinalizedBlock: '0x0', finalityLag: 2 ** 53 }),
    { head: '9007199254740993', finalized: '0', lagBlocks: '9007199254740993' });
  assert.deepEqual(read({ currentHead: '0x2a', lastFinalizedBlock: '0x28' }),
    { head: '42', finalized: '40', lagBlocks: '2' });
  assert.deepEqual(read({ currentHead: '0x1', lastFinalizedBlock: '0x2' }),
    { head: '1', finalized: '2', lagBlocks: '0' });
  assert.deepEqual(read({ finalityLag: 0 }),
    { head: null, finalized: null, lagBlocks: '0' });
  assert.deepEqual(read({ currentHead: '0x0' }),
    { head: '0', finalized: null, lagBlocks: null });
});

test('the README consensus info example preserves false, zero and large stakes', async () => {
  const code = await readTypeScriptExample('Validator stake and weight');
  const address = '0x' + '44'.repeat(32);
  const read = (result) => runProviderExample(code, { shell_consensusInfo: { result } });

  assert.deepEqual(read({ stakeDerivedWeights: false, validators: [{ address, stake: '0x0' }] }),
    { stakeDerivedWeights: false, validators: [{ address, stake: '0' }] });
  assert.deepEqual(read({ stakeDerivedWeights: true, validators: [{ address, stake: '0x20000000000001' }] }),
    { stakeDerivedWeights: true, validators: [{ address, stake: '9007199254740993' }] });
  assert.deepEqual(read({ validators: [{ address, weight: 1 }] }),
    { stakeDerivedWeights: null, validators: [{ address, stake: null }] });
});

test('the README validator status example checks membership independently of weight', async () => {
  const code = await readTypeScriptExample('Validator status');
  const address = '0x' + '0'.repeat(63) + '1';
  const lookup = (result) => runProviderExample(code, {
    shell_getValidatorStatus: { params: [address], result },
  });

  assert.deepEqual(lookup({ isValidator: false, weight: 1, stake: '0x0' }),
    { isValidator: false, weight: 1, stake: '0' });
  assert.deepEqual(lookup({ isValidator: true, weight: 2 ** 53, stake: '0x20000000000001' }),
    { isValidator: true, weight: 'unknown', stake: '9007199254740993' });
  assert.deepEqual(lookup({ is_validator: true }),
    { isValidator: true, weight: 'unknown', stake: 'unknown' });
});

test('the README governance totals preserve large values, zero and disabled staking', async () => {
  const code = await readTypeScriptExample('Governance totals');
  assert.deepEqual(runProviderExample(code, {
    shell_getGovernanceInfo: { result: { stakingEnabled: false, totalSupply: '0x20000000000001', totalStaked: '0x0' } },
  }), { stakingEnabled: false, totalSupply: '9007199254740993', totalStaked: '0' });

  assert.deepEqual(runProviderExample(code, {
    shell_getGovernanceInfo: { result: { validatorCount: 1 } },
  }), { stakingEnabled: 'unknown', totalSupply: 'unknown', totalStaked: 'unknown' });
});

test('the README distinguishes pending transactions from exact chain totals', async () => {
  const code = await readTypeScriptExample('Transaction counts');
  assert.deepEqual(runProviderExample(code, {
    shell_pendingCount: { result: '0x0' },
    shell_transactionCount: { result: '0x20000000000001' },
  }), { pending: '0', included: '9007199254740993' });
});
