import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { readNymRouting } from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { fetchJsonWithTimeout } from '@/lib/fetch-utils'
import { nymDirectFetch } from './fetch-router'
import { nymPrivateFetch } from './private-fetch-relay'

/**
 * Options that send a swap request spending ZEC through the Nym tunnel while the user routes
 * Zcash requests there, or directly when their ZEC swap switch is off. An unreadable routing
 * choice rejects instead of sending directly.
 */
export async function zecSwapRouteOptions(
  spendsZec: boolean
): Promise<{ transport: typeof fetch; timeoutMs?: number } | null> {
  if (!spendsZec || !NYM_PRIVATE_BROADCAST.available || !NYM_PRIVATE_BROADCAST.routes.zecSwap) {
    return null
  }
  const routing = await readNymRouting()
  // With Nym routing off the request follows the router, which sends it directly.
  if (!routing.enabled) return null
  // The router would route this request with every other swap; this switch keeps it direct.
  if (!routing.routes.zecSwap) return { transport: nymDirectFetch }
  return { transport: nymPrivateFetch, timeoutMs: NYM_PRIVATE_BROADCAST.relayTimeoutMs }
}

/**
 * JSON requests about an order that spends ZEC (its status read and the sign-in before it).
 * The routing choice is read for every request, so each one follows the user's current setting.
 */
export const zecSwapJsonRequest: typeof fetchJsonWithTimeout = async (input, init) =>
  fetchJsonWithTimeout(input, { ...init, ...(await zecSwapRouteOptions(true)) })
