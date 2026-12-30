/**
 * Shell Chain RPC provider.
 *
 * Wraps a [viem](https://viem.sh) `PublicClient` for standard `eth_*` methods
 * and adds raw JSON-RPC support for Shell-specific methods (`shell_*`).
 *
 * @example
 * ```typescript
 * import { createShellProvider } from "shell-sdk/provider";
 *
 * const provider = createShellProvider();
 * const block = await provider.client.getBlockNumber();
 * const node = await provider.getNodeInfo();
 * ```
 *
 * @module provider
 */
import {
  bytesToHex,
  createPublicClient,
  defineChain,
  http,
  webSocket,
  type Chain,
  type PublicClient,
} from "viem";

import type {
  ShellAlgorithmRegistryEntry,
  ShellBlockWitnessesResult,
  ShellEpochInfo,
  ShellEstimateBatchRequest,
  ShellEstimateBatchResult,
  ShellEstimatePaymasterGasRequest,
  ShellEstimatePaymasterGasResult,
  ShellFinalityInfo,
  ShellFinalityProof,
  ShellGovernanceInfo,
  ShellIsSponsoredResult,
  ShellAddressSummary,
  ShellAddressSummaryOptions,
  ShellBlocksRange,
  ShellBlocksRangeOptions,
  ShellChainSnapshot,
  ShellChainStats,
  ShellConsensusInfo,
  HexQuantity,
  HexString,
  ShellNetworkStats,
  ShellNodeInfo,
  ShellPaymasterPolicy,
  ShellProofAmendmentResult,
  ShellRpcBlock,
  ShellRpcCapabilities,
  ShellRpcListDirection,
  ShellRpcV2TxDetail,
  ShellRpcReceipt,
  ShellStorageProfile,
  ShellTxByAddressPage,
  ShellTxByAddressV2Options,
  ShellTxByAddressV2Page,
  ShellTransactionSummaryResult,
  ShellValidatorStatus,
  ShellValidatorSnapshot,
  ShellValidatorVotes,
  ShellValidatorSnapshotOptions,
  ShellWitnessBundle,
  ShellWitnessRootResult,
  SignedShellTransaction,
} from "./types.js";
import { validateAddress, validateHash, validateNonNegativeInteger, validateRpcUrl } from "./validation.js";
import { blake3 } from "@noble/hashes/blake3";
import { hashTransaction, hashBatchTransaction, AA_BUNDLE_TX_TYPE } from "./transactions.js";
import { isShellAddress, shellAddressToBytes } from "./address.js";

const TRANSACTION_ID_DOMAIN = new TextEncoder().encode("PQTX_IDENTITY_V1");

class RpcRequestError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(`[${code}] ${message}`);
    this.name = "RpcRequestError";
    this.code = code;
  }
}

function isMethodNotFoundError(error: unknown): boolean {
  return error instanceof RpcRequestError && error.code === -32601;
}

function isStorageProfileUnavailableError(error: unknown): boolean {
  if (isMethodNotFoundError(error)) {
    return true;
  }
  return error instanceof RpcRequestError
    && error.code === -32003
    && /storage profile not configured/i.test(error.message);
}

function toRpcQuantity(value: HexQuantity | bigint | number, fieldName: string): HexQuantity {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new RangeError(`${fieldName} must be non-negative`);
    }
    return `0x${value.toString(16)}` as HexQuantity;
  }
  if (typeof value === "number") {
    validateNonNegativeInteger(value, fieldName);
    return `0x${value.toString(16)}` as HexQuantity;
  }
  if (/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value)) {
    return value.toLowerCase() as HexQuantity;
  }
  throw new Error(`${fieldName} must be a canonical 0x-prefixed JSON-RPC quantity`);
}

function isBlockHeight(value: unknown): value is HexQuantity {
  return typeof value === "string" && /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/.test(value);
}

// Only earliest resolves to a fixed height among the supported block tags.
function fixedBlockHeight(identifier: string): HexQuantity | undefined {
  if (identifier === "earliest") return "0x0";
  return isBlockHeight(identifier) ? identifier : undefined;
}

function toBlockNumberParam(value: string | number, fieldName: string): string {
  if (typeof value === "number") {
    return toRpcQuantity(value, fieldName);
  }
  // The node parses block numbers as u64. Keep hex strings exact above Number.MAX_SAFE_INTEGER.
  if (
    typeof value === "string" &&
    (isBlockHeight(value) || /^(latest|earliest|pending|safe|finalized)$/.test(value))
  ) {
    return value;
  }
  throw new Error(`${fieldName} must be a block tag or canonical 0x-prefixed JSON-RPC quantity (at most 16 hex digits)`);
}

function validateBlockIdentifier(block: string): void {
  if (typeof block !== "string") {
    throw new Error("block must be a string containing a block hash, hex number or tag");
  }
  // The node treats 0x plus 64 digits as a hash, even when it starts with zeroes.
  if (block.startsWith("0x") && block.length === 66) {
    validateHash(block, "block");
  } else {
    toBlockNumberParam(block, "block");
  }
}

const MAX_VALIDATOR_SNAPSHOT_PROPOSER_WINDOW = 1000;

function validatorSnapshotOptions(options: ShellValidatorSnapshotOptions): {
  proposerWindow: number | null;
} {
  const proposerWindow = options.proposerWindow;
  if (proposerWindow == null) {
    return { proposerWindow: null };
  }
  if (
    !Number.isSafeInteger(proposerWindow) ||
    proposerWindow < 1 ||
    proposerWindow > MAX_VALIDATOR_SNAPSHOT_PROPOSER_WINDOW
  ) {
    throw new Error(
      `proposerWindow must be a safe integer in [1, ${MAX_VALIDATOR_SNAPSHOT_PROPOSER_WINDOW}], got ${proposerWindow}`,
    );
  }
  return { proposerWindow };
}

/**
 * Pre-configured viem chain definition for Shell local dev / testnet.
 *
 * - Chain ID: `1337` (shell-chain default — override via `chain` option for
 *   other deployments)
 * - HTTP RPC: `http://127.0.0.1:8545`
 * - WebSocket RPC: `ws://127.0.0.1:8546`
 * - Native currency: SHELL (18 decimals)
 */
