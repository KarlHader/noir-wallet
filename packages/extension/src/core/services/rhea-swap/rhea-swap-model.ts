import { parseZcashAddress } from '@/core/address-book/address-book'
import { normalizeZcashTransparentRecipient } from '@/core/zcash/address'
import type {
  AssetRef,
  ChainRef,
  OrderStatus,
  QuoteRequest,
  SwapBuild,
  SwapExecution,
  SwapTokenListItem
} from './rhea-swap-protocol'
import type { SwapToken } from '@/core/services/intents-api'
import type { OneClickViewer } from '@/core/services/near-intents/one-click-order'
import type { SigningSummary } from '@/core/keyring/domain'
import type { TransactionGraph } from '@/core/transactions/domain'
import {
  ASSET_PRICE_SOURCE_ASSETS,
  getEvmNativeProtocolAssetId
} from '@/config/asset-market-assets'
import {
  isNoirPublicConfidentialTransferReferral,
  NOIR_MOVE_REFERRAL,
  NOIR_PRIVATELY_REFERRAL,
  NOIR_SWAP_REFERRAL
} from '@/config/intents'
import { createInitialProductChainRegistry, getZcashChainId } from '@/core/chains/registry'
import {
  getEvmRouteAssetIdentity,
  getPrivateCrossChainTransferAssetGroup
} from '@/core/chains/cross-chain-asset-group'
import { assertNearPrivateQuoteRoute } from './rhea-swap-near-private-route'

const RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,77})$/
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/
const MAXIMUM_STRING_LENGTH = 512

export interface PrivateSwapAccountRoute {
  readonly walletId: string
  readonly accountId: string
  readonly networks: readonly {
    readonly chainId: string
    readonly privateExecutionAddress?: string
    readonly addresses?: readonly { readonly value: string }[]
  }[]
}

export type PrivateQuotePurpose =
  | 'wallet-swap'
  | 'public-cross-chain-send'
  | 'confidential-funding'
  | 'private-swap'
  | 'private-transfer'
  | 'private-cross-chain-send'
  | 'private-cross-chain-withdraw'
  | 'private-dapp-transfer'
  | 'public-private-send'
  | 'public-private-move'

export function rheaSwapReferral(purpose?: PrivateQuotePurpose): string {
  if (purpose === 'public-private-send') return NOIR_PRIVATELY_REFERRAL
  if (purpose === 'public-private-move') return NOIR_MOVE_REFERRAL
  return NOIR_SWAP_REFERRAL
}

/** `noir_move` and `noir_privately` quote through 1Click, including NEAR Directly deposits. */
export function usesPublicConfidentialTransferAdapter(input: {
  readonly referral: unknown
}): boolean {
  return isNoirPublicConfidentialTransferReferral(input.referral)
}

type PrivateQuoteSourceFamily = 'evm' | 'zcash' | 'near' | 'other'

function privateQuoteSourceFamily(fromChain: string): PrivateQuoteSourceFamily {
  if (/^[1-9]\d*$/.test(fromChain)) return 'evm'
  switch (fromChain) {
    case 'zcash':
      return 'zcash'
    case 'near':
      return 'near'
    default:
      return 'other'
  }
}

export function isPrivateWithdrawPurpose(purpose?: PrivateQuotePurpose): boolean {
  return purpose === 'private-transfer' || purpose === 'private-cross-chain-withdraw'
}

export function publicConfidentialRefundViewer(
  fromChain: ChainRef,
  walletAddress: string,
  purpose?: PrivateQuotePurpose
): OneClickViewer | undefined {
  if (fromChain === 'zcash') {
    return parseZcashAddress(walletAddress, 'mainnet').scheme === 'zcash-transparent-p2pkh'
      ? { chainFamily: 'zcash', walletAddress, signingMode: 'transparent' }
      : undefined
  }
  if (fromChain === 'near') {
    return { chainFamily: 'near', walletAddress }
  }
  if (/^0x[0-9a-f]{40}$/i.test(walletAddress)) {
    const privateRefund =
      purpose === 'private-transfer' ||
      purpose === 'private-cross-chain-send' ||
      purpose === 'private-cross-chain-withdraw' ||
      purpose === 'private-dapp-transfer'
    return {
      chainFamily: 'evm',
      walletAddress: walletAddress.toLowerCase(),
      signingMode: privateRefund ? 'private' : 'public'
    }
  }
}

