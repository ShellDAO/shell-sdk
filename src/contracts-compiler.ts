/**
 * Node-only Solidity compiler helpers for Shell Chain contract development.
 *
 * Import this subpath only from Node scripts:
 *
 * ```ts
 * import { compileSolidity } from "shell-sdk/contracts/compiler";
 * ```
 *
 * @module contracts/compiler
 */
import { constants } from "node:fs";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Abi } from "viem";

import { findContractSource } from "./contract-selection.js";
import type { HexString } from "./types.js";
import type { ShellContractArtifact } from "./contracts.js";

export interface CompileSoliditySource {
  /** Solidity source unit name. Repeated paths must have identical content. */
  path: string;
  content?: string;
}

export interface CompileSolidityOptions {
  sources: CompileSoliditySource[];
  contractName: string;
  optimizer?: {
    enabled?: boolean;
    runs?: number;
  };
  evmVersion?: string;
  /** Artifact destination. Must be distinct from all file-backed inputs. */
  outputPath?: string;
  /** Opt-in PQABI value/storage target; native call-context support is separate. */
  target?: "evm" | "pqvm";
  /** Unreleased native-address-context-v1 profile. Must match the node's
   * immutable activation schedule; emitted context reads revert before it.
   */
  nativeAddressContextHeight?: number;
}

interface SolcError {
  severity?: string;
  message?: string;
  formattedMessage?: string;
}

interface SolcCompiledContract {
  abi?: Abi;
  evm?: {
    bytecode?: { object?: string };
    deployedBytecode?: { object?: string };
  };
  metadata?: string;
}

function ensureHexBytecode(bytecode: string | undefined): HexString {
  if (!bytecode || !/^[0-9a-fA-F]+$/.test(bytecode)) {
    throw new Error("compiled contract is missing EVM bytecode");
  }
  return `0x${bytecode}`;
}

async function readSources(sources: CompileSoliditySource[]): Promise<Record<string, { content: string }>> {
  if (sources.length === 0) {
    throw new Error("compileSolidity requires at least one source");
  }

  const entries = await Promise.all(sources.map(async (source) => {
    const content = source.content ?? await readFile(source.path, "utf8");
    return [source.path, { content }] as const;
  }));
  const byPath = Object.fromEntries(entries);
  for (const [path, { content }] of entries) {
    if (byPath[path].content !== content) {
      throw new Error(`conflicting Solidity sources for ${path}`);
    }
  }
  return byPath;
}

export async function compileSolidity(
  options: CompileSolidityOptions,
): Promise<ShellContractArtifact> {
  const sources = await readSources(options.sources);
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: {
        enabled: options.optimizer?.enabled ?? true,
        runs: options.optimizer?.runs ?? 200,
      },
      ...(options.evmVersion ? { evmVersion: options.evmVersion } : {}),
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"],
        },
      },
    },
  };

  if (options.nativeAddressContextHeight !== undefined && options.target !== "pqvm") {
    throw new Error("nativeAddressContextHeight requires the pqvm target");
  }
  const { default: solc } = await import("solc").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") {
      throw new Error("Solidity compilation requires the optional solc peer; install solc@^0.8.30", { cause: error });
    }
    throw error;
  });
  const output = options.target === "pqvm"
    ? (await import("./pqabi-compiler.js")).compilePqabi(input, options.contractName, options.nativeAddressContextHeight)
    : JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = ((output.errors ?? []) as SolcError[]).filter((entry) => entry.severity === "error");
  if (errors.length > 0) {
    const message = errors
      .map((entry) => entry.formattedMessage ?? entry.message ?? "unknown Solidity compiler error")
      .join("\n");
    throw new Error(`Solidity compile failed:\n${message}`);
  }

  const selectedSourcePath = findContractSource(output.contracts, options.contractName);
  const selectedContract: SolcCompiledContract = output.contracts[selectedSourcePath][options.contractName];
  if (!selectedSourcePath || !selectedContract?.abi) {
    throw new Error(`missing compiled contract ${options.contractName}`);
  }

  const artifact: ShellContractArtifact = {
    contractName: options.contractName,
    sourcePath: selectedSourcePath,
    solcVersion: solc.version(),
    abi: selectedContract.abi,
    bytecode: ensureHexBytecode(selectedContract.evm?.bytecode?.object),
    deployedBytecode: selectedContract.evm?.deployedBytecode?.object
      ? ensureHexBytecode(selectedContract.evm.deployedBytecode.object)
      : undefined,
    metadata: selectedContract.metadata ? JSON.parse(selectedContract.metadata) : undefined,
  };

  if (options.outputPath) {
    await writeArtifact(options.outputPath, artifact, options.sources);
  }

  return artifact;
}

export async function loadContractArtifact(artifactPath: string): Promise<ShellContractArtifact> {
  return JSON.parse(await readFile(artifactPath, "utf8")) as ShellContractArtifact;
}

export async function saveContractArtifact(
  artifactPath: string,
  artifact: ShellContractArtifact,
): Promise<void> {
  await writeArtifact(artifactPath, artifact, []);
}

async function writeArtifact(
  artifactPath: string,
  artifact: ShellContractArtifact,
  sources: CompileSoliditySource[],
): Promise<void> {
  const json = `${JSON.stringify(artifact, null, 2)}\n`;
  await mkdir(path.dirname(artifactPath), { recursive: true });
  // Check and write through the same handle, without truncating an input via a link.
  const file = await open(artifactPath, constants.O_WRONLY | constants.O_CREAT);
  try {
    const output = await file.stat({ bigint: true });
    for (const source of sources) {
      if (source.content != null) continue;
      const input = await stat(source.path, { bigint: true });
      if (input.dev === output.dev && input.ino === output.ino) {
        throw new Error(`refusing to overwrite Solidity source ${source.path}`);
      }
    }
    if (output.isFile()) await file.truncate(0);
    await file.writeFile(json, "utf8");
  } finally {
    await file.close();
  }
}
