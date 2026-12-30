import assert from 'node:assert/strict';
import { link, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const COUNTER_SOURCE = fileURLToPath(new URL('../contracts/PqvmCounter.sol', import.meta.url));

test('cli prints contract help', () => {
  const result = spawnSync(process.execPath, [CLI, 'contract', 'help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /contract compile/);
  assert.match(result.stdout, /\[--pqvm \[--native-address-context-height <height>\]\]/);
  assert.match(result.stdout, /contract deploy .*\[--args <json>\]/);
  assert.match(result.stdout, /contract smoke .*\[--out <artifact\.json>\].*\[--args <json>\]/);
  assert.match(result.stdout, /--args .*constructor arguments.*deploy.*smoke/i);
  assert.match(result.stdout, /smoke deploys a new contract/i);
  assert.match(result.stdout, /smoke prints one JSON value per line/i);
  assert.match(result.stdout, /check the exit status.*read result/i);
  assert.match(result.stdout, /--gas-limit .*per transaction.*1,500,000 for deploy.*120,000 for write/i);
  assert.match(result.stdout, /smoke --write.*same limit.*each transaction/i);
  assert.match(result.stdout, /\.shell-sdk-smoke-artifact\.json in the current directory/);
  assert.match(result.stdout, /overwrite .*before deployment.*--out/i);
  assert.match(result.stdout, /--keystore .*SHELL_KEYSTORE_PATH/);
  assert.match(result.stdout, /--password .*SHELL_KEYSTORE_PASSWORD/);
});

test('cli rejects a bare subcommand before checking contract options', () => {
  const result = spawnSync(process.execPath, [
    CLI, 'compile', '--source', COUNTER_SOURCE,
  ], { encoding: 'utf8' });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /shell-sdk contract <command>/);
  assert.doesNotMatch(result.stderr, /missing --source/);
});

test('cli accepts help without a contract subcommand', () => {
  for (const args of [[], ['help'], ['--help'], ['contract', '--help']]) {
    const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /shell-sdk contract <command>/);
  }
});

for (const prefix of [[], ['contract'], ['contract', 'compile']]) {
  for (const flags of [['--help', 'false'], ['--help=false']]) {
    const args = [...prefix, ...flags];
    test(`shell-sdk ${args.join(' ')} rejects a value on the help flag`, () => {
      const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: {} });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /--help does not take a value/);
      assert.equal(result.stdout, '');
    });
  }
}

test('contract compile --help leaves an existing artifact untouched', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-help-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'PqvmCounter.json');
  await writeFile(out, 'original');

  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'compile',
    '--source', COUNTER_SOURCE,
    '--contract', 'PqvmCounter',
    '--out', out,
    '--help',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(out, 'utf8'), 'original');
  assert.match(result.stdout, /contract compile/);
});

for (const flags of [['--__proto__'], ['--__proto__', 'value']]) {
  test(`contract compile rejects prototype option ${flags.join(' ')} before checking inputs`, () => {
    const result = spawnSync(process.execPath, [
      CLI, 'contract', 'compile', ...flags,
    ], { encoding: 'utf8', env: {} });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown compile option --__proto__/);
  });
}

test('contract compile rejects an unknown target option before replacing the artifact', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-target-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'PqvmCounter.json');
  await writeFile(out, 'original');
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'compile',
    '--source', COUNTER_SOURCE,
    '--contract', 'PqvmCounter',
    '--out', out,
    '--target', 'pqvm',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown.*--target/);
  assert.equal(await readFile(out, 'utf8'), 'original');
});

test('contract smoke checks required compilation inputs before requesting a keystore', () => {
  const run = (...flags) => spawnSync(process.execPath, [
    CLI, 'contract', 'smoke', ...flags,
  ], { encoding: 'utf8', env: {} });

  for (const [flags, expected] of [
    [['--contract', 'Counter'], 'missing --source'],
    [['--source', 'missing.sol'], 'missing --contract'],
    [['--source', 'missing.sol', '--contract', 'Counter'], 'missing --keystore'],
  ]) {
    const result = run(...flags);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), expected);
  }
});

