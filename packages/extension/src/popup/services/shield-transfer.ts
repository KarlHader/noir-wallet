import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import type { ActivityItem } from '@/core/activity'
import { supportsEvmConfidentialShield } from '@/core/chains/evm'
import type { IntentsManagedAsset } from '@/core/services/intents-managed-assets'
import type { SwapToken } from '@/core/services/intents-api'
import { isDeprecatedIntentsToken } from '@/core/services/intents-evm-assets'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { getEvmNetworkConfigs } from '@/config/networks'
import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getZcashChainId,
  getBundledInitialProductAssetDefinitions,
  parseAssetId
} from '@/core/chains/registry'
import {
  getAssetMarketMappings,
  getAssetProtocolSourceMappings
} from '@/core/prices/asset-market-mappings'
import type { FundingSource, Network } from '@/types'
import { isAddress } from 'viem'
import { parseZcashAddress } from '@/core/address-book/address-book'
import type { PrepareConfidentialFundingRequest } from './confidential-funding-client'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type {
  ConfidentialFundingPlan,
  ConfidentialFundingReview
} from '@/core/services/confidential-funding'
import { getConfidentialAvailableForAsset } from '@/core/services/confidential-funding'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import {
  NEAR_CONFIDENTIAL_CHAIN_ASSET_ID,
  NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID
} from '@/background/confidential-near-quote'
import {
  decodeNearContractId,
  isNearWrappedProtocolAsset,
  nearConfidentialPortfolioAssetId
} from '@/core/chains/near/near-portfolio-assets'
import { getTransferDomainBalanceRaw, type TransferDomain } from './private-balance-transfer'
import type { TokenPickerBalance } from './token-selector-visibility'
import { getCrossChainSendAssetGroup } from './cross-chain-send-assets'
import { formatIntentsConfirmationTime } from './confirmation-time-format'
import type { AccountNetworksView } from './account-networks-client'

type ShieldTransferAsset = Pick<
  IntentsManagedAsset,
  'assetId' | 'chainId' | 'protocolAssetId' | 'blockchain'
>

export type ShieldFundingAsset = Readonly<{
  asset: PortfolioAssetView
  chain: PortfolioChainView
  managed: ShieldTransferAsset
  marketAssetId?: string
}>

export interface ShieldTokenPickerItem {
  readonly key: string
  readonly assetId: string
  readonly symbol: string
  readonly name?: string
  readonly searchTerms?: readonly string[]
  readonly contractAddress?: string
  readonly iconUrl?: string
  readonly chainName: string
  readonly chainId: string
  readonly chainIds?: readonly string[]
  readonly badgeBlockchain?: string
  readonly nativeIconChain?: string
  readonly zcashFundingSource?: FundingSource
  readonly sourceLabel?: string
  readonly availableRaw?: string
  readonly displayBalance?: string
  readonly isNative?: boolean
  readonly pinned?: boolean
  readonly decimals: number
  readonly priceUsd?: string | number | null
  readonly disabledReason?: string
  readonly subtitle?: string
  readonly title?: string
  readonly ariaLabel?: string
}

export function getZcashTokenPickerChain(network: Network) {
  return {
    chainId: getZcashChainId(network),
    chainName: network === 'testnet' ? 'Zcash Testnet' : 'Zcash',
    badgeBlockchain: 'zec'
  }
}

export function shieldTokenPickerBalance(row: ShieldTokenPickerItem): TokenPickerBalance {
  return {
    ...row,
    amount: row.displayBalance,
    isNative: row.isNative ?? row.assetId.startsWith(`${row.chainId}/slip44:`),
    pinOrder:
      row.zcashFundingSource === 'shielded'
        ? 0
        : row.zcashFundingSource === 'transparent'
          ? 1
          : undefined
  }
}

export function listShieldTokenPickerNetworks(
  rows: readonly Readonly<{ chainId: string; chainName: string; badgeBlockchain?: string }>[]
) {
  const networks = new Map<string, { id: string; label: string; iconChain: string }>()
  for (const { chainId, chainName, badgeBlockchain } of rows) {
    if (!networks.has(chainId)) {
      networks.set(chainId, {
        id: chainId,
        label: chainName,
        iconChain: badgeBlockchain ?? chainId
      })
    }
  }
  return [...networks.values()]
}

export function formatShieldQuoteTime(seconds: number): string {
  return formatIntentsConfirmationTime(seconds)
}

function confidentialHolding(
  model: PortfolioReadModel | null,
  protocolAssetId: string
): NonNullable<PortfolioReadModel['confidential']>['assets'][number] | undefined {
  return model?.confidential?.status === 'ready'
    ? model.confidential.assets.find(asset => asset.protocolAssetId === protocolAssetId)
    : undefined
}

export function shieldPortfolioBalances(
  model: PortfolioReadModel | null,
  field: 'availableRaw' | 'spendableRaw' = 'availableRaw'
): readonly Readonly<{ tokenId: string; available: string }>[] | null {
  return model?.confidential?.status === 'ready'
    ? model.confidential.assets.map(asset => ({
        tokenId: asset.tokenId,
        available: asset[field] ?? asset.availableRaw
      }))
    : null
}

