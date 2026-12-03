import {
  ASSET_MARKET_CHANGE_EXPIRES_MS,
  ASSET_MARKET_CHANGE_FRESH_MS,
  ASSET_PRICE_EXPIRES_MS,
  ASSET_PRICE_FRESH_MS,
  ASSET_PRICE_QUOTE_SOURCES,
  ASSET_PRICE_SOURCE,
  findAssetPrice,
  isFreshWalletAssetPrice,
  MAXIMUM_ASSET_PRICE_ITEMS,
  normalizePriceAssetId,
  normalizeUsdPrice,
  type AssetPriceQuote,
  type AssetPriceReadModel
} from '@/core/prices/asset-price'
import {
  ASSET_PRICE_ALARM,
  ASSET_PRICE_CHECK_MS,
  type AssetPriceSnapshot
} from '@/core/prices/asset-price-channel'
import {
  isAssetMarketHistoryRange,
  type AssetMarketHistoryRange,
  type AssetMarketHistoryReadModel
} from '@/core/prices/asset-market-history'
import { resolveCatalogPriceAssetId } from '@/core/prices/catalog-price-identity'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { IntentsProtocolAssetPriceMapping } from '@/core/services/intents-wallet-assets'
import type { EvmNetworkConfig } from '@/config/networks'
import { UnsupportedAssetMarketHistoryError } from '@/services/market/history'
import type { AssetMarketHistoryService } from './asset-market-history-service'
import { FourMemeMarketClient } from './four-meme-market-client'
import { ChromeAssetPriceCacheScope } from './chrome-asset-price-cache-scope'
import { ChromeUserAssetDexPoolCacheRepository } from './chrome-user-asset-pool-cache'
import { readDefiLlamaSwapPrice } from './defi-llama-swap-price'
import type { Network } from '@/types'
import {
  clearUserAssetPriceCaches,
  createBackgroundAssetMarketHistoryService,
  createBackgroundAssetPriceService
} from '@/store/price/sources'
import { backgroundSwapTokenCatalog } from '@/background/swap-token-catalog'
import type { PortfolioReadModel } from '@/core/portfolio'
import { needsPortfolioPriceRecovery } from '@/core/portfolio/portfolio-fiat'
import { VisibleRecovery } from '@/store/visible-recovery'

interface AssetPriceSources {
  readCached(): Promise<AssetPriceReadModel>
  refresh(assetId?: string): Promise<AssetPriceReadModel>
}

interface AssetPriceStoreConfiguration {
  readonly userEvmAssets?: readonly AssetDefinitionInput[]
  readonly protocolAssets?: readonly AssetDefinitionInput[]
  readonly protocolPriceMappings?: readonly IntentsProtocolAssetPriceMapping[]
  readonly customEvmNetworks?: readonly EvmNetworkConfig[]
}

interface AssetPriceStoreOptions {
  readonly createSources?: (
    configuration: AssetPriceStoreConfiguration,
    isCurrent: () => boolean
  ) => AssetPriceSources
  readonly readCatalog?: () => readonly CatalogPriceObservation[]
  readonly subscribeCatalog?: (listener: () => void) => void
  readonly readSwapPrice?: typeof readDefiLlamaSwapPrice
  readonly readPortfolio?: () => Promise<PortfolioReadModel | null>
  readonly now?: () => number
}

type AssetMarketHistoryResponse =
  | {
      result: AssetMarketHistoryReadModel | null
      availableRanges: readonly AssetMarketHistoryRange[]
    }
  | { status: 'unsupported' }
  | { error: string }

interface CatalogPriceObservation {
  readonly assetId: string
  readonly priceUsd: string | number
  readonly updatedAt: string
}

interface SwapPriceLookup {
  readonly retryAt: number
  readonly quote: AssetPriceQuote | null
}

const MAXIMUM_SWAP_PRICE_CACHE_ITEMS = 64
const SWAP_PRICE_RETRY_MS = 60_000

