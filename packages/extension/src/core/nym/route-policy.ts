/**
 * Decides from a request's URL, method and text body whether it leaves through the Nym tunnel,
 * and names what kind of request it is. Routing is the default: only a request the tunnel cannot
 * carry, or Zcash wallet sync traffic, is direct, so a request nothing here recognizes is routed.
 */

import { ANALYTICS_COUNTRY_ENDPOINT, CUSTOM_ANALYTICS_CONFIG, GA_CONFIG } from '@/config/analytics'
import { DAPP_DIRECTORY_URL } from '@/config/dapp-directory'
import { ONE_CLICK_TOKEN_CATALOG_URL, RHEA_TOKEN_ICONS_API } from '@/config/intents'
import { NETWORKS } from '@/config/networks'
import { RPC_REGISTRY_URL } from '@/config/rpc-endpoints'
import { ZERO_INDEXER_REGISTRY_URL } from '@/config/zero-indexer'
import {
  lightwalletdMethod,
  lightwalletdRouteCategory,
  NYM_CATEGORY_GROUPS,
  zcashNodeRpcRouteCategory,
  type NymRouteCategory,
  type NymRouteGroup
} from './private-broadcast-protocol'

export type { NymRouteGroup }

export type NymRequestKind =
  | 'chainBroadcast'
  /** Fee and gas quotes, with the simulation that sizes them. */
  | 'chainFee'
  | 'chainRead'
  | 'chainHistory'
  /** Network identity, chain tip and transaction lookups. */
  | 'chainStatus'
  | 'swapQuote'
  | 'swapOrder'
  | 'swapStatus'
  /** Confidential account sessions, balances and private orders. */
  | 'confidentialAccount'
  /** The hardware wallet vendor's services, asked while a device connects or reviews a signing. */
  | 'hardwareWallet'
  | 'marketData'
  /** The wallet's own registries, directory, release notes and banner. */
  | 'walletService'
  | 'analytics'
  | 'other'

/** Single table: regrouping kinds later must be a one-table edit. */
export const NYM_KIND_GROUPS: Readonly<Record<NymRequestKind, NymRouteGroup>> = Object.freeze({
  chainBroadcast: 'sendAndSwap',
  chainFee: 'sendAndSwap',
  swapQuote: 'sendAndSwap',
  swapOrder: 'sendAndSwap',
  swapStatus: 'sendAndSwap',
  confidentialAccount: 'sendAndSwap',
  hardwareWallet: 'sendAndSwap',
  chainRead: 'balancesAndHistory',
  chainHistory: 'balancesAndHistory',
  chainStatus: 'balancesAndHistory',
  marketData: 'marketAndOther',
  walletService: 'marketAndOther',
  analytics: 'marketAndOther',
  other: 'marketAndOther'
})

export interface NymClassifiableRequest {
  readonly url: string
  readonly method: string
  /** The request body when it is text (JSON-RPC, JSON); absent for binary or empty bodies. */
  readonly bodyText?: string | null
}

export type NymRouteDecision =
  | { readonly route: 'direct'; readonly reason: 'not-https' | 'local-host' | 'zcash-sync' }
  | {
      readonly route: 'nym'
      readonly kind: NymRequestKind
      readonly group: NymRouteGroup
      /** Set when the request is one of the six Zcash categories, else null. */
      readonly legacyCategory: NymRouteCategory | null
    }

/** A kind, and the Zcash category the request belongs to, if any. */
interface KindMatch {
  readonly kind: NymRequestKind
  readonly legacyCategory: NymRouteCategory | null
}

/** `zecSwap` has no entry: the call sites of ZEC swap requests decide it. */
const ZCASH_CATEGORY_KINDS: Readonly<Record<Exclude<NymRouteCategory, 'zecSwap'>, NymRequestKind>> =
  {
    broadcast: 'chainBroadcast',
    feeQuote: 'chainFee',
    transactionLookup: 'chainStatus',
    transparentHistory: 'chainHistory',
    transparentUtxos: 'chainRead'
  }

