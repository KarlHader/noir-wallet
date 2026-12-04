import { NYM_PRIVATE_BROADCAST } from '../../config/nym-private-broadcast.ts'
import type { NymRouterDecision } from './fetch-router.ts'
import type { NymRouting } from './private-broadcast-protocol.ts'

/**
 * What this context's fetch router currently does with a request, for code that waits for the
 * answer. It never decides routing: the router reads the saved choice again for every request.
 * A context without a router keeps the initial state, where nothing is routed.
 */

type Classify = (request: {
  url: string
  method: string
  bodyText?: string | null
}) => NymRouterDecision

let classify: Classify | null = null
let routing: NymRouting | null = null

/** Shares the installed router's policy. */
export function setNymRoutingPolicy(next: Classify | null): void {
  classify = next
}

/** Records the Nym choice the router last read, or null when it could not be read. */
export function noteNymRouting(next: NymRouting | null): void {
  routing = next
}

export interface NymAwaitedRequest {
  readonly url: string
  /** Defaults to GET. */
  readonly method?: string
  /** A text body, when the request has one; it tells a JSON-RPC call's category. */
  readonly bodyText?: string | null
}

/** Whether this context's router currently sends `request` through the Nym tunnel. */
export function isNymRoutedRequest(request: NymAwaitedRequest): boolean {
  if (!classify || !routing?.enabled) return false
  const decision = classify({
    url: request.url,
    method: request.method ?? 'GET',
    bodyText: request.bodyText
  })
  return decision.route === 'nym' && routing.groups[decision.group]
}

/**
 * How long to wait for `request`: its own timeout, or for a routed request at least the relay's
 * bound. The mixnet answers in seconds to minutes and cannot withdraw a request it was handed,
 * so a wait sized for a direct connection would abandon answers that are still on their way.
 */
export function nymRequestTimeoutMs(request: NymAwaitedRequest, timeoutMs: number): number {
  return isNymRoutedRequest(request)
    ? Math.max(timeoutMs, NYM_PRIVATE_BROADCAST.relayTimeoutMs)
    : timeoutMs
}
