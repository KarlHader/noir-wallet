import Big from 'big.js'
import { FetchHttpError, fetchWithTimeout } from '@/lib/fetch-utils'
import type { AssetMarketHistorySourceMapping } from '@/core/prices/asset-market-source-mappings'
import type {
  AssetMarketHistoryPoint,
  AssetMarketHistoryRange,
  AssetMarketHistorySource,
  MarketAssetId
} from '@/core/prices'
import { COIN_GECKO_ASSET_PLATFORMS_URL } from '@/core/prices/coingecko-platform-catalog'

export const COINMARKETCAP_KEYLESS_KLINE_URL =
  'https://pro-api.coinmarketcap.com/public-api/v1/k-line/points'
export const GECKO_TERMINAL_POOL_OHLCV_URL = 'https://api.geckoterminal.com/api/v2/networks'
export const COIN_GECKO_MARKET_CHART_URL = 'https://api.coingecko.com/api/v3/coins'
const MAXIMUM_RAW_HISTORY_POINTS = 20_000
const MAXIMUM_HISTORY_POINTS = 100
const MAXIMUM_PLATFORM_RESPONSE_BYTES = 1024 * 1024
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,63})(?:\.[0-9]{1,18})?$/

export class UnsupportedAssetMarketHistoryError extends Error {
  constructor() {
    super('Market history is unavailable for this asset')
    this.name = 'UnsupportedAssetMarketHistoryError'
  }
}

const RANGE_QUERY: Readonly<
  Record<AssetMarketHistoryRange, Readonly<{ interval: string; limit: number }>>
> = Object.freeze({
  '1d': Object.freeze({ interval: '1h', limit: 24 }),
  '1w': Object.freeze({ interval: '4h', limit: 42 }),
  '1m': Object.freeze({ interval: '1d', limit: 30 }),
  '3m': Object.freeze({ interval: '3d', limit: 30 }),
  '1y': Object.freeze({ interval: '1w', limit: 52 }),
  all: Object.freeze({ interval: '1m', limit: 60 })
})

const COIN_GECKO_RANGE_QUERY: Readonly<
  Record<AssetMarketHistoryRange, Readonly<{ days: string; interval: 'hourly' | 'daily' }>>
> = Object.freeze({
  '1d': Object.freeze({ days: '1', interval: 'hourly' }),
  '1w': Object.freeze({ days: '7', interval: 'hourly' }),
  '1m': Object.freeze({ days: '30', interval: 'daily' }),
  '3m': Object.freeze({ days: '90', interval: 'daily' }),
  '1y': Object.freeze({ days: '365', interval: 'daily' }),
  all: Object.freeze({ days: 'max', interval: 'daily' })
})

const GECKO_RANGE_QUERY: Readonly<
  Partial<
    Record<
      AssetMarketHistoryRange,
      Readonly<{ timeframe: 'hour' | 'day'; aggregate: 1 | 4; limit: number }>
    >
  >
> = Object.freeze({
  '1d': Object.freeze({ timeframe: 'hour', aggregate: 1, limit: 24 }),
  '1w': Object.freeze({ timeframe: 'hour', aggregate: 4, limit: 42 }),
  '1m': Object.freeze({ timeframe: 'day', aggregate: 1, limit: 30 }),
  '3m': Object.freeze({ timeframe: 'day', aggregate: 1, limit: 90 })
})

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readTimestamp(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`Invalid ${label}`)
  return value as number
}

export function normalizeMarketHistoryPrice(value: unknown): string {
  if ((typeof value !== 'number' && typeof value !== 'string') || !new Big(value).gt(0)) {
    throw new Error('Invalid market history price')
  }
  const canonical = new Big(value).toFixed(18).replace(/\.?0+$/, '')
  if (!DECIMAL_PATTERN.test(canonical)) throw new Error('Invalid market history price')
  return canonical
}

function readCoinMarketCapPoints(value: unknown): readonly AssetMarketHistoryPoint[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 100) {
    throw new Error('Invalid market history points')
  }
  const points = value.map(item => {
    if (!Array.isArray(item) || item.length < 3) throw new Error('Invalid market history point')
    return Object.freeze({
      priceUsd: normalizeMarketHistoryPrice(item[0]),
      timestamp: readTimestamp(item[2], 'market history point timestamp')
    })
  })
  if (points.some((point, index) => index > 0 && point.timestamp <= points[index - 1].timestamp)) {
    throw new Error('Market history points must be ordered')
  }
  return Object.freeze(points)
}

function parseCoinMarketCapResponse(value: unknown): readonly AssetMarketHistoryPoint[] {
  if (!isRecord(value) || !isRecord(value.status))
    throw new Error('Invalid market history response')
  if (value.status.error_code !== 0 && value.status.error_code !== '0') {
    throw new Error('Market history endpoint rejected the request')
  }
  return readCoinMarketCapPoints(value.data)
}