/**
 * JSON-RPC methods the chain clients send, by kind. Chain endpoints come from the RPC registry
 * and from users, so the method names the request, never the host. A batch takes the kind
 * listed first among its members. zcashd methods come from `zcashNodeRpcRouteCategory`.
 */
const JSON_RPC_METHODS: readonly (readonly [NymRequestKind, readonly string[]])[] = [
  [
    'chainBroadcast',
    ['eth_sendRawTransaction', 'sendTransaction', 'broadcast_tx_async', 'broadcast_tx_commit']
  ],
  [
    'chainFee',
    [
      'eth_estimateGas',
      'eth_gasPrice',
      'eth_maxPriorityFeePerGas',
      'eth_feeHistory',
      'getFeeForMessage',
      'simulateTransaction',
      'gas_price'
    ]
  ],
  [
    'chainHistory',
    [
      'eth_getLogs',
      'ankr_getTransactionsByAddress',
      'ankr_getTokenTransfers',
      'getSignaturesForAddress'
    ]
  ],
  [
    'chainRead',
    [
      'eth_getBalance',
      'eth_call',
      'eth_getCode',
      'eth_getStorageAt',
      'eth_getProof',
      'eth_getTransactionCount',
      'getBalance',
      'getAccountInfo',
      'getMultipleAccounts',
      'getTokenAccountsByOwner',
      'query',
      // Zcash Name Service.
      'resolve',
      'listings'
    ]
  ],
  [
    'chainStatus',
    [
      'eth_chainId',
      'net_version',
      'eth_blockNumber',
      'eth_syncing',
      'eth_getBlockByNumber',
      'eth_getBlockByHash',
      'eth_getBlockTransactionCountByNumber',
      'eth_getBlockTransactionCountByHash',
      'eth_getTransactionByHash',
      'eth_getTransactionByBlockNumberAndIndex',
      'eth_getTransactionByBlockHashAndIndex',
      'eth_getTransactionReceipt',
      'getGenesisHash',
      'getLatestBlockhash',
      'getBlockHeight',
      'getSignatureStatuses',
      'getTransaction',
      'status',
      'genesis_config',
      'block',
      'EXPERIMENTAL_protocol_config',
      'tx'
    ]
  ]
]

const JSON_RPC_KIND_PRIORITY: readonly NymRequestKind[] = JSON_RPC_METHODS.map(([kind]) => kind)

const JSON_RPC_METHOD_KINDS: ReadonlyMap<string, NymRequestKind> = new Map(
  JSON_RPC_METHODS.flatMap(([kind, methods]) => methods.map(method => [method, kind] as const))
)

interface PathRule {
  readonly path?: RegExp
  readonly method?: 'GET' | 'POST'
  /** Query parameters the request must carry. */
  readonly query?: readonly string[]
  readonly kind: NymRequestKind
}

/**
 * Paths of the swap, confidential account and EVM history services. Their origins are build
 * settings, so the path names the request on whichever host serves it. First match wins.
 */
const SERVICE_PATH_RULES: readonly PathRule[] = [
  { path: /\/quote$|\/api\/swap\/confidential-app-fee$/, kind: 'swapQuote' },
  {
    path: /\/crosschain\/swap\/(?:swap|report)$|\/api\/swap\/order-submit$|\/(?:generate|submit)-intent$/,
    kind: 'swapOrder'
  },
  {
    path: /\/api\/swap\/order-status$|\/v0\/status$|\/status\/owner$|\/status\/auth\/(?:challenge|verify)$/,
    kind: 'swapStatus'
  },
  {
    path: /\/v3\/private\/|\/history\/auth\/(?:challenge|verify)$|\/auth\/(?:authenticate|refresh)$|\/account\/balances$/,
    kind: 'confidentialAccount'
  },
  { path: /\/get_chain_prices$|\/api\/swap\/supported_to_tokens$/, kind: 'marketData' },
  // Token discovery of the EVM history proxy.
  { path: /^\/balances$/, query: ['address', 'chainIds'], kind: 'chainRead' }
]

