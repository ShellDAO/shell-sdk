# Changelog

## [0.15.0-rc.0] — Unreleased

### Breaking TypeScript changes

- Align `ShellWitnessRootResult` with `shell_verifyWitnessRoot` in shell-chain
  0.27.14 (source `03a56c9df54c51dad9ed87c4243b20e61578872f`). Check
  `verified` instead of `match`. When it is `null`, read `reason`. Otherwise,
  read `expectedRoot` and `computedRoot` instead of `witness_root` and
  `bundle_root`. The node identifies the block by `blockHash`. The old
  `block` field had no corresponding value in this response.
  The SDK still passes the RPC response through unchanged.
- Check the result of `getBlockWitnesses` for `null` before reading its fields.
  An unknown block returns `null`. A known block without a stored bundle
  returns an object with an empty witness list when the store is available.
- Handle `null` as well as an omitted `witness_root` in `ShellWitnessBundle`.
  When the block header lacks a witness root, the node returns `null` for
  both `witness_root` and `witness_root_verified`. The type also exposes the
  header fields `state_root` and `timestamp`.

## [0.14.0-rc.3] — 2026-10-23

### Fixed

- Normalize PQ-HD recovery phrases and BIP-39 passphrases before seed derivation.
  Leading/trailing mnemonic whitespace and Unicode passphrases previously
  produced different accounts from the Rust node and the PQ-HD v1 specification.
  Canonical mnemonics with ASCII passphrases retain their existing addresses.
  Export `mnemonicToSeedLegacy` to recover addresses created with the previous
  SDK normalization; encrypted seeds and account keys require no migration.

## [0.14.0-rc.2] — Unreleased

### Compatibility and validation

- Load the optional Solidity compiler only when compilation is requested.
  A fresh SDK installation now supports CLI help and artifact loading without
  `solc`; compilation without that peer reports an installation instruction.
  Package checks exercise both EVM and PQABI compilation after installing it.

- Fix PQABI overload compilation when source declarations occupy all short
  backend names. Allocate longer private names without changing the original
  ABI or selectors, and preserve typed references, native-call rewrites,
  pure-call normalization and shifted event/error signature recovery.

- Fix CLI `--args` conversion for nested bigint arrays and named/positional
  tuples, including signed values. Previously `[["9007199254740993n"]]` failed
  before RPC while the scalar form encoded correctly. Reject unsafe numeric
  integers before signing or sending instead of accepting a rounded value.
  Verify real CLI compile/write/read, original scalar/array overloads and
  full-word state with fresh ML-DSA-65/Dilithium3 keystores, P2P import,
  history and finalized crash recovery against node source
  `e94038717a1522080ecf701edacbde21cf37b870`. Genesis predeployment is explicit;
  native CREATE and matching public package/profile acceptance remain separate.

- Extend the live overload entry to root-signed AA batches for both ML-DSA-65
  and Dilithium3 across canonical, inherited, internal, free-function and array
  forms. Verify tampered-data/signature/algorithm rejection, later-call atomic
  rollback, mined state and outer fees/nonces, live P2P import, historical reads,
  offline catch-up and finalized crash recovery followed by a new batch.
  Node source remains `e94038717a1522080ecf701edacbde21cf37b870`; genesis
  predeployment is explicit. Native CREATE and matching public package/profile acceptance remain separate.

- Verify inherited, internal, free-function and array overloads through their
  original selectors on a real isolated memory node, including full-word
  address/MAX versus integer results, SDK ABI codecs and exact rejection data.
  Also verify stateful compositions with original ABI selectors through real
  ML-DSA-65 and Dilithium3 SDK writes, two-element/empty arrays, mined failure
  rollback, fee/nonce and historical getters, independent P2P follower import,
  offline catch-up and finalized RocksDB crash recovery with continued writes.
  Checked against shell-chain source `e94038717a1522080ecf701edacbde21cf37b870`.
  These isolated dev cases use genesis predeployment; native CREATE and matching public package/profile acceptance remain open.