export const shellDevnet = defineChain({
  id: 1337,
  name: "Shell Devnet",
  nativeCurrency: {
    decimals: 18,
    name: "SHELL",
    symbol: "SHELL",
  },
  rpcUrls: {
    default: {
      http: ["http://127.0.0.1:8545"],
      webSocket: ["ws://127.0.0.1:8546"],
    },
  },
});

/** Options accepted by the provider and client factory functions. */
export interface CreateShellPublicClientOptions {
  /** Override the chain config. Defaults to {@link shellDevnet}. */
  chain?: ShellChainConfig;
  /** Override the HTTP RPC URL. Defaults to the chain's first HTTP URL. */
  rpcHttpUrl?: string;
  /** API key sent as a Bearer token with HTTP RPC requests. Not used by WebSocket clients. */
  rpcApiKey?: string;
  /** Override the WebSocket RPC URL. Defaults to the chain's first WS URL. */
  rpcWsUrl?: string;
}

function bearerAuthorization(apiKey: string | undefined): string | undefined {
  if (apiKey === undefined) {
    return undefined;
  }
  if (apiKey.length === 0) {
    throw new Error("rpcApiKey must not be empty");
  }
  if (/[\r\n]/.test(apiKey)) {
    throw new Error("rpcApiKey must not contain newline characters");
  }
  return `Bearer ${apiKey}`;
}

/**
 * Chain config accepted by the SDK public factory APIs.
 *
 * This intentionally mirrors the subset of viem's `Chain` shape consumed by
 * the SDK instead of exporting viem's full generic type. Consumers often use a
 * workspace-linked `shell-sdk` package, and leaking the SDK's own viem type
 * instance into `.d.ts` files makes otherwise identical chain objects from the
 * app's viem dependency fail assignment.
 */
export interface ShellChainConfig {
  id: number;
  name: string;
  nativeCurrency: {
    decimals: number;
    name: string;
    symbol: string;
  };
  rpcUrls: {
    default: {
      http: readonly string[];
      webSocket?: readonly string[];
    };
    [key: string]: {
      http: readonly string[];
      webSocket?: readonly string[];
    };
  };
  [key: string]: unknown;
}

/** A typed alias for a viem `PublicClient`. */
export type ShellPublicClient = PublicClient;

export type ShellBlockRangeBound = number | `0x${string}`;

function validateLookupAddress(address: string): void {
  // The node requires a lowercase prefix even when the hex digits use mixed case.
  if (typeof address !== "string" || !address.startsWith("0x") || !isShellAddress(address)) {
    throw new Error("address must be a valid Shell address (0x + 64 hex chars)");
  }
}

function checkResponseAddress(method: string, requested: string, actual: unknown): void {
  // Accept partial responses that omit the address, but never use a conflicting one.
  if (actual === undefined) return;
  if (typeof actual !== "string" || actual.toLowerCase() !== requested.toLowerCase()) {
    throw new Error(`${method} response address does not match the requested address`);
  }
}

function checkReceiptLogTopics(method: string, logs: ShellRpcReceipt["logs"]): void {
  for (const log of logs) {
    if (!isRecord(log) || !Array.isArray(log.topics)) {
      throw new Error(`${method} returned invalid receipt log topics`);
    }
    for (const topic of log.topics) {
      validateHash(topic, `${method} receipt log topic`);
    }
  }
}

function historyHashes(items: unknown, source: "v2" | "legacy"): HexString[] {
  if (!Array.isArray(items)) {
    throw new Error("address history returned an invalid transaction list");
  }
  return items.map((item) => {
    const hash = source === "legacy" ? item?.hash : item;
    if (typeof hash !== "string") {
      throw new Error("address history returned an invalid transaction hash");
    }
    validateHash(hash, "address history transaction hash");
    return hash as HexString;
  });
}

function checkHistoryList(method: string, items: unknown, limit: number): void {
  if (items === undefined) return;
  if (!Array.isArray(items)) {
    throw new Error(`${method} address history returned an invalid transaction list`);
  }
  // The node clamps the requested limit before resolving indexed transactions.
  const maxItems = Math.min(100, Math.max(1, limit));
  if (items.length > maxItems) {
    throw new Error(`${method} response exceeds the requested limit of ${maxItems} transactions`);
  }
}

function checkHistoryPage(
  method: string,
  page: ShellTxByAddressV2Page,
  address: string,
  direction: ShellRpcListDirection,
  limit: number,
): void {
  checkResponseAddress(method, address, page.address);
  checkHistoryList(method, page.items, limit);
  // Allow partial responses, but reject an order that would reverse pagination.
  if (page.direction !== undefined && page.direction !== direction) {
    throw new Error(`${method} response direction does not match the requested direction`);
  }
  const cursor = page.nextCursor;
  if (cursor != null && typeof cursor !== "string") {
    throw new Error(`${method} nextCursor must be a string or null`);
  }
  // Native V2 pages use cursors even when all indexed transactions were skipped.
  if (page.hasMore !== undefined && page.hasMore !== (cursor != null)) {
    throw new Error(`${method} hasMore must match the presence of nextCursor`);
  }
}

// The node decodes 12-byte hex cursors with or without 0x. Other tokens are opaque.
function historyCursorKey(cursor: string): string {
  const match = /^(?:0x)?([0-9a-fA-F]{24})$/.exec(cursor);
  return match ? match[1].toLowerCase() : cursor;
}

// Address history returns hex bounds but accepts JSON integers on subsequent requests.
function historyBlockBound(value: ShellBlockRangeBound | undefined, fieldName: string): number | null {
  if (value == null) {
    return null;
  }
  if (typeof value === "string" && !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new Error(`${fieldName} must be a 0x-prefixed hex block number`);
  }
  const block = typeof value === "string" ? Number(value) : value;
  validateNonNegativeInteger(block, fieldName);
  return block;
}

// JSON.stringify would silently turn NaN and Infinity into the node's default (null).
function paginationInteger(value: number | undefined, fieldName: string): number | null {
  if (value == null) {
    return null;
  }
  validateNonNegativeInteger(value, fieldName);
  return value;
}

function validateOptionalBoolean(value: unknown, field: string): void {
  if (value != null && typeof value !== "boolean") {
    throw new TypeError(`${field} must be a boolean`);
  }
}

function listDirection(value: ShellRpcListDirection | undefined): ShellRpcListDirection {
  const direction = value ?? "desc";
  if (direction !== "asc" && direction !== "desc") {
    throw new TypeError('direction must be "asc" or "desc"');
  }
  return direction;
}

