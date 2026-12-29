#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { writeArtifact } from "./artifact-writer.js";

import {
  buildDeployTransaction,
  createShellProvider,
  decryptKeystore,
  deployContract,
  encodeFunctionData,
  isShellAddress,
  readContract,
  writeContract,
  type ShellContractArtifact,
} from "./index.js";
import {
  compileSolidity,
  loadContractArtifact,
} from "./contracts-compiler.js";

type CliOptions = Record<string, string | boolean>;

const DEFAULT_SMOKE_ARTIFACT = ".shell-sdk-smoke-artifact.json";

function usage(): string {
  return `shell-sdk contract <command> [options]

Commands:
  contract compile  --source <path> --contract <name> --out <artifact.json> [--pqvm [--native-address-context-height <height>]]
  contract deploy   --artifact <artifact.json> [--args <json>]
  contract write    --artifact <artifact.json> --address <0x...> --function <name> [--args <json>]
  contract read     --artifact <artifact.json> --address <0x...> --function <name> [--args <json>] [--rpc <url>]
  contract smoke    --source <path> --contract <name> [--out <artifact.json>] [--args <json>]
                    [--pqvm [--native-address-context-height <height>]]
                    [--write <name> [--write-args <json>]] [--read <name> [--read-args <json>]]

Smoke deploys a new contract. Adding --write sends a second transaction.
Smoke prints one JSON value per line. Check the exit status and verify the read result separately.

By default, smoke writes ${DEFAULT_SMOKE_ARTIFACT} in the current directory.
It can overwrite an existing file before deployment. Use --out to choose another path.

Signing credentials (required for deploy, write and smoke):
  --keystore <key.json>    Default: SHELL_KEYSTORE_PATH
  --password <password>    Default: SHELL_KEYSTORE_PASSWORD

Shared options:
  --rpc <url>              Default: SHELL_RPC_URL or http://127.0.0.1:8545
  --chain-id <number>      Deploy, write and smoke only. Default: SHELL_CHAIN_ID or 1337
  --gas-limit <number>     Defaults per transaction are 1,500,000 for deploy and 120,000 for write.
                           In smoke --write, an explicit value sets the same limit for each transaction.

Arguments (JSON arrays, e.g. ["7n"] for a bigint):
  --args <json>            Constructor arguments for deploy and smoke, function arguments for read and write
  --write-args <json>      Arguments for smoke --write
  --read-args <json>       Arguments for smoke --read
`;
}

function validateHelpFlag(token: string | undefined, next: string | undefined) {
  if (token?.startsWith("--help=") || (token === "--help" && next !== undefined && !next.startsWith("--"))) {
    throw new Error("--help does not take a value. Use --help alone to show usage.");
  }
}

function parseOptions(argv: string[]): { command: string | undefined; options: CliOptions } {
  const [namespace, command, ...rest] = argv;
  validateHelpFlag(namespace, command);
  if (!namespace || namespace === "help" || namespace === "--help") {
    return { command: undefined, options: {} };
  }
  if (namespace !== "contract") {
    throw new Error("expected 'contract' before the subcommand. Use shell-sdk contract <command> [options]");
  }

  validateHelpFlag(command, rest[0]);
  const options: CliOptions = Object.create(null);
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith("--")) {
      throw new Error(`unexpected argument at position ${index + 1} after the subcommand. Quote values containing spaces.`);
    }
    const key = token.slice(2);
    const next = rest[index + 1];
    const hasValue = next !== undefined && !next.startsWith("--");
    if (key.startsWith("pqvm=") || (key === "pqvm" && hasValue)) {
      throw new Error("--pqvm does not take a value. Use --pqvm alone to select PQVM.");
    }
    validateHelpFlag(token, next);
    const equals = key.indexOf("=");
    if (equals !== -1) {
      throw new Error(`use --${key.slice(0, equals)} <value> with a space instead of '='`);
    }
    if (key !== "pqvm" && key !== "help") {
      if (Object.hasOwn(options, key)) {
        throw new Error(`duplicate --${key} option. Specify it only once.`);
      }
      if (next === "") {
        throw new Error(`--${key} requires a value`);
      }
    }
    if (!hasValue) {
      options[key] = true;
    } else {
      options[key] = next;
      index += 1;
    }
  }

  return { command, options };
}

function stringOption(options: CliOptions, key: string, fallback?: string): string {
  const value = options[key] ?? fallback;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`missing --${key}`);
  }
  return value;
}

function pathOption(
  options: CliOptions,
  key: "source" | "out" | "artifact" | "keystore",
  fallback?: string,
): string {
  const value = stringOption(options, key, fallback);
  if (value.trim() === "") {
    throw new Error(`--${key} requires a nonblank path`);
  }
  return value;
}

