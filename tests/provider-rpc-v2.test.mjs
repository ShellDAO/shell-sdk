import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { createShellProvider } from '../dist/index.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

for (const method of [
  'getTransactionsByAddress',
  'getTransactionsByAddressV2',
  'getAddressSummary',
  'getValidatorStatus',
  'getPaymasterPolicy',
]) {
  test(`${method} checks the echoed address without requiring a specific hex case`, async () => {
    const provider = createShellProvider();
    const address = '0x' + 'ab'.repeat(32);
    const result = { address: '0x' + 'AB'.repeat(32) };
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.method, 'shell_' + method);
      return rpc({ jsonrpc: '2.0', id: body.id, result });
    };

    assert.deepEqual(await provider[method](address), result);
    for (const invalid of ['0x' + 'cd'.repeat(32), null, 42]) {
      result.address = invalid;
      await assert.rejects(provider[method](address), /does not match the requested address/);
    }
  });
}

test('getAddressSummary rejects conflicting recent history even when the account matches', async () => {
  const address = '0x' + 'ab'.repeat(32);
  const recentTransactions = { address: '0x' + 'cd'.repeat(32), items: [] };
  globalThis.fetch = async (_url, init) => rpc({
    jsonrpc: '2.0', id: JSON.parse(init.body).id, result: { address, recentTransactions },
  });
  await assert.rejects(createShellProvider().getAddressSummary(address), /does not match the requested address/);
});

test('getTransactionsByAddressV2 checks the legacy address before converting a fallback page', async () => {
  globalThis.fetch = async (_url, init) => {
    const { method, id } = JSON.parse(init.body);
    if (method === 'shell_getTransactionsByAddressV2') {
      return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    }
    return rpc({ jsonrpc: '2.0', id, result: { address: '0x' + 'cd'.repeat(32), transactions: [] } });
  };
  const provider = createShellProvider();
  await assert.rejects(provider.getTransactionsByAddressV2('0x' + 'ab'.repeat(32)), /does not match the requested address/);
});

test('getTransactionsByAddressV2 falls back to legacy only for the first page', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.method === 'shell_getTransactionsByAddressV2') {
      return rpc({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
    }
    if (body.method === 'shell_getTransactionsByAddress') {
      return rpc({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          address: '0x' + '44'.repeat(32),
          fromBlock: '0x0',
          toBlock: '0x2a',
          page: 0,
          limit: 25,
          total: 1,
          transactions: [{ hash: '0x' + '55'.repeat(32), blockNumber: '0x2a' }],
        },
      });
    }
    throw new Error(`unexpected method ${body.method}`);
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const result = await provider.getTransactionsByAddressV2('0x' + '44'.repeat(32), {
    limit: 25,
    includeTotal: true,
  });

  assert.equal(result.total, 1);
  assert.deepEqual(result.items, [{ hash: '0x' + '55'.repeat(32), blockNumber: '0x2a' }]);
  assert.deepEqual(calls.map((call) => call.method), [
    'shell_getTransactionsByAddressV2',
    'shell_getTransactionsByAddress',
  ]);
  assert.deepEqual(calls[0].params[1], {
    fromBlock: null,
    toBlock: null,
    cursor: null,
    limit: 25,
    direction: 'desc',
    detail: 'summary',
    includeTotal: true,
  });
});

for (const legacy of [false, true]) {
  test(`hash-only history rejects malformed entries on ${legacy ? 'legacy' : 'V2'} nodes`, async () => {
    const provider = createShellProvider();
    const address = '0x' + '44'.repeat(32);
    const hash = '0x' + 'Ab'.repeat(32);
    const entry = legacy ? { hash } : hash;
    const lookup = async (items) => {
      globalThis.fetch = async (_url, init) => {
        const { id, method } = JSON.parse(init.body);
        if (legacy && method === 'shell_getTransactionsByAddressV2') {
          return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
        }
        assert.equal(method, legacy ? 'shell_getTransactionsByAddress' : 'shell_getTransactionsByAddressV2');
        const result = legacy ? { address, transactions: items, limit: 2, total: 2 } : { address, items };
        return rpc({ jsonrpc: '2.0', id, result });
      };
      return provider.getTransactionsByAddressV2(address, { detail: 'hashes' });
    };

    assert.deepEqual((await lookup([])).items, []);
    assert.deepEqual((await lookup([entry])).items, [hash]);
    for (const invalid of [legacy ? {} : { hash }, null, legacy ? { hash: '0x12' } : '0x12']) {
      await assert.rejects(lookup([entry, invalid]), /history.*hash/);
    }
    await assert.rejects(lookup(null), /history.*list/);
  });
}

test('getTransactionsByAddressV2 preserves hash order and pagination on legacy nodes', async () => {
  const address = '0x' + '44'.repeat(32);
  const hashes = ['0x' + 'bb'.repeat(32), '0x' + 'aa'.repeat(32)];
  globalThis.fetch = async (_url, init) => {
    const { method, id } = JSON.parse(init.body);
    if (method === 'shell_getTransactionsByAddressV2') {
      return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    }
    assert.equal(method, 'shell_getTransactionsByAddress');
    const transactions = hashes.map((hash) => ({ hash, blockNumber: '0x2a' }));
    return rpc({ jsonrpc: '2.0', id, result: { address, limit: 2, total: 3, transactions } });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const page = await provider.getTransactionsByAddressV2(address, {
    cursor: null, detail: 'hashes', limit: 2, includeTotal: true,
  });
  assert.deepEqual(page.items, hashes);
  assert.equal(page.total, 3);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextCursor, null);
});

test('legacy history rejects a repeated page but accepts an omitted page number', async () => {
  const address = '0x' + '44'.repeat(32);
  const provider = createShellProvider();
  const result = { address, limit: 10, total: 20, transactions: [] };
  globalThis.fetch = async (_url, init) => {
    const { id, params } = JSON.parse(init.body);
    assert.equal(params[3], 1);
    return rpc({ jsonrpc: '2.0', id, result });
  };

  const lookup = () => provider.getTransactionsByAddress(address, { page: 1 });
  assert.deepEqual(await lookup(), result);
  result.page = 1;
  assert.deepEqual(await lookup(), result);
  for (const page of [0, '1', null]) {
    result.page = page;
    await assert.rejects(lookup(), /does not match the requested page/);
  }
});

test('default history and the V2 fallback both require page zero when echoed', async () => {
  const address = '0x' + '44'.repeat(32);
  const provider = createShellProvider();
  globalThis.fetch = async (_url, init) => {
    const { id, method } = JSON.parse(init.body);
    if (method === 'shell_getTransactionsByAddressV2') {
      return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    }
    const result = { address, page: 1, limit: 10, total: 20, transactions: [] };
    return rpc({ jsonrpc: '2.0', id, result });
  };

  await assert.rejects(provider.getTransactionsByAddress(address), /does not match the requested page/);
  await assert.rejects(provider.getTransactionsByAddressV2(address), /does not match the requested page/);
});

for (const route of ['legacy', 'V2', 'fallback', 'summary']) {
  test(`address history rejects non-array transaction lists via ${route}`, async () => {
    const provider = createShellProvider();
    const address = '0x' + '44'.repeat(32);
    const lookup = (items) => {
      globalThis.fetch = async (_url, init) => {
        const { id, method } = JSON.parse(init.body);
        if (route === 'fallback' && method === 'shell_getTransactionsByAddressV2') {
          return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
        }
        const result = route === 'summary' ? { address, recentTransactions: { address, items } }
          : route === 'V2' ? { address, items }
          : { address, limit: 20, total: 0, transactions: items };
        return rpc({ jsonrpc: '2.0', id, result });
      };
      if (route === 'summary') return provider.getAddressSummary(address);
      if (route === 'legacy') return provider.getTransactionsByAddress(address);
      return provider.getTransactionsByAddressV2(address);
    };

    await lookup([]);
    await lookup(undefined); // Partial responses may omit the list.
    for (const invalid of [null, 'invalid', { length: 0 }]) {
      await assert.rejects(lookup(invalid), /history.*invalid transaction list/);
    }
  });

  test(`address history enforces the requested page size via ${route}`, async () => {
    const provider = createShellProvider();
    const address = '0x' + '44'.repeat(32);
    const summary = route === 'summary';
    const lookup = (limit) => {
      if (summary) return provider.getAddressSummary(address, { recentLimit: limit });
      if (route === 'legacy') return provider.getTransactionsByAddress(address, { limit });
      return provider.getTransactionsByAddressV2(address, { limit });
    };

    for (const [limit, max] of [[undefined, summary ? 10 : 20], [0, 1], [2, 2], [150, 100]]) {
      const items = Array.from({ length: max }, () => ({ hash: '0x' + '55'.repeat(32) }));
      globalThis.fetch = async (_url, init) => {
        const { id, method } = JSON.parse(init.body);
        if (route === 'fallback' && method === 'shell_getTransactionsByAddressV2') {
          return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
        }
        // Echo the inflated size too, so the check must use the original request.
        const page = { address, limit: items.length, items };
        const result = summary ? { address, recentTransactions: page }
          : route === 'V2' ? page
          : { address, limit: items.length, total: items.length, transactions: items };
        return rpc({ jsonrpc: '2.0', id, result });
      };
      await lookup(limit);
      items.push(items[0]);
      await assert.rejects(lookup(limit), /exceeds the requested limit/);
    }
  });
}

