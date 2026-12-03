import {
  ASSET_PRICE_EXPIRES_MS,
  ASSET_PRICE_FRESH_MS,
  ASSET_PRICE_QUOTE_SOURCES,
  normalizeUsdPrice,
  type AssetPriceQuote
} from '@/core/prices/asset-price'
import { defiLlamaContractId, readDefiLlamaPrices } from '@/services/market/defi-llama'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function readDefiLlamaSwapPrice(
  assetId: string,
  decimals: number,
  now: () => number,
  fetcher?: typeof fetch
): Promise<AssetPriceQuote | null> {
  const coinId = defiLlamaContractId(assetId)
  if (!coinId) return null
  const coins = await readDefiLlamaPrices(
    [coinId],
    {
      maxBytes: 16 * 1024,
      timeoutMs: 4_000,
      fetcher
    },
    'point'
  )
  if (!coins || !Object.prototype.hasOwnProperty.call(coins, coinId)) return null
  const row = coins[coinId]
  if (
    !isRecord(row) ||
    row.decimals !== decimals ||
    typeof row.price !== 'number' ||
    typeof row.timestamp !== 'number' ||
    typeof row.confidence !== 'number' ||
    !Number.isFinite(row.confidence) ||
    row.confidence < 0.7 ||
    row.confidence > 1
  ) {
    return null
  }
  const priceUsd = normalizeUsdPrice(row.price)
  const sourceUpdatedAt = row.timestamp * 1_000
  const fetchedAt = now()
  const age = fetchedAt - sourceUpdatedAt
  if (
    !priceUsd ||
    !Number.isSafeInteger(sourceUpdatedAt) ||
    sourceUpdatedAt <= 0 ||
    age < -ASSET_PRICE_FRESH_MS ||
    age > ASSET_PRICE_EXPIRES_MS
  ) {
    return null
  }
  return Object.freeze({
    assetId,
    source: ASSET_PRICE_QUOTE_SOURCES.defiLlama,
    priceUsd,
    sourceUpdatedAt,
    fetchedAt,
    freshness: age <= ASSET_PRICE_FRESH_MS ? 'fresh' : 'stale'
  })
}