function optionalStringOption(options: CliOptions, key: string, fallback?: string): string | undefined {
  const value = options[key] ?? fallback;
  if (value == null || typeof value === "boolean") {
    return undefined;
  }
  return value;
}

function numberOption(options: CliOptions, key: string, fallback: number): number {
  const raw = options[key];
  const value = raw == null || raw === true ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`--${key} must be a positive integer`);
  }
  return value;
}

function parseJsonArgs(options: CliOptions, key = "args"): unknown[] {
  const raw = optionalStringOption(options, key);
  if (!raw) {
    return [];
  }
  const revive = (_key: string, value: unknown) => {
    if (typeof value === "string" && /^-?\d+n$/.test(value)) {
      return BigInt(value.slice(0, -1));
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error(`--${key} contains a number outside the finite range`);
    }
    if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new Error(`--${key} contains an unsafe integer; use an n-suffixed string`);
    }
    return value;
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw, revive);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`--${key} must be a valid JSON array`);
    }
    throw error;
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`--${key} must be a JSON array`);
  }
  return parsed;
}

function getKeystorePath(options: CliOptions): string {
  return pathOption(options, "keystore", process.env.SHELL_KEYSTORE_PATH);
}

async function loadSigner(options: CliOptions) {
  const keystorePath = getKeystorePath(options);
  const password = stringOption(options, "password", process.env.SHELL_KEYSTORE_PASSWORD);
  const keystore = JSON.parse(await readFile(keystorePath, "utf8"));
  return decryptKeystore(keystore, password);
}

function providerFromOptions(options: CliOptions) {
  return createShellProvider({
    rpcHttpUrl: stringOption(options, "rpc", process.env.SHELL_RPC_URL ?? "http://127.0.0.1:8545"),
  });
}

async function compileCommand(
  options: CliOptions,
  mode: "compile" | "smoke",
  validate?: (artifact: ShellContractArtifact) => void,
) {
  const nativeHeight = options["native-address-context-height"];
  const sources = [{ path: pathOption(options, "source") }];
  const contractName = stringOption(options, "contract");
  if (contractName.trim() === "") {
    throw new Error("--contract requires a nonblank contract name");
  }
  const outputPath = pathOption(options, "out");
  const keystorePath = mode === "smoke" ? getKeystorePath(options) : undefined;
  const artifact = await compileSolidity({
    sources,
    contractName,
    target: options.pqvm === true ? "pqvm" : "evm",
    ...(nativeHeight === undefined ? {} : {nativeAddressContextHeight: Number(nativeHeight)}),
  });
  validate?.(artifact);
  await writeArtifact(outputPath, artifact, sources, keystorePath);
  console.log(JSON.stringify({
    contractName: artifact.contractName,
    sourcePath: artifact.sourcePath,
    bytecodeBytes: (artifact.bytecode.length - 2) / 2,
  }));
}

async function deployCommand(options: CliOptions) {
  const constructorArgs = parseJsonArgs(options);
  const chainId = numberOption(options, "chain-id", Number(process.env.SHELL_CHAIN_ID ?? "1337"));
  const gasLimit = numberOption(options, "gas-limit", 1_500_000);
  const artifactPath = pathOption(options, "artifact");
  const provider = providerFromOptions(options);
  const signer = await loadSigner(options);
  const artifact = await loadContractArtifact(artifactPath);
  const result = await deployContract({
    provider,
    signer,
    chainId,
    artifact,
    constructorArgs,
    gasLimit,
    includePublicKey: true,
    wait: true,
  });
  console.log(JSON.stringify(result));
}

function contractCallOptions(options: CliOptions) {
  const artifactPath = pathOption(options, "artifact");
  const address = stringOption(options, "address");
  const functionName = stringOption(options, "function");
  if (!isShellAddress(address)) {
    throw new Error("--address must be a valid Shell address (0x + 64 hex chars)");
  }
  if (functionName.trim() === "") {
    throw new Error("--function requires a nonblank function name");
  }
  return { artifactPath, address, functionName };
}

async function writeCommand(options: CliOptions, args = parseJsonArgs(options)) {
  const chainId = numberOption(options, "chain-id", Number(process.env.SHELL_CHAIN_ID ?? "1337"));
  const gasLimit = numberOption(options, "gas-limit", 120_000);
  const { artifactPath, address, functionName } = contractCallOptions(options);
  const provider = providerFromOptions(options);
  const signer = await loadSigner(options);
  const artifact = await loadContractArtifact(artifactPath);
  const result = await writeContract({
    provider,
    signer,
    chainId,
    address,
    abi: artifact.abi,
    functionName,
    args,
    gasLimit,
    wait: true,
  });
  console.log(JSON.stringify(result));
}