function agePrimaryQuote(quote: AssetPriceQuote, now: number): AssetPriceQuote | null {
  const isDex = quote.source === ASSET_PRICE_QUOTE_SOURCES.dexScreener
  const age = now - quote.sourceUpdatedAt
  if (age > (isDex ? ASSET_MARKET_CHANGE_EXPIRES_MS : ASSET_PRICE_EXPIRES_MS)) return null
  const freshness =
    age > (isDex ? ASSET_MARKET_CHANGE_FRESH_MS : ASSET_PRICE_FRESH_MS) ? 'stale' : quote.freshness
  const { marketChange, ...price } = quote
  const changeAge = marketChange ? now - marketChange.fetchedAt : 0
  return Object.freeze({
    ...price,
    freshness,
    ...(marketChange && changeAge <= ASSET_MARKET_CHANGE_EXPIRES_MS
      ? {
          marketChange: Object.freeze({
            ...marketChange,
            freshness:
              changeAge > ASSET_MARKET_CHANGE_FRESH_MS ? ('stale' as const) : marketChange.freshness
          })
        }
      : {})
  })
}

export function resolveAssetPriceSnapshot(
  primary: AssetPriceReadModel | null,
  observations: readonly CatalogPriceObservation[],
  now: number,
  swapPrices: readonly AssetPriceQuote[] = []
): AssetPriceReadModel {
  const quotes = new Map<string, AssetPriceQuote>()
  const missing = new Set(primary?.missingAssetIds)
  for (const quote of primary?.quotes ?? []) {
    const current = agePrimaryQuote(quote, now)
    if (current && quotes.size < MAXIMUM_ASSET_PRICE_ITEMS) {
      quotes.set(current.assetId, current)
      missing.delete(current.assetId)
    } else {
      missing.add(quote.assetId)
    }
  }
  const candidates = new Map<string, AssetPriceQuote>()
  for (const observation of observations) {
    let assetId: string
    try {
      assetId = normalizePriceAssetId(observation.assetId)
    } catch {
      continue
    }
    if (quotes.get(assetId)?.freshness === 'fresh') continue
    const updatedAt = Date.parse(observation.updatedAt)
    const age = now - updatedAt
    if (!Number.isFinite(updatedAt) || updatedAt <= 0 || age < -ASSET_PRICE_FRESH_MS) continue
    const priceUsd = normalizeUsdPrice(observation.priceUsd)
    if (!priceUsd) continue
    if (age > ASSET_PRICE_EXPIRES_MS) {
      if (!quotes.has(assetId)) missing.add(assetId)
      continue
    }
    const current = candidates.get(assetId)
    if (current && current.sourceUpdatedAt > updatedAt) continue
    candidates.set(
      assetId,
      Object.freeze({
        assetId,
        source: ASSET_PRICE_QUOTE_SOURCES.confidentialCatalog,
        priceUsd,
        sourceUpdatedAt: updatedAt,
        fetchedAt: updatedAt,
        freshness: age <= ASSET_PRICE_FRESH_MS ? 'fresh' : 'stale'
      })
    )
  }
  const newestCandidates = [...candidates.values()].sort(
    (first, second) => second.sourceUpdatedAt - first.sourceUpdatedAt
  )
  for (const candidate of newestCandidates) {
    const { assetId } = candidate
    const current = quotes.get(assetId)
    if (candidate.freshness === 'stale' && current) continue
    if (!current && quotes.size >= MAXIMUM_ASSET_PRICE_ITEMS) {
      missing.add(assetId)
      continue
    }
    quotes.set(assetId, candidate)
    missing.delete(assetId)
  }
  for (const quote of swapPrices) {
    const candidate = agePrimaryQuote(quote, now)
    if (!candidate) continue
    const current = quotes.get(candidate.assetId)
    if (
      current
        ? current.freshness === 'fresh' || current.sourceUpdatedAt >= candidate.sourceUpdatedAt
        : quotes.size >= MAXIMUM_ASSET_PRICE_ITEMS
    ) {
      continue
    }
    quotes.set(candidate.assetId, candidate)
    missing.delete(candidate.assetId)
  }
  const resolved = Object.freeze([...quotes.values()])
  return Object.freeze({
    source: ASSET_PRICE_SOURCE,
    status:
      resolved.length === 0
        ? 'error'
        : missing.size > 0 || resolved.some(quote => quote.freshness === 'stale')
          ? 'partial'
          : 'ready',
    fetchedAt: resolved.reduce(
      (latest, quote) => Math.max(latest, quote.fetchedAt),
      primary?.fetchedAt ?? 0
    ),
    quotes: resolved,
    missingAssetIds: Object.freeze([...missing].slice(0, MAXIMUM_ASSET_PRICE_ITEMS))
  })
}

