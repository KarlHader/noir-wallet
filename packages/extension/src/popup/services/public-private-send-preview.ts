import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import {
  nearDirectCatalogToken,
  nearDirectQuoteAsset
} from '@/core/chains/near/near-incognito-move'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { RheaSwapQuoteMode, RheaSwapToken } from '@/core/services/rhea-swap'
import { getSendRouteCostFromAmounts } from './send-route-cost'
import { preferWalletEvmQuoteToken } from './token-address-discovery'
import {
  resolveWalletOwnedQuoteAsset,
  resolveWalletSwapSourceToken,
  selectWalletOwnedQuoteAssetExecution
} from '@/popup/services/quote-deposit-transfer-client'
import type { AdditionalReceiveTargetsView } from '@/popup/services/receive-targets-client'
import {
  buildLiveSwapQuoteRequest,
  isConfidentialSwapDestinationSupported
} from '@/popup/services/swap-page-model'

function canonicalNearAccountId(value: string): string | null {
  try {
    const accountId = parseNearAccountId(value)
    return accountId === value ? accountId : null
  } catch {
    return null
  }
}

function sameNearDirectToken(left: RheaSwapToken, right: RheaSwapToken): boolean {
  return (
    left.assetId === right.assetId &&
    left.blockchain === right.blockchain &&
    left.rheaChainId === right.rheaChainId &&
    left.rheaAddress === right.rheaAddress &&
    left.decimals === right.decimals &&
    left.isNative === right.isNative
  )
}

function resolveNearPublicPrivateSendQuotePair(input: {
  readonly assetId: string
  readonly chainId: string
  readonly sender: string
  readonly portfolio: PortfolioReadModel
  readonly receiveTargets: AdditionalReceiveTargetsView
  readonly sourceTokens: readonly RheaSwapToken[]
  readonly destinationTokens: readonly RheaSwapToken[]
}): Readonly<{
  sourceToken: RheaSwapToken
  destinationToken: RheaSwapToken
}> | null {
  if (input.chainId !== NEAR_MAINNET_CHAIN_ID) return null
  const asset = input.portfolio.assets.find(candidate => candidate.asset.id === input.assetId)
  if (!asset || asset.asset.chainId !== input.chainId) return null
  const quoteAsset = nearDirectQuoteAsset(asset.asset)
  if (!quoteAsset) return null
  const sourceToken = nearDirectCatalogToken(input.sourceTokens, quoteAsset)
  if (!sourceToken || sourceToken.rheaChainId !== 'near') return null
  const source = resolveWalletOwnedQuoteAsset(sourceToken, input.portfolio, input.receiveTargets)
  const publicSource = source
    ? selectWalletOwnedQuoteAssetExecution(source, 'main', undefined, true)
    : null
  if (
    publicSource?.family !== 'near' ||
    publicSource.asset.asset.id !== input.assetId ||
    publicSource.chain.chain.id !== input.chainId ||
    publicSource.refundAddress !== input.sender
  ) {
    return null
  }
  const listedDestination = nearDirectCatalogToken(input.destinationTokens, quoteAsset)
  const destinationToken =
    listedDestination &&
    sameNearDirectToken(listedDestination, sourceToken) &&
    (isConfidentialSwapDestinationSupported(listedDestination) ||
      listedDestination.rheaChainId === 'near')
      ? listedDestination
      : sourceToken
  if (
    !sameNearDirectToken(destinationToken, sourceToken) ||
    (!isConfidentialSwapDestinationSupported(destinationToken) &&
      destinationToken.rheaChainId !== 'near')
  ) {
    return null
  }
  return Object.freeze({ sourceToken, destinationToken })
}

export function resolvePublicPrivateSendQuotePair(input: {
  readonly assetId: string
  readonly chainId: string
  readonly sender: string
  readonly portfolio: PortfolioReadModel
  readonly receiveTargets: AdditionalReceiveTargetsView
  readonly sourceTokens: readonly RheaSwapToken[]
  readonly destinationTokens: readonly RheaSwapToken[]
}): Readonly<{
  sourceToken: RheaSwapToken
  destinationToken: RheaSwapToken
}> | null {
  if (input.chainId === NEAR_MAINNET_CHAIN_ID) {
    return resolveNearPublicPrivateSendQuotePair(input)
  }
  const requested = resolveWalletSwapSourceToken(
    input.assetId,
    input.sourceTokens,
    input.portfolio,
    input.receiveTargets
  )
  const asset = input.portfolio.assets.find(candidate => candidate.asset.id === input.assetId)
  const catalogToken = input.sourceTokens.find(
    token => token.assetId === requested?.assetId && token.blockchain === requested?.blockchain
  )
  const sourceToken =
    asset?.asset.chainId === input.chainId ? preferWalletEvmQuoteToken(asset, catalogToken) : null
  if (!sourceToken) return null
  const source = resolveWalletOwnedQuoteAsset(sourceToken, input.portfolio, input.receiveTargets)
  const publicSource = source
    ? selectWalletOwnedQuoteAssetExecution(source, 'main', undefined, true)
    : null
  if (
    publicSource?.family !== 'evm' ||
    publicSource.asset.asset.id !== input.assetId ||
    publicSource.chain.chain.id !== input.chainId ||
    publicSource.refundAddress.toLowerCase() !== input.sender.toLowerCase()
  ) {
    return null
  }
  const destinationToken =
    input.destinationTokens.find(
      token =>
        token.assetId === sourceToken.assetId &&
        token.blockchain === sourceToken.blockchain &&
        token.rheaChainId === sourceToken.rheaChainId &&
        token.rheaAddress === sourceToken.rheaAddress &&
        token.decimals === sourceToken.decimals &&
        isConfidentialSwapDestinationSupported(token)
    ) ?? sourceToken
  return destinationToken ? Object.freeze({ sourceToken, destinationToken }) : null
}