async function readCommand(options: CliOptions, args = parseJsonArgs(options)) {
  const { artifactPath, address, functionName } = contractCallOptions(options);
  const provider = providerFromOptions(options);
  const artifact = await loadContractArtifact(artifactPath);
  const result = await readContract({
    provider,
    address,
    abi: artifact.abi,
    functionName,
    args,
  });
  console.log(JSON.stringify(result ?? null, (_key, value) => typeof value === "bigint" ? value.toString() : value));
}

async function smokeCommand(options: CliOptions) {
  const out = stringOption(options, "out", DEFAULT_SMOKE_ARTIFACT);
  // Validate all requested steps before writing the artifact or submitting a transaction.
  const chainId = numberOption(options, "chain-id", Number(process.env.SHELL_CHAIN_ID ?? "1337"));
  const gasLimit = numberOption(options, "gas-limit", 1_500_000);
  const constructorArgs = parseJsonArgs(options);
  const writeName = optionalStringOption(options, "write");
  const readName = optionalStringOption(options, "read");
  if (writeName?.trim() === "") {
    throw new Error("--write requires a nonblank function name");
  }
  if (readName?.trim() === "") {
    throw new Error("--read requires a nonblank function name");
  }
  if (!writeName && options["write-args"] !== undefined) {
    throw new Error("--write-args requires --write <name>");
  }
  if (!readName && options["read-args"] !== undefined) {
    throw new Error("--read-args requires --read <name>");
  }
  const writeArgs = parseJsonArgs(options, "write-args");
  const readArgs = parseJsonArgs(options, "read-args");
  const provider = providerFromOptions(options);

  await compileCommand({ ...options, out }, "smoke", (artifact) => {
    try {
      // Only check local encoding. The actual deployment resolves its own nonce.
      buildDeployTransaction({ artifact, constructorArgs, chainId, gasLimit, nonce: 0 });
    } catch (cause) {
      throw new Error("cannot encode deployment. Check --args against the contract constructor ABI.", { cause });
    }

    for (const [flag, functionName, args] of [
      ["--write", writeName, writeArgs],
      ["--read", readName, readArgs],
    ] as const) {
      if (!functionName) continue;
      try {
        encodeFunctionData({ abi: artifact.abi, functionName, args });
      } catch (cause) {
        throw new Error(
          `cannot encode ${flag} call. Check the function signature and ${flag}-args against the contract ABI.`,
          { cause },
        );
      }
    }
  });
  const deployResult = await deployContract({
    provider,
    signer: await loadSigner(options),
    chainId,
    artifact: await loadContractArtifact(out),
    constructorArgs,
    gasLimit,
    includePublicKey: true,
    wait: true,
  });
  if (writeName) {
    await writeCommand({
      ...options,
      artifact: out,
      address: deployResult.contractAddress ?? "",
      function: writeName,
    }, writeArgs);
  }
  if (readName) {
    await readCommand({
      ...options,
      artifact: out,
      address: deployResult.contractAddress ?? "",
      function: readName,
    }, readArgs);
  }
  console.log(JSON.stringify({ ok: true, deploy: deployResult }));
}

async function main(argv: string[]) {
  const { command, options } = parseOptions(argv);
  if (!command || command === "help" || command === "--help" || options.help !== undefined) {
    console.log(usage());
    return;
  }
  const compileOptions = ["source", "contract", "out", "pqvm", "native-address-context-height"];
  const signingOptions = ["keystore", "password", "rpc", "chain-id", "gas-limit", "args"];
  const deployOptions = ["artifact", ...signingOptions];
  const allowedOptions = new Map([
    ["compile", compileOptions],
    ["deploy", deployOptions],
    ["write", [...deployOptions, "address", "function"]],
    ["read", ["artifact", "address", "function", "args", "rpc"]],
    ["smoke", [...compileOptions, ...signingOptions, "write", "write-args", "read", "read-args"]],
  ]).get(command);
  for (const [key, value] of Object.entries(options)) {
    if (allowedOptions && !allowedOptions.includes(key)) {
      throw new Error(`unknown ${command} option --${key}. See shell-sdk contract ${command} --help`);
    }
    if (value === true && key !== "pqvm") {
      throw new Error(`--${key} requires a value`);
    }
  }
  const nativeHeight = options["native-address-context-height"];
  if (allowedOptions && nativeHeight !== undefined) {
    if (options.pqvm !== true) {
      throw new Error("--native-address-context-height requires --pqvm");
    }
    if (typeof nativeHeight !== "string" || !/^\d+$/.test(nativeHeight) || !Number.isSafeInteger(Number(nativeHeight))) {
      throw new Error("--native-address-context-height requires a nonnegative safe integer");
    }
  }
  if (command === "compile") return compileCommand(options, command);
  if (command === "deploy") return deployCommand(options);
  if (command === "write") return writeCommand(options);
  if (command === "read") return readCommand(options);
  if (command === "smoke") return smokeCommand(options);
  throw new Error(`unknown command after 'contract'\n\n${usage()}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