export class AssetPriceStore {
  private sources!: AssetPriceSources
  private history!: AssetMarketHistoryService
  private poolCache!: ChromeUserAssetDexPoolCacheRepository
  private readonly fourMeme = new FourMemeMarketClient()
  private readonly now: () => number
  private generation = 0
  private tail: Promise<unknown> = Promise.resolve()
  private hydration: Promise<unknown> = Promise.resolve()
  private readonly refreshes = new Map<string, Promise<AssetPriceReadModel | null>>()
  private readonly swapPriceCache = new Map<string, SwapPriceLookup>()
  private readonly swapPriceRequests = new Map<string, Promise<AssetPriceReadModel | null>>()
  private readonly ports = new Map<chrome.runtime.Port, boolean>()
  private readonly recovery = new VisibleRecovery(() => this.recoverVisiblePrices())
  private snapshot: AssetPriceSnapshot
  private primary: AssetPriceReadModel | null = null
  private serializedPrices = ''
  private alarmQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly network: Network,
    private readonly options: AssetPriceStoreOptions = {}
  ) {
    this.now = options.now ?? Date.now
    this.snapshot = Object.freeze({ network, revision: 0, prices: null })
    this.configure({})
    options.subscribeCatalog?.(() => {
      void Promise.resolve()
        .then(() => this.catalogChanged())
        .catch(() => {})
    })
  }

  configure(configuration: AssetPriceStoreConfiguration): void {
    this.recovery.reset()
    const { userEvmAssets, protocolAssets, protocolPriceMappings, customEvmNetworks } =
      configuration
    const generation = this.generation + 1
    const isCurrent = () => generation === this.generation
    const scope = new ChromeAssetPriceCacheScope(this.network, isCurrent)
    const poolCache = new ChromeUserAssetDexPoolCacheRepository(scope)
    const sources =
      this.options.createSources?.(configuration, isCurrent) ??
      createBackgroundAssetPriceService(
        this.network,
        scope,
        poolCache,
        this.fourMeme,
        userEvmAssets,
        protocolAssets,
        protocolPriceMappings,
        options => backgroundSwapTokenCatalog.readOneClickCatalog(options)
      )
    this.history = createBackgroundAssetMarketHistoryService(
      this.network,
      userEvmAssets,
      protocolAssets,
      protocolPriceMappings,
      customEvmNetworks,
      isCurrent
    )
    this.generation = generation
    this.sources = sources
    this.poolCache = poolCache
    this.swapPriceRequests.clear()
    this.swapPriceCache.clear()
    this.primary = null
    this.tail = Promise.resolve()
    this.refreshes.clear()
    this.hydration = this.enqueue(generation, sources => sources.readCached())
    if (this.hasVisibleConsumer()) this.refreshVisiblePrices()
  }

  async readCached(): Promise<AssetPriceReadModel> {
    await this.hydration
    this.catalogChanged()
    return this.snapshot.prices ?? resolveAssetPriceSnapshot(null, [], this.now())
  }

  private catalogChanged(): void {
    if (this.snapshot.prices) this.publish(this.primary)
  }

  async getMarketHistory(
    assetId: unknown,
    range: unknown,
    action: unknown
  ): Promise<AssetMarketHistoryResponse> {
    if (
      typeof assetId !== 'string' ||
      !isAssetMarketHistoryRange(range) ||
      (action !== 'read' && action !== 'refresh')
    ) {
      return { error: 'Invalid asset market history request' }
    }
    const history = this.history
    try {
      if (!history.supportsAsset(assetId)) return { status: 'unsupported' }
    } catch {
      return { error: 'Invalid asset market history request' }
    }
    try {
      const result =
        action === 'read'
          ? await history.readCached(assetId, range)
          : await history.refresh(assetId, range)
      if (history !== this.history) return { error: 'Asset market history source changed' }
      return { result, availableRanges: history.getAvailableRanges(assetId) }
    } catch (error) {
      if (history !== this.history) return { error: 'Asset market history source changed' }
      return error instanceof UnsupportedAssetMarketHistoryError
        ? { status: 'unsupported' }
        : { error: 'Asset market history unavailable' }
    }
  }

  async getTokenIcon(assetId: string): Promise<string | undefined> {
    return (await this.fourMeme.getToken(assetId))?.iconUrl
  }

  clearUserAssetPool(assetId: string): Promise<void> {
    return this.poolCache.delete(assetId)
  }

  static clearUserAssetCaches(): Promise<void> {
    return clearUserAssetPriceCaches()
  }

  refresh(assetId?: string): Promise<AssetPriceReadModel | null> {
    const target = assetId === undefined ? undefined : normalizePriceAssetId(assetId)
    const key = target ?? '*'
    const existing = this.refreshes.get(key)
    if (existing) return existing
    const followsFullRefresh = target !== undefined && this.refreshes.has('*')
    const operation = this.enqueue(this.generation, async sources => {
      if (
        followsFullRefresh &&
        isFreshWalletAssetPrice(findAssetPrice(this.snapshot.prices, target), this.now())
      ) {
        return this.primary
      }
      try {
        return await sources.refresh(target)
      } catch {
        return sources.readCached()
      }
    })
    this.refreshes.set(key, operation)
    void operation.then(() => {
      if (this.refreshes.get(key) === operation) this.refreshes.delete(key)
    })
    return operation
  }

  refreshSwapPrice(assetId: string, decimals: number): Promise<AssetPriceReadModel | null> {
    const readPrice = this.options.readSwapPrice
    if (!readPrice) return Promise.resolve(null)
    const key = `${assetId}:${decimals}`
    const now = this.now()
    const current = findAssetPrice(this.snapshot.prices, assetId)
    const cached = this.swapPriceCache.get(key)
    if (
      (current &&
        current.source !== ASSET_PRICE_QUOTE_SOURCES.defiLlama &&
        agePrimaryQuote(current, now)?.freshness === 'fresh') ||
      (cached && now < cached.retryAt)
    ) {
      return Promise.resolve(this.snapshot.prices)
    }
    const existing = this.swapPriceRequests.get(key)
    if (existing) return existing
    const generation = this.generation
    const operation = readPrice(assetId, decimals, this.now)
      .catch(() => null)
      .then(incoming => {
        if (generation !== this.generation) return null
        const previous = cached?.quote
        const quote =
          incoming && (!previous || incoming.sourceUpdatedAt >= previous.sourceUpdatedAt)
            ? incoming
            : (previous ?? null)
        const retryAt = Math.max(
          this.now() + SWAP_PRICE_RETRY_MS,
          (quote?.sourceUpdatedAt ?? 0) + ASSET_PRICE_FRESH_MS
        )
        this.swapPriceCache.delete(key)
        this.swapPriceCache.set(key, { retryAt, quote })
        if (this.swapPriceCache.size > MAXIMUM_SWAP_PRICE_CACHE_ITEMS) {
          const oldest = this.swapPriceCache.keys().next().value
          if (oldest !== undefined) this.swapPriceCache.delete(oldest)
        }
        this.publish(this.primary)
        return this.snapshot.prices
      })
      .finally(() => {
        if (this.swapPriceRequests.get(key) === operation) this.swapPriceRequests.delete(key)
      })
    this.swapPriceRequests.set(key, operation)
    return operation
  }

  attach(port: chrome.runtime.Port): void {
    this.ports.set(port, false)
    port.onDisconnect.addListener(() => {
      const wasVisible = this.ports.get(port)
      this.ports.delete(port)
      if (wasVisible) this.updateAlarm()
    })
    port.onMessage.addListener((message: unknown) => {
      if (typeof message !== 'boolean' || this.ports.get(port) === message || !this.ports.has(port))
        return
      const wasVisible = this.hasVisibleConsumer()
      this.ports.set(port, message)
      if (message && !wasVisible) {
        this.catalogChanged()
        this.refreshVisiblePrices()
      }
      this.updateAlarm()
    })
    this.send(port)
  }

  onAlarm(): void {
    if (this.hasVisibleConsumer()) {
      this.catalogChanged()
      this.refreshVisiblePrices()
    }
    this.updateAlarm()
  }

  onPortfolioChanged(): void {
    if (this.hasVisibleConsumer() && this.options.readPortfolio) this.recovery.schedule()
  }

  private refreshVisiblePrices(): void {
    void this.refresh().then(() => this.onPortfolioChanged())
  }

  private async recoverVisiblePrices(): Promise<boolean> {
    const generation = this.generation
    const needsRecovery = async () => {
      if (generation !== this.generation || !this.hasVisibleConsumer()) return false
      const portfolio = await this.options.readPortfolio?.()
      return (
        generation === this.generation &&
        this.hasVisibleConsumer() &&
        needsPortfolioPriceRecovery(portfolio ?? null, this.snapshot.prices)
      )
    }
    if (!(await needsRecovery())) return false
    await this.refresh()
    return needsRecovery()
  }

  private enqueue(
    generation: number,
    load: (sources: AssetPriceSources) => Promise<AssetPriceReadModel | null>
  ): Promise<AssetPriceReadModel | null> {
    const operation = this.tail.then(async () => {
      if (generation !== this.generation) return null
      const primary = await load(this.sources).catch(() => null)
      if (generation !== this.generation) return null
      this.publish(primary ?? this.primary)
      return this.snapshot.prices
    })
    this.tail = operation.catch(() => {})
    return operation.catch(() => null)
  }

  private publish(primary: AssetPriceReadModel | null): void {
    this.primary = primary
    const prices = resolveAssetPriceSnapshot(
      primary,
      this.options.readCatalog?.() ?? [],
      this.now(),
      [...this.swapPriceCache.values()].flatMap(entry => (entry.quote ? [entry.quote] : []))
    )
    const serialized = JSON.stringify(prices)
    if (serialized === this.serializedPrices) return
    this.serializedPrices = serialized
    this.snapshot = Object.freeze({
      network: this.network,
      revision: this.snapshot.revision + 1,
      prices
    })
    for (const port of this.ports.keys()) this.send(port)
  }

  private send(port: chrome.runtime.Port): void {
    try {
      port.postMessage(this.snapshot)
    } catch {
      const wasVisible = this.ports.get(port)
      this.ports.delete(port)
      if (wasVisible) this.updateAlarm()
    }
  }

  private hasVisibleConsumer(): boolean {
    return [...this.ports.values()].includes(true)
  }

  private updateAlarm(): void {
    this.alarmQueue = this.alarmQueue
      .then(async () => {
        if (!this.hasVisibleConsumer()) {
          this.recovery.reset()
          await chrome.alarms.clear(ASSET_PRICE_ALARM)
        } else if (!(await chrome.alarms.get(ASSET_PRICE_ALARM))) {
          await chrome.alarms.create(ASSET_PRICE_ALARM, { when: this.now() + ASSET_PRICE_CHECK_MS })
        }
      })
      .catch(() => {})
  }
}

export function createBackgroundAssetPriceStore(
  network: Network,
  readPortfolio?: AssetPriceStoreOptions['readPortfolio']
): AssetPriceStore {
  if (network !== 'mainnet') return new AssetPriceStore(network, { readPortfolio })
  return new AssetPriceStore(network, {
    readPortfolio,
    readSwapPrice: readDefiLlamaSwapPrice,
    readCatalog: () =>
      backgroundSwapTokenCatalog.getCachedTokens().map(token => ({
        assetId: resolveCatalogPriceAssetId(token, network, 'confidential'),
        priceUsd: token.price,
        updatedAt: token.priceUpdatedAt
      })),
    subscribeCatalog: listener => backgroundSwapTokenCatalog.setPriceListener(listener)
  })
}
