import Big from 'big.js'
import type { TrustedDexScreenerPool } from '@/config/asset-market-sources'
import { fetchJsonWithTimeout } from '@/lib/fetch-utils'

export const DEX_SCREENER_PAIR_URL = 'https://api.dexscreener.com/latest/dex/pairs'
export const DEX_SCREENER_TOKEN_PAIRS_URL = 'https://api.dexscreener.com/token-pairs/v1'
const MAXIMUM_TRUSTED_PAIR_COUNT = 10
const MAXIMUM_TOKEN_PAIR_COUNT = 100
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,63})(?:\.[0-9]{1,18})?$/
const PERCENT_PATTERN = /^-?(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,8})?$/

interface RequestOptions {
  readonly fetcher?: typeof fetch
  readonly timeoutMs: number
  readonly maxBytes: number
}

type PoolOutcome =
  | { readonly status: 'available'; readonly percent24h: string; readonly priceUsd: string }
  | { readonly status: 'unavailable' }

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function normalizeRemoteId(value: string): string {
  return /^0x[0-9a-fA-F]+$/.test(value) ? value.toLowerCase() : value
}

function sameRemoteId(left: unknown, right: string): boolean {
  return typeof left === 'string' && normalizeRemoteId(left) === normalizeRemoteId(right)
}

function canonicalPositiveDecimal(value: unknown, label: string): string {
  if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
  const canonical = new Big(value).toFixed()
  if (new Big(canonical).lte(0) || !DECIMAL_PATTERN.test(canonical)) {
    throw new Error(`Invalid ${label}`)
  }
  return canonical
}

function canonicalPercent(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Invalid 24-hour market change')
  }
  const canonical = new Big(value).toFixed()
  if (
    !PERCENT_PATTERN.test(canonical) ||
    new Big(canonical).lt(-100) ||
    new Big(canonical).gt(100_000)
  ) {
    throw new Error('Invalid 24-hour market change')
  }
  return canonical
}

function parsePoolResponse(value: unknown, pool: TrustedDexScreenerPool): PoolOutcome {
  if (
    !isRecord(value) ||
    !Array.isArray(value.pairs) ||
    value.pairs.length > MAXIMUM_TRUSTED_PAIR_COUNT
  ) {
    throw new Error('Invalid market change response')
  }
  const matches = value.pairs.filter(
    pair =>
      isRecord(pair) &&
      pair.chainId === pool.chainId &&
      pair.dexId === pool.dexId &&
      sameRemoteId(pair.pairAddress, pool.pairAddress)
  )
  if (matches.length !== 1) throw new Error('Trusted market pair was not returned exactly once')
  const pair = matches[0]
  if (
    !isRecord(pair.baseToken) ||
    !sameRemoteId(pair.baseToken.address, pool.baseTokenAddress) ||
    !isRecord(pair.quoteToken) ||
    !sameRemoteId(pair.quoteToken.address, pool.quoteTokenAddress) ||
    !isRecord(pair.priceChange) ||
    !isRecord(pair.liquidity) ||
    !isRecord(pair.volume)
  ) {
    throw new Error('Trusted market pair identity is invalid')
  }
  const percent24h = canonicalPercent(pair.priceChange.h24)
  const liquidityUsd = pair.liquidity.usd
  const volume24hUsd = pair.volume.h24
  if (
    percent24h === null ||
    typeof liquidityUsd !== 'number' ||
    !Number.isFinite(liquidityUsd) ||
    liquidityUsd < pool.minimumLiquidityUsd ||
    typeof volume24hUsd !== 'number' ||
    !Number.isFinite(volume24hUsd) ||
    volume24hUsd < pool.minimumVolume24hUsd
  ) {
    return Object.freeze({ status: 'unavailable' })
  }
  return Object.freeze({
    status: 'available',
    percent24h,
    priceUsd: canonicalPositiveDecimal(pair.priceUsd, 'market pair USD price')
  })
}

function readDexScreenerJson(url: string, options: RequestOptions): Promise<unknown> {
  return fetchJsonWithTimeout(url, {
    ...options,
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  })
}

export async function readDexScreenerPool(
  pool: TrustedDexScreenerPool,
  options: RequestOptions
): Promise<PoolOutcome> {
  const url = `${DEX_SCREENER_PAIR_URL}/${encodeURIComponent(pool.chainId)}/${encodeURIComponent(pool.pairAddress)}`
  return parsePoolResponse(await readDexScreenerJson(url, options), pool)
}

export async function readDexScreenerTokenPairs(
  chainId: string,
  tokenAddress: string,
  options: RequestOptions
): Promise<readonly unknown[]> {
  const url = `${DEX_SCREENER_TOKEN_PAIRS_URL}/${encodeURIComponent(chainId)}/${encodeURIComponent(tokenAddress)}`
  const value = await readDexScreenerJson(url, options)
  if (!Array.isArray(value) || value.length > MAXIMUM_TOKEN_PAIR_COUNT) {
    throw new Error('Invalid Pool discovery response')
  }
  return value
}
