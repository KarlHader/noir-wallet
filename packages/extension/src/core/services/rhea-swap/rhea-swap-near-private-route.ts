import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { isNearFungibleContractId } from '@/core/chains/near/near-portfolio-assets'
import { createInitialProductChainRegistry, getZcashChainId } from '@/core/chains/registry'
import { assertNearIncognitoDirectQuote } from '@/core/chains/near/near-incognito-move'
import type { QuoteRequest } from './rhea-swap-protocol'
import type { PrivateQuotePurpose, PrivateSwapAccountRoute } from './rhea-swap-model'

type EstablishedPrivateQuoteRoute = (
  request: Pick<
    QuoteRequest,
    'fromChain' | 'toChain' | 'tokenIn' | 'tokenOut' | 'sender' | 'recipient' | 'confidentiality'
  >,
  account: PrivateSwapAccountRoute | null,
  purpose: PrivateQuotePurpose,
  scope?: Pick<PrivateSwapAccountRoute, 'walletId' | 'accountId'> & {
    readonly zcashFundingSource?: 'transparent' | 'shielded'
  }
) => void

export const NEAR_INCOGNITO_UNFUNDED_ERROR = 'This quote cannot fund the Incognito NEAR account.'

const PRIVATE_SWAP_ACCOUNT_ERROR = 'Private Swap must stay in this Account.'
const PRIVATE_QUOTE_CHANGED = 'Private quote account changed. Get a new quote.'
const PUBLIC_CONFIDENTIAL_SEND_INVALID = 'Public Confidential Send route is invalid.'
const NEAR_IMPLICIT_ACCOUNT = /^[0-9a-f]{64}$/

/** Same alias rule as quoteTokenAddress in near-incognito-move. Native quotes share wrap.near. */
function nearQuoteTokenAddress(address: string): string {
  return address === 'near' || address === 'native' ? 'wrap.near' : address
}

function canonicalNearRecipient(value: string | undefined): string | null {
  if (typeof value !== 'string') return null
  try {
    const accountId = parseNearAccountId(value)
    return accountId === value ? accountId : null
  } catch {
    return null
  }
}

/**
 * Public Send to any canonical NEAR account. The recipient does not have to be
 * this account's PEA; that constraint belongs to public-private-move.
 */
function assertNearPublicPrivateSendQuote(
  request: Pick<
    QuoteRequest,
    'fromChain' | 'toChain' | 'tokenIn' | 'tokenOut' | 'sender' | 'recipient' | 'confidentiality'
  >,
  account: PrivateSwapAccountRoute | null,
  scope:
    | (Pick<PrivateSwapAccountRoute, 'walletId' | 'accountId'> & {
        readonly zcashFundingSource?: 'transparent' | 'shielded'
      })
    | undefined
): void {
  if (
    !account ||
    (scope && (account.walletId !== scope.walletId || account.accountId !== scope.accountId)) ||
    request.confidentiality !== 'basic'
  ) {
    throw new Error(PRIVATE_QUOTE_CHANGED)
  }
  const chainId = nearMainnetChainId()
  const network = chainId
    ? account.networks.find(candidate => candidate.chainId === chainId)
    : undefined
  const mains = network?.addresses?.map(address => address.value) ?? []
  const pea = network?.privateExecutionAddress
  const tokenIn = nearQuoteTokenAddress(request.tokenIn.address)
  const tokenOut = nearQuoteTokenAddress(request.tokenOut.address)
  const recipient = canonicalNearRecipient(request.recipient)
  if (
    request.fromChain !== 'near' ||
    request.toChain !== 'near' ||
    tokenIn !== tokenOut ||
    !isNearFungibleContractId(tokenIn) ||
    !mains.includes(request.sender) ||
    request.sender === pea ||
    recipient === null ||
    recipient === request.sender
  ) {
    throw new Error(PUBLIC_CONFIDENTIAL_SEND_INVALID)
  }
}

function nearMainnetChainId(): string | undefined {
  return createInitialProductChainRegistry('mainnet')
    .list()
    .find(chain => chain.family === 'near')?.id
}

/**
 * Private Swap output must land on this Account. NEAR receives at the persisted
 * implicit PEA; Zcash receives at a shielded address; EVM receives at that
 * chain's private execution address.
 */
