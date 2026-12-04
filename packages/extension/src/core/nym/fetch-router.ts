import {
  NYM_UNAVAILABLE_ERROR,
  type NymRouteGroup,
  type NymRouting
} from './private-broadcast-protocol'

/** What the router needs from a request's classification; `route-policy` supplies it. */
export type NymRouterDecision =
  | { readonly route: 'direct' }
  | {
      readonly route: 'nym'
      readonly group: NymRouteGroup
      /** The finer kind behind the group. The router only forwards it, for the tunnel's log. */
      readonly kind: string
    }

export interface NymRouterRequest {
  readonly url: string
  readonly method: string
  readonly bodyText?: string | null
}

/**
 * One step of a request's way through the router, for the debug log. Only a request the policy
 * routes is followed, so the log holds the Nym requests and nothing of the direct traffic.
 */
export type NymRouteStep =
  /** Sent directly after all: the main switch, or this request's group, is off. */
  | { readonly step: 'direct'; readonly why: 'nym-off' | 'group-off' }
  /** Not sent: the saved Nym choice could not be read. */
  | { readonly step: 'blocked' }
  | { readonly step: 'tunnel' }
  | { readonly step: 'answered'; readonly status: number }
  /** `callerStopped`: the caller's own signal ended the wait; the tunnel keeps the request. */
  | { readonly step: 'failed'; readonly error: unknown; readonly callerStopped: boolean }

export interface NymRouteTrace {
  /** Names the request to the tunnel, whose log repeats it. */
  readonly tag: string
  report(step: NymRouteStep): void
}

/** How the tunnel's log names a request: its caller's tag and the kind the caller routed it as. */
export interface NymRequestLabel {
  readonly tag: string
  readonly kind: string
}

export interface NymFetchRouterOptions<D extends NymRouterDecision = NymRouterDecision> {
  classify(request: NymRouterRequest): D
  /** The user's saved Nym choice. A rejection blocks the request. */
  readRouting(): Promise<NymRouting>
  /** Sends a request through the tunnel; its failures are final. `label` names it in the log. */
  tunnelFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
    label?: NymRequestLabel
  ): Promise<Response>
  /** Resolves relative URLs, as the context's own fetch would. */
  base?: string
  /** Told each choice the router reads; null when the read failed. */
  onRouting?(routing: NymRouting | null): void
  /**
   * Debug builds follow each routed request with this; without it the router records nothing.
   * A request the policy sends directly is never traced, so the log stays about Nym.
   */
  trace?(request: NymRouterRequest, decision: Extract<D, { route: 'nym' }>): NymRouteTrace
}

/** The absolute URL the platform fetch would request; an unresolvable one is left as written. */
function requestUrl(input: RequestInfo | URL, base: string | undefined): string {
  if (input instanceof Request) return input.url
  try {
    return new URL(input, base).href
  } catch {
    return String(input)
  }
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  return (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
}

/**
 * The body as text when it is text. The policy tells a JSON-RPC call from a binary gRPC-web
 * frame by it, so the body a `Request` carries is read from a copy rather than left unknown.
 */
async function requestBodyText(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<string | null> {
  if (typeof init?.body === 'string') return init.body
  if (init?.body != null || !(input instanceof Request) || input.body === null) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await input.clone().arrayBuffer())
  } catch {
    return null
  }
}

/**
 * A fetch that sends every request the policy routes through the Nym tunnel while the user's
 * Nym routing is on. Only a readable "off" releases a routed request to the direct path: an
 * unreadable choice blocks it, and a tunnel failure is never retried directly.
 */
export function createNymRoutedFetch<D extends NymRouterDecision>(
  directFetch: typeof fetch,
  options: NymFetchRouterOptions<D>
): typeof fetch {
  return async (input, init) => {
    const request: NymRouterRequest = {
      url: requestUrl(input, options.base),
      method: requestMethod(input, init),
      bodyText: await requestBodyText(input, init)
    }
    const decision: NymRouterDecision = options.classify(request)
    if (decision.route === 'direct') return directFetch(input, init)
    const trace = options.trace?.(request, decision as Extract<D, { route: 'nym' }>)

    let routing: NymRouting
    try {
      routing = await options.readRouting()
    } catch {
      options.onRouting?.(null)
      trace?.report({ step: 'blocked' })
      throw new TypeError(NYM_UNAVAILABLE_ERROR)
    }
    options.onRouting?.(routing)
    if (!routing.enabled || !routing.groups[decision.group]) {
      trace?.report({ step: 'direct', why: routing.enabled ? 'group-off' : 'nym-off' })
      return directFetch(input, init)
    }
    if (!trace) return options.tunnelFetch(input, init)

    trace.report({ step: 'tunnel' })
    try {
      const response = await options.tunnelFetch(input, init, {
        tag: trace.tag,
        kind: decision.kind
      })
      trace.report({ step: 'answered', status: response.status })
      return response
    } catch (error) {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : null)
      trace.report({ step: 'failed', error, callerStopped: signal?.aborted === true })
      throw error
    }
  }
}

let installedDirectFetch: typeof fetch | null = null

/** The platform fetch, for a caller that has already decided its request is sent directly. */
export const nymDirectFetch: typeof fetch = (input, init) =>
  // eslint-disable-next-line no-restricted-globals -- the transport under the shared request helpers
  (installedDirectFetch ?? fetch)(input, init)

/** Replaces `scope.fetch`, so requests made by any module of that context follow the policy. */
export function installNymFetchRouter<D extends NymRouterDecision>(
  scope: { fetch: typeof fetch },
  options: NymFetchRouterOptions<D>
): void {
  if (installedDirectFetch) return
  const directFetch = scope.fetch.bind(scope)
  installedDirectFetch = directFetch
  scope.fetch = createNymRoutedFetch(directFetch, options)
}
