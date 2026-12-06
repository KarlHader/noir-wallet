/**
 * Decides from a request's URL, method and text body whether it leaves through the Nym tunnel,
 * and names what kind of request it is. Only requests about a transaction or an account's
 * transactions are routed: on every chain the wallet sends from, the estimate or quote that
 * carries a transaction's content, its broadcast and the lookups that name it, and the reads of
 * the account's activity history. Everything else is sent directly.
 */

import {
  lightwalletdMethod,
  lightwalletdRouteCategory,
  NYM_CATEGORY_GROUPS,
  zcashNodeRpcRouteCategory,
  type NymRouteCategory,
  type NymRouteGroup
} from './private-broadcast-protocol'

export type { NymRouteGroup }

/** A Zcash request is named by the category the Zcash Worker also routes it by. */
export type NymRequestKind =
  | NymRouteCategory
  /** A gas estimate, the simulation that precedes a send, and the recipient's code check. */
  | 'evmEstimate'
  | 'evmBroadcast'
  | 'evmTransactionLookup'
  | 'evmHistory'
  /** The simulation and the fee query of a Solana transaction, both carrying its message. */
  | 'solanaEstimate'
  | 'solanaBroadcast'
  | 'solanaTransactionLookup'
  /** The reads about the recipient of a NEAR transfer being prepared. */
  | 'nearEstimate'
  | 'nearBroadcast'
  | 'nearTransactionLookup'
  | 'bitcoinBroadcast'
  /** A sent transaction's status, and whether its inputs were spent by it or by another. */
  | 'bitcoinTransactionLookup'
  /** An address's transactions, and each one the activity list shows. */
  | 'solanaHistory'
  | 'bitcoinHistory'
  | 'nearHistory'
  | 'swapQuote'
  | 'swapOrder'
  | 'swapStatus'

/** Single table: regrouping kinds later must be a one-table edit. */
export const NYM_KIND_GROUPS: Readonly<Record<NymRequestKind, NymRouteGroup>> = Object.freeze({
  ...NYM_CATEGORY_GROUPS,
  evmEstimate: 'estimate',
  solanaEstimate: 'estimate',
  nearEstimate: 'estimate',
  swapQuote: 'estimate',
  evmBroadcast: 'broadcast',
  solanaBroadcast: 'broadcast',
  nearBroadcast: 'broadcast',
  bitcoinBroadcast: 'broadcast',
  swapOrder: 'broadcast',
  evmTransactionLookup: 'broadcast',
  solanaTransactionLookup: 'broadcast',
  nearTransactionLookup: 'broadcast',
  bitcoinTransactionLookup: 'broadcast',
  swapStatus: 'broadcast',
  evmHistory: 'history',
  bitcoinHistory: 'history',
  solanaHistory: 'history',
  nearHistory: 'history'
})

/** Sent once, on a user's confirmation. */
const SUBMISSION_KINDS: ReadonlySet<NymRequestKind> = new Set([
  'broadcast',
  'evmBroadcast',
  'solanaBroadcast',
  'nearBroadcast',
  'bitcoinBroadcast',
  'swapOrder'
])

/**
 * Whether a user is waiting on requests of `kind`: the estimate or quote on the form in front
 * of them, or the broadcast they just confirmed. Status lookups and history reads run
 * unattended.
 */
export function isUserAwaitedNymKind(kind: NymRequestKind): boolean {
  return NYM_KIND_GROUPS[kind] === 'estimate' || SUBMISSION_KINDS.has(kind)
}

// A plain set, so no inherited property of the table is ever read as a kind.
const NYM_REQUEST_KINDS: ReadonlySet<string> = new Set(Object.keys(NYM_KIND_GROUPS))

export function isNymRequestKind(value: unknown): value is NymRequestKind {
  return typeof value === 'string' && NYM_REQUEST_KINDS.has(value)
}

export interface NymClassifiableRequest {
  readonly url: string
  readonly method: string
  /** The request body when it is text (JSON-RPC, JSON); absent for binary or empty bodies. */
  readonly bodyText?: string | null
}

export type NymRouteDecision =
  | { readonly route: 'direct'; readonly reason: 'not-https' | 'local-host' | 'out-of-scope' }
  | { readonly route: 'nym'; readonly kind: NymRequestKind; readonly group: NymRouteGroup }