export function assertPrivateQuoteRoute(
  request: Pick<
    QuoteRequest,
    'fromChain' | 'toChain' | 'tokenIn' | 'tokenOut' | 'sender' | 'recipient' | 'confidentiality'
  >,
  account: PrivateSwapAccountRoute | null,
  purpose: PrivateQuotePurpose,
  scope?: Pick<PrivateSwapAccountRoute, 'walletId' | 'accountId'> & {
    readonly zcashFundingSource?: 'transparent' | 'shielded'
  }
): void {
  const family = privateQuoteSourceFamily(request.fromChain)
  switch (family) {
    case 'near':
      assertNearPrivateQuoteRoute(
        request,
        account,
        purpose,
        scope,
        assertEstablishedPrivateQuoteRoute
      )
      return
    case 'evm':
    case 'zcash':
    case 'other':
      assertEstablishedPrivateQuoteRoute(request, account, purpose, scope)
      return
    default: {
      const unsupported: never = family
      throw new Error(`Unsupported private quote family: ${JSON.stringify(unsupported)}`)
    }
  }
}

function assertEstablishedPrivateQuoteRoute(
  request: Pick<
    QuoteRequest,
    'fromChain' | 'toChain' | 'tokenIn' | 'tokenOut' | 'sender' | 'recipient' | 'confidentiality'
  >,
  account: PrivateSwapAccountRoute | null,
  purpose: PrivateQuotePurpose,
  scope?: Pick<PrivateSwapAccountRoute, 'walletId' | 'accountId'> & {
    readonly zcashFundingSource?: 'transparent' | 'shielded'
  }
): void {
  if (
    !account ||
    (scope && (account.walletId !== scope.walletId || account.accountId !== scope.accountId)) ||
    (purpose !== 'wallet-swap' &&
      purpose !== 'public-cross-chain-send' &&
      ((!/^[1-9]\d*$/.test(request.fromChain) &&
        !(purpose === 'public-private-send' && request.fromChain === 'zcash') &&
        !(purpose === 'private-swap' && request.fromChain === 'zcash')) ||
        (purpose === 'private-swap'
          ? request.confidentiality !== undefined
          : request.confidentiality !== 'basic')))
  ) {
    throw new Error('Private quote account changed. Get a new quote.')
  }
  if (
    request.fromChain === 'zcash' &&
    (purpose === 'wallet-swap' || purpose === 'private-swap') &&
    (scope?.zcashFundingSource !== undefined || request.sender.startsWith('u1')) &&
    scope?.zcashFundingSource !== (request.sender.startsWith('u1') ? 'shielded' : 'transparent')
  ) {
    throw new Error('Swap funding source does not match the quoted Zcash account.')
  }
  const source = account.networks.find(network => network.chainId === `eip155:${request.fromChain}`)
  if (purpose === 'public-private-send') {
    const zcashSource =
      request.fromChain === 'zcash'
        ? account.networks.find(network => network.chainId === getZcashChainId('mainnet'))
        : null
    if (
      request.fromChain !== request.toChain ||
      request.tokenIn.address.toLowerCase() !== request.tokenOut.address.toLowerCase() ||
      (request.fromChain === 'zcash'
        ? !request.recipient ||
          normalizeZcashTransparentRecipient(request.recipient, 'mainnet') !== request.recipient ||
          !zcashSource?.addresses?.some(
            address => address.value === request.sender && /^t[13]/.test(address.value)
          )
        : !source?.addresses?.some(
            address => address.value.toLowerCase() === request.sender.toLowerCase()
          ) ||
          !/^0x[0-9a-fA-F]{40}$/.test(request.recipient ?? '') ||
          /^0x0{40}$/i.test(request.recipient ?? ''))
    ) {
      throw new Error('Public Confidential Send route is invalid.')
    }
    return
  }
  if (
    purpose === 'wallet-swap' ||
    purpose === 'public-cross-chain-send' ||
    purpose === 'confidential-funding' ||
    purpose === 'public-private-move'
  ) {
    const chains = createInitialProductChainRegistry('mainnet').list()
    const chainId = (apiChainId: string) => {
      if (/^[1-9]\d*$/.test(apiChainId)) return `eip155:${apiChainId}`
      const family = RHEA_SWAP_CHAIN_CATALOG.find(
        chain => chain.apiChainId === apiChainId
      )?.walletFamily
      return chains.find(chain => chain.family === family)?.id
    }
    const sourceNetwork = account.networks.find(
      network => network.chainId === chainId(request.fromChain)
    )
    const destinationNetwork = account.networks.find(
      network => network.chainId === chainId(request.toChain)
    )
    const matches = (address: string, candidate: string | undefined, apiChainId: string) =>
      candidate !== undefined &&
      (/^[1-9]\d*$/.test(apiChainId)
        ? address.toLowerCase() === candidate.toLowerCase()
        : address === candidate)
    const sourceIsPublic = sourceNetwork?.addresses?.some(address =>
      matches(request.sender, address.value, request.fromChain)
    )
    if (purpose === 'public-cross-chain-send') {
      if (!sourceIsPublic || request.fromChain === request.toChain || !request.recipient) {
        throw new Error('Public cross-chain Send route is invalid.')
      }
      return
    }
    if (purpose === 'confidential-funding' || purpose === 'public-private-move') {
      if (
        !sourceIsPublic ||
        !destinationNetwork?.privateExecutionAddress ||
        !matches(
          request.recipient ?? '',
          destinationNetwork.privateExecutionAddress,
          request.toChain
        )
      ) {
        throw new Error('Confidential funding must stay in this Account.')
      }
      return
    }
    const recipient = request.recipient ?? ''
    const publicDestination = destinationNetwork?.addresses?.some(address =>
      matches(recipient, address.value, request.toChain)
    )
    if (
      !sourceIsPublic ||
      (request.fromChain === 'zcash' && !/^(?:t[13]|u1)/.test(request.sender)) ||
      !destinationNetwork ||
      !recipient ||
      !publicDestination ||
      (request.toChain === 'zcash' && !/^(?:t[13]|u1)/.test(recipient)) ||
      (/^[1-9]\d*$/.test(request.fromChain) &&
        /^[1-9]\d*$/.test(request.toChain) &&
        request.confidentiality !== undefined)
    ) {
      throw new Error('Swap must stay in this Account.')
    }
    return
  }
  const privateZcashSource =
    purpose === 'private-swap' &&
    request.fromChain === 'zcash' &&
    account.networks
      .find(network => network.chainId === getZcashChainId('mainnet'))
      ?.addresses?.some(
        address => address.value === request.sender && address.value.startsWith('u1')
      )
  if (
    !privateZcashSource &&
    (!source?.privateExecutionAddress ||
      source.privateExecutionAddress.toLowerCase() !== request.sender.toLowerCase())
  ) {
    throw new Error('Private quote source does not match this Account.')
  }
  if (purpose === 'private-cross-chain-send') {
    if (request.fromChain === request.toChain || !request.recipient) {
      throw new Error('Private cross-chain Send route is invalid.')
    }
    return
  }
  if (purpose === 'private-cross-chain-withdraw') {
    const destination = account.networks.find(
      network => network.chainId === `eip155:${request.toChain}`
    )
    const recipient = request.recipient?.toLowerCase()
    const origin = getPrivateWithdrawAsset(request.fromChain, request.tokenIn)
    const target = getPrivateWithdrawAsset(request.toChain, request.tokenOut)
    if (
      !scope ||
      request.fromChain === request.toChain ||
      !origin ||
      !target ||
      origin.group !== target.group ||
      origin.namespace !== target.namespace ||
      !recipient ||
      !/^0x[0-9a-f]{40}$/.test(recipient) ||
      /^0x0{40}$/.test(recipient) ||
      !destination?.addresses?.some(address => address.value.toLowerCase() === recipient) ||
      destination.privateExecutionAddress?.toLowerCase() === recipient
    ) {
      throw new Error('Cross-chain Withdraw must stay in this Account and asset.')
    }
    return
  }
  if (purpose === 'private-dapp-transfer') {
    if (
      request.fromChain !== request.toChain ||
      request.tokenIn.address.toLowerCase() !== request.tokenOut.address.toLowerCase() ||
      !/^0x[0-9a-fA-F]{40}$/.test(request.recipient ?? '') ||
      /^0x0{40}$/i.test(request.recipient ?? '')
    ) {
      throw new Error('Private dApp transfer route is invalid.')
    }
    return
  }
  if (purpose === 'private-transfer') {
    if (
      request.fromChain !== request.toChain ||
      request.tokenIn.address.toLowerCase() !== request.tokenOut.address.toLowerCase() ||
      !source?.addresses?.some(
        address => address.value.toLowerCase() === request.recipient?.toLowerCase()
      )
    ) {
      throw new Error('Private Move must stay in this Account and asset.')
    }
    return
  }
  if (purpose === 'private-swap' && request.toChain === 'zcash') {
    const destination = account.networks.find(
      network => network.chainId === getZcashChainId('mainnet')
    )
    if (
      !destination?.addresses?.some(
        address => address.value === request.recipient && address.value.startsWith('u1')
      )
    ) {
      throw new Error('Private Swap must stay in this Account.')
    }
    return
  }
  const destination = account.networks.find(
    network => network.chainId === `eip155:${request.toChain}`
  )
  if (
    !destination ||
    !/^0x[0-9a-fA-F]{40}$/.test(request.recipient ?? '') ||
    /^0x0{40}$/i.test(request.recipient ?? '') ||
    destination.privateExecutionAddress?.toLowerCase() !== request.recipient?.toLowerCase()
  ) {
    throw new Error('Private Swap must stay in this Account.')
  }
}

