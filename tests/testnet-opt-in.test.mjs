import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('disabled testnet flow ignores invalid minimum balance configuration', () => {
  const file = fileURLToPath(new URL('./pqvm.contract.testnet.e2e.test.mjs', import.meta.url));
  const output = execFileSync(process.execPath, ['--test', '--test-reporter=tap', file], {
    encoding: 'utf8',
    env: { SHELL_SDK_MIN_BALANCE_WEI: 'invalid' },
  });
  assert.match(output, /^ok \d+ - .*# SKIP/m);
});
