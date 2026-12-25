import {
  createShellProvider,
  shellDevnet,
  type ShellNodeInfo,
  type ShellChainConfig,
  type ShellPublicClient,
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