test('legacy history uses the effective page limit when some transactions cannot be resolved', async () => {
  const address = '0x' + '44'.repeat(32);
  const transactions = [{ hash: '0x' + '55'.repeat(32) }];
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  for (const [total, hasMore] of [[2, false], [100, false], [101, true]]) {
    globalThis.fetch = async (_url, init) => {
      const { method, id, params } = JSON.parse(init.body);
      if (method === 'shell_getTransactionsByAddressV2') {
        return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
      }
      assert.equal(method, 'shell_getTransactionsByAddress');
      assert.deepEqual(params, [address, null, null, 0, 200]);
      return rpc({ jsonrpc: '2.0', id, result: { address, page: 0, limit: 100, total, transactions } });
    };

    const page = await provider.getTransactionsByAddressV2(address, { limit: 200 });
    assert.equal(page.hasMore, hasMore, `total=${total}`);
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.items, transactions);
  }
});

test('legacy fallback requires numeric counts before computing hasMore', async () => {
  const address = '0x' + '44'.repeat(32);
  const provider = createShellProvider();
  const lookup = (limit, total) => {
    globalThis.fetch = async (_url, init) => {
      const { id, method } = JSON.parse(init.body);
      if (method === 'shell_getTransactionsByAddressV2') {
        return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
      }
      assert.equal(method, 'shell_getTransactionsByAddress');
      return rpc({ jsonrpc: '2.0', id, result: { address, limit, total, transactions: [] } });
    };
    return provider.getTransactionsByAddressV2(address, { limit: 2 });
  };

  assert.equal((await lookup(2, 10)).hasMore, true);
  assert.equal((await lookup(2, 0)).hasMore, false);
  // Comparing these as strings would silently discard the remaining pages.
  await assert.rejects(lookup('2', '10'), /limit/);
  await assert.rejects(lookup(0, 10), /limit/);
  for (const invalid of [undefined, null, '2', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(lookup(invalid, 10), /limit/);
    await assert.rejects(lookup(2, invalid), /total/);
  }
});

test('legacy history fallback preserves the original range, limit and detail when options change', async (t) => {
  const address = '0x' + '44'.repeat(32);
  const hash = '0x' + '55'.repeat(32);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.method === 'shell_getTransactionsByAddressV2') {
      return rpc({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
    }
    return rpc({
      jsonrpc: '2.0', id: body.id,
      result: { address, limit: 1, total: 1, transactions: [{ hash }] },
    });
  });

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const options = { fromBlock: '0x10', toBlock: '0x2a', limit: 1, detail: 'hashes' };
  const pending = provider.getTransactionsByAddressV2(address, options);
  Object.assign(options, { fromBlock: 43, toBlock: 80, limit: 10, detail: 'summary' });
  const page = await pending;

  assert.deepEqual(calls.map(({ method }) => method), [
    'shell_getTransactionsByAddressV2',
    'shell_getTransactionsByAddress',
  ]);
  assert.deepEqual(calls[1].params, [address, 16, 42, 0, 1]);
  assert.equal(page.fromBlock, '0x10');
  assert.equal(page.toBlock, '0x2a');
  assert.deepEqual(page.items, [hash]);
});

test('legacy history fallback fills only missing bounds from the request', async (t) => {
  const address = '0x' + '44'.repeat(32);
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const bounds = [{ from_block: '0x11' }, { toBlock: '0x29' }, {}];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { method, id } = JSON.parse(init.body);
    if (method === 'shell_getTransactionsByAddressV2') {
      return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    }
    assert.equal(method, 'shell_getTransactionsByAddress');
    return rpc({
      jsonrpc: '2.0', id,
      result: { address, limit: 20, total: 0, transactions: [], ...bounds.shift() },
    });
  });

  const options = { fromBlock: 16, toBlock: '0x002A' };
  const first = await provider.getTransactionsByAddressV2(address, options);
  assert.deepEqual([first.fromBlock, first.toBlock], ['0x11', '0x2a']);
  const second = await provider.getTransactionsByAddressV2(address, options);
  assert.deepEqual([second.fromBlock, second.toBlock], ['0x10', '0x29']);
  const defaults = await provider.getTransactionsByAddressV2(address);
  assert.deepEqual([defaults.fromBlock, defaults.toBlock], ['0x0', '0x0']);
});

test('address history sends pinned hex block bounds as integers for both RPC versions', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({ jsonrpc: '2.0', id: body.id, result: { fromBlock: '0x0', toBlock: '0x2a' } });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  const { fromBlock, toBlock } = await provider.getTransactionsByAddress(address);
  await provider.getTransactionsByAddress(address, { fromBlock, toBlock, page: 1 });
  await provider.getTransactionsByAddressV2(address, { fromBlock, toBlock });

  assert.deepEqual(calls[0].params, [address, null, null, null, null]);
  assert.deepEqual(calls[1].params, [address, 0, 42, 1, null]);
  assert.equal(calls[2].params[1].fromBlock, 0);
  assert.equal(calls[2].params[1].toBlock, 42);
});

for (const method of [
  'getTransactionsByAddress',
  'getTransactionsByAddressV2',
  'getPqPubkey',
  'getAddressSummary',
  'getValidatorStatus',
  'getPaymasterPolicy',
]) {
  test(`${method} validates the address before RPC and preserves mixed-case hex`, async () => {
    const addresses = [];
    globalThis.fetch = async (_url, init) => {
      const { id, params } = JSON.parse(init.body);
      addresses.push(params[0]);
      return rpc({ jsonrpc: '2.0', id, result: {} });
    };
    const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
    const hex = 'aB'.repeat(32);
    for (const invalid of [null, hex, '0X' + hex, '0x' + '11'.repeat(20), '0x' + 'gg'.repeat(32)]) {
      await assert.rejects(provider[method](invalid), /valid Shell address/);
    }
    assert.deepEqual(addresses, []);

    await provider[method]('0x' + hex);
    assert.deepEqual(addresses, ['0x' + hex]);
  });
}

