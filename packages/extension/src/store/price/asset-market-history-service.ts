import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import {
  MarketHistoryProvider,
  normalizeMarketHistoryPrice,
  UnsupportedAssetMarketHistoryError
} from '@/services/market/history'
import type { AssetMarketHistorySourceMapping } from '@/core/prices/asset-market-source-mappings'
import { parseAssetId } from '@/core/chains/registry'
import {
  ASSET_MARKET_HISTORY_RANGES,
  MAXIMUM_ASSET_PRICE_ITEMS,
  createMarketAssetId,
  isAssetMarketHistoryRange,
  type AssetMarketHistoryPoint,
  type AssetMarketHistoryRange,
  type AssetMarketHistoryReadModel,
  type AssetMarketHistorySource,
  type MarketAssetId
} from '@/core/prices'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { FetchHttpError } from '@/lib/fetch-utils'
import { CoinGeckoPlatformResolver } from '@/core/prices/coingecko-platform-catalog'

export const MARKET_HISTORY_FRESH_MS = 15 * 60 * 1000
export const MARKET_HISTORY_EXPIRES_MS = 6 * 60 * 60 * 1000
const CACHE_VERSION = 2
const DEFAULT_MAXIMUM_RESPONSE_BYTES = 256 * 1024
const MAXIMUM_RESPONSE_BYTES = 1024 * 1024
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const MAXIMUM_CACHE_ENTRIES = 100
const REMOTE_ID_PATTERN = /^[-._:a-zA-Z0-9]{1,256}$/
const EVM_CONTRACT_PATTERN = /^0x[0-9a-fA-F]{40}$/
const EVM_CHAIN_ID_PATTERN = /^eip155:([1-9][0-9]*)$/
const CONTRACT_HISTORY_RANGES: readonly AssetMarketHistoryRange[] = Object.freeze(
  ASSET_MARKET_HISTORY_RANGES.filter(range => range !== 'all')
)
const EMPTY_HISTORY_RANGES: readonly AssetMarketHistoryRange[] = Object.freeze([])
const historyCacheWrites = new SerialTaskQueue()

export interface MarketHistoryCacheEntry {
  readonly marketAssetId: MarketAssetId
  readonly range: AssetMarketHistoryRange
  readonly source: AssetMarketHistorySource
  readonly fetchedAt: number
  readonly points: readonly AssetMarketHistoryPoint[]
}

export interface MarketHistoryCacheSnapshot {
  readonly version: typeof CACHE_VERSION
  readonly entries: readonly MarketHistoryCacheEntry[]
}

export interface MarketHistoryCacheRepository {
  readonly get: () => Promise<MarketHistoryCacheSnapshot | null>
  readonly put: (snapshot: MarketHistoryCacheSnapshot) => Promise<void>
}

export interface AssetMarketHistoryServiceOptions {
  readonly mappings: readonly AssetMarketHistorySourceMapping[]
  readonly cache: MarketHistoryCacheRepository
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly maximumResponseBytes?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readTimestamp(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`Invalid ${label}`)
  return value as number
}

function readCachedPoints(value: unknown): readonly AssetMarketHistoryPoint[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 100) {
    throw new Error('Invalid cached market history points')
  }
  const points = value.map(point => {
    if (!isRecord(point) || Object.keys(point).length !== 2) {
      throw new Error('Invalid cached market history point')
    }
    return Object.freeze({
      priceUsd: normalizeMarketHistoryPrice(point.priceUsd),
      timestamp: readTimestamp(point.timestamp, 'cached market history point timestamp')
    })
  })
  if (points.some((point, index) => index > 0 && point.timestamp <= points[index - 1].timestamp)) {
    throw new Error('Cached market history points must be ordered')
  }
  return Object.freeze(points)
}