export function isEvmNativeQuoteAddress(chain: string, address: string): boolean {
  return new Set([
    '0x0000000000000000000000000000000000000000',
    '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
    getEvmNativeProtocolAssetId(`eip155:${chain}`)?.toLowerCase(),
    ...(chain === '137' ? ['0x0000000000000000000000000000000000001010'] : [])
  ]).has(address.toLowerCase())
}

export function getPrivateWithdrawAsset(chain: ChainRef, token: AssetRef) {
  if (
    token.chain !== chain ||
    !RHEA_SWAP_CHAIN_CATALOG.some(item => item.apiChainId === chain && item.walletFamily === 'evm')
  )
    return null
  const nativeAddress = isEvmNativeQuoteAddress(chain, token.address)
  if (
    Boolean(token.isNative) !== nativeAddress ||
    (!nativeAddress && !/^0x[0-9a-f]{40}$/i.test(token.address))
  )
    return null
  const asset = getEvmRouteAssetIdentity(`eip155:${chain}`, token.address, nativeAddress)
  const group = asset && getPrivateCrossChainTransferAssetGroup(asset)
  return asset && group
    ? {
        group,
        namespace: asset.namespace,
        id: `${asset.chainId}/${asset.namespace}:${asset.reference}`
      }
    : null
}