- Extend the canonical overload RPC regression through real ML-DSA mined writes,
  rollback, fee/nonce and history checks, P2P follower import, and RocksDB crash
  recovery with continued execution. Verified against shell-chain source
  `3b20ea9efd9a52aa24149d97a195b8cc673dea8c` using isolated one-second dev nodes;
  public package and native CREATE acceptance remain separate.

- Add optional outer `gas_limit` and measured response fields for contract-paymaster
  simulation. Verified real HTTP calls and RocksDB restart against shell-chain
  source `6f257d53281ffc4eae14a7edae4252383ebd4b17`; the older published
  v0.27.4 node still returns cap-only. No package release is implied.

- This candidate uses V2 transaction signing. The published `0.13.0` package
  uses V1 and cannot sign transactions for current V2 node source. V2 signatures
  are likewise not a replacement for clients of a V1 network.
- Verified the SDK implementation against shell-chain source revision
  `e5e759c68948e30ccff671bfe9cb7041f0bbec10`: Counter compilation, deployment,
  confirmed writes, state reads, and a rejected decrement at zero passed on a
  local development node. That source still declares Cargo version `0.27.4`;
  this verification does not refer to the older `v0.27.4` release tag or the
  public testnet. The coordinated V2 node release is tracked as `v0.27.5`.
- Candidate publication uses the opt-in npm `next` channel. Stable installations
  remain on their existing release until a coordinated stable release is ready.

### Release tooling

- Verify the packed package in an isolated consumer before publication, including
  all public entry points, type declarations and the installed CLI. Publish that
  same archive, then verify installation from the registry.
- Use OIDC trusted publishing without a placeholder registry token. Configure
  the matching GitHub publisher on npm before creating a release tag.
- The rc.1 tag did not publish to npm because registry authorization failed.

- Validate that the Git release tag, package version, and lockfile version agree
  before publishing. Manual publication must also select the matching tag.
- Select `next` for prerelease versions and `latest` for stable versions.

### Added

- Preserve address/integer overloads and their original ABI selectors in the
  experimental PQABI compiler, including typed internal calls. Original invalid
  or ambiguous Solidity still rejects before lowering. Source support only; no
  package release or native network activation is implied.

- Preserve typed struct fields used as interface-call arguments in the
  experimental PQABI compiler, including full native address arguments and
  integer words. Original selectors and single evaluation are retained; the
  explicit unreleased native context profile is required.

- Allow typed interface calls directly through address struct fields in the
  experimental PQABI compiler. Full-word targets, original selectors and
  STATICCALL behavior are retained; receiver expressions are evaluated once.
  This requires the explicit unreleased native context profile.

- Support typed storage and memory struct fields in the experimental PQABI
  compiler, including nested structures and fields named `max`. Original ABI
  types and selectors are retained. Full-word addresses use the target's
  expanded storage layout; recompilation is required.

- Preserve original event signature topics and custom-error selectors in the
  experimental PQABI compiler target. Named and anonymous events retain full
  address topics/data; explicit custom-error reverts encode all 32 address
  bytes and roll back preceding storage/log effects. Signature restoration
  uses typed source locations and leaves equal user constants unchanged.
  Custom errors inside `require` remain explicitly unsupported.

- Add an experimental opt-in `target: "pqvm"` / `--pqvm` compiler path for
  full-word `address` parameters, returns and storage with original function
  selectors. Read-only real-VM deployment, echo, storage updates and malformed
  write rollback passed against the public v0.27.3 node. An isolated v0.27.4
  release node retained stored address values after a RocksDB restart using a
  compatible V1 signer; this is not validation of the candidate V2 signer on
  that older release. Native call context, external calls and other remaining
  unsupported constructs fail explicitly; full native-address support and
  package publication remain incomplete.

- Added the `rpcApiKey` provider option for Bearer-authenticated HTTP RPC
  requests, including signer-backed validator governance methods.

### Breaking

- Updated transaction signing hashes to the shell-chain v0.27.5 V2 domain and
  canonical access-list commitment. Transactions signed with the previous
  domain are not compatible with the upgraded network.

### Fixed