export function parseMarketHistoryCacheSnapshot(value: unknown): MarketHistoryCacheSnapshot | null {
  if (value === null) return null
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    value.version !== CACHE_VERSION ||
    !Array.isArray(value.entries) ||
    value.entries.length > MAXIMUM_CACHE_ENTRIES
  ) {
    throw new Error('Invalid market history cache')
  }
  const entries = value.entries.map(entry => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).length !== 5 ||
      typeof entry.marketAssetId !== 'string' ||
      !isAssetMarketHistoryRange(entry.range) ||
      (entry.source !== 'geckoterminal-keyless' &&
        entry.source !== 'coinmarketcap-keyless' &&
        entry.source !== 'coingecko-keyless')
    ) {
      throw new Error('Invalid cached market history entry')
    }
    return Object.freeze({
      marketAssetId: createMarketAssetId(entry.marketAssetId),
      range: entry.range,
      source: entry.source,
      fetchedAt: readTimestamp(entry.fetchedAt, 'market history cache timestamp'),
      points: readCachedPoints(entry.points)
    })
  })
  const keys = entries.map(entry => `${entry.marketAssetId}:${entry.range}`)
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate market history cache entry')
  return Object.freeze({ version: CACHE_VERSION, entries: Object.freeze(entries) })
}

function cacheKey(marketAssetId: MarketAssetId, range: AssetMarketHistoryRange): string {
  return `${marketAssetId}:${range}`
}

function isValidFallback(mapping: AssetMarketHistorySourceMapping): boolean {
  const fallback = mapping.fallback
  if (fallback.source === 'coinmarketcap') {
    return REMOTE_ID_PATTERN.test(fallback.platform) && REMOTE_ID_PATTERN.test(fallback.address)
  }
  if (fallback.source === 'coingecko') return REMOTE_ID_PATTERN.test(fallback.coinId)
  const asset = parseAssetId(mapping.assetId)
  const chainMatch = EVM_CHAIN_ID_PATTERN.exec(fallback.chainId)
  return (
    asset.namespace === 'erc20' &&
    chainMatch !== null &&
    Number.isSafeInteger(Number(chainMatch[1])) &&
    asset.chainId === fallback.chainId &&
    EVM_CONTRACT_PATTERN.test(fallback.contractAddress) &&
    asset.reference.toLowerCase() === fallback.contractAddress.toLowerCase()
  )
}

function hasSameFallback(
  left: AssetMarketHistorySourceMapping,
  right: AssetMarketHistorySourceMapping
): boolean {
  if (left.fallback.source !== right.fallback.source) return false
  if (left.fallback.source === 'coinmarketcap' && right.fallback.source === 'coinmarketcap') {
    return (
      left.fallback.platform === right.fallback.platform &&
      left.fallback.address === right.fallback.address
    )
  }
  if (left.fallback.source === 'coingecko' && right.fallback.source === 'coingecko') {
    return left.fallback.coinId === right.fallback.coinId
  }
  return (
    left.fallback.source === 'coingecko-contract' &&
    right.fallback.source === 'coingecko-contract' &&
    left.fallback.chainId === right.fallback.chainId &&
    left.fallback.contractAddress.toLowerCase() === right.fallback.contractAddress.toLowerCase()
  )
}

export class AssetMarketHistoryService {
  private readonly options: Required<Pick<AssetMarketHistoryServiceOptions, 'now' | 'cache'>>
  private readonly provider: MarketHistoryProvider
  private readonly mappingByAssetId: ReadonlyMap<string, AssetMarketHistorySourceMapping>
  private readonly refreshGates = new Map<
    string,
    DedupPromise<AssetMarketHistoryReadModel | null>
  >()
  private readonly platformResolver: CoinGeckoPlatformResolver