function transactionDetail(value: ShellRpcV2TxDetail | undefined, field: "detail" | "txDetail"): ShellRpcV2TxDetail {
  const detail = value ?? "summary";
  if (detail !== "summary" && detail !== "full" && detail !== "hashes" && detail !== "none") {
    throw new TypeError(`${field} must be "summary", "full", "hashes" or "none"`);
  }
  return detail;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// The node serializes the nested storage descriptor in snake_case even in camelCase responses.
function addStorageProfileAliases(profile: unknown): void {
  if (!isRecord(profile)) return;
  for (const [wire, alias] of [
    ["body_retention", "bodyRetention"],
    ["witness_retention", "witnessRetention"],
    ["keep_recent", "keepRecent"],
    ["proof_replacement_grace", "proofReplacementGrace"],
    ["state_pruning_experimental", "statePruningExperimental"],
  ] as const) {
    if (Object.hasOwn(profile, wire) && !Object.hasOwn(profile, alias)) {
      profile[alias] = profile[wire];
    }
  }
}

// Share the sequence across providers so overlapping requests can detect swapped responses.
let nextRequestId = 1;

async function parseJsonRpcResponse<T>(response: Response, requestId: number): Promise<T> {
  const text = await response.text();
  if (!text) {
    throw new Error("rpc response body is empty");
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error("rpc response body is not valid JSON");
  }

  if (!isRecord(body)) {
    throw new Error("rpc response body must be a JSON-RPC object");
  }

  if (body.jsonrpc !== "2.0" || body.id !== requestId) {
    throw new Error("rpc response identity does not match request");
  }

  if ("result" in body && "error" in body) {
    throw new Error("rpc response contains both result and error");
  }

  if ("error" in body && body.error !== undefined) {
    const error = body.error;
    if (
      !isRecord(error) ||
      typeof error.code !== "number" ||
      !Number.isInteger(error.code) ||
      typeof error.message !== "string"
    ) {
      throw new Error("rpc error response is malformed");
    }
    throw new RpcRequestError(error.code, error.message);
  }

  if (!("result" in body)) {
    throw new Error("rpc response body is missing result");
  }

  return body.result as T;
}

/**
 * RPC client for Shell Chain.
 *
 * Combines a viem `PublicClient` (accessible via `.client`) for all standard
 * Ethereum JSON-RPC methods with direct `fetch`-based calls for Shell-specific
 * `shell_*` methods.
 *
 * Prefer constructing via {@link createShellProvider} rather than instantiating
 * this class directly.
 */
export class ShellProvider {
  /** Underlying viem `PublicClient` for standard `eth_*` methods. */
  readonly client: ShellPublicClient;
  /** HTTP RPC URL used for Shell-specific JSON-RPC calls. */
  readonly rpcHttpUrl: string;
  private readonly authorizationHeader: string | undefined;

  constructor(client: ShellPublicClient, rpcHttpUrl: string, rpcApiKey?: string) {
    this.client = client;
    this.rpcHttpUrl = rpcHttpUrl;
    this.authorizationHeader = bearerAuthorization(rpcApiKey);
  }

  private async request<T>(method: string, params: unknown[]): Promise<T> {
    const requestId = nextRequestId;
    nextRequestId = requestId === Number.MAX_SAFE_INTEGER ? 1 : requestId + 1;
    const response = await fetch(this.rpcHttpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.authorizationHeader === undefined
          ? {}
          : { authorization: this.authorizationHeader }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: requestId,
        method,
        params,
      }),
    });

    if (!response.ok) {
      // Release the unread stream without delaying or masking the HTTP error.
      void response.body?.cancel().catch(() => {});
      throw new Error(`rpc request failed: ${response.status} ${response.statusText}`);
    }

    return parseJsonRpcResponse<T>(response, requestId);
  }

  /**
   * Retrieve the on-chain public key for an address.
   *
   * Calls `shell_getPqPubkey`. Returns `null` if the address has not yet
   * had a transaction included on-chain. Pending transactions do not register
   * the key persistently.
   *
   * @param address - A `0x…` hex address.
   * @returns Hex-encoded public key string, or `null` if unknown.
   */
  async getPqPubkey(address: string): Promise<string | null> {
    validateLookupAddress(address);
    return this.request("shell_getPqPubkey", [address]);
  }

  /**
   * Broadcast a signed Shell transaction.
   *
   * Calls `shell_sendTransaction`.
   *
   * @param signedTransaction - A fully-signed transaction built with {@link ShellSigner.buildSignedTransaction}.
   * @returns The transaction hash as a hex string.
   * @throws {Error} If the node rejects the transaction or acknowledges another ID.
   * A mismatched acknowledgement may still follow acceptance; check the expected
   * transaction ID before retrying.
   */
  async sendTransaction(signedTransaction: SignedShellTransaction): Promise<string> {
    const { tx, aa_bundle, signature, from } = signedTransaction;
    const signingHash = tx.tx_type === AA_BUNDLE_TX_TYPE && aa_bundle
      ? hashBatchTransaction(tx, aa_bundle, signature.sig_type)
      : hashTransaction(tx, signature.sig_type);
    const expectedHash = bytesToHex(blake3(new Uint8Array([
      ...TRANSACTION_ID_DOMAIN, ...shellAddressToBytes(from), ...signingHash,
    ])));
    const result = await this.request<unknown>("shell_sendTransaction", [signedTransaction]);
    if (typeof result !== "string" || result.toLowerCase() !== expectedHash) {
      throw new Error(
        `RPC returned an unexpected transaction hash; transaction ${expectedHash} may already have been submitted; check its status before retrying`,
      );
    }
    return result;
  }

  /**
   * Fetch paginated transaction history for an address.
   *
   * Calls `shell_getTransactionsByAddress`.
   *
   * @param address - The address to query.
   * @param options - Optional pagination and block range filters.
   * @param options.fromBlock - Start of block range (inclusive).
   * @param options.toBlock - End of block range (inclusive).
   * @param options.page - Zero-based page index.
   * @param options.limit - Maximum number of results per page.
   * @returns A page of address history. Older nodes may omit the effective
   * block range. For a stable upper bound, read the head before page zero
   * and pass that height as `toBlock` on every request.
   */
  async getTransactionsByAddress(
    address: string,
    options: {
      fromBlock?: ShellBlockRangeBound;
      toBlock?: ShellBlockRangeBound;
      page?: number;
      limit?: number;
    } = {},
  ): Promise<ShellTxByAddressPage> {
    validateLookupAddress(address);
    const requestedPage = paginationInteger(options.page, "page");
    const limit = paginationInteger(options.limit, "limit");
    const page = await this.request<ShellTxByAddressPage>("shell_getTransactionsByAddress", [
      address,
      historyBlockBound(options.fromBlock, "fromBlock"),
      historyBlockBound(options.toBlock, "toBlock"),
      requestedPage,
      limit,
    ]);
    checkResponseAddress("shell_getTransactionsByAddress", address, page?.address);
    checkHistoryList("shell_getTransactionsByAddress", page?.transactions, limit ?? 20);
    if (page?.page !== undefined && page.page !== (requestedPage ?? 0)) {
      throw new Error("shell_getTransactionsByAddress response page does not match the requested page");
    }
    return page;
  }

  /**
   * Fetch cursor-paginated transaction history for an address.
   *
   * Calls `shell_getTransactionsByAddressV2` and falls back to
   * `shell_getTransactionsByAddress` for the first page on older nodes.
   */
  async getTransactionsByAddressV2(
    address: string,
    options: ShellTxByAddressV2Options = {},
  ): Promise<ShellTxByAddressV2Page> {
    validateLookupAddress(address);
    // A caller may reuse the options object while the V2 request is in flight.
    const { fromBlock, toBlock, cursor = null, limit } = options;
    // A legacy node would otherwise silently serve descending history for an invalid direction.
    const direction = listDirection(options.direction);
    const detail = transactionDetail(options.detail, "detail");
    const includeTotal = options.includeTotal ?? false;
    validateOptionalBoolean(includeTotal, "includeTotal");
    // JSON.stringify turns non-finite numbers into null, which requests the first page.
    if (cursor !== null && typeof cursor !== "string") {
      throw new TypeError("cursor must be a string or null");
    }
    try {
      const page = await this.request<ShellTxByAddressV2Page>("shell_getTransactionsByAddressV2", [
        address,
        {
          fromBlock: historyBlockBound(fromBlock, "fromBlock"),
          toBlock: historyBlockBound(toBlock, "toBlock"),
          cursor,
          limit: paginationInteger(limit, "limit"),
          direction,
          detail,
          includeTotal,
        },
      ]);
      checkHistoryPage("shell_getTransactionsByAddressV2", page, address, direction, limit ?? 20);
      if (
        cursor !== null && typeof page.nextCursor === "string" &&
        historyCursorKey(page.nextCursor) === historyCursorKey(cursor)
      ) {
        throw new Error("shell_getTransactionsByAddressV2 nextCursor repeats the requested cursor");
      }
      return detail === "hashes" ? { ...page, items: historyHashes(page.items, "v2") } : page;
    } catch (error) {
      if (cursor !== null) {
        throw error;
      }
      if (!isMethodNotFoundError(error)) {
        throw error;
      }
      if (direction === "asc") {
        throw new Error(
          "shell_getTransactionsByAddressV2 is required for ascending cursor pagination; legacy fallback only supports descending first-page history",
        );
      }
      const legacy = await this.getTransactionsByAddress(address, {
        fromBlock,
        toBlock,
        page: 0,
        limit,
      });
      // String counts would make the hasMore comparison lexicographic.
      if (!Number.isSafeInteger(legacy.limit) || legacy.limit <= 0) {
        throw new Error("shell_getTransactionsByAddress fallback limit must be a positive safe integer");
      }
      if (!Number.isSafeInteger(legacy.total) || legacy.total < 0) {
        throw new Error("shell_getTransactionsByAddress fallback total must be a non-negative safe integer");
      }
      return {
        address: legacy.address,
        // Older nodes may omit either bound. Reuse the validated range sent with the request.
        fromBlock: legacy.fromBlock ?? legacy.from_block ?? toRpcQuantity(Number(fromBlock ?? 0), "fromBlock"),
        toBlock: legacy.toBlock ?? legacy.to_block ?? toRpcQuantity(Number(toBlock ?? 0), "toBlock"),
        limit: legacy.limit,
        direction: "desc",
        total: legacy.total,
        nextCursor: null,
        // Page one starts at the effective limit even if page zero skipped unresolved hashes.
        hasMore: legacy.total > legacy.limit,
        items: detail === "hashes"
          ? historyHashes(legacy.transactions, "legacy")
          : legacy.transactions,
      };
    }
  }

  async rpcCapabilities(): Promise<ShellRpcCapabilities> {
    const result = await this.request<ShellRpcCapabilities>("shell_rpcCapabilities", []);
    addStorageProfileAliases(result?.storageProfile);
    return result;
  }

  private async requestTransactionCount(method: "shell_pendingCount" | "shell_transactionCount"): Promise<string> {
    const result = await this.request<unknown>(method, []);
    // BigInt would silently convert false and empty strings to zero.
    if (typeof result !== "string" || !/^0x[0-9a-fA-F]+$/.test(result)) {
      throw new Error(`${method} returned an invalid transaction count`);
    }
    return result;
  }

  async pendingCount(): Promise<string> {
    return this.requestTransactionCount("shell_pendingCount");
  }

  async getChainSnapshot(options: Record<string, unknown> = {}): Promise<ShellChainSnapshot> {
    const result = await this.request<ShellChainSnapshot>("shell_getChainSnapshot", [options]);
    addStorageProfileAliases(result?.storageProfile);
    return result;
  }

  private async requestShellBlock(
    method: "shell_getBlockByNumber" | "shell_getBlockByHash",
    identifier: string,
    txDetail: ShellRpcV2TxDetail,
  ): Promise<ShellRpcBlock | null> {
    // Non-finite numbers serialize as null, which selects hashes. Leave string aliases to the node.
    if (txDetail !== null && typeof txDetail !== "string") {
      throw new TypeError("txDetail must be a string or null");
    }
    // Only the range RPC accepts "none". Match its empty list using the lightest single-block mode.
    const detail = txDetail === "none" ? "hashes" : txDetail;
    const block = await this.request<ShellRpcBlock | null>(method, [identifier, detail]);
    if (block === null) return null;
    if (!isRecord(block)) {
      throw new Error(`${method} returned an invalid block`);
    }
    if (block.transactions !== undefined && !Array.isArray(block.transactions)) {
      throw new Error(`${method} returned an invalid transaction list`);
    }
    return txDetail === "none" ? { ...block, transactions: [] } : block;
  }

  async getShellBlockByNumber(
    number: string | number,
    txDetail: ShellRpcV2TxDetail = "summary",
  ): Promise<ShellRpcBlock | null> {
    const height = toBlockNumberParam(number, "number");
    const block = await this.requestShellBlock("shell_getBlockByNumber", height, txDetail);
    const expected = fixedBlockHeight(height);
    if (
      block !== null && expected !== undefined &&
      (typeof block.number !== "string" || block.number.toLowerCase() !== expected.toLowerCase())
    ) {
      throw new Error("shell_getBlockByNumber response block number does not match the requested height");
    }
    return block;
  }

  async getShellBlockByHash(
    hash: string,
    txDetail: ShellRpcV2TxDetail = "summary",
  ): Promise<ShellRpcBlock | null> {
    validateHash(hash, "hash");
    const block = await this.requestShellBlock("shell_getBlockByHash", hash, txDetail);
    if (block !== null && (typeof block.hash !== "string" || block.hash.toLowerCase() !== hash.toLowerCase())) {
      throw new Error("shell_getBlockByHash response block hash does not match the requested hash");
    }
    return block;
  }

  async getBlocksRange(
    start: string | number,
    options: ShellBlocksRangeOptions = {},
  ): Promise<ShellBlocksRange> {
    const requestedStart = toBlockNumberParam(start, "start");
    const direction = listDirection(options.direction);
    const limit = paginationInteger(options.limit, "limit");
    const txDetail = transactionDetail(options.txDetail, "txDetail");
    const txLimit = paginationInteger(options.txLimit, "txLimit");
    const page = await this.request<ShellBlocksRange>("shell_getBlocksRange", [
      requestedStart,
      { direction, limit, txDetail, txLimit },
    ]);
    if (!Array.isArray(page?.blocks)) {
      throw new Error("shell_getBlocksRange returned an invalid block list");
    }
    // Apply the node's default and bounds to the original request, independent of the echoed limit.
    const maxBlocks = Math.min(100, Math.max(1, limit ?? 20));
    if (page.blocks.length > maxBlocks) {
      throw new Error(`shell_getBlocksRange response exceeds the requested limit of ${maxBlocks} blocks`);
    }
    // The node echoes the start parameter, including tags. Keep u64 heights exact.
    if (typeof page.start !== "string" || page.start.toLowerCase() !== requestedStart.toLowerCase()) {
      throw new Error("shell_getBlocksRange response start does not match the requested start");
    }
    if (page.direction !== direction) {
      throw new Error("shell_getBlocksRange response direction does not match the requested direction");
    }
    const startHeight = fixedBlockHeight(requestedStart);
    const step = direction === "asc" ? 1n : -1n;
    if (page.nextStart != null) {
      // A continuation must follow the last block, even when the request used a tag.
      const last = page.blocks.at(-1)?.number;
      if (!isBlockHeight(last) || !isBlockHeight(page.nextStart)) {
        throw new Error("shell_getBlocksRange returned an invalid nextStart or last block number");
      }
      const next = BigInt(page.nextStart);
      if (
        next !== BigInt(last) + step ||
        (startHeight !== undefined && next !== BigInt(startHeight) + step * BigInt(page.blocks.length))
      ) {
        throw new Error("shell_getBlocksRange nextStart does not continue the requested range");
      }
    }
    // For a moving tag, the first reported height anchors the sequence. Missing heights still occupy a slot.
    let expected = startHeight === undefined ? undefined : BigInt(startHeight);
    const maxTransactions = txDetail === "none" ? 0 : txLimit === null ? Infinity : Math.min(txLimit, 100);
    let previous: ShellRpcBlock | undefined;
    for (const block of page.blocks) {
      if (!isRecord(block)) {
        throw new Error("shell_getBlocksRange returned an invalid block list");
      }
      if (block.transactions !== undefined) {
        if (!Array.isArray(block.transactions)) {
          throw new Error("shell_getBlocksRange returned an invalid transaction list");
        }
        if (block.transactions.length > maxTransactions) {
          throw new Error("shell_getBlocksRange block exceeds the requested transaction limit");
        }
      }
      if (block.number != null) {
        if (!isBlockHeight(block.number)) {
          throw new Error("shell_getBlocksRange returned an invalid block number");
        }
        const height = BigInt(block.number);
        expected ??= height;
        if (height !== expected) {
          throw new Error("shell_getBlocksRange block number does not match its position in the range");
        }
      }
      if (previous) {
        const [parent, child] = direction === "asc" ? [previous, block] : [block, previous];
        if (
          parent.hash != null && child.parentHash != null &&
          (typeof parent.hash !== "string" || typeof child.parentHash !== "string" ||
            parent.hash.toLowerCase() !== child.parentHash.toLowerCase())
        ) {
          throw new Error("shell_getBlocksRange parentHash does not match the adjacent block hash");
        }
      }
      previous = block;
      if (expected !== undefined) expected += step;
    }
    return page;
  }

  async getAddressSummary(
    address: string,
    options: ShellAddressSummaryOptions = {},
  ): Promise<ShellAddressSummary> {
    validateLookupAddress(address);
    const includeTotal = options.includeTotal ?? false;
    validateOptionalBoolean(includeTotal, "includeTotal");
    const recentLimit = paginationInteger(options.recentLimit, "recentLimit");
    const summary = await this.request<ShellAddressSummary>("shell_getAddressSummary", [
      address,
      {
        recentLimit,
        includeTotal,
      },
    ]);
    checkResponseAddress("shell_getAddressSummary", address, summary?.address);
    if (summary?.recentTransactions != null) {
      checkHistoryPage(
        "shell_getAddressSummary recentTransactions", summary.recentTransactions, address, "desc", recentLimit ?? 10,
      );
    }
    return summary;
  }

  async getTransactionSummary(
    txHash: string,
    options: { includeReceipt?: boolean } = {},
  ): Promise<ShellTransactionSummaryResult> {
    validateHash(txHash, "txHash");
    // Serializing the original options can skip a prototype getter or read a getter twice.
    const includeReceipt = options?.includeReceipt;
    validateOptionalBoolean(includeReceipt, "includeReceipt");
    const summary = await this.request<ShellTransactionSummaryResult>("shell_getTransactionSummary", [
      txHash,
      options === null ? null : { includeReceipt },
    ]);
    const expected = txHash.toLowerCase();
    const { transaction, receipt } = summary;
    if (transaction != null && (typeof transaction.hash !== "string" || transaction.hash.toLowerCase() !== expected)) {
      throw new Error("shell_getTransactionSummary transaction does not match the requested hash");
    }
    if (
      receipt != null &&
      (typeof receipt.transactionHash !== "string" || receipt.transactionHash.toLowerCase() !== expected)
    ) {
      throw new Error("shell_getTransactionSummary receipt does not match the requested hash");
    }
    for (const field of ["blockHash", "blockNumber", "transactionIndex", "status", "gasUsed"] as const) {
      const isResult = field === "status" || field === "gasUsed";
      const value = isResult ? summary[field] : transaction?.[field];
      const receiptValue = receipt?.[field];
      if (value == null || receiptValue == null) continue;
      if (
        typeof value !== "string" ||
        typeof receiptValue !== "string" ||
        value.toLowerCase() !== receiptValue.toLowerCase()
      ) {
        const source = isResult ? "summary" : "transaction";
        throw new Error(`shell_getTransactionSummary ${source} and receipt disagree on ${field}`);
      }
    }
    if (receipt?.logs !== undefined) {
      if (!Array.isArray(receipt.logs)) {
        throw new Error("shell_getTransactionSummary returned an invalid receipt log list");
      }
      if (summary.logCount != null && summary.logCount !== receipt.logs.length) {
        throw new Error("shell_getTransactionSummary summary and receipt disagree on logCount");
      }
      checkReceiptLogTopics("shell_getTransactionSummary", receipt.logs);
    }
    return summary;
  }

  async getValidatorSnapshot(
    options: ShellValidatorSnapshotOptions = {},
  ): Promise<ShellValidatorSnapshot> {
    return this.request("shell_getValidatorSnapshot", [validatorSnapshotOptions(options)]);
  }

  /** Read recent canonical block production from nodes supporting `shell_getValidatorVotes`. */
  async getValidatorVotes(): Promise<ShellValidatorVotes> {
    return this.request("shell_getValidatorVotes", []);
  }

  async getValidators(): Promise<string[]> {
    return this.request("shell_getValidators", []);
  }

  async getValidatorStatus(address: string): Promise<ShellValidatorStatus> {
    validateLookupAddress(address);
    const status = await this.request<ShellValidatorStatus>("shell_getValidatorStatus", [address]);
    checkResponseAddress("shell_getValidatorStatus", address, status?.address);
    return status;
  }

  async getGovernanceInfo(): Promise<ShellGovernanceInfo> {
    return this.request("shell_getGovernanceInfo", []);
  }

  async estimateGovernanceGas(operation: string): Promise<string> {
    return this.request("shell_estimateGovernanceGas", [operation]);
  }

  async encodeAddValidator(address: string): Promise<string> {
    validateAddress(address, "address");
    return this.request("shell_encodeAddValidator", [address]);
  }

  async encodeRemoveValidator(address: string): Promise<string> {
    validateAddress(address, "address");
    return this.request("shell_encodeRemoveValidator", [address]);
  }

  /**
   * Encode calldata for updating a validator's locked stake.
   *
   * Calls `shell_encodeSetValidatorStake`. Stake is a canonical RPC quantity;
   * in staking mode the node derives consensus weight from this value.
   */
  async encodeSetValidatorStake(
    address: string,
    stake: HexQuantity | bigint | number,
  ): Promise<string> {
    validateAddress(address, "address");
    return this.request("shell_encodeSetValidatorStake", [
      address,
      toRpcQuantity(stake, "stake"),
    ]);
  }

  /** Propose a validator addition. Protected remote nodes require `rpcApiKey`. */
  async proposeAddValidator(address: string): Promise<string> {
    validateAddress(address, "address");
    return this.request("shell_proposeAddValidator", [address]);
  }

  /** Propose a validator removal. Protected remote nodes require `rpcApiKey`. */
  async proposeRemoveValidator(address: string): Promise<string> {
    validateAddress(address, "address");
    return this.request("shell_proposeRemoveValidator", [address]);
  }

  /** Propose a validator weight update. Protected remote nodes require `rpcApiKey`. */
  async proposeSetValidatorWeight(address: string, weight: number): Promise<string> {
    validateAddress(address, "address");
    validateNonNegativeInteger(weight, "weight");
    return this.request("shell_proposeSetValidatorWeight", [address, weight]);
  }

  /**
   * Propose updating a validator's locked stake.
   *
   * Calls `shell_proposeSetValidatorStake`. In staking mode, consensus weight
   * is derived from the proposed stake after the governance change applies.
   * Protected remote nodes require `rpcApiKey`.
   */
  async proposeSetValidatorStake(
    address: string,
    stake: HexQuantity | bigint | number,
  ): Promise<string> {
    validateAddress(address, "address");
    return this.request("shell_proposeSetValidatorStake", [
      address,
      toRpcQuantity(stake, "stake"),
    ]);
  }

  /**
   * Fetch all transaction receipts for a block.
   *
   * Calls `eth_getBlockReceipts`.
   *
   * @param block - Hex block number, block hash, or block tag.
   * @returns Array of transaction receipt objects.
   */
  async getBlockReceipts(block: string): Promise<ShellRpcReceipt[]> {
    validateBlockIdentifier(block);
    const receipts = await this.request<ShellRpcReceipt[]>("eth_getBlockReceipts", [block]);
    if (!Array.isArray(receipts)) {
      throw new Error("eth_getBlockReceipts returned an invalid receipt list");
    }
    for (const [position, receipt] of receipts.entries()) {
      if (!isRecord(receipt) || !Array.isArray(receipt.logs)) {
        throw new Error("eth_getBlockReceipts returned an invalid receipt list");
      }
      checkReceiptLogTopics("eth_getBlockReceipts", receipt.logs);
      // The node numbers all receipts in block order, including system transactions.
      const index = receipt.transactionIndex;
      if (index === undefined) continue;
      if (typeof index !== "string" || index.toLowerCase() !== `0x${position.toString(16)}`) {
        throw new Error(`eth_getBlockReceipts returned an invalid transactionIndex at position ${position}`);
      }
    }
    const height = fixedBlockHeight(block);
    const requestedField = height !== undefined ? "blockNumber" : block.startsWith("0x") ? "blockHash" : undefined;
    // Even a tag resolves to one block. Compare each field from its first occurrence.
    for (const field of ["blockHash", "blockNumber"] as const) {
      let expected = field === requestedField ? (height ?? block).toLowerCase() : undefined;
      for (const receipt of receipts) {
        const actual = receipt[field];
        if (actual === undefined && field !== requestedField) continue;
        if (typeof actual !== "string" || (expected !== undefined && actual.toLowerCase() !== expected)) {
          if (field === requestedField) {
            throw new Error(`eth_getBlockReceipts receipt ${field} does not match the requested block`);
          }
          throw new Error(`eth_getBlockReceipts returned invalid or conflicting ${field} values`);
        }
        expected ??= actual.toLowerCase();
      }
    }
    return receipts;
  }

  /**
   * Fetch metadata about the connected Shell Chain node.
   *
   * Calls `shell_getNodeInfo`.
   *
   * @returns Node version, block height, peer count and available runtime metrics.
   * Use {@link ShellProvider.getStorageProfile} to query the storage profile.
   */
  async getNodeInfo(): Promise<ShellNodeInfo> {
    return this.request("shell_getNodeInfo", []);
  }

  async getNetworkStats(): Promise<ShellNetworkStats> {
    return this.request("shell_getNetworkStats", []);
  }

  async getChainStats(): Promise<ShellChainStats> {
    return this.request("shell_getChainStats", []);
  }

  /** Read the canonical head's epoch from nodes supporting `shell_getEpochInfo`. */
  async getEpochInfo(): Promise<ShellEpochInfo> {
    return this.request("shell_getEpochInfo", []);
  }

  async getFinalityInfo(): Promise<ShellFinalityInfo> {
    return this.request("shell_getFinalityInfo", []);
  }

  async getFinalityProof(blockHash: string): Promise<ShellFinalityProof> {
    validateHash(blockHash, "blockHash");
    return this.request("shell_finalityProof", [blockHash]);
  }

  async consensusInfo(): Promise<ShellConsensusInfo> {
    return this.request("shell_consensusInfo", []);
  }

  async transactionCount(): Promise<string> {
    return this.requestTransactionCount("shell_transactionCount");
  }

  /**
   * Fetch the PQ witness bundle for a block.
   *
   * Calls `shell_getWitness`. Returns `null` if the witness has been pruned
   * (the node is running with a `full` or `light` profile and the STARK proof
   * has already replaced the raw signatures).
   *
   * @param blockNumberOrHash - Hex block number, block hash, or block tag.
   * @returns Witness bundle, or `null` if pruned.
   */
  async getWitness(blockNumberOrHash: string): Promise<ShellWitnessBundle | null> {
    validateBlockIdentifier(blockNumberOrHash);
    return this.request("shell_getWitness", [blockNumberOrHash]);
  }

  async getBlockWitnesses(blockNumberOrHash: string): Promise<ShellBlockWitnessesResult> {
    validateBlockIdentifier(blockNumberOrHash);
    return this.request("shell_getBlockWitnesses", [blockNumberOrHash]);
  }

  async getProofAmendment(blockHash: string): Promise<ShellProofAmendmentResult> {
    validateHash(blockHash, "blockHash");
    return this.request("shell_getProofAmendment", [blockHash]);
  }

  async getAlgorithmRegistry(): Promise<ShellAlgorithmRegistryEntry[]> {
    return this.request("shell_getAlgorithmRegistry", []);
  }

  /** Dev/testnet-only balance mutation RPC. Production nodes should reject it. */
  async setBalance(address: string, balance: HexQuantity | bigint | number): Promise<boolean> {
    validateAddress(address, "address");
    return this.request("shell_setBalance", [address, toRpcQuantity(balance, "balance")]);
  }

  /**
   * Fetch the active storage profile of the connected node.
   *
   * @returns The profile name, including the legacy `"light"` alias, or
   *   `undefined` if the method is unavailable or the profile is not configured.
   * @throws If the node returns a malformed descriptor or an unknown profile name.
   */
  async getStorageProfile(): Promise<ShellStorageProfile | undefined> {
    try {
      const info = await this.request<unknown>("shell_getStorageProfile", []);
      const profile = isRecord(info) ? info.profile : undefined;
      if (profile === "archive" || profile === "full" || profile === "pruned" || profile === "light") {
        return profile;
      }
      throw new Error("shell_getStorageProfile returned an invalid profile");
    } catch (error) {
      if (isStorageProfileUnavailableError(error)) {
        return undefined;
      }
      throw error;
    }
  }

  // ── AA methods (v0.18.0) ──────────────────────────────────────────────────

  /**
   * Estimate gas for a native AA batch transaction.
   *
   * Calls `shell_estimateBatch`. Omit `gas_limit` to simulate an inner call.
   * The example supplies a fixed limit, so the node skips simulation.
   *
   * @param request - Batch estimate request with inner calls and optional paymaster.
   * @returns Gas estimates including `total_gas`, `per_inner`, and breakdown fields.
   *
   * @example
   * ```typescript
   * import { createShellProvider } from "shell-sdk/provider";
   *
   * const provider = createShellProvider();
   * const estimate = await provider.estimateBatch({
   *   inner_calls: [{ to: "0x" + "ab".repeat(32), value: "0x0", gas_limit: "0x5208" }],
   * });
   * const totalGas = BigInt(estimate.total_gas); // 42000n including outer gas
   * ```
   */
  async estimateBatch(request: ShellEstimateBatchRequest): Promise<ShellEstimateBatchResult> {
    return this.request("shell_estimateBatch", [request]);
  }

  /**
   * Query contract-paymaster validation gas capability.
   *
   * Supply the actual outer `gas_limit` for simulation on supported node builds.
   * Older nodes and requests omitting it return `simulation_status: "cap_only"`.
   * Inspect status; acceptance does not guarantee later sponsorship or validate
   * signatures, funding, nonce or the complete bundle.
   *
   * @param request - Paymaster, sender, optional inner-call bytes and context.
   * @returns Versioned paymaster gas capability/estimate response.
   */
  async estimatePaymasterGas(
    request: ShellEstimatePaymasterGasRequest,
  ): Promise<ShellEstimatePaymasterGasResult> {
    return this.request("shell_estimatePaymasterGas", [request]);
  }

  /**
   * Fetch the paymaster policy for an address.
   *
   * Calls `shell_getPaymasterPolicy`. Any address returns a default `eoa-open`
   * policy even if not explicitly registered as a paymaster.
   *
   * @param address - Paymaster address to query.
   * @returns Paymaster policy object.
   */
  async getPaymasterPolicy(address: string): Promise<ShellPaymasterPolicy> {
    validateLookupAddress(address);
    const policy = await this.request<ShellPaymasterPolicy>("shell_getPaymasterPolicy", [address]);
    checkResponseAddress("shell_getPaymasterPolicy", address, policy?.address);
    return policy;
  }

  /**
   * Check whether a transaction is sponsored by a paymaster.
   *
   * Calls `shell_isSponsored` for pending and included transactions. An unknown
   * hash returns `found: false`. A pending bundle can report `sponsored: true`
   * before execution, so the flag does not confirm payment.
   *
   * @param txHash - Transaction hash to query (`0x` followed by 64 hex digits).
   * @returns Sponsorship details including found status, paymaster address, and inner call count.
   *
   * @example
   * ```typescript
   * import { createShellProvider } from "shell-sdk/provider";
   *
   * const provider = createShellProvider();
   * const result = await provider.isSponsored("0x" + "ab".repeat(32));
   * if (result.found && result.sponsored) {
   *   console.log("Paymaster", result.paymaster, "Location", result.location);
   * }
   * ```
   */
  async isSponsored(txHash: string): Promise<ShellIsSponsoredResult> {
    validateHash(txHash, "txHash");
    return this.request("shell_isSponsored", [txHash]);
  }

  /**
   * Verify the witness root stored in a block header against the bundle.
   *
   * Calls `shell_verifyWitnessRoot`.
   *
   * @param blockNumberOrTag - Hex block number or `"latest"`.
   * @returns Verification result object `{ block, witnessRoot, bundleRoot, match }`.
   */
  async verifyWitnessRoot(blockNumberOrTag: string): Promise<ShellWitnessRootResult> {
    validateBlockIdentifier(blockNumberOrTag);
    return this.request("shell_verifyWitnessRoot", [blockNumberOrTag]);
  }
}

