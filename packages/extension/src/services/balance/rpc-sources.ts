import type { EvmNetworkConfig } from '@/config/networks'
import type { ChainAccount } from '@/core/accounts/domain'
import { resolveKeyDomain } from '@/core/accounts/application'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import {
  supportsNearPrivateExecution,
  type NearPortfolioPrivateExecution
} from '@/core/chains/near'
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
import { ChromeDetectedNearAssetCatalogRepository } from '@/infrastructure/chains/near/near-detected-asset-catalog'
import type { NearSupplementalAssetRegistry } from '@/infrastructure/chains/near/near-supplemental-asset-registry'
import {
  createConfiguredSolanaRpcClient,
  readSolanaPortfolioSource,
  type ReadSolanaPortfolioSourceInput
} from '@/infrastructure/chains/solana'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { ChromeTokenVisibilityRepository } from '@/infrastructure/portfolio/chrome-token-visibility'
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

async function resolveNearPrivateExecution(
  storageRepository: IndexedDbStorageV2Repository,
  chainAccount: ChainAccount,
  readAddress: ((chainAccount: ChainAccount) => Promise<string | null>) | undefined
): Promise<
  | Readonly<{ kind: 'public-only' }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'ready'; execution: NearPortfolioPrivateExecution }>
> {
  try {
    const pointer = await storageRepository.getActivePointer()
    const snapshot = pointer ? await storageRepository.getSnapshot(pointer.generationId) : null
    if (!snapshot) return Object.freeze({ kind: 'unavailable' })
    const keyDomain = resolveKeyDomain(snapshot.keyDomains, chainAccount.scope.keyDomainId)
    const account = snapshot.accounts.find(
      item =>
        item.id === chainAccount.scope.accountId &&
        item.keyDomainId === chainAccount.scope.keyDomainId
    )
    if (!account) return Object.freeze({ kind: 'unavailable' })
    const walletSource =
      keyDomain.source.kind === 'private-key'
        ? Object.freeze({
            kind: 'private-key' as const,
            chainFamily: keyDomain.source.chainFamily,
            accountIndex: account.accountIndex
          })
        : Object.freeze({ kind: keyDomain.source.kind })
    if (!supportsNearPrivateExecution(walletSource)) return Object.freeze({ kind: 'public-only' })
    const address = await readAddress?.(chainAccount)
    if (!address || !/^[0-9a-f]{64}$/.test(address)) {
      return Object.freeze({ kind: 'unavailable' })
    }
    return Object.freeze({
      kind: 'ready',
      execution: Object.freeze({
        walletSource,
        accountIndex: account.accountIndex,
        address
      })
    })
  } catch {
    return Object.freeze({ kind: 'unavailable' })
  }
}

export function createNearBalanceSource(
  network: Network,
  settings?: ChainEndpointSettings,
  nearPortfolioOptions: Readonly<{
    detectedAssets?: readonly AssetDefinitionInput[]
    resolvePrivateExecutionAddress?: (chainAccount: ChainAccount) => Promise<string | null>
  }> = {}
) {
  const { chainId, rpcUrl } = resolveNearRuntimeNetworkConfig(network, settings)
  const rpc = createConfiguredNearRpcClient({ chainId, rpcUrl })
  const tokenInventory = createFastNearAccountTokenClient({ chainId })
  const storageRepository = new IndexedDbStorageV2Repository()
  return {
    chainId,
    readSource: async (input: Omit<ReadNearPortfolioSourceInput, 'rpc' | 'tokenInventory'>) => {
      const execution = await resolveNearPrivateExecution(
        storageRepository,
        input.chainAccount,
        nearPortfolioOptions.resolvePrivateExecutionAddress
      )
      if (execution.kind === 'unavailable') {
        return Object.freeze({
          chainAccount: input.chainAccount,
          status: 'error' as const,
          balances: Object.freeze([]),
          errorCode: 'unknown' as const
        })
      }
      const overrides = await new ChromeTokenVisibilityRepository(network)
        .readUserOverrides()
        .catch(() => ({
          visibleAssetIds: [] as readonly string[],
          hiddenAssetIds: [] as readonly string[]
        }))
      const detectedCatalog = new ChromeDetectedNearAssetCatalogRepository(network)
      return readNearPortfolioSource({
        ...input,
        rpc,
        tokenInventory,
        ...(execution.kind === 'ready' ? { privateExecution: execution.execution } : {}),
        userEnabledAssetIds: new Set(
          overrides.visibleAssetIds.filter(assetId =>
            assetId.startsWith(`${input.chainAccount.scope.chainId}/nep141:`)
          )
        ),
        onDetectedTokens: async tokens => {
          const assets = input.assets as NearSupplementalAssetRegistry
          assets.includeDiscovered(
            tokens.map(token =>
              Object.freeze({
                chainId: input.chainAccount.scope.chainId,
                namespace: 'nep141',
                reference: token.contractId,
                kind: 'token' as const,
                metadata: Object.freeze({
                  name: token.name,
                  symbol: token.symbol,
                  decimals: token.decimals,
                  ...(token.iconUrl ? { iconUrl: token.iconUrl } : {})
                }),
                source: 'discovered' as const,
                verification: 'unverified' as const
              })
            )
          )
          await detectedCatalog
            .save(
              tokens.map(token =>
                Object.freeze({
                  assetId: token.assetId,
                  chainId: input.chainAccount.scope.chainId,
                  contractId: token.contractId,
                  metadata: Object.freeze({
                    name: token.name,
                    symbol: token.symbol,
                    decimals: token.decimals,
                    ...(token.iconUrl ? { iconUrl: token.iconUrl } : {})
                  })
                })
              )
            )
            .catch(() => undefined)
        }
      })
    }
  }
}