  constructor(options: AssetMarketHistoryServiceOptions) {
    if (
      !Array.isArray(options.mappings) ||
      options.mappings.length === 0 ||
      options.mappings.length > MAXIMUM_ASSET_PRICE_ITEMS
    ) {
      throw new Error('Market history service requires bounded source mappings')
    }
    const mappings = options.mappings.map(mapping => {
      if (
        !isValidFallback(mapping) ||
        (mapping.backupCoinGeckoId !== undefined &&
          (!REMOTE_ID_PATTERN.test(mapping.backupCoinGeckoId) ||
            mapping.fallback.source !== 'coinmarketcap')) ||
        (mapping.primary !== null &&
          (!REMOTE_ID_PATTERN.test(mapping.primary.network) ||
            !REMOTE_ID_PATTERN.test(mapping.primary.poolAddress) ||
            (mapping.primary.token !== 'base' && mapping.primary.token !== 'quote')))
      ) {
        throw new Error('Invalid market history source mapping')
      }
      return Object.freeze({
        assetId: parseAssetId(mapping.assetId).id,
        marketAssetId: createMarketAssetId(mapping.marketAssetId),
        primary: mapping.primary ? Object.freeze({ ...mapping.primary }) : null,
        fallback: Object.freeze({ ...mapping.fallback }),
        ...(mapping.backupCoinGeckoId ? { backupCoinGeckoId: mapping.backupCoinGeckoId } : {})
      })
    })
    if (new Set(mappings.map(mapping => mapping.assetId)).size !== mappings.length) {
      throw new Error('Duplicate market history asset mapping')
    }
    const sourceByMarketAsset = new Map<MarketAssetId, AssetMarketHistorySourceMapping>()
    for (const mapping of mappings) {
      const existing = sourceByMarketAsset.get(mapping.marketAssetId)
      if (
        existing &&
        (existing.primary?.network !== mapping.primary?.network ||
          existing.primary?.poolAddress !== mapping.primary?.poolAddress ||
          existing.primary?.token !== mapping.primary?.token ||
          existing.backupCoinGeckoId !== mapping.backupCoinGeckoId ||
          !hasSameFallback(existing, mapping))
      ) {
        throw new Error('Conflicting market history source mapping')
      }
      sourceByMarketAsset.set(mapping.marketAssetId, mapping)
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    const maximumResponseBytes = options.maximumResponseBytes ?? DEFAULT_MAXIMUM_RESPONSE_BYTES
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
      throw new Error('Invalid market history timeout')
    }
    if (
      !Number.isSafeInteger(maximumResponseBytes) ||
      maximumResponseBytes < 1_024 ||
      maximumResponseBytes > MAXIMUM_RESPONSE_BYTES
    ) {
      throw new Error('Invalid market history response limit')
    }
    this.options = { cache: options.cache, now: options.now ?? Date.now }
    this.provider = new MarketHistoryProvider({
      fetcher: options.fetch,
      timeoutMs,
      maxBytes: maximumResponseBytes
    })
    this.platformResolver = new CoinGeckoPlatformResolver(
      () => this.provider.readCoinGeckoPlatforms(),
      () => this.readNow()
    )
    this.mappingByAssetId = new Map(mappings.map(mapping => [mapping.assetId, mapping]))
  }

  supportsAsset(assetId: string): boolean {
    return this.mappingByAssetId.has(parseAssetId(assetId).id)
  }

  getAvailableRanges(assetId: string): readonly AssetMarketHistoryRange[] {
    const mapping = this.mappingByAssetId.get(parseAssetId(assetId).id)
    if (!mapping) return EMPTY_HISTORY_RANGES
    return mapping.fallback.source === 'coingecko-contract'
      ? CONTRACT_HISTORY_RANGES
      : ASSET_MARKET_HISTORY_RANGES
  }

  async readCached(
    assetId: string,
    range: AssetMarketHistoryRange
  ): Promise<AssetMarketHistoryReadModel | null> {
    const mapping = this.mappingByAssetId.get(parseAssetId(assetId).id)
    if (!mapping) return null
    return this.readCachedEntry(mapping, range, this.readNow())
  }

