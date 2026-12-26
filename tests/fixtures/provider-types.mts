import {
  createShellProvider,
  shellDevnet,
  type HexString,
  type ShellNodeInfo,
  type ShellChainConfig,
  type ShellPublicClient,
  type ShellTxByAddressV2Item,
  type ShellTxByAddressV2Page,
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

const hash = `0x${'55'.repeat(32)}` as const;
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