test('isSponsored rejects malformed hashes locally and forwards unknown hashes unchanged', async () => {
  const calls = [];
  const result = { found: false, sponsored: false, location: null };
  globalThis.fetch = async (_url, init) => {
    const { id, method, params } = JSON.parse(init.body);
    calls.push({ method, params });
    return rpc({ jsonrpc: '2.0', id, result });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const hash = '0x' + 'aB'.repeat(32);
  for (const invalid of [null, hash.slice(2), '0x1234', '0x' + 'gg'.repeat(32), [hash]]) {
    await assert.rejects(provider.isSponsored(invalid), /txHash must be a valid 32-byte hash/);
  }
  assert.deepEqual(calls, []);

  assert.deepEqual(await provider.isSponsored(hash), result);
  assert.deepEqual(calls, [{ method: 'shell_isSponsored', params: [hash] }]);
});

test('pagination rejects invalid page numbers and limits before RPC', async () => {
  globalThis.fetch = async () => assert.fail('unexpected RPC request');
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  for (const value of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(provider.getTransactionsByAddress(address, { page: value }), /page must be/);
    await assert.rejects(provider.getTransactionsByAddress(address, { limit: value }), /limit must be/);
    await assert.rejects(provider.getTransactionsByAddressV2(address, { limit: value }), /limit must be/);
    await assert.rejects(provider.getBlocksRange('latest', { limit: value }), /limit must be/);
    await assert.rejects(provider.getBlocksRange('latest', { txLimit: value }), /txLimit must be/);
    await assert.rejects(provider.getAddressSummary(address, { recentLimit: value }), /recentLimit must be/);
  }
});

test('block ranges reject invalid direction and transaction detail before RPC', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected RPC request'));
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  for (const direction of [() => 'asc', 'ASC', false, { toJSON: () => 'asc' }]) {
    await assert.rejects(provider.getBlocksRange('latest', { direction }), /direction must be "asc" or "desc"/);
  }
  for (const txDetail of [() => 'none', 'hash', ['summary'], { toJSON: () => 'full' }]) {
    await assert.rejects(provider.getBlocksRange('latest', { txDetail }), /txDetail must be/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const [method, resultForHeight] of [
  ['getShellBlockByNumber', number => ({ number })],
  ['getBlockReceipts', blockNumber => [{ blockNumber, logs: [] }]],
  ['getBlocksRange', number => ({ start: 'earliest', direction: 'desc', blocks: [{ number }] })],
]) {
  test(`${method} preserves the earliest tag and checks for height zero`, async () => {
    const provider = createShellProvider();
    let result = resultForHeight('0x0');
    globalThis.fetch = async (_url, init) => {
      const { id, params } = JSON.parse(init.body);
      assert.equal(params[0], 'earliest');
      return rpc({ jsonrpc: '2.0', id, result });
    };

    assert.deepEqual(await provider[method]('earliest'), result);
    result = resultForHeight('0x1');
    await assert.rejects(provider[method]('earliest'), /does not match/);
  });
}

test('getBlocksRange rejects pages for another start or direction', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const page = { start: '0x2A', direction: 'asc', limit: 1, blocks: [{ number: '0x2a' }], nextStart: '0x2b' };
  const lookup = (result) => {
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    return provider.getBlocksRange(42, { direction: 'asc', limit: 1 });
  };

  assert.deepEqual(await lookup(page), page);
  await assert.rejects(lookup({ ...page, start: '0x2b' }), /start does not match/);
  await assert.rejects(lookup({ ...page, start: 42 }), /start does not match/);
  await assert.rejects(lookup({ ...page, direction: 'desc' }), /direction does not match/);
});

test('getBlocksRange checks descending nextStart against the last block for a tag', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const page = { start: 'latest', direction: 'desc', limit: 2, blocks: [{ number: '0x2' }, { number: '0x1' }] };
  const lookup = (nextStart, blocks = page.blocks) => {
    const result = { ...page, blocks, nextStart };
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    return provider.getBlocksRange('latest', { limit: 2 });
  };

  for (const nextStart of ['0x0', null, undefined]) {
    assert.equal((await lookup(nextStart)).nextStart, nextStart);
  }
  for (const nextStart of ['0x1', '0x2', '0x3', 'latest', '0x00', 0, ['0x0']]) {
    await assert.rejects(lookup(nextStart), /nextStart/);
  }
  await assert.rejects(lookup('0x0', [{ number: '0x3' }, { number: '0x2' }]), /nextStart/);
  await assert.rejects(lookup('0x0', []), /nextStart/);
});

test('getBlocksRange validates ascending nextStart without rounding large heights', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const start = '0xfffffffffffffffe';
  const lookup = (nextStart, number = start) => {
    const result = { start, direction: 'asc', limit: 1, blocks: [{ number }], nextStart };
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    return provider.getBlocksRange(start, { direction: 'asc', limit: 1 });
  };

  const max = '0xFFFFFFFFFFFFFFFF';
  assert.equal((await lookup(max)).nextStart, max);
  await assert.rejects(lookup(start), /nextStart/);
  await assert.rejects(lookup('0x10000000000000000'), /nextStart/);
  await assert.rejects(lookup('0x4', '0x3'), /nextStart/);
});

test('getBlocksRange detects a duplicate inside a page even with a valid nextStart', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const start = '0x20000000000000';
  const lookup = (middle) => {
    const blocks = [{ number: start }, { number: middle }, { number: '0x20000000000002' }];
    const result = { start, direction: 'asc', limit: 3, blocks, nextStart: '0x20000000000003' };
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    return provider.getBlocksRange(start, { direction: 'asc', limit: 3 });
  };

  assert.equal((await lookup('0x20000000000001')).blocks.length, 3);
  await assert.rejects(lookup(start), /block number does not match/);
});

test('getBlocksRange checks terminal pages and counts positions with missing heights', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const lookup = (start, blocks) => {
    const result = { start, direction: 'desc', limit: 3, blocks, nextStart: null };
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    return provider.getBlocksRange(start, { limit: 3 });
  };

  const blocks = [{ number: '0x2' }, {}, { number: '0x0' }];
  assert.deepEqual((await lookup('latest', blocks)).blocks, blocks);
  await assert.rejects(lookup('latest', [{ number: '0x2' }, { number: '0x0' }]), /block number does not match/);
  await assert.rejects(lookup('0x3', blocks), /block number does not match/);
  await assert.rejects(lookup('latest', [{ number: '0x2' }, null]), /invalid block list/);
  await assert.rejects(lookup('latest', [{ number: 2 }]), /invalid block number/);
});

for (const direction of ['asc', 'desc']) {
  test(`getBlocksRange checks adjacent parent hashes in ${direction} order`, async () => {
    const provider = createShellProvider();
    const first = { number: '0x1', hash: '0x' + 'ab'.repeat(32) };
    const middle = { number: '0x2', parentHash: '0x' + 'AB'.repeat(32), hash: '0x' + 'cd'.repeat(32) };
    const last = { number: '0x3', parentHash: middle.hash };
    const lookup = (blocks) => {
      const start = direction === 'asc' ? '0x1' : '0x3';
      const result = { start, direction, limit: 3, blocks: direction === 'asc' ? blocks : [...blocks].reverse() };
      globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
      return provider.getBlocksRange(start, { direction, limit: 3 });
    };

    const blocks = [first, middle, last];
    assert.deepEqual((await lookup(blocks)).blocks, direction === 'asc' ? blocks : [...blocks].reverse());
    await assert.rejects(lookup([first, middle, { ...last, parentHash: first.hash }]), /parentHash/);
    await assert.rejects(lookup([first, { ...middle, parentHash: middle.hash }, last]), /parentHash/);
    await assert.rejects(lookup([first, middle, { ...last, parentHash: [middle.hash] }]), /parentHash/);
    await lookup([first, { number: '0x2', parentHash: null }, last]);
  });
}

for (const [limit, maxBlocks] of [[undefined, 20], [0, 1], [2, 2], [150, 100]]) {
  test(`getBlocksRange enforces a page size of at most ${maxBlocks} for limit ${limit}`, async () => {
    const provider = createShellProvider();
    const blocks = Array.from({ length: maxBlocks }, (_, i) => ({ number: '0x' + i.toString(16) }));
    const result = { start: '0x0', direction: 'asc', limit: maxBlocks, blocks };
    globalThis.fetch = async (_url, init) => {
      const { id, params } = JSON.parse(init.body);
      assert.equal(params[1].limit, limit ?? null);
      return rpc({ jsonrpc: '2.0', id, result });
    };

    const lookup = () => provider.getBlocksRange(0, { direction: 'asc', limit });
    assert.deepEqual(await lookup(), result);
    blocks.push({ number: '0x' + maxBlocks.toString(16) });
    result.limit = blocks.length;
    await assert.rejects(lookup(), /exceeds the requested limit/);
  });
}

for (const [options, maxTransactions] of [
  [{ txLimit: 0 }, 0],
  [{ txLimit: 2 }, 2],
  [{ txLimit: 150 }, 100],
  [{ txDetail: 'none', txLimit: 3 }, 0],
]) {
  test(`getBlocksRange enforces a per-block transaction limit for ${JSON.stringify(options)}`, async () => {
    const provider = createShellProvider();
    const tx = { hash: '0x' + 'ab'.repeat(32) };
    const blocks = ['0x2', '0x1'].map(number => ({ number, transactions: Array(maxTransactions).fill(tx) }));
    const result = { start: 'latest', direction: 'desc', blocks };
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });

    const lookup = () => provider.getBlocksRange('latest', options);
    assert.deepEqual(await lookup(), result);
    blocks[1].transactions.push(tx);
    await assert.rejects(lookup(), /exceeds the requested transaction limit/);
  });
}

test('getBlocksRange permits uncapped and omitted transaction lists but rejects malformed lists', async () => {
  const provider = createShellProvider();
  const blocks = [{ transactions: Array(101).fill({ hash: '0x' + 'ab'.repeat(32) }) }, {}];
  const result = { start: 'latest', direction: 'desc', blocks };
  globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });

  assert.deepEqual(await provider.getBlocksRange('latest'), result);
  for (const transactions of [null, {}]) {
    blocks[1].transactions = transactions;
    await assert.rejects(provider.getBlocksRange('latest'), /invalid transaction list/);
  }
});

