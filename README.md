# shell-sdk

**TypeScript / JavaScript SDK for Shell Chain** — build quantum-safe dApps on the PQVM-native post-quantum blockchain secured before Q-Day.

[![Node ≥ 20.19.0](https://img.shields.io/badge/node-%3E%3D20.19.0-brightgreen)](https://nodejs.org/)
[![ESM only](https://img.shields.io/badge/module-ESM-blue)](https://nodejs.org/api/esm.html)

---

> **V2 signing release candidate: 0.14.0-rc.3**
>
> This source uses V2 transaction signing with canonical access-list commitments.
> The published `shell-sdk@0.13.0` package uses V1. Match the SDK to the node's
> signing format; mixing these versions causes signature rejection. This candidate
> was verified against [shell-chain source `e5e759c`](https://github.com/ShellDAO/shell-chain/commit/e5e759c68948e30ccff671bfe9cb7041f0bbec10),
> not the older `v0.27.4` release tag or the public testnet. See the
> [compatibility notes](CHANGELOG.md#0140-rc2--unreleased) and
> [PQ-HD recovery correction](CHANGELOG.md#0140-rc3--2026-10-23) before upgrading.


## Table of Contents

- [Features](#features)
- [Installation](#installation)
- [Quick start](#quick-start)
- [HD wallet recovery](#hd-wallet-recovery)
- [Architecture overview](#architecture-overview)
  - [PQ addresses](#pq-addresses)
  - [Native account abstraction (AA)](#native-account-abstraction-aa)
  - [System contract addresses](#system-contracts)
- [Module reference](#module-reference)
  - [Types](#types)
  - [Addresses](#addresses)
  - [Provider / RPC](#provider--rpc)
  - [Signer & Adapters](#signer--adapters)
  - [Transaction builders](#transaction-builders)
  - [Contract development](#contract-development)
  - [System contracts API](#system-contracts-1)
  - [Keystore](#keystore)
- [End-to-end examples](#end-to-end-examples)
  - [Key generation → address → transfer → submit](#key-generation--address--transfer--submit)
  - [Load from keystore and send](#load-from-keystore-and-send)
  - [Testnet smart contract + PQVM full flow](#testnet-smart-contract--pqvm-full-flow-source--compile--deploy--write--read)
  - [Wallet extension background flow](#wallet-extension-background-flow)
  - [Minimal dApp flow](#minimal-dapp-flow)
- [Key rotation](#key-rotation)
- [Error handling](#error-handling)
- [TypeScript types reference](#typescript-types-reference)
- [Compatibility](#compatibility)
- [Release checklist](#release-checklist)
- [Chain reference](#chain-reference)
  - [Contract-paymaster validation gas (unreleased source builds)](#contract-paymaster-validation-gas-unreleased-source-builds)
  - [Experimental PQABI compiler target](#experimental-pqabi-compiler-target)

---

## Features

- **Post-quantum signing** — ML-DSA-65 (FIPS 204) and SLH-DSA-SHA2-256f (FIPS 205)
- **Shell addresses** — `0x`-prefixed 64-character lowercase hex (full 32-byte BLAKE3) derived from PQ public keys
- **Native account abstraction** — key rotation and custom validation code via system contracts
- **viem integration** — standard Ethereum JSON-RPC methods via a typed `PublicClient`
- **Smart contract helpers** — compile Solidity, deploy Shell contracts, write transactions, read with `eth_call`, and wait for receipts
- **Shell-specific RPC** — `shell_getPqPubkey`, `shell_sendTransaction`, RPC v2 snapshot/range/summary helpers, governance/status wrappers, and witness/STARK proof inspection
- **Reward-aware history types** — block/address transaction summaries expose readable `shellType`, `rewardKind`, and STARK reward metadata (`rewardLayer`, `rewardSourceHash`, `originalSize`, `compressedSize`)
- **Node introspection** — `getNodeInfo()` returns the version, block height and peer count. Use `getStorageProfile()` for the storage profile and `getWitness()` for available block witnesses.
- **Encrypted keystore** — argon2id KDF + xchacha20-poly1305 cipher; compatible with the Shell CLI

---

## Installation

The default registry installation below currently selects the stable V1 release.
For a V2 node, opt in explicitly to the published candidate with
`npm install shell-sdk@0.14.0-rc.3`. Prereleases use the `next` channel and do not
replace `latest`. See the [contract guide](https://shell.org/zh/docs/smart-contracts)
for a verified source-build workflow.

```bash
# npm
npm install shell-sdk

# yarn
yarn add shell-sdk

# pnpm
pnpm add shell-sdk
```

> Use **Node.js 20.19.0 or later**. Both `@noble/ciphers` and
> `@noble/post-quantum` require this minimum version.

---

## Quick start

Build and sign a transfer offline with two temporary accounts. Save this
example as `quick-start.mjs` and run `node quick-start.mjs` after installation.
It prints the sender, recipient and signature size without contacting a node
or broadcasting the transaction.

```javascript
import {
  MlDsa65Adapter,
  ShellSigner,
  buildTransferTransaction,
  shellDevnet,
} from "shell-sdk";

const sender = new ShellSigner("MlDsa65", MlDsa65Adapter.generate());
const recipient = new ShellSigner("MlDsa65", MlDsa65Adapter.generate());
const tx = buildTransferTransaction({
  chainId: shellDevnet.id,
  nonce: 0,
  to: recipient.getAddress(),
  value: 1n,
});
const signed = await sender.buildSignedTransaction({ tx, includePublicKey: true });
console.log({
  from: signed.from,
  to: signed.tx.to,
  signatureBytes: signed.signature.data.length,
});
```

For a live transfer, use a funded sender, the intended recipient and the
sender's current nonce from the [provider](#provider--rpc). The local
examples use `shellDevnet` (chain ID `1337`). For another network, pass its
chain configuration to `createShellProvider` and use the same chain ID when
building transactions. Setting `rpcHttpUrl` alone changes only the endpoint.

---

## HD wallet recovery

Use `npm install shell-sdk@0.14.0-rc.3` for the corrected recovery behavior and
`mnemonicToSeedLegacy` helper below. This is a V2 signing package; match the
network signing format before sending transactions.

Shell PQ-HD v1 normalizes recovery phrases with NFKD, lowercase and single
spaces. BIP-39 passphrases use NFKD while preserving their case and spaces.
Pass the securely collected recovery phrase and passphrase to this function.
Use an empty string for the passphrase only if the wallet was created without one.

<!-- typecheck -->
```typescript
import { deriveAccount, mnemonicToSeed } from "shell-sdk";

export function recoverAccount(recoveryPhrase: string, passphrase: string) {
  const seed = mnemonicToSeed(recoveryPhrase, passphrase);
  try {
    return deriveAccount(seed, "ml-dsa-65", 0, 0, 0);
  } finally {
    seed.fill(0);
  }
}
```

SDK 0.14.0-rc.2 and earlier retained boundary spaces in recovery phrases and
did not normalize Unicode passphrases. If those inputs created an existing
wallet, recover its previous address with the original input strings:

<!-- typecheck -->
```typescript
import { deriveAccount, mnemonicToSeedLegacy } from "shell-sdk";

export function recoverLegacyAccount(originalPhrase: string, originalPassphrase: string) {
  const seed = mnemonicToSeedLegacy(originalPhrase, originalPassphrase);
  try {
    return deriveAccount(seed, "ml-dsa-65", 0, 0, 0);
  } finally {
    seed.fill(0);
  }
}
```

Match the known wallet address before using the recovered account. This
compatibility function reproduces the previous SDK derivation; use
`mnemonicToSeed` for new wallets. Existing encrypted seeds and account keys
remain usable without conversion. Never log recovery phrases, seeds or account
secret keys.

## Architecture overview

### PQ addresses

Shell Chain uses **`0x`-prefixed 64-character lowercase hex** addresses — the full 32-byte BLAKE3 hash of the PQ public key with a one-byte algorithm tag:

```
address_bytes  = BLAKE3(algo_id || public_key)   // full 32 bytes, no truncation
address_string = "0x" + hex_lower(address_bytes)
```

Algorithm IDs: `Dilithium3=0`, `MlDsa65=1`, `SphincsSha2256f=2`.

There is no Bech32m/`pq1…` encoding and no separate version byte: Shell-Chain is a clean-slate chain with no backward bridge to any 20-byte Ethereum address model.

### Native account abstraction (AA)

Every account on Shell Chain supports two system-contract operations via the **AccountManager** (`0x…0002`):

| Operation | Description |
|---|---|
| `rotateKey` | Replace the signing key associated with an address |
| `setValidationCode` | Attach a custom EVM validation contract (smart account) |
| `clearValidationCode` | Revert to the default PQ key validation |

These are sent as ordinary transactions whose `to` field is the AccountManager address.

### System contracts

| Name | Address |
|---|---|
| ValidatorRegistry | `0x0000000000000000000000000000000000000000000000000000000000000001` |
| AccountManager   | `0x0000000000000000000000000000000000000000000000000000000000000002` |

---

## Module reference

The package root (`shell-sdk`) is the **stable surface** for typical app usage. Lower-level constants and helpers that are more likely to change remain available from subpath imports such as `shell-sdk/signer` and `shell-sdk/transactions`.

### Types

Defined in `src/types.ts`. All types are re-exported from the package root.

| Type | Description |
|---|---|
| `HexString` | Template-literal type `0x${string}` |
| `AddressLike` | Any string accepted as an address |
| `SignatureTypeName` | `"ML-DSA-65" \| "Dilithium3" \| "MlDsa65" \| "SphincsSha2256f"` |
| `ShellTransactionRequest` | Wire format for a Shell transaction |
| `ShellSignature` | `{ sig_type, data: number[] }` |
| `SignedShellTransaction` | Complete signed transaction ready to broadcast |
| `ShellAccessListItem` | EIP-2930 access list entry |
| `ShellKnownRpcTxType` | Literal union of known Shell RPC transaction kinds |
| `ShellRpcTransactionSummary` | Lightweight transaction summary with Shell reward metadata |
| `ShellTxByAddressPage` | Paginated address history with optional `fromBlock` and `toBlock` bounds |
| `ShellKdfParams` | argon2id parameters inside a keystore |
| `ShellCipherParams` | xchacha20-poly1305 nonce inside a keystore |
| `ShellEncryptedKey` | Full encrypted keystore file structure |

---

### Addresses

`import { … } from "shell-sdk/address"`

#### Constants

| Export | Value | Description |
|---|---|---|
| `SHELL_ADDRESS_LENGTH` | `32` | Address bytes (full BLAKE3 output) |

#### Functions

| Function | Signature | Description |
|---|---|---|
| `bytesToShellAddress` | `(bytes: Uint8Array) → string` | Encode 32 raw bytes as a `0x`-prefixed 64-char hex address |
| `shellAddressToBytes` | `(address: string) → Uint8Array` | Decode a `0x…` Shell address to its 32 raw bytes |
| `normalizeShellAddress` | `(address: string) → string` | Validate and lowercase a `0x…` Shell address |
| `deriveShellAddressFromPublicKey` | `(pk, algoId) → string` | Derive a 32-byte `0x…` Shell address from a raw PQ public key |
| `isShellAddress` | `(address: string) → boolean` | Return `true` if the string is a valid 32-byte `0x…` Shell address |

Legacy aliases (`bytesToPqAddress`, `pqAddressToBytes`, `normalizePqAddress`, `derivePqAddressFromPublicKey`, `isPqAddress`) remain exported but are deprecated — they now operate on the same 32-byte `0x…` format.

This offline example uses a temporary ML-DSA-65 key pair. It keeps only the
public key for address derivation.

<!-- typecheck -->
```typescript
import { MlDsa65Adapter } from "shell-sdk/adapters";
import {
  deriveShellAddressFromPublicKey,
  isShellAddress,
  normalizeShellAddress,
} from "shell-sdk/address";

const adapter = MlDsa65Adapter.generate();
const publicKey = adapter.getPublicKey();
adapter.dispose();

const address = deriveShellAddressFromPublicKey(publicKey, 1 /* MlDsa65 */);
const uppercase = "0x" + address.slice(2).toUpperCase();

console.log(isShellAddress(address)); // true
console.log(normalizeShellAddress(uppercase) === address); // true
console.log(isShellAddress("0x9A3F")); // false
```

`normalizeShellAddress` throws on invalid input. Use `isShellAddress` first
when checking user input.

---

### Provider / RPC

`import { … } from "shell-sdk/provider"`

#### Chain config

<!-- typecheck -->
```typescript
import { shellDevnet } from "shell-sdk/provider";
console.log(shellDevnet.id); // 1337
```

#### Factory functions

| Function | Description |
|---|---|
| `createShellProvider(options?)` | Create a `ShellProvider` (recommended entry point) |
| `createShellPublicClient(options?)` | Create a viem `PublicClient` over HTTP |
| `createShellWsClient(options?)` | Create a viem `PublicClient` over WebSocket |

`options: CreateShellPublicClientOptions`:

| Field | Type | Default |
|---|---|---|
| `chain` | `ShellChainConfig` | `shellDevnet` |
| `rpcHttpUrl` | `string` | `chain.rpcUrls.default.http[0]` |
| `rpcApiKey` | `string` | — |
| `rpcWsUrl` | `string` | `chain.rpcUrls.default.webSocket?.[0]` |

On `shellDevnet`, the defaults are `http://127.0.0.1:8545` and
`ws://127.0.0.1:8546`. Explicit URLs override the selected chain's endpoints.
If your chain only defines HTTP URLs, pass `rpcWsUrl` to
`createShellWsClient({ chain, rpcWsUrl })` or the factory will throw.
WebSocket URLs cannot contain a fragment, even a trailing `#`. Encode a
literal `#` in a path or query value as `%23`.

`rpcApiKey` authenticates HTTP RPC requests with `Authorization: Bearer ...`.
Keep it in a server-side secret store; do not embed it in browser bundles.

#### `ShellProvider` class

| Member | Description |
|---|---|
| `.client` | Underlying viem `PublicClient` for all standard `eth_*` methods |
| `.rpcHttpUrl` | HTTP RPC URL in use |
| `getPqPubkey(address)` | `shell_getPqPubkey` → hex public key or `null` |
| `sendTransaction(signed)` | `shell_sendTransaction` → tx hash string |
| `getTransactionsByAddress(address, opts)` | `shell_getTransactionsByAddress` with optional `fromBlock/toBlock/page/limit`; set `toBlock` before page 0 and reuse it on every page |
| `rpcCapabilities()` | `shell_rpcCapabilities` → supported Shell RPC v2 methods and node limits |
| `getChainSnapshot(opts?)` | `shell_getChainSnapshot` → compact chain/node/consensus dashboard snapshot |
| `getNetworkStats()` | `shell_getNetworkStats` → `ShellNetworkStats` with peer count, listening address and protocols |
| `getChainStats()` | `shell_getChainStats` → `ShellChainStats` with block height, transaction and gas totals, average block time and latest base fee |
| `consensusInfo()` | `shell_consensusInfo` → `ShellConsensusInfo` with the engine, validator weights and stake amounts |
| `getEpochInfo()` | `shell_getEpochInfo` → `ShellEpochInfo` for the canonical head on supporting node builds |
| `getFinalityInfo()` | `shell_getFinalityInfo` → `ShellFinalityInfo` with the current head, last finalized block and lag in blocks |
| `pendingCount()` | `shell_pendingCount` → transaction count in the connected node's pool (hex string) |
| `transactionCount()` | `shell_transactionCount` → total transactions on the canonical chain through the current head (hex string) |
| `getShellBlockByNumber(number, txDetail?)` | `shell_getBlockByNumber` → `ShellRpcBlock` or `null`. Accepts a block height, hex quantity or tag. For an explicit height, rejects a returned block if its number is missing or differs from the requested height. |
| `getShellBlockByHash(hash, txDetail?)` | `shell_getBlockByHash` → `ShellRpcBlock` or `null`. Pass a `0x`-prefixed 32-byte block hash. |
| `getBlocksRange(start, opts?)` | `shell_getBlocksRange` → bounded block list with configurable transaction detail |
| `getAddressSummary(address, opts?)` | `shell_getAddressSummary` → balance/nonce/code/pubkey state plus recent transaction page |
| `getTransactionsByAddressV2(address, opts?)` | `shell_getTransactionsByAddressV2` cursor pagination; falls back to legacy first-page history on older nodes |
| `getTransactionSummary(txHash, opts?)` | `shell_getTransactionSummary` → compact transaction and optional receipt metadata |
| `getValidatorSnapshot(opts?)` | `shell_getValidatorSnapshot` → validator/proposer aggregate and proposer window stats; `proposerWindow` defaults to 200 and accepts 1..1000 |
| `getValidatorVotes()` | `shell_getValidatorVotes` → `ShellValidatorVotes` with recent canonical block production on supporting nodes |
| `encodeSetValidatorStake(address, stake)` | `shell_encodeSetValidatorStake` → staking-mode governance calldata |
| `proposeSetValidatorStake(address, stake)` | `shell_proposeSetValidatorStake` → governance transaction hash; stake is a canonical hex quantity |
| `getBlockReceipts(block)` | `eth_getBlockReceipts` → `ShellRpcReceipt[]` |
| `getNodeInfo()` | `shell_getNodeInfo` → `ShellNodeInfo` (version, block height, peer count) |
| `getWitness(blockNumberOrHash)` | `shell_getWitness` → `ShellWitnessBundle` or `null` if pruned |
| `getStorageProfile()` | `shell_getStorageProfile` → canonical `ShellStorageProfile \| undefined` |

**Read-only example**

Use a local node with Shell RPC v2 enabled at `http://127.0.0.1:8545`.
Replace the sample address with the account you want to inspect.
`getAddressSummary` already returns the first page of transaction history
in `recentTransactions`. The node can skip indexed transactions it cannot
resolve, so an empty page can still have a `nextCursor`. This example
requests a second page only when the first is empty and has a cursor.
It requests a receipt for the first transaction it finds, if any.

When an account summary or history page includes an `address`, the SDK
checks it against the requested address, ignoring hex letter case. A mismatch
rejects the lookup, including for the summary’s `recentTransactions` page
and legacy history responses.

For each subsequent history page, pass the latest cursor and reuse the first
page's `fromBlock` and `toBlock`. Otherwise, the node uses its current head
as the upper bound, which can change between requests.

A `ShellTxByAddressV2Item` can be a hash or a transaction object. V2 objects
include a hex block timestamp and an item cursor. When a receipt is available,
they also include hex `status` and `gasUsed` values and a numeric `logCount`.
Legacy pages can omit these fields. Use the page's `nextCursor` to continue.

On native V2 history pages, including `recentTransactions`, the SDK checks
`hasMore` when present. It must be `true` if the page has a non-null
`nextCursor` and `false` otherwise. The legacy fallback uses page numbers
and can report more results without a cursor.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const address = "0x0000000000000000000000000000000000000000000000000000000000000001";

// Standard eth methods via viem
const block = await provider.client.getBlockNumber();
const balance = await provider.client.getBalance({ address });

// Shell-specific methods
const pubkeyHex = await provider.getPqPubkey(address);

// Shell RPC v2 aggregate methods reduce fan-out for explorer, wallet and ops UI.
const capabilities = await provider.rpcCapabilities();
const snapshot = await provider.getChainSnapshot();
// Either block may be unavailable. Keep the heights as exact hex quantities.
const headHeight = snapshot.head?.number ?? null;
const finalizedHeight = snapshot.finalized?.number ?? null;
// Keep zero distinct from missing blob gas metrics on older nodes.
const blobGasUsed = snapshot.head?.blobGasUsed ?? null;
const excessBlobGas = snapshot.head?.excessBlobGas ?? null;
// Storage metadata is local to this node. A compression layer of zero is valid.
const compressionLayer = snapshot.head?.compressionLayer ?? null;
const pruningStatus = snapshot.head?.pruningStatus ?? "unknown";
const finalizedRoots = snapshot.finalized && {
  state: snapshot.finalized.stateRoot,
  transactions: snapshot.finalized.transactionsRoot,
  receipts: snapshot.finalized.receiptsRoot,
  withdrawals: snapshot.finalized.withdrawalsRoot,
  parentBeaconBlock: snapshot.finalized.parentBeaconBlockRoot,
};
const latestBlocks = await provider.getBlocksRange("latest", {
  direction: "desc",
  limit: 20,
  txDetail: "summary",
  txLimit: 10,
});
const account = await provider.getAddressSummary(address, {
  recentLimit: 50,
  includeTotal: false,
});
const firstPage = account.recentTransactions;
const nextPage = firstPage.items.length === 0 && firstPage.nextCursor
  ? await provider.getTransactionsByAddressV2(address, {
      limit: firstPage.limit,
      direction: firstPage.direction,
      detail: "summary",
      fromBlock: firstPage.fromBlock,
      toBlock: firstPage.toBlock,
      cursor: firstPage.nextCursor,
    })
  : null;

const first = firstPage.items[0] ?? nextPage?.items[0];
const logCount = typeof first === "string" ? undefined : first?.logCount;
const txHash = typeof first === "string" ? first : first?.hash;
const tx = txHash
  ? await provider.getTransactionSummary(txHash, { includeReceipt: true })
  : null;
const blockTimestamp = tx?.transaction?.timestamp ?? tx?.timestamp ?? null;
const validators = await provider.getValidatorSnapshot({ proposerWindow: 200 });
```

**Recent block production**

On node builds that support `shell_getValidatorVotes`, the window covers up to
200 canonical blocks excluding genesis. It includes idle validators and recent
producers who may have left the validator set. A null `lastBlockProduced`
means the address produced no blocks in this window. These counts measure
block production only. They cannot establish votes cast or uptime.

<!-- typecheck -->
```typescript
import type { ShellValidatorVotes } from "shell-sdk";
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const activity: ShellValidatorVotes = await provider.getValidatorVotes();
console.log(activity.validators.map(({ address, blocksProduced, lastBlockProduced }) => ({
  address,
  blocksProduced,
  lastHeight: lastBlockProduced === null ? null : BigInt(lastBlockProduced).toString(),
})));
```

**Protected validator RPC**

In a Node.js process, set `SHELL_RPC_URL` to the validator endpoint and
`SHELL_RPC_API_KEY` to the key configured with `--rpc-api-key`. Call
`proposeValidatorAddition` only when you intend to submit a governance proposal.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

export async function proposeValidatorAddition(validatorAddress: string) {
  const rpcHttpUrl = process.env.SHELL_RPC_URL;
  const rpcApiKey = process.env.SHELL_RPC_API_KEY;
  if (!rpcHttpUrl || !rpcApiKey) {
    throw new Error("Set SHELL_RPC_URL and SHELL_RPC_API_KEY");
  }

  const provider = createShellProvider({ rpcHttpUrl, rpcApiKey });
  return provider.proposeAddValidator(validatorAddress);
}
```

RPC v2 list methods clamp page/range sizes to 100 items. The default
transaction detail is `summary`, which omits calldata, signatures, proof bytes,
and full logs. For full transactions, use `detail: "full"` with
`getTransactionsByAddressV2`, `txDetail: "full"` with `getBlocksRange`, or
`"full"` as the second argument to `getShellBlockByNumber` or
`getShellBlockByHash`. To fetch a receipt with `getTransactionSummary`, set
`includeReceipt: true`. The transaction and receipt can each be absent.
When present, `transaction.hash` and `receipt.transactionHash` must match the
requested hash, ignoring hex letter case. A missing or mismatched hash on
either object causes the lookup to reject. If both objects report a non-null
`blockHash`, `blockNumber`, or `transactionIndex`, the values for that field
must also match, ignoring hex letter case. The same rule applies to the
summary's `status` and `gasUsed` when the receipt also reports them. If both
`logCount` and `receipt.logs` are present, the count must match the length of
the log array.

Both address history methods default to 20 entries per page. For
`getAddressSummary`, `recentLimit` defaults to 10. The node clamps these
limits to 1–100, so zero requests one entry. The SDK rejects pages with
more entries than the effective request limit, even if the response
reports a larger limit.

`getTransactionsByAddressV2` falls back only
when an older node returns `method not found`, and only for the first descending
page. Cursor requests and ascending history require v2 support and fail clearly
on legacy nodes. `getValidatorSnapshot` validates `proposerWindow` locally so
clients do not send values outside the node's 1..1000 proposer stats window.

**Fetching address history as hashes**

Use `detail: "hashes"` to request just the transaction hashes for an address.
On current V2 nodes, `detail: "none"` still returns transaction summaries for
address history. For `getBlocksRange`, `txDetail: "none"` gives each block an
empty transactions array.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const address = "0x0000000000000000000000000000000000000000000000000000000000000001";
const page = await provider.getTransactionsByAddressV2(address, {
  detail: "hashes",
  limit: 2,
});
console.log({ hashes: page.items, hasMore: page.hasMore, nextCursor: page.nextCursor });
```

On a legacy fallback, the node sends transaction objects and the SDK extracts
their hashes in order. This saves response bandwidth only on V2 nodes.
With `detail: "hashes"`, the SDK rejects the entire page if any transaction
hash is missing or is not a `0x`-prefixed 32-byte hex string.

**Paginating address history on older nodes**

The V2 fallback computes `hasMore` by comparing the legacy node's `total`
with its effective `limit`. Both must be safe integers, with `total` at least
zero and `limit` at least one. Missing or invalid counts cause the fallback
to reject the page.

After a legacy fallback, `hasMore` can be `true` while `nextCursor` is `null`.
Passing that null cursor back to `getTransactionsByAddressV2` fetches the first
page again. For multiple pages on a legacy node, start with
`getTransactionsByAddress` and use zero-based page numbers. If the node
returns a `page` field, it must match the requested page. The default request
and the V2 fallback both expect page 0. Pin the upper block before page 0
because some older nodes omit it from the response.

Both history methods accept a `ShellBlockRangeBound` for `fromBlock` and
`toBlock`. Use a nonnegative safe integer or its `0x`-prefixed hex string.
The SDK converts hex bounds to JSON numbers and rejects unsafe values.

Use the returned `limit` to calculate the next offset. The node can cap the
requested page size. It counts indexed hashes in `total` and skips transactions
it cannot resolve, so even an empty page can have a successor.

<!-- typecheck -->
```typescript
import { createShellProvider, type ShellBlockRangeBound } from "shell-sdk";

const provider = createShellProvider();
const address = "0x0000000000000000000000000000000000000000000000000000000000000001";
const toBlock: ShellBlockRangeBound = `0x${(await provider.client.getBlockNumber()).toString(16)}`;
const range = { fromBlock: 0, toBlock, limit: 50 };

const first = await provider.getTransactionsByAddress(address, { ...range, page: 0 });
// Full history entries include a hex block timestamp and gas price.
const latest = first.transactions[0];
const timestamp = latest?.timestamp ?? null;
const gasPrice = latest?.gasPrice ?? null;
let resolved = first.transactions.length;
if (first.limit <= 0) throw new Error("Invalid history page size");
for (let page = 1; page * first.limit < first.total; page++) {
  const next = await provider.getTransactionsByAddress(address, { ...range, page });
  resolved += next.transactions.length;
}
console.log({ indexed: first.total, resolved, timestamp, gasPrice });
```

**Paginating block ranges**

Start at `"latest"` once. For the next page, pass `nextStart` directly to
`getBlocksRange`. It identifies the first block of that page, including
`"0x0"` for the genesis block. Keeping the hex string avoids rounding large
heights. Stop when `nextStart` is null or absent, even if the page is full.

`getBlocksRange` checks each reported block height against its position in
the page, including the last page. For a tag such as `"latest"`, the first
reported height sets the reference point. A block without a height still
counts toward the position of the next block. When adjacent blocks report
both the parent's `hash` and the child's `parentHash`, the SDK rejects the
page if they disagree. This check applies within a single page. If you need
a continuous chain across pages, compare the hashes at each page boundary.

- `limit` sets the number of blocks per page. It defaults to 20 and the node
  clamps it to 1–100, so `limit: 0` requests one block. The SDK rejects
  pages containing more blocks than this effective limit.
- `txLimit` sets the maximum number of transaction entries **per block**.
  The node caps an explicit value at 100. Omit it to keep all entries for
  the chosen detail level, or set `txLimit: 0` to skip them. The SDK rejects
  the page if any block exceeds the effective transaction limit or returns
  a nonempty transaction list with `txDetail: "none"`.

`nextStart` advances to another block. To load all transactions from a
truncated preview, fetch that block by hash as shown below.

Use `txDetail: "summary"` to get the aggregate proof size without downloading
the proof itself. With `txDetail: "none"`, a block can still include the
proof bytes in `sigAggregateProof` as a `0x`-prefixed hex string. A summary can include
`sigAggregateProofSize` even when `sigAggregateProof` is absent.

A block's `size` is a hex estimate of its encoded byte length. The optional
`sigAggregateProofSize` is already a number of bytes. Either field can be
absent on older nodes.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const options = { direction: "desc", limit: 2, txDetail: "summary", txLimit: 0 } as const;
const first = await provider.getBlocksRange("latest", options);
const sizes = first.blocks.map((block) => ({
  blockBytes: block.size == null ? null : BigInt(block.size).toString(),
  proofBytes: block.sigAggregateProofSize ?? null,
}));
const second = first.nextStart == null
  ? null
  : await provider.getBlocksRange(first.nextStart, options);
```

**Loading a block by hash**

Scan the ten most recent blocks with `txDetail: "summary"` to skip proof
bytes. One transaction summary per block is enough to identify a nonempty
block. Fetch all its transactions by hash so the selection stays fixed
even if the chain head advances.
The example prints `null` if no block qualifies or the node can no longer
find it. If the node returns a block, `getShellBlockByHash` checks that
its hash matches the requested hash, ignoring hex letter case. A missing
or mismatched hash causes the lookup to reject.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const page = await provider.getBlocksRange("latest", {
  limit: 10,
  txDetail: "summary",
  txLimit: 1,
});
const hash = page.blocks.find((block) => block.hash && block.transactions?.length)?.hash;
const block = hash ? await provider.getShellBlockByHash(hash, "full") : null;
console.log(block?.transactions ?? null);
```

Full transactions can include an `accessList`. Each RPC entry has an
`address` and a `storageKeys` array. In the `ShellTransactionRequest` wire
format, the corresponding list and key fields are `access_list` and
`storage_keys`.

Full transactions can also include a blob gas fee cap and versioned blob
hashes. Transaction summaries omit the access list and both blob fields.
Use `BigInt` to preserve the exact fee cap when converting the hex quantity.

<!-- typecheck -->
```typescript
import type { ShellRpcTransaction } from "shell-sdk";

function transactionMetadata(tx: ShellRpcTransaction) {
  return {
    firstStorageKey: tx.accessList?.[0]?.storageKeys[0] ?? null,
    feeCap: tx.maxFeePerBlobGas == null ? null : BigInt(tx.maxFeePerBlobGas),
    hashes: tx.blobVersionedHashes ?? [],
  };
}
```

**Block receipts**

Resolve `"latest"` once and pass the block hash to `getBlockReceipts`.
The RPC v2 range query below requests one block with no transaction entries
or proof bytes. On older nodes without `getBlocksRange`, use
`getShellBlockByNumber("latest", "summary")` and read the returned block's
`hash` instead.

Shell nodes return an empty array for `"pending"` or an unknown block,
so an empty result alone cannot tell you whether the block exists.
`getBlockReceipts` rejects a non-array result or any entry that lacks a
`logs` array. When you supply a block hash or hex block number, every
receipt must match that hash or number. A missing or mismatched identifier
causes the entire request to fail. The SDK also rejects conflicting block
hashes or block numbers within a single response, including for tags such
as `"latest"`. Two blocks at the same height can have different hashes.

The example reports `null` when there is no block hash to query and `0`
when the node returns an empty receipt list. It also shows the emitting
address and first topic of the first log, if present. A receipt log
(`ShellRpcReceiptLog`) can have an empty `topics` array. Both
`getBlockReceipts` and `getTransactionSummary` reject receipt logs that
lack a `topics` array or contain a topic other than a 32-byte hex hash.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const page = await provider.getBlocksRange("latest", {
  limit: 1,
  txDetail: "summary",
  txLimit: 0,
});
const blockHash = page.blocks[0]?.hash ?? null;
const receipts = blockHash ? await provider.getBlockReceipts(blockHash) : null;
const firstLog = receipts?.find((receipt) => receipt.logs.length > 0)?.logs[0];
console.log({
  blockHash,
  receiptCount: receipts?.length ?? null,
  emitter: firstLog?.address ?? null,
  firstTopic: firstLog?.topics[0] ?? null,
});
```

**Node runtime metrics**

Older nodes may omit the pool size, uptime, mining flag and base fee. Keep
zero and `false` distinct from missing values. Query the storage profile
separately with `getStorageProfile()`. It returns `undefined` if the node
lacks the RPC method or has no storage profile configured.

If you already have a response from `rpcCapabilities()` or `getChainSnapshot()`,
read `response.storageProfile?.bodyRetention` for the block body retention
window. A value of `0` means bodies are kept indefinitely. The node returns
`storageProfile: null` when no profile is configured. Older responses may omit
the field. The SDK keeps the node's snake_case fields and adds their camelCase
equivalents.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const [node, storageProfile] = await Promise.all([
  provider.getNodeInfo(),
  provider.getStorageProfile(),
]);
console.log({
  height: node.blockHeight ?? node.block_height,
  pending: node.txPoolSize ?? "unknown",
  uptimeSeconds: node.uptime ?? "unknown",
  mining: node.isMining ?? "unknown",
  baseFee: node.baseFee ?? "unknown",
  storageProfile: storageProfile ?? "unknown",
});
```

**Network and chain statistics**

Use `getNetworkStats()` for the connected node's peer count. In
`getChainStats()`, `totalTransactions` and `gasUsedTotal` cover the canonical
chain from genesis through the current head. `avgBlockTime` averages the
most recent 10 block intervals, or fewer on a new chain.

Convert the hex gas total directly to a decimal string with `BigInt` to
preserve values above `Number.MAX_SAFE_INTEGER`.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const [network, chain] = await Promise.all([
  provider.getNetworkStats(),
  provider.getChainStats(),
]);
console.log({
  peers: network.peerCount ?? network.peer_count ?? "unknown",
  transactions: chain.totalTransactions ?? chain.total_transactions ?? "unknown",
  averageBlockSeconds: chain.avgBlockTime ?? chain.avg_block_time ?? "unknown",
  gasUsed: chain.gasUsedTotal == null ? "unknown" : BigInt(chain.gasUsedTotal).toString(),
});
```

**Current epoch**

This example targets unreleased node builds that implement `shell_getEpochInfo`.
It reports the epoch of the canonical head. The epoch in `consensusInfo()`
describes the next proposer slot, which can fall in a different epoch.
If the method is unavailable, `getEpochInfo()` propagates the RPC error.

`blocksInEpoch` is a zero-based offset. When `epochLength` is zero, epochs
are disabled and `blocksInEpoch` contains the head height instead.

<!-- typecheck -->
```typescript
import type { ShellEpochInfo } from "shell-sdk";
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const info: ShellEpochInfo = await provider.getEpochInfo();
console.log({
  epoch: info.epochLength === 0 ? null : info.currentEpoch,
  offset: info.epochLength === 0 ? null : info.blocksInEpoch,
  validators: info.activeValidators,
  averageBlockSeconds: info.currentBlockTime,
});
```

**Finality lag**

Finality lag counts the blocks between the node's current head and its last
finalized block. Both heights are hex strings. Use `BigInt` to subtract them
exactly and clamp the result to zero as the node does. If either height is
missing, use the numeric `finalityLag` only when it is a safe integer.
The example prints decimal strings and uses `null` for unavailable values.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const info = await provider.getFinalityInfo();
const head = info.currentHead == null ? null : BigInt(info.currentHead);
const finalized = info.lastFinalizedBlock == null ? null : BigInt(info.lastFinalizedBlock);
let lagBlocks = null;
if (head != null && finalized != null) {
  lagBlocks = (head > finalized ? head - finalized : 0n).toString();
} else if (Number.isSafeInteger(info.finalityLag)) {
  lagBlocks = String(info.finalityLag);
}
console.log({
  head: head?.toString() ?? null,
  finalized: finalized?.toString() ?? null,
  lagBlocks,
});
```

**Validator stake and weight**

Use `stakeDerivedWeights` to check whether the node derives validator
weights from stake. A validator's `stake` is a hex quantity. Convert it
with `BigInt` to preserve large amounts. Older nodes can omit either field.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const info = await provider.consensusInfo();
console.log({
  stakeDerivedWeights: info.stakeDerivedWeights ?? null,
  validators: info.validators?.map(({ address, stake }) => ({
    address,
    stake: stake == null ? null : BigInt(stake).toString(),
  })) ?? [],
});
```

**Validator status**

If the node includes an `address` in its response, `getValidatorStatus`
checks it against the requested address, ignoring hex letter case. A mismatch
rejects the lookup.

Use `isValidator` to check membership. The node can return a default weight
of 1 even for an address outside the validator set. Weight is a JSON number,
so check that JavaScript can represent it exactly. Stake is a hex quantity.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const address = "0x0000000000000000000000000000000000000000000000000000000000000001";
const status = await provider.getValidatorStatus(address);
console.log({
  isValidator: status.isValidator ?? status.is_validator ?? "unknown",
  weight: Number.isSafeInteger(status.weight) ? status.weight : "unknown",
  stake: status.stake == null ? "unknown" : BigInt(status.stake).toString(),
});
```

**Governance totals**

`getGovernanceInfo()` reports whether staking is enabled and returns the
total supply and total stake as hex quantities. Convert them with `BigInt`
to preserve the exact values. Older nodes can omit these fields.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const info = await provider.getGovernanceInfo();
console.log({
  stakingEnabled: info.stakingEnabled ?? "unknown",
  totalSupply: info.totalSupply == null ? "unknown" : BigInt(info.totalSupply).toString(),
  totalStaked: info.totalStaked == null ? "unknown" : BigInt(info.totalStaked).toString(),
});
```

**Transaction counts**

Use `pendingCount()` to check the local pool and `transactionCount()` to
count transactions already included on chain. The two calls can observe
different moments. Convert each hex string directly with `BigInt` to keep
counts above `Number.MAX_SAFE_INTEGER` exact.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider();
const [pending, included] = await Promise.all([
  provider.pendingCount(),
  provider.transactionCount(),
]);
console.log({
  pending: BigInt(pending).toString(),
  included: BigInt(included).toString(),
});
```

**Custom endpoint**

Replace the example URL with your node's HTTPS endpoint.

<!-- typecheck -->
```typescript
import { createShellProvider } from "shell-sdk/provider";

const provider = createShellProvider({ rpcHttpUrl: "https://rpc.shellchain.example" });
```

---

### Signer & Adapters

`import { … } from "shell-sdk/signer"`
`import { … } from "shell-sdk/adapters"`

#### `SignerAdapter` interface

Any object satisfying this interface can be plugged into `ShellSigner`:

```typescript
interface SignerAdapter {
  sign(message: Uint8Array): Promise<Uint8Array>;
  getPublicKey(): Uint8Array;
}
```

#### Concrete adapters

| Class | Algorithm | Key sizes |
|---|---|---|
| `MlDsa65Adapter` | ML-DSA-65 (FIPS 204); also used as Dilithium3 stand-in | pk: 1952 B, sk: 4032 B |
| `SlhDsaAdapter` | SLH-DSA-SHA2-256f (FIPS 205) | pk: 64 B, sk: 128 B |

Both adapters support generating a fresh key pair or loading an existing one.
These examples use temporary keys and print only public key lengths.

<!-- typecheck -->
```typescript
import { MlDsa65Adapter, generateMlDsa65KeyPair } from "shell-sdk/adapters";

const fresh = MlDsa65Adapter.generate();

// Use a separate key pair to demonstrate loading an existing key.
const pair = generateMlDsa65KeyPair();
const restored = MlDsa65Adapter.fromKeyPair(pair.publicKey, pair.secretKey);
console.log(fresh.getPublicKey().length, restored.getPublicKey().length); // 1952 1952
```

#### Key-pair generators

Each generator returns `{ publicKey, secretKey }`. The generators and the
corresponding adapters' `generate` methods use random seeds by default.
For deterministic generation, pass a `Uint8Array` seed of 32 bytes for
ML-DSA-65 or 96 bytes for SLH-DSA-SHA2-256f.

<!-- typecheck -->
```typescript
import { generateMlDsa65KeyPair, generateSlhDsaKeyPair } from "shell-sdk/adapters";

const mlDsa = generateMlDsa65KeyPair();
const slhDsa = generateSlhDsaKeyPair();
console.log(mlDsa.publicKey.length, slhDsa.publicKey.length); // 1952 64
```

#### `generateAdapter` / `adapterFromKeyPair`

<!-- typecheck -->
```typescript
import { generateAdapter, adapterFromKeyPair, generateSlhDsaKeyPair } from "shell-sdk/adapters";

const fresh = generateAdapter("MlDsa65");
const pair = generateSlhDsaKeyPair();
const restored = adapterFromKeyPair("SphincsSha2256f", pair.publicKey, pair.secretKey);
console.log(fresh.getPublicKey().length, restored.getPublicKey().length); // 1952 64
```

#### `ShellSigner` class

<!-- typecheck -->
```typescript
import { ShellSigner } from "shell-sdk/signer";
import { MlDsa65Adapter } from "shell-sdk/adapters";

const signer = new ShellSigner("MlDsa65", MlDsa65Adapter.generate());
// After an on-chain rotation, bind the replacement key to the original address:
// const rotated = new ShellSigner("MlDsa65", replacementAdapter, accountAddress);
```

| Member | Description |
|---|---|
| `algorithmId` | Numeric algorithm ID (`0`, `1`, or `2`) |
| `getPublicKey()` | Raw public key bytes |
| `getAddress()` | `0x…` 64-char hex Shell address |
| `sign(message)` | Sign an arbitrary byte message → signature bytes |
| `buildSignedTransaction(options)` | Sign `txHash` and assemble a `SignedShellTransaction` |

`buildSignedTransaction` options:

| Field | Type | Description |
|---|---|---|
| `tx` | `ShellTransactionRequest` | The unsigned transaction |
| `txHash?` | `Uint8Array` | Signing hash. Omit it to let the signer compute the transaction or AA bundle hash. |
| `includePublicKey?` | `boolean` | Embed `sender_pubkey` until the sender key is registered on-chain |

#### Helper functions

| Function | Description |
|---|---|
| `signatureTypeFromKeyType(keyType)` | Convert keystore `key_type` string to `SignatureTypeName` |
| `publicKeyFromHex(hex)` | Hex string → `Uint8Array` |
| `buildShellSignature(type, bytes)` | Build a `ShellSignature` object |

---

### Transaction builders

`import { … } from "shell-sdk/transactions"`

#### Constants

| Constant | Value |
|---|---|
| `DEFAULT_TX_TYPE` | `2` (EIP-1559) |
| `DEFAULT_TRANSFER_GAS_LIMIT` | `21_000` |
| `DEFAULT_SYSTEM_GAS_LIMIT` | `100_000` |
| `DEFAULT_MAX_FEE_PER_GAS` | `1_000_000_000` (1 Gwei) |
| `DEFAULT_MAX_PRIORITY_FEE_PER_GAS` | `100_000_000` (0.1 Gwei) |

#### `buildTransferTransaction`

The next four examples build unsigned requests offline. They use sample
nonces, a sample recipient and a sample code hash. Replace those values
before signing.

Build a type-2 SHELL transfer for 1.5 SHELL.

<!-- typecheck -->
```typescript
import { buildTransferTransaction } from "shell-sdk/transactions";
import { parseEther } from "viem";

const tx = buildTransferTransaction({
  chainId: 1337,
  nonce: 0,
  to: `0x${"11".repeat(32)}`,
  value: parseEther("1.5"),
});
```

#### `buildSystemTransaction`

Pass encoded calldata to build a request for the AccountManager system contract.

<!-- typecheck -->
```typescript
import { encodeClearValidationCodeCalldata } from "shell-sdk/system-contracts";
import { buildSystemTransaction } from "shell-sdk/transactions";

const tx = buildSystemTransaction({
  chainId: 1337,
  nonce: 1,
  data: encodeClearValidationCodeCalldata(),
});
```

#### `buildRotateKeyTransaction`

Pass the raw public key bytes of the replacement ML-DSA-65 key.

<!-- typecheck -->
```typescript
import { SIGNATURE_TYPE_IDS } from "shell-sdk/signer";
import { buildRotateKeyTransaction } from "shell-sdk/transactions";

export function buildRotation(newPublicKey: Uint8Array) {
  return buildRotateKeyTransaction({
    chainId: 1337,
    nonce: 2,
    publicKey: newPublicKey,
    algorithmId: SIGNATURE_TYPE_IDS.MlDsa65,
  });
}
```

#### `buildSetValidationCodeTransaction` / `buildClearValidationCodeTransaction`

<!-- typecheck -->
```typescript
import {
  buildSetValidationCodeTransaction,
  buildClearValidationCodeTransaction,
} from "shell-sdk/transactions";

const setTx = buildSetValidationCodeTransaction({
  chainId: 1337,
  nonce: 3,
  codeHash: `0x${"ab".repeat(32)}`, // bytes32 hash of custom validation contract
});

const clearTx = buildClearValidationCodeTransaction({ chainId: 1337, nonce: 4 });
```

#### `buildSignedTransaction`

If you already have an ML-DSA-65 signature for a transfer, assemble the
`SignedShellTransaction` with the same unsigned request and the corresponding
public key. To sign and assemble in one step, use `ShellSigner.buildSignedTransaction` instead.

<!-- typecheck -->
```typescript
import type { AddressLike, ShellTransactionRequest } from "shell-sdk";
import { buildSignedTransaction } from "shell-sdk/transactions";

export function assembleTransfer(
  from: AddressLike,
  tx: ShellTransactionRequest,
  signature: Uint8Array,
  senderPubkey: Uint8Array,
) {
  return buildSignedTransaction({ from, tx, signature, signatureType: "MlDsa65", senderPubkey });
}
```

#### `hashTransaction`

Compute the canonical shell-chain v0.27.5 signing hash as **BLAKE3** over the structured preimage:

`PQTX_SIGNING_V2\0(16B) || chain_id(8B BE) || nonce(8B BE) || to(32B|zero) || value(32B BE) || data || gas_limit(8B BE) || max_fee_per_gas(8B BE) || max_priority_fee_per_gas(8B BE) || rlp(access_list) || sig_type(1B) || tx_type(1B)`

For blob transactions (`tx_type === 3`), append `max_fee_per_blob_gas(8B BE)` and each 32-byte blob hash.

For a transfer built with `buildTransferTransaction`, pass the signer's signature
type to `hashTransaction`. You can also omit `txHash` and let the signer compute it.

<!-- typecheck -->
```typescript
import type { ShellSigner, ShellTransactionRequest } from "shell-sdk";
import { hashTransaction } from "shell-sdk/transactions";

export function signTransfer(signer: ShellSigner, tx: ShellTransactionRequest) {
  const txHash = hashTransaction(tx, signer.signatureType);
  return signer.buildSignedTransaction({ tx, txHash, includePublicKey: true });
}
```

---

### Contract development

Runtime helpers are available from `shell-sdk/contracts`; Node-only Solidity
compiler helpers are available from `shell-sdk/contracts/compiler`.

Use `contracts` in browser and Node apps. Use `contracts/compiler` only from
Node scripts. Compilation loads the optional `solc` peer on demand; install it
with `npm install solc@^0.8.30` before compiling. CLI help and artifact reads do
not require the compiler.

The TypeScript and CLI examples below both read `contracts/PqvmCounter.sol`
from your project root. The SDK repository includes this file, but the npm
package omits it. If you installed the SDK from npm, create a `contracts`
directory and save the raw [PqvmCounter.sol source](https://github.com/ShellDAO/shell-sdk/blob/v0.14.0-rc.3/contracts/PqvmCounter.sol)
there. Run the examples from the project root.

| Helper | Description |
|---|---|
| `compileSolidity(opts)` | Node-only Solidity compile helper that returns a normalized Shell artifact |
| `loadContractArtifact(path)` / `saveContractArtifact(path, artifact)` | Node-only artifact IO helpers |
| `buildDeployTransaction(opts)` | Build a Shell contract creation tx (`to: null`) |
| `deployContract(opts)` | Build, sign, broadcast, optionally wait, and validate the 32-byte contract address |
| `buildContractCallTransaction(opts)` | Build a Shell transaction targeting a deployed contract |
| `writeContract(opts)` | Build, sign, broadcast, and optionally wait for a state-changing call |
| `readContract(opts)` | Encode calldata, call `eth_call`, and decode the ABI result |
| `waitForTransactionReceipt(opts)` | Poll `eth_getTransactionReceipt` with timeout handling |
| `encodeFunctionData(opts)` / `decodeFunctionResult(opts)` | Stable SDK wrappers around viem ABI helpers |

Shell contract addresses are 32-byte Shell addresses. Contract source should
use Solidity's `address` keyword for account and owner fields; the Shell SDK
contract helpers encode and decode ABI `address` values as 32-byte Shell
addresses for this chain.

`compileSolidity` defaults to `optimizer: { enabled: true, runs: 200 }`.
Use `optimizer: { enabled: false }` to disable optimization. Passing
`optimizer: false` raises an error.

`waitForTransactionReceipt` returns the matching receipt even if the transaction
reverted. Check `receipt.status === "0x1"` before treating it as successful.
With `wait: true`, `deployContract` and `writeContract` check the status and
throw an error containing the transaction hash on revert.

Receipt polling defaults to `pollIntervalMs: 2000` and `timeoutMs: 120000`.
The SDK raises intervals below 100 ms to 100 ms. A timeout ends polling
and leaves the transaction outcome unknown. Check the original hash before
resubmitting.

<!-- typecheck -->
```typescript
import { readFile } from "node:fs/promises";
import { createShellProvider, decryptKeystore } from "shell-sdk";
import {
  deployContract,
  readContract,
  writeContract,
} from "shell-sdk/contracts";
import {
  compileSolidity,
} from "shell-sdk/contracts/compiler";

const rpcHttpUrl = process.env.SHELL_RPC_URL ?? "http://127.0.0.1:8545";
const chainId = Number(process.env.SHELL_CHAIN_ID ?? "1337");
const keystore = JSON.parse(await readFile(process.env.SHELL_KEYSTORE_PATH!, "utf8"));
const signer = await decryptKeystore(keystore, process.env.SHELL_KEYSTORE_PASSWORD!);
const provider = createShellProvider({ rpcHttpUrl });

const artifact = await compileSolidity({
  sources: [{ path: "contracts/PqvmCounter.sol" }],
  contractName: "PqvmCounter",
  outputPath: "artifacts/PqvmCounter.json",
});

const deployed = await deployContract({
  provider,
  signer,
  chainId,
  artifact,
  gasLimit: 1_500_000,
  wait: true,
});

await writeContract({
  provider,
  signer,
  chainId,
  address: deployed.contractAddress!,
  abi: artifact.abi,
  functionName: "setNumber",
  args: [7n],
  gasLimit: 120_000,
  wait: true,
});

const value = await readContract({
  provider,
  address: deployed.contractAddress!,
  abi: artifact.abi,
  functionName: "getNumber",
});

console.log({ contract: deployed.contractAddress, value });
```

The Node CLI uses the same public API. The `deploy`, `write` and `smoke`
commands require a keystore and its password. Set `SHELL_KEYSTORE_PASSWORD`
in your environment before running the example. The `--keystore` and
`--password` flags override the corresponding environment variables for
one command. Neither `compile` nor `read` requires a signer.

These commands explicitly select the local node even if `SHELL_RPC_URL` or
`SHELL_CHAIN_ID` is set. If you change networks, use the same `--rpc` endpoint
for all three calls and the same `--chain-id` for both `deploy` and `write`.

```bash
npx shell-sdk contract compile \
  --source contracts/PqvmCounter.sol \
  --contract PqvmCounter \
  --out artifacts/PqvmCounter.json

export SHELL_KEYSTORE_PATH=my-key.json
npx shell-sdk contract deploy \
  --artifact artifacts/PqvmCounter.json \
  --rpc http://127.0.0.1:8545 \
  --chain-id 1337

# Replace 0x... in both commands with the deployed contract address.
npx shell-sdk contract write \
  --artifact artifacts/PqvmCounter.json \
  --rpc http://127.0.0.1:8545 \
  --chain-id 1337 \
  --address 0x... \
  --function setNumber \
  --args '["7n"]'

npx shell-sdk contract read \
  --artifact artifacts/PqvmCounter.json \
  --rpc http://127.0.0.1:8545 \
  --address 0x... \
  --function getNumber
```

To run the same steps in one command, set both keystore environment variables
as above and use a funded local test account. This example sends two
transactions, one to deploy a **new** counter and one to set its value to 7.
It then calls `getNumber` on that counter.

```bash
npx shell-sdk contract smoke \
  --source contracts/PqvmCounter.sol \
  --contract PqvmCounter \
  --rpc http://127.0.0.1:8545 \
  --chain-id 1337 \
  --write setNumber --write-args '["7n"]' \
  --read getNumber
```

Check the exit status before parsing `smoke` output. A failed run can leave
partial output. On success, parse each line of standard output as a separate
JSON value. The example above prints four lines in order.

1. The compilation summary.
2. The write result, present only with `--write`.
3. The read result, present only with `--read`. For this counter, check that
   the parsed value is the string `"7"`. The CLI serializes bigints as decimal strings.
4. The final object with `ok: true` and the deployment result in `deploy`.
   The flag confirms that the requested steps completed. It does not compare
   the read result with an expected value.

The CLI defaults to 1,500,000 gas for deployment and 120,000 for a write.
With `smoke --write`, an explicit `--gas-limit` applies separately to each
transaction. To set different limits, run `contract deploy` and `contract write`
separately with their own `--gas-limit` values.

For `deploy` and `smoke`, `--args` supplies constructor arguments. In `smoke`,
pass function arguments separately with `--write-args` and `--read-args`.
The CLI checks that it can encode the constructor and requested calls before
writing the artifact. By default, `smoke` writes `.shell-sdk-smoke-artifact.json`
in the current directory. It can overwrite an existing file even if deployment
later fails. Use `--out` to choose another path.

CLI `--args` converts decimal strings ending in `n` to bigint at every level,
including arrays and named or positional tuples. For example,
`--args '[ ["9007199254740993n", "7n"] ]'` preserves both `uint256[]` elements;
signed integer arguments can use `"-7n"`. JSON numeric integers outside the safe
JavaScript range are rejected; use the string form to retain the exact value.
For overloads, pass the original signature, such as `--function 'set(uint256[])'`,
with the complete artifact ABI.

---

### System contracts

`import { … } from "shell-sdk/system-contracts"`

#### Addresses

| Export | Value |
|---|---|
| `validatorRegistryAddress` | `0x0000000000000000000000000000000000000000000000000000000000000001` |
| `accountManagerAddress`   | `0x0000000000000000000000000000000000000000000000000000000000000002` |

#### Function selectors

| Export | Selector for |
|---|---|
| `rotateKeySelector` | `rotateKey(bytes,uint8)` |
| `setValidationCodeSelector` | `setValidationCode(bytes32)` |
| `clearValidationCodeSelector` | `clearValidationCode()` |

#### Calldata encoders

Pass the new ML-DSA-65 public key as raw bytes and the validation contract's
32-byte code hash as a hex string. Each field below holds calldata for a
separate AccountManager call. Encoding happens offline.

<!-- typecheck -->
```typescript
import type { HexString } from "shell-sdk";
import { SIGNATURE_TYPE_IDS } from "shell-sdk/signer";
import {
  accountManagerAddress,
  encodeRotateKeyCalldata,
  encodeSetValidationCodeCalldata,
  encodeClearValidationCodeCalldata,
  isSystemContractAddress,
} from "shell-sdk/system-contracts";

export function encodeAccountCalls(newPublicKey: Uint8Array, codeHash: HexString) {
  return {
    rotateKey: encodeRotateKeyCalldata(newPublicKey, SIGNATURE_TYPE_IDS.MlDsa65),
    setValidationCode: encodeSetValidationCodeCalldata(codeHash),
    clearValidationCode: encodeClearValidationCodeCalldata(),
  };
}

isSystemContractAddress(accountManagerAddress); // true
```

---

### Keystore

`import { … } from "shell-sdk/keystore"`

Shell keystore files are JSON objects encrypted with **argon2id** (KDF) and **xchacha20-poly1305** (cipher). The `shell` CLI generates compatible files.

#### Keystore format

```jsonc
{
  "version": 1,
  "address": "0x…",
  "key_type": "mldsa65",
  "kdf": "argon2id",
  "kdf_params": { "m_cost": 65536, "t_cost": 3, "p_cost": 1, "salt": "hex…" },
  "cipher": "xchacha20-poly1305",
  "cipher_params": { "nonce": "hex…" },
  "ciphertext": "hex…",
  "public_key": "hex…"
}
```

Plaintext layout after decryption: `[secret_key_bytes][public_key_bytes]`.

#### API

| Function | Description |
|---|---|
| `parseEncryptedKey(input)` | Parse keystore JSON → `ParsedShellKeystore` (no decryption) |
| `validateEncryptedKeyAddress(input)` | Parse + verify `address` matches derived public-key address |
| `exportEncryptedKeyJson(input)` | Pretty-print keystore JSON string |
| `assertSignerMatchesKeystore(signer, keystore)` | Throw if signer algorithm or address doesn't match |
| `decryptKeystore(input, password)` | Full decryption → `Promise<ShellSigner>` |

**Examples:**

<!-- typecheck -->
```typescript
import { decryptKeystore, parseEncryptedKey } from "shell-sdk/keystore";
import { readFileSync } from "fs";

const json  = readFileSync("./my-key.json", "utf8");

// Inspect without decrypting
const parsed = parseEncryptedKey(json);
console.log(parsed.canonicalAddress); // 0x…
console.log(parsed.signatureType);    // "MlDsa65"

// Decrypt
const signer = await decryptKeystore(json, "my-passphrase");
console.log(signer.getAddress()); // 0x…
```

---

## End-to-end examples

### Key generation → address → transfer → submit

This example sends 0.5 SHELL on the local devnet. Set `SHELL_RECIPIENT` to the
intended recipient's address (`0x` followed by 64 hex digits). Pause after
step 1 to fund the printed sender address with devnet tokens before continuing.

<!-- typecheck -->
```typescript
import { isShellAddress } from "shell-sdk/address";
import { MlDsa65Adapter } from "shell-sdk/adapters";
import { createShellProvider, shellDevnet } from "shell-sdk/provider";
import { ShellSigner } from "shell-sdk/signer";
import { buildTransferTransaction, hashTransaction } from "shell-sdk/transactions";
import { parseEther } from "viem";

const to = process.env.SHELL_RECIPIENT;
if (!to || !isShellAddress(to)) {
  throw new Error("Set SHELL_RECIPIENT to 0x followed by 64 hex digits");
}

// 1. Generate keys
const adapter = MlDsa65Adapter.generate();
const signer  = new ShellSigner("MlDsa65", adapter);
const from    = signer.getAddress() as `0x${string}`; // 0x…

console.log("Address:", from);

// 2. Connect to devnet
const provider = createShellProvider(); // defaults to http://127.0.0.1:8545

// 3. Get current nonce
const nonce = await provider.client.getTransactionCount({ address: from });

// 4. Build the transaction
const tx = buildTransferTransaction({
  chainId: shellDevnet.id,
  nonce,
  to,
  value: parseEther("0.5"),
});

// 5. Compute the canonical BLAKE3 signing hash
const txHash = hashTransaction(tx, signer.signatureType);

// 6. Sign and build the complete signed transaction
//    includePublicKey=true is required for accounts that haven't been seen on-chain yet
const signed = await signer.buildSignedTransaction({
  tx,
  txHash: txHash,
  includePublicKey: true,
});

// 7. Broadcast
const hash = await provider.sendTransaction(signed);
console.log("Transaction hash:", hash);
```

### Load from keystore and send

This example sends 10 SHELL on the local devnet. Set `SHELL_RECIPIENT` to
the intended recipient's address and `PASSPHRASE` to the password for the
funded devnet account in `./key.json`.

<!-- typecheck -->
```typescript
import { isShellAddress } from "shell-sdk/address";
import { decryptKeystore } from "shell-sdk/keystore";
import { createShellProvider, shellDevnet } from "shell-sdk/provider";
import { buildTransferTransaction, hashTransaction } from "shell-sdk/transactions";
import { readFileSync } from "fs";
import { parseEther } from "viem";

const to = process.env.SHELL_RECIPIENT;
if (!to || !isShellAddress(to)) {
  throw new Error("Set SHELL_RECIPIENT to 0x followed by 64 hex digits");
}

const signer   = await decryptKeystore(readFileSync("./key.json", "utf8"), process.env.PASSPHRASE!);
const provider = createShellProvider();
const nonce    = await provider.client.getTransactionCount({ address: signer.getAddress() as `0x${string}` });

const tx = buildTransferTransaction({
  chainId: shellDevnet.id,
  nonce,
  to,
  value: parseEther("10"),
});

const txHash = hashTransaction(tx, signer.signatureType);
const signed = await signer.buildSignedTransaction({ tx, txHash });
const hash   = await provider.sendTransaction(signed);
console.log(hash);
```

---

### Testnet smart contract + PQVM full flow (source → compile → deploy → write → read)

The SDK includes an optional testnet end-to-end test for contract execution on PQVM. The
test uses the public `shell-sdk/contracts` and `shell-sdk/contracts/compiler`
APIs:

1. Compile `contracts/PqvmCounter.sol` with `solc`
2. Deploy contract with SDK signer + `shell_sendTransaction`
3. Execute state-changing calls (`setNumber`, `increment`)
4. Verify reads via `eth_call` (`getNumber`)

#### Environment

Run this test from the SDK repository root. The npm package omits the test
files and fixture scripts. The test deploys a contract and submits transactions
using the configured test account.

| Variable | Description |
|---|---|
| `SHELL_SDK_RPC_URL` | Testnet RPC URL |
| `SHELL_SDK_CHAIN_ID` *(optional)* | Chain ID for the selected RPC endpoint (defaults to `10`) |
| `SHELL_SDK_E2E_KEYSTORE_PATH` or `SHELL_SDK_E2E_KEYSTORE_JSON` | Funded test keystore |
| `SHELL_SDK_E2E_KEYSTORE_PASSWORD` | Keystore password |
| `SHELL_SDK_E2E_FAUCET_URL` *(optional)* | Faucet endpoint for low-balance top-up |

#### Run

Keep `SHELL_SDK_E2E_TESTNET` unset in your shell. Exporting it as `1` also
enables the testnet flow during ordinary `npm test` runs. The dedicated script
compiles the fixture and sets `SHELL_SDK_E2E_TESTNET=1` for its test process only.

```bash
npm ci
npm run test:e2e:testnet
```

#### Troubleshooting

- `missing keystore`: set `SHELL_SDK_E2E_KEYSTORE_PATH` or `SHELL_SDK_E2E_KEYSTORE_JSON`.
- `insufficient balance`: fund test account or set `SHELL_SDK_E2E_FAUCET_URL`.
- `rpc request failed`: verify RPC reachability and chain health.
- `deploy transaction failed` / `increment transaction failed`: check node logs and receipt status.

---

### Wallet extension background flow

This is the recommended shape for a Chrome extension background worker: keep the decrypted signer only in memory, fetch the latest nonce from RPC, and use the stable root entrypoint for the common path.

<!-- typecheck -->
```typescript
import {
  createShellProvider, buildTransferTransaction, hashTransaction,
  type ShellChainConfig, type ShellSigner,
} from "shell-sdk";

async function submitTransfer({ signer, to, value, chain }: {
  signer: ShellSigner;
  to: string;
  value: bigint;
  chain: ShellChainConfig;
}) {
  const provider = createShellProvider({ chain });
  const nonce = await provider.client.getTransactionCount({ address: signer.getAddress() as `0x${string}` });

  const tx = buildTransferTransaction({
    chainId: chain.id,
    nonce,
    to,
    value,
  });
  const txHash = hashTransaction(tx, signer.signatureType);
  const includePublicKey = await provider.getPqPubkey(signer.getAddress()) === null;
  const signed = await signer.buildSignedTransaction({ tx, txHash, includePublicKey });

  return provider.sendTransaction(signed);
}
```

### Minimal dApp flow

This example requests up to ten recent transactions on page zero.
`history.total` counts all matching transactions across pages, so it can
exceed `history.transactions.length` even on the first page.

Replace the sample address with the account you want to look up.
The provider defaults to a local node at `http://127.0.0.1:8545`.
Pass `{ rpcHttpUrl }` to `createShellProvider` to use another endpoint.
Delegate signing to an injected wallet or background bridge.

<!-- typecheck -->
```typescript
import { createShellProvider, normalizeShellAddress } from "shell-sdk";

const provider = createShellProvider();
const account = normalizeShellAddress("0x" + "9A3F".repeat(16));
const history = await provider.getTransactionsByAddress(account, { page: 0, limit: 10 });

console.log({ recent: history.transactions, total: history.total });
```

---

## Key rotation

Shell Chain accounts support **key rotation** — replacing the signing key without changing the account address. This is a critical security feature for post-quantum safety.

This example uses a disposable funded local account on chain `1337`. It generates
an in-memory replacement key and disposes it at the end. For an account you need
to retain, load a securely persisted replacement key and keep the original account
address alongside it before rotating. Use a node compatible with this SDK's
signing version and submit no concurrent transactions from the account.

<!-- typecheck -->
```typescript
import { readFile } from "node:fs/promises";
import { MlDsa65Adapter, ShellSigner, createShellProvider, decryptKeystore,
  buildRotateKeyTransaction, buildTransferTransaction } from "shell-sdk";
import { waitForTransactionReceipt } from "shell-sdk/contracts";

const password = process.env.SHELL_KEYSTORE_PASSWORD;
if (!password) throw new Error("Set SHELL_KEYSTORE_PASSWORD");
const provider = createShellProvider({ rpcHttpUrl: "http://127.0.0.1:8545" });
const currentSigner = await decryptKeystore(
  JSON.parse(await readFile(process.env.SHELL_KEYSTORE_PATH ?? "old-key.json", "utf8")),
  password,
);
const accountAddress = currentSigner.getAddress() as `0x${string}`;
const newAdapter = MlDsa65Adapter.generate();
const newSigner = new ShellSigner("MlDsa65", newAdapter, accountAddress);

try {
  const nonce = Number(BigInt(await provider.client.request({
    method: "eth_getTransactionCount", params: [accountAddress, "pending"],
  })));
  const tx = buildRotateKeyTransaction({
    chainId: 1337, nonce, publicKey: newAdapter.getPublicKey(),
    algorithmId: newSigner.algorithmId,
  });
  const signed = await currentSigner.buildSignedTransaction({ tx, includePublicKey: true });
  const hash = await provider.sendTransaction(signed);
  const receipt = await waitForTransactionReceipt({ provider, hash: hash as `0x${string}` });
  if (receipt.status !== "0x1") throw new Error(`Rotation failed: ${hash}`);

  // The new key signs for the same account, with its next nonce.
  const followup = buildTransferTransaction({
    chainId: 1337, nonce: nonce + 1, to: accountAddress, value: 0n,
  });
  const next = await newSigner.buildSignedTransaction({ tx: followup, includePublicKey: true });
  const nextHash = await provider.sendTransaction(next);
  const nextReceipt = await waitForTransactionReceipt({ provider, hash: nextHash as `0x${string}` });
  if (nextReceipt.status !== "0x1") throw new Error(`Follow-up failed: ${nextHash}`);
  console.log("Rotated account:", newSigner.getAddress(), "confirmed:", nextHash);
} finally {
  currentSigner.dispose();
  newSigner.dispose();
}
```

The optional third constructor argument is the existing account address. Omitting
it derives a fresh address from the replacement public key; that fresh address
does not inherit the original balance or nonce. Binding an address does not grant
authority: the node still checks the registered key. Wait for a successful rotation
receipt before using the new key, and include its public key in signed transactions.
If receipt waiting times out, check the same hash before retrying.

---

## Error handling

Use these message fragments for troubleshooting. The exact wording can vary
across SDK and dependency versions.

| Message fragment | Cause |
|---|---|
| `expected 32 address bytes, got N` | Wrong-length bytes passed to address helpers |
| `expected 0x + 64-char hex address` | `shellAddressToBytes` received an invalid address |
| `expected a 0x + 64-char hex address` | `normalizeShellAddress` received an invalid address |
| `unsupported key type: X` | Keystore `key_type` not recognised |
| `unsupported kdf: X` | Only `argon2id` is supported |
| `unsupported cipher: X` | Only `xchacha20-poly1305` is supported |
| `keystore address mismatch` | Declared address ≠ derived address in the keystore |
| `rpc request failed: 4XX/5XX` | HTTP-level RPC error |
| `[code] message` | JSON-RPC error returned by the node |

A wrong password can cause `decryptKeystore` to reject without the word
`mismatch`. Handle the rejection directly. This example preserves the original
error as `cause` for diagnostics. Show users only the outer message.

<!-- typecheck -->
```typescript
import { decryptKeystore } from "shell-sdk/keystore";

export async function unlockKeystore(json: string, password: string) {
  try {
    return await decryptKeystore(json, password);
  } catch (cause) {
    throw new Error("Could not open the keystore. Check the file and password.", { cause });
  }
}
```

---

## TypeScript types reference

Import `SignedShellTransaction`, `ShellTransactionRequest`, and `ShellSignature`
from `shell-sdk` in application code. The declarations below show their fields.
See [Types](#types) for the accepted signature names.

<!-- typecheck -->
```typescript
import type {
  AaBundle,
  AddressLike,
  HexString,
  ShellAccessListItem,
  SignatureTypeName,
} from "shell-sdk";

// Wire format sent to shell_sendTransaction
interface SignedShellTransaction {
  from: AddressLike;
  tx: ShellTransactionRequest;
  signature: ShellSignature;
  sender_pubkey?: number[] | null;
  aa_bundle?: AaBundle | null;  // Only for AA bundles (tx_type 0x7E)
}

interface ShellTransactionRequest {
  chain_id: number;
  nonce: number;
  to: AddressLike | null;
  value: string;           // hex-encoded bigint, e.g. "0xde0b6b3a7640000"
  data: HexString;
  gas_limit: number;
  max_fee_per_gas: number;
  max_priority_fee_per_gas: number;
  access_list?: ShellAccessListItem[] | null;
  tx_type?: number;
  max_fee_per_blob_gas?: number | null;
  blob_versioned_hashes?: HexString[] | null;
}

interface ShellSignature {
  sig_type: SignatureTypeName;
  data: number[];          // raw signature bytes as a JS number array
}
```

---

## Compatibility

| Requirement | Version |
|---|---|
| Node.js | ≥ 20.19.0 |
| TypeScript | ≥ 5.0 recommended |
| Module format | ESM only (`"type": "module"`) |
| Browser | Any modern browser with WebCrypto; bundler required (Vite/webpack/esbuild) |

**Key dependencies:**

| Package | Purpose |
|---|---|
| [`viem`](https://viem.sh) | Ethereum JSON-RPC client, ABI encoding |
| [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) | ML-DSA-65 and SLH-DSA-SHA2-256f |
| [`@noble/hashes`](https://github.com/paulmillr/noble-hashes) | BLAKE3 |
| [`@noble/ciphers`](https://github.com/paulmillr/noble-ciphers) | xchacha20-poly1305 |
| [`hash-wasm`](https://github.com/nicowillis/hash-wasm) | argon2id (WASM) |

---

## Release checklist

Before publishing a `shell-sdk` release candidate:

1. Run `npm test` and `npm run typecheck`.
2. Confirm the stable root surface still excludes low-level helpers such as `hexBytes` and internal signer maps.
3. Verify Browser + Node integration tests both cover signer, keystore, and provider RPC flows.
4. Review README examples against the current public exports (`shell-sdk`, `shell-sdk/signer`, `shell-sdk/transactions`).
5. Check `package.json` `exports`, `files`, `version`, and repository metadata.
6. Build once from a clean tree and smoke-import the package root plus subpaths from `dist/`.
   Run `npm run test:package` to pack and check the build in a temporary consumer.
   To check an existing archive without repacking, run
   `npm run test:package -- ./sdk.tgz` or `npm run test:package -- file:./sdk.tgz`
   from the directory containing the archive and the SDK package manifest.
   Relative paths and `file:` URLs also work with `.tar.gz` and `.tar` archives.
   Check one archive per invocation. Quote paths that contain spaces.
7. Test the packed package against the intended node signing format. Record the
   exact node revision and network; a source version string alone is insufficient.
8. Publish from a Git tag exactly matching `v` plus the package version. The
   Publish workflow also requires this tag for manual dispatch, checks the
   lockfile version, and selects `next` for prereleases or `latest` for stable
   releases. Merging a release-preparation PR does not publish a package.
9. Configure the npm package's **Trusted Publisher** for GitHub Actions with
   organization `ShellDAO`, repository `shell-sdk`, workflow filename
   `publish.yml`, no environment name, and permission to publish directly.
   The workflow uses OIDC; it does not require an npm token secret. A registry
   `E404` during publication can indicate a missing or mismatched publisher.
10. The workflow packs once, installs that archive in an isolated consumer,
    checks all public entry points, declarations and CLI, and publishes the
    same archive. After publication it installs the exact registry version
    again. For a manual retry, select the matching version tag in **Run workflow**.

---

## Chain reference

| Parameter | Value |
|---|---|
| Chain ID | `1337` |
| Network name | Shell Devnet |
| Native currency | SHELL (18 decimals) |
| HTTP RPC | `http://127.0.0.1:8545` |
| WebSocket RPC | `ws://127.0.0.1:8546` |
| Address format | `0x` + 64 lowercase hex chars (32-byte BLAKE3 hash of `algo_id ‖ pubkey`) |
| Default tx type | 2 (EIP-1559) |
| Default gas limit (transfer) | 21 000 |
| Default gas limit (system) | 100 000 |
| Default max fee per gas | 1 Gwei |

For full chain documentation, validator setup, and the Shell CLI reference, see the project wiki or official docs site.

### Contract-paymaster validation gas (unreleased source builds)

Pass the bundle's `paymaster` and `sender` addresses, canonical RLP inner-call
list (`inner_calls_data`), and policy context (`paymaster_context`). Use the
actual outer `gas_limit` and `max_fee_per_gas` in hex. For example, 300,000 gas
at 7 wei per gas corresponds to `"0x493e0"` and `"0x7"`.

<!-- typecheck -->
```typescript
import type { ShellEstimatePaymasterGasRequest, ShellProvider } from "shell-sdk";

export async function showPaymasterGas(
  provider: ShellProvider,
  request: ShellEstimatePaymasterGasRequest,
) {
  const estimate = await provider.estimatePaymasterGas(request);
  if (estimate.simulation_status === "cap_only") {
    console.log("Validation gas cap", estimate.paymaster_gas_cap);
    return;
  }
  console.log("Validation gas", estimate.validation_gas);
  console.log("Max gas cost", estimate.max_gas_cost);
}
```

Updated node source executes the admission STATICCALL and returns measured gas
including intrinsic and wrapper costs. Failed policies reject the RPC request;
state is never committed. Existing public binaries and requests without
`gas_limit` return `cap_only`, with no measured gas. This SDK type addition is
also unreleased. Simulation does not validate the complete bundle, signatures,
nonce or funding and does not guarantee sponsorship at a later state or height.

### Experimental PQABI compiler target

In the development version, `compileSolidity({ ...options, target: "pqvm" })`
(or `shell-sdk contract compile ... --pqvm`) compiles Solidity `address` values
as full 32-byte ABI and storage words while retaining the original ABI types
and function selectors. The default target remains `evm`. Recompile contracts
for this target; its storage layout differs from a previously deployed contract
that packed 20-byte addresses. Do not replace bytecode in an existing account.

This initial target supports address values, comparisons, arrays, mappings,
storage and memory struct fields (including nested structs), events, explicit custom-error reverts and `require(bool, CustomError(...))`
(with Solidity 0.8.26 or newer). Event signature topics and
custom-error selectors retain their original `address` type signatures, with
full-word indexed topics, event data and error arguments. Integer
`type(T).min` and `type(T).max` preserve Solidity limits for every signed and
unsigned integer width, including the `int` and `uint` aliases.

Address and integer overloads retain their original Solidity type resolution,
ABI and selectors, including internal calls between overloaded functions.
Backend names also remain distinct when source declarations occupy every
short name; longer names preserve event/error signature recovery:

```solidity
pragma solidity ^0.8.35;
contract Overloads {
    function echo(address value) public pure returns (address) { return value; }
    function echo(uint256 value) public pure returns (uint256) { return value + 1; }
    function pick(address value) external pure returns (address) { return echo(value); }
    function pick(uint256 value) external pure returns (uint256) { return echo(value); }
}
```

Compile this unchanged source with `target: "pqvm"` to retain a full-word address
result alongside the integer result. Invalid or ambiguous original Solidity
still fails its original type check. This support is in the unreleased compiler
source; matching public package delivery remains pending.

For overloaded contract calls, pass the original canonical signature in
`functionName`, such as `"echo(address)"` or `"echo(uint256)"`. Encoding,
transaction building, reading, writing and result decoding all select the same
original ABI declaration. Bare names with ambiguous parameter counts reject;
reads with a unique parameter count retain the selected declaration for decoding.
This helper support is in the unreleased source.

<!-- typecheck -->
```typescript
import { encodeFunctionData, decodeFunctionResult } from "shell-sdk";
import { parseAbi } from "viem";

const abi = parseAbi([
  "function echo(address value) pure returns (address)",
  "function echo(uint256 value) pure returns (uint256)",
]);
const value = `0x${"34".repeat(12)}${"12".repeat(20)}` as const;
const data = encodeFunctionData({ abi, functionName: "echo(address)", args: [value] });
// Decode a full-word address result using the same selected declaration.
const decoded = decodeFunctionResult({ abi, functionName: "echo(address)", data: value });
```

The isolated helper RPC regression creates its own genesis, temporary account,
node database and loopback port. After installing SDK dependencies, use a
compatible node source build with RocksDB and libp2p support. In the shell-chain
checkout, build it with `cargo build -p shell-cli --features libp2p`; then run
these commands in the SDK checkout:

```bash
npm run build
SHELL_NODE_BIN=/path/to/shell-node node --test --test-name-pattern='canonical overload real RPC' tests/contracts.test.mjs
```

It checks the original scalar overloads and inherited, internal, free-function
and array compositions through genuinely signed ML-DSA-65 and Dilithium3
ordinary writes, root-signed AA batches and actual CLI compile/write/read
commands using fresh encrypted keystores. CLI cases verify nested bigint arguments
and 32-byte address values. AA cases reject tampered inner
calldata, corrupt signatures and a mismatched algorithm identifier, and verify
that a later failing call rolls back earlier writes in the same batch while the
outer fee and nonce still apply. The original ABI is retained, and fixed
selectors and manually encoded words check SDK calldata. Assertions cover mined receipts and state,
zero/MAX/truncated-input rollback, empty-array rejection, independent fee and
nonce accounting, historical queries, P2P follower import, offline follower
catch-up, and crash recovery with a new write after restart.
It waits for finality before testing receipt identity across validator restart,
since startup may rewind and requeue an unfinalized suffix.
It generates a temporary
validator keystore and account, uses one-second isolated dev blocks, and removes
its own runtime after success. Failed runtimes are retained for diagnosis.
Genesis predeployment is used; native CREATE and public package acceptance
remain separate.

The unreleased `native-address-context-v1` profile supports `msg.sender`,
`tx.origin`, `block.coinbase` and `address(this)` as full words. Set
`nativeAddressContextHeight` to the node's immutable activation height.

This Node.js example compiles the contract from a string. Install the optional
compiler with `npm install solc@^0.8.30` first.

<!-- typecheck -->
```typescript
import { compileSolidity } from "shell-sdk/contracts/compiler";

const content = `
  pragma solidity ^0.8.20;
  contract Context {
    function sender() external view returns (address) {
      return msg.sender;
    }
  }
`;

const artifact = await compileSolidity({
  sources: [{ path: "Context.sol", content }],
  contractName: "Context",
  target: "pqvm",
  nativeAddressContextHeight: 2,
});
```

The CLI equivalent is `--pqvm --native-address-context-height 2`.
The example height applies only to an isolated chain configured with activation
at block 2. Each generated context read reverts before that height. The compiler
cannot verify a remote node's schedule: the operator must match it explicitly.
Existing public node releases do not implement this profile. Omitting the option
keeps native context expressions rejected; setting it cannot activate a node.
With the same explicit profile, address variables also support `.balance`,
`.codehash` and `.code` against their complete 32-byte target. These reads return
zero balance, zero hash and empty bytes for nonexistent accounts. Context
receivers also support these reads, including `address(this).balance` and
`msg.sender.codehash`. Function-result, array and struct receivers still require
further compiler support.
This is source support for development validation, pending the complete node
profile and release.

With the explicit profile, low-level `target.call(data)` and
`target.call{value: amount}(data)`, `target.staticcall(data)` and
`target.delegatecall(data)` also preserve the full target and return
`(bool, bytes)`, including revert data. Static calls prohibit state writes;
delegate calls use the calling contract storage and original caller/value.
Receivers can be address variables or the context expressions `msg.sender`,
`tx.origin`, `block.coinbase` and `address(this)`, or a direct internal function
call that returns an address and takes identifier or literal arguments. That
receiver is evaluated once.
This initial form requires a
bytes variable and a simple value variable or literal; call gas options,
other receiver expressions remain unsupported.

Typed `I(target).echo(value)` calls also preserve the original selector and
complete address when the external function takes one nonpayable `address` or
`uint256` and
returns one nonpayable `address`, `bytes32` or `uint256`. The target can be an address variable or a typed address field of a storage
or memory struct, including nested fields such as `I(entries[id].owner)`.
The receiver expression is evaluated once, including any mapping index function. The
argument can be an identifier, literal, typed struct field, or integer `type(T).min` / `type(T).max`
expression, such as `IOwner(target).ownerOf(type(uint256).max)` or
`IBalance(entries[id].token).balanceOf(entries[id].beneficiary)`. Struct field
arguments are evaluated once and retain the complete native address or integer word.
View and pure declarations use STATICCALL;
pure callers of pure interfaces retain their original public ABI. The backend
uses view annotations for these calls after checking the original source's
purity, since the native STATICCALL helper requires view. Other declarations use
CALL. Callee revert data propagates, and an absent or
short return value reverts. Call options, named arguments, try/catch, contract
variables and other ABI shapes still require further compiler support. This
form requires the same unreleased profile and explicit activation option.

Numeric results use the same form, for example:

```solidity
interface IBalance {
    function balanceOf(address owner) external view returns (uint256);
}
contract BalanceReader {
    function lookup(address token, address owner) external view returns (uint256) {
        return IBalance(token).balanceOf(owner);
    }
}
```

The token and owner retain their full native address; the returned balance is
decoded as a 256-bit integer. This source support requires the same unreleased
profile and does not establish support for other token operations.

For a full-width owner returned as `bytes32`, the same typed call form applies:

```solidity
interface IOwner {
    function ownerOf(uint256 tokenId) external view returns (bytes32);
}
contract Reader {
    function lookup(address target, uint256 tokenId) external view returns (bytes32) {
        return IOwner(target).ownerOf(tokenId);
    }
}
```

Compile with `target: "pqvm"` and `nativeAddressContextHeight` matching the
activated development node profile. This opt-in support is available in source;
it does not imply that the public package or testnet has activated the profile.

Other external calls, other member operations,
payable addresses, function types and inline assembly
require further support and fail compilation when an address-bearing source
uses them. This target does not yet fulfill the complete native-address
execution surface described in the whitepaper.

Run the isolated real-VM acceptance without submitting a transaction:

```bash
npm run build
SHELL_PQABI_RPC_URL=http://127.0.0.1:8545 node --test tests/pqabi.compiler.test.mjs tests/pqabi.events.test.mjs
```

The probe deploys a child contract inside `eth_call`, checks constructor storage,
full-width echo, a storage update and malformed-write rollback with original
selectors. The event/error probe also checks full-width revert data, rollback
and user constants equal to lowered signature values. Simulated state is discarded; restart and persistent-node acceptance
remain separate checks.

The self-contained derived-overload regression starts its own temporary memory
node and generates a fresh test authority. In the shell-chain checkout, build
`cargo build -p shell-cli --no-default-features`; then run in the SDK checkout:

```bash
npm run build
SHELL_NODE_BIN=/path/to/shell-node node --test --test-name-pattern='PQABI (derived|crowded) overload real VM' tests/pqabi.compiler.test.mjs
```

It runs the unchanged inherited, internal, free-function and array overload
sources through their original selectors, and repeats the dispatch checks with
all single-character names and several fallback names occupied. Native compilation preserves distinct
full-word address results and integer arithmetic; the default EVM control refuses
wide addresses. It checks SDK encoding and result decoding against independent
ABI words, malformed and unknown calls, overflow panic `0x11`, and empty-array
panic `0x32`. The live head and root stay unchanged. This is readonly source
acceptance; signed stateful execution, persistence and public package delivery
for these forms remain separate. Successful temporary runtimes are removed
after the child exits; failures retain their runtime for diagnosis.