for (const command of ['compile', 'smoke']) {
  test(`contract ${command} rejects blank paths before reading files or requesting credentials`, () => {
    for (const [source, out, flag] of [
      ['   ', 'Counter.json', '--source'],
      ['missing.sol', ' \t ', '--out'],
    ]) {
      const result = spawnSync(process.execPath, [
        CLI, 'contract', command, '--source', source, '--contract', 'Counter', '--out', out,
      ], { encoding: 'utf8', env: {} });

      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), `${flag} requires a nonblank path`);
    }
  });

  test(`contract ${command} rejects blank contract names before reading files or requesting credentials`, () => {
    const result = spawnSync(process.execPath, [
      CLI, 'contract', command, '--source', 'missing.sol', '--contract', '   ', '--out', 'Counter.json',
    ], { encoding: 'utf8', env: {} });

    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), '--contract requires a nonblank contract name');
  });

  test(`contract ${command} requires --pqvm for native context before reading files or credentials`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-native-height-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const result = spawnSync(process.execPath, [
      CLI, 'contract', command,
      '--source', 'missing.sol', '--contract', 'Counter', '--out', 'Counter.json',
      '--native-address-context-height', '2',
    ], { cwd: dir, encoding: 'utf8', env: {} });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /--native-address-context-height requires --pqvm/);
  });

  test(`contract ${command} rejects invalid native heights before reading files or credentials`, () => {
    for (const height of ['1.5', '9007199254740992']) {
      const result = spawnSync(process.execPath, [
        CLI, 'contract', command, '--pqvm', '--native-address-context-height', height,
        '--source', 'missing.sol', '--contract', 'Counter', '--out', 'Counter.json',
      ], { encoding: 'utf8', env: {} });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /--native-address-context-height requires a nonnegative safe integer/);
    }
  });

  test(`contract ${command} rejects duplicate --source flags before overwriting the first source`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-duplicate-source-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const first = path.join(dir, 'First.sol');
    const original = 'contract First {}';
    await writeFile(first, original);
    await writeFile(path.join(dir, 'input.json'), 'placeholder');

    const result = spawnSync(process.execPath, [
      CLI, 'contract', command,
      '--source', first,
      '--source', COUNTER_SOURCE,
      '--contract', 'PqvmCounter',
      '--out', first,
    ], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, SHELL_CHAIN_ID: '1337', SHELL_KEYSTORE_PATH: 'input.json', SHELL_KEYSTORE_PASSWORD: '' },
    });

    assert.equal(await readFile(first, 'utf8'), original);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /duplicate --source/);
  });

  test(`contract ${command} rejects duplicate --native-address-context-height flags before replacing the artifact`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-duplicate-height-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'artifact.json');
    await writeFile(out, 'original');
    await writeFile(path.join(dir, 'input.json'), 'placeholder');
    await writeFile(path.join(dir, 'Context.sol'), 'contract Context { function caller() external view returns(address) { return msg.sender; } }');

    const result = spawnSync(process.execPath, [
      CLI, 'contract', command, '--source', 'Context.sol', '--contract', 'Context', '--out', out,
      '--pqvm', '--native-address-context-height', '1', '--native-address-context-height', '2',
    ], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        SHELL_CHAIN_ID: '1337', SHELL_RPC_URL: 'http://localhost:8545',
        SHELL_KEYSTORE_PATH: 'input.json', SHELL_KEYSTORE_PASSWORD: '',
      },
    });

    assert.equal(await readFile(out, 'utf8'), 'original');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /duplicate --native-address-context-height/);
  });

  test(`contract ${command} rejects duplicate --contract flags before replacing the artifact`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-duplicate-contract-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'artifact.json');
    await writeFile(out, 'original');
    await writeFile(path.join(dir, 'Pair.sol'), 'contract First {} contract Second {}');
    await writeFile(path.join(dir, 'input.json'), 'placeholder');

    const result = spawnSync(process.execPath, [
      CLI, 'contract', command, '--source', 'Pair.sol',
      '--contract', 'First', '--contract', 'Second', '--out', out,
    ], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env, SHELL_CHAIN_ID: '1337', SHELL_RPC_URL: 'http://localhost:8545',
        SHELL_KEYSTORE_PATH: 'input.json', SHELL_KEYSTORE_PASSWORD: '',
      },
    });

    assert.equal(await readFile(out, 'utf8'), 'original');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /duplicate --contract/);
  });
}

