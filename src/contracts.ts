/**
 * Smart contract helpers for Shell Chain.
 *
 * These helpers wrap Shell-native transaction signing/broadcast with viem ABI
 * encoding so dApps can compile elsewhere, then deploy/read/write contracts
 * without duplicating Shell transaction plumbing.
 *
 * @module contracts
 */
import {
  decodeFunctionResult as viemDecodeFunctionResult,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData as viemEncodeFunctionData,
  toFunctionSelector,
  toFunctionSignature,
  type Abi,
  type Hex,
} from "viem";

import { isShellAddress } from "./address.js";
import { buildTransaction, type BuildTransactionOptions } from "./transactions.js";
import type { ShellProvider } from "./provider.js";
import type { ShellSigner } from "./signer.js";
import type {
  AddressLike,
  HexString,
  ShellRpcReceipt,
  ShellTransactionRequest,
} from "./types.js";
import { validateHash, validateNonNegativeInteger } from "./validation.js";

export interface ShellContractArtifact {
  contractName: string;
  sourcePath?: string;
  abi: Abi;
  bytecode: HexString;
  deployedBytecode?: HexString;
  solcVersion?: string;
  metadata?: unknown;
}

export interface WaitForTransactionReceiptOptions {
  provider: ShellProvider;
  hash: HexString;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export interface BuildDeployTransactionOptions {
  artifact: ShellContractArtifact;
  chainId: number;
  nonce: number;
  constructorArgs?: readonly unknown[];
  gasLimit?: number;
  value?: bigint;
  maxFeePerGas?: number;
  maxPriorityFeePerGas?: number;
  txType?: number;
  accessList?: BuildTransactionOptions["accessList"];
}

export interface DeployContractOptions extends Omit<BuildDeployTransactionOptions, "nonce"> {
  provider: ShellProvider;
  signer: ShellSigner;
  nonce?: number;
  includePublicKey?: boolean;
  wait?: boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export interface DeployContractResult {
  hash: HexString;
  nonce: number;
  receipt?: ShellRpcReceipt;
  contractAddress?: AddressLike;
}

export interface BuildContractCallTransactionOptions {
  chainId: number;
  nonce: number;
  address: AddressLike;
  abi: Abi;
  /** Function name or canonical signature, such as "echo(address)". */
  functionName: string;
  args?: readonly unknown[];
  gasLimit?: number;
  value?: bigint;
  maxFeePerGas?: number;
  maxPriorityFeePerGas?: number;
  txType?: number;
  accessList?: BuildTransactionOptions["accessList"];
}

export interface ContractWriteOptions extends Omit<BuildContractCallTransactionOptions, "nonce"> {
  provider: ShellProvider;
  signer: ShellSigner;
  nonce?: number;
  includePublicKey?: boolean;
  wait?: boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export interface ContractWriteResult {
  hash: HexString;
  nonce: number;
  receipt?: ShellRpcReceipt;
}

export interface ContractReadOptions {
  provider: ShellProvider;
  address: AddressLike;
  abi: Abi;
  /** Function name or canonical signature, such as "echo(address)". */
  functionName: string;
  args?: readonly unknown[];
  blockTag?: string;
}

export interface EncodeContractFunctionDataOptions {
  abi: Abi;
  /** Function name or canonical signature, such as "echo(address)". */
  functionName: string;
  args?: readonly unknown[];
}

export interface DecodeContractFunctionResultOptions {
  abi: Abi;
  /** Function name or canonical signature, such as "echo(address)". */
  functionName: string;
  data: HexString;
}

interface AbiParameterLike {
  name?: string;
  type: string;
  components?: AbiParameterLike[];
}

interface AbiFunctionLike {
  type: "function";
  name: string;
  inputs?: AbiParameterLike[];
  outputs?: AbiParameterLike[];
}

interface AbiConstructorLike {
  type: "constructor";
  inputs?: AbiParameterLike[];
}

function normalizeHexData(value: string, fieldName: string): HexString {
  if (!/^0x[0-9a-fA-F]*$/.test(value)) {
    throw new Error(`${fieldName} must be 0x-prefixed hex data`);
  }
  return value as HexString;
}

function normalizeAbi(abi: Abi): Abi {
  if (!Array.isArray(abi)) {
    throw new Error("contract ABI must be an array");
  }
  return abi;
}

function normalizeArtifact(artifact: ShellContractArtifact): ShellContractArtifact {
  normalizeAbi(artifact.abi);
  return {
    ...artifact,
    bytecode: normalizeHexData(artifact.bytecode, "artifact.bytecode"),
    deployedBytecode: artifact.deployedBytecode
      ? normalizeHexData(artifact.deployedBytecode, "artifact.deployedBytecode")
      : undefined,
  };
}

function transformShellAddressType(type: string): string {
  return type.replace(/^address(?=(\[|$))/, "bytes32");
}

function transformShellAddressParameter(parameter: AbiParameterLike): AbiParameterLike {
  return {
    ...parameter,
    type: transformShellAddressType(parameter.type),
    components: parameter.components?.map(transformShellAddressParameter),
  };
}

function hasShellAddressParameter(parameters: readonly AbiParameterLike[] = []): boolean {
  return parameters.some((parameter) => {
    if (/^address(?=(\[|$))/.test(parameter.type)) {
      return true;
    }
    return hasShellAddressParameter(parameter.components ?? []);
  });
}

function normalizeShellAddressWord(value: unknown, fieldName: string): HexString {
  if (typeof value !== "string" || !isShellAddress(value)) {
    throw new Error(`${fieldName} must be a Shell address (0x + 64 hex chars)`);
  }
  return value.toLowerCase() as HexString;
}

function transformShellAddressValue(parameter: AbiParameterLike, value: unknown, fieldName: string): unknown {
  if (/^address\[/.test(parameter.type)) {
    if (!Array.isArray(value)) {
      throw new Error(`${fieldName} must be an array of Shell addresses`);
    }
    return value.map((item, index) => transformShellAddressValue(
      { ...parameter, type: parameter.type.replace(/^address\[[^\]]*\]/, "address") },
      item,
      `${fieldName}[${index}]`,
    ));
  }
  if (parameter.type === "address") {
    return normalizeShellAddressWord(value, fieldName);
  }
  return value;
}

function findFunctionAbi(abi: Abi, functionName: string, argCount?: number): AbiFunctionLike {
  const signature = functionName.includes("(");
  const matches = (abi as readonly unknown[]).filter((entry): entry is AbiFunctionLike => {
    const candidate = entry as Partial<AbiFunctionLike>;
    return candidate.type === "function"
      && (signature
        ? toFunctionSignature(candidate as never) === functionName
        : candidate.name === functionName)
      && (argCount === undefined || (candidate.inputs?.length ?? 0) === argCount);
  });
  if (matches.length === 0) {
    const arity = argCount === undefined ? "" : `(${argCount} args)`;
    throw new Error(`function ${functionName}${arity} not found in ABI`);
  }
  if (matches.length > 1) {
    throw new Error(`ambiguous overloaded function ${functionName}; use the canonical function signature`);
  }
  return matches[0];
}

function findConstructorAbi(abi: Abi, argCount: number): AbiConstructorLike | null {
  const constructor = (abi as readonly unknown[]).find((entry): entry is AbiConstructorLike => {
    const candidate = entry as Partial<AbiConstructorLike>;
    return candidate.type === "constructor";
  });
  if (!constructor) {
    return null;
  }
  if ((constructor.inputs?.length ?? 0) !== argCount) {
    throw new Error(`constructor expects ${constructor.inputs?.length ?? 0} args, got ${argCount}`);
  }
  return constructor;
}

function encodeShellAddressArgs(parameters: readonly AbiParameterLike[], args: readonly unknown[]): HexString {
  const transformedParameters = parameters.map(transformShellAddressParameter);
  const transformedArgs = parameters.map((parameter, index) => transformShellAddressValue(
    parameter,
    args[index],
    parameter.name || `arg${index}`,
  ));
  return normalizeHexData(
    encodeAbiParameters(transformedParameters as never, transformedArgs as never),
    "encoded ABI parameters",
  );
}

async function rpcRequest<T>(provider: ShellProvider, method: string, params: unknown[]): Promise<T> {
  return provider.client.request<{ Parameters: unknown[]; ReturnType: T }>({ method, params });
}

async function getPendingNonce(provider: ShellProvider, address: AddressLike): Promise<number> {
  const nonceHex = await rpcRequest<HexString>(provider, "eth_getTransactionCount", [address, "pending"]);
  return parseRpcQuantityToSafeInteger(nonceHex, "nonce");
}

function parseRpcQuantityToSafeInteger(value: string, fieldName: string): number {
  if (!/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value)) {
    throw new Error(`${fieldName} must be a canonical 0x-prefixed JSON-RPC quantity, got ${value}`);
  }
  const parsed = BigInt(value);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`${fieldName} must be a non-negative safe integer (≤ 2^53-1), got ${value}`);
  }
  return Number(parsed);
}

export function encodeFunctionData(parameters: EncodeContractFunctionDataOptions): HexString {
  const fn = findFunctionAbi(parameters.abi, parameters.functionName, parameters.args?.length ?? 0);
  if (hasShellAddressParameter(fn.inputs ?? [])) {
    const selector = toFunctionSelector(fn as never);
    const encodedArgs = encodeShellAddressArgs(fn.inputs ?? [], parameters.args ?? []);
    return normalizeHexData(`${selector}${encodedArgs.slice(2)}`, "encoded function data");
  }
  return normalizeHexData(viemEncodeFunctionData({ ...parameters, abi: [fn], functionName: fn.name } as never), "encoded function data");
}

export function decodeFunctionResult(parameters: DecodeContractFunctionResultOptions): unknown {
  const fn = findFunctionAbi(parameters.abi, parameters.functionName);
  if (hasShellAddressParameter(fn.outputs ?? [])) {
    const decoded = decodeAbiParameters(
      (fn.outputs ?? []).map(transformShellAddressParameter) as never,
      parameters.data,
    ) as readonly unknown[];
    return decoded.length === 1 ? decoded[0] : decoded;
  }
  return viemDecodeFunctionResult({ ...parameters, abi: [fn], functionName: fn.name } as never);
}

export function buildDeployTransaction(options: BuildDeployTransactionOptions): ShellTransactionRequest {
  const artifact = normalizeArtifact(options.artifact);
  const constructorArgs = options.constructorArgs ?? [];
  const constructorAbi = findConstructorAbi(artifact.abi, constructorArgs.length);
  const data = constructorAbi && hasShellAddressParameter(constructorAbi.inputs ?? [])
    ? normalizeHexData(
      `${artifact.bytecode}${encodeShellAddressArgs(constructorAbi.inputs ?? [], constructorArgs).slice(2)}`,
      "deploy data",
    )
    : encodeDeployData({
      abi: artifact.abi,
      bytecode: artifact.bytecode as Hex,
      args: constructorArgs,
    } as never);

  return buildTransaction({
    chainId: options.chainId,
    nonce: options.nonce,
    to: null,
    value: options.value,
    data: normalizeHexData(data, "deploy data"),
    gasLimit: options.gasLimit,
    maxFeePerGas: options.maxFeePerGas,
    maxPriorityFeePerGas: options.maxPriorityFeePerGas,
    txType: options.txType,
    accessList: options.accessList,
  });
}

// Contract calls require a destination. Only deployment uses a null target.
function requireContractTarget(address: unknown): AddressLike {
  if (typeof address !== "string" || !isShellAddress(address)) {
    throw new Error("address must be a valid Shell address (0x + 64 hex chars)");
  }
  return address;
}

export function buildContractCallTransaction(
  options: BuildContractCallTransactionOptions,
): ShellTransactionRequest {
  const address = requireContractTarget(options.address);
  const data = encodeFunctionData({
    abi: options.abi,
    functionName: options.functionName,
    args: options.args ?? [],
  } as never);

  return buildTransaction({
    chainId: options.chainId,
    nonce: options.nonce,
    to: address,
    value: options.value,
    data,
    gasLimit: options.gasLimit,
    maxFeePerGas: options.maxFeePerGas,
    maxPriorityFeePerGas: options.maxPriorityFeePerGas,
    txType: options.txType,
    accessList: options.accessList,
  });
}

const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

function receiptTiming(options: Pick<WaitForTransactionReceiptOptions, "timeoutMs" | "pollIntervalMs">) {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  validateNonNegativeInteger(timeoutMs, "timeoutMs");
  validateNonNegativeInteger(pollIntervalMs, "pollIntervalMs");
  return { timeoutMs, pollIntervalMs: Math.max(pollIntervalMs, 100) };
}

export async function waitForTransactionReceipt(
  options: WaitForTransactionReceiptOptions,
): Promise<ShellRpcReceipt> {
  const { provider, hash } = options;
  validateHash(hash, "hash");
  const { timeoutMs, pollIntervalMs } = receiptTiming(options);

  const deadline = Date.now() + timeoutMs;
  const timeoutError = new Error(`timeout waiting for transaction receipt: ${hash}`);
  while (Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      const checkDeadline = () => {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          reject(timeoutError);
        } else {
          // Long timeouts need multiple timers to avoid platform delay overflow.
          timer = setTimeout(checkDeadline, Math.min(remainingMs, MAX_TIMER_DELAY_MS));
        }
      };
      checkDeadline();
    });
    let receipt: ShellRpcReceipt | null;
    try {
      receipt = await Promise.race([
        rpcRequest<ShellRpcReceipt | null>(provider, "eth_getTransactionReceipt", [hash]),
        timedOut,
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (Date.now() >= deadline) {
      throw timeoutError;
    }
    if (receipt !== null) {
      if (typeof receipt !== "object" || Array.isArray(receipt)) {
        throw new Error("eth_getTransactionReceipt must return an object or null");
      }
      if (
        typeof receipt.transactionHash !== "string"
        || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()
      ) {
        throw new Error("transaction receipt hash does not match requested transaction");
      }
      return receipt;
    }
    const nextPollAt = Math.min(Date.now() + pollIntervalMs, deadline);
    let delayMs = nextPollAt - Date.now();
    while (delayMs > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(delayMs, MAX_TIMER_DELAY_MS)));
      delayMs = nextPollAt - Date.now();
    }
  }

