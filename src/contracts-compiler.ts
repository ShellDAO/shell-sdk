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
import { readFile } from "node:fs/promises";
import type { Abi } from "viem";

import { writeArtifact } from "./artifact-writer.js";
import { findContractSource } from "./contract-selection.js";
import type { HexString } from "./types.js";
import type { ShellContractArtifact } from "./contracts.js";

export interface CompileSoliditySource {
  /** Nonblank Solidity source unit name. Repeated paths must have identical content. */
  path: string;
  /** Inline Solidity source text. Omit to read the file at path. */
  content?: string;
}

export interface CompileSolidityOptions {
  sources: CompileSoliditySource[];
  contractName: string;
  optimizer?: {
    enabled?: boolean;
    runs?: number;
  };
  /** Solidity EVM version name. Omit to use the default for the installed compiler. */
  evmVersion?: string;
  /** Nonblank artifact destination, distinct from all file-backed inputs. Omit for an in-memory build. */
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
    bytecode?: {
      object?: string;
      linkReferences?: Record<string, Record<string, unknown>>;
    };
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

function validateArtifactPath(path: string): void {
  if (typeof path !== "string" || path.trim() === "") {
    throw new TypeError("artifact output path must be a nonblank string");
  }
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

/**
 * Compile a named contract in Node.js with the optional `solc` peer installed.
 * When you supply `content`, `path` names the source unit and no source file is read.
 * Omit `outputPath` to keep the artifact in memory.
 *
 * @example
 * ```typescript
 * import { compileSolidity } from "shell-sdk/contracts/compiler";
 *
 * const artifact = await compileSolidity({
 *   contractName: "Counter",
 *   sources: [{
 *     path: "Counter.sol",
 *     content: "pragma solidity ^0.8.30; contract Counter { uint256 public count; }",
 *   }],
 * });
 * console.log(artifact.contractName, artifact.sourcePath); // Counter Counter.sol
 * ```
 */
export async function compileSolidity(
  options: CompileSolidityOptions,
): Promise<ShellContractArtifact> {
  const { target = "evm", contractName, nativeAddressContextHeight, evmVersion, outputPath } = options;
  if (target !== "evm" && target !== "pqvm") {
    throw new TypeError('compileSolidity target must be "evm" or "pqvm"');
  }

  if (typeof contractName !== "string" || contractName.trim() === "") {
    throw new TypeError("contractName must be a nonblank string");
  }

  if (evmVersion !== undefined && (typeof evmVersion !== "string" || evmVersion.trim() === "")) {
    throw new TypeError("evmVersion must be a nonblank string");
  }

  if (outputPath !== undefined) {
    validateArtifactPath(outputPath);
  }

  // Callers may reuse the options while source files are being read.
  const sourceList = options.sources;
  if (!Array.isArray(sourceList)) {
    throw new TypeError("Solidity sources must be an array");
  }
  // Array.from visits sparse slots so we can report their index before file I/O.
  const inputs = Array.from(sourceList, (source, index) => {
    if (source === null || typeof source !== "object" || Array.isArray(source)) {
      throw new TypeError(`Solidity source at index ${index} must be an object`);
    }
    const { path, content } = source;
    if (typeof path !== "string" || path.trim() === "") {
      throw new TypeError(`Solidity source path at index ${index} must be a nonblank string`);
    }
    if (content !== undefined && typeof content !== "string") {
      throw new TypeError(`Solidity source content at index ${index} must be a string`);
    }
    return { path, content };
  });
  const { optimizer = {} } = options;
  if (optimizer === null || typeof optimizer !== "object" || Array.isArray(optimizer)) {
    throw new TypeError("optimizer must be an object. Use { enabled: false } to disable optimization");
  }
  const { enabled = true, runs = 200 } = optimizer;
  if (typeof enabled !== "boolean") {
    throw new TypeError("optimizer.enabled must be a boolean");
  }
  if (!Number.isSafeInteger(runs) || runs < 0) {
    throw new RangeError("optimizer.runs must be a non-negative safe integer");
  }
  const sources = await readSources(inputs);
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled, runs },
      ...(evmVersion !== undefined ? { evmVersion } : {}),
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object", "evm.bytecode.linkReferences", "evm.deployedBytecode.object"],
        },
      },
    },
  };

  if (nativeAddressContextHeight !== undefined && target !== "pqvm") {
    throw new Error("nativeAddressContextHeight requires the pqvm target");
  }
  const { default: solc } = await import("solc").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") {
      throw new Error("Solidity compilation requires the optional solc peer; install solc@^0.8.30", { cause: error });
    }
    throw error;
  });
  const output = target === "pqvm"
    ? (await import("./pqabi-compiler.js")).compilePqabi(input, contractName, nativeAddressContextHeight)
    : JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = ((output.errors ?? []) as SolcError[]).filter((entry) => entry.severity === "error");
  if (errors.length > 0) {
    const message = errors
      .map((entry) => entry.formattedMessage ?? entry.message ?? "unknown Solidity compiler error")
      .join("\n");
    throw new Error(`Solidity compile failed:\n${message}`);
  }

  const selectedSourcePath = findContractSource(output.contracts, contractName);
  const selectedContract: SolcCompiledContract = output.contracts[selectedSourcePath][contractName];
  if (!selectedSourcePath || !selectedContract?.abi) {
    throw new Error(`missing compiled contract ${contractName}`);
  }

  const libraries = Object.entries(selectedContract.evm?.bytecode?.linkReferences ?? {})
    .flatMap(([path, refs]) => Object.keys(refs).map(name => `${path}:${name}`));
  if (libraries.length > 0) {
    throw new Error(`unlinked libraries in ${contractName}: ${libraries.join(", ")}`);
  }

  const artifact: ShellContractArtifact = {
    contractName,
    sourcePath: selectedSourcePath,
    solcVersion: solc.version(),
    abi: selectedContract.abi,
    bytecode: ensureHexBytecode(selectedContract.evm?.bytecode?.object),
    deployedBytecode: selectedContract.evm?.deployedBytecode?.object
      ? ensureHexBytecode(selectedContract.evm.deployedBytecode.object)
      : undefined,
    metadata: selectedContract.metadata ? JSON.parse(selectedContract.metadata) : undefined,
  };

  if (outputPath !== undefined) {
    await writeArtifact(outputPath, artifact, inputs);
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
  validateArtifactPath(artifactPath);
  await writeArtifact(artifactPath, artifact, []);
}
