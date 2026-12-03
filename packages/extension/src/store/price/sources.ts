import Big from 'big.js'
import {
  getAssetPriceCacheStorageKey,
  resetAssetPriceCacheStorage,
  type ChromeAssetPriceCacheScope
} from './chrome-asset-price-cache-scope'
import { ChromeMarketHistoryCacheRepository } from './chrome-market-history-cache'
import { USER_ASSET_DEX_POOL_CACHE_STORAGE_KEY } from './chrome-user-asset-pool-cache'
import {
  getAssetMarketChangeSourceMappings,
  getAssetMarketHistorySourceMappings
} from '@/core/prices/asset-market-source-mappings'
import {
  getAssetPriceSourceMappings,
  getBundledMarketPriceFallback,
  type AssetPriceSourceMapping
} from '@/core/prices/asset-market-mappings'
import type { EvmNetworkConfig } from '@/config/networks'
import type { Network } from '@/types'
import { getUserAssetDexPoolDiscoveryPolicy } from '@/config/user-asset-market-policy'
import { getUserAssetOneClickPriceMappings } from '@/core/prices/user-asset-price-mappings'
import {
  createAssetRegistry,
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry,
  filterAssetDefinitionsForChains,
  getBundledInitialProductAssetDefinitions,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  ASSET_MARKET_CHANGE_SOURCE,
  ASSET_MARKET_CHANGE_SOURCES,
  ASSET_PRICE_QUOTE_SOURCES,
  ASSET_PRICE_SOURCE,
  type AssetPriceReadModel
} from '@/core/prices'
import { FourMemeAssetPriceService } from './four-meme-asset-price-service'
import type { FourMemeMarketClient } from './four-meme-market-client'
import { DexScreenerMarketChangeService } from './dex-screener-market-change-service'
import { parseMarketChangeCacheSnapshot, type MarketChangeReadModel } from './market-change-cache'
import { DefiLlamaMarketChangeService } from './defi-llama-market-change-service'
import { AssetMarketHistoryService } from './asset-market-history-service'
import {
  DexScreenerPoolDiscoveryService,
  type UserAssetDexPoolCacheRepository
} from './dex-screener-pool-discovery-service'
import {
  OneClickAssetPriceService,
  parseAssetPriceCacheSnapshot
} from './one-click-asset-price-service'
import { UserAssetDexPriceService } from './user-asset-dex-price-service'
import type { IntentsProtocolAssetPriceMapping } from '@/core/services/intents-wallet-assets'

const MAXIMUM_MARKET_PRICE_DIVERGENCE = new Big('0.05')
const PRICE_CACHE_KEYS = {
  asset: 'asset_price_cache_v1',
  marketChange: 'asset_market_change_cache_v1',
  defiLlama: 'defi_llama_market_change_cache_v1',
  userAssetMarket: 'user_asset_market_cache_v1',
  fourMemeToken: 'four_meme_price_cache_v1',
  fourMemeQuote: 'four_meme_quote_price_cache_v1',
  userAssetOneClick: 'user_asset_one_click_price_cache_v1'
} as const

