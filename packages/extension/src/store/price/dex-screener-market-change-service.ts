import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { readDexScreenerPool } from '@/services/market/dex-screener'
import { parseAssetId } from '@/core/chains/registry'
import { createMarketAssetId, type MarketAssetId } from '@/core/prices'
import { ASSET_MARKET_CHANGE_EXPIRES_MS } from '@/core/prices/asset-price'
import type { AssetMarketChangeSourceMapping } from '@/core/prices/asset-market-source-mappings'
import type { TrustedDexScreenerPool } from '@/config/asset-market-sources'
import { DedupPromise } from '@/lib/async-utils'
import { FetchHttpError } from '@/lib/fetch-utils'

import {
  MARKET_CHANGE_CACHE_VERSION,
  materializeMarketChanges,
  parseMarketChangeCacheSnapshot,
  type MarketChangeCacheRepository,
  type MarketChangeCacheSnapshot,
  type MarketChangeReadModel
} from './market-change-cache'

const NETWORK_REFRESH_INTERVAL_MS = 15 * 60 * 1000
const DEFAULT_MAXIMUM_RESPONSE_BYTES = 512 * 1024
const MAXIMUM_RESPONSE_BYTES = 1024 * 1024
const REMOTE_ID_PATTERN = /^[-%:._a-zA-Z0-9]{1,256}$/

export interface DexScreenerMarketChangeServiceOptions {
  readonly mappings: readonly AssetMarketChangeSourceMapping[]
  readonly cache: MarketChangeCacheRepository
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly maximumResponseBytes?: number
}

function normalizeRemoteId(value: string): string {
  return /^0x[0-9a-fA-F]+$/.test(value) ? value.toLowerCase() : value
}

function poolKey(pool: TrustedDexScreenerPool): string {
  return `${pool.chainId}:${normalizeRemoteId(pool.pairAddress)}`
}

function hasSamePoolDefinition(
  left: TrustedDexScreenerPool,
  right: TrustedDexScreenerPool
): boolean {
  return (
    left.chainId === right.chainId &&
    left.dexId === right.dexId &&
    normalizeRemoteId(left.pairAddress) === normalizeRemoteId(right.pairAddress) &&
    normalizeRemoteId(left.baseTokenAddress) === normalizeRemoteId(right.baseTokenAddress) &&
    normalizeRemoteId(left.quoteTokenAddress) === normalizeRemoteId(right.quoteTokenAddress) &&
    left.minimumLiquidityUsd === right.minimumLiquidityUsd &&
    left.minimumVolume24hUsd === right.minimumVolume24hUsd
  )
}

export class DexScreenerMarketChangeService {
  private readonly options: Required<
    Pick<DexScreenerMarketChangeServiceOptions, 'now' | 'timeoutMs' | 'maximumResponseBytes'>
  > &
    Pick<DexScreenerMarketChangeServiceOptions, 'mappings' | 'cache' | 'fetch'>
  private readonly refreshGate = new DedupPromise<MarketChangeReadModel>()

