import {
  createShellProvider,
  shellDevnet,
  type ShellChainConfig,
  type ShellPublicClient,
} from 'shell-sdk';
import { createShellPublicClient, type ShellProvider } from 'shell-sdk/provider';

export function readHeights(chain: ShellChainConfig = shellDevnet): Promise<bigint>[] {
  const client: ShellPublicClient = createShellPublicClient({ chain });
  const provider: ShellProvider = createShellProvider({ chain });
  return [client.getBlockNumber(), provider.client.getBlockNumber()];
}