- Select contract overloads by their original canonical signature across encoding,
  building, reading, writing and decoding. Preserve full 32-byte address ABI values,
  reject truly ambiguous names and bind read results to the selected argument count.
  This support is in the unreleased source; matching public package delivery is pending.

- Allow `ShellSigner` to retain an existing account address after key rotation,
  so transfers and AA batches use the new key without changing the sender.

- Validate raw RPC response IDs and JSON-RPC versions before accepting results
  or interpreting error codes for compatibility fallbacks.

- Preserve contract deployment and write inputs across asynchronous nonce lookup,
  signing and broadcast, including the original signer, provider and access list.
- Snapshot session authorization fields and transaction hashes before asynchronous
  signing so caller mutations cannot change the returned signed authorization.

- Enforce contract receipt wait deadlines while an RPC request is pending;
  ignore late completions and release wait timers after each request.

- Reject contract-helper receipts for a different transaction and validate
  requested transaction hashes before polling.
- Bound EIP-2930 access-list metadata to sender, session-key, and paymaster
  authorization hashes.

## [0.13.0] — 2026-07-12

### Added

- Added typed `encodeSetValidatorStake` and `proposeSetValidatorStake` provider
  wrappers with canonical RPC quantity encoding and input validation.
- Added the `stakeDerivedWeights` validator snapshot field exposed by
  shell-chain v0.27.x.

### Fixed

- Bound session-key root authorization hashes to the declared session signature
  algorithm, matching the chain-side session auth invariant.
- Accepted finality block tags and nullable terminal consensus epoch values
  returned by current nodes.

### Changed

- Updated compatibility guidance and provider coverage for shell-chain v0.27.x.

## [0.12.0] — 2026-07-07

### Added

- Added typed wrappers for shell-chain v0.25 node RPCs, including block
  lookup, validator/governance status, finality, consensus, witness, proof
  amendment, algorithm registry, pending-count, and dev/testnet balance helper
  methods.
- Exported the corresponding public result types from the package root.

### Fixed

- Encoded dev/testnet balance mutation values as canonical JSON-RPC quantities.
- Validated Shell addresses, block hashes, transaction hashes, block numbers,
  and validator weights before sending typed wrapper requests.
- Updated README compatibility notes for shell-chain v0.25.x.

## [0.11.1] — 2026-06-29

### Fixed

- Limited `getTransactionsByAddressV2` legacy fallback to older nodes that
  return `method not found`.
- Rejected ascending cursor history on legacy nodes instead of returning
  mislabeled descending data.
- Clamped receipt polling intervals below 100ms to avoid tight RPC loops.

## [0.11.0] — 2026-06-28

### Added

- Public `shell-sdk/contracts` runtime API for smart contract development:
  `buildDeployTransaction`, `deployContract`, `buildContractCallTransaction`,
  `writeContract`, `readContract`, `waitForTransactionReceipt`,
  `encodeFunctionData`, and `decodeFunctionResult`.
- Public `shell-sdk/contracts/compiler` Node-only API for Solidity artifacts:
  `compileSolidity`, `loadContractArtifact`, and `saveContractArtifact`.
- `shell-sdk` CLI with `contract compile`, `contract deploy`,
  `contract write`, `contract read`, and `contract smoke` commands backed by
  the public contract APIs.
- Contract API unit tests covering deployment shape, write calls, read calls,
  receipt timeout behavior, Shell 32-byte contract address validation, and
  Solidity compilation.

### Changed

- Testnet PQVM contract e2e now exercises the public contract APIs instead of
  duplicating compile/deploy/write/read plumbing in the test.
- `solc` is an optional dependency used only by the Node compiler subpath, so
  browser consumers can import runtime contract helpers without bundling the
  Solidity compiler.

## [0.10.0] — 2026-06-15

### Added

- PQ-HD wallet derivation helpers and canonical test vectors.
- Session-key authorization helpers and exports for AA session flows.
- Contract compile fixture support and PQVM contract integration fixtures.
- Additional public exports for `./session` and `./hdwallet`.

### Changed

- Aligns SDK public API and documentation with `shell-chain v0.24.x`.
- Keeps `v0.9.x` signing-hash compatibility while adding new PQ-HD/session
  functionality as a minor-version feature release.

