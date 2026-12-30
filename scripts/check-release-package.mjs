import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';

const [target, ...extra] = process.argv.slice(2);
if (extra.length || target?.trim() === '') {
  console.error('Expected a single nonblank package spec or no arguments. Check each archive separately.');
  process.exit(1);
}

const expected = JSON.parse(readFileSync('package.json', 'utf8'));
const consumer = mkdtempSync(path.join(tmpdir(), 'shell-sdk-package-'));

function run(command, args) {
  const result = spawnSync(command, args, { cwd: consumer, encoding: 'utf8' });
  assert.equal(result.status, 0, `${command} failed: ${result.error ?? (result.stderr || result.stdout)}`);
  return result.stdout;
}

try {
  const spec = target ?? path.join(consumer, JSON.parse(execFileSync('npm',
    ['pack', '--json', '--pack-destination', consumer], { encoding: 'utf8' }))[0].filename);
  // npm installs from the temporary consumer, so resolve local tarballs in the caller's directory.
  let installSpec = spec;
  if (spec.endsWith('.tgz')) {
    if (!spec.includes(':')) {
      installSpec = path.resolve(spec);
    } else if (spec.startsWith('file:') && !spec.startsWith('file:~/')) {
      installSpec = new URL(spec, pathToFileURL(process.cwd() + path.sep)).href;
    }
  }
  // npm can otherwise walk up from an empty consumer and install into a parent project.
  const install = ['install', '--prefix', consumer, '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock'];
  for (let attempt = 0; ; attempt++) {
    try {
      run('npm', [...install, '--prefer-online', installSpec, `typescript@${expected.devDependencies.typescript}`]);
      break;
    } catch (error) {
      const message = String(error?.message);
      const versionNotVisible = spec === `${expected.name}@${expected.version}` &&
        message.includes('npm error code ETARGET') &&
        message.includes(`No matching version found for ${spec}.`);
      if (!versionNotVisible || attempt >= 2) throw error;
      const delay = 5000 * (attempt + 1);
      console.error(`Registry has not exposed ${spec}; retrying in ${delay / 1000}s`);
      await setTimeout(delay);
    }
  }
  const root = path.join(consumer, 'node_modules', expected.name);
  const installed = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(installed.version, expected.version, 'Installed version must match the release');
  assert.equal(installed.bin?.['shell-sdk'], 'dist/cli.js', 'CLI entry must survive packing');
  assert.deepEqual(installed.exports, expected.exports, 'Public exports must survive packing');
  for (const entry of Object.values(installed.exports)) {
    for (const file of [entry.types, entry.import]) {
      assert.ok(statSync(path.join(root, file)).isFile(), `Missing public file: ${file}`);
    }
  }
  for (const file of ['README.md', 'node-demo.mjs', 'browser-demo.html']) {
    const example = path.join('examples', 'minimal-dapp', file);
    const info = statSync(path.join(root, example), { throwIfNoEntry: false });
    assert.ok(info?.isFile() && info.size > 0, `Missing or empty example: ${example}`);
  }
  const imports = Object.keys(installed.exports).map((entry) =>
    entry === '.' ? installed.name : installed.name + entry.slice(1));
  // Resolve declarations from the installed package, including their transitive imports.
  writeFileSync(path.join(consumer, 'consumer.mts'),
    imports.map((entry) => `import {} from ${JSON.stringify(entry)};`).join('\n'));
  // Compile the fixture inside the consumer so its named imports resolve to the installed SDK.
  copyFileSync(new URL('../tests/fixtures/provider-types.mts', import.meta.url), path.join(consumer, 'provider-types.mts'));
  run(process.execPath, [path.join(consumer, 'node_modules', 'typescript', 'bin', 'tsc'),
    '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'ES2022', 'consumer.mts', 'provider-types.mts']);
  run(process.execPath, ['--input-type=module', '-e',
    `for (const entry of ${JSON.stringify(imports)}) await import(entry);`]);
  // Run the same export assertions against the installed JavaScript, independent of its declarations.
  const exportTest = 'runtime-exports.test.mjs';
  copyFileSync(new URL(`../tests/${exportTest}`, import.meta.url), path.join(consumer, exportTest));
  run(process.execPath, ['--test', exportTest]);
  function runCli(args) {
    // On POSIX, launch the installed executable so a broken shebang fails the check.
    if (process.platform === 'win32') {
      return run(process.execPath, [path.join(root, installed.bin['shell-sdk']), ...args]);
    }
    return run(path.join(consumer, 'node_modules', '.bin', 'shell-sdk'), args);
  }
  const help = runCli(['--help']);
  assert.match(help, /shell-sdk contract <command>/);
  // Address storage exercises PQABI lowering while keeping the public ABI identical.
  const source = `pragma solidity ^0.8.30;
    contract Counter {
      address public owner;
      function value() public pure returns (uint256) { return 7; }
    }`;
  run(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { compileSolidity, loadContractArtifact, saveContractArtifact } from 'shell-sdk/contracts/compiler';

    // Consumers can use precompiled artifacts without installing solc.
    const artifact = {
      contractName: 'Counter',
      abi: [{ type: 'function', name: 'value', stateMutability: 'pure', inputs: [], outputs: [{ type: 'uint256' }] }],
      bytecode: '0x6000',
    };
    const file = 'artifacts/Counter.json';
    await saveContractArtifact(file, artifact);
    assert.deepEqual(await loadContractArtifact(file), artifact);

    await assert.rejects(compileSolidity({ contractName: 'Counter', sources: [
      { path: 'Counter.sol', content: ${JSON.stringify(source)} }
    ] }), /requires the optional solc peer/);
  `]);
  run('npm', [...install, `solc@${installed.peerDependencies.solc}`]);
  writeFileSync(path.join(consumer, 'Counter.sol'), source);
  const [evm, pqvm] = ['evm', 'pqvm'].map((target) => {
    runCli(['contract', 'compile', '--source', 'Counter.sol', '--contract', 'Counter',
      '--out', `${target}.json`, ...(target === 'pqvm' ? ['--pqvm'] : [])]);
    const artifact = JSON.parse(readFileSync(path.join(consumer, `${target}.json`), 'utf8'));
    assert.equal(artifact.contractName, 'Counter');
    assert.match(artifact.bytecode, /^0x[0-9a-f]+$/i);
    assert.ok(artifact.abi.some((entry) => entry.type === 'function' && entry.name === 'value'));
    assert.match(artifact.deployedBytecode, /^0x[0-9a-f]+$/i);
    return artifact;
  });
  const owner = evm.abi.find((entry) => entry.type === 'function' && entry.name === 'owner');
  assert.equal(owner?.outputs[0]?.type, 'address', 'Expected the public address getter');
  assert.deepEqual(pqvm.abi, evm.abi, 'PQABI must preserve the public ABI');
  assert.notEqual(pqvm.deployedBytecode, evm.deployedBytecode, '--pqvm must change the address getter runtime');
  console.log(`Verified ${installed.name}@${installed.version}: imports, declarations, examples, CLI and EVM/PQABI compilation`);
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