  refresh(
    assetId: string,
    range: AssetMarketHistoryRange
  ): Promise<AssetMarketHistoryReadModel | null> {
    const mapping = this.mappingByAssetId.get(parseAssetId(assetId).id)
    if (!mapping) return Promise.resolve(null)
    const key = cacheKey(mapping.marketAssetId, range)
    let gate = this.refreshGates.get(key)
    if (!gate) {
      gate = new DedupPromise<AssetMarketHistoryReadModel | null>()
      this.refreshGates.set(key, gate)
    }
    return gate.run(() => this.refreshOnce(mapping, range))
  }

  private readNow(): number {
    const now = this.options.now()
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid market history clock')
    return now
  }

  private async readSnapshot(): Promise<MarketHistoryCacheSnapshot | null> {
    try {
      return parseMarketHistoryCacheSnapshot(await this.options.cache.get())
    } catch {
      return null
    }
  }

  private async readCachedEntry(
    mapping: AssetMarketHistorySourceMapping,
    range: AssetMarketHistoryRange,
    now: number
  ): Promise<AssetMarketHistoryReadModel | null> {
    const snapshot = await this.readSnapshot()
    const entry = snapshot?.entries.find(
      candidate => candidate.marketAssetId === mapping.marketAssetId && candidate.range === range
    )
    if (!entry) return null
    const age = now - entry.fetchedAt
    if (age < -MAX_CLOCK_SKEW_MS || age > MARKET_HISTORY_EXPIRES_MS) return null
    return Object.freeze({
      source: entry.source,
      assetId: mapping.assetId,
      range,
      fetchedAt: entry.fetchedAt,
      freshness: age <= MARKET_HISTORY_FRESH_MS ? 'fresh' : 'stale',
      points: entry.points
    })
  }

  private async refreshOnce(
    mapping: AssetMarketHistorySourceMapping,
    range: AssetMarketHistoryRange
  ): Promise<AssetMarketHistoryReadModel | null> {
    const now = this.readNow()
    const cached = await this.readCachedEntry(mapping, range, now)
    if (cached?.freshness === 'fresh') return cached
    try {
      const result = await this.provider.readHistory(mapping, range, chainId =>
        this.platformResolver.resolve(chainId)
      )
      const nextEntry = Object.freeze({
        marketAssetId: mapping.marketAssetId,
        range,
        source: result.source,
        fetchedAt: now,
        points: result.points
      })
      await this.persistEntry(nextEntry)
      return Object.freeze({
        source: result.source,
        assetId: mapping.assetId,
        range,
        fetchedAt: now,
        freshness: 'fresh',
        points: result.points
      })
    } catch (error) {
      if (mapping.fallback.source === 'coingecko-contract') {
        console.warn(
          '[Asset Prices] Contract market history refresh failed:',
          error instanceof UnsupportedAssetMarketHistoryError
            ? 'unsupported'
            : 'request-or-response'
        )
        if (!cached && error instanceof UnsupportedAssetMarketHistoryError) throw error
      } else {
        console.warn(
          `[Asset Prices] Market history refresh failed for ${mapping.marketAssetId}:`,
          error instanceof FetchHttpError
            ? `HTTP ${error.status}`
            : error instanceof Error
              ? error.message
              : 'Unknown error'
        )
      }
      return cached
    }
  }

  private persistEntry(entry: MarketHistoryCacheEntry): Promise<void> {
    return historyCacheWrites.run(async () => {
      const snapshot = await this.readSnapshot()
      const key = cacheKey(entry.marketAssetId, entry.range)
      const entries = [
        ...(snapshot?.entries ?? []).filter(
          cached => cacheKey(cached.marketAssetId, cached.range) !== key
        ),
        entry
      ]
        .sort((left, right) => left.fetchedAt - right.fetchedAt)
        .slice(-MAXIMUM_CACHE_ENTRIES)
      await this.options.cache.put(
        Object.freeze({ version: CACHE_VERSION, entries: Object.freeze(entries) })
      )
    })
  }
}