export function assertPrivateSwapDestination(
  request: Pick<QuoteRequest, 'toChain' | 'recipient'>,
  account: PrivateSwapAccountRoute
): void {
  if (request.toChain === 'near') {
    const chainId = nearMainnetChainId()
    const destination = chainId
      ? account.networks.find(network => network.chainId === chainId)
      : undefined
    const pea = destination?.privateExecutionAddress
    const mainAddresses = destination?.addresses?.map(address => address.value) ?? []
    if (
      typeof pea !== 'string' ||
      !NEAR_IMPLICIT_ACCOUNT.test(pea) ||
      mainAddresses.includes(pea) ||
      request.recipient !== pea
    ) {
      throw new Error(PRIVATE_SWAP_ACCOUNT_ERROR)
    }
    return
  }
  if (request.toChain === 'zcash') {
    const destination = account.networks.find(
      network => network.chainId === getZcashChainId('mainnet')
    )
    if (
      !destination?.addresses?.some(
        address => address.value === request.recipient && address.value.startsWith('u1')
      )
    ) {
      throw new Error(PRIVATE_SWAP_ACCOUNT_ERROR)
    }
    return
  }
  const destination = /^[1-9]\d*$/.test(request.toChain)
    ? account.networks.find(network => network.chainId === `eip155:${request.toChain}`)
    : undefined
  if (
    !destination ||
    !/^0x[0-9a-fA-F]{40}$/.test(request.recipient ?? '') ||
    /^0x0{40}$/i.test(request.recipient ?? '') ||
    destination.privateExecutionAddress?.toLowerCase() !== request.recipient?.toLowerCase()
  ) {
    throw new Error(PRIVATE_SWAP_ACCOUNT_ERROR)
  }
}

/**
 * Public NEAR quotes keep the established account checks. Incognito quotes must
 * use the persisted PEA and never fall through to the public Main route.
 */
export function assertNearPrivateQuoteRoute(
  request: Pick<
    QuoteRequest,
    'fromChain' | 'toChain' | 'tokenIn' | 'tokenOut' | 'sender' | 'recipient' | 'confidentiality'
  >,
  account: PrivateSwapAccountRoute | null,
  purpose: PrivateQuotePurpose,
  scope:
    | (Pick<PrivateSwapAccountRoute, 'walletId' | 'accountId'> & {
        readonly zcashFundingSource?: 'transparent' | 'shielded'
      })
    | undefined,
  assertCurrentPublicRoute: EstablishedPrivateQuoteRoute
): void {
  if (purpose === 'wallet-swap' || purpose === 'public-cross-chain-send') {
    assertCurrentPublicRoute(request, account, purpose, scope)
    return
  }
  if (
    purpose === 'confidential-funding' ||
    purpose === 'public-private-move' ||
    purpose === 'private-transfer'
  ) {
    assertNearIncognitoDirectQuote(request, account, purpose, scope)
    return
  }
  if (purpose === 'public-private-send') {
    assertNearPublicPrivateSendQuote(request, account, scope)
    return
  }
  if (purpose !== 'private-swap' && purpose !== 'private-cross-chain-send') {
    throw new Error(PRIVATE_QUOTE_CHANGED)
  }
  const chainId = nearMainnetChainId()
  const network = chainId
    ? account?.networks.find(candidate => candidate.chainId === chainId)
    : undefined
  const pea = network?.privateExecutionAddress
  const mainAddresses = network?.addresses?.map(address => address.value) ?? []
  const senderIsPublicMain = mainAddresses.includes(request.sender)
  const peaReady =
    Boolean(account) &&
    (!scope || (account?.walletId === scope.walletId && account.accountId === scope.accountId)) &&
    request.confidentiality === undefined &&
    typeof pea === 'string' &&
    NEAR_IMPLICIT_ACCOUNT.test(pea) &&
    !mainAddresses.includes(pea) &&
    request.sender === pea &&
    (request.toChain !== 'near' || request.recipient === pea)
  if (peaReady) {
    if (purpose === 'private-swap') {
      if (!account) throw new Error('Private quote account changed. Get a new quote.')
      assertPrivateSwapDestination(request, account)
    }
    return
  }
  if (
    senderIsPublicMain ||
    request.sender !== pea ||
    (request.toChain === 'near' && request.recipient !== pea)
  ) {
    throw new Error(NEAR_INCOGNITO_UNFUNDED_ERROR)
  }
  throw new Error('Private quote account changed. Get a new quote.')
}