function defaultHttpUrl(chain: ShellChainConfig): string {
  const url = chain.rpcUrls.default.http[0];
  if (url === undefined) {
    throw new Error("chain does not define a default HTTP RPC URL. Pass rpcHttpUrl explicitly.");
  }
  return url;
}

/**
 * Create a viem `PublicClient` connected to Shell Chain over HTTP.
 *
 * @param options - Optional chain and URL overrides.
 * @returns A configured viem `PublicClient`.
 *
 * @example
 * ```typescript
 * import { createShellPublicClient } from "shell-sdk/provider";
 *
 * const client = createShellPublicClient();
 * const blockNumber = await client.getBlockNumber();
 * ```
 */
export function createShellPublicClient(
  options: CreateShellPublicClientOptions = {},
): ShellPublicClient {
  const chain = options.chain ?? shellDevnet;
  const rpcHttpUrl = options.rpcHttpUrl ?? defaultHttpUrl(chain);
  const authorization = bearerAuthorization(options.rpcApiKey);

  validateRpcUrl(rpcHttpUrl);
  const { protocol } = new URL(rpcHttpUrl);
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error("rpcHttpUrl must use http or https. Use createShellWsClient with rpcWsUrl for WebSocket URLs.");
  }

  return createPublicClient({
    chain: chain as Chain,
    transport: http(
      rpcHttpUrl,
      authorization === undefined
        ? undefined
        : { fetchOptions: { headers: { authorization } } },
    ),
  });
}