test('contract compile rejects duplicate --out flags without replacing either artifact', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-duplicate-out-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = path.join(dir, 'first.json');
  const second = path.join(dir, 'second.json');
  await writeFile(first, 'first');
  await writeFile(second, 'second');

  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'compile',
    '--source', COUNTER_SOURCE,
    '--contract', 'PqvmCounter',
    '--out', first,
    '--out', second,
  ], { encoding: 'utf8' });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /duplicate --out/);
  assert.equal(await readFile(first, 'utf8'), 'first');
  assert.equal(await readFile(second, 'utf8'), 'second');
});

test('contract compile rejects inline options before replacing the artifact', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-inline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'PqvmCounter.json');
  await writeFile(out, 'original');
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'compile',
    '--source', COUNTER_SOURCE,
    '--contract', 'PqvmCounter',
    '--out', out,
    '--native-address-context-height=2',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /--native-address-context-height <value>/);
  assert.equal(await readFile(out, 'utf8'), 'original');
});

test('unexpected positional arguments report the position without echoing values', () => {
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'deploy', '--password', 'first-part', 'second-part',
  ], { encoding: 'utf8', env: {} });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /first-part|second-part/);
  assert.match(result.stderr, /unexpected argument at position 3 after the subcommand/i);
  assert.match(result.stderr, /quote values containing spaces/i);
});

test('unknown contract commands show usage without echoing the command argument', () => {
  for (const input of ['--password=example=value', 'misplaced-value']) {
    const result = spawnSync(process.execPath, [CLI, 'contract', input], { encoding: 'utf8', env: {} });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown command/i);
    assert.match(result.stderr, /shell-sdk contract <command>/);
    assert.doesNotMatch(result.stdout + result.stderr, /example=value|misplaced-value/);
  }
});

test('inline option errors omit the supplied value', () => {
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'smoke', '--password=example=value',
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--password <value>/);
  assert.doesNotMatch(result.stderr, /example/);
});

for (const command of ['deploy', 'write', 'read']) {
  const flags = { '--artifact': 'missing.json' };
  if (command !== 'deploy') {
    flags['--address'] = '0x' + '11'.repeat(32);
    flags['--function'] = 'count';
  }

  test(`contract ${command} rejects blank artifact paths before loading files or credentials`, () => {
    const args = Object.entries({ ...flags, '--artifact': ' \t ' }).flat();
    const result = spawnSync(process.execPath, [CLI, 'contract', command, ...args], {
      encoding: 'utf8', env: {},
    });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), '--artifact requires a nonblank path');
  });

  for (const missing of Object.keys(flags)) {
    test(`contract ${command} reports missing ${missing} before loading files or credentials`, () => {
      const args = Object.entries(flags).filter(([key]) => key !== missing).flat();
      const result = spawnSync(process.execPath, [CLI, 'contract', command, ...args], {
        encoding: 'utf8', env: {},
      });
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), `missing ${missing}`);
    });
  }
}

for (const command of ['read', 'write']) {
  test(`contract ${command} validates the call target before loading files or credentials`, () => {
    const run = (address, name) => spawnSync(process.execPath, [
      CLI, 'contract', command, '--artifact', 'missing.json',
      '--address', address, '--function', name,
    ], { encoding: 'utf8', env: {} });

    const invalid = run('invalid-address', 'count');
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /--address must be a valid Shell address/);
    assert.doesNotMatch(invalid.stderr, /invalid-address/);

    const address = '0x' + 'aB'.repeat(32);
    const blank = run(address, '   ');
    assert.equal(blank.status, 1);
    assert.equal(blank.stderr.trim(), '--function requires a nonblank function name');

    const valid = run(address, 'count()');
    assert.equal(valid.status, 1);
    assert.match(valid.stderr, command === 'write' ? /missing --keystore/ : /ENOENT/);
  });
}

test('contract deploy validates constructor arguments before requesting credentials', () => {
  const run = (args) => spawnSync(process.execPath, [
    CLI, 'contract', 'deploy', '--artifact', 'missing.json', '--args', args,
  ], { encoding: 'utf8', env: {} });

  const malformed = run('[sample]');
  assert.equal(malformed.status, 1);
  assert.equal(malformed.stderr.trim(), '--args must be a valid JSON array');
  assert.doesNotMatch(malformed.stdout + malformed.stderr, /sample/);

  const unsafe = run('[9007199254740993]');
  assert.equal(unsafe.status, 1);
  assert.match(unsafe.stderr, /--args contains an unsafe integer/);

  const valid = run('["9007199254740993n"]');
  assert.equal(valid.status, 1);
  assert.match(valid.stderr, /missing --keystore/);
});