function fundingAssetView(
  model: PortfolioReadModel | null,
  managed: ShieldTransferAsset & Readonly<{ symbol: string; decimals: number; iconUrl?: string }>,
  name: string,
  holding: ReturnType<typeof confidentialHolding>
): PortfolioAssetView | null {
  let parsed: ReturnType<typeof parseAssetId>
  try {
    parsed = parseAssetId(managed.assetId)
  } catch {
    return null
  }
  if (parsed.chainId !== managed.chainId) return null
  if (
    holding &&
    ((holding.assetId !== undefined && holding.assetId !== managed.assetId) ||
      (holding.chainId !== undefined && holding.chainId !== managed.chainId) ||
      (holding.decimals !== undefined && holding.decimals !== managed.decimals))
  )
    return null
  const publicAsset = model?.assets.find(asset => asset.asset.id === managed.assetId)
  if (publicAsset) {
    return publicAsset.metadata.decimals === managed.decimals ? publicAsset : null
  }
  const zero = '0'
  const confidentialRaw = holding?.availableRaw ?? zero
  return Object.freeze({
    asset: Object.freeze({
      id: parsed.id,
      chainId: parsed.chainId,
      namespace: parsed.namespace,
      reference: parsed.reference,
      kind: parsed.namespace === 'slip44' ? ('native' as const) : ('token' as const)
    }),
    metadata: Object.freeze({
      name,
      symbol: managed.symbol,
      decimals: managed.decimals,
      ...(managed.iconUrl ? { iconUrl: managed.iconUrl } : {})
    }),
    source: 'protocol' as const,
    balance: Object.freeze({
      totalRaw: confidentialRaw,
      spendableRaw: zero,
      availableRaw: zero,
      pendingRaw: zero,
      mainRaw: zero,
      privateRaw: confidentialRaw,
      privateOnchainRaw: zero,
      confidentialRaw
    }),
    chainAccountIds: Object.freeze([]),
    freshness: 'fresh' as const,
    updatedAt: 0
  })
}

export function listShieldFundingAssets(
  model: PortfolioReadModel | null,
  managedAssets: readonly IntentsManagedAsset[],
  catalogTokens: readonly SwapToken[],
  network: Network,
  options?: Readonly<{ zcashOnly: boolean }>
): readonly ShieldFundingAsset[] {
  if (!model && !options?.zcashOnly) return []
  const tokensByAssetId = new Map<string, SwapToken>()
  for (const token of catalogTokens) {
    if (!tokensByAssetId.has(token.assetId)) tokensByAssetId.set(token.assetId, token)
  }
  const chains = new Map<string, PortfolioChainView>(
    model?.chains.map(chain => [chain.chain.id, chain])
  )
  const productChains = createInitialProductChainRegistry(network)
  const bundled = createAssetRegistry(
    productChains,
    getBundledInitialProductAssetDefinitions(network)
  )
  const zcashChainId = getZcashChainId(network)
  // A Confidential ZEC holding can be spent by an EVM-only account.
  const zcashRouteChain: PortfolioChainView = Object.freeze({
    chain: productChains.resolve(zcashChainId),
    status: 'ready',
    assets: Object.freeze([]),
    errorCodes: Object.freeze([])
  })
  const native = getAssetProtocolSourceMappings(network, bundled).flatMap(mapping => {
    const entry = bundled.get(mapping.assetId)
    const token = tokensByAssetId.get(mapping.protocolAssetId)
    return entry?.asset.kind === 'native' &&
      (entry.asset.chainId.startsWith('eip155:') || entry.asset.chainId === zcashChainId) &&
      token?.decimals === entry.metadata.decimals
      ? [
          {
            assetId: mapping.assetId,
            chainId: entry.asset.chainId,
            protocolAssetId: mapping.protocolAssetId,
            blockchain: token.blockchain,
            symbol: token.symbol,
            decimals: token.decimals,
            ...(entry.metadata.iconUrl ? { iconUrl: entry.metadata.iconUrl } : {})
          }
        ]
      : []
  })
  const catalog = [...managedAssets.filter(asset => asset.management === 'evm'), ...native]
  const seen = new Set<string>()
  const listed = catalog.flatMap(managed => {
    if (options?.zcashOnly && managed.chainId !== zcashChainId) return []
    if (seen.has(managed.protocolAssetId)) return []
    const chain =
      chains.get(managed.chainId) ??
      (managed.chainId === zcashChainId ? zcashRouteChain : undefined)
    const token = tokensByAssetId.get(managed.protocolAssetId)
    if (
      (chain?.chain.family !== 'evm' && chain?.chain.id !== zcashChainId) ||
      chain.chain.capabilities.transaction.status !== 'available' ||
      !token ||
      isDeprecatedIntentsToken(token) ||
      token.decimals !== managed.decimals ||
      token.blockchain !== managed.blockchain
    )
      return []
    const holding = confidentialHolding(model, managed.protocolAssetId)
    const asset = fundingAssetView(model, managed, token.symbol, holding)
    if (!asset) return []
    seen.add(managed.protocolAssetId)
    return [{ asset, chain, managed, marketAssetId: token.coingeckoId?.trim() || undefined }]
  })
  return [
    ...listed,
    ...(model ? nearShieldFundingAsset(model, chains, tokensByAssetId, network, seen) : [])
  ]
}

