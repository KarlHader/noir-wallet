import { formatSymbol } from '@/lib/format'

export interface SwapReceiveSearchFields {
  readonly symbol?: string
  readonly name?: string
  readonly contractAddress?: string | null
  readonly assetId?: string
  readonly searchTerms?: readonly string[]
}

const NEAR_WRAP_PROTOCOL_ASSET_ID = 'nep141:wrap.near'
const NEAR_WRAP_ADDRESS = 'wrap.near'

/** Fields needed to recognize a NEAR-chain wrap.near receipt. The quote token is not rewritten. */
export interface SwapReceiveSymbolToken {
  readonly symbol?: string
  readonly name?: string
  readonly blockchain?: string
  readonly rheaChainId?: string
  readonly assetId?: string
  readonly rheaAddress?: string
  readonly contractAddress?: string | null
  readonly isNative?: boolean
  readonly searchTerms?: readonly string[]
}

function isNearChain(token: SwapReceiveSymbolToken): boolean {
  return token.blockchain?.toLowerCase() === 'near' || token.rheaChainId?.toLowerCase() === 'near'
}

function isWrapNearProtocolAsset(assetId: string | undefined): boolean {
  return (
    assetId === NEAR_WRAP_PROTOCOL_ASSET_ID ||
    assetId?.endsWith(`/${NEAR_WRAP_PROTOCOL_ASSET_ID}`) === true
  )
}

function isWrapNearAddress(address: string | null | undefined): boolean {
  const normalized = address?.toLowerCase()
  return normalized === NEAR_WRAP_ADDRESS || normalized === NEAR_WRAP_PROTOCOL_ASSET_ID
}

/**
 * Public Swap pays native NEAR when the quoted destination is wrap.near.
 * The catalog row and quote asset stay `nep141:wrap.near`.
 */
export function isNearWrapReceiveToken(token: SwapReceiveSymbolToken | null | undefined): boolean {
  if (!token) return false
  const protocolAsset = isWrapNearProtocolAsset(token.assetId)
  const wrapAddress =
    isWrapNearAddress(token.rheaAddress) || isWrapNearAddress(token.contractAddress)
  if (!protocolAsset && !wrapAddress) return false
  if (isNearChain(token)) return true
  const chainKnown = Boolean(token.blockchain || token.rheaChainId)
  return !chainKnown && protocolAsset
}

/** Receive label for a swap destination. Other tokens keep `formatSymbol`. */
export function formatSwapReceiveSymbol(token: SwapReceiveSymbolToken | null | undefined): string {
  if (!token) return ''
  if (isNearWrapReceiveToken(token)) return 'NEAR'
  return formatSymbol(token.symbol)
}

/**
 * Destination search keeps the catalog symbol, so NEAR and wNEAR both find the one receive row.
 */
export function swapReceiveTokenSearchFields(
  token: SwapReceiveSymbolToken
): SwapReceiveSearchFields {
  if (!isNearWrapReceiveToken(token)) return token
  return {
    symbol: token.symbol,
    name: token.name,
    contractAddress: token.contractAddress,
    assetId: token.assetId,
    searchTerms: [token.symbol, 'NEAR', 'wNEAR', ...(token.searchTerms ?? [])].filter(
      (term): term is string => Boolean(term)
    )
  }
}

function isSameWrapReceiveRow(
  token: SwapReceiveSymbolToken,
  selected: SwapReceiveSymbolToken
): boolean {
  const address = (row: SwapReceiveSymbolToken) => row.rheaAddress ?? row.contractAddress ?? ''
  return (
    token.assetId === selected.assetId &&
    (token.blockchain ?? '') === (selected.blockchain ?? '') &&
    address(token) === address(selected) &&
    (token.isNative === true) === (selected.isNative === true)
  )
}

/**
 * Same-chain destinations include the From catalog, which has both native NEAR and wNEAR.
 * Both quote wrap.near and both arrive as native NEAR, so the receive list keeps one row.
 * The current selection is kept so its quote `isNative` does not change.
 */
export function collapseNearWrapReceiveTokens<T extends SwapReceiveSymbolToken>(
  tokens: readonly T[],
  selected?: T | null
): readonly T[] {
  let keptIndex = -1
  const drop = new Set<number>()
  tokens.forEach((token, index) => {
    if (!isNearWrapReceiveToken(token)) return
    if (keptIndex === -1) {
      keptIndex = index
      return
    }
    const kept = tokens[keptIndex]
    const selectedMatches =
      selected && isNearWrapReceiveToken(selected)
        ? [token, kept].find(candidate => isSameWrapReceiveRow(candidate, selected))
        : undefined
    if (selectedMatches === token) {
      drop.add(keptIndex)
      keptIndex = index
      return
    }
    if (selectedMatches === kept) {
      drop.add(index)
      return
    }
    if (kept.isNative === true && token.isNative !== true) {
      drop.add(keptIndex)
      keptIndex = index
      return
    }
    drop.add(index)
  })
  if (drop.size === 0) return tokens
  return tokens.filter((_, index) => !drop.has(index))
}