for (const command of ['deploy', 'write']) {
  test(`contract ${command} validates chain ID and gas limit before requesting credentials`, () => {
    const run = (...flags) => spawnSync(process.execPath, [
      CLI, 'contract', command, '--artifact', 'missing.json',
      ...(command === 'write' ? ['--address', '0x' + '11'.repeat(32), '--function', 'count'] : []),
      ...flags,
    ], { encoding: 'utf8', env: { SHELL_CHAIN_ID: '0' } });

    for (const result of [run(), run('--chain-id', 'invalid')]) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /--chain-id must be a positive integer/);
    }

    const badGas = run('--chain-id', '1337', '--gas-limit', '0');
    assert.equal(badGas.status, 1);
    assert.match(badGas.stderr, /--gas-limit must be a positive integer/);

    const valid = run('--chain-id', '1337', '--gas-limit', '120000');
    assert.equal(valid.status, 1);
    assert.match(valid.stderr, /missing --keystore/);
  });
}

for (const flag of ['--args', '--write-args', '--read-args']) {
  test(`contract smoke identifies malformed JSON in ${flag} without echoing the input`, () => {
    const result = spawnSync(process.execPath, [
      CLI, 'contract', 'smoke', '--write', 'set', '--read', 'get', flag, '[sample]',
    ], { encoding: 'utf8', env: {} });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /sample/);
    assert.equal(result.stderr.trim(), `${flag} must be a valid JSON array`);
  });
}

for (const flags of [
  ['--out'], ['--out=other.json'], ['--chain-id'], ['--gas-limit'], ['--args'], ['--write'], ['--read'],
  ['--out', 'other.json', '--out', '.shell-sdk-smoke-artifact.json'],
  ['--output', 'other.json'],
  ['--rpc-url', 'http://127.0.0.1:9999'],
  ['--rpc', 'http://127.0.0.1:8545', '--rpc', 'http://127.0.0.1:9999'],
  ['--chain-id', '1', '--chain-id', '1337'],
  ['--args', '[1]', '--args', '[2]'],
  ['--chain-id', '0'],
  ['--gas-limit', '9007199254740992'],
  ['--args', ''],
  ['--write-args', '', '--write', 'increment'],
  ['--read-args', '', '--read', 'getNumber'],
  ['--args', '{}'],
  ['--args', '[7]'],
  ['--args', '[1e400]'],
  ['--write-args', '[[-1e400]]', '--write', 'set'],
  ['--read-args', '[{"value":1e400}]', '--read', 'get'],
  ['--write', '   '],
  ['--read', '   '],
  ['--write', 'setNumber'],
  ['--write', 'setNumber', '--write-args', '["invalid"]'],
  ['--read', 'missingMethod', '--write', 'increment'],
  ['--write-args', '["7n"]', '--read', 'get'],
  ['--read-args', '[]', '--write', 'set'],
  ['--write-args', '[[9007199254740993]]', '--write', 'set'],
  ['--read-args', 'null', '--write', 'set', '--read', 'get'],
]) {
  const label = flags.map((value) => value === '' ? '""' : value).join(' ');
  test(`contract smoke rejects ${label} without overwriting the default artifact`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-smoke-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const out = path.join(dir, '.shell-sdk-smoke-artifact.json');
    await writeFile(out, 'original');
    await writeFile(path.join(dir, 'input.json'), 'placeholder');

    const result = spawnSync(process.execPath, [
      CLI, 'contract', 'smoke',
      '--source', COUNTER_SOURCE,
      '--contract', 'PqvmCounter',
      '--keystore', 'input.json',
      ...flags,
    ], { cwd: dir, encoding: 'utf8', env: { SHELL_CHAIN_ID: '1337', SHELL_KEYSTORE_PASSWORD: '' } });

    assert.equal(result.status, 1);
    assert.equal(await readFile(out, 'utf8'), 'original');
    assert.ok(result.stderr.includes(flags[0].split('=')[0]), result.stderr);
  });
}