export function mergeAssetMarketChanges(
  prices: AssetPriceReadModel,
  market: MarketChangeReadModel
): AssetPriceReadModel {
  const expectedAssetIds = [
    ...new Set([
      ...prices.quotes.map(quote => quote.assetId),
      ...prices.missingAssetIds,
      ...market.quotes.map(quote => quote.assetId),
      ...market.missingAssetIds
    ])
  ]
  const priceByAsset = new Map(prices.quotes.map(quote => [quote.assetId, quote]))
  const changes = new Map(market.quotes.map(quote => [quote.assetId, quote]))
  const quotes = expectedAssetIds.flatMap(assetId => {
    const quote = priceByAsset.get(assetId)
    const change = changes.get(assetId)
    if (!change) return quote ? [quote] : []
    const price = quote ? new Big(quote.priceUsd) : null
    const observedPrice = new Big(change.observedPriceUsd)
    const agreesWithOneClick =
      price === null ||
      observedPrice.minus(price).abs().div(price).lte(MAXIMUM_MARKET_PRICE_DIVERGENCE)
    if (change.freshness === 'fresh' && agreesWithOneClick) {
      return [
        Object.freeze({
          assetId,
          source: ASSET_PRICE_QUOTE_SOURCES.dexScreener,
          priceUsd: change.observedPriceUsd,
          sourceUpdatedAt: change.fetchedAt,
          fetchedAt: change.fetchedAt,
          freshness: 'fresh' as const,
          marketChange: Object.freeze({
            source: ASSET_MARKET_CHANGE_SOURCE,
            percent24h: change.percent24h,
            fetchedAt: change.fetchedAt,
            freshness: change.freshness
          })
        })
      ]
    }
    if (!quote) return []
    if (!agreesWithOneClick) return [quote]
    return [
      Object.freeze({
        ...quote,
        marketChange: Object.freeze({
          source: ASSET_MARKET_CHANGE_SOURCE,
          percent24h: change.percent24h,
          fetchedAt: change.fetchedAt,
          freshness: change.freshness
        })
      })
    ]
  })
  const quotedAssetIds = new Set(quotes.map(quote => quote.assetId))
  const missingAssetIds = expectedAssetIds.filter(assetId => !quotedAssetIds.has(assetId))
  const status =
    quotes.length === 0
      ? ('error' as const)
      : missingAssetIds.length > 0 || quotes.some(quote => quote.freshness === 'stale')
        ? ('partial' as const)
        : ('ready' as const)
  return Object.freeze({
    source: prices.source,
    status,
    fetchedAt: Math.max(prices.fetchedAt, market.fetchedAt),
    quotes: Object.freeze(quotes),
    missingAssetIds: Object.freeze(missingAssetIds)
  })
}

export function mergeAssetPriceModels(
  primary: AssetPriceReadModel,
  additional: AssetPriceReadModel
): AssetPriceReadModel {
  const quotes = Object.freeze([...primary.quotes, ...additional.quotes])
  if (new Set(quotes.map(quote => quote.assetId)).size !== quotes.length) {
    throw new Error('Asset price sources returned duplicate AssetIds')
  }
  const quoted = new Set(quotes.map(quote => quote.assetId))
  const missingAssetIds = Object.freeze(
    [...new Set([...primary.missingAssetIds, ...additional.missingAssetIds])].filter(
      assetId => !quoted.has(assetId)
    )
  )
  return Object.freeze({
    source: primary.source,
    status:
      quotes.length === 0
        ? 'error'
        : missingAssetIds.length > 0 || quotes.some(quote => quote.freshness === 'stale')
          ? 'partial'
          : 'ready',
    fetchedAt: Math.max(primary.fetchedAt, additional.fetchedAt),
    quotes,
    missingAssetIds
  })
}

export function mergeDefiLlamaMarketChanges(
  prices: AssetPriceReadModel,
  market: MarketChangeReadModel
): AssetPriceReadModel {
  const changes = new Map(market.quotes.map(quote => [quote.assetId, quote]))
  const quotes = Object.freeze(
    prices.quotes.map(quote => {
      if (quote.marketChange) return quote
      const change = changes.get(quote.assetId)
      if (!change) return quote
      const price = new Big(quote.priceUsd)
      const observedPrice = new Big(change.observedPriceUsd)
      if (observedPrice.minus(price).abs().div(price).gt(MAXIMUM_MARKET_PRICE_DIVERGENCE)) {
        return quote
      }
      return Object.freeze({
        ...quote,
        marketChange: Object.freeze({
          source: ASSET_MARKET_CHANGE_SOURCES.defiLlama,
          percent24h: change.percent24h,
          fetchedAt: change.fetchedAt,
          freshness: change.freshness
        })
      })
    })
  )
  return Object.freeze({
    ...prices,
    fetchedAt: Math.max(prices.fetchedAt, market.fetchedAt),
    quotes
  })
}

export class BackgroundAssetPriceService {
  constructor(
    private readonly prices: OneClickAssetPriceService,
    private readonly market: DexScreenerMarketChangeService,
    private readonly defiLlamaMarket?: DefiLlamaMarketChangeService,
    private readonly userAssets?: UserAssetDexPriceService
  ) {}

  readCached(): Promise<AssetPriceReadModel> {
    return this.load(false)
  }

  refresh(assetId?: string): Promise<AssetPriceReadModel> {
    return this.load(true, assetId)
  }