function nearShieldEnabled(): boolean {
  return readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG)
}

function bundledNearSendLabel(network: Network): {
  readonly name: string
  readonly symbol: string
} {
  const chains = createInitialProductChainRegistry(network)
  const registry = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions(network))
  const metadata = registry.get(NEAR_CONFIDENTIAL_CHAIN_ASSET_ID)?.metadata
  return {
    name: metadata?.name ?? 'NEAR',
    symbol: metadata?.symbol ?? 'NEAR'
  }
}

// A wNEAR holding uses the same protocol id. Shield Send spends native NEAR.
function nearNativeShieldHolding(
  holding: ReturnType<typeof confidentialHolding>
): ReturnType<typeof confidentialHolding> {
  if (!holding) return holding
  const assetId = holding.assetId
  const accepted =
    assetId === undefined ||
    assetId === NEAR_CONFIDENTIAL_CHAIN_ASSET_ID ||
    isNearWrappedProtocolAsset(assetId, NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID)
  if (!accepted) return holding
  if (
    assetId === NEAR_CONFIDENTIAL_CHAIN_ASSET_ID &&
    (holding.chainId === undefined || holding.chainId === 'near:mainnet')
  ) {
    return holding
  }
  return {
    ...holding,
    assetId: NEAR_CONFIDENTIAL_CHAIN_ASSET_ID,
    chainId: 'near:mainnet'
  }
}

function nearShieldFundingAsset(
  model: PortfolioReadModel,
  chains: ReadonlyMap<string, PortfolioChainView>,
  tokensByAssetId: ReadonlyMap<string, SwapToken>,
  network: Network,
  seen: Set<string>
): readonly ShieldFundingAsset[] {
  if (!nearShieldEnabled() || network !== 'mainnet') return []
  const chain = chains.get('near:mainnet')
  if (
    chain?.chain.family !== 'near' ||
    chain.chain.capabilities.transaction.status !== 'available'
  ) {
    return []
  }
  const rows: ShieldFundingAsset[] = []
  const wrapToken = tokensByAssetId.get(NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID)
  if (
    !seen.has(NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID) &&
    wrapToken &&
    !isDeprecatedIntentsToken(wrapToken) &&
    wrapToken.decimals === 24
  ) {
    const nearLabel = bundledNearSendLabel(network)
    const managed = {
      assetId: NEAR_CONFIDENTIAL_CHAIN_ASSET_ID,
      chainId: 'near:mainnet',
      protocolAssetId: NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID,
      blockchain: wrapToken.blockchain,
      symbol: nearLabel.symbol,
      decimals: wrapToken.decimals
    }
    const holding = nearNativeShieldHolding(
      confidentialHolding(model, NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID)
    )
    const asset = fundingAssetView(model, managed, nearLabel.name, holding)
    if (asset && asset.metadata.decimals === wrapToken.decimals) {
      seen.add(NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID)
      rows.push({
        asset,
        chain,
        managed,
        ...(wrapToken.coingeckoId?.trim() ? { marketAssetId: wrapToken.coingeckoId.trim() } : {})
      })
    }
  }
  for (const token of tokensByAssetId.values()) {
    if (seen.has(token.assetId) || isDeprecatedIntentsToken(token) || token.blockchain !== 'near') {
      continue
    }
    const assetId = nearConfidentialPortfolioAssetId(token.assetId)
    if (!assetId || assetId === NEAR_CONFIDENTIAL_CHAIN_ASSET_ID) continue
    const managed = {
      assetId,
      chainId: 'near:mainnet',
      protocolAssetId: token.assetId,
      blockchain: token.blockchain,
      symbol: token.symbol,
      decimals: token.decimals
    }
    const holding = confidentialHolding(model, token.assetId)
    const asset = fundingAssetView(model, managed, token.symbol, holding)
    if (!asset || asset.metadata.decimals !== token.decimals) continue
    seen.add(token.assetId)
    rows.push({
      asset,
      chain,
      managed,
      ...(token.coingeckoId?.trim() ? { marketAssetId: token.coingeckoId.trim() } : {})
    })
  }
  return rows
}

export function selectShieldWithdrawDestinationForNetwork(
  options: readonly ShieldFundingAsset[],
  destination: ShieldFundingAsset | null,
  chainId: string
): ShieldFundingAsset | null {
  const candidates = options.filter(option => option.chain.chain.id === chainId)
  if (destination?.chain.chain.id === chainId) {
    return (
      candidates.find(option => option.asset.asset.id === destination.asset.asset.id) ??
      candidates[0] ??
      null
    )
  }
  return (
    candidates.find(
      option =>
        option.asset.metadata.symbol === destination?.asset.metadata.symbol &&
        option.asset.metadata.name === destination.asset.metadata.name
    ) ??
    candidates.find(
      option => option.asset.metadata.symbol === destination?.asset.metadata.symbol
    ) ??
    null
  )
}

