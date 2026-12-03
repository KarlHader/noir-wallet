import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/services/rhea-swap/rhea-swap-model'
import { RheaSwapHttpError } from '@/core/services/rhea-swap/rhea-swap-error'
import type { SwapTokenListItem } from '@/core/services/rhea-swap/rhea-swap-protocol'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function isNativeToken(
  row: Record<string, unknown>,
  chain: string,
  blockchain: string,
  assetId: string,
  rawAddress: string | null,
  symbol: string
): boolean {
  if (row.isNative === true) return true
  const address = (rawAddress ?? '').toLowerCase()
  if (/^[1-9]\d*$/.test(chain)) {
    return (
      address === '0x0000000000000000000000000000000000000000' ||
      address === '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' ||
      ((blockchain === 'pol' || blockchain === 'polygon') &&
        address === '0x0000000000000000000000000000000000001010')
    )
  }
  if (chain === 'solana')
    return (
      address === '11111111111111111111111111111111' ||
      assetId.toLowerCase() === 'nep141:sol.omft.near'
    )
  if (chain === 'tron') return symbol.toUpperCase() === 'TRX'
  if (chain === 'sui') return address.endsWith('::sui::sui')
  if (chain === 'aptos') {
    if (readString(row.coinType)?.toLowerCase() === '0x1::aptos_coin::aptoscoin') return true
    return /^0x0*a$/i.test(address)
  }
  return false
}

function normalizeRows(rows: unknown[], chainId: number): SwapTokenListItem[] {
  const descriptor = RHEA_SWAP_CHAIN_CATALOG.find(chain => chain.tokenListChainId === chainId)
  const chain = descriptor?.apiChainId ?? String(chainId)
  const tokens: SwapTokenListItem[] = []
  for (const value of rows) {
    if (!isRecord(value)) continue
    const assetId =
      readString(value.assetId) ??
      readString(value.address) ??
      readString(value.contractAddress) ??
      readString(value.coinType)
    const symbol = readString(value.symbol)
    const decimals =
      typeof value.decimals === 'number'
        ? value.decimals
        : typeof value.decimals === 'string' && value.decimals.trim()
          ? Number(value.decimals)
          : NaN
    if (!assetId || !symbol || !Number.isInteger(decimals) || decimals < 0) continue
    const blockchain =
      readString(value.blockchain)?.toLowerCase() ?? descriptor?.blockchain ?? String(chainId)
    const rawAddress =
      readString(value.contractAddress) ?? readString(value.address) ?? readString(value.coinType)
    const isNative = isNativeToken(value, chain, blockchain, assetId, rawAddress, symbol)
    const sources = Array.isArray(value.sources)
      ? value.sources.filter(
          (source): source is string => typeof source === 'string' && source.trim().length > 0
        )
      : readString(value.platform)
        ? [readString(value.platform)!]
        : []
    tokens.push({
      chain: chain as SwapTokenListItem['chain'],
      address: assetId,
      symbol,
      decimals,
      isNative,
      tokenListChainId: chainId,
      blockchain,
      assetId,
      contractAddress: isNative ? null : rawAddress,
      coinType: readString(value.coinType),
      name: readString(value.name),
      logoURI: readString(value.logoURI),
      price: null,
      priceUpdatedAt: null,
      sources,
      raw: { address: value.address }
    })
  }
  if (rows.length > 0 && tokens.length === 0) {
    throw new RheaSwapHttpError('INVALID_API_RESPONSE', 'tokens', 'Token catalog has no valid rows')
  }
  return tokens
}

export function normalizeFromTokenList(raw: unknown, chainId: number): SwapTokenListItem[] {
  if (!isRecord(raw)) {
    throw new RheaSwapHttpError('INVALID_API_RESPONSE', 'tokens', 'Source token catalog is invalid')
  }
  return normalizeRows(Object.values(raw), chainId)
}

export function normalizeCrossChainToTokenList(raw: unknown, chainId: number): SwapTokenListItem[] {
  if (!isRecord(raw) || !Array.isArray(raw.tokens)) {
    throw new RheaSwapHttpError(
      'INVALID_API_RESPONSE',
      'tokens',
      'Destination token catalog is invalid'
    )
  }
  return normalizeRows(raw.tokens, chainId)
}