test('contract smoke validates constructor arguments before replacing the artifact', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-smoke-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'Counter.sol'), 'pragma solidity ^0.8.0; contract Counter { constructor(uint256 initial) {} }');
  await writeFile(path.join(dir, 'input.json'), 'placeholder');
  const out = path.join(dir, 'artifact.json');
  await writeFile(out, 'original');

  // An empty password stops the valid case before signing or contacting a node.
  const run = (args) => spawnSync(process.execPath, [
    CLI, 'contract', 'smoke',
    '--source', 'Counter.sol', '--contract', 'Counter',
    '--keystore', 'input.json', '--out', out, ...args,
  ], { cwd: dir, encoding: 'utf8', env: { SHELL_KEYSTORE_PASSWORD: '' } });

  for (const args of [[], ['--args', '["invalid"]']]) {
    const result = run(args);
    assert.equal(result.status, 1);
    assert.equal(await readFile(out, 'utf8'), 'original');
    assert.match(result.stderr, /--args/);
  }

  const valid = run(['--args', '["7n"]']);
  assert.equal(valid.status, 1);
  assert.match(valid.stderr, /missing --password/);
  assert.equal(JSON.parse(await readFile(out, 'utf8')).contractName, 'Counter');
});

test('contract smoke keeps constructor, write and read arguments separate during ABI validation', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-smoke-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Different argument counts make any mix-up fail ABI validation.
  await writeFile(path.join(dir, 'Grid.sol'), `
    pragma solidity ^0.8.0;
    contract Grid {
      mapping(uint256 => mapping(uint256 => uint256)) public cells;
      constructor(uint256 initial) { cells[0][0] = initial; }
      function set(uint256 x, uint256 y, uint256 value) external { cells[x][y] = value; }
    }
  `);
  await writeFile(path.join(dir, 'input.json'), 'placeholder');
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'smoke',
    '--source', 'Grid.sol', '--contract', 'Grid', '--args', '["7n"]',
    '--keystore', 'input.json', '--out', 'artifact.json',
    '--write', 'set', '--write-args', '[1, 2, "9n"]',
    '--read', 'cells', '--read-args', '[1, 2]',
  ], { cwd: dir, encoding: 'utf8', env: { SHELL_KEYSTORE_PASSWORD: '' } });

  // Stop after local validation, before signing or contacting a node.
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing --password/);
  const artifact = JSON.parse(await readFile(path.join(dir, 'artifact.json'), 'utf8'));
  assert.equal(artifact.contractName, 'Grid');
});

test('contract smoke accepts matching ABI calls before requesting credentials', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-smoke-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'input.json'), 'placeholder');
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'smoke',
    '--source', COUNTER_SOURCE, '--contract', 'PqvmCounter',
    '--keystore', 'input.json', '--out', 'artifact.json',
    '--write', 'setNumber(uint256)', '--write-args', '["7n"]',
    '--read', 'getNumber',
  ], { cwd: dir, encoding: 'utf8', env: { SHELL_KEYSTORE_PASSWORD: '' } });

  // Stop before signing or connecting to a node.
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing --password/);
  const artifact = JSON.parse(await readFile(path.join(dir, 'artifact.json'), 'utf8'));
  assert.equal(artifact.contractName, 'PqvmCounter');
});

for (const source of ['--rpc', 'SHELL_RPC_URL']) {
  test(`contract smoke rejects a malformed ${source} without printing the endpoint`, () => {
    const invalid = 'https://rpc.example.com:invalid/private-path?key=example-value';
    const result = spawnSync(process.execPath, [
      CLI, 'contract', 'smoke', ...(source === '--rpc' ? ['--rpc', invalid] : []),
    ], { encoding: 'utf8', env: source === '--rpc' ? {} : { SHELL_RPC_URL: invalid } });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid RPC URL/);
    assert.doesNotMatch(result.stdout + result.stderr, /rpc\.example\.com|private-path|example-value/);
  });

  test(`contract smoke rejects an invalid ${source} before replacing the artifact`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-smoke-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'artifact.json');
    await writeFile(out, 'original');
    await writeFile(path.join(dir, 'input.json'), 'placeholder');

    const invalid = 'ws://localhost:8546';
    const result = spawnSync(process.execPath, [
      CLI, 'contract', 'smoke',
      '--source', COUNTER_SOURCE, '--contract', 'PqvmCounter',
      '--keystore', 'input.json', '--out', out,
      ...(source === '--rpc' ? ['--rpc', invalid] : []),
    ], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env, SHELL_CHAIN_ID: '1337', SHELL_KEYSTORE_PASSWORD: '',
        SHELL_RPC_URL: source === '--rpc' ? 'http://localhost:8545' : invalid,
      },
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /rpcHttpUrl must use http or https/);
    assert.equal(await readFile(out, 'utf8'), 'original');
  });
}