/**
 * EVM, Solana and NEAR JSON-RPC methods by kind, most consequential first: a batch takes the
 * kind listed first among its members. Chain endpoints come from the RPC registry and from
 * users, so the method names the request, never the host. `eth_call` is judged by its block
 * tag, see `evmCallKind`, and NEAR's `query` by what it reads, see `nearQueryKind`.
 */
const RPC_METHODS: readonly (readonly [NymRequestKind, readonly string[]])[] = [
  ['evmBroadcast', ['eth_sendRawTransaction']],
  ['solanaBroadcast', ['sendTransaction']],
  ['nearBroadcast', ['broadcast_tx_async', 'broadcast_tx_commit']],
  // `eth_getCode` asks about the recipient of the transfer being prepared.
  ['evmEstimate', ['eth_estimateGas', 'eth_getCode']],
  ['solanaEstimate', ['simulateTransaction', 'getFeeForMessage']],
  ['evmTransactionLookup', ['eth_getTransactionReceipt', 'eth_getTransactionByHash']],
  ['solanaTransactionLookup', ['getSignatureStatuses']],
  ['nearTransactionLookup', ['tx']],
  ['evmHistory', ['ankr_getTransactionsByAddress', 'ankr_getTokenTransfers']],
  // Only the activity list reads a whole Solana transaction; it lists them by address first.
  ['solanaHistory', ['getSignaturesForAddress', 'getTransaction']]
]

const RPC_KIND_PRIORITY: readonly NymRequestKind[] = [
  ...RPC_METHODS.map(([kind]) => kind),
  'nearEstimate',
  // The zcashd methods of `zcashNodeRpcRouteCategory`.
  'transactionLookup',
  'transparentHistory'
]

const RPC_METHOD_KINDS: ReadonlyMap<string, NymRequestKind> = new Map(
  RPC_METHODS.flatMap(([kind, methods]) => methods.map(method => [method, kind] as const))
)

interface PathRule {
  readonly path: RegExp
  readonly kind: NymRequestKind
}

/**
 * Paths of the swap services. Their origins are build settings, so the path names the request
 * on whichever host serves it. A Confidential account's intent is its order: preparing and
 * submitting it are routed like any other order. The account's sign-in, balances and order
 * list are not listed: they carry no transaction.
 */
const SWAP_PATH_RULES: readonly PathRule[] = [
  { path: /\/quote$/, kind: 'swapQuote' },
  {
    path: /\/crosschain\/swap\/(?:swap|report)$|\/api\/swap\/order-submit$|\/(?:generate|submit)-intent$/,
    kind: 'swapOrder'
  },
  {
    path: /\/api\/swap\/order-status$|\/status\/owner$|\/status\/auth\/(?:challenge|verify)$/,
    kind: 'swapStatus'
  }
]

const ETHERSCAN_HISTORY_ACTIONS: ReadonlySet<string> = new Set(['txlist', 'tokentx'])

/** Hosts only this device or its own network can reach, so a Nym exit cannot. */
function isLocalHost(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  // The URL parser has already normalized every IPv4 spelling to a dotted quad.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (ipv4) {
    const first = Number(ipv4[1])
    const second = Number(ipv4[2])
    return (
      first === 127 ||
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 169 && second === 254)
    )
  }
  // Loopback, unique local (fc00::/7) and link-local (fe80::/10) IPv6 literals.
  return host === '[::1]' || /^\[(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host)
}

/**
 * The lightwalletd method of a gRPC-web call: a POST of a binary frame to the method's own
 * path. Users and dApps can supply chain endpoint URLs, so a JSON-RPC or REST request under a
 * path that merely contains the service name is not read as lightwalletd.
 */
function lightwalletdCall(
  url: URL,
  method: string,
  bodyText: string | null | undefined
): string | null {
  const name = lightwalletdMethod(url)
  return name !== null && /^[A-Za-z]\w*$/.test(name) && method === 'POST' && !bodyText ? name : null
}

/**
 * The wallet simulates the transaction it is preparing against the pending block, with the
 * transaction's sender, recipient, value and data. Every other `eth_call` is a contract read.
 */
function evmCallKind(params: unknown): NymRequestKind | null {
  return Array.isArray(params) && params[1] === 'pending' ? 'evmEstimate' : null
}

/**
 * NEAR reads everything through `query`, its own accounts included, so the method alone does
 * not name a transaction. The wallet asks about the recipient of the transfer it is preparing,
 * a swap's deposit address included, at optimistic finality and everything else at final: the
 * recipient's account, and for a token the recipient's registration with the token contract.
 */