  private async load(refresh: boolean, assetId?: string): Promise<AssetPriceReadModel> {
    const targetedUserAsset = assetId !== undefined && this.userAssets?.hasAsset(assetId)
    const refreshBundled = refresh && !targetedUserAsset
    const refreshUser = refresh && (assetId === undefined || targetedUserAsset)
    const [priceResult, dexResult, changeResult, userResult] = await Promise.allSettled([
      refreshBundled
        ? this.prices.refresh().catch(() => this.prices.readCached())
        : this.prices.readCached(),
      refreshBundled
        ? this.market.refresh().catch(() => this.market.readCached())
        : this.market.readCached(),
      refreshBundled
        ? this.defiLlamaMarket?.refresh().catch(() => this.defiLlamaMarket?.readCached())
        : this.defiLlamaMarket?.readCached(),
      refreshUser
        ? this.userAssets?.refresh(assetId).catch(() => this.userAssets?.readCached())
        : this.userAssets?.readCached()
    ])
    if (
      priceResult.status === 'rejected' &&
      dexResult.status === 'rejected' &&
      (userResult.status === 'rejected' || !userResult.value)
    ) {
      throw priceResult.reason
    }
    const prices: AssetPriceReadModel =
      priceResult.status === 'fulfilled'
        ? priceResult.value
        : {
            source: ASSET_PRICE_SOURCE,
            status: 'error',
            fetchedAt: 0,
            quotes: [],
            missingAssetIds: []
          }
    const dex = dexResult.status === 'fulfilled' ? dexResult.value : undefined
    const change = changeResult.status === 'fulfilled' ? changeResult.value : undefined
    const userAssets = userResult.status === 'fulfilled' ? userResult.value : undefined
    const bundledPrices = dex ? mergeAssetMarketChanges(prices, dex) : prices
    const bundled = change ? mergeDefiLlamaMarketChanges(bundledPrices, change) : bundledPrices
    return userAssets ? mergeAssetPriceModels(bundled, userAssets) : bundled
  }
}

