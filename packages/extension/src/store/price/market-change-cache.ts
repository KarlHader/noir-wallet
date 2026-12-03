import Big from 'big.js'
import {
  MAXIMUM_ASSET_PRICE_ITEMS,
  createMarketAssetId,
  type AssetPriceFreshness,
  type MarketAssetId
} from '@/core/prices'
import {
  ASSET_MARKET_CHANGE_EXPIRES_MS,
  ASSET_MARKET_CHANGE_FRESH_MS
} from '@/core/prices/asset-price'

export const MARKET_CHANGE_CACHE_VERSION = 1
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,63})(?:\.[0-9]{1,18})?$/
const PERCENT_PATTERN = /^-?(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,8})?$/

export interface MarketChangeCacheQuote {
  readonly marketAssetId: MarketAssetId
  readonly percent24h: string
  readonly observedPriceUsd: string
  readonly fetchedAt: number
}

export interface MarketChangeCacheSnapshot {
  readonly version: typeof MARKET_CHANGE_CACHE_VERSION
  readonly fetchedAt: number
  readonly quotes: readonly MarketChangeCacheQuote[]
}

export interface MarketChangeCacheRepository {
  readonly get: () => Promise<MarketChangeCacheSnapshot | null>
  readonly put: (snapshot: MarketChangeCacheSnapshot) => Promise<void>
}

export interface MarketChangeQuote {
  readonly assetId: string
  readonly marketAssetId: MarketAssetId
  readonly percent24h: string
  readonly observedPriceUsd: string
  readonly fetchedAt: number
  readonly freshness: AssetPriceFreshness
}

export interface MarketChangeReadModel {
  readonly fetchedAt: number
  readonly quotes: readonly MarketChangeQuote[]
  readonly missingAssetIds: readonly string[]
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

export function parseMarketChangeCacheSnapshot(value: unknown): MarketChangeCacheSnapshot | null {
  if (value === null) return null
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 3 ||
    value.version !== MARKET_CHANGE_CACHE_VERSION ||
    !Array.isArray(value.quotes) ||
    value.quotes.length > MAXIMUM_ASSET_PRICE_ITEMS
  ) {
    throw new Error('Invalid market change cache')
  }
  const quotes = value.quotes.map(item => {
    if (
      !isRecord(item) ||
      Object.keys(item).length !== 4 ||
      typeof item.marketAssetId !== 'string' ||
      typeof item.percent24h !== 'string' ||
      !PERCENT_PATTERN.test(item.percent24h) ||
      new Big(item.percent24h).lt(-100) ||
      new Big(item.percent24h).gt(100_000) ||
      typeof item.observedPriceUsd !== 'string' ||
      !DECIMAL_PATTERN.test(item.observedPriceUsd) ||
      new Big(item.observedPriceUsd).lte(0)
    ) {
      throw new Error('Invalid cached market change quote')
    }
    return Object.freeze({
      marketAssetId: createMarketAssetId(item.marketAssetId),
      percent24h: item.percent24h,
      observedPriceUsd: item.observedPriceUsd,
      fetchedAt: readTimestamp(item.fetchedAt, 'market change quote timestamp')
    })
  })
  if (new Set(quotes.map(quote => quote.marketAssetId)).size !== quotes.length) {
    throw new Error('Duplicate cached market change quote')
  }
  return Object.freeze({
    version: MARKET_CHANGE_CACHE_VERSION,
    fetchedAt: readTimestamp(value.fetchedAt, 'market change cache timestamp'),
    quotes: Object.freeze(quotes)
  })
}

export function materializeMarketChanges(
  snapshot: MarketChangeCacheSnapshot | null,
  mappings: readonly Pick<MarketChangeQuote, 'assetId' | 'marketAssetId'>[],
  now: number
): MarketChangeReadModel {
  const cached = new Map(snapshot?.quotes.map(quote => [quote.marketAssetId, quote]) ?? [])
  const quotes: MarketChangeQuote[] = []
  const missingAssetIds: string[] = []
  for (const mapping of mappings) {
    const quote = cached.get(mapping.marketAssetId)
    const age = quote ? now - quote.fetchedAt : Number.POSITIVE_INFINITY
    if (!quote || age < -MAX_CLOCK_SKEW_MS || age > ASSET_MARKET_CHANGE_EXPIRES_MS) {
      missingAssetIds.push(mapping.assetId)
      continue
    }
    quotes.push(
      Object.freeze({
        assetId: mapping.assetId,
        marketAssetId: mapping.marketAssetId,
        percent24h: quote.percent24h,
        observedPriceUsd: quote.observedPriceUsd,
        fetchedAt: quote.fetchedAt,
        freshness: age <= ASSET_MARKET_CHANGE_FRESH_MS ? ('fresh' as const) : ('stale' as const)
      })
    )
  }
  return Object.freeze({
    fetchedAt: snapshot?.fetchedAt ?? now,
    quotes: Object.freeze(quotes),
    missingAssetIds: Object.freeze(missingAssetIds)
  })
}