export function shieldFundingAvailableRaw(
  asset: ShieldFundingAsset | null,
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
): string {
  const listed =
    asset && balances
      ? getConfidentialAvailableForAsset(balances, asset.managed.protocolAssetId)
      : null
  if (asset?.chain.chain.family === 'near') {
    const raw = asset.asset.balance.confidentialRaw
    // The portfolio figure can still include an unconfirmed Shield Send reservation.
    if (typeof raw === 'string' && /^(?:0|[1-9][0-9]*)$/.test(raw)) {
      if (listed === null) return raw
      return BigInt(raw) < BigInt(listed) ? raw : listed
    }
  }
  return listed ?? '0'
}

export function shieldFundingSources(
  assets: readonly ShieldFundingAsset[],
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
): readonly ShieldFundingAsset[] {
  return balances
    ? assets.filter(asset => BigInt(shieldFundingAvailableRaw(asset, balances)) > 0n)
    : []
}

export function selectDefaultShieldWithdrawSource(
  options: readonly ShieldFundingAsset[],
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null,
  prices: AssetPriceReadModel | null,
  network: Network
): ShieldFundingAsset | null {
  const funded = shieldFundingSources(options, balances)
  let highestValue: Big | null = null
  let highestValueSource: ShieldFundingAsset | null = null
  for (const option of funded) {
    const priceUsd = findAssetPrice(prices, option.asset.asset.id)?.priceUsd
    if (!priceUsd) continue
    const value = new Big(
      formatBaseUnitDecimalAmount(
        shieldFundingAvailableRaw(option, balances),
        option.asset.metadata.decimals
      )
    ).times(priceUsd)
    if (!highestValue || value.gt(highestValue)) {
      highestValue = value
      highestValueSource = option
    }
  }
  if (highestValueSource) return highestValueSource
  if (funded.length > 0) return funded[0]!

  const ethereumUsdc = getEvmNetworkConfigs(network)
    .find(config => config.chainId === 'eip155:1')
    ?.usdcContract?.toLowerCase()
  return (
    options.find(
      option =>
        option.asset.asset.chainId === 'eip155:1' &&
        option.asset.asset.namespace === 'erc20' &&
        option.asset.asset.reference.toLowerCase() === ethereumUsdc
    ) ??
    options[0] ??
    null
  )
}

export function resolveShieldManagedAsset(
  asset: PortfolioAssetView,
  managed: readonly IntentsManagedAsset[],
  tokens: readonly SwapToken[],
  network: Network
): ShieldTransferAsset | null {
  const catalogAsset = managed.find(
    item =>
      item.management === 'evm' &&
      item.assetId === asset.asset.id &&
      item.chainId === asset.asset.chainId &&
      item.decimals === asset.metadata.decimals &&
      tokens.some(
        token =>
          token.assetId === item.protocolAssetId &&
          !isDeprecatedIntentsToken(token) &&
          token.blockchain === item.blockchain &&
          token.decimals === item.decimals
      )
  )
  if (catalogAsset) return catalogAsset
  if (
    nearShieldEnabled() &&
    asset.asset.id === NEAR_CONFIDENTIAL_CHAIN_ASSET_ID &&
    asset.metadata.decimals === 24
  ) {
    const token = tokens.find(
      item =>
        item.assetId === NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID &&
        item.decimals === 24 &&
        !isDeprecatedIntentsToken(item)
    )
    if (!token) return null
    return Object.freeze({
      assetId: asset.asset.id,
      chainId: asset.asset.chainId,
      protocolAssetId: NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID,
      blockchain: token.blockchain
    })
  }
  if (
    nearShieldEnabled() &&
    asset.asset.chainId === 'near:mainnet' &&
    asset.asset.kind === 'token'
  ) {
    const protocolAssetId = `nep141:${decodeNearContractId(asset.asset.reference)}`
    if (nearConfidentialPortfolioAssetId(protocolAssetId) !== asset.asset.id) return null
    const token = tokens.find(
      item =>
        item.assetId === protocolAssetId &&
        item.decimals === asset.metadata.decimals &&
        !isDeprecatedIntentsToken(item)
    )
    if (!token) return null
    return Object.freeze({
      assetId: asset.asset.id,
      chainId: asset.asset.chainId,
      protocolAssetId,
      blockchain: token.blockchain
    })
  }
  if (asset.asset.kind !== 'native' || !asset.asset.chainId.startsWith('eip155:')) return null
  const chains = createInitialProductChainRegistry(network)
  const registry = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions(network))
  const mapping = getAssetProtocolSourceMappings(network, registry).find(
    item => item.assetId === asset.asset.id
  )
  if (!mapping) return null
  const token = tokens.find(
    item => item.assetId === mapping.protocolAssetId && item.decimals === asset.metadata.decimals
  )
  if (!token || isDeprecatedIntentsToken(token)) return null
  return Object.freeze({
    assetId: asset.asset.id,
    chainId: asset.asset.chainId,
    protocolAssetId: mapping.protocolAssetId,
    blockchain: token.blockchain
  })
}