const RHEA_NATIVE_QUOTE_ADDRESSES = Object.freeze(
  new Map<string, string>([
    ['btc:nep141:btc.omft.near', 'btc'],
    ['solana:nep141:sol.omft.near', 'So11111111111111111111111111111111111111112'],
    ['zcash:nep141:zec.omft.near', 'zec']
  ])
)
const RHEA_NATIVE_CATALOG_ALIASES = new Map([
  ['zcash:zec:mainnet:native', { assetId: ASSET_PRICE_SOURCE_ASSETS.zec, quoteAddress: 'zec' }]
])

export function getRheaSwapTokenRouteAddress(
  token: Pick<RheaSwapToken, 'rheaChainId' | 'rheaAddress' | 'isNative'>
): string {
  const address = token.isNative
    ? (RHEA_NATIVE_QUOTE_ADDRESSES.get(`${token.rheaChainId}:${token.rheaAddress}`) ??
      RHEA_NATIVE_CATALOG_ALIASES.get(`${token.rheaChainId}:${token.rheaAddress}`)?.quoteAddress ??
      token.rheaAddress)
    : token.rheaAddress
  return /^[1-9]\d*$/.test(token.rheaChainId) ? address.toLowerCase() : address
}

export interface RheaSwapChainDescriptor {
  readonly apiChainId: ChainRef
  readonly tokenListChainId: number
  readonly blockchain: string
  readonly displayName: string
  readonly walletFamily?: 'evm' | 'solana' | 'near' | 'bitcoin' | 'zcash'
}