/**
 * REST shapes of chain endpoints, which are registry-managed or user-defined. They apply only
 * to a host no table names, so a known service is never read as a chain node. First match wins.
 */
const CHAIN_REST_RULES: readonly PathRule[] = [
  // Bitcoin Esplora.
  { path: /\/tx$/, method: 'POST', kind: 'chainBroadcast' },
  { path: /\/fee-estimates$/, kind: 'chainFee' },
  { path: /\/address\/[^/]+\/txs(?:\/|$)/, kind: 'chainHistory' },
  { path: /\/address\/[^/]+(?:\/utxo)?$/, kind: 'chainRead' },
  { path: /\/tx\/[0-9a-f]{64}(?:\/|$)/i, kind: 'chainStatus' },
  { path: /\/(?:blocks\/tip\/(?:height|hash)|block-height\/\d+)$/, kind: 'chainStatus' },
  // Etherscan-compatible account history.
  { query: ['module', 'action'], kind: 'chainHistory' }
]

function endpointKey(url: URL): string {
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** Service endpoints the configuration already names, matched without their query. */
const ENDPOINT_KINDS: ReadonlyMap<string, NymRequestKind> = new Map(
  (
    [
      [GA_CONFIG.endpoint, 'analytics'],
      [CUSTOM_ANALYTICS_CONFIG.endpoint, 'analytics'],
      [ANALYTICS_COUNTRY_ENDPOINT, 'analytics'],
      [RPC_REGISTRY_URL, 'walletService'],
      [ZERO_INDEXER_REGISTRY_URL, 'walletService'],
      [DAPP_DIRECTORY_URL, 'walletService'],
      [ONE_CLICK_TOKEN_CATALOG_URL, 'marketData'],
      [RHEA_TOKEN_ICONS_API, 'marketData']
    ] as const
  ).map(([endpoint, kind]) => [endpointKey(new URL(endpoint)), kind] as const)
)

/**
 * Fixed-host services that no configuration constant names. An entry covers its subdomains,
 * and a path that no service rule names takes its host's kind.
 */
const HOST_KINDS: ReadonlyMap<string, NymRequestKind> = new Map<string, NymRequestKind>([
  ['zknoir.com', 'walletService'],
  ['api.rhea.finance', 'swapQuote'],
  ['1click.chaindefuser.com', 'swapQuote'],
  ['coingecko.com', 'marketData'],
  ['coinmarketcap.com', 'marketData'],
  ['geckoterminal.com', 'marketData'],
  ['llama.fi', 'marketData'],
  ['dexscreener.com', 'marketData'],
  ['four.meme', 'marketData'],
  ['fastnear.com', 'chainRead'],
  ['transfers.main.fastnear.com', 'chainHistory'],
  ['ledger.com', 'hardwareWallet']
])

const COMPACT_BLOCK_CDNS: readonly { readonly origin: string; readonly root: string }[] =
  Object.values(NETWORKS).flatMap(({ compactBlockCdn }) => {
    if (!compactBlockCdn) return []
    const base = new URL(compactBlockCdn.baseUrl)
    return [{ origin: base.origin, root: base.pathname.replace(/\/+$/, '') }]
  })

function isCompactBlockCdn(url: URL): boolean {
  return COMPACT_BLOCK_CDNS.some(
    ({ origin, root }) =>
      url.origin === origin && (url.pathname === root || url.pathname.startsWith(`${root}/`))
  )
}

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
 * The lightwalletd method of a gRPC-web call: a POST of a binary frame to the method's own path.
 * Users and dApps can supply chain endpoint URLs, and the sync exemption releases a request to
 * the direct path, so a JSON-RPC or REST request under a path that merely contains the service
 * name is not read as lightwalletd.
 */
function lightwalletdCall(
  url: URL,
  method: string,
  bodyText: string | null | undefined
): string | null {
  const name = lightwalletdMethod(url)
  return name !== null && /^[A-Za-z]\w*$/.test(name) && method === 'POST' && !bodyText ? name : null
}

function zcashKind(category: NymRouteCategory | null): KindMatch | null {
  if (category === null || category === 'zecSwap') return null
  return { kind: ZCASH_CATEGORY_KINDS[category], legacyCategory: category }
}

function jsonRpcCallKind(call: unknown): KindMatch | null {
  if (!call || typeof call !== 'object' || Array.isArray(call)) return null
  const method: unknown = (call as Record<string, unknown>).method
  if (typeof method !== 'string') return null
  const zcash = zcashKind(zcashNodeRpcRouteCategory(method))
  if (zcash) return zcash
  const kind = JSON_RPC_METHOD_KINDS.get(method)
  return kind ? { kind, legacyCategory: null } : null
}

function jsonRpcKind(bodyText: string | null | undefined): KindMatch | null {
  if (!bodyText || !/^\s*[[{]/.test(bodyText)) return null
  let body: unknown
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  const calls = (Array.isArray(body) ? body : [body]).map(jsonRpcCallKind)
  let leading: KindMatch | null = null
  for (const call of calls) {
    if (
      call &&
      (!leading ||
        JSON_RPC_KIND_PRIORITY.indexOf(call.kind) < JSON_RPC_KIND_PRIORITY.indexOf(leading.kind))
    ) {
      leading = call
    }
  }
  if (!leading) return null
  // A batch belongs to a Zcash category only when every member does.
  const { kind, legacyCategory } = leading
  return calls.every(call => call?.legacyCategory === legacyCategory)
    ? leading
    : { kind, legacyCategory: null }
}

function pathRuleKind(
  rules: readonly PathRule[],
  url: URL,
  method: string
): NymRequestKind | undefined {
  return rules.find(
    rule =>
      (rule.method === undefined || rule.method === method) &&
      (rule.path === undefined || rule.path.test(url.pathname)) &&
      (rule.query === undefined || rule.query.every(name => url.searchParams.has(name)))
  )?.kind
}

function hostKind(host: string): NymRequestKind | undefined {
  let name = host
  for (;;) {
    const kind = HOST_KINDS.get(name)
    if (kind) return kind
    const dot = name.indexOf('.')
    if (dot < 0) return undefined
    name = name.slice(dot + 1)
  }
}

function routed(kind: NymRequestKind, legacyCategory: NymRouteCategory | null): NymRouteDecision {
  // The Zcash Worker switches a category by its group, so the router must name the same one.
  const group = legacyCategory ? NYM_CATEGORY_GROUPS[legacyCategory] : NYM_KIND_GROUPS[kind]
  return { route: 'nym', kind, group, legacyCategory }
}

export function classifyNymRequest(request: NymClassifiableRequest): NymRouteDecision {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    // Nothing shows where this request goes, so nothing shows it may be sent directly.
    return routed('other', null)
  }
  if (url.protocol !== 'https:') return { route: 'direct', reason: 'not-https' }
  const host = url.hostname.replace(/\.$/, '')
  if (isLocalHost(host)) return { route: 'direct', reason: 'local-host' }
  if (isCompactBlockCdn(url)) return { route: 'direct', reason: 'zcash-sync' }

  const method = request.method.toUpperCase()
  const zcashMethod = lightwalletdCall(url, method, request.bodyText)
  if (zcashMethod !== null) {
    // The rest of the service is wallet sync: blocks, tree state, the chain tip and endpoint
    // identity, asked of the node that already serves the direct sync.
    const zcash = zcashKind(lightwalletdRouteCategory(zcashMethod))
    return zcash
      ? routed(zcash.kind, zcash.legacyCategory)
      : { route: 'direct', reason: 'zcash-sync' }
  }

  const rpc = jsonRpcKind(request.bodyText)
  if (rpc) return routed(rpc.kind, rpc.legacyCategory)

  return routed(
    ENDPOINT_KINDS.get(endpointKey(url)) ??
      pathRuleKind(SERVICE_PATH_RULES, url, method) ??
      hostKind(host) ??
      pathRuleKind(CHAIN_REST_RULES, url, method) ??
      'other',
    null
  )
}