type NearShieldPickerAsset = Readonly<{
  asset: PortfolioAssetView
  chain: PortfolioChainView
}>

/** NEAR rows for the fixed Shield and Unshield pickers. EVM eligibility stays unchanged. */
export function listNearShieldPickerAssets(input: {
  readonly assets: readonly NearShieldPickerAsset[]
  readonly managedAssets: readonly IntentsManagedAsset[]
  readonly catalogTokens: readonly SwapToken[]
  readonly network: Network
  readonly from: TransferDomain
  readonly shieldBalances?: readonly Readonly<{ tokenId: string; available: string }>[] | null
}): readonly NearShieldPickerAsset[] {
  return input.assets.filter(item => {
    if (
      item.chain.chain.family !== 'near' ||
      item.chain.chain.capabilities.transaction.status !== 'available'
    ) {
      return false
    }
    const managed = resolveShieldManagedAsset(
      item.asset,
      input.managedAssets,
      input.catalogTokens,
      input.network
    )
    if (!managed) return false
    if (input.from === 'shield') {
      return (
        input.shieldBalances != null &&
        BigInt(
          getConfidentialAvailableForAsset(input.shieldBalances, managed.protocolAssetId) ?? '0'
        ) > 0n
      )
    }
    const publicRaw = getTransferDomainBalanceRaw(item.asset, 'public')
    return publicRaw !== null && BigInt(publicRaw) > 0n
  })
}

export function isShieldTransferRoute(from: TransferDomain, to: TransferDomain): boolean {
  return (
    (from === 'shield' && (to === 'public' || to === 'private')) ||
    (to === 'shield' && (from === 'public' || from === 'private'))
  )
}

export function getShieldTransferChainIds(
  account: AccountNetworksView | null,
  mainnet: boolean
): readonly string[] {
  if (!mainnet || !account || !supportsEvmConfidentialShield(account.walletSource)) return []
  return account.networks.flatMap(({ chain, addresses }) =>
    chain.family === 'evm' &&
    chain.network.kind === 'mainnet' &&
    chain.capabilities.transaction.status === 'available' &&
    addresses.some(
      ({ preferredForReceive, value }) =>
        preferredForReceive && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value)
    )
      ? [chain.id]
      : []
  )
}

export function isClusterTransferRoute(from: TransferDomain, to: TransferDomain): boolean {
  return (from === 'public' && to === 'private') || (from === 'private' && to === 'public')
}

function isValidShieldFundingAsset(item: ShieldFundingAsset): boolean {
  return (
    item.chain.chain.capabilities.transaction.status === 'available' &&
    item.asset.asset.chainId === item.chain.chain.id &&
    item.managed.assetId === item.asset.asset.id &&
    item.managed.chainId === item.chain.chain.id
  )
}

// wrap.near maps to native NEAR. A wNEAR token id does not match, so it stays a cluster move.
function isNearDirectShieldAsset(assetId: string, protocolAssetId: string): boolean {
  return nearConfidentialPortfolioAssetId(protocolAssetId) === assetId
}

function isNearDirectShieldRoute(
  source: ShieldFundingAsset,
  destination: ShieldFundingAsset
): boolean {
  return (
    source.chain.chain.family === 'near' &&
    destination.chain.chain.family === 'near' &&
    source.chain.chain.id === destination.chain.chain.id &&
    source.asset.asset.id === destination.asset.asset.id &&
    source.managed.protocolAssetId === destination.managed.protocolAssetId &&
    isNearDirectShieldAsset(source.asset.asset.id, source.managed.protocolAssetId)
  )
}

function isShieldMoveDestination(
  source: ShieldFundingAsset,
  destination: ShieldFundingAsset,
  network: Network
): boolean {
  if (!isValidShieldFundingAsset(source) || !isValidShieldFundingAsset(destination)) return false
  if (source.chain.chain.family === 'near' || destination.chain.chain.family === 'near') {
    return isNearDirectShieldRoute(source, destination)
  }
  if (source.chain.chain.family !== 'evm' || destination.chain.chain.family !== 'evm') return false
  if (source.asset.asset.id === destination.asset.asset.id) {
    return source.managed.protocolAssetId === destination.managed.protocolAssetId
  }
  if (source.chain.chain.id === destination.chain.chain.id) return false

  const chains = createInitialProductChainRegistry(network)
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions(network))
  const marketIds = new Map(
    getAssetMarketMappings(network, assets).map(mapping => [mapping.assetId, mapping.marketAssetId])
  )
  const protocolIds = new Map(
    getAssetProtocolSourceMappings(network, assets).map(mapping => [
      mapping.assetId,
      mapping.protocolAssetId
    ])
  )
  const sourceMarketId = marketIds.get(source.asset.asset.id)
  return Boolean(
    sourceMarketId &&
    sourceMarketId === marketIds.get(destination.asset.asset.id) &&
    protocolIds.get(source.asset.asset.id) === source.managed.protocolAssetId &&
    protocolIds.get(destination.asset.asset.id) === destination.managed.protocolAssetId
  )
}