function parseGeckoTerminalResponse(value: unknown): readonly AssetMarketHistoryPoint[] {
  if (
    !isRecord(value) ||
    !isRecord(value.data) ||
    !isRecord(value.data.attributes) ||
    !Array.isArray(value.data.attributes.ohlcv_list)
  ) {
    throw new Error('Invalid GeckoTerminal market history response')
  }
  const rows = value.data.attributes.ohlcv_list
  if (rows.length < 2 || rows.length > 100) {
    throw new Error('Invalid GeckoTerminal market history points')
  }
  const points = rows.map(row => {
    if (!Array.isArray(row) || row.length !== 6) {
      throw new Error('Invalid GeckoTerminal market history point')
    }
    const timestampSeconds = readTimestamp(row[0], 'GeckoTerminal market history timestamp')
    return Object.freeze({
      timestamp: timestampSeconds * 1_000,
      priceUsd: normalizeMarketHistoryPrice(row[4])
    })
  })
  points.sort((left, right) => left.timestamp - right.timestamp)
  if (points.some((point, index) => index > 0 && point.timestamp <= points[index - 1].timestamp)) {
    throw new Error('GeckoTerminal market history points must be ordered')
  }
  return Object.freeze(points)
}

function limitHistoryPoints(
  points: readonly AssetMarketHistoryPoint[]
): readonly AssetMarketHistoryPoint[] {
  if (points.length <= MAXIMUM_HISTORY_POINTS) return Object.freeze([...points])
  return Object.freeze(
    Array.from(
      { length: MAXIMUM_HISTORY_POINTS },
      (_, index) => points[Math.round((index * (points.length - 1)) / (MAXIMUM_HISTORY_POINTS - 1))]
    )
  )
}

function parseCoinGeckoMarketChartResponse(value: unknown): readonly AssetMarketHistoryPoint[] {
  if (!isRecord(value) || !Array.isArray(value.prices)) {
    throw new Error('Invalid CoinGecko market history response')
  }
  if (value.prices.length < 2 || value.prices.length > MAXIMUM_RAW_HISTORY_POINTS) {
    throw new Error('Invalid CoinGecko market history points')
  }
  const points = value.prices.map(row => {
    if (!Array.isArray(row) || row.length !== 2) {
      throw new Error('Invalid CoinGecko market history point')
    }
    return Object.freeze({
      timestamp: readTimestamp(row[0], 'CoinGecko market history timestamp'),
      priceUsd: normalizeMarketHistoryPrice(row[1])
    })
  })
  if (points.some((point, index) => index > 0 && point.timestamp <= points[index - 1].timestamp)) {
    throw new Error('CoinGecko market history points must be ordered')
  }
  return limitHistoryPoints(points)
}

interface MarketHistoryRequestOptions {
  readonly fetcher?: typeof fetch
  readonly timeoutMs: number
  readonly maxBytes: number
}

export class MarketHistoryProvider {
  constructor(private readonly options: MarketHistoryRequestOptions) {}

  readCoinGeckoPlatforms(): Promise<unknown> {
    return this.fetchJson(new URL(COIN_GECKO_ASSET_PLATFORMS_URL), MAXIMUM_PLATFORM_RESPONSE_BYTES)
  }

  async readHistory(
    mapping: AssetMarketHistorySourceMapping,
    range: AssetMarketHistoryRange,
    resolvePlatform: (chainId: string) => Promise<string | null>
  ): Promise<
    Readonly<{ source: AssetMarketHistorySource; points: readonly AssetMarketHistoryPoint[] }>
  > {
    const geckoQuery = GECKO_RANGE_QUERY[range]
    if (mapping.primary && geckoQuery) {
      try {
        return Object.freeze({
          source: 'geckoterminal-keyless',
          points: await this.fetchGeckoTerminal(mapping, geckoQuery)
        })
      } catch (error) {
        if (mapping.fallback.source === 'coingecko-contract') {
          console.warn('[Asset Prices] GeckoTerminal history failed; using contract fallback')
        } else {
          console.warn(
            `[Asset Prices] GeckoTerminal history failed for ${mapping.marketAssetId}; using fallback:`,
            error instanceof FetchHttpError
              ? `HTTP ${error.status}`
              : error instanceof Error
                ? error.message
                : 'Unknown error'
          )
        }
      }
    }
    if (mapping.fallback.source === 'coinmarketcap') {
      try {
        return Object.freeze({
          source: 'coinmarketcap-keyless' as const,
          points: await this.fetchCoinMarketCap(mapping, range)
        })
      } catch (error) {
        if (!mapping.backupCoinGeckoId || range === 'all') throw error
        return Object.freeze({
          source: 'coingecko-keyless' as const,
          points: await this.fetchCoinGeckoId(mapping.backupCoinGeckoId, range)
        })
      }
    }
    return Object.freeze({
      source: 'coingecko-keyless' as const,
      points:
        mapping.fallback.source === 'coingecko-contract'
          ? await this.fetchCoinGeckoContract(mapping, range, resolvePlatform)
          : await this.fetchCoinGecko(mapping, range)
    })
  }

