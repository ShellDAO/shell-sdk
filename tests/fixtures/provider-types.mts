import {
  createShellProvider,
  shellDevnet,
  type ShellNodeInfo,
  type ShellChainConfig,
  type ShellPublicClient,
  type ShellWitnessRootResult,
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

const blockHash = `0x${'01'.repeat(32)}` as const;
const expectedRoot = `0x${'aa'.repeat(32)}` as const;
export const witnessResults: ShellWitnessRootResult[] = [
  { blockHash, verified: true, expectedRoot, computedRoot: expectedRoot },
  { blockHash, verified: false, expectedRoot, computedRoot: `0x${'bb'.repeat(32)}` },
  { blockHash, verified: null, reason: 'witness store not available on this node' },
  { blockHash: null, verified: null, reason: 'block not found' },
  // @ts-expect-error A mismatch must include both roots.
  { blockHash, verified: false, expectedRoot },
];

type BlockWitnesses = Awaited<ReturnType<ShellProvider['getBlockWitnesses']>>;
export const unknownBlock: BlockWitnesses = null;
export const unavailableStore: BlockWitnesses = {
  blockHash, witnessRoot: null, witnessCount: null, witnesses: null,
  error: 'witness store not available on this node',
};
export const emptyBlock: BlockWitnesses = {
  blockHash, witnessRoot: null, witnessCount: 0, witnesses: [],
};

type WitnessBundle = NonNullable<Awaited<ReturnType<ShellProvider['getWitness']>>>;
export const rootlessBundle: WitnessBundle = {
  block_hash: blockHash,
  block_number: 0,
  state_root: expectedRoot,
  timestamp: 0,
  witness_count: 0,
  witnesses: [],
  witness_root: null,
  witness_root_verified: null,
};
export const mismatchedBundle: WitnessBundle = {
  ...rootlessBundle, witness_root: expectedRoot, witness_root_verified: false,
};