export function buildZcashPublicPrivateSendPreviewRequest(input: {
  readonly sourceTokens: readonly RheaSwapToken[]
  readonly destinationTokens: readonly RheaSwapToken[]
  readonly amount: string
  readonly sender: string
  readonly recipient: string
  readonly slippage: number
  readonly quoteMode: RheaSwapQuoteMode
}): ReturnType<typeof buildLiveSwapQuoteRequest> {
  const tokenIn = input.sourceTokens.find(
    token => token.assetId === ZEC_ZCASH_ASSET && token.blockchain === 'zec'
  )
  const tokenOut = input.destinationTokens.find(
    token => token.assetId === ZEC_ZCASH_ASSET && token.blockchain === 'zec'
  )
  if (!tokenIn || !tokenOut) return null
  return buildLiveSwapQuoteRequest({
    tokenIn,
    tokenOut,
    amountIn: input.amount,
    slippage: input.slippage,
    quoteMode: input.quoteMode,
    refundAddress: input.sender,
    recipientAddress: input.recipient,
    confidentiality: 'basic',
    blocked: false
  })
}

interface PublicPrivateSendPreviewIdentity {
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly endpointKey: string
  readonly portfolioWalletId: string
  readonly portfolioAccountId: string
  readonly assetId: string
  readonly assetReference: string
  readonly assetDecimals: number
  readonly chainId: string
  readonly sender: string
  readonly recipient: string
  readonly amountRaw: string
  readonly slippage: number
  readonly quoteMode: RheaSwapQuoteMode
  readonly feeSelectionKey: string
}

export function createPublicPrivateSendPreviewKey(
  input: PublicPrivateSendPreviewIdentity
): string | null {
  const nearMainnet = input.chainId === NEAR_MAINNET_CHAIN_ID
  const sender = nearMainnet ? canonicalNearAccountId(input.sender) : input.sender
  const recipient = nearMainnet
    ? canonicalNearAccountId(input.recipient)
    : /^0x[0-9a-fA-F]{40}$/.test(input.recipient)
      ? input.recipient
      : null
  if (
    input.network !== 'mainnet' ||
    !input.walletId ||
    !input.accountId ||
    input.portfolioWalletId !== input.walletId ||
    input.portfolioAccountId !== input.accountId ||
    !input.assetId ||
    !input.assetReference ||
    !input.chainId ||
    !sender ||
    !recipient ||
    !/^[1-9]\d*$/.test(input.amountRaw) ||
    !Number.isInteger(input.assetDecimals) ||
    input.assetDecimals < 0 ||
    !Number.isFinite(input.slippage)
  ) {
    return null
  }
  return JSON.stringify([
    input.network,
    input.walletId,
    input.accountId,
    input.endpointKey,
    input.assetId,
    input.assetReference,
    input.assetDecimals,
    input.chainId,
    nearMainnet ? sender : sender.toLowerCase(),
    recipient,
    input.amountRaw,
    input.slippage,
    input.quoteMode,
    input.feeSelectionKey
  ])
}

export function buildPublicPrivateSendPreviewRequest(
  input: PublicPrivateSendPreviewIdentity & {
    readonly amount: string
    readonly sourceToken: RheaSwapToken
    readonly destinationToken: RheaSwapToken
  }
) {
  // isConfidentialSwapDestinationSupported lists Zcash and EVM only. NEAR direct quotes use rhea chain "near".
  const nearMainnetDestination =
    input.chainId === NEAR_MAINNET_CHAIN_ID &&
    input.sourceToken.rheaChainId === 'near' &&
    input.destinationToken.rheaChainId === 'near'
  if (
    input.network !== 'mainnet' ||
    !input.walletId ||
    !input.accountId ||
    input.sourceToken.assetId !== input.destinationToken.assetId ||
    input.sourceToken.rheaChainId !== input.destinationToken.rheaChainId ||
    input.sourceToken.rheaAddress !== input.destinationToken.rheaAddress ||
    input.sourceToken.decimals !== input.destinationToken.decimals ||
    !(
      nearMainnetDestination ||
      (input.chainId !== NEAR_MAINNET_CHAIN_ID &&
        isConfidentialSwapDestinationSupported(input.destinationToken))
    )
  ) {
    return null
  }
  const quote = buildLiveSwapQuoteRequest({
    tokenIn: input.sourceToken,
    tokenOut: input.destinationToken,
    amountIn: input.amount,
    slippage: input.slippage,
    quoteMode: input.quoteMode,
    refundAddress: input.sender,
    recipientAddress: input.recipient,
    confidentiality: 'basic',
    blocked: false
  })
  const key = createPublicPrivateSendPreviewKey(input)
  if (!quote || !key || quote.amount !== input.amountRaw) return null
  return Object.freeze({
    key,
    amountRaw: quote.amount,
    request: quote.request
  })
}

export function getPublicPrivateSendRouteCost(input: {
  readonly amountInRaw: string
  readonly estimatedOutRaw: string
  readonly decimals: number
  readonly outputDecimals?: number
}): string | null {
  return getSendRouteCostFromAmounts(input)
}
