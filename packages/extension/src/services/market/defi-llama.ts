import { parseAssetId } from '@/core/chains/registry'
import { FetchHttpError, fetchWithTimeout } from '@/lib/fetch-utils'
import type { MarketAssetId } from '@/core/prices'

export const DEFI_LLAMA_PERCENTAGE_URL = 'https://coins.llama.fi/percentage'
export const DEFI_LLAMA_CURRENT_PRICE_URL = 'https://coins.llama.fi/prices/current'

const EVM_PRICE_CHAINS = new Map([
  ['eip155:1', 'ethereum'],
  ['eip155:10', 'optimism'],
  ['eip155:56', 'bsc'],
  ['eip155:100', 'xdai'],
  ['eip155:137', 'polygon'],
  ['eip155:143', 'monad'],
  ['eip155:196', 'xlayer'],
  ['eip155:8453', 'base'],
  ['eip155:9745', 'plasma'],
  ['eip155:42161', 'arbitrum'],
  ['eip155:43114', 'avax'],
  ['eip155:80094', 'berachain']
])

export function defiLlamaContractId(assetId: string): string | null {
  const { chainId, namespace, reference } = parseAssetId(assetId)
  const evmChain = EVM_PRICE_CHAINS.get(chainId)
  if (evmChain && namespace === 'erc20' && /^0x[0-9a-f]{40}$/.test(reference)) {
    return `${evmChain}:${reference}`
  }
  if (
    chainId === 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' &&
    namespace === 'token' &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(reference)
  ) {
    return `solana:${reference}`
  }
  if (chainId === 'near:mainnet' && namespace === 'nep141') {
    const account = decodeURIComponent(reference)
    if (
      /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(account) &&
      account.length >= 2 &&
      account.length <= 64
    ) {
      return `near:${account}`
    }
  }
  return null
}

export function defiLlamaMarketCoinId(marketAssetId: MarketAssetId): string {
  const aliases: Readonly<Record<string, string>> = {
    bnb: 'binancecoin',
    avalanche: 'avalanche-2'
  }
  return `coingecko:${aliases[marketAssetId] ?? marketAssetId}`
}

interface RequestOptions {
  readonly fetcher?: typeof fetch
  readonly timeoutMs: number
  readonly maxBytes: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readCoins(
  url: string | URL,
  options: RequestOptions,
  method?: 'GET'
): Promise<Record<string, unknown> | null> {
  const response = await fetchWithTimeout(url, {
    ...options,
    ...(method ? { method } : {}),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    acceptHttpErrors: 'status-only'
  })
  if (!response.ok) throw new FetchHttpError(response.status, response.statusText)
  const payload: unknown = await response.json()
  return isRecord(payload) && isRecord(payload.coins) ? payload.coins : null
}

export function readDefiLlamaPrices(
  coinIds: readonly string[],
  options: RequestOptions,
  requestMode: 'batch' | 'point' = 'batch'
): Promise<Record<string, unknown> | null> {
  const url = `${DEFI_LLAMA_CURRENT_PRICE_URL}/${coinIds.join(',')}`
  return requestMode === 'batch' ? readCoins(new URL(url), options, 'GET') : readCoins(url, options)
}

export function readDefiLlamaChanges(
  coinIds: readonly string[],
  options: RequestOptions
): Promise<Record<string, unknown> | null> {
  const url = new URL(`${DEFI_LLAMA_PERCENTAGE_URL}/${coinIds.join(',')}`)
  url.searchParams.set('period', '24h')
  return readCoins(url, options, 'GET')
}
