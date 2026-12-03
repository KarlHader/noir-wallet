import type { EvmNetworkConfig } from '@/config/networks'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { createConfiguredEvmRpcClient } from '@/infrastructure/chains/evm'
import { resolvePreferredEvmPortfolioRpc } from '@/infrastructure/chains/evm/evm-portfolio-batch'
import {
  createFastNearAccountTokenClient,
  createConfiguredNearRpcClient,
  readNearPortfolioSource,
  type ReadNearPortfolioSourceInput
} from '@/infrastructure/chains/near'
import {
  createConfiguredSolanaRpcClient,
  readSolanaPortfolioSource,
  type ReadSolanaPortfolioSourceInput
} from '@/infrastructure/chains/solana'
import type { Network } from '@/types'

export function createEvmBalanceRpc(network: Network, config: EvmNetworkConfig, chainId: string) {
  return {
    rpc: createConfiguredEvmRpcClient(network, config),
    resolvePreferredBalanceRpc: () => resolvePreferredEvmPortfolioRpc(network, chainId)
  }
}

export function createSolanaBalanceSource(network: Network, settings?: ChainEndpointSettings) {
  const { chainId, rpcUrl } = resolveSolanaRuntimeNetworkConfig(network, settings)
  const rpc = createConfiguredSolanaRpcClient({ chainId, rpcUrl })
  return {
    chainId,
    readSource: (input: Omit<ReadSolanaPortfolioSourceInput, 'rpc'>) =>
      readSolanaPortfolioSource({ ...input, rpc })
  }
}

export function createNearBalanceSource(network: Network, settings?: ChainEndpointSettings) {
  const { chainId, rpcUrl } = resolveNearRuntimeNetworkConfig(network, settings)
  const rpc = createConfiguredNearRpcClient({ chainId, rpcUrl })
  const tokenInventory = createFastNearAccountTokenClient({ chainId })
  return {
    chainId,
    readSource: (input: Omit<ReadNearPortfolioSourceInput, 'rpc' | 'tokenInventory'>) =>
      readNearPortfolioSource({ ...input, rpc, tokenInventory })
  }
}