for (const command of ['read', 'deploy', 'write']) {
  test(`contract ${command} rejects duplicate --rpc flags without printing the endpoints`, () => {
    const result = spawnSync(process.execPath, [
      CLI, 'contract', command, '--artifact', 'missing.json',
      '--rpc', 'http://127.0.0.1:8545', '--rpc', 'http://127.0.0.1:9999',
    ], {
      encoding: 'utf8',
      env: { ...process.env, SHELL_KEYSTORE_PATH: '' },
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /duplicate --rpc/);
    assert.doesNotMatch(result.stderr, /127\.0\.0\.1/);
  });

  test(`contract ${command} rejects an unknown RPC option before loading inputs`, () => {
    const result = spawnSync(process.execPath, [
      CLI, 'contract', command, '--rpc-url', 'http://127.0.0.1:9999', '--artifact', 'missing.json',
    ], {
      encoding: 'utf8',
      env: { ...process.env, SHELL_KEYSTORE_PATH: '', SHELL_RPC_URL: 'http://localhost:8545' },
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`unknown ${command} option --rpc-url`));
    assert.doesNotMatch(result.stderr, /127\.0\.0\.1/);
  });
}

for (const [command, flag] of [
  ['deploy', '--password'],
  ['write', '--function'],
  ['read', '--artifact'],
]) {
  test(`contract ${command} rejects repeated ${flag} without echoing either value`, () => {
    const result = spawnSync(process.execPath, [
      CLI, 'contract', command, flag, 'first-value', flag, 'second-value',
    ], { encoding: 'utf8', env: { ...process.env, SHELL_KEYSTORE_PATH: '' } });

    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`duplicate ${flag}`));
    assert.doesNotMatch(result.stdout + result.stderr, /first-value|second-value/);
  });
}

test('contract compile accepts repeated boolean flags', () => {
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'compile', '--pqvm', '--pqvm', '--help', '--help',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /contract compile/);
});

test('contract read rejects a missing argument value before loading the artifact', () => {
  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'read', '--args', '--artifact', 'missing.json',
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--args requires a value/);
});

for (const [command, ...args] of [
  ['deploy', '--artifact', 'missing.json'],
  ['write', '--artifact', 'missing.json', '--address', '0x' + '11'.repeat(32), '--function', 'set'],
  ['smoke', '--source', 'missing.sol', '--contract', 'Counter'],
]) {
  for (const source of ['--keystore', 'SHELL_KEYSTORE_PATH']) {
    test(`contract ${command} rejects a blank keystore path from ${source} before compilation or password lookup`, () => {
      const flags = source === '--keystore' ? ['--keystore', ' \t '] : [];
      const result = spawnSync(process.execPath, [CLI, 'contract', command, ...args, ...flags], {
        encoding: 'utf8',
        env: { SHELL_KEYSTORE_PATH: flags.length ? 'fallback.json' : ' \t ' },
      });
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), '--keystore requires a nonblank path');
    });
  }
}

test('contract smoke rejects duplicate --keystore flags before writing either input', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-smoke-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = path.join(dir, 'first.json');
  const second = path.join(dir, 'second.json');
  await writeFile(first, 'first');
  await writeFile(second, 'second');

  const result = spawnSync(process.execPath, [
    CLI, 'contract', 'smoke',
    '--source', COUNTER_SOURCE, '--contract', 'PqvmCounter',
    '--keystore', first, '--keystore', second, '--out', first,
  ], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, SHELL_CHAIN_ID: '1337', SHELL_RPC_URL: 'http://localhost:8545', SHELL_KEYSTORE_PASSWORD: '' },
  });

  assert.equal(result.status, 1);
  assert.equal(await readFile(first, 'utf8'), 'first');
  assert.equal(await readFile(second, 'utf8'), 'second');
  assert.match(result.stderr, /duplicate --keystore/);
  assert.doesNotMatch(result.stderr, /first\.json|second\.json/);
});

