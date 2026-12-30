import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolvePackageSpec } from '../scripts/package-spec.mjs';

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

test('package verification resolves npm archive paths before changing directories', () => {
  for (const suffix of ['tgz', 'tar.gz', 'tar', 'TGZ', 'TAR.GZ']) {
    const archive = `./release candidate.${suffix}`;
    assert.equal(resolvePackageSpec(archive), path.resolve(archive));
    assert.equal(resolvePackageSpec(`file:${archive}`), path.resolve(archive));
    assert.equal(resolvePackageSpec(`file:./release%20candidate.${suffix}`), path.resolve(archive));
  }
});

test('package verification leaves registry specs, remote URLs and npm home paths intact', () => {
  for (const spec of ['shell-sdk@0.14.0-rc.3', 'https://example.org/sdk.tar.gz', 'file:~/sdk.tgz']) {
    assert.equal(resolvePackageSpec(spec), spec);
  }
});
