/** Message shapes and routing rules shared by the Zcash Worker, the offscreen host and the tunnel page. */

export const NYM_PRIVATE_BROADCAST_PORT_MESSAGE = 'NYM_PRIVATE_BROADCAST_PORT'
export const NYM_TUNNEL_PORT_MESSAGE = 'NYM_TUNNEL_PORT'

const LIGHTWALLETD_SERVICE_PATH = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/'

// The two ways a Nym-routed request fails. The text survives the WASM's error wrapping, so
// the wallet can word its failure message accordingly.

/** The request never entered the tunnel. */
export const NYM_UNAVAILABLE_ERROR = 'Private broadcast network unavailable'
/** The request entered the tunnel and no answer came back; the destination may have it. */
export const NYM_INCOMPLETE_ERROR = 'Private broadcast did not complete'

export interface NymFetchRequest {
  url: string
  method: string
  headers: [string, string][]
  body: Uint8Array<ArrayBuffer> | null
}

export interface NymFetchResponse {
  status: number
  statusText: string
  headers: [string, string][]
  body: Uint8Array<ArrayBuffer>
}

/**
 * A Zcash Worker first asks whether the user routes this kind of request through Nym (`mode`),
 * then either sends the request directly or hands it to the tunnel (`fetch`). `cancel` withdraws
 * the `fetch` with the same id once the Worker stops waiting for it; it has no reply. `tag` is
 * the Worker's own log number for the request, which the tunnel's log repeats.
 */
export type NymWorkerRequest =
  | { id: number; kind: 'mode' }
  | { id: number; kind: 'fetch'; request: NymFetchRequest; tag?: string }
  | { id: number; kind: 'cancel' }

export type NymWorkerReply =
  | { id: number; ok: true; kind: 'mode'; enabled: boolean; routes: NymRouteSwitches }
  | { id: number; ok: true; kind: 'fetch'; response: NymFetchResponse }
  | { id: number; ok: false; error: string }

export type NymTunnelCommand =
  | { id: number; kind: 'setup'; clientId: string }
  | { id: number; kind: 'fetch'; request: NymFetchRequest }

export type NymTunnelReply =
  | { id: number; ok: true; response?: NymFetchResponse }
  | { id: number; ok: false; error: string }

/** mix-tunnel keeps each client's keys and entry gateway in `wasm-client-storage-<clientId>`. */
const NYM_CLIENT_STORAGE_PREFIX = 'wasm-client-storage-'

export interface NymTunnelClientPlan {
  clientId: string
  /** Databases of tunnel clients that no tunnel will use again. */
  staleDatabases: string[]
}

/**
 * Chooses the client for the next tunnel from the extension's IndexedDB database names. A
 * client keeps its entry gateway, so tunnels reuse `current` (or, when the offscreen document
 * has none yet, a client an earlier document stored) until the host replaces it after a failed
 * setup. Registering a new client means selecting and registering with a gateway again.
 */
export function planNymTunnelClient(
  current: string | null,
  databaseNames: readonly (string | undefined)[],
  createClientId: () => string
): NymTunnelClientPlan {
  const stored = databaseNames.filter(
    (name): name is string => name !== undefined && name.startsWith(NYM_CLIENT_STORAGE_PREFIX)
  )
  const clientId =
    current ??
    stored.map(name => name.slice(NYM_CLIENT_STORAGE_PREFIX.length)).find(Boolean) ??
    createClientId()
  const kept = `${NYM_CLIENT_STORAGE_PREFIX}${clientId}`
  return { clientId, staleDatabases: stored.filter(name => name !== kept) }
}

/** Sent by the background so the offscreen document drops its tunnel. */
export const NYM_TUNNEL_CLOSE_OFFSCREEN_MESSAGE = 'NYM_TUNNEL_CLOSE_OFFSCREEN'
/** Sent by the background so the offscreen document readies its tunnel for `origins`. */
export const NYM_TUNNEL_PREWARM_OFFSCREEN_MESSAGE = 'NYM_TUNNEL_PREWARM_OFFSCREEN'

const MAX_PREWARM_ORIGINS = 8

/**
 * Destinations worth proving before a broadcast, reduced to distinct HTTPS origins so
 * endpoint paths and access tokens stay out of messages between extension contexts.
 */
export function nymPrewarmOrigins(urls: readonly unknown[]): string[] {
  const origins = new Set<string>()
  for (const value of urls) {
    if (origins.size === MAX_PREWARM_ORIGINS) break
    if (typeof value !== 'string') continue
    try {
      const url = new URL(value)
      if (url.protocol === 'https:') origins.add(url.origin)
    } catch {
      // Not a destination.
    }
  }
  return [...origins]
}

