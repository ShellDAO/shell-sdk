import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { createShellProvider } from '../dist/index.js';

const RPC_URL = 'https://rpc.devnet.shell.local';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('ShellProvider returns JSON-RPC results from raw Shell methods', async () => {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return rpc({ jsonrpc: '2.0', id: body.id, result: '0x' + '11'.repeat(32) });
  };

  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  assert.equal(await provider.getPqPubkey('0x' + '44'.repeat(32)), '0x' + '11'.repeat(32));
});

test('ShellProvider rejects mismatched response identities before accepting results or errors', async () => {
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  for (const identity of [
    id => ({ jsonrpc: '2.0', id: id + 1 }),
    () => ({ jsonrpc: '2.0' }),
    () => ({ jsonrpc: '2.0', id: null }),
    id => ({ jsonrpc: '2.0', id: String(id) }),
    id => ({ id }),
    id => ({ jsonrpc: '1.0', id }),
  ]) {
    for (const payload of [
      { result: '0x' + '11'.repeat(32) },
      { error: { code: -32601, message: 'Method not found' } },
    ]) {
      globalThis.fetch = async (_url, init) => rpc({ ...identity(JSON.parse(init.body).id), ...payload });
      await assert.rejects(
        provider.getPqPubkey('0x' + '44'.repeat(32)),
        /rpc response identity does not match request/,
      );
    }
  }
});

test('ShellProvider does not treat an unrelated method error as a capability fallback', async () => {
  let previousId;
  globalThis.fetch = async (_url, init) => {
    previousId = JSON.parse(init.body).id;
    return rpc({ jsonrpc: '2.0', id: previousId, result: '0x0' });
  };
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  await provider.pendingCount();
  globalThis.fetch = async () => rpc({
    jsonrpc: '2.0', id: previousId, error: { code: -32601, message: 'Method not found' },
  });
  await assert.rejects(provider.getStorageProfile(), /rpc response identity does not match request/);
});

test('ShellProvider rejects a conflicting result and error before capability fallback', async () => {
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  for (const result of [null, { profile: 'archive' }]) {
    globalThis.fetch = async (_url, init) => rpc({
      jsonrpc: '2.0',
      id: JSON.parse(init.body).id,
      result,
      error: { code: -32601, message: 'Method not found' },
    });
    await assert.rejects(provider.getStorageProfile(), /rpc response contains both result and error/);
  }
});

test('ShellProvider cancels an unread error body without masking the HTTP status', async (t) => {
  let cancelled = false;
  const body = new ReadableStream({
    cancel() {
      cancelled = true;
      throw new Error('stream cleanup failed');
    },
  });
  t.mock.method(globalThis, 'fetch', async () =>
    new Response(body, { status: 503, statusText: 'Service Unavailable' }),
  );
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(provider.pendingCount(), /rpc request failed: 503 Service Unavailable/);
  assert.equal(cancelled, true);
});

test('HTTP status text does not trigger legacy history fallback', async () => {
  const methods = [];
  globalThis.fetch = async (_url, init) => {
    methods.push(JSON.parse(init.body).method);
    return new Response(null, { status: 404, statusText: 'Method not found' });
  };
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(
    provider.getTransactionsByAddressV2('0x' + '44'.repeat(32)),
    /rpc request failed: 404 Method not found/,
  );
  assert.deepEqual(methods, ['shell_getTransactionsByAddressV2']);
});

test('HTTP status text does not hide storage profile request failures', async () => {
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  for (const statusText of ['Method not found', 'Storage profile not configured']) {
    globalThis.fetch = async () => new Response(null, { status: 503, statusText });
    await assert.rejects(provider.getStorageProfile(), { message: `rpc request failed: 503 ${statusText}` });
  }
});

test('ShellProvider rejects swapped response IDs on concurrent requests', async () => {
  const pending = [];
  globalThis.fetch = async (_url, init) => new Promise(resolve => {
    pending.push({ id: JSON.parse(init.body).id, resolve });
  });
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  const first = provider.pendingCount();
  const second = provider.transactionCount();
  assert.equal(pending.length, 2);
  pending[0].resolve(rpc({ jsonrpc: '2.0', id: pending[1].id, result: '0x2' }));
  pending[1].resolve(rpc({ jsonrpc: '2.0', id: pending[0].id, result: '0x1' }));
  await Promise.all([first, second].map(request =>
    assert.rejects(request, /rpc response identity does not match request/),
  ));
});

test('ShellProvider keeps concurrent HTTP responses associated with their requests', async () => {
  const pending = [];
  globalThis.fetch = async (_url, init) => new Promise(resolve => {
    pending.push({ body: JSON.parse(init.body), resolve });
  });
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  const first = provider.getPqPubkey('0x' + '44'.repeat(32));
  const second = provider.getPqPubkey('0x' + '55'.repeat(32));
  assert.equal(pending.length, 2);
  pending[1].resolve(rpc({ jsonrpc: '2.0', id: pending[1].body.id, result: 'second' }));
  pending[0].resolve(rpc({ jsonrpc: '2.0', id: pending[0].body.id, result: null }));
  assert.deepEqual(await Promise.all([first, second]), [null, 'second']);
});

test('ShellProvider resolves one HTTP endpoint for viem and Shell requests', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { method, id } = JSON.parse(init.body);
    calls.push([method, String(url)]);
    return rpc({ jsonrpc: '2.0', id, result: '0x1' });
  });

  let reads = 0;
  const provider = createShellProvider({
    get rpcHttpUrl() { return `${RPC_URL}/node-${++reads}`; },
  });
  await provider.client.getBlockNumber();
  await provider.pendingCount();

  assert.deepEqual(calls, [
    ['eth_blockNumber', `${RPC_URL}/node-1`],
    ['shell_pendingCount', `${RPC_URL}/node-1`],
  ]);
  assert.equal(reads, 1);
});