test('getBlocksRange distinguishes empty pages from malformed block lists', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const page = { start: 'latest', direction: 'desc', limit: 20, blocks: [], nextStart: null };
  const lookup = (result) => {
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    return provider.getBlocksRange('latest');
  };

  assert.deepEqual(await lookup(page), page);
  for (const result of [null, { ...page, blocks: {} }, { ...page, blocks: null }]) {
    await assert.rejects(lookup(result), /invalid block list/);
  }
});

test('pagination preserves zero values and leaves limit clamping to the node', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const { id, method, params } = JSON.parse(init.body);
    calls.push(params);
    const result = method === 'shell_getBlocksRange'
      ? { start: params[0], direction: params[1].direction, blocks: [] }
      : {};
    return rpc({ jsonrpc: '2.0', id, result });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  await provider.getTransactionsByAddress(address, { page: 0, limit: 101 });
  await provider.getBlocksRange('latest', { direction: 'asc', txDetail: 'none', txLimit: 0 });
  await provider.getAddressSummary(address, { recentLimit: 0 });

  assert.deepEqual(calls[0], [address, null, null, 0, 101]);
  assert.deepEqual(calls[1][1], { direction: 'asc', limit: null, txDetail: 'none', txLimit: 0 });
  assert.equal(calls[2][1].recentLimit, 0);

  await provider.getBlocksRange('latest', { limit: 0 });
  await provider.getBlocksRange('latest', { limit: 150, txLimit: 250 });
  assert.deepEqual(calls[3][1], { direction: 'desc', limit: 0, txDetail: 'summary', txLimit: null });
  assert.deepEqual(calls[4][1], { direction: 'desc', limit: 150, txDetail: 'summary', txLimit: 250 });
});

test('address history rejects malformed or unsafe block bounds before RPC', async () => {
  globalThis.fetch = async () => assert.fail('unexpected RPC request');
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  for (const bound of ['0x', '0x2ag', '0x20000000000001', -1, 1.5, NaN]) {
    await assert.rejects(provider.getTransactionsByAddress(address, { fromBlock: bound }), /fromBlock/);
    await assert.rejects(provider.getTransactionsByAddressV2(address, { toBlock: bound }), /toBlock/);
  }
});

