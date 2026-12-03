import Big from 'big.js'
import { fetchOneClickTokenCatalog } from '@/services/swap/one-click-token-catalog'
import { isDeprecatedIntentsToken } from '@/core/services/intents-evm-assets'
import type { AssetPriceSourceMapping } from '@/core/prices/asset-market-mappings'
import type { OneClickContractAssetPriceSourceMapping } from '@/core/prices/user-asset-price-mappings'

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const MAXIMUM_TOKEN_COUNT = 4_096

export type OneClickAssetPriceSourceMapping =
  | AssetPriceSourceMapping
  | OneClickContractAssetPriceSourceMapping

export interface OneClickPriceObservation {
  readonly assetId: string
  readonly priceUsd: string
  readonly sourceUpdatedAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = new Set(allowed)
  return Object.keys(value).every(key => keys.has(key))
}

function tokenContractKey(token: Record<string, unknown>): string | null {
  return typeof token.blockchain === 'string' &&
    typeof token.contractAddress === 'string' &&
    /^0x[0-9a-fA-F]{40}$/.test(token.contractAddress)
    ? `${token.blockchain}:${token.contractAddress.toLowerCase()}`
    : null
}

function canonicalPrice(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('Invalid asset USD price')
  }
  const price = new Big(value).round(18, Big.roundHalfUp).toFixed()
  if (price === '0') return null
  if (!/^(?:0|[1-9][0-9]{0,63})(?:\.[0-9]{1,18})?$/.test(price)) {
    throw new Error('Asset USD price exceeds the supported precision')
  }
  return price
}

function parseSourceTimestamp(value: unknown, now: number): number {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
    throw new Error('Invalid asset price source timestamp')
  }
  const timestamp = Date.parse(value)
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > now + MAX_CLOCK_SKEW_MS) {
    throw new Error('Invalid asset price source timestamp')
  }
  return timestamp
}

export async function readOneClickPrices(
  mappings: readonly OneClickAssetPriceSourceMapping[],
  now: number,
  options: {
    fetcher?: typeof fetch
    timeoutMs?: number
    maxBytes: number
    readCatalog?: (options: { maxBytes: number }) => Promise<unknown>
  }
) {
  const decoded = options.readCatalog
    ? await options.readCatalog({ maxBytes: options.maxBytes })
    : (await fetchOneClickTokenCatalog(options)).value
  if (!Array.isArray(decoded) || decoded.length > MAXIMUM_TOKEN_COUNT) {
    throw new Error('Invalid asset price response')
  }
  type Mapping = OneClickAssetPriceSourceMapping
  const wanted = new Map<string, Mapping[]>()
  const wantedContracts = new Map<string, Mapping[]>()
  const wantedFallbacks = new Map<string, Mapping[]>()
  const addMapping = (target: Map<string, Mapping[]>, key: string, mapping: Mapping) => {
    const entries = target.get(key)
    if (entries) entries.push(mapping)
    else target.set(key, [mapping])
  }
  for (const mapping of mappings) {
    if ('sourceAssetId' in mapping) {
      addMapping(wanted, mapping.sourceAssetId, mapping)
      if (mapping.fallbackSourceAssetId) {
        addMapping(wantedFallbacks, mapping.fallbackSourceAssetId, mapping)
      }
    } else {
      const key = `${mapping.sourceBlockchain}:${mapping.sourceContractAddress}`
      addMapping(wantedContracts, key, mapping)
    }
  }
  const resolved = new Map<string, OneClickPriceObservation>()
  const fallbackQuotes = new Map<string, OneClickPriceObservation>()
  const currentContracts = new Set(
    decoded.flatMap(token => {
      if (
        !isRecord(token) ||
        typeof token.symbol !== 'string' ||
        isDeprecatedIntentsToken({
          assetId: typeof token.assetId === 'string' ? token.assetId : undefined,
          symbol: token.symbol
        })
      )
        return []
      const key = tokenContractKey(token)
      return key === null ? [] : [key]
    })
  )
  for (const token of decoded) {
    if (!isRecord(token) || typeof token.assetId !== 'string') continue
    const contractKey = tokenContractKey(token)
    // Bridge migrations retain the old protocol token for the same on-chain contract.
    // Explicit protocol-ID mappings stay exact; contract lookups prefer the current token.
    const supersededContract =
      contractKey !== null &&
      currentContracts.has(contractKey) &&
      typeof token.symbol === 'string' &&
      isDeprecatedIntentsToken({ assetId: token.assetId, symbol: token.symbol })
    const mappings = [
      ...(wanted.get(token.assetId) ?? []),
      ...(contractKey === null || supersededContract
        ? []
        : (wantedContracts.get(contractKey) ?? []))
    ]
    const fallbackMappings = wantedFallbacks.get(token.assetId) ?? []
    if (mappings.length === 0 && fallbackMappings.length === 0) continue
    if (
      !hasOnlyKeys(token, [
        'assetId',
        'decimals',
        'blockchain',
        'symbol',
        'price',
        'priceUpdatedAt',
        'contractAddress',
        'coingeckoId'
      ]) ||
      !Object.prototype.hasOwnProperty.call(token, 'price') ||
      !Object.prototype.hasOwnProperty.call(token, 'priceUpdatedAt') ||
      mappings.some(mapping => resolved.has(mapping.assetId)) ||
      fallbackMappings.some(mapping => fallbackQuotes.has(mapping.assetId)) ||
      mappings.some(
        mapping => 'sourceContractAddress' in mapping && token.decimals !== mapping.sourceDecimals
      )
    ) {
      throw new Error('Invalid mapped asset price response')
    }
    if (token.price === 0) continue
    const priceUsd = canonicalPrice(token.price)
    if (priceUsd === null) continue
    const sourceUpdatedAt = parseSourceTimestamp(token.priceUpdatedAt, now)
    for (const mapping of mappings) {
      resolved.set(
        mapping.assetId,
        Object.freeze({
          assetId: mapping.assetId,
          priceUsd,
          sourceUpdatedAt
        })
      )
    }
    for (const mapping of fallbackMappings) {
      fallbackQuotes.set(
        mapping.assetId,
        Object.freeze({ assetId: mapping.assetId, priceUsd, sourceUpdatedAt })
      )
    }
  }
  return { resolved, fallbackQuotes }
}
