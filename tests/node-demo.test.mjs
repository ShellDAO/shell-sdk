import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('the Node demo reads the balance from SHELL_RPC_URL without broadcasting', () => {
  const endpoint = 'http://127.0.0.1:19545/demo';
  const result = spawnSync(process.execPath, ['--input-type=module'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, SHELL_RPC_URL: endpoint },
    encoding: 'utf8',
    input: `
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
  assert.match(result.stdout, /Balance \(wei\): 42/);
});