export const RHEA_SWAP_CHAIN_CATALOG: readonly RheaSwapChainDescriptor[] = Object.freeze([
  {
    apiChainId: '1',
    tokenListChainId: 1,
    blockchain: 'eth',
    displayName: 'Ethereum',
    walletFamily: 'evm'
  },
  {
    apiChainId: '10',
    tokenListChainId: 10,
    blockchain: 'op',
    displayName: 'Optimism',
    walletFamily: 'evm'
  },
  {
    apiChainId: '43114',
    tokenListChainId: 43114,
    blockchain: 'avax',
    displayName: 'Avalanche',
    walletFamily: 'evm'
  },
  {
    apiChainId: '4663',
    tokenListChainId: 4663,
    blockchain: 'robinhood',
    displayName: 'Robinhood Chain',
    walletFamily: 'evm'
  },
  {
    apiChainId: '999',
    tokenListChainId: 999,
    blockchain: 'hyperevm',
    displayName: 'HyperEVM',
    walletFamily: 'evm'
  },
  { apiChainId: '747474', tokenListChainId: 747474, blockchain: 'katana', displayName: 'Katana' },
  { apiChainId: '146', tokenListChainId: 146, blockchain: 'sonic', displayName: 'Sonic' },
  { apiChainId: '130', tokenListChainId: 130, blockchain: 'unichain', displayName: 'Unichain' },
  { apiChainId: '1672', tokenListChainId: 1672, blockchain: 'pharos', displayName: 'Pharos' },
  { apiChainId: '4217', tokenListChainId: 4217, blockchain: 'tempo', displayName: 'Tempo' },
  {
    apiChainId: '56',
    tokenListChainId: 56,
    blockchain: 'bsc',
    displayName: 'BNB Smart Chain',
    walletFamily: 'evm'
  },
  {
    apiChainId: '100',
    tokenListChainId: 100,
    blockchain: 'gnosis',
    displayName: 'Gnosis Chain',
    walletFamily: 'evm'
  },
  {
    apiChainId: '137',
    tokenListChainId: 137,
    blockchain: 'pol',
    displayName: 'Polygon',
    walletFamily: 'evm'
  },
  {
    apiChainId: '143',
    tokenListChainId: 143,
    blockchain: 'monad',
    displayName: 'Monad',
    walletFamily: 'evm'
  },
  {
    apiChainId: '196',
    tokenListChainId: 196,
    blockchain: 'xlayer',
    displayName: 'X Layer',
    walletFamily: 'evm'
  },
  {
    apiChainId: '8453',
    tokenListChainId: 8453,
    blockchain: 'base',
    displayName: 'Base',
    walletFamily: 'evm'
  },
  {
    apiChainId: '9745',
    tokenListChainId: 9745,
    blockchain: 'plasma',
    displayName: 'Plasma',
    walletFamily: 'evm'
  },
  {
    apiChainId: '42161',
    tokenListChainId: 42161,
    blockchain: 'arb',
    displayName: 'Arbitrum One',
    walletFamily: 'evm'
  },
  {
    apiChainId: '80094',
    tokenListChainId: 80094,
    blockchain: 'bera',
    displayName: 'Berachain',
    walletFamily: 'evm'
  },
  { apiChainId: 'tron', tokenListChainId: 195, blockchain: 'tron', displayName: 'Tron' },
  {
    apiChainId: 'solana',
    tokenListChainId: 501,
    blockchain: 'sol',
    displayName: 'Solana',
    walletFamily: 'solana'
  },
  { apiChainId: 'sui', tokenListChainId: 784, blockchain: 'sui', displayName: 'Sui' },
  {
    apiChainId: 'near',
    tokenListChainId: 900001,
    blockchain: 'near',
    displayName: 'NEAR',
    walletFamily: 'near'
  },
  {
    apiChainId: 'btc',
    tokenListChainId: 900002,
    blockchain: 'btc',
    displayName: 'Bitcoin',
    walletFamily: 'bitcoin'
  },
  {
    apiChainId: 'zcash',
    tokenListChainId: 900010,
    blockchain: 'zec',
    displayName: 'Zcash',
    walletFamily: 'zcash'
  },
  { apiChainId: 'aptos', tokenListChainId: 900012, blockchain: 'aptos', displayName: 'Aptos' }
])

export interface RheaSwapToken extends SwapToken {
  readonly rheaChainId: ChainRef
  readonly tokenListChainId: number
  readonly rheaAddress: string
  readonly isNative: boolean
  readonly sources: readonly string[]
  readonly isDisplaySeed?: true
}

export interface RheaSwapCatalogResult {
  readonly tokens: readonly RheaSwapToken[]
  readonly failedChainIds: readonly number[]
}

export function normalizeRheaSwapEvmTokenAssetId(
  assetId: string,
  chain: ChainRef,
  quoteAddress: string,
  isNative: boolean
): string {
  return !isNative &&
    /^[1-9]\d*$/.test(chain) &&
    /^0x[0-9a-fA-F]{40}$/.test(assetId) &&
    assetId.toLowerCase() === quoteAddress.toLowerCase()
    ? `eip155:${chain}/erc20:${quoteAddress.toLowerCase()}`
    : assetId
}

export interface RheaSwapQuoteRequest {
  readonly fromChain: ChainRef
  readonly toChain: ChainRef
  readonly tokenIn: AssetRef
  readonly tokenOut: AssetRef
  readonly amountIn: string
  readonly slippageBps: number
  readonly sender: string
  readonly recipient: string
  readonly quoteMode?: RheaSwapQuoteMode
  readonly confidentiality?: 'basic'
}

export type RheaSwapQuoteMode = 'fast' | 'best-price'

export interface RheaSwapQuoteView {
  readonly quoteHandle: string
  readonly appFeeBps?: number
  readonly recipient: string
  readonly estimatedOut: string
  readonly minAmountOut: string
  readonly router: string
  readonly routerName?: string
  readonly alternatives?: readonly RheaSwapRouteView[]
  readonly receivedAt: number
  readonly expiresAt: number | null
}