## [0.9.2] — 2026-05-25

### Fixed
- Replace legacy `keccak256(RLP(tx))` signing helpers with the shell-chain v0.23.0 canonical BLAKE3 preimages for standard transactions and AA bundles.
- Add `hashPaymasterTransaction()` plus Rust-compatible hash vectors for AA paymaster flows.
- Add `ShellSigner.dispose()` / `withDecryptedKeystoreSigner()` and zero decrypted secret-key buffers after keystore decryption.

### Changed
- `ShellSigner.buildSignedTransaction()` now computes the correct signing hash automatically when `txHash` is omitted.

## [0.9.1] — 2026-05-25

### Changed
- Documentation: remove all residual `pq1`/Bech32m references from AGENTS.md,
  CHANGELOG, `examples/minimal-dapp/`, and test fixtures. Canonical address is
  `0x` + 64 lowercase hex throughout. (#19)
- Documentation: align README and `PQTx` comments with PQVM-native design. (#18)
- Documentation: add self-contained AGENTS.md SSoT for AI coding agents. (#16)

### Breaking (from 0.8.x — included in this release)
- Address encoding migrated to **32-byte BLAKE3** displayed as `0x` + 64-char
  lowercase hex. Bech32m (`pq1…`) is no longer supported on `shell-chain v0.23+`.
  - `isShellAddress(addr)` / `normalizeShellAddress(addr)` validate `0x` hex only.
  - Legacy `isPqAddress` / `normalizePqAddress` remain as `@deprecated` aliases.
  - Requires `shell-chain ≥ v0.23.0`.

## [0.8.2] — 2026-05-12

### Changed
- Compatibility release aligned with `shell-chain v0.22.2`.
- No public API changes; version bump ensures npm consumers receive the
  latest wire-format fixes shipped in `shell-chain v0.22.2` (STARK
  drain-frontier loop fix, contiguous-frontier reseed anchor).

## [0.8.1] — 2026-05-10

### Changed
- Version bump for the next coordinated ShellDAO release cut.

## [0.8.0] — 2026-05-06

### Added
- `ShellDecodedProofInput` type: structured proof amendment payload decoded
  from `starkReward` settlement transactions (requires `shell-chain v0.22+`).
  Fields: `layer`, `blockNumber`, `startBlock`, `endBlock`, `nSigs`,
  `compressedSize`, `originalSize`, `settlementTxHash`.
- `ShellRpcTransaction.decodedInput?: ShellDecodedProofInput | null` — filled
  by the node for `starkReward` system transactions; `null`/absent otherwise.
- `ShellDecodedProofInput` exported from the package root.

### Changed
- Aligned with `shell-chain v0.22.0` RPC surface.

## [0.7.1] — 2026-05-06

### Added
- Typed Shell RPC reward metadata for address-history and transaction-summary
  responses, including block gas rewards, STARK rewards, reward layers,
  source hashes, and compression accounting fields.

### Changed
- Preserve address-format compatibility from `0.7.0` while aligning the SDK type
  surface with `shell-chain v0.21.1`.

## [0.7.0] — 2026-04-30 ⚠️ BREAKING

### Breaking Changes — F-ADDRESS-CANONICALIZATION

This historical release changed the experimental address API. Current v0.23.0-compatible SDKs use canonical `0x` + 64 lowercase hex addresses only.

#### Removed
- Address helper exports were reshaped around the then-current experimental address API.
- Address normalisation behaviour changed in this historical release.
- Keystore `address` field emission changed with the experimental address API.
- `decryptKeystore()` rejects keystores with `0x` address fields (use `shell-node key migrate` first).

#### Added
- Address derivation helper for the then-current experimental address format.
- SK-only keystore format: `encryptKeystore` stores only the secret key in ciphertext (no pk concatenation), matching `shell-node key generate` output for full cross-language compatibility.
- Full cross-format compatibility: SDK keystores are now byte-for-byte compatible with Rust CLI keystores.

#### Updated
- All SDK test fixtures regenerated for the then-current address format.
- `SIGNATURE_TYPE_IDS.MlDsa65 = 1` (was incorrectly aliased to `0` in v0.6.x).
- ML-DSA-65 (FIPS 204) via `@noble/post-quantum` — real implementation, not a Dilithium3 alias.

### Migration Guide
```js
// Before (0.6.x)
import { hexAddress } from 'shell-sdk';
const addr = hexAddress(pubkey, sigType); // "0x..."

// After (0.7.0)
import { deriveShellAddressFromPublicKey } from 'shell-sdk';
const addr = deriveShellAddressFromPublicKey(pubkey, sigType); // "0x..."
```

For current v0.23.0-compatible keystores, use the canonical `0x` + 64 lowercase hex address field.

### Compatibility
- Requires the matching `shell-chain v0.21.0+` RPC surface for this historical release.
- Not backwards-compatible with SDK `0.6.x` address handling.

## [0.6.0] — 2026-04-27

### Added — ML-DSA-65 (FIPS 204) + Keystore SK-only format

#### Crypto (`keystore.ts`, `address.ts`)
- **`MlDsa65Adapter`**: real FIPS 204 ML-DSA-65 implementation via `@noble/post-quantum`.
- **`SIGNATURE_TYPE_IDS.MlDsa65 = 1`**: ML-DSA-65 is now a distinct algorithm (was aliased to Dilithium3=0).
- **SK-only keystore**: `encryptKeystore` stores only secret key bytes in ciphertext, matching `shell-node` CLI format. Cross-language compatible.
- **`decryptCliKeystore`** helper removed — standard `decryptKeystore` now handles CLI keystores.

#### Compatibility
- Fully cross-language compatible: Rust CLI keystores decryptable by SDK and vice versa.
- `shell-chain v0.20.0+` required for ML-DSA-65 transaction signing.

## [0.5.0] — 2026-04-26

### Added — AA Phase 2 (matches `shell-chain v0.19.0`)

#### Types (`types.ts`)
- **`SessionAuth`** interface: session PQ key authorization struct with `session_pubkey`, `session_algo`, `target?`, `value_cap`, `expiry_block`, `root_signature`, `session_signature`.
- **`GuardianConfig`** interface: on-chain guardian set descriptor.
- **`RecoveryProposal`** interface: active recovery proposal with votes and maturity block.
- **`AaBundle`** extended: added `paymaster_context?: number[] | null` (contract paymaster opaque bytes) and `session_auth?: SessionAuth | null` (session key authorization).
- Constants: `AA_MAX_PAYMASTER_CONTEXT = 256`, `AA_SESSION_KEY_GAS_SURCHARGE = 20_000`.

#### Transaction builders (`transactions.ts`)
- **`buildContractPaymasterTransaction`**: builds an AA batch tx with a contract paymaster (sets `paymaster_context`). Mutually exclusive with `paymaster_signature`.
- **`buildSessionKeyTransaction`**: builds an AA batch tx authorized by a session key (sets `session_auth`).
- **`hashBatchTransaction`**: updated signing hash to include `paymaster_context` as the 3rd RLP field in `bundleSigningFields`, matching `shell-chain` `AaBundle::encode_for_signing`.

#### System contract calldata (`system-contracts.ts`)
- **`setGuardiansSelector`** + **`encodeSetGuardiansCalldata`**: `setGuardians(address[],uint8,uint64)`.
- **`submitRecoverySelector`** + **`encodeSubmitRecoveryCalldata`**: `submitRecovery(address,bytes,uint8)`.
- **`executeRecoverySelector`** + **`encodeExecuteRecoveryCalldata`**: `executeRecovery(address)`.
- **`cancelRecoverySelector`** + **`encodeCancelRecoveryCalldata`**: `cancelRecovery(address)`.

### Compatibility
- Fully backwards-compatible with SDK `0.4.x` usage. All new fields are optional.
- New AA Phase 2 features require `shell-chain v0.19.0+`.

## [0.4.1] — 2026-04-25

### Changed
- `estimateBatch` JSDoc updated to reflect snake_case field names (`total_gas`, `inner_gas`) aligning with `shell-chain v0.18.1` wire format.

## [0.4.0] — 2026-05-16

### Added
- **Native AA batch transactions** (`tx_type = 0x7E`): `buildBatchTransaction`, `buildSponsoredTransaction`, `buildInnerTransfer`, `buildInnerCall`, `hashBatchTransaction` in `transactions.ts`.
  - `hashBatchTransaction` computes the `batch_signing_hash` (domain `0x42 || RLP(tx) || RLP(bundle)`), required for signing AA bundle txs.
- **AA types** (`types.ts`): `AaInnerCall`, `AaBundle`, `ShellBatchInnerCallRequest`, `ShellEstimateBatchRequest`, `ShellEstimateBatchResult`, `ShellBatchInnerGas`, `ShellPaymasterPolicy`, `ShellIsSponsoredResult`.
  - Constants: `AA_BUNDLE_TX_TYPE = 0x7e`, `AA_MAX_INNER_CALLS = 16`.
  - `SignedShellTransaction` now has optional `aa_bundle?: AaBundle` field.
- **AA provider methods** (`provider.ts`): `estimateBatch`, `getPaymasterPolicy`, `isSponsored`, `verifyWitnessRoot`.
- **ML-DSA-65 canonical naming** (`signer.ts`): `"ML-DSA-65"` is now the first-class `SignatureTypeName` (FIPS 204). `"Dilithium3"` and `"MlDsa65"` remain as compatibility aliases, all mapping to algorithm ID `0`.
  - `KEY_TYPE_TO_SIGNATURE_TYPE` now maps all ML-DSA-65 variants (including `"dilithium3"`) to `"ML-DSA-65"`.
- **New exports** (`index.ts`): `SIGNATURE_TYPE_IDS`, `KEY_TYPE_TO_SIGNATURE_TYPE`, all new AA builders and types.

### Changed
- `SIGNATURE_TYPE_IDS`: `"MlDsa65"` now maps to `0` (was `1`) — aligns with chain algorithm ID; no wire-format change.

### Compatibility
- Fully backwards-compatible with `shell-chain v0.17.0` and prior SDK `0.3.x` usage.
- AA fields (`aa_bundle`, new RPC methods) are only active on `shell-chain v0.18.0+`.

## [0.3.1] — 2026-04-23

### Changed
- Publish a patch release to carry forward the current `shell-chain v0.17.0` compatibility surface.
- Keep sdk and chain versioning independent: the SDK now advances to `0.3.1` while remaining aligned with the chain's `0.17.0` RPC and signature behavior.

## [0.3.0] — 2026-04-22

### Added
- **API freeze**: `ShellSigner`, `ShellProvider`, and `ShellWallet` are now stable public APIs.
- ML-DSA-65 cross-validation tests confirming wire compatibility with `pqcrypto-dilithium` v0.5 (pk=1952 B, sk=4032 B, sig=3309 B).
- `examples/minimal-dapp`: Node.js (`node-demo.mjs`) and browser (`browser-demo.html`) integration examples.
- JSDoc complete for all public-facing exports.
- `MlDsa65Adapter` round-trip sign+verify test.
- `getNodeInfo()`, `getWitness()`, and `getStorageProfile()` helpers for Shell-specific node capabilities.

### Changed
- `adapters.ts`: both `"Dilithium3"` and `"MlDsa65"` aliases now explicitly document ML-DSA-65 (FIPS 204) wire compatibility with the chain's Dilithium3 verifier.
- `hashTransaction()` canonical RLP field ordering aligned with `shell-chain` deserialiser.
- Package root export surface narrowed to stable application-facing APIs.
- NodeInfo example version string now reflects current node naming (`shell-node/0.17.0`) without tying the SDK package version to the chain version.

## 0.2.0-rc.1

- add Browser and Node integration tests for signer, keystore, and provider flows
- add Rust compatibility vectors for address derivation and transaction hashing
- fix `hashTransaction()` to match the Rust node's canonical RLP field ordering
- fix `hashTransaction()` to accept canonical recipient addresses
- narrow the package root export surface to stable application-facing APIs
- document extension background flow, minimal dApp usage, and release checklist