test('contract smoke preserves the keystore when the artifact points to it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-smoke-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keystore = path.join(dir, 'input.json');
  const alias = path.join(dir, '.shell-sdk-smoke-artifact.json');
  await writeFile(keystore, 'placeholder');
  await link(keystore, alias);
  const base = [
    CLI, 'contract', 'smoke',
    '--rpc', 'http://localhost:8545',
    '--source', COUNTER_SOURCE,
    '--contract', 'PqvmCounter',
  ];
  for (const flags of [['--keystore', keystore, '--out', keystore], []]) {
    const result = spawnSync(process.execPath, [...base, ...flags], {
      cwd: dir,
      encoding: 'utf8',
      env: { SHELL_KEYSTORE_PATH: flags.length ? '' : keystore, SHELL_KEYSTORE_PASSWORD: '' },
    });
    assert.equal(result.status, 1);
    assert.equal(await readFile(keystore, 'utf8'), 'placeholder');
    assert.match(result.stderr, /refusing to overwrite keystore/);
  }
});

test('contract compile preserves the Solidity source when --out points to it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-compile-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'PqvmCounter.sol');
  const alias = path.join(dir, 'artifact.json');
  const original = await readFile(COUNTER_SOURCE);
  await writeFile(source, original);
  await link(source, alias);

  for (const out of [source, alias]) {
    const result = spawnSync(process.execPath, [
      CLI, 'contract', 'compile', '--source', source, '--contract', 'PqvmCounter', '--out', out,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /refusing to overwrite Solidity source/);
    assert.deepEqual(await readFile(source), original);
  }
});

test('cli contract compile writes artifact', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-cli-'));
  try {
    const out = path.join(tempDir, 'contract=PqvmCounter.json');
    const result = spawnSync(process.execPath, [
      CLI,
      'contract',
      'compile',
      '--source',
      COUNTER_SOURCE,
      '--contract',
      'PqvmCounter',
      '--out',
      out,
    ], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    const artifact = JSON.parse(await readFile(out, 'utf8'));
    assert.equal(artifact.contractName, 'PqvmCounter');
    assert.equal(artifact.sourcePath, COUNTER_SOURCE);
    assert.match(artifact.bytecode, /^0x(?:[0-9a-f]{2})+$/i);
    assert.equal(summary.contractName, artifact.contractName);
    assert.equal(summary.sourcePath, artifact.sourcePath);
    assert.equal(summary.bytecodeBytes, Buffer.from(artifact.bytecode.slice(2), 'hex').length);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});


for (const flags of [['--pqvm', 'true'], ['--pqvm=true'], ['--pqvm', '']]) {
  const label = flags.map((flag) => flag || '""').join(' ');
  test(`contract compile rejects ${label} instead of emitting EVM bytecode`, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-pqvm-flag-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'PqvmCounter.json');
    const result = spawnSync(process.execPath, [
      CLI, 'contract', 'compile',
      '--source', COUNTER_SOURCE,
      '--contract', 'PqvmCounter',
      '--out', out,
      ...flags,
    ], { encoding: 'utf8' });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /--pqvm does not take a value/);
    await assert.rejects(readFile(out), { code: 'ENOENT' });
  });
}

test('cli native context compile enforces explicit activation arguments', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'shell-sdk-cli-native-'));
  try {
    const source = path.join(tempDir, 'Context.sol');
    await writeFile(source, 'pragma solidity ^0.8.20; contract Context { function caller() external view returns(address) {return msg.sender;} }');
    const out = path.join(tempDir, 'Context.json');
    const base = [CLI, 'contract', 'compile', '--source', source, '--contract', 'Context', '--out', out];
    for (const args of [[], ['--pqvm'], ['--pqvm','--native-address-context-height'], ['--pqvm','--native-address-context-height','1.5'], ['--native-address-context-height','2']]) {
      // Ordinary EVM compilation remains valid; PQVM requires the profile.
      const result = spawnSync(process.execPath, [...base,...args], {encoding:'utf8'});
      assert.equal(result.status, args.length === 0 ? 0 : 1, result.stderr);
    }
    const result = spawnSync(process.execPath, [...base,'--pqvm','--native-address-context-height','2'], {encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(await readFile(out,'utf8')).contractName, 'Context');
  } finally { await rm(tempDir, {recursive:true,force:true}); }
});