export interface RheaSwapRouteView {
  readonly index: number
  readonly router: string
  readonly routerName?: string
  readonly estimatedOut: string
  readonly minAmountOut: string
}

export function readRheaSwapRouterName(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.trim() : ''
  return name && name.length <= 128 && !CONTROL_CHARACTERS.test(name) ? name : undefined
}

export interface RheaSwapExecutionView {
  readonly kind: SwapExecution['kind']
  readonly chain: ChainRef
  readonly approvalRequired: boolean
  readonly target: string | null
  readonly amountRaw: string | null
}

export interface RheaSwapReviewView extends RheaSwapQuoteView {
  readonly executionId: string
  readonly timeEstimateSeconds?: number
  readonly isCrossChain: boolean
  readonly fromChain: ChainRef
  readonly toChain: ChainRef
  readonly tokenIn: AssetRef
  readonly tokenOut: AssetRef
  readonly amountIn: string
  readonly execution: RheaSwapExecutionView
}

export interface RheaSwapEvmCallView {
  readonly chainId: number
  readonly to: string
  readonly data: string
  readonly value: string
  readonly from: string | null
  readonly gasLimit?: string
}

export interface RheaSwapEvmTransactionPlan {
  readonly quoteHandle: string
  readonly executionId: string
  readonly transaction: RheaSwapEvmCallView
  readonly approval: Readonly<{
    readonly transaction: RheaSwapEvmCallView
    readonly spender: string
    readonly amountRaw: string
  }> | null
}

export interface RheaSwapEvmSignaturePlan {
  readonly quoteHandle: string
  readonly executionId: string
  readonly chainId: number
  readonly sender: string
  readonly signingScheme: string | null
  readonly typedDataJson: string
  readonly approval: RheaSwapEvmTransactionPlan['approval']
}