  throw timeoutError;
}

async function shouldIncludePublicKey(provider: ShellProvider, address: string): Promise<boolean> {
  return await provider.getPqPubkey(address) === null;
}

export async function deployContract(options: DeployContractOptions): Promise<DeployContractResult> {
  // Capture execution options and encode mutable ABI inputs before yielding.
  const request = { ...options };
  if (request.wait) receiptTiming(request);
  const tx = buildDeployTransaction({
    ...request,
    nonce: request.nonce ?? 0,
    accessList: request.accessList?.map(item => ({
      address: item.address,
      storage_keys: [...item.storage_keys],
    })),
  });
  const sender = request.signer.getAddress();
  const nonce = request.nonce ?? await getPendingNonce(request.provider, sender);
  const includePublicKey = request.includePublicKey
    ?? await shouldIncludePublicKey(request.provider, sender);
  tx.nonce = nonce;
  const signed = await request.signer.buildSignedTransaction({
    tx,
    includePublicKey,
  });
  const hash = normalizeHexData(await request.provider.sendTransaction(signed), "transaction hash");

  if (!request.wait) {
    return { hash, nonce };
  }

  const receipt = await waitForTransactionReceipt({
    provider: request.provider,
    hash,
    timeoutMs: request.timeoutMs,
    pollIntervalMs: request.pollIntervalMs,
  });
  if (receipt.status !== "0x1") {
    throw new Error(`contract deploy reverted: ${hash}`);
  }
  if (typeof receipt.contractAddress !== "string" || !isShellAddress(receipt.contractAddress)) {
    throw new Error(`missing or invalid Shell contract address for deploy tx: ${hash}`);
  }

  return { hash, nonce, receipt, contractAddress: receipt.contractAddress };
}