export function listShieldMoveDestinations(
  source: ShieldFundingAsset,
  options: readonly ShieldFundingAsset[],
  network: Network
): readonly ShieldFundingAsset[] {
  return options.filter(option => isShieldMoveDestination(source, option, network))
}

function isShieldSendDestination(
  source: ShieldFundingAsset,
  destination: ShieldFundingAsset,
  network: Network
): boolean {
  if (!isValidShieldFundingAsset(source) || !isValidShieldFundingAsset(destination)) return false
  if (source.chain.chain.family === 'near' || destination.chain.chain.family === 'near') {
    return isNearDirectShieldRoute(source, destination)
  }
  const zcashChainId = getZcashChainId(network)
  if (source.chain.chain.family !== 'evm' && source.chain.chain.id !== zcashChainId) return false
  if (destination.chain.chain.id === zcashChainId) {
    return (
      source.managed.protocolAssetId === destination.managed.protocolAssetId &&
      source.asset.asset.id === destination.asset.asset.id
    )
  }
  if (destination.chain.chain.family !== 'evm') return false
  if (source.asset.asset.id === destination.asset.asset.id)
    return source.managed.protocolAssetId === destination.managed.protocolAssetId
  if (network !== 'mainnet' || source.chain.chain.id === destination.chain.chain.id) return false
  const sourceGroup = getCrossChainSendAssetGroup(source.asset.asset)
  const destinationGroup = getCrossChainSendAssetGroup(destination.asset.asset)
  if (sourceGroup && destinationGroup) return sourceGroup === destinationGroup
  return Boolean(
    source.marketAssetId &&
    source.marketAssetId === destination.marketAssetId &&
    source.asset.metadata.symbol === destination.asset.metadata.symbol
  )
}

export function listShieldSendDestinations(
  source: ShieldFundingAsset,
  options: readonly ShieldFundingAsset[],
  network: Network
): readonly ShieldFundingAsset[] {
  return options.filter(option => isShieldSendDestination(source, option, network))
}

export function createShieldSendRoutes(options: readonly ShieldFundingAsset[], network: Network) {
  const destinationsByChain = new Map<string, ShieldFundingAsset[]>()
  for (const option of options) {
    if (!isShieldSendDestination(option, option, network)) continue
    const chainId = option.chain.chain.id
    const destinations = destinationsByChain.get(chainId)
    if (destinations) destinations.push(option)
    else destinationsByChain.set(chainId, [option])
  }

  const getDestination = (source: ShieldFundingAsset | null, chainId: string | null) => {
    if (!source || !chainId) return null
    const candidates = destinationsByChain.get(chainId)
    if (!candidates) return null
    return selectShieldWithdrawDestinationForNetwork(
      listShieldSendDestinations(source, candidates, network),
      source,
      chainId
    )
  }

  return {
    networks: Array.from(destinationsByChain.values(), ([first]) => first!.chain.chain),
    getDestination,
    getSources: (chainId: string) => options.filter(source => getDestination(source, chainId))
  }
}

export function estimateShieldSendRouteFee(
  source: ShieldFundingAsset,
  destination: ShieldFundingAsset,
  inputRaw: string,
  outputRaw: string
): Readonly<{ raw: string; decimals: number }> | null {
  const sourceGroup = getCrossChainSendAssetGroup(source.asset.asset)
  const destinationGroup = getCrossChainSendAssetGroup(destination.asset.asset)
  const sameAsset =
    source.asset.asset.id === destination.asset.asset.id ||
    (sourceGroup !== null && sourceGroup === destinationGroup) ||
    (source.marketAssetId !== undefined && source.marketAssetId === destination.marketAssetId)
  if (
    !sameAsset ||
    source.asset.metadata.symbol.toUpperCase() !==
      destination.asset.metadata.symbol.toUpperCase() ||
    !/^\d+$/.test(inputRaw) ||
    !/^\d+$/.test(outputRaw)
  )
    return null
  const decimals = Math.max(source.asset.metadata.decimals, destination.asset.metadata.decimals)
  const input = BigInt(inputRaw) * 10n ** BigInt(decimals - source.asset.metadata.decimals)
  const output = BigInt(outputRaw) * 10n ** BigInt(decimals - destination.asset.metadata.decimals)
  if (output > input) return null
  return { raw: (input - output).toString(), decimals }
}

export function isShieldWithdrawRecipient(
  recipient: string,
  destination: ShieldFundingAsset | null,
  network: Network
): boolean {
  if (!destination) return false
  if (destination.chain.chain.id === getZcashChainId(network)) {
    try {
      return parseZcashAddress(recipient, network).address === recipient
    } catch {
      return false
    }
  }
  if (destination.chain.chain.family === 'near') {
    try {
      return parseNearAccountId(recipient) === recipient
    } catch {
      return false
    }
  }
  return isAddress(recipient) && !/^0x0{40}$/i.test(recipient)
}