  private async fetchGeckoTerminal(
    mapping: AssetMarketHistorySourceMapping,
    query: Readonly<{ timeframe: 'hour' | 'day'; aggregate: 1 | 4; limit: number }>
  ): Promise<readonly AssetMarketHistoryPoint[]> {
    if (!mapping.primary) throw new Error('Missing GeckoTerminal market history source')
    const url = new URL(
      `${GECKO_TERMINAL_POOL_OHLCV_URL}/${mapping.primary.network}/pools/${encodeURIComponent(mapping.primary.poolAddress)}/ohlcv/${query.timeframe}`
    )
    url.searchParams.set('aggregate', String(query.aggregate))
    url.searchParams.set('limit', String(query.limit))
    url.searchParams.set('currency', 'usd')
    url.searchParams.set('token', mapping.primary.token)
    return parseGeckoTerminalResponse(await this.fetchJson(url))
  }

  private async fetchCoinMarketCap(
    mapping: AssetMarketHistorySourceMapping,
    range: AssetMarketHistoryRange
  ): Promise<readonly AssetMarketHistoryPoint[]> {
    if (mapping.fallback.source !== 'coinmarketcap') {
      throw new Error('Missing CoinMarketCap market history source')
    }
    const query = RANGE_QUERY[range]
    const url = new URL(COINMARKETCAP_KEYLESS_KLINE_URL)
    url.searchParams.set('platform', mapping.fallback.platform)
    url.searchParams.set('address', mapping.fallback.address)
    url.searchParams.set('interval', query.interval)
    url.searchParams.set('limit', String(query.limit))
    url.searchParams.set('unit', 'usd')
    url.searchParams.set('pm', 'price')
    return parseCoinMarketCapResponse(await this.fetchJson(url))
  }

  private async fetchCoinGecko(
    mapping: AssetMarketHistorySourceMapping,
    range: AssetMarketHistoryRange
  ): Promise<readonly AssetMarketHistoryPoint[]> {
    if (mapping.fallback.source !== 'coingecko') {
      throw new Error('Missing CoinGecko market history source')
    }
    return this.fetchCoinGeckoId(mapping.fallback.coinId, range)
  }

  private async fetchCoinGeckoId(
    coinId: MarketAssetId,
    range: AssetMarketHistoryRange
  ): Promise<readonly AssetMarketHistoryPoint[]> {
    const query = COIN_GECKO_RANGE_QUERY[range]
    const url = new URL(`${COIN_GECKO_MARKET_CHART_URL}/${encodeURIComponent(coinId)}/market_chart`)
    url.searchParams.set('vs_currency', 'usd')
    url.searchParams.set('days', query.days)
    url.searchParams.set('interval', query.interval)
    url.searchParams.set('precision', 'full')
    return parseCoinGeckoMarketChartResponse(await this.fetchJson(url))
  }

  private async fetchCoinGeckoContract(
    mapping: AssetMarketHistorySourceMapping,
    range: AssetMarketHistoryRange,
    resolvePlatform: (chainId: string) => Promise<string | null>
  ): Promise<readonly AssetMarketHistoryPoint[]> {
    if (mapping.fallback.source !== 'coingecko-contract') {
      throw new Error('Missing CoinGecko contract market history source')
    }
    const platformId = await resolvePlatform(mapping.fallback.chainId)
    if (platformId === null) throw new UnsupportedAssetMarketHistoryError()
    const url = new URL(
      `${COIN_GECKO_MARKET_CHART_URL}/${encodeURIComponent(platformId)}/contract/${encodeURIComponent(mapping.fallback.contractAddress)}/market_chart`
    )
    url.searchParams.set('vs_currency', 'usd')
    url.searchParams.set('days', range === 'all' ? '365' : COIN_GECKO_RANGE_QUERY[range].days)
    url.searchParams.set('precision', 'full')
    return parseCoinGeckoMarketChartResponse(await this.fetchJson(url, this.options.maxBytes, true))
  }

  private async fetchJson(
    url: URL,
    maxBytes = this.options.maxBytes,
    unsupportedOn404 = false
  ): Promise<unknown> {
    const response = await fetchWithTimeout(url, {
      ...this.options,
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      maxBytes,
      acceptHttpErrors: 'status-only'
    })
    if (!response.ok) {
      if (unsupportedOn404 && response.status === 404)
        throw new UnsupportedAssetMarketHistoryError()
      throw new FetchHttpError(response.status, response.statusText)
    }
    return response.json()
  }
}
