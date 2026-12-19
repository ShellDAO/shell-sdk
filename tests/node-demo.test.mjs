import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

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
