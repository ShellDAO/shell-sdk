import {
  createShellProvider,
  shellDevnet,
  type ShellChainConfig,
  type ShellPublicClient,
  type ShellWitnessRootResult,
} from 'shell-sdk';
import { createShellPublicClient, type ShellProvider } from 'shell-sdk/provider';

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
export const emptyBlock: BlockWitnesses = {
  blockHash, witnessRoot: null, witnessCount: 0, witnesses: [],
};