/**
 * Create a viem `PublicClient` connected to Shell Chain over WebSocket.
 *
 * Useful for subscribing to `newHeads`, `logs`, and other real-time events.
 *
 * @param options - Optional chain and URL overrides.
 * @returns A configured viem `PublicClient` using a WebSocket transport.
 * @throws {Error} If the WebSocket URL is missing or invalid.
 *
 * @example
 * ```typescript
 * import { createShellWsClient } from "shell-sdk/provider";
 *
 * const wsClient = createShellWsClient();
 * const unwatch = wsClient.watchBlocks({ onBlock: (block) => console.log(block.number) });
 * ```
 */
export function createShellWsClient(options: CreateShellPublicClientOptions = {}): ShellPublicClient {
  const chain = options.chain ?? shellDevnet;
  const override = options.rpcWsUrl;
  if (override === "") {
    throw new Error("rpcWsUrl must not be empty. Omit it to use the chain's default WebSocket RPC URL.");
  }

  const rpcWsUrl = override ?? chain.rpcUrls.default.webSocket?.[0];

  if (!rpcWsUrl) {
    throw new Error("chain does not define a default WebSocket RPC URL. Pass rpcWsUrl explicitly.");
  }

  validateRpcUrl(rpcWsUrl);
  // URL.hash is empty for a trailing "#". An encoded "%23" is valid data.
  if (rpcWsUrl.includes("#")) {
    throw new Error("rpcWsUrl must not contain a URL fragment.");
  }

  return createPublicClient({
    chain: chain as Chain,
    transport: webSocket(rpcWsUrl),
  });
}

/**
 * Create a {@link ShellProvider} — the recommended entry point for interacting
 * with Shell Chain.
 *
 * Combines a viem HTTP `PublicClient` with Shell-specific RPC helpers.
 *
 * @param options - Optional chain and URL overrides.
 * @returns A fully configured `ShellProvider`.
 *
 * @example
 * ```typescript
 * import { createShellProvider } from "shell-sdk/provider";
 *
 * const provider = createShellProvider();
 * const address = "0x0000000000000000000000000000000000000000000000000000000000000001";
 * const balance = await provider.client.getBalance({ address });
 * ```
 */
export function createShellProvider(options: CreateShellPublicClientOptions = {}): ShellProvider {
  // Resolve dynamic options once so viem and Shell requests use the same endpoint.
  const chain = options.chain ?? shellDevnet;
  const rpcHttpUrl = options.rpcHttpUrl ?? defaultHttpUrl(chain);
  const rpcApiKey = options.rpcApiKey;
  const client = createShellPublicClient({ chain, rpcHttpUrl, rpcApiKey });

  validateRpcUrl(rpcHttpUrl);

  return new ShellProvider(client, rpcHttpUrl, rpcApiKey);
}