export function lightwalletdMethod(url: URL): string | null {
  const index = url.pathname.lastIndexOf(LIGHTWALLETD_SERVICE_PATH)
  if (index < 0) return null
  return url.pathname.slice(index + LIGHTWALLETD_SERVICE_PATH.length)
}

/** A destination's host for logs, without the path or query that may carry an access token. */
export function nymDestinationHost(value: string): string {
  try {
    return new URL(value).host
  } catch {
    return 'unknown host'
  }
}

/**
 * A group and method label without addresses, transaction IDs, or request payloads. The group
 * is the one the user switches, so a log line names a request the same way the settings do.
 */
export function nymRequestLabel(request: NymFetchRequest): string {
  let method: string | null = null
  let category: keyof NymRouteSwitches | null = null
  try {
    const url = new URL(request.url)
    method = lightwalletdMethod(url)
    category = lightwalletdRouteCategory(method)
    if (!method && request.body) {
      const body: unknown = JSON.parse(new TextDecoder().decode(request.body))
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const rpcMethod: unknown = (body as Record<string, unknown>).method
        if (typeof rpcMethod === 'string') {
          category = zcashNodeRpcRouteCategory(rpcMethod)
          // Only known RPC methods may appear in the log; all params remain private.
          if (category) method = rpcMethod
        }
      }
    }
  } catch {
    // An unreadable request still gets the existing host-only label.
  }
  const prefix = category ? `【nym-${NYM_GROUP_LOG_NAMES[NYM_CATEGORY_GROUPS[category]]}】 ` : ''
  return `${prefix}${method || 'request'} @ ${nymDestinationHost(request.url)}`
}

/** Only these Zcash request categories participate in Nym routing. */
export interface NymRouteSwitches {
  readonly broadcast: boolean
  /** lightwalletd GetStandardFee, asked only while a send is being prepared. */
  readonly feeQuote: boolean
  readonly transactionLookup: boolean
  readonly transparentHistory: boolean
}

/** Every Zcash request category. */
export const NYM_ROUTE_CATEGORIES = Object.freeze([
  'broadcast',
  'feeQuote',
  'transactionLookup',
  'transparentHistory'
] as const satisfies readonly (keyof NymRouteSwitches)[])

export type NymRouteCategory = keyof NymRouteSwitches

/**
 * The request groups the user switches: the estimate or quote before a transaction, its
 * broadcast with the status lookups that follow, and each chain family's activity history.
 * The Zcash categories and the router's request kinds are the finer detail behind them and
 * never appear in settings.
 */
export const NYM_ROUTE_GROUPS = Object.freeze([
  'estimate',
  'broadcast',
  'zcashHistory',
  'evmHistory'
] as const)

export type NymRouteGroup = (typeof NYM_ROUTE_GROUPS)[number]
export type NymRouteGroupSwitches = Readonly<Record<NymRouteGroup, boolean>>

export function isNymRouteGroup(value: unknown): value is NymRouteGroup {
  return typeof value === 'string' && (NYM_ROUTE_GROUPS as readonly string[]).includes(value)
}

/** The group whose switch each Zcash category follows. */
export const NYM_CATEGORY_GROUPS: Readonly<Record<NymRouteCategory, NymRouteGroup>> = Object.freeze(
  {
    broadcast: 'broadcast',
    feeQuote: 'estimate',
    // A lookup names the transaction, so it follows the broadcast it would otherwise expose.
    transactionLookup: 'broadcast',
    transparentHistory: 'zcashHistory'
  }
)

/**
 * The name each group carries in the debug log, in the words of its setting. Every context
 * names a request by its group, so one wallet action reads as one story across the consoles.
 */
export const NYM_GROUP_LOG_NAMES: Readonly<Record<NymRouteGroup, string>> = Object.freeze({
  estimate: '交易前试算',
  broadcast: '广播与状态',
  zcashHistory: 'Zcash历史',
  evmHistory: 'EVM历史'
})

/** Builds the switch for every group from one rule. */
export function nymRouteGroupSwitches(
  routed: (group: NymRouteGroup) => boolean
): NymRouteGroupSwitches {
  return Object.freeze(
    Object.fromEntries(NYM_ROUTE_GROUPS.map(group => [group, routed(group)]))
  ) as unknown as NymRouteGroupSwitches
}