test('address history rejects non-string cursors before they can serialize as null', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected RPC request'));
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  for (const cursor of [NaN, Infinity, 0, false, [], { toJSON: () => null }]) {
    await assert.rejects(provider.getTransactionsByAddressV2(address, { cursor }), /cursor must be a string or null/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('address history rejects invalid directions before RPC or legacy fallback', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected RPC request'));
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  for (const direction of ['ASC', '', 'ascending', false, ['asc'], { toJSON: () => 'asc' }]) {
    await assert.rejects(
      provider.getTransactionsByAddressV2(address, { direction }),
      /direction must be "asc" or "desc"/,
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('address history rejects invalid output options before RPC or legacy fallback', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected RPC request'));
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  for (const detail of ['HASHES', '', ['hashes'], { toJSON: () => 'hashes' }]) {
    await assert.rejects(provider.getTransactionsByAddressV2(address, { detail }), /detail must be/);
  }
  for (const includeTotal of ['false', 0, 1, { toJSON: () => true }]) {
    await assert.rejects(provider.getTransactionsByAddressV2(address, { includeTotal }), /includeTotal must be a boolean/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('summary queries reject invalid boolean flags before RPC', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected RPC request'));
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  const hash = '0x' + '55'.repeat(32);
  for (const flag of ['false', 0, 1, NaN, () => false, { toJSON: () => true }]) {
    await assert.rejects(provider.getAddressSummary(address, { includeTotal: flag }), /includeTotal must be a boolean/);
    await assert.rejects(provider.getTransactionSummary(hash, { includeReceipt: flag }), /includeReceipt must be a boolean/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('summary queries preserve explicit flags and their wire defaults', async () => {
  const options = [];
  globalThis.fetch = async (_url, init) => {
    const { id, params } = JSON.parse(init.body);
    options.push(params[1]);
    return rpc({ jsonrpc: '2.0', id, result: {} });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  const hash = '0x' + '55'.repeat(32);
  for (const flag of [true, false, undefined, null]) {
    await provider.getAddressSummary(address, { includeTotal: flag });
    await provider.getTransactionSummary(hash, { includeReceipt: flag });
    assert.deepEqual(options.shift(), { recentLimit: null, includeTotal: flag ?? false });
    assert.deepEqual(options.shift(), flag === undefined ? {} : { includeReceipt: flag });
  }
  await provider.getTransactionSummary(hash, null);
  assert.equal(options.shift(), null);
});

for (const [field, key] of [['transaction', 'hash'], ['receipt', 'transactionHash']]) {
  test(`transaction summaries check the returned ${field} against the requested hash`, async () => {
    const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
    const hash = '0x' + 'aB'.repeat(32);
    const matching = {
      transaction: { hash: hash.toLowerCase() },
      receipt: { transactionHash: hash.toLowerCase() },
    };
    function lookup(result) {
      globalThis.fetch = async (_url, init) => {
        const { id } = JSON.parse(init.body);
        return rpc({ jsonrpc: '2.0', id, result });
      };
      return provider.getTransactionSummary(hash, { includeReceipt: true });
    }

    assert.deepEqual(await lookup(matching), matching);
    const partial = { ...matching, [field]: null };
    assert.deepEqual(await lookup(partial), partial);
    for (const value of ['0x' + 'cd'.repeat(32), undefined, null, [hash]]) {
      const result = { ...matching, [field]: { [key]: value } };
      await assert.rejects(lookup(result), /does not match the requested hash/);
    }
  });
}

for (const [field, value, other] of [
  ['blockHash', '0x' + 'ab'.repeat(32), '0x' + 'cd'.repeat(32)],
  ['blockNumber', '0x2000000000000a', '0x2000000000000b'],
  ['transactionIndex', '0xa', '0xb'],
]) {
  test(`transaction summaries reject conflicting ${field} for the same transaction hash`, async () => {
    const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
    const hash = '0x' + '55'.repeat(32);
    const transaction = { hash, [field]: value };
    const receipt = { transactionHash: hash, [field]: value.toUpperCase().replace('0X', '0x') };
    const result = { transaction, receipt };
    globalThis.fetch = async (_url, init) => {
      const { id } = JSON.parse(init.body);
      return rpc({ jsonrpc: '2.0', id, result });
    };
    const lookup = () => provider.getTransactionSummary(hash, { includeReceipt: true });

    assert.deepEqual(await lookup(), result);
    receipt[field] = other;
    await assert.rejects(lookup(), new RegExp(field));
    transaction[field] = null;
    assert.deepEqual(await lookup(), result);
  });
}

for (const [field, value, conflict, receiptFields] of [
  ['status', '0x0', '0x1', { status: '0x0' }],
  ['gasUsed', '0x2000000000000a', '0x2000000000000b', { gasUsed: '0x2000000000000A' }],
  ['logCount', 0, 1, { logs: [] }],
]) {
  test(`transaction summaries check ${field} against the included receipt`, async () => {
    const provider = createShellProvider();
    const hash = '0x' + '55'.repeat(32);
    const receipt = { transactionHash: hash, ...receiptFields };
    const lookup = (result) => {
      globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
      return provider.getTransactionSummary(hash, { includeReceipt: true });
    };

    const matching = { receipt, [field]: value };
    assert.deepEqual(await lookup(matching), matching);
    await assert.rejects(lookup({ receipt, [field]: conflict }), new RegExp(field));
    await assert.rejects(lookup({ receipt, [field]: [value] }), new RegExp(field));
    await lookup({ receipt, [field]: null });
    await lookup({ receipt: { transactionHash: hash }, [field]: value });
  });
}

test('transaction summaries send the validated receipt flag even for getters', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const { id, params } = JSON.parse(init.body);
    calls.push(params);
    return rpc({ jsonrpc: '2.0', id, result: {} });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const hash = '0x' + '55'.repeat(32);
  class Options {
    get includeReceipt() { return true; }
  }
  let reads = 0;
  await provider.getTransactionSummary(hash, new Options());
  await provider.getTransactionSummary(hash, {
    get includeReceipt() { return ++reads === 1; },
  });
  assert.deepEqual(calls, [[hash, { includeReceipt: true }], [hash, { includeReceipt: true }]]);
  assert.equal(reads, 1);
});

for (const method of ['getTransactionsByAddressV2', 'getAddressSummary']) {
  test(`${method} checks V2 hasMore against the next cursor even on empty pages`, async () => {
    const provider = createShellProvider();
    const address = '0x' + 'ab'.repeat(32);
    const lookup = (fields) => {
      const page = { address, items: [], ...fields };
      const result = method === 'getAddressSummary' ? { address, recentTransactions: page } : page;
      globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
      return provider[method](address);
    };

    await lookup({ hasMore: false });
    await lookup({ nextCursor: 'opaque' });
    for (const fields of [
      { hasMore: true },
      { hasMore: true, nextCursor: null },
      { hasMore: false, nextCursor: 'opaque' },
      { hasMore: 'false', nextCursor: null },
    ]) {
      await assert.rejects(lookup(fields), /hasMore.*nextCursor/);
    }
  });

  test(`${method} rejects malformed next cursors before callers try to paginate`, async () => {
    const provider = createShellProvider();
    const address = '0x' + 'ab'.repeat(32);
    const page = { address, items: [], hasMore: true, nextCursor: 'opaque' };
    const result = method === 'getAddressSummary' ? { address, recentTransactions: page } : page;
    globalThis.fetch = async (_url, init) => rpc({
      jsonrpc: '2.0', id: JSON.parse(init.body).id, result,
    });

    assert.deepEqual(await provider[method](address), result);
    for (const invalid of [0, false, [], {}]) {
      page.nextCursor = invalid;
      await assert.rejects(provider[method](address), /nextCursor must be a string or null/);
    }
    page.nextCursor = null;
    page.hasMore = false;
    assert.deepEqual(await provider[method](address), result);
  });
}

test('address history checks the direction of both initial and continuation pages', async () => {
  const provider = createShellProvider();
  const address = '0x' + 'ab'.repeat(32);
  const page = { address, items: [], direction: 'asc' };
  globalThis.fetch = async (_url, init) => rpc({
    jsonrpc: '2.0', id: JSON.parse(init.body).id, result: page,
  });

  await assert.rejects(provider.getTransactionsByAddressV2(address), /direction does not match/);
  const options = { direction: 'asc', cursor: 'second' };
  assert.deepEqual(await provider.getTransactionsByAddressV2(address, options), page);
  page.direction = 'desc';
  await assert.rejects(provider.getTransactionsByAddressV2(address, options), /direction does not match/);
  assert.deepEqual(await provider.getTransactionsByAddressV2(address), page);
});

test('address summaries expect recent transactions in descending order', async () => {
  const provider = createShellProvider();
  const address = '0x' + 'ab'.repeat(32);
  const result = { address, recentTransactions: { address, items: [], direction: 'asc' } };
  globalThis.fetch = async (_url, init) => rpc({
    jsonrpc: '2.0', id: JSON.parse(init.body).id, result,
  });

  await assert.rejects(provider.getAddressSummary(address), /recentTransactions.*direction does not match/);
  result.recentTransactions.direction = 'desc';
  assert.deepEqual(await provider.getAddressSummary(address), result);
});

test('history continuation rejects a repeated cursor in either direction', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  const cursor = '0x000000000000000000000001';
  globalThis.fetch = async (_url, init) => {
    const { id, params } = JSON.parse(init.body);
    const { direction } = params[1];
    return rpc({ jsonrpc: '2.0', id, result: { address, direction, items: [], hasMore: true, nextCursor: cursor } });
  };

  for (const direction of ['asc', 'desc']) {
    await assert.rejects(
      provider.getTransactionsByAddressV2(address, { cursor, direction }),
      /nextCursor repeats the requested cursor/,
    );
  }
});

test('history continuation detects the same 12-byte position across hex spellings', async () => {
  const address = '0x' + '44'.repeat(32);
  const provider = createShellProvider();
  const nextCursor = '0x000000000000002a0000000b';
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    const { id, params } = JSON.parse(init.body);
    sent.push(params[1].cursor);
    return rpc({ jsonrpc: '2.0', id, result: { address, items: [], hasMore: true, nextCursor } });
  };

  const aliases = [nextCursor.slice(2), '0x000000000000002A0000000B'];
  for (const cursor of aliases) {
    await assert.rejects(
      provider.getTransactionsByAddressV2(address, { cursor }),
      /nextCursor repeats the requested cursor/,
    );
  }
  assert.deepEqual(sent, aliases);
});

test('history continuation preserves distinct positions and case-sensitive opaque cursors', async () => {
  const provider = createShellProvider();
  const address = '0x' + '44'.repeat(32);
  for (const [cursor, nextCursor] of [
    ['ffffffffffffffff0000000a', '0xffffffffffffffff0000000b'],
    ['PageA', 'pagea'],
  ]) {
    globalThis.fetch = async (_url, init) => rpc({
      jsonrpc: '2.0', id: JSON.parse(init.body).id, result: { address, items: [], hasMore: true, nextCursor },
    });
    const page = await provider.getTransactionsByAddressV2(address, { cursor });
    assert.equal(page.nextCursor, nextCursor);
  }
});

test('history continuation accepts empty pages with a new cursor and terminal pages', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  const cursors = ['second', null];
  globalThis.fetch = async (_url, init) => {
    const { id } = JSON.parse(init.body);
    const nextCursor = cursors.shift();
    return rpc({ jsonrpc: '2.0', id, result: { address, items: [], hasMore: nextCursor !== null, nextCursor } });
  };

  const page = await provider.getTransactionsByAddressV2(address, { cursor: 'first' });
  assert.equal(page.nextCursor, 'second');
  const last = await provider.getTransactionsByAddressV2(address, { cursor: page.nextCursor });
  assert.equal(last.nextCursor, null);
});

test('getTransactionsByAddressV2 with a cursor does not fall back to page offset', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  await assert.rejects(
    provider.getTransactionsByAddressV2('0x' + '44'.repeat(32), {
      cursor: '0x000000000000000000000001',
      limit: 25,
    }),
    /Method not found/,
  );
  assert.deepEqual(calls.map((call) => call.method), ['shell_getTransactionsByAddressV2']);
});

test('legacy fallback uses the cursor sent with the V2 request', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
  });

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '44'.repeat(32);
  await assert.rejects(provider.getTransactionsByAddressV2(address, { cursor: '' }), /Method not found/);

  const options = { cursor: '0x000000000000000000000001' };
  const pending = provider.getTransactionsByAddressV2(address, options);
  options.cursor = null;
  await assert.rejects(pending, /Method not found/);
  assert.deepEqual(calls.map(({ method, params }) => [method, params[1]?.cursor]), [
    ['shell_getTransactionsByAddressV2', ''],
    ['shell_getTransactionsByAddressV2', '0x000000000000000000000001'],
  ]);
});

test('getTransactionsByAddressV2 does not fall back for non-method-not-found errors', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'invalid params' } });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  await assert.rejects(
    provider.getTransactionsByAddressV2('0x' + '44'.repeat(32), { limit: 25 }),
    /invalid params/,
  );
  assert.deepEqual(calls.map((call) => call.method), ['shell_getTransactionsByAddressV2']);
});

test('getTransactionsByAddressV2 legacy fallback rejects ascending order', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  await assert.rejects(
    provider.getTransactionsByAddressV2('0x' + '44'.repeat(32), {
      limit: 25,
      direction: 'asc',
    }),
    /ascending cursor pagination/,
  );
  const options = { direction: 'asc' };
  const pending = provider.getTransactionsByAddressV2('0x' + '44'.repeat(32), options);
  options.direction = 'desc';
  await assert.rejects(pending, /ascending cursor pagination/);
  assert.deepEqual(calls.map((call) => call.method), [
    'shell_getTransactionsByAddressV2',
    'shell_getTransactionsByAddressV2',
  ]);
});

test('getValidatorVotes preserves an empty activity window and propagates unsupported methods', async () => {
  const provider = createShellProvider();
  const result = {
    blockHash: null, fromBlock: null, toBlock: '0x0', window: 200,
    validators: [{
      address: '0x' + 'ab'.repeat(32), blocksProduced: 0, lastBlockProduced: null, uptime: null,
    }],
  };
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const { id, method, params } = JSON.parse(init.body);
    calls.push([method, params]);
    if (calls.length === 1) return rpc({ jsonrpc: '2.0', id, result });
    return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  };

  assert.deepEqual(await provider.getValidatorVotes(), result);
  await assert.rejects(provider.getValidatorVotes(), /Method not found/);
  assert.deepEqual(calls, [['shell_getValidatorVotes', []], ['shell_getValidatorVotes', []]]);
});

test('getValidatorSnapshot rejects proposer windows outside node bounds before RPC', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return rpc({ jsonrpc: '2.0', id: 1, result: {} });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  for (const proposerWindow of [0, -1, 1001, 1.5, Number.NaN]) {
    await assert.rejects(
      provider.getValidatorSnapshot({ proposerWindow }),
      /proposerWindow must be a safe integer in \[1, 1000\]/,
    );
  }
  assert.deepEqual(calls, []);
});

