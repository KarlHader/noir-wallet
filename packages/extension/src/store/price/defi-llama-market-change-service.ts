import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import Big from 'big.js'
import {
  defiLlamaMarketCoinId,
  readDefiLlamaChanges,
  readDefiLlamaPrices
} from '@/services/market/defi-llama'

import { parseAssetId } from '@/core/chains/registry'
import { MAXIMUM_ASSET_PRICE_ITEMS, createMarketAssetId, type MarketAssetId } from '@/core/prices'
import { ASSET_MARKET_CHANGE_EXPIRES_MS } from '@/core/prices/asset-price'
import { DedupPromise } from '@/lib/async-utils'
import { FetchHttpError, FetchResponseTooLargeError } from '@/lib/fetch-utils'

import {
  MARKET_CHANGE_CACHE_VERSION,
  materializeMarketChanges,
  type MarketChangeCacheQuote,
  type MarketChangeCacheRepository,
  type MarketChangeCacheSnapshot,
  type MarketChangeReadModel
} from './market-change-cache'

const NETWORK_REFRESH_INTERVAL_MS = 15 * 60 * 1000
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const DEFAULT_MAXIMUM_RESPONSE_BYTES = 512 * 1024
const MAXIMUM_RESPONSE_BYTES = 1024 * 1024
const MAXIMUM_IDS_PER_REQUEST = 100
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,63})(?:\.[0-9]{1,18})?$/
const PERCENT_PATTERN = /^-?(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,8})?$/

export interface DefiLlamaMarketChangeMapping {
  readonly assetId: string
  readonly marketAssetId: MarketAssetId
}

export interface DefiLlamaMarketChangeServiceOptions {
  readonly mappings: readonly DefiLlamaMarketChangeMapping[]
  readonly cache: MarketChangeCacheRepository
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly maximumResponseBytes?: number
}

type CoinOutcome =
  | { readonly status: 'available'; readonly quote: MarketChangeCacheQuote }
  | { readonly status: 'unavailable' }
  | { readonly status: 'failed' }

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function canonicalPositiveDecimal(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('Invalid DefiLlama USD price')
  }
  const canonical = new Big(value).round(18, Big.roundHalfUp).toFixed()
  if (canonical === '0' || !DECIMAL_PATTERN.test(canonical)) {
    throw new Error('Invalid DefiLlama USD price')
  }
  return canonical
}

function canonicalPercent(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Invalid DefiLlama 24-hour change')
  }
  const canonical = new Big(value).round(8, Big.roundHalfUp).toFixed()
  if (
    !PERCENT_PATTERN.test(canonical) ||
    new Big(canonical).lt(-100) ||
    new Big(canonical).gt(100_000)
  ) {
    throw new Error('Invalid DefiLlama 24-hour change')
  }
  return canonical
}

function sourceTimestamp(value: unknown, now: number): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new Error('Invalid DefiLlama update timestamp')
  }
  const timestamp = (value as number) * 1_000
  if (!Number.isSafeInteger(timestamp) || timestamp > now + MAX_CLOCK_SKEW_MS) {
    throw new Error('Invalid DefiLlama update timestamp')
  }
  return timestamp
}

function chunksOf<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return Object.freeze(chunks.map(chunk => Object.freeze(chunk)))
}

export class DefiLlamaMarketChangeService {
  private readonly options: Required<
    Pick<DefiLlamaMarketChangeServiceOptions, 'now' | 'timeoutMs' | 'maximumResponseBytes'>
  > &
    Pick<DefiLlamaMarketChangeServiceOptions, 'cache' | 'fetch'> & {
      readonly mappings: readonly DefiLlamaMarketChangeMapping[]
    }
  private readonly refreshGate = new DedupPromise<MarketChangeReadModel>()

  constructor(options: DefiLlamaMarketChangeServiceOptions) {
    if (
      !Array.isArray(options.mappings) ||
      options.mappings.length === 0 ||
      options.mappings.length > MAXIMUM_ASSET_PRICE_ITEMS
    ) {
      throw new Error('DefiLlama market service requires bounded source mappings')
    }
    const mappings = options.mappings.map(mapping =>
      Object.freeze({
        assetId: parseAssetId(mapping.assetId).id,
        marketAssetId: createMarketAssetId(mapping.marketAssetId)
      })
    )
    if (new Set(mappings.map(mapping => mapping.assetId)).size !== mappings.length) {
      throw new Error('Duplicate DefiLlama market asset mapping')
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    const maximumResponseBytes = options.maximumResponseBytes ?? DEFAULT_MAXIMUM_RESPONSE_BYTES
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
      throw new Error('Invalid DefiLlama market timeout')
    }
    if (
      !Number.isSafeInteger(maximumResponseBytes) ||
      maximumResponseBytes < 1_024 ||
      maximumResponseBytes > MAXIMUM_RESPONSE_BYTES
    ) {
      throw new Error('Invalid DefiLlama market response limit')
    }
    this.options = {
      mappings: Object.freeze(mappings),
      cache: options.cache,
      fetch: options.fetch,
      now: options.now ?? Date.now,
      timeoutMs,
      maximumResponseBytes
    }
  }

