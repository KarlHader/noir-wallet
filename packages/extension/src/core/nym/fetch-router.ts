import {
  NYM_UNAVAILABLE_ERROR,
  type NymRouteGroup,
  type NymRouting
} from './private-broadcast-protocol'

/** What the router needs from a request's classification; `route-policy` supplies it. */
export type NymRouterDecision =
  | { readonly route: 'direct' }
  | { readonly route: 'nym'; readonly group: NymRouteGroup }

export interface NymFetchRouterOptions {
  classify(request: { url: string; method: string; bodyText?: string | null }): NymRouterDecision
  /** The user's saved Nym choice. A rejection blocks the request. */
  readRouting(): Promise<NymRouting>
  /** Sends a request through the tunnel; its failures are final. */
  tunnelFetch: typeof fetch
  /** Resolves relative URLs, as the context's own fetch would. */
  base?: string
  /** Told each choice the router reads; null when the read failed. */
  onRouting?(routing: NymRouting | null): void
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
export function createNymRoutedFetch(
  directFetch: typeof fetch,
  options: NymFetchRouterOptions
): typeof fetch {
  return async (input, init) => {
    const decision = options.classify({
      url: requestUrl(input, options.base),
      method: requestMethod(input, init),
      bodyText: await requestBodyText(input, init)
    })
    if (decision.route === 'direct') return directFetch(input, init)

    let routing: NymRouting
    try {
      routing = await options.readRouting()
    } catch {
      options.onRouting?.(null)
      throw new TypeError(NYM_UNAVAILABLE_ERROR)
    }
    options.onRouting?.(routing)
    if (!routing.enabled || !routing.groups[decision.group]) return directFetch(input, init)
    return options.tunnelFetch(input, init)
  }
}

let installedDirectFetch: typeof fetch | null = null

/** The platform fetch, for a caller that has already decided its request is sent directly. */
export const nymDirectFetch: typeof fetch = (input, init) =>
  (installedDirectFetch ?? fetch)(input, init)

/** Replaces `scope.fetch`, so requests made by any module of that context follow the policy. */
export function installNymFetchRouter(
  scope: { fetch: typeof fetch },
  options: NymFetchRouterOptions
): void {
  if (installedDirectFetch) return
  const directFetch = scope.fetch.bind(scope)
  installedDirectFetch = directFetch
  scope.fetch = createNymRoutedFetch(directFetch, options)
}