for (const method of ['rpcCapabilities', 'getChainSnapshot']) {
  test(`${method} exposes the node's storage profile fields under their SDK names`, async () => {
    const provider = createShellProvider();
    const descriptor = {
      profile: 'pruned',
      body_retention: 4096,
      witness_retention: 64,
      keep_recent: 2048,
      proof_replacement_grace: 0,
      state_pruning_experimental: false,
    };
    function lookup(result) {
      globalThis.fetch = async (_url, init) => {
        const { id } = JSON.parse(init.body);
        return rpc({ jsonrpc: '2.0', id, result });
      };
      return provider[method]();
    }

    const response = await lookup({ storageProfile: descriptor });
    assert.deepEqual(response.storageProfile, {
      ...descriptor,
      bodyRetention: 4096,
      witnessRetention: 64,
      keepRecent: 2048,
      proofReplacementGrace: 0,
      statePruningExperimental: false,
    });
    for (const result of [
      {},
      { storageProfile: null },
      { storageProfile: { bodyRetention: 0, body_retention: 42 } },
    ]) {
      assert.deepEqual(await lookup(result), result);
    }
  });
}

test('getStorageProfile reads the canonical shell_getStorageProfile descriptor', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({
      jsonrpc: '2.0',
      id: body.id,
      result: {
        profile: 'pruned',
        bodyRetention: 4096,
        witnessRetention: 64,
        keepRecent: 4096,
        proofReplacementGrace: 128,
        statePruningExperimental: false,
      },
    });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  assert.equal(await provider.getStorageProfile(), 'pruned');
  assert.deepEqual(calls.map((call) => call.method), ['shell_getStorageProfile']);
});

test('getStorageProfile returns undefined when the node has no profile descriptor', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({
      jsonrpc: '2.0',
      id: body.id,
      error: { code: -32003, message: 'storage profile not configured on this node' },
    });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  assert.equal(await provider.getStorageProfile(), undefined);
  assert.deepEqual(calls.map((call) => call.method), ['shell_getStorageProfile']);
});

test('single-block queries reject malformed detail values before serialization', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected RPC request'));
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const hash = '0x' + '22'.repeat(32);
  for (const detail of [NaN, Infinity, false, ['summary'], () => 'summary', { toJSON: () => 'full' }]) {
    await assert.rejects(provider.getShellBlockByNumber(42, detail), /txDetail must be a string/);
    await assert.rejects(provider.getShellBlockByHash(hash, detail), /txDetail must be a string/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('single-block queries preserve node aliases and explicit null alongside the SDK default', async () => {
  const details = [];
  globalThis.fetch = async (_url, init) => {
    const { id, params } = JSON.parse(init.body);
    details.push(params[1]);
    return rpc({ jsonrpc: '2.0', id, result: null });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  await provider.getShellBlockByNumber(42);
  await provider.getShellBlockByNumber(42, null);
  await provider.getShellBlockByHash('0x' + '22'.repeat(32), 'lite');
  assert.deepEqual(details, ['summary', null, 'lite']);
});

test('getShellBlockByNumber checks explicit heights without rounding or pinning moving tags', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  function lookup(height, result, detail) {
    globalThis.fetch = async (_url, init) => {
      const { id } = JSON.parse(init.body);
      return rpc({ jsonrpc: '2.0', id, result });
    };
    return provider.getShellBlockByNumber(height, detail);
  }

  const block = { number: '0x2a', transactions: [] };
  assert.deepEqual(await lookup(42, block), block);
  assert.deepEqual(await lookup('latest', block), block);
  assert.equal(await lookup(42, null), null);
  for (const result of [{ number: '0x2b' }, {}, { number: null }, { number: ['0x2a'] }]) {
    await assert.rejects(lookup(42, result), /block number does not match/);
  }
  await assert.rejects(
    lookup('0xffffffffffffffff', { number: '0xfffffffffffffffe' }, 'none'),
    /block number does not match/,
  );
});

test('getShellBlockByHash only returns a block matching the requested hash', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const hash = '0x' + 'aB'.repeat(32);
  function lookup(result, detail) {
    globalThis.fetch = async (_url, init) => {
      const { id } = JSON.parse(init.body);
      return rpc({ jsonrpc: '2.0', id, result });
    };
    return provider.getShellBlockByHash(hash, detail);
  }

  const matching = { hash: hash.toLowerCase(), number: '0x2a', transactions: [] };
  assert.deepEqual(await lookup(matching), matching);
  assert.equal(await lookup(null), null);
  for (const result of [{ hash: '0x' + 'cc'.repeat(32) }, {}, { hash: null }, { hash: [hash] }]) {
    await assert.rejects(lookup(result), /block hash does not match/);
  }
  await assert.rejects(lookup({ hash: '0x' + 'dd'.repeat(32) }, 'none'), /block hash does not match/);
});

for (const detail of ['none', 'summary']) {
  test(`single-block queries reject malformed responses with ${detail} detail`, async () => {
    const provider = createShellProvider();
    const hash = '0x' + 'ab'.repeat(32);
    let result;
    globalThis.fetch = async (_url, init) => {
      const { id } = JSON.parse(init.body);
      return rpc({ jsonrpc: '2.0', id, result });
    };

    for (const lookup of [
      () => provider.getShellBlockByNumber('latest', detail),
      () => provider.getShellBlockByHash(hash, detail),
    ]) {
      for (result of [false, 'invalid', []]) {
        await assert.rejects(lookup(), /returned an invalid block/);
      }
      for (const transactions of [null, {}, 'invalid']) {
        result = { hash, number: '0x2a', transactions };
        await assert.rejects(lookup(), /returned an invalid transaction list/);
      }
      result = { hash, number: '0x2a' };
      assert.deepEqual(await lookup(), detail === 'none' ? { ...result, transactions: [] } : result);
    }
  });
}

test('single-block queries support none detail without requesting full transactions', async () => {
  const calls = [];
  const hash = '0x' + '22'.repeat(32);
  const block = { hash, number: '0x2a', transactions: ['0x' + '33'.repeat(32)] };
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push([body.method, body.params]);
    const result = body.params[0] === '0x2b' ? null : block;
    return rpc({ jsonrpc: '2.0', id: body.id, result });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const expected = { ...block, transactions: [] };
  assert.deepEqual(await provider.getShellBlockByNumber(42, 'none'), expected);
  assert.deepEqual(await provider.getShellBlockByHash(hash, 'none'), expected);
  assert.equal(await provider.getShellBlockByNumber(43, 'none'), null);
  assert.deepEqual(await provider.getShellBlockByHash(hash, 'hashes'), block);
  assert.deepEqual(calls, [
    ['shell_getBlockByNumber', ['0x2a', 'hashes']],
    ['shell_getBlockByHash', [hash, 'hashes']],
    ['shell_getBlockByNumber', ['0x2b', 'hashes']],
    ['shell_getBlockByHash', [hash, 'hashes']],
  ]);
});

test('getEpochInfo propagates method-not-found without substituting the next proposer epoch', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const { id, method, params } = JSON.parse(init.body);
    calls.push([method, params]);
    return rpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  };

  await assert.rejects(provider.getEpochInfo(), /Method not found/);
  assert.deepEqual(calls, [['shell_getEpochInfo', []]]);
});

