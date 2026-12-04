import Big from 'big.js'
import type { QuoteBinding } from '@/types/wallet'
import { fetchWithTimeout } from '@/lib/fetch-utils'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import type { OneClickViewer } from './near-intents/one-click-order'

const INTENTS_API_BASE = 'https://api.rhea.finance/api/1click'

export interface SwapToken {
  assetId: string
  blockchain: string
  contractAddress?: string | null
  decimals: number
  icon?: string | null
  price: number
  priceUpdatedAt: string
  symbol: string
  name?: string
  coingeckoId?: string | null
  coingeckoIcon?: string | null
}

export function resolveSwapTokenIconUrl(token: SwapToken): string | undefined {
  return token.icon ?? token.coingeckoIcon ?? undefined
}

export interface QuoteParams {
  originAsset: string
  destinationAsset: string
  amount: string
  refundTo: string
  recipient: string
  slippageTolerance?: number
  validateQuoteRequest?: boolean
  viewer: OneClickViewer | null
  signal?: AbortSignal
}

export interface QuoteResult {
  quoteStatus: 'success' | 'error'
  message?: string
  quoteSuccessResult?: {
    quote: {
      amountIn: string
      amountOut: string
      minAmountOut: string
      amountInFormatted: string
      amountOutFormatted: string
      amountInUsd?: string
      amountOutUsd?: string
      depositAddress: string
      depositMemo?: string
      deadline: string
    }
  }
}

export type SwapStatusType =
  | 'KNOWN_DEPOSIT_TX'
  | 'PENDING_DEPOSIT'
  | 'INCOMPLETE_DEPOSIT'
  | 'PROCESSING'
  | 'SUCCESS'
  | 'REFUNDED'
  | 'FAILED'

export interface SwapStatus {
  status: SwapStatusType
  swapDetails?: {
    amountOutFormatted?: string
    originChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
    destinationChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
  }
  originAsset?: string
  destinationAsset?: string
}

export function evaluateIntentsStatusQuoteBinding(
  binding: QuoteBinding,
  status: SwapStatus,
  destinationDecimals?: number
): 'valid' | 'mismatch' | 'unknown' {
  if (binding.originAsset && status.originAsset && status.originAsset !== binding.originAsset) {
    return 'mismatch'
  }
  if (
    binding.destinationAsset &&
    status.destinationAsset &&
    status.destinationAsset !== binding.destinationAsset
  ) {
    return 'mismatch'
  }
  const actualAmount = status.swapDetails?.amountOutFormatted
  if (!binding.minAmountOut || !actualAmount) return 'valid'
  if (
    destinationDecimals === undefined ||
    !Number.isSafeInteger(destinationDecimals) ||
    destinationDecimals < 0 ||
    !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(actualAmount)
  ) {
    return 'unknown'
  }
  return new Big(actualAmount).times(new Big(10).pow(destinationDecimals)).lt(binding.minAmountOut)
    ? 'mismatch'
    : 'valid'
}

export const MAX_TOKEN_COUNT = 4_096
const MAX_TOKEN_CLOCK_SKEW_MS = 5 * 60 * 1000

export function isSwapTokenRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function readTokenString(value: unknown, label: string, maximumLength: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximumLength ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value)
  ) {
    throw new Error(`Invalid Swap token ${label}`)
  }
  return value
}

function readNullableTokenString(
  value: unknown,
  label: string,
  maximumLength: number
): string | null | undefined {
  if (value === undefined || value === null) return value
  return readTokenString(value, label, maximumLength)
}

function parseSwapToken(value: unknown, now: number): SwapToken {
  if (!isSwapTokenRecord(value)) throw new Error('Invalid Swap token')
  const assetId = readTokenString(value.assetId, 'asset ID', 512)
  const blockchain = readTokenString(value.blockchain, 'blockchain', 64)
  const symbol = readTokenString(value.symbol, 'symbol', 64)
  const decimals = value.decimals
  if (!Number.isSafeInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 255) {
    throw new Error('Invalid Swap token decimals')
  }
  if (typeof value.price !== 'number' || !Number.isFinite(value.price) || value.price < 0) {
    throw new Error('Invalid Swap token price')
  }
  const priceUpdatedAt = readTokenString(value.priceUpdatedAt, 'price timestamp', 64)
  const parsedTimestamp = Date.parse(priceUpdatedAt)
  if (
    !Number.isSafeInteger(parsedTimestamp) ||
    parsedTimestamp < 0 ||
    parsedTimestamp > now + MAX_TOKEN_CLOCK_SKEW_MS
  ) {
    throw new Error('Invalid Swap token price timestamp')
  }
  const contractAddress = readNullableTokenString(value.contractAddress, 'contract address', 256)
  const coingeckoId = readNullableTokenString(value.coingeckoId, 'CoinGecko ID', 128)
  const coingeckoIcon = readNullableTokenString(value.coingeckoIcon, 'CoinGecko icon URL', 2_048)
  if (
    coingeckoIcon !== undefined &&
    coingeckoIcon !== null &&
    !isCoinGeckoImageUrl(coingeckoIcon)
  ) {
    throw new Error('Invalid Swap token CoinGecko icon URL')
  }
  const icon = readNullableTokenString(value.icon === '' ? null : value.icon, 'icon URL', 2_048)
  if (icon !== undefined && icon !== null && !icon.startsWith('https://')) {
    throw new Error('Invalid Swap token icon URL')
  }
  return Object.freeze({
    assetId,
    blockchain,
    decimals: decimals as number,
    price: value.price,
    priceUpdatedAt,
    symbol,
    ...(contractAddress === undefined ? {} : { contractAddress }),
    ...(coingeckoId === undefined ? {} : { coingeckoId }),
    ...(coingeckoIcon === undefined ? {} : { coingeckoIcon }),
    ...(icon === undefined ? {} : { icon })
  })
}

export function isCoinGeckoImageUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'coin-images.coingecko.com' &&
      url.username === '' &&
      url.password === '' &&
      url.pathname.startsWith('/coins/images/')
    )
  } catch {
    return false
  }
}

export function parseSwapTokenCatalogResponse(value: unknown, now = Date.now()): SwapToken[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TOKEN_COUNT) {
    throw new Error('Invalid Swap token catalog')
  }
  const tokens = value.map(token => parseSwapToken(token, now))
  if (new Set(tokens.map(token => token.assetId)).size !== tokens.length) {
    throw new Error('Duplicate Swap token asset ID')
  }
  return tokens
}

export type SwapIconRefreshState = Readonly<
  Record<
    string,
    Readonly<{
      nextAttemptAt: number
      failures: number
    }>
  >
>

export function isZecToken(token: SwapToken | null): boolean {
  if (!token) return false
  return token.blockchain === 'zec' || token.blockchain === 'zcash'
}

export async function postExactNearIntentsQuote(
  body: object,
  signal?: AbortSignal
): Promise<unknown> {
  assertMainnetProtocolFeature('Swap')
  const response = await fetchWithTimeout(`${INTENTS_API_BASE}/quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs: 20000,
    maxBytes: 1024 * 1024,
    signal
  })
  return response.json() as unknown
}