export function createBackgroundAssetPriceService(
  network: Network,
  scope: ChromeAssetPriceCacheScope,
  poolCache: UserAssetDexPoolCacheRepository,
  fourMeme: FourMemeMarketClient,
  userEvmAssets: readonly AssetDefinitionInput[] = [],
  protocolAssets: readonly AssetDefinitionInput[] = [],
  protocolPriceMappings: readonly IntentsProtocolAssetPriceMapping[] = [],
  readCatalog?: import('./one-click-asset-price-service').OneClickAssetPriceServiceOptions['readCatalog']
): BackgroundAssetPriceService {
  const chains = createBuildFeatureGatedChainRegistry(createInitialProductChainRegistry(network))
  const userAssetIds = userEvmAssets.map(
    asset => `${asset.chainId}/${asset.namespace}:${asset.reference}`
  )
  const oneClickMappings = getUserAssetOneClickPriceMappings(userEvmAssets)
  const bnbTokenIds = userAssetIds.filter(assetId =>
    /^eip155:56\/erc20:0x[0-9a-f]{40}$/.test(assetId)
  )
  const assets = createAssetRegistry(
    chains,
    filterAssetDefinitionsForChains(
      [...getBundledInitialProductAssetDefinitions(network), ...protocolAssets],
      chains
    )
  )
  const registeredAssetIds = new Set(assets.list().map(entry => entry.asset.id as string))
  const priceMappings = new Map<string, AssetPriceSourceMapping>(
    getAssetPriceSourceMappings(network, assets).map(mapping => [mapping.assetId, mapping])
  )
  for (const mapping of protocolPriceMappings) {
    if (!registeredAssetIds.has(mapping.assetId)) continue
    const bundled = priceMappings.get(mapping.assetId)
    const fallbackSourceAssetId =
      network === 'mainnet' && bundled
        ? getBundledMarketPriceFallback(bundled.marketAssetId, mapping.sourceAssetId)
        : undefined
    priceMappings.set(mapping.assetId, {
      ...mapping,
      marketAssetId: bundled?.marketAssetId ?? mapping.marketAssetId,
      ...(fallbackSourceAssetId ? { fallbackSourceAssetId } : {})
    })
  }
  const defiLlamaMarketMappings = Object.freeze(
    [...priceMappings.values()].flatMap(mapping =>
      mapping.marketAssetId === 'intents-asset'
        ? []
        : [
            Object.freeze({
              assetId: mapping.assetId,
              marketAssetId: mapping.marketAssetId
            })
          ]
    )
  )
  return new BackgroundAssetPriceService(
    new OneClickAssetPriceService({
      readCatalog,
      mappings: Object.freeze([...priceMappings.values()]),
      cache: scope.repository(PRICE_CACHE_KEYS.asset, parseAssetPriceCacheSnapshot)
    }),
    new DexScreenerMarketChangeService({
      mappings: getAssetMarketChangeSourceMappings(network, assets),
      cache: scope.repository(PRICE_CACHE_KEYS.marketChange, parseMarketChangeCacheSnapshot)
    }),
    defiLlamaMarketMappings.length === 0
      ? undefined
      : new DefiLlamaMarketChangeService({
          mappings: defiLlamaMarketMappings,
          cache: scope.repository(PRICE_CACHE_KEYS.defiLlama, parseMarketChangeCacheSnapshot)
        }),
    userAssetIds.length === 0
      ? undefined
      : new UserAssetDexPriceService({
          assetIds: userAssetIds,
          resolvePolicy: getUserAssetDexPoolDiscoveryPolicy,
          discovery: new DexScreenerPoolDiscoveryService({
            resolvePolicy: getUserAssetDexPoolDiscoveryPolicy,
            cache: poolCache
          }),
          poolCache,
          marketCache: scope.repository(
            PRICE_CACHE_KEYS.userAssetMarket,
            parseMarketChangeCacheSnapshot
          ),
          ...(network !== 'mainnet' || bnbTokenIds.length === 0
            ? {}
            : {
                fourMeme: new FourMemeAssetPriceService({
                  assetIds: bnbTokenIds,
                  client: fourMeme,
                  cache: scope.repository(
                    PRICE_CACHE_KEYS.fourMemeToken,
                    parseAssetPriceCacheSnapshot
                  ),
                  quotePriceCache: scope.repository(
                    PRICE_CACHE_KEYS.fourMemeQuote,
                    parseAssetPriceCacheSnapshot
                  )
                })
              }),
          ...(oneClickMappings.length === 0
            ? {}
            : {
                fallback: new OneClickAssetPriceService({
                  readCatalog,
                  mappings: oneClickMappings,
                  cache: scope.repository(
                    PRICE_CACHE_KEYS.userAssetOneClick,
                    parseAssetPriceCacheSnapshot
                  )
                })
              })
        })
  )
}

export function clearUserAssetPriceCaches(): Promise<void> {
  const keys = [
    USER_ASSET_DEX_POOL_CACHE_STORAGE_KEY,
    PRICE_CACHE_KEYS.userAssetMarket,
    PRICE_CACHE_KEYS.userAssetOneClick,
    PRICE_CACHE_KEYS.fourMemeToken,
    PRICE_CACHE_KEYS.fourMemeQuote,
    PRICE_CACHE_KEYS.defiLlama
  ]
  return resetAssetPriceCacheStorage([
    'coin_gecko_market_change_cache_v1',
    ...keys.flatMap(key => [
      key,
      getAssetPriceCacheStorageKey('mainnet', key),
      getAssetPriceCacheStorageKey('testnet', key)
    ])
  ])
}

export function createBackgroundAssetMarketHistoryService(
  network: Network,
  userEvmAssets: readonly AssetDefinitionInput[] = [],
  protocolAssets: readonly AssetDefinitionInput[] = [],
  protocolPriceMappings: readonly IntentsProtocolAssetPriceMapping[] = [],
  customEvmNetworks: readonly EvmNetworkConfig[] = [],
  isCurrent?: () => boolean
): AssetMarketHistoryService {
  const chains = createBuildFeatureGatedChainRegistry(
    createInitialProductChainRegistry(network, customEvmNetworks)
  )
  const assets = createAssetRegistry(
    chains,
    filterAssetDefinitionsForChains(
      [
        ...getBundledInitialProductAssetDefinitions(network, customEvmNetworks),
        ...protocolAssets,
        ...userEvmAssets
      ],
      chains
    )
  )
  return new AssetMarketHistoryService({
    mappings: getAssetMarketHistorySourceMappings(network, assets, protocolPriceMappings),
    cache: new ChromeMarketHistoryCacheRepository(isCurrent)
  })
}
