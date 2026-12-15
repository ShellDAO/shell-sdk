import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('fixture compilation in a path with spaces runs only on direct invocation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sdk fixture '));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ['scripts/compile-contract-fixture.mjs', 'contracts/PqvmCounter.sol']) {
    await mkdir(join(root, dirname(file)));
    await copyFile(new URL(`../${file}`, import.meta.url), join(root, file));
  }
  await symlink(fileURLToPath(new URL('../dist', import.meta.url)), join(root, 'dist'), 'junction');

  const output = join(root, 'tests/fixtures/compiled/PqvmCounter.compiled.json');
  execFileSync(process.execPath, [
    '--input-type=module', '-e', 'import "./scripts/compile-contract-fixture.mjs"',
  ], { cwd: root });
  await assert.rejects(readFile(output), { code: 'ENOENT' });

  await symlink(join(root, 'scripts'), join(root, 'linked scripts'), 'junction');
  for (const directory of ['scripts', 'linked scripts']) {
    execFileSync(process.execPath, [join(directory, 'compile-contract-fixture.mjs')], { cwd: root });
    const artifact = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(artifact.contractName, 'PqvmCounter');
    assert.match(artifact.bytecode, /^0x[0-9a-f]+$/i);
    await rm(output);
  }
});
