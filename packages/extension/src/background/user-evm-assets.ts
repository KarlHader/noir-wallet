import type { EvmNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  detectedEvmAssetToDefinition,
  userEvmAssetToDefinition,
  type DetectedEvmAssetRecord,
  type UserEvmAssetRecord
} from '@/core/chains/user-assets'
import {
  ChromeDetectedEvmAssetCatalogRepository,
  ChromeUserEvmAssetCatalogRepository,
  DetectedEvmAssetCoordinator,
  EvmTokenDiscoveryClient,
  UserEvmAssetCoordinator,
  createConfiguredEvmRpcClient
} from '@/infrastructure/chains/evm'
import { EvmTokenDiscoverySchedule } from '@/infrastructure/chains/evm/evm-token-discovery-schedule'
import { ChromeTokenVisibilityRepository } from '@/infrastructure/portfolio/chrome-token-visibility'
import { getCachedBackgroundRheaSwapTokens } from './rhea-swap'
import { resolveSwapTokenAssetIds } from '@/core/services/intents-managed-assets'
import type { AssetPriceStore } from '@/store/price/background'

const tokenDiscoverySchedule = new EvmTokenDiscoverySchedule(DEFAULT_NETWORK)

interface BackgroundUserEvmAssetRuntime {
  readonly coordinator: UserEvmAssetCoordinator
  readonly detectedCoordinator: DetectedEvmAssetCoordinator
  readonly visibility: ChromeTokenVisibilityRepository
  readonly records: readonly UserEvmAssetRecord[]
  readonly detectedRecords: readonly DetectedEvmAssetRecord[]
  readonly definitions: readonly AssetDefinitionInput[]
  readonly catalogStatus: 'ready' | 'error'
}

export async function createBackgroundUserEvmAssetRuntime(
  evmNetworks: readonly EvmNetworkConfig[],
  customEvmNetworks: readonly EvmNetworkConfig[],
  prices: Pick<AssetPriceStore, 'clearUserAssetPool' | 'getTokenIcon'>
): Promise<BackgroundUserEvmAssetRuntime> {
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
  const bundledAssets = createAssetRegistry(
    chains,
    getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks)
  )
  const repository = new ChromeUserEvmAssetCatalogRepository(DEFAULT_NETWORK, chains)
  const detectedRepository = new ChromeDetectedEvmAssetCatalogRepository(DEFAULT_NETWORK, chains)
  // Reads a token's own metadata, which says nothing about a transaction, so it stays direct:
  // its `eth_getCode` has the shape of a send's recipient check that the policy routes.
  const rpcByChainId = new Map<string, ReturnType<typeof createConfiguredEvmRpcClient>>(
    evmNetworks.map(network => [
      network.chainId,
      createConfiguredEvmRpcClient(DEFAULT_NETWORK, network, { direct: true })
    ])
  )
  const resolveRpc = (chainId: string) => {
    const rpc = rpcByChainId.get(chainId)
    if (!rpc) throw new Error('The selected EVM network is unavailable')
    return rpc
  }
  const coordinator = new UserEvmAssetCoordinator({
    chains,
    bundledAssets,
    repository,
    clearPoolMapping: assetId => prices.clearUserAssetPool(assetId),
    resolveIconUrl: async assetId =>
      (await detectedRepository.list().catch(() => [])).find(asset => asset.assetId === assetId)
        ?.metadata.iconUrl ?? (await prices.getTokenIcon(assetId)),
    resolveRpc
  })
  let swapTokens = getCachedBackgroundRheaSwapTokens()
  let swapAssetIds = resolveSwapTokenAssetIds(swapTokens, DEFAULT_NETWORK, evmNetworks)
  const detectedCoordinator = new DetectedEvmAssetCoordinator({
    chains,
    repository: detectedRepository,
    discovery: new EvmTokenDiscoveryClient({ chains }),
    schedule: tokenDiscoverySchedule,
    isExcluded: assetId => {
      if (bundledAssets.inspect(assetId)) return true
      if (DEFAULT_NETWORK !== 'mainnet') return false
      const current = getCachedBackgroundRheaSwapTokens()
      if (current !== swapTokens) {
        swapTokens = current
        swapAssetIds = resolveSwapTokenAssetIds(current, DEFAULT_NETWORK, evmNetworks)
      }
      return !swapAssetIds.has(assetId)
    },
    resolveIconUrl: assetId => prices.getTokenIcon(assetId),
    resolveRpc
  })
  let records: readonly UserEvmAssetRecord[] = Object.freeze([])
  let catalogStatus: BackgroundUserEvmAssetRuntime['catalogStatus'] = 'ready'
  let detectedRecords: readonly DetectedEvmAssetRecord[] = Object.freeze([])
  try {
    records = await coordinator.list()
  } catch {
    catalogStatus = 'error'
  }
  try {
    detectedRecords = await detectedCoordinator.list()
  } catch {
    catalogStatus = 'error'
  }
  if (catalogStatus === 'ready') {
    try {
      records = await coordinator.backfillIcons(
        records,
        new Map(
          detectedRecords.flatMap(record =>
            record.metadata.iconUrl ? [[record.assetId, record.metadata.iconUrl]] : []
          )
        )
      )
    } catch {
      catalogStatus = 'error'
    }
  }
  const manualAssetIds = new Set(records.map(record => record.assetId))
  detectedRecords = Object.freeze(
    detectedRecords.filter(
      record => !manualAssetIds.has(record.assetId) && !bundledAssets.inspect(record.assetId)
    )
  )
  return Object.freeze({
    coordinator,
    detectedCoordinator,
    visibility: new ChromeTokenVisibilityRepository(DEFAULT_NETWORK),
    records,
    detectedRecords,
    definitions: Object.freeze([
      ...records.map(userEvmAssetToDefinition),
      ...detectedRecords.map(detectedEvmAssetToDefinition)
    ]),
    catalogStatus
  })
}