export function matchesShieldReview(
  review: ConfidentialFundingReview,
  request: PrepareConfidentialFundingRequest
): boolean {
  return (
    review.operation === request.operation &&
    review.sourceDomain === request.sourceDomain &&
    review.destinationDomain === request.destinationDomain &&
    review.network === request.network &&
    review.keyDomainId === request.keyDomainId &&
    review.accountId === request.accountId &&
    review.sourceAmountRaw === request.source.amountRaw &&
    review.requiresDeposit ===
      (request.operation === 'deposit' ||
        (request.operation === 'cluster' && request.sourceDomain !== 'shield')) &&
    (request.operation !== 'cluster' || (review.withdrawCount >= 2 && review.withdrawCount <= 5))
  )
}

export function shieldQuoteFeeRaw(review: ConfidentialFundingReview): string | null {
  const difference = BigInt(review.sourceAmountRaw) - BigInt(review.expectedOutputRaw)
  return difference.toString()
}

export function getShieldFundsNotice(
  plan: ConfidentialFundingPlan | null,
  item?: ActivityItem
): string | null {
  if (
    plan?.operation === 'cluster' &&
    plan.phase === 'failed' &&
    (!plan.requiresDeposit || plan.preparedDeposit?.transactionHash)
  ) {
    if (plan.errorStatus === 'QUOTE_CHANGED' && !hasShieldWithdrawSubmission(plan)) {
      return 'Your funds are in your Shield account. Start a new transfer from Shield.'
    }
    if (
      plan.errorStatus === 'APP_FEE_REJECTED_2002' ||
      plan.errorStatus === 'HISTORY_AUTH_REJECTED'
    ) {
      return 'Your funds are still in your Shield account.'
    }
  }

  const protocol = item?.snapshot?.protocol
  if (item && protocol?.provider === 'rhea-cross-chain-dex' && protocol.refundDomain === 'shield') {
    if (item.segments.some(segment => segment.role === 'refund' && segment.status === 'final')) {
      return 'Your funds were returned to your Shield account.'
    }
    if (
      item.status === 'failed' &&
      item.segments.some(segment => segment.role === 'relay' && segment.status === 'failed')
    ) {
      return 'Any refund will go to your Shield account.'
    }
  }

  const operation = plan?.operation ?? item?.snapshot?.shield?.operation
  if (operation !== 'withdraw' && operation !== 'cluster') return null
  if (item?.status !== 'failed' && plan?.phase !== 'partial' && plan?.phase !== 'refunded')
    return null

  const observedWithdraws = item?.segments.filter(segment => segment.role === 'destination')
  const withdraws = plan?.withdraws.length
    ? plan.withdraws.map(row => row.status.trim().toUpperCase() === 'REFUNDED')
    : observedWithdraws?.map(segment => segment.failureCode === 'refunded')
  if (withdraws?.some(Boolean)) {
    return withdraws.every(Boolean)
      ? 'Your funds were returned to your Shield account.'
      : 'The refunded portion was returned to your Shield account.'
  }
  return null
}

function hasShieldWithdrawSubmission(plan: ConfidentialFundingPlan): boolean {
  return Boolean(
    plan.batchSubmissionAttemptedAt ||
    plan.orderId ||
    plan.requestFingerprint ||
    plan.frozenRequest ||
    plan.withdraws.some(row => row.signedPayload || row.intentHash)
  )
}

export function hasShieldTransferStarted(plan: ConfidentialFundingPlan): boolean {
  if (plan.operation === 'deposit')
    return Boolean(plan.preparedDeposit?.transactionHash || plan.preparedDeposit?.rawTransaction)
  if (
    plan.operation === 'withdraw' ||
    plan.operation === 'cluster' ||
    plan.operation === 'swap' ||
    plan.operation === 'confidential-transfer'
  )
    return Boolean(
      plan.preparedDeposit?.transactionHash ||
      plan.preparedDeposit?.rawTransaction ||
      hasShieldWithdrawSubmission(plan)
    )
  return false
}

export function isUnsignedShieldTerminal(plan: ConfidentialFundingPlan): boolean {
  return (
    (plan.phase === 'failed' || plan.phase === 'expired' || plan.phase === 'cancelled') &&
    !hasShieldTransferStarted(plan)
  )
}

export function canOpenShieldActivity(plan: ConfidentialFundingPlan): boolean {
  return plan.phase === 'needs-auth' || hasShieldTransferStarted(plan)
}