test('v0.25 Shell RPC wrappers call the matching node methods', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({ jsonrpc: '2.0', id: body.id, result: resultFor(body.method) });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '11'.repeat(32);
  const hash = '0x' + '22'.repeat(32);

  assert.equal(await provider.pendingCount(), '0x0');
  assert.deepEqual(await provider.getShellBlockByNumber(42, 'summary'), { number: '0x2a' });
  assert.deepEqual(await provider.getShellBlockByHash(hash, 'full'), { hash });
  assert.deepEqual(await provider.getValidators(), [address]);
  assert.deepEqual(await provider.getValidatorStatus(address), { address, isValidator: true });
  assert.deepEqual(await provider.getGovernanceInfo(), { validatorCount: 1, validators: [address], proposalGasLimit: 100000 });
  assert.equal(await provider.estimateGovernanceGas('addValidator'), '0x186a0');
  assert.equal(await provider.encodeAddValidator(address), '0xadd');
  assert.equal(await provider.encodeRemoveValidator(address), '0xremove');
  assert.equal(await provider.encodeSetValidatorStake(address, 1000n), '0xstake');
  assert.equal(await provider.proposeAddValidator(address), hash);
  assert.equal(await provider.proposeRemoveValidator(address), hash);
  assert.equal(await provider.proposeSetValidatorWeight(address, 7), hash);
  assert.equal(await provider.proposeSetValidatorStake(address, 2000n), hash);
  assert.deepEqual(await provider.getNetworkStats(), { peerCount: 2, listeningAddress: '/ip4/127.0.0.1/tcp/30303' });
  assert.deepEqual(await provider.getChainStats(), { blockHeight: 42, totalTransactions: 3, avgBlockTime: 2.5, gasUsedTotal: '0x5208', latestBaseFee: '0x3b9aca00' });
  assert.deepEqual(await provider.getFinalityInfo(), { lastFinalizedBlock: '0x28', lastFinalizedHash: hash, currentHead: '0x2a', finalityLag: 2, pendingAttestations: 0 });
  assert.deepEqual(await provider.getFinalityProof(hash), { blockHash: hash, certificate: null });
  assert.deepEqual(await provider.consensusInfo(), { engine: 'wpoa', validators: [{ address, weight: 1 }] });
  assert.equal(await provider.transactionCount(), '0x3');
  assert.deepEqual(await provider.getBlockWitnesses('latest'), { blockHash: hash, witnessRoot: null, witnessCount: 0, witnesses: [] });
  assert.deepEqual(await provider.getProofAmendment(hash), { block_hash: hash, proof: null });
  assert.deepEqual(await provider.getAlgorithmRegistry(), [{ algo: 'MlDsa65', status: 'active', description: 'ML-DSA-65' }]);
  assert.equal(await provider.setBalance(address, 1000n), true);

  assert.deepEqual(calls.map((call) => [call.method, call.params]), [
    ['shell_pendingCount', []],
    ['shell_getBlockByNumber', ['0x2a', 'summary']],
    ['shell_getBlockByHash', [hash, 'full']],
    ['shell_getValidators', []],
    ['shell_getValidatorStatus', [address]],
    ['shell_getGovernanceInfo', []],
    ['shell_estimateGovernanceGas', ['addValidator']],
    ['shell_encodeAddValidator', [address]],
    ['shell_encodeRemoveValidator', [address]],
    ['shell_encodeSetValidatorStake', [address, '0x3e8']],
    ['shell_proposeAddValidator', [address]],
    ['shell_proposeRemoveValidator', [address]],
    ['shell_proposeSetValidatorWeight', [address, 7]],
    ['shell_proposeSetValidatorStake', [address, '0x7d0']],
    ['shell_getNetworkStats', []],
    ['shell_getChainStats', []],
    ['shell_getFinalityInfo', []],
    ['shell_finalityProof', [hash]],
    ['shell_consensusInfo', []],
    ['shell_transactionCount', []],
    ['shell_getBlockWitnesses', ['latest']],
    ['shell_getProofAmendment', [hash]],
    ['shell_getAlgorithmRegistry', []],
    ['shell_setBalance', [address, '0x3e8']],
  ]);
});

test('block lookups enforce u64 bounds without rounding hex quantities', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const { method, params, id } = JSON.parse(init.body);
    calls.push([method, params[0]]);
    const result = method === 'shell_getBlockByNumber'
      ? { number: '0xffffffffffffffff' }
      : { start: '0xffffffffffffffff', direction: 'desc', blocks: [] };
    return rpc({ jsonrpc: '2.0', id, result });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const max = '0xFFFFFFFFFFFFFFFF';
  for (const invalid of ['0x10000000000000000', [max], ['latest']]) {
    await assert.rejects(provider.getShellBlockByNumber(invalid), /number must be a block tag/);
    await assert.rejects(provider.getBlocksRange(invalid), /start must be a block tag/);
  }
  assert.deepEqual(calls, []);

  await provider.getShellBlockByNumber(max);
  await provider.getBlocksRange(max);
  assert.deepEqual(calls, [
    ['shell_getBlockByNumber', max],
    ['shell_getBlocksRange', max],
  ]);
});

test('getBlockReceipts checks transactionIndex against the receipt position', async () => {
  const provider = createShellProvider();
  const result = Array.from({ length: 11 }, (_, index) => ({
    transactionIndex: '0x' + index.toString(16).toUpperCase(),
    logs: [],
  }));
  globalThis.fetch = async (_url, init) => rpc({
    jsonrpc: '2.0', id: JSON.parse(init.body).id, result,
  });

  assert.deepEqual(await provider.getBlockReceipts('latest'), result);
  for (const invalid of ['0x9', '0xb', '0x0a', null, 10]) {
    result[10].transactionIndex = invalid;
    await assert.rejects(provider.getBlockReceipts('latest'), /transactionIndex/);
  }
});

for (const method of ['getBlockReceipts', 'getTransactionSummary']) {
  test(`${method} validates every receipt log and permits empty topic arrays`, async () => {
    const provider = createShellProvider();
    const hash = '0x' + 'ab'.repeat(32);
    const topic = '0x' + 'Cd'.repeat(32);
    const log = { address: '0x' + '44'.repeat(32), topics: [], data: '0x' };
    const receipt = { transactionHash: hash, logs: [log, { ...log, topics: [topic] }] };
    const result = method === 'getBlockReceipts' ? [{ logs: [] }, receipt] : { receipt, logCount: 2 };
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    const lookup = () => method === 'getBlockReceipts'
      ? provider.getBlockReceipts('latest')
      : provider.getTransactionSummary(hash, { includeReceipt: true });

    assert.deepEqual(await lookup(), result);
    for (const invalid of [null, {}, { topics: topic }, { topics: [topic, null] }, { topics: ['0x12'] }]) {
      receipt.logs[1] = invalid;
      await assert.rejects(lookup(), /log topic/);
    }
  });
}

test('getBlockReceipts distinguishes empty lists from malformed results', async () => {
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  function getReceipts(result, block = 'latest') {
    globalThis.fetch = async (_url, init) => {
      const { id } = JSON.parse(init.body);
      return rpc({ jsonrpc: '2.0', id, result });
    };
    return provider.getBlockReceipts(block);
  }

  assert.deepEqual(await getReceipts([], 'pending'), []);
  const receipt = { transactionHash: '0x' + 'ab'.repeat(32), logs: [] };
  assert.deepEqual(await getReceipts([receipt]), [receipt]);

  for (const result of [null, false, {}, '[]', [null], [{}], [receipt, { logs: {} }]]) {
    await assert.rejects(getReceipts(result), /eth_getBlockReceipts returned an invalid receipt list/);
  }
});

for (const [field, block, other] of [
  ['blockHash', '0x2a', '0x' + 'cd'.repeat(32)],
  ['blockNumber', '0x' + 'ab'.repeat(32), '0x2b'],
]) {
  test(`getBlockReceipts rejects conflicting ${field} values within one response`, async () => {
    const provider = createShellProvider();
    const first = { blockNumber: '0x2a', blockHash: '0x' + 'ab'.repeat(32), logs: [] };
    const second = { blockNumber: '0x2A', blockHash: '0x' + 'AB'.repeat(32), logs: [] };
    const result = [first, second];
    globalThis.fetch = async (_url, init) => rpc({
      jsonrpc: '2.0', id: JSON.parse(init.body).id, result,
    });

    assert.deepEqual(await provider.getBlockReceipts(block), result);
    second[field] = other;
    await assert.rejects(provider.getBlockReceipts(block), /conflicting block/);
    // A partial first receipt must not hide a conflict later in a tagged response.
    result.unshift({ logs: [] });
    await assert.rejects(provider.getBlockReceipts('latest'), /conflicting block/);
  });
}

for (const [field, block, other] of [
  ['blockHash', '0x00' + 'aB'.repeat(31), '0x' + 'cd'.repeat(32)],
  ['blockNumber', '0xFFFFFFFFFFFFFFFF', '0xfffffffffffffffe'],
]) {
  test(`getBlockReceipts checks every ${field} against the requested block`, async () => {
    const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
    const matching = { [field]: block.toLowerCase(), logs: [] };
    const results = [[], [matching], [matching, { [field]: other, logs: [] }], [{ logs: [] }]];
    globalThis.fetch = async (_url, init) => {
      const { id } = JSON.parse(init.body);
      return rpc({ jsonrpc: '2.0', id, result: results.shift() });
    };

    assert.deepEqual(await provider.getBlockReceipts(block), []);
    assert.deepEqual(await provider.getBlockReceipts(block), [matching]);
    await assert.rejects(provider.getBlockReceipts(block), /does not match the requested block/);
    await assert.rejects(provider.getBlockReceipts(block), /does not match the requested block/);
  });
}

