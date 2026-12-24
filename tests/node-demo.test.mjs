import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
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