export function buildExternalShieldWithdrawRequest(
  input: Readonly<{
    network: Network
    keyDomainId: string
    accountId: string
    amountRaw: string
    recipient: string
    source: ShieldFundingAsset
    destination: ShieldFundingAsset
    slippageBps: number
  }>
): PrepareConfidentialFundingRequest {
  if (
    !isShieldWithdrawRecipient(input.recipient, input.destination, input.network) ||
    !/^[1-9]\d*$/.test(input.amountRaw) ||
    (input.source.chain.chain.family !== 'evm' &&
      input.source.chain.chain.family !== 'near' &&
      input.source.chain.chain.id !== getZcashChainId(input.network)) ||
    (input.source.chain.chain.family === 'near' &&
      !isNearDirectShieldAsset(
        input.source.asset.asset.id,
        input.source.managed.protocolAssetId
      )) ||
    !isShieldSendDestination(input.source, input.destination, input.network) ||
    input.source.asset.asset.id !== input.source.managed.assetId ||
    input.destination.asset.asset.id !== input.destination.managed.assetId ||
    input.source.chain.chain.id !== input.source.managed.chainId ||
    input.destination.chain.chain.id !== input.destination.managed.chainId
  ) {
    throw new Error('Shield withdrawal is unavailable')
  }
  return Object.freeze({
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountId: input.accountId,
    operation: 'withdraw',
    sourceDomain: 'shield',
    destinationDomain: 'public',
    source: Object.freeze({
      chainId: input.source.managed.chainId,
      chainName: input.source.managed.blockchain,
      assetId: input.source.managed.assetId,
      protocolAssetId: input.source.managed.protocolAssetId,
      amountRaw: input.amountRaw
    }),
    destination: Object.freeze({
      chainId: input.destination.managed.chainId,
      chainName: input.destination.managed.blockchain,
      assetId: input.destination.managed.assetId,
      protocolAssetId: input.destination.managed.protocolAssetId
    }),
    externalRecipient: input.recipient,
    slippageBps: input.slippageBps
  })
}

export function matchesExternalShieldWithdrawReview(
  review: ConfidentialFundingReview,
  request: PrepareConfidentialFundingRequest
): boolean {
  return (
    request.operation === 'withdraw' &&
    review.operation === 'withdraw' &&
    review.sourceDomain === 'shield' &&
    review.destinationDomain === 'public' &&
    review.network === request.network &&
    review.keyDomainId === request.keyDomainId &&
    review.accountId === request.accountId &&
    review.sourceAmountRaw === request.source.amountRaw &&
    review.externalRecipient?.toLowerCase() === request.externalRecipient?.toLowerCase() &&
    review.destinationAddress.toLowerCase() === request.externalRecipient?.toLowerCase() &&
    review.withdrawCount === 1 &&
    !review.requiresDeposit
  )
}

export function buildShieldTransferRequest(
  input: Readonly<{
    network: Network
    keyDomainId: string
    accountId: string
    from: TransferDomain
    to: TransferDomain
    method?: 'cluster' | 'directly'
    amountRaw: string
    asset: PortfolioAssetView
    chain: PortfolioChainView
    managed: ShieldTransferAsset
    slippageBps: number
    destination?: ShieldFundingAsset
    feeSelection?: EvmFeeSelection
    dedupKey?: string
  }>
): PrepareConfidentialFundingRequest {
  const source: ShieldFundingAsset = {
    asset: input.asset,
    chain: input.chain,
    managed: input.managed
  }
  const destination = input.destination ?? source
  const nearCluster =
    input.method === 'cluster' &&
    input.chain.chain.family === 'near' &&
    input.network === 'mainnet' &&
    nearShieldEnabled() &&
    (input.managed.protocolAssetId === NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID ||
      nearConfidentialPortfolioAssetId(input.managed.protocolAssetId) === input.asset.asset.id)
  if (
    !(input.method === 'cluster'
      ? isClusterTransferRoute(input.from, input.to)
      : isShieldTransferRoute(input.from, input.to)) ||
    (input.method === 'cluster' && input.chain.chain.family !== 'evm' && !nearCluster) ||
    (input.chain.chain.family !== 'evm' && input.chain.chain.family !== 'near') ||
    (input.chain.chain.family === 'near' &&
      !nearCluster &&
      !isNearDirectShieldAsset(input.asset.asset.id, input.managed.protocolAssetId)) ||
    input.managed.assetId !== input.asset.asset.id ||
    input.managed.chainId !== input.chain.chain.id ||
    (input.destination !== undefined &&
      (input.from !== 'shield' ||
        (input.to !== 'public' && input.to !== 'private') ||
        input.method === 'cluster' ||
        !isShieldMoveDestination(source, destination, input.network))) ||
    !/^[1-9]\d*$/.test(input.amountRaw)
  ) {
    throw new Error('Shield transfer is unavailable')
  }
  const sourceRoute = Object.freeze({
    chainId: input.chain.chain.id,
    chainName: input.managed.blockchain,
    assetId: input.managed.assetId,
    protocolAssetId: input.managed.protocolAssetId
  })
  const destinationRoute = Object.freeze({
    chainId: destination.chain.chain.id,
    chainName: destination.managed.blockchain,
    assetId: destination.managed.assetId,
    protocolAssetId: destination.managed.protocolAssetId
  })
  return Object.freeze({
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountId: input.accountId,
    operation:
      input.method === 'cluster' ? 'cluster' : input.to === 'shield' ? 'deposit' : 'withdraw',
    sourceDomain: input.from,
    destinationDomain: input.to,
    source: Object.freeze({ ...sourceRoute, amountRaw: input.amountRaw }),
    destination: destinationRoute,
    slippageBps: input.slippageBps,
    ...(input.from === 'shield' || input.chain.chain.family === 'near' || !input.feeSelection
      ? {}
      : { feeSelection: input.feeSelection }),
    ...(input.dedupKey ? { dedupKey: input.dedupKey } : {})
  })
}