function nearQueryKind(params: unknown): NymRequestKind | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null
  const query = params as Record<string, unknown>
  if (query.finality !== 'optimistic') return null
  const asksAboutRecipient =
    query.request_type === 'view_account' ||
    (query.request_type === 'call_function' && query.method_name === 'storage_balance_of')
  return asksAboutRecipient ? 'nearEstimate' : null
}

function jsonRpcCallKind(call: unknown): NymRequestKind | null {
  if (!call || typeof call !== 'object' || Array.isArray(call)) return null
  const { method, params } = call as Record<string, unknown>
  if (typeof method !== 'string') return null
  if (method === 'eth_call') return evmCallKind(params)
  if (method === 'query') return nearQueryKind(params)
  return zcashNodeRpcRouteCategory(method) ?? RPC_METHOD_KINDS.get(method) ?? null
}

function jsonRpcKind(bodyText: string | null | undefined): NymRequestKind | null {
  if (!bodyText || !/^\s*[[{]/.test(bodyText)) return null
  let body: unknown
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  let leading: NymRequestKind | null = null
  for (const call of Array.isArray(body) ? body : [body]) {
    const kind = jsonRpcCallKind(call)
    if (
      kind &&
      (!leading || RPC_KIND_PRIORITY.indexOf(kind) < RPC_KIND_PRIORITY.indexOf(leading))
    ) {
      leading = kind
    }
  }
  return leading
}

/**
 * The Esplora REST requests about a Bitcoin transaction: posting its hex, its status, and the
 * spends of its inputs that settle it; and an address's transaction history. Endpoints are
 * configurable, so the path and body name the request; the rest of the API (address summaries,
 * UTXOs, parent transactions, fees, the tip) stays direct.
 */
function bitcoinEsploraKind(
  url: URL,
  method: string,
  bodyText: string | null | undefined
): NymRequestKind | null {
  if (method === 'POST') {
    return /\/tx$/.test(url.pathname) && /^(?:[0-9a-f]{2})+$/i.test(bodyText ?? '')
      ? 'bitcoinBroadcast'
      : null
  }
  if (method !== 'GET') return null
  if (/\/tx\/[0-9a-f]{64}\/(?:status|outspend\/\d+)$/.test(url.pathname)) {
    return 'bitcoinTransactionLookup'
  }
  // Esplora pages an address's history by confirmed and mempool transactions.
  return /\/address\/[^/]+\/txs(?:\/mempool|\/chain(?:\/[0-9a-f]{64})?)?$/.test(url.pathname)
    ? 'bitcoinHistory'
    : null
}

/** FastNear's transfer index, which the NEAR activity list reads by account and direction. */
function isNearTransferHistory(url: URL, method: string): boolean {
  return method === 'POST' && /\/v0\/transfers$/.test(url.pathname)
}

/** The account history reads of an Etherscan-compatible explorer. */
function isEtherscanHistory(url: URL): boolean {
  return (
    url.searchParams.get('module') === 'account' &&
    ETHERSCAN_HISTORY_ACTIONS.has(url.searchParams.get('action') ?? '')
  )
}

function requestKind(url: URL, request: NymClassifiableRequest): NymRequestKind | null {
  const method = request.method.toUpperCase()
  const zcashMethod = lightwalletdCall(url, method, request.bodyText)
  // The rest of the service is wallet sync, which stays on the node that already serves it.
  if (zcashMethod !== null) return lightwalletdRouteCategory(zcashMethod)
  return (
    jsonRpcKind(request.bodyText) ??
    SWAP_PATH_RULES.find(rule => rule.path.test(url.pathname))?.kind ??
    bitcoinEsploraKind(url, method, request.bodyText) ??
    (isNearTransferHistory(url, method) ? 'nearHistory' : null) ??
    (isEtherscanHistory(url) ? 'evmHistory' : null)
  )
}

export function classifyNymRequest(request: NymClassifiableRequest): NymRouteDecision {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return { route: 'direct', reason: 'out-of-scope' }
  }
  const kind = requestKind(url, request)
  if (kind === null) return { route: 'direct', reason: 'out-of-scope' }
  // The tunnel carries HTTPS to hosts its exit can reach.
  if (url.protocol !== 'https:') return { route: 'direct', reason: 'not-https' }
  if (isLocalHost(url.hostname.replace(/\.$/, ''))) return { route: 'direct', reason: 'local-host' }
  return { route: 'nym', kind, group: NYM_KIND_GROUPS[kind] }
}
