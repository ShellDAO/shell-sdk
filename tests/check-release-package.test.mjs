import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(new URL('../scripts/check-release-package.mjs', import.meta.url));

test('package verification rejects blank or multiple targets before invoking npm', () => {
  for (const args of [[''], ['  '], ['first.tgz', 'second.tgz']]) {
    const result = spawnSync(process.execPath, [check, ...args], {
      encoding: 'utf8',
      // Invalid arguments must fail even when npm is unavailable.
      env: { ...process.env, PATH: '' },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /expected a single nonblank package spec or no arguments/i);
    assert.equal(result.stdout, '');
  }
});