  async readCached(): Promise<MarketChangeReadModel> {
    const now = this.readNow()
    try {
      return materializeMarketChanges(await this.options.cache.get(), this.options.mappings, now)
    } catch {
      return materializeMarketChanges(null, this.options.mappings, now)
    }
  }

  refresh(): Promise<MarketChangeReadModel> {
    return this.refreshGate.run(() => this.refreshOnce())
  }

  private readNow(): number {
    const now = this.options.now()
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid DefiLlama market clock')
    return now
  }

  private async fetchBatch(
    marketAssetIds: readonly MarketAssetId[],
    now: number
  ): Promise<ReadonlyMap<MarketAssetId, CoinOutcome>> {
    try {
      const coinIds = marketAssetIds.map(defiLlamaMarketCoinId)
      const request = {
        fetcher: this.options.fetch,
        timeoutMs: this.options.timeoutMs,
        maxBytes: this.options.maximumResponseBytes
      }
      const [percentages, prices] = await Promise.all([
        readDefiLlamaChanges(coinIds, request),
        readDefiLlamaPrices(coinIds, request)
      ])
      if (
        !percentages ||
        !prices ||
        Object.keys(percentages).length > marketAssetIds.length ||
        Object.keys(prices).length > marketAssetIds.length
      ) {
        throw new Error('Invalid DefiLlama market response')
      }
      const outcomes = new Map<MarketAssetId, CoinOutcome>()
      for (const marketAssetId of marketAssetIds) {
        const coinId = defiLlamaMarketCoinId(marketAssetId)
        const percentValue = percentages[coinId]
        const priceValue = prices[coinId]
        if (percentValue === undefined || priceValue === undefined) {
          outcomes.set(marketAssetId, Object.freeze({ status: 'unavailable' }))
          continue
        }
        if (!isRecord(priceValue)) throw new Error('Invalid DefiLlama market quote')
        const percent24h = canonicalPercent(percentValue)
        if (percent24h === null) {
          outcomes.set(marketAssetId, Object.freeze({ status: 'unavailable' }))
          continue
        }
        outcomes.set(
          marketAssetId,
          Object.freeze({
            status: 'available',
            quote: Object.freeze({
              marketAssetId,
              percent24h,
              observedPriceUsd: canonicalPositiveDecimal(priceValue.price),
              fetchedAt: sourceTimestamp(priceValue.timestamp, now)
            })
          })
        )
      }
      return outcomes
    } catch (error) {
      console.warn(
        '[Asset Prices] DefiLlama market refresh failed:',
        error instanceof FetchHttpError
          ? `HTTP ${error.status}`
          : error instanceof FetchResponseTooLargeError
            ? 'DefiLlama market response exceeds the allowed size'
            : error instanceof Error
              ? error.message
              : 'Unknown error'
      )
      return new Map(
        marketAssetIds.map(marketAssetId => [
          marketAssetId,
          Object.freeze({ status: 'failed' as const })
        ])
      )
    }
  }

  private async refreshOnce(): Promise<MarketChangeReadModel> {
    const now = this.readNow()
    let cached: MarketChangeCacheSnapshot | null = null
    try {
      cached = await this.options.cache.get()
    } catch {
      cached = null
    }
    const marketAssetIds = Object.freeze([
      ...new Set(this.options.mappings.map(mapping => mapping.marketAssetId))
    ])
    const cachedIds = new Set(cached?.quotes.map(quote => quote.marketAssetId) ?? [])
    if (
      cached &&
      marketAssetIds.every(marketAssetId => cachedIds.has(marketAssetId)) &&
      now - cached.fetchedAt >= 0 &&
      now - cached.fetchedAt < NETWORK_REFRESH_INTERVAL_MS
    ) {
      return materializeMarketChanges(cached, this.options.mappings, now)
    }

    const outcomes = new Map<MarketAssetId, CoinOutcome>()
    for (const batch of chunksOf(marketAssetIds, MAXIMUM_IDS_PER_REQUEST)) {
      for (const [marketAssetId, outcome] of await this.fetchBatch(batch, now)) {
        outcomes.set(marketAssetId, outcome)
      }
    }
    const next = new Map(cached?.quotes.map(quote => [quote.marketAssetId, quote]) ?? [])
    for (const [marketAssetId, outcome] of outcomes) {
      if (outcome.status === 'failed') continue
      if (outcome.status === 'unavailable') continue
      next.set(marketAssetId, outcome.quote)
    }
    const snapshot = Object.freeze({
      version: MARKET_CHANGE_CACHE_VERSION,
      fetchedAt: now,
      quotes: Object.freeze(
        [...next.values()].filter(quote => now - quote.fetchedAt <= ASSET_MARKET_CHANGE_EXPIRES_MS)
      )
    })
    try {
      await this.options.cache.put(snapshot)
    } catch {}
    return materializeMarketChanges(snapshot, this.options.mappings, now)
  }
}