test('ShellProvider authenticates raw and viem HTTP requests with the RPC API key', async () => {
  const authorizationHeaders = [];
  globalThis.fetch = async (_url, init) => {
    authorizationHeaders.push(new Headers(init.headers).get('authorization'));
    const body = JSON.parse(init.body);
    const result = body.method === 'eth_blockNumber' ? '0x1' : '0x' + '11'.repeat(32);
    return rpc({ jsonrpc: '2.0', id: body.id, result });
  };

  const provider = createShellProvider({ rpcHttpUrl: RPC_URL, rpcApiKey: 'secret' });

  await provider.getPqPubkey('0x' + '44'.repeat(32));
  assert.equal(await provider.client.getBlockNumber(), 1n);
  assert.deepEqual(authorizationHeaders, ['Bearer secret', 'Bearer secret']);
});

test('ShellProvider rejects unsafe RPC API keys', () => {
  assert.throws(
    () => createShellProvider({ rpcHttpUrl: RPC_URL, rpcApiKey: '' }),
    /rpcApiKey must not be empty/,
  );
  assert.throws(
    () => createShellProvider({ rpcHttpUrl: RPC_URL, rpcApiKey: 'secret\r\ninjected' }),
    /rpcApiKey must not contain newline characters/,
  );
});

test('ShellProvider surfaces JSON-RPC error codes and messages', async () => {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return rpc({
      jsonrpc: '2.0',
      id: body.id,
      error: { code: -32601, message: 'Method not found' },
    });
  };

  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(
    provider.getPqPubkey('0x' + '44'.repeat(32)),
    (error) => error.name === 'RpcRequestError' && error.message === '[-32601] Method not found',
  );
});

test('ShellProvider rejects empty RPC responses', async () => {
  globalThis.fetch = async () => new Response('', { status: 200 });
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(
    provider.getPqPubkey('0x' + '44'.repeat(32)),
    /rpc response body is empty/,
  );
});

test('ShellProvider rejects non-JSON RPC responses', async () => {
  globalThis.fetch = async () => new Response('not json', { status: 200 });
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(
    provider.getPqPubkey('0x' + '44'.repeat(32)),
    /rpc response body is not valid JSON/,
  );
});

test('ShellProvider rejects non-object RPC responses', async () => {
  globalThis.fetch = async () => rpc([]);
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(
    provider.getPqPubkey('0x' + '44'.repeat(32)),
    /rpc response body must be a JSON-RPC object/,
  );
});

test('ShellProvider rejects RPC responses without result', async () => {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return rpc({ jsonrpc: '2.0', id: body.id });
  };
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(
    provider.getPqPubkey('0x' + '44'.repeat(32)),
    /rpc response body is missing result/,
  );
});

test('ShellProvider rejects malformed RPC error responses', async () => {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return rpc({ jsonrpc: '2.0', id: body.id, error: { code: 'bad', message: 123 } });
  };
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(
    provider.getPqPubkey('0x' + '44'.repeat(32)),
    /rpc error response is malformed/,
  );
});

for (const method of ['pendingCount', 'transactionCount']) {
  test(`${method} requires a hex count and preserves large values exactly`, async () => {
    const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
    function readCount(result) {
      globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
      return provider[method]();
    }

    for (const result of ['0x0', '0x20000000000001', '0xFF']) {
      assert.equal(await readCount(result), result);
    }
    for (const result of [false, '', 0, null, ['0x1'], '42', '0x', '0x1g']) {
      await assert.rejects(readCount(result), {
        message: `shell_${method} returned an invalid transaction count`,
      });
    }
  });
}

test('getStorageProfile rejects malformed results instead of reporting an unavailable profile', async () => {
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  for (const result of [{}, null, [], 'full', { profile: null }, { profile: ['full'] }, { profile: 'unknown' }]) {
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result });
    await assert.rejects(provider.getStorageProfile(), /shell_getStorageProfile returned an invalid profile/);
  }
});

test('getStorageProfile accepts canonical names and the legacy light alias', async () => {
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  for (const profile of ['archive', 'full', 'pruned', 'light']) {
    globalThis.fetch = async (_url, init) => rpc({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result: { profile } });
    assert.equal(await provider.getStorageProfile(), profile);
  }
});

test('getStorageProfile preserves RPC errors outside the supported fallbacks', async (t) => {
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });
  let error = { code: -32603, message: 'storage profile not configured on this node' };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { id } = JSON.parse(init.body);
    return rpc({ jsonrpc: '2.0', id, error });
  });

  await assert.rejects(provider.getStorageProfile(), {
    code: -32603,
    message: '[-32603] storage profile not configured on this node',
  });
  error = { code: -32003, message: 'witness store not configured' };
  await assert.rejects(provider.getStorageProfile(), { code: -32003 });

  error = { code: -32601, message: 'Method not found' };
  assert.equal(await provider.getStorageProfile(), undefined);
});

test('ShellProvider rejects fractional error codes before applying the storage profile fallback', async () => {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return rpc({
      jsonrpc: '2.0',
      id: body.id,
      error: { code: -32003.5, message: 'storage profile not configured on this node' },
    });
  };
  const provider = createShellProvider({ rpcHttpUrl: RPC_URL });

  await assert.rejects(provider.getStorageProfile(), /rpc error response is malformed/);
});

function rpc(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