  constructor(options: DexScreenerMarketChangeServiceOptions) {
    if (
      !Array.isArray(options.mappings) ||
      options.mappings.length === 0 ||
      options.mappings.length > 100
    ) {
      throw new Error('Market change service requires bounded source mappings')
    }
    const mappings = options.mappings.map(mapping => {
      const pool = { ...mapping.pool }
      if (
        !REMOTE_ID_PATTERN.test(pool.chainId) ||
        !REMOTE_ID_PATTERN.test(pool.dexId) ||
        !REMOTE_ID_PATTERN.test(pool.pairAddress) ||
        !REMOTE_ID_PATTERN.test(pool.baseTokenAddress) ||
        !REMOTE_ID_PATTERN.test(pool.quoteTokenAddress) ||
        !Number.isFinite(pool.minimumLiquidityUsd) ||
        pool.minimumLiquidityUsd < 0 ||
        !Number.isFinite(pool.minimumVolume24hUsd) ||
        pool.minimumVolume24hUsd < 0
      ) {
        throw new Error('Invalid trusted market change mapping')
      }
      return Object.freeze({
        assetId: parseAssetId(mapping.assetId).id,
        marketAssetId: createMarketAssetId(mapping.marketAssetId),
        pool: Object.freeze(pool)
      })
    })
    const poolByMarketAsset = new Map<MarketAssetId, TrustedDexScreenerPool>()
    for (const mapping of mappings) {
      const existing = poolByMarketAsset.get(mapping.marketAssetId)
      if (existing !== undefined && !hasSamePoolDefinition(existing, mapping.pool)) {
        throw new Error('Conflicting market change pool mapping')
      }
      poolByMarketAsset.set(mapping.marketAssetId, mapping.pool)
    }
    if (new Set(mappings.map(mapping => mapping.assetId)).size !== mappings.length) {
      throw new Error('Duplicate market change asset mapping')
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    const maximumResponseBytes = options.maximumResponseBytes ?? DEFAULT_MAXIMUM_RESPONSE_BYTES
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
      throw new Error('Invalid market change timeout')
    }
    if (
      !Number.isSafeInteger(maximumResponseBytes) ||
      maximumResponseBytes < 1_024 ||
      maximumResponseBytes > MAXIMUM_RESPONSE_BYTES
    ) {
      throw new Error('Invalid market change response limit')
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
      return materializeMarketChanges(
        parseMarketChangeCacheSnapshot(await this.options.cache.get()),
        this.options.mappings,
        now
      )
    } catch {
      return materializeMarketChanges(null, this.options.mappings, now)
    }
  }

  refresh(targeted = false): Promise<MarketChangeReadModel> {
    return this.refreshGate.run(() => this.refreshOnce(targeted))
  }

  private readNow(): number {
    const now = this.options.now()
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid market change clock')
    return now
  }

  private async fetchPool(pool: TrustedDexScreenerPool) {
    try {
      return await readDexScreenerPool(pool, {
        fetcher: this.options.fetch,
        timeoutMs: this.options.timeoutMs,
        maxBytes: this.options.maximumResponseBytes
      })
    } catch (error) {
      console.warn(
        `[Asset Prices] DEX Screener refresh failed for ${pool.chainId}:`,
        error instanceof FetchHttpError
          ? `HTTP ${error.status}`
          : error instanceof Error
            ? error.message
            : 'Unknown error'
      )
      return Object.freeze({ status: 'failed' as const })
    }
  }

  private async refreshOnce(targeted: boolean): Promise<MarketChangeReadModel> {
    const now = this.readNow()
    let cached: MarketChangeCacheSnapshot | null = null
    try {
      cached = parseMarketChangeCacheSnapshot(await this.options.cache.get())
    } catch {
      cached = null
    }
    if (
      cached &&
      now - cached.fetchedAt >= 0 &&
      now - cached.fetchedAt < NETWORK_REFRESH_INTERVAL_MS &&
      (!targeted ||
        this.options.mappings.every(mapping =>
          cached.quotes.some(quote => quote.marketAssetId === mapping.marketAssetId)
        ))
    ) {
      return materializeMarketChanges(cached, this.options.mappings, now)
    }

    const pools = new Map<string, TrustedDexScreenerPool>()
    for (const mapping of this.options.mappings) pools.set(poolKey(mapping.pool), mapping.pool)
    const outcomes = new Map(
      await Promise.all(
        [...pools.entries()].map(async ([key, pool]) => [key, await this.fetchPool(pool)] as const)
      )
    )
    const next = new Map(cached?.quotes.map(quote => [quote.marketAssetId, quote]) ?? [])
    const marketMappings = new Map(
      this.options.mappings.map(mapping => [mapping.marketAssetId, mapping])
    )
    for (const mapping of marketMappings.values()) {
      const outcome = outcomes.get(poolKey(mapping.pool))
      if (!outcome || outcome.status === 'failed') continue
      if (outcome.status === 'unavailable') {
        next.delete(mapping.marketAssetId)
        continue
      }
      next.set(
        mapping.marketAssetId,
        Object.freeze({
          marketAssetId: mapping.marketAssetId,
          percent24h: outcome.percent24h,
          observedPriceUsd: outcome.priceUsd,
          fetchedAt: now
        })
      )
    }
    const snapshot = Object.freeze({
      version: MARKET_CHANGE_CACHE_VERSION,
      fetchedAt: targeted ? (cached?.fetchedAt ?? 0) : now,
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
