import {
  createShellProvider,
  shellDevnet,
  type AddressLike,
  type HexString,
  type ShellBlockRangeBound,
  type ShellGovernanceInfo,
  type ShellNodeInfo,
  type ShellChainConfig,
  type ShellChainSnapshot,
  type ShellConsensusInfo,
  type ShellPublicClient,
  type ShellRpcBlock,
  type ShellRpcCapabilities,
  type ShellRpcReceipt,
  type ShellRpcReceiptLog,
  type ShellRpcTransaction,
  type ShellTransactionSummaryResult,
  type ShellTxByAddressPage,
  type ShellTxByAddressV2Item,
  type ShellTxByAddressV2Page,
  type ShellValidatorStatus,
} from 'shell-sdk';
import { createShellPublicClient, type ShellProvider } from 'shell-sdk/provider';

const legacy: ShellNodeInfo = {
  version: 'ShellChain/v0.18.0/rust', chain_id: '42', block_height: 12, peer_id: '', peer_count: 3,
};

export const current: ShellNodeInfo = {
  ...legacy, chainId: 42, blockHeight: 12, peerCount: 3,
  txPoolSize: 0, isMining: false, uptime: 90, baseFee: '0x3b9aca00',
};

export function readHeights(chain: ShellChainConfig = shellDevnet): Promise<bigint>[] {
  const client: ShellPublicClient = createShellPublicClient({ chain });
  const provider: ShellProvider = createShellProvider({ chain });
  return [client.getBlockNumber(), provider.client.getBlockNumber()];
}

export function readConsensusStake(info: ShellConsensusInfo) {
  const derived: boolean | undefined = info.stakeDerivedWeights;
  const stake: HexString | undefined = info.validators?.[0]?.stake;
  return { derived, stake };
}

readConsensusStake({ validators: [{ address: '0x01', weight: 1 }] });
readConsensusStake({ stakeDerivedWeights: false, validators: [{ address: '0x01', stake: '0x0' }] });
// @ts-expect-error The node encodes stake as a hex quantity.
readConsensusStake({ validators: [{ address: '0x01', stake: 0 }] });
// @ts-expect-error The node reports a boolean flag.
readConsensusStake({ stakeDerivedWeights: 'false' });

export function readValidatorStatus(status: ShellValidatorStatus) {
  const weight: number | undefined = status.weight;
  const stake: HexString | undefined = status.stake;
  return { weight, stake };
}

readValidatorStatus({ is_validator: true });
readValidatorStatus({ isValidator: false, weight: 1, stake: '0x0' });
// @ts-expect-error The node encodes weight as a JSON number.
readValidatorStatus({ weight: '0x1' });
// @ts-expect-error Stake is a hex quantity.
readValidatorStatus({ stake: 0 });

export function readGovernanceTotals(info: ShellGovernanceInfo) {
  const enabled: boolean | undefined = info.stakingEnabled;
  const supply: HexString | undefined = info.totalSupply;
  const staked: HexString | undefined = info.totalStaked;
  return { enabled, supply, staked };
}

readGovernanceTotals({ validatorCount: 1 });
readGovernanceTotals({ stakingEnabled: false, totalSupply: '0x20000000000001', totalStaked: '0x0' });
// @ts-expect-error The node returns a boolean, not a string.
readGovernanceTotals({ stakingEnabled: 'false' });
// @ts-expect-error Totals are hex quantities.
readGovernanceTotals({ totalStaked: 0 });

export function readBodyRetention(
  capabilities: Pick<ShellRpcCapabilities, 'storageProfile'>,
  snapshot: Pick<ShellChainSnapshot, 'storageProfile'>,
): number | undefined {
  return snapshot.storageProfile?.bodyRetention ?? capabilities.storageProfile?.bodyRetention;
}

readBodyRetention({}, {});
readBodyRetention({ storageProfile: null }, {});
readBodyRetention({}, { storageProfile: null });
// @ts-expect-error An embedded profile is a descriptor, not a profile name.
readBodyRetention({ storageProfile: 'archive' }, {});

export function readSnapshotHeights(snapshot: Pick<ShellChainSnapshot, 'head' | 'finalized'>) {
  const head: HexString | null | undefined = snapshot.head?.number;
  const finalized: HexString | null | undefined = snapshot.finalized?.number;
  return { head, finalized };
}

readSnapshotHeights({});
readSnapshotHeights({ head: null, finalized: null });
readSnapshotHeights({ head: { number: '0x2a' }, finalized: { number: '0x29' } });

const hash = `0x${'55'.repeat(32)}` as const;
export function readBlockRoots(block: ShellRpcBlock) {
  const stateRoot: HexString | null | undefined = block.stateRoot;
  const transactionsRoot: HexString | null | undefined = block.transactionsRoot;
  const receiptsRoot: HexString | null | undefined = block.receiptsRoot;
  return { stateRoot, transactionsRoot, receiptsRoot };
}

readBlockRoots({});
readBlockRoots({ stateRoot: hash, transactionsRoot: hash, receiptsRoot: hash });

export function readBlockCompatibilityFields(block: ShellRpcBlock) {
  const hexFields: (HexString | undefined)[] = [
    block.totalDifficulty, block.difficulty, block.nonce, block.mixHash,
    block.sha3Uncles, block.extraData, block.logsBloom,
    block.withdrawalsRoot, block.parentBeaconBlockRoot,
  ];
  const uncles: HexString[] | undefined = block.uncles;
  return { hexFields, uncles };
}