export interface RheaSwapEvmSignatureReview {
  readonly quoteHandle: string
  readonly executionId: string
  readonly chainId: string
  readonly sender: string
  readonly summary: SigningSummary
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export interface RheaSwapSolanaTransactionPlan {
  readonly quoteHandle: string
  readonly executionId: string
  readonly chain: string
  readonly transaction: string
  readonly format: string
  readonly metadata: Readonly<{
    readonly addressLookupTableAddresses: readonly string[]
    readonly recentBlockhash: string | null
    readonly txValidUntil: number | null
    readonly transactionSize: number | null
  }>
}

export interface RheaSwapSolanaTransactionReview {
  readonly quoteHandle: string
  readonly executionId: string
  readonly chainId: string
  readonly sender: string
  readonly summary: SigningSummary
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export interface RheaSwapNearTransactionBatchPlan {
  readonly quoteHandle: string
  readonly executionId: string
  readonly chain: string
  readonly tokenIn: string
  readonly amountIn: string
  readonly transactions: readonly Readonly<{
    readonly signerId: string | null
    readonly receiverId: string
    readonly actions: readonly unknown[]
  }>[]
}

export interface RheaSwapNearTransactionBatchReview {
  readonly quoteHandle: string
  readonly executionId: string
  readonly chainId: string
  readonly sender: string
  readonly summaries: readonly SigningSummary[]
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export interface RheaSwapSignedOrderResult {
  readonly submission: RheaSwapSubmissionView
  readonly graph: TransactionGraph
}

export interface RheaSwapSubmissionView {
  readonly quoteHandle: string
  readonly executionId: string
  readonly router: string
  readonly sourceHash: string
  readonly orderId: string | null
  readonly statusChainId: string | null
  readonly reportStatus: 'pending' | 'reported' | 'failed'
}

export interface RheaSwapOrderStatusView {
  readonly quoteHandle: string
  readonly orderId: string | null
  readonly router: string
  readonly status: OrderStatus
  readonly destinationHash: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function assertExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string
): void {
  const allowed = new Set([...required, ...optional])
  if (
    required.some(key => !Object.prototype.hasOwnProperty.call(value, key)) ||
    Object.keys(value).some(key => !allowed.has(key))
  ) {
    throw new Error(`${label} has invalid fields`)
  }
}

function readString(value: unknown, label: string, maximum = MAXIMUM_STRING_LENGTH): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value ||
    CONTROL_CHARACTERS.test(value)
  ) {
    throw new Error(`${label} must be a bounded non-empty string`)
  }
  return value
}

function readChainRef(value: unknown, label: string): ChainRef {
  const chainId = readString(value, label, 32) as ChainRef
  if (!RHEA_SWAP_CHAIN_CATALOG.some(chain => chain.apiChainId === chainId)) {
    throw new Error(`${label} is unsupported`)
  }
  return chainId
}

function readAssetRef(value: unknown, expectedChain: ChainRef, label: string): AssetRef {
  if (!isRecord(value)) throw new Error(`${label} must be an object`)
  assertExactKeys(value, ['chain', 'address'], ['symbol', 'decimals', 'isNative'], label)
  const chain = readChainRef(value.chain, `${label}.chain`)
  if (chain !== expectedChain) throw new Error(`${label} chain mismatch`)
  const decimals = value.decimals
  if (
    decimals !== undefined &&
    (typeof decimals !== 'number' ||
      !Number.isSafeInteger(decimals) ||
      decimals < 0 ||
      decimals > 255)
  ) {
    throw new Error(`${label}.decimals is invalid`)
  }
  if (value.isNative !== undefined && typeof value.isNative !== 'boolean') {
    throw new Error(`${label}.isNative is invalid`)
  }
  return Object.freeze({
    chain,
    address: readString(value.address, `${label}.address`),
    ...(value.symbol === undefined
      ? {}
      : { symbol: readString(value.symbol, `${label}.symbol`, 64) }),
    ...(decimals === undefined ? {} : { decimals: decimals as number }),
    ...(value.isNative === undefined ? {} : { isNative: value.isNative })
  })
}

export function parseRheaSwapQuoteRequest(value: unknown): RheaSwapQuoteRequest {
  if (!isRecord(value)) throw new Error('RHEA Swap quote request must be an object')
  assertExactKeys(
    value,
    [
      'fromChain',
      'toChain',
      'tokenIn',
      'tokenOut',
      'amountIn',
      'slippageBps',
      'sender',
      'recipient'
    ],
    ['confidentiality', 'quoteMode'],
    'RHEA Swap quote request'
  )
  const fromChain = readChainRef(value.fromChain, 'RHEA Swap source chain')
  const toChain = readChainRef(value.toChain, 'RHEA Swap destination chain')
  if (typeof value.amountIn !== 'string' || !/^[1-9][0-9]{0,77}$/.test(value.amountIn)) {
    throw new Error('RHEA Swap amount must be a positive base-unit integer')
  }
  if (
    !Number.isSafeInteger(value.slippageBps) ||
    (value.slippageBps as number) < 0 ||
    (value.slippageBps as number) > 5_000
  ) {
    throw new Error('RHEA Swap slippage is invalid')
  }
  if (value.confidentiality !== undefined && value.confidentiality !== 'basic') {
    throw new Error('RHEA Swap confidentiality is invalid')
  }
  if (
    value.quoteMode !== undefined &&
    value.quoteMode !== 'fast' &&
    value.quoteMode !== 'best-price'
  ) {
    throw new Error('RHEA Swap quote mode is invalid')
  }
  return Object.freeze({
    fromChain,
    toChain,
    tokenIn: readAssetRef(value.tokenIn, fromChain, 'RHEA Swap source asset'),
    tokenOut: readAssetRef(value.tokenOut, toChain, 'RHEA Swap destination asset'),
    amountIn: value.amountIn,
    slippageBps: value.slippageBps as number,
    sender: readString(value.sender, 'RHEA Swap sender'),
    recipient: readString(value.recipient, 'RHEA Swap recipient'),
    ...(value.quoteMode === undefined ? {} : { quoteMode: value.quoteMode as RheaSwapQuoteMode }),
    ...(value.confidentiality === undefined ? {} : { confidentiality: 'basic' as const })
  })
}

export function toRheaSwapProtocolRequest(
  value: RheaSwapQuoteRequest,
  purpose?: PrivateQuotePurpose
): QuoteRequest {
  const { quoteMode, ...quoteFields } = value
  const fast = quoteMode === 'fast'
  return Object.freeze({
    ...quoteFields,
    tokenIn: toRheaSwapProtocolAsset(value.tokenIn),
    tokenOut: toRheaSwapProtocolAsset(value.tokenOut),
    extensions: Object.freeze({ referral: rheaSwapReferral(purpose) }),
    quoteWaitingTimeMs: fast ? 2_000 : 6_000,
    sameChainTimeoutMs: fast ? 1_000 : 1_500,
    crossChainTimeoutMs: fast ? 2_000 : 6_000
  })
}

function toRheaSwapProtocolAsset(asset: AssetRef): AssetRef {
  // Retained catalog values must not leak a catalog-only identifier into the quote API.
  const alias = RHEA_NATIVE_CATALOG_ALIASES.get(`${asset.chain}:${asset.address}`)
  return alias ? Object.freeze({ ...asset, address: alias.quoteAddress, isNative: true }) : asset
}

export function toRheaSwapToken(item: SwapTokenListItem): RheaSwapToken {
  const descriptor = RHEA_SWAP_CHAIN_CATALOG.find(
    chain => chain.tokenListChainId === item.tokenListChainId
  )
  if (!descriptor || descriptor.apiChainId !== item.chain) {
    throw new Error('RHEA Swap token chain metadata mismatch')
  }
  const numericPrice = item.price === null ? 0 : Number(item.price)
  if (!Number.isFinite(numericPrice) || numericPrice < 0) {
    throw new Error('RHEA Swap token price is invalid')
  }
  const updatedAt = item.priceUpdatedAt ?? 0
  const priceUpdatedAt = new Date(updatedAt > 0 ? updatedAt * 1_000 : 0).toISOString()
  const icon = item.logoURI && item.logoURI.startsWith('https://') ? item.logoURI : null
  const catalogAssetId =
    RHEA_NATIVE_CATALOG_ALIASES.get(`${item.chain}:${item.assetId}`)?.assetId ?? item.assetId
  const nativeQuoteAddress = RHEA_NATIVE_QUOTE_ADDRESSES.get(`${item.chain}:${catalogAssetId}`)
  const isEvmChain = /^[0-9]+$/.test(descriptor.apiChainId)
  const evmNativeAssetId = isEvmChain
    ? getEvmNativeProtocolAssetId(`eip155:${descriptor.apiChainId}`)
    : null
  // NearIntents source rows may identify native EVM assets only by their protocol ID.
  const isNative =
    item.isNative ||
    nativeQuoteAddress !== undefined ||
    (evmNativeAssetId !== null && catalogAssetId === evmNativeAssetId)
  const chainScopedCatalogAssetId =
    isEvmChain && !evmNativeAssetId
      ? `eip155:${descriptor.apiChainId}/${isNative ? 'slip44:60' : `erc20:${readEvmQuoteAddress(item)}`}`
      : catalogAssetId
  const quoteAddress = nativeQuoteAddress
    ? nativeQuoteAddress
    : isEvmChain && !isNative
      ? readEvmQuoteAddress(item)
      : isRecord(item.raw) && typeof item.raw.address === 'string'
        ? readString(item.raw.address, 'RHEA Swap quote token address')
        : readString(item.address, 'RHEA Swap quote token address')
  const assetId = isNative
    ? (evmNativeAssetId ?? chainScopedCatalogAssetId)
    : normalizeRheaSwapEvmTokenAssetId(chainScopedCatalogAssetId, item.chain, quoteAddress, false)
  return Object.freeze({
    assetId: readString(assetId, 'RHEA Swap asset ID'),
    blockchain: descriptor.blockchain,
    contractAddress: isNative ? null : item.contractAddress,
    decimals: item.decimals,
    icon,
    price: numericPrice,
    priceUpdatedAt,
    symbol: readString(item.symbol, 'RHEA Swap token symbol', 64),
    rheaChainId: item.chain,
    tokenListChainId: item.tokenListChainId,
    rheaAddress: quoteAddress,
    isNative,
    sources: Object.freeze(
      item.sources.map(source => readString(source, 'RHEA Swap token source', 64))
    )
  })
}

function readEvmQuoteAddress(item: SwapTokenListItem): string {
  const candidate = item.contractAddress ?? item.address
  if (typeof candidate !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(candidate)) {
    throw new Error('RHEA Swap EVM quote token address is invalid')
  }
  return candidate.toLowerCase()
}

export function toRheaSwapExecutionView(build: SwapBuild): RheaSwapExecutionView {
  const execution = build.execution
  const target =
    execution.kind === 'evm-transaction'
      ? execution.tx.to
      : execution.kind === 'evm-signature'
        ? execution.request.router
        : execution.kind === 'near-transaction-batch'
          ? (execution.transactions[0]?.receiverId ?? null)
          : execution.kind === 'solana-transaction'
            ? null
            : 'depositAddress' in execution
              ? execution.depositAddress
              : null
  const amountRaw =
    'amount' in execution && RAW_AMOUNT_PATTERN.test(execution.amount)
      ? execution.amount
      : execution.kind === 'evm-transaction'
        ? execution.tx.value
        : null
  return Object.freeze({
    kind: execution.kind,
    chain: execution.chain,
    approvalRequired:
      (execution.kind === 'evm-transaction' || execution.kind === 'evm-signature') &&
      execution.approval !== undefined,
    target,
    amountRaw
  })
}