export async function writeContract(options: ContractWriteOptions): Promise<ContractWriteResult> {
  // Capture execution options and encode mutable ABI inputs before yielding.
  const request = { ...options };
  if (request.wait) receiptTiming(request);
  const tx = buildContractCallTransaction({
    ...request,
    nonce: request.nonce ?? 0,
    accessList: request.accessList?.map(item => ({
      address: item.address,
      storage_keys: [...item.storage_keys],
    })),
  });
  const sender = request.signer.getAddress();
  const nonce = request.nonce ?? await getPendingNonce(request.provider, sender);
  const includePublicKey = request.includePublicKey
    ?? await shouldIncludePublicKey(request.provider, sender);
  tx.nonce = nonce;
  const signed = await request.signer.buildSignedTransaction({
    tx,
    includePublicKey,
  });
  const hash = normalizeHexData(await request.provider.sendTransaction(signed), "transaction hash");

  if (!request.wait) {
    return { hash, nonce };
  }

  const receipt = await waitForTransactionReceipt({
    provider: request.provider,
    hash,
    timeoutMs: request.timeoutMs,
    pollIntervalMs: request.pollIntervalMs,
  });
  if (receipt.status !== "0x1") {
    throw new Error(`contract write reverted: ${hash}`);
  }

  return { hash, nonce, receipt };
}

function copyOutput(parameter: AbiParameterLike): AbiParameterLike {
  return { ...parameter, components: parameter.components?.map(copyOutput) };
}

export async function readContract(options: ContractReadOptions): Promise<unknown> {
  const address = requireContractTarget(options.address);
  const functionName = toFunctionSignature(findFunctionAbi(
    options.abi, options.functionName, options.args?.length ?? 0,
  ) as never);
  // The caller can edit or replace the ABI while eth_call is in flight.
  const fn = findFunctionAbi(options.abi, functionName);
  const abi = [{ ...fn, outputs: fn.outputs?.map(copyOutput) }];
  const data = encodeFunctionData({ abi, functionName: fn.name, args: options.args ?? [] } as never);
  const result = await rpcRequest<HexString>(options.provider, "eth_call", [
    { to: address, data },
    options.blockTag ?? "latest",
  ]);
  return decodeFunctionResult({ abi, functionName: fn.name, data: result } as never);
}
