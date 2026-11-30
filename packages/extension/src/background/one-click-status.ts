import { getConfidentialFundingNetworkConfig } from '@/config/intents'
import type { OneClickOrder, OneClickViewer } from '@/core/services/near-intents/one-click-order'
import {
  OneClickStatusClient,
  type OneClickAccount,
  type OneClickChallenge
} from '@/core/services/near-intents/one-click-status-client'
import { zecSwapJsonRequest } from '@/core/nym/zec-swap-route'
import { hasOneClickWalletAccount, resolveOneClickSigner } from './one-click-status-signing'
import { oneClickStatusTokens } from './one-click-status-tokens'

export { resolveZcashOneClickViewer } from './one-click-status-signing'

const client = new OneClickStatusClient({
  tokens: oneClickStatusTokens,
  resolveSigner: resolveOneClickSigner
})

/**
 * Reads orders that spend ZEC outside Confidential. Its status reads and sign-ins follow the
 * user's Nym routing choice like the quote before them, and never fall back to a direct request.
 */
const zecSwapClient = new OneClickStatusClient({
  tokens: oneClickStatusTokens,
  resolveSigner: resolveOneClickSigner,
  request: zecSwapJsonRequest
})

export async function authorizeOneClickOrderOwner(
  scope: OneClickAccount & { readonly viewer: OneClickViewer },
  sign: (challenge: OneClickChallenge) => Promise<Record<string, string>>
): Promise<void> {
  const config = getConfidentialFundingNetworkConfig(scope.network)
  if (
    !config ||
    !(await hasOneClickWalletAccount(scope)) ||
    !(await client.authorizeOwner({ ...scope, endpoint: config.oneClickApiUrl }, sign))
  ) {
    throw new Error('Could not authorize access to the Confidential order.')
  }
}

type OneClickStatusQuery = OneClickAccount & {
  readonly order: OneClickOrder
  readonly signal?: AbortSignal
}

async function queryOrderStatus(
  statusClient: OneClickStatusClient,
  input: OneClickStatusQuery
): Promise<unknown | null> {
  const { network, walletId, accountId, order, signal } = input
  const config = getConfidentialFundingNetworkConfig(network)
  if (!config || !order.viewer || !(await hasOneClickWalletAccount(input))) return null
  return statusClient.query(
    { network, walletId, accountId, endpoint: config.oneClickApiUrl, viewer: order.viewer },
    order,
    signal
  )
}

export async function queryOneClickOrderStatus(
  input: OneClickStatusQuery
): Promise<unknown | null> {
  return queryOrderStatus(client, input)
}

/** Status of an order that spends ZEC outside Confidential; see `zecSwapClient`. */
export async function queryZecSwapOrderStatus(input: OneClickStatusQuery): Promise<unknown | null> {
  return queryOrderStatus(zecSwapClient, input)
}