test('cli contract read emits JSON for empty and nested bigint results and refuses unsafe integers', async () => {
  const {createServer}=await import('node:http');
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const { encodeAbiParameters, toFunctionSelector } = await import('viem');
  const value = (1n << 200n) + 73n;
  const tupleType = {
    type: 'tuple',
    components: [{ name: 'signed', type: 'int256' }, { name: 'values', type: 'uint256[]' }],
  };
  const pingSelector = toFunctionSelector('ping()');
  const tupleSelector = toFunctionSelector('tuple((int256,uint256[]))');
  const tupleResult = encodeAbiParameters([tupleType], [{ signed: -value, values: [value, 7n] }]);
  const requests=[];
  const server=createServer(async(request,response)=>{
    let raw='';for await(const chunk of request)raw+=chunk;
    const body=JSON.parse(raw);requests.push(body);
    response.setHeader('Content-Type','application/json');
    const data = body.params?.[0]?.data;
    let result = '0x' + '00'.repeat(32);
    if (data === pingSelector) result = '0x';
    if (data?.startsWith(tupleSelector)) result = tupleResult;
    response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
  const directory=await mkdtemp(path.join(os.tmpdir(),'shell-sdk-cli-args-'));
  const artifact=path.join(directory,'Arguments.json');
  const abi=[
    { type: 'function', name: 'ping', stateMutability: 'pure', inputs: [], outputs: [] },
    {type:'function',name:'array',stateMutability:'pure',inputs:[{name:'values',type:'uint256[]'}],outputs:[{type:'uint256'}]},
    {
      type: 'function', name: 'tuple', stateMutability: 'pure',
      inputs: [{ name: 'value', ...tupleType }], outputs: [tupleType],
    },
  ];
  const word=value=>BigInt.asUintN(256,BigInt(value)).toString(16).padStart(64,'0');
  try {
    await writeFile(artifact,JSON.stringify({contractName:'Arguments',abi,bytecode:'0x00'}));
    server.listen(0,'127.0.0.1');await once(server,'listening');
    async function run(fun,args) {
      const child=spawn(process.execPath,[CLI,'contract','read','--artifact',artifact,'--address','0x'+'99'.repeat(32),
        '--function',fun,'--args',args,'--rpc',`http://127.0.0.1:${server.address().port}`],{stdio:['ignore','pipe','pipe']});
      let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
      const [status]=await once(child,'close');return {status,stdout,stderr};
    }
    const ping = await run('ping()', '[]');
    assert.equal(ping.status, 0, ping.stderr);
    assert.equal(requests.at(-1).params[0].data, pingSelector);
    assert.equal(ping.stdout.trim(), 'null');
    const array=await run('array(uint256[])',JSON.stringify([[value.toString()+'n','7n']]));
    assert.equal(array.status,0,array.stderr);assert.equal(array.stdout.trim(),'"0"');
    assert.equal(requests.at(-1).params[0].data,toFunctionSelector('array(uint256[])')+word(32)+word(2)+word(value)+word(7));
    for(const tupleArgs of [[['-7n',[value.toString()+'n','7n']]], [{signed:'-7n',values:[value.toString()+'n','7n']}]] ) {
      const tuple=await run('tuple((int256,uint256[]))',JSON.stringify(tupleArgs));
      assert.equal(tuple.status,0,tuple.stderr);
      assert.deepEqual(JSON.parse(tuple.stdout), {
        signed: (-value).toString(),
        values: [value.toString(), '7'],
      });
      assert.equal(requests.at(-1).params[0].data,tupleSelector+word(32)+word(-7)+word(64)+word(2)+word(value)+word(7));
    }
    const count=requests.length;
    const unsafe=await run('array(uint256[])','[[9007199254740993]]');
    assert.equal(unsafe.status,1);assert.match(unsafe.stderr,/unsafe integer.*n-suffixed/);assert.equal(requests.length,count);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
});