for (const [method, rpcMethod] of [
  ['getBlockReceipts', 'eth_getBlockReceipts'],
  ['getWitness', 'shell_getWitness'],
  ['getBlockWitnesses', 'shell_getBlockWitnesses'],
  ['verifyWitnessRoot', 'shell_verifyWitnessRoot'],
]) {
  test(`${method} accepts block hashes, quantities and tags and rejects invalid identifiers before RPC`, async () => {
    const calls = [];
    globalThis.fetch = async (_url, init) => {
      const { id, method, params } = JSON.parse(init.body);
      calls.push([method, params]);
      return rpc({ jsonrpc: '2.0', id, result: method === 'eth_getBlockReceipts' ? [] : null });
    };
    const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
    const hash = '0x00' + 'aB'.repeat(31);
    for (const invalid of ['0x01', '0x10000000000000000', hash.slice(0, -1), hash.slice(0, -1) + 'g', ['latest'], null, 42]) {
      await assert.rejects(provider[method](invalid), /block must be/);
    }
    assert.deepEqual(calls, []);

    const valid = [hash, '0x0', '0xffffffffffffffff', 'latest', 'earliest', 'pending', 'safe', 'finalized'];
    for (const block of valid) await provider[method](block);
    assert.deepEqual(calls, valid.map((block) => [rpcMethod, [block]]));
  });
}

test('block number parameters accept finality tags supported by shell-chain RPC', async () => {
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return rpc({ jsonrpc: '2.0', id: body.id, result: resultFor(body.method) });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });

  assert.deepEqual(await provider.getShellBlockByNumber('safe', 'summary'), { number: '0x2a' });
  assert.deepEqual(await provider.getBlocksRange('finalized'), {
    start: 'finalized',
    direction: 'desc',
    limit: 0,
    blocks: [],
    nextStart: null,
  });

  assert.deepEqual(calls.map((call) => [call.method, call.params]), [
    ['shell_getBlockByNumber', ['safe', 'summary']],
    ['shell_getBlocksRange', ['finalized', { direction: 'desc', limit: null, txDetail: 'summary', txLimit: null }]],
  ]);
});

test('v0.25 mutating RPC wrappers validate inputs before sending', async () => {
  globalThis.fetch = async () => {
    throw new Error('fetch should not be called for invalid wrapper inputs');
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  const address = '0x' + '11'.repeat(32);

  await assert.rejects(
    () => provider.proposeSetValidatorWeight(address, Number.MAX_SAFE_INTEGER + 1),
    /weight must be a non-negative safe integer/,
  );
  await assert.rejects(
    () => provider.proposeSetValidatorWeight(address, -1),
    /weight must be a non-negative safe integer/,
  );
  await assert.rejects(
    () => provider.proposeSetValidatorStake(address, -1),
    /stake must be a non-negative safe integer/,
  );
  await assert.rejects(
    () => provider.encodeSetValidatorStake(address, '1000'),
    /stake must be a canonical 0x-prefixed JSON-RPC quantity/,
  );
  await assert.rejects(
    () => provider.setBalance(address, '1000'),
    /balance must be a canonical 0x-prefixed JSON-RPC quantity/,
  );
  await assert.rejects(
    () => provider.setBalance('0x1234', 1n),
    /address must be null or a valid Shell address/,
  );
  await assert.rejects(
    () => provider.getShellBlockByNumber(-1, 'summary'),
    /number must be a non-negative safe integer/,
  );
  await assert.rejects(
    () => provider.getBlocksRange('0x01', { direction: 'desc' }),
    /start must be a block tag or canonical 0x-prefixed JSON-RPC quantity/,
  );
  await assert.rejects(
    () => provider.getAddressSummary('0x1234'),
    /address must be a valid Shell address/,
  );
  await assert.rejects(
    () => provider.getShellBlockByHash('0x1234', 'summary'),
    /hash must be a valid 32-byte hash/,
  );
  await assert.rejects(
    () => provider.getTransactionSummary('0x1234'),
    /txHash must be a valid 32-byte hash/,
  );
  await assert.rejects(
    () => provider.getFinalityProof('0x1234'),
    /blockHash must be a valid 32-byte hash/,
  );
  await assert.rejects(
    () => provider.getProofAmendment('0x1234'),
    /blockHash must be a valid 32-byte hash/,
  );
});

function resultFor(method) {
  const address = '0x' + '11'.repeat(32);
  const hash = '0x' + '22'.repeat(32);
  switch (method) {
    case 'shell_pendingCount':
      return '0x0';
    case 'shell_getBlockByNumber':
      return { number: '0x2a' };
    case 'shell_getBlocksRange':
      return { start: 'finalized', direction: 'desc', limit: 0, blocks: [], nextStart: null };
    case 'shell_getBlockByHash':
      return { hash };
    case 'shell_getValidators':
      return [address];
    case 'shell_getValidatorStatus':
      return { address, isValidator: true };
    case 'shell_getGovernanceInfo':
      return { validatorCount: 1, validators: [address], proposalGasLimit: 100000 };
    case 'shell_estimateGovernanceGas':
      return '0x186a0';
    case 'shell_encodeAddValidator':
      return '0xadd';
    case 'shell_encodeRemoveValidator':
      return '0xremove';
    case 'shell_encodeSetValidatorStake':
      return '0xstake';
    case 'shell_proposeAddValidator':
    case 'shell_proposeRemoveValidator':
    case 'shell_proposeSetValidatorWeight':
    case 'shell_proposeSetValidatorStake':
      return hash;
    case 'shell_getNetworkStats':
      return { peerCount: 2, listeningAddress: '/ip4/127.0.0.1/tcp/30303' };
    case 'shell_getChainStats':
      return { blockHeight: 42, totalTransactions: 3, avgBlockTime: 2.5, gasUsedTotal: '0x5208', latestBaseFee: '0x3b9aca00' };
    case 'shell_getFinalityInfo':
      return { lastFinalizedBlock: '0x28', lastFinalizedHash: hash, currentHead: '0x2a', finalityLag: 2, pendingAttestations: 0 };
    case 'shell_finalityProof':
      return { blockHash: hash, certificate: null };
    case 'shell_consensusInfo':
      return { engine: 'wpoa', validators: [{ address, weight: 1 }] };
    case 'shell_transactionCount':
      return '0x3';
    case 'shell_getBlockWitnesses':
      return { blockHash: hash, witnessRoot: null, witnessCount: 0, witnesses: [] };
    case 'shell_getProofAmendment':
      return { block_hash: hash, proof: null };
    case 'shell_getAlgorithmRegistry':
      return [{ algo: 'MlDsa65', status: 'active', description: 'ML-DSA-65' }];
    case 'shell_setBalance':
      return true;
    default:
      throw new Error(`unexpected method ${method}`);
  }
}

function rpc(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}


test('paymaster simulation preserves complete cost inputs and measured response', async () => {
  const request = {
    paymaster: '0x' + 'aa'.repeat(32), sender: '0x' + 'bb'.repeat(32),
    inner_calls_data: '0xc0', paymaster_context: '0xab',
    gas_limit: '0x493e0', max_fee_per_gas: '0x7',
  };
  const response = {
    paymaster: request.paymaster, sender: request.sender,
    simulation_status: 'simulated', simulation_version: 2,
    capability: 'paymaster_staticcall', validation_gas: '0x6000',
    paymaster_gas_cap: '0xc350', within_cap: true, max_gas_cost: '0x200b20',
  };
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.method, 'shell_estimatePaymasterGas');
    assert.deepEqual(body.params, [request]);
    return rpc({ jsonrpc: '2.0', id: body.id, result: response });
  };
  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  assert.deepEqual(await provider.estimatePaymasterGas(request), response);
});

test('paymaster gas preserves a legacy cap-only response even when gas_limit is supplied', async () => {
  const request = {
    paymaster: '0x' + 'aa'.repeat(32), sender: '0x' + 'bb'.repeat(32),
    inner_calls_data: '0xc0', gas_limit: '0x493e0', max_fee_per_gas: '0x7',
  };
  const response = {
    paymaster: request.paymaster, sender: request.sender,
    simulation_status: 'cap_only', simulation_version: 1,
    capability: 'paymaster_cap_only', paymaster_gas_cap: '0xc350',
    validation_gas: null, within_cap: null,
    reason: 'Simulation unavailable on this node',
  };
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.method, 'shell_estimatePaymasterGas');
    assert.deepEqual(body.params, [request]);
    return rpc({ jsonrpc: '2.0', id: body.id, result: response });
  };

  const provider = createShellProvider({ rpcHttpUrl: 'https://rpc.devnet.shell.local' });
  assert.deepEqual(await provider.estimatePaymasterGas(request), response);
});