readBlockCompatibilityFields({});
readBlockCompatibilityFields({
  totalDifficulty: '0x1', difficulty: '0x1', nonce: '0x0000000000000000', mixHash: hash,
  sha3Uncles: hash, uncles: [], extraData: '0x', logsBloom: `0x${'00'.repeat(256)}`,
  withdrawalsRoot: hash, parentBeaconBlockRoot: hash,
});
// @ts-expect-error The node returns a list of hashes, even when it is empty.
readBlockCompatibilityFields({ uncles: hash });

export function readAccessList(tx: Pick<ShellRpcTransaction, 'accessList'>) {
  const entry = tx.accessList?.[0];
  const address: AddressLike | undefined = entry?.address;
  const keys: HexString[] | undefined = entry?.storageKeys;
  return { address, keys };
}

readAccessList({});
readAccessList({ accessList: [] });
readAccessList({ accessList: [{ address: hash, storageKeys: [hash] }] });
// @ts-expect-error RPC response entries use camelCase.
readAccessList({ accessList: [{ address: hash, storage_keys: [hash] }] });
// @ts-expect-error Storage keys are hex strings.
readAccessList({ accessList: [{ address: hash, storageKeys: [1] }] });

export function readTransactionBlobs(tx: Pick<ShellRpcTransaction, 'maxFeePerBlobGas' | 'blobVersionedHashes'>) {
  const fee: HexString | undefined = tx.maxFeePerBlobGas;
  const hashes: HexString[] | undefined = tx.blobVersionedHashes;
  return { fee, hashes };
}

readTransactionBlobs({});
readTransactionBlobs({ maxFeePerBlobGas: '0xffffffffffffffff', blobVersionedHashes: [hash] });
// @ts-expect-error RPC fees are hex quantities.
readTransactionBlobs({ maxFeePerBlobGas: 1 });
// @ts-expect-error Even a single versioned hash is returned in an array.
readTransactionBlobs({ blobVersionedHashes: hash });

export function readBlockBlobGas(block: ShellRpcBlock) {
  const used: HexString | undefined = block.blobGasUsed;
  const excess: HexString | undefined = block.excessBlobGas;
  return { used, excess };
}

readBlockBlobGas({});
readBlockBlobGas({ blobGasUsed: '0x0', excessBlobGas: '0x20000000000001' });

export function readBlockSizes(block: ShellRpcBlock) {
  const size: HexString | undefined = block.size;
  const proofBytes: number | undefined = block.sigAggregateProofSize;
  const proof: HexString | undefined = block.sigAggregateProof;
  return { size, proofBytes, proof };
}

readBlockSizes({});
readBlockSizes({ size: '0x400' });
readBlockSizes({ size: '0x400', sigAggregateProofSize: 128 });
readBlockSizes({ sigAggregateProofSize: 2, sigAggregateProof: '0xabcd' });
// @ts-expect-error The proof is hex data, not its numeric byte length.
readBlockSizes({ sigAggregateProof: 2 });

export function readBlockStorage(block: ShellRpcBlock) {
  const compressionLayer: number | undefined = block.compressionLayer;
  const pruningStatus: string | undefined = block.pruningStatus;
  return { compressionLayer, pruningStatus };
}

readBlockStorage({});
readBlockStorage({ compressionLayer: 0, pruningStatus: 'unpruned' });
readBlockStorage({ compressionLayer: 2, pruningStatus: 'pruned' });

export function readTransactionTime(result: ShellTransactionSummaryResult) {
  const timestamp: HexString | undefined = result.transaction?.timestamp;
  return timestamp ?? result.timestamp ?? null;
}

readTransactionTime({ transaction: null });
readTransactionTime({ transaction: { hash }, timestamp: '0x2a' });
readTransactionTime({ transaction: { hash, timestamp: '0x2a' } });

export function readHistoryRange(provider: ShellProvider, address: string) {
  const range: { fromBlock: ShellBlockRangeBound; toBlock: ShellBlockRangeBound } = {
    fromBlock: 0,
    toBlock: '0x2a',
  };
  return [
    provider.getTransactionsByAddress(address, range),
    provider.getTransactionsByAddressV2(address, range),
  ];
}

export function readLegacyTransaction(tx: ShellTxByAddressPage['transactions'][number]) {
  const hash: HexString = tx.hash;
  const timestamp: HexString | undefined = tx.timestamp;
  const gasPrice: HexString | undefined = tx.gasPrice;
  const input: HexString | undefined = tx.input;
  return { hash, timestamp, gasPrice, input };
}

readLegacyTransaction({ hash });
readLegacyTransaction({ hash, hasInput: false });
readLegacyTransaction({ hash, timestamp: '0x2a', gasPrice: '0x1', input: '0x' });

export const historyItems: ShellTxByAddressV2Page['items'] = [
  hash,
  { hash },
  { hash, timestamp: '0x2a', cursor: '0x000000000000002900000001' },
  { hash, timestamp: '0x2a', status: '0x1', gasUsed: '0x5208', logCount: 0 },
];

export function readHistoryItem(item: ShellTxByAddressV2Item) {
  if (typeof item === 'string') return item;
  const timestamp: HexString | undefined = item.timestamp;
  const cursor: string | undefined = item.cursor;
  const status: HexString | undefined = item.status;
  const gasUsed: HexString | undefined = item.gasUsed;
  const logCount: number | undefined = item.logCount;
  return { timestamp, cursor, status, gasUsed, logCount };
}

export function readReceiptLogs(receipt: ShellRpcReceipt): ShellRpcReceiptLog[] {
  return receipt.logs.map((log) => {
    const address: AddressLike = log.address;
    const topics: HexString[] = log.topics;
    const data: HexString = log.data;
    return { address, topics, data };
  });
}