/** Accepts only a complete set of switches, so a missing group is never read as "direct". */
export function parseNymRouteGroupSwitches(value: unknown): NymRouteGroupSwitches | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const switches = value as Record<string, unknown>
  if (Object.keys(switches).length !== NYM_ROUTE_GROUPS.length) return null
  if (NYM_ROUTE_GROUPS.some(group => typeof switches[group] !== 'boolean')) return null
  return nymRouteGroupSwitches(group => switches[group] === true)
}

/**
 * The user's Nym choice: the main switch and the groups it covers while it is on. `routes`
 * gives the same choice per Zcash category, for the Zcash Worker.
 */
export interface NymRouting {
  readonly enabled: boolean
  readonly routes: NymRouteSwitches
  readonly groups: NymRouteGroupSwitches
}

/** Builds the switch for every category from one rule. */
export function nymRouteSwitches(
  routed: (category: NymRouteCategory) => boolean
): NymRouteSwitches {
  return Object.freeze(
    Object.fromEntries(NYM_ROUTE_CATEGORIES.map(category => [category, routed(category)]))
  ) as unknown as NymRouteSwitches
}

/** Accepts only a complete set of switches, so a missing category is never read as "direct". */
export function parseNymRouteSwitches(value: unknown): NymRouteSwitches | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const switches = value as Record<string, unknown>
  if (Object.keys(switches).length !== NYM_ROUTE_CATEGORIES.length) return null
  if (NYM_ROUTE_CATEGORIES.some(category => typeof switches[category] !== 'boolean')) return null
  return nymRouteSwitches(category => switches[category] === true)
}

/** The categories that use the tunnel right now: none while the main switch is off. */
export function nymRoutedCategories(routing: NymRouting): NymRouteSwitches {
  return nymRouteSwitches(category => routing.enabled && routing.routes[category])
}

/** The node height read accompanies transaction monitoring. */
export function zcashNodeRpcRouteCategory(method: string): keyof NymRouteSwitches | null {
  switch (method) {
    case 'getrawtransaction':
    case 'getblockcount':
      return 'transactionLookup'
    case 'getaddresstxids':
      return 'transparentHistory'
    default:
      return null
  }
}

export function lightwalletdRouteCategory(method: string | null): keyof NymRouteSwitches | null {
  switch (method) {
    case 'SendTransaction':
      return 'broadcast'
    case 'GetStandardFee':
      return 'feeQuote'
    case 'GetTransaction':
      return 'transactionLookup'
    case 'GetTaddressTxids':
    case 'GetTaddressTransactions':
      return 'transparentHistory'
    default:
      return null
  }
}

/** The categories wallet sync itself requests; broadcasts and fee quotes belong to sends. */
const WALLET_SYNC_CATEGORIES: ReadonlySet<keyof NymRouteSwitches> = new Set([
  'transactionLookup',
  'transparentHistory'
])

/**
 * Classify Zcash RPC methods independently of which configured endpoint serves them, and name
 * the category a request follows. `walletSyncDirect` releases the categories wallet sync
 * requests to the direct path.
 */
export function nymRouteCategory(
  url: URL,
  routes: NymRouteSwitches,
  walletSyncDirect = false
): NymRouteCategory | null {
  const category = lightwalletdRouteCategory(lightwalletdMethod(url))
  if (category === null || !routes[category]) return null
  return walletSyncDirect && WALLET_SYNC_CATEGORIES.has(category) ? null : category
}

export function requiresNymRoute(
  url: URL,
  routes: NymRouteSwitches,
  walletSyncDirect = false
): boolean {
  return nymRouteCategory(url, routes, walletSyncDirect) !== null
}

/**
 * Proves a freshly built tunnel reaches the destination through its exit. Destinations
 * include lightwalletd and zcashd JSON-RPC nodes, so any HTTP response counts unless the
 * destination refused the exit.
 */
export function reachabilityCheckRequest(origin: string): NymFetchRequest {
  return { url: `${origin}/`, method: 'GET', headers: [['accept', '*/*']], body: null }
}

/**
 * Cloudflare challenges some exit addresses instead of forwarding to the destination. The
 * tunnel cannot pass a challenge, so every request through that exit gets the same answer.
 */
export function isRefusedExitResponse(response: NymFetchResponse): boolean {
  return response.headers.some(
    ([name, value]) =>
      name.toLowerCase() === 'cf-mitigated' && value.trim().toLowerCase() === 'challenge'
  )
}

export function isReachableResponse(response: NymFetchResponse): boolean {
  return response.status >= 100 && response.status <= 599 && !isRefusedExitResponse(response)
}
