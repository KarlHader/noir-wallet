import { NYM_PRIVATE_BROADCAST } from '../config/nym-private-broadcast.ts'
import { nymDirectFetch, type NymRouteTrace } from '../core/nym/fetch-router.ts'
import {
  NYM_CATEGORY_GROUPS,
  zcashNodeRpcRouteCategory,
  type NymRouteCategory
} from '../core/nym/private-broadcast-protocol.ts'
import { nymRelayFetchUntil, type NymRelayResponse } from '../core/nym/private-fetch-relay.ts'
import { traceNymRequest } from '../core/nym/route-log.ts'
import { readNymRouting } from '../infrastructure/chains/nym-private-broadcast-preferences.ts'
import { FetchHttpError, fetchJsonWithTimeout } from './fetch-utils.ts'

const RPC_TIMEOUT_MS = 10_000
const MAX_RESPONSE_CHARS = 32 * 1024 * 1024

interface JsonRpcResponse<T> {
  result?: T
  error?: { code: number; message: string }
}

/** JSON-RPC error that preserves the node's numeric code (e.g. -5 = unknown tx). */
export class ZcashRpcError extends Error {
  code?: number

  constructor(message: string, code?: number) {
    super(message)
    this.name = 'ZcashRpcError'
    this.code = code
  }
}

export interface VerboseScriptPubKey {
  addresses?: string[]
}

export interface VerboseTxInput {
  txid?: string
  vout?: number
  coinbase?: string
}

export interface VerboseTxOutput {
  valueZat?: number
  n?: number
  scriptPubKey?: VerboseScriptPubKey
}

export interface VerboseTransaction {
  txid: string
  vin?: VerboseTxInput[]
  vout?: VerboseTxOutput[]
  blocktime?: number
  time?: number
  confirmations?: number
  height?: number
}

/** Whether this build routes `category` at all, before the user's own choice is read. */
function isRoutableCategory(category: NymRouteCategory | null): category is NymRouteCategory {
  return (
    category !== null && NYM_PRIVATE_BROADCAST.available && NYM_PRIVATE_BROADCAST.routes[category]
  )
}

/** Why a routable request is sent directly after all, for the log. */
type ZcashRpcRoute = { routed: true } | { routed: false; why: 'nym-off' | 'group-off' }

/**
 * Whether requests of `category` leave through the Nym tunnel right now. An unreadable choice
 * rejects, so such a request is blocked instead of sent directly.
 */
async function readNymRoute(category: NymRouteCategory): Promise<ZcashRpcRoute> {
  const routing = await readNymRouting()
  if (!routing.enabled) return { routed: false, why: 'nym-off' }
  if (!routing.routes[category]) return { routed: false, why: 'group-off' }
  return { routed: true }
}

async function usesNym(category: NymRouteCategory | null): Promise<boolean> {
  return isRoutableCategory(category) && (await readNymRoute(category)).routed
}

/**
 * How long to wait for requests of `category`: `timeoutMs`, or at least the relay's bound
 * while they leave through Nym.
 */
export async function zcashNodeRpcTimeoutMs(
  category: NymRouteCategory,
  timeoutMs: number
): Promise<number> {
  // A request whose routing choice is unreadable is rejected at once, whatever the wait.
  const routed = await usesNym(category).catch(() => false)
  return routed ? Math.max(timeoutMs, NYM_PRIVATE_BROADCAST.relayTimeoutMs) : timeoutMs
}

/**
 * Calls a zcashd-style JSON-RPC method on the self-hosted node. `category` is the Nym request
 * category the call follows; the method names it unless the caller does, as activity history
 * does for the transactions it looks up.
 */
export async function zcashNodeRpc<T>(
  baseUrl: string,
  method: string,
  params: unknown[] = [],
  signal?: AbortSignal,
  category: NymRouteCategory | null = zcashNodeRpcRouteCategory(method)
): Promise<T> {
  if (signal?.aborted) throw signal.reason
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  const json = await nodeRpcJson<T>(baseUrl, body, category, signal)
  if (json.error) {
    throw new ZcashRpcError(`RPC ${method} failed: ${json.error.message}`, json.error.code)
  }
  return json.result as T
}

/**
 * Sends the call on the path its category and the user's choice select. A call this build
 * routes is written to the context's Nym log, whichever path it then takes; a call that was
 * never about Nym is sent directly and silently.
 */
async function nodeRpcJson<T>(
  baseUrl: string,
  body: string,
  category: NymRouteCategory | null,
  signal?: AbortSignal
): Promise<JsonRpcResponse<T>> {
  if (!isRoutableCategory(category)) return directNodeRpc<T>(baseUrl, body, signal)
  const trace = traceNymRequest(
    { url: baseUrl, method: 'POST', bodyText: body },
    { route: 'nym', kind: category, group: NYM_CATEGORY_GROUPS[category] }
  )
  let route: ZcashRpcRoute
  try {
    route = await readNymRoute(category)
  } catch (error) {
    trace?.report({ step: 'blocked' })
    throw error
  }
  if (!route.routed) {
    trace?.report({ step: 'direct', why: route.why })
    return directNodeRpc<T>(baseUrl, body, signal)
  }
  return privateNodeRpc<T>(baseUrl, body, category, trace, signal)
}

function directNodeRpc<T>(
  baseUrl: string,
  body: string,
  signal?: AbortSignal
): Promise<JsonRpcResponse<T>> {
  return fetchJsonWithTimeout<JsonRpcResponse<T>>(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    timeoutMs: RPC_TIMEOUT_MS,
    maxBytes: MAX_RESPONSE_CHARS,
    signal,
    // The route is decided here; the fetch router would judge the call by its method alone.
    transport: nymDirectFetch
  })
}

async function privateNodeRpc<T>(
  baseUrl: string,
  body: string,
  category: NymRouteCategory,
  trace: NymRouteTrace | null,
  signal?: AbortSignal
): Promise<JsonRpcResponse<T>> {
  trace?.report({ step: 'tunnel' })
  let response: NymRelayResponse
  try {
    response = await nymRelayFetchUntil(
      {
        url: baseUrl,
        method: 'POST',
        headers: [['content-type', 'application/json']],
        bodyText: body,
        // The tunnel reads the method, which cannot tell a history lookup from a status one.
        ...(trace ? { tag: trace.tag, group: NYM_CATEGORY_GROUPS[category] } : {})
      },
      signal
    )
  } catch (error) {
    trace?.report({ step: 'failed', error, callerStopped: signal?.aborted === true })
    throw error
  }
  trace?.report({ step: 'answered', status: response.status })
  // Match fetchJsonWithTimeout: a non-2xx status is an HTTP error, not a JSON-RPC result.
  if (response.status < 200 || response.status > 299) {
    throw new FetchHttpError(response.status, response.statusText)
  }
  if (response.bodyText.length > MAX_RESPONSE_CHARS) {
    throw new Error('Private RPC response is too large')
  }
  return JSON.parse(response.bodyText) as JsonRpcResponse<T>
}

/**
 * Returns all txids involving the address, ordered by block height ascending.
 * Pass a start height to bound the index scan (e.g. wallet birthday).
 */
export function getAddressTxids(
  baseUrl: string,
  address: string,
  startHeight?: number
): Promise<string[]> {
  const query: { addresses: string[]; start?: number } = { addresses: [address] }
  if (startHeight && startHeight > 0) {
    query.start = startHeight
  }
  return zcashNodeRpc<string[]>(baseUrl, 'getaddresstxids', [query])
}

export function getVerboseTransaction(
  baseUrl: string,
  txid: string,
  signal?: AbortSignal,
  category?: NymRouteCategory
): Promise<VerboseTransaction> {
  return zcashNodeRpc<VerboseTransaction>(baseUrl, 'getrawtransaction', [txid, 1], signal, category)
}

/** zcashd error code for an unknown txid ("No information available about transaction"). */
const TX_NOT_FOUND_RPC_CODE = -5

export type TxLookup =
  | { status: 'confirmed'; confirmations: number }
  | { status: 'mempool' }
  | { status: 'notfound' }
  | { status: 'error' }

/**
 * Classifies a txid against the node, distinguishing an authoritative
 * "not found" (evicted / never mined) from a transient RPC or network error,
 * so callers never fail a live transaction on a flaky lookup.
 */
export async function lookupTransaction(
  baseUrl: string,
  txid: string,
  signal?: AbortSignal,
  category?: NymRouteCategory
): Promise<TxLookup> {
  try {
    const tx = await getVerboseTransaction(baseUrl, txid, signal, category)
    if (
      !txid.trim() ||
      typeof tx?.txid !== 'string' ||
      tx.txid.trim().toLowerCase() !== txid.trim().toLowerCase()
    ) {
      return { status: 'error' }
    }
    const confirmations = tx.confirmations === undefined ? 0 : tx.confirmations
    if (!Number.isSafeInteger(confirmations) || confirmations < 0) {
      return { status: 'error' }
    }
    return confirmations > 0 ? { status: 'confirmed', confirmations } : { status: 'mempool' }
  } catch (error) {
    if (error instanceof ZcashRpcError && error.code === TX_NOT_FOUND_RPC_CODE) {
      return { status: 'notfound' }
    }
    return { status: 'error' }
  }
}

/**
 * Returns confirmation count (0 while in mempool), or null when the node
 * does not know the transaction or the query fails
 */
export async function getTransactionConfirmations(
  baseUrl: string,
  txid: string
): Promise<number | null> {
  const lookup = await lookupTransaction(baseUrl, txid)
  if (lookup.status === 'confirmed') return lookup.confirmations
  if (lookup.status === 'mempool') return 0
  return null
}

export async function pollingTransactionConfirmations(
  baseUrl: string,
  txid: string,
  requiredConfirmations: number,
  onConfirmations?: (confirmations: number) => void,
  options?: { interval?: number; maxRetries?: number; signal?: AbortSignal }
): Promise<number> {
  const interval = options?.interval ?? 5000
  const maxRetries = options?.maxRetries ?? 360
  const signal = options?.signal

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) {
      throw new DOMException('Transaction confirmation polling aborted', 'AbortError')
    }

    const confirmations = await getTransactionConfirmations(baseUrl, txid)
    if (signal?.aborted) {
      throw new DOMException('Transaction confirmation polling aborted', 'AbortError')
    }
    if (confirmations != null) {
      onConfirmations?.(confirmations)
      if (confirmations >= requiredConfirmations) return confirmations
    }

    if (attempt === maxRetries) break
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => signal?.removeEventListener('abort', handleAbort)
      const handleAbort = () => {
        clearTimeout(timer)
        cleanup()
        reject(new DOMException('Transaction confirmation polling aborted', 'AbortError'))
      }
      const timer = setTimeout(() => {
        cleanup()
        resolve()
      }, interval)
      signal?.addEventListener('abort', handleAbort, { once: true })
      if (signal?.aborted) handleAbort()
    })
  }

  throw new Error(`Transaction confirmation polling timed out after ${maxRetries} attempts`)
}

/**
 * Returns the current chain tip height, or null when the query fails.
 */
export async function getBlockCount(baseUrl: string): Promise<number | null> {
  try {
    const height = await zcashNodeRpc<number>(baseUrl, 'getblockcount')
    return typeof height === 'number' ? height : null
  } catch {
    return null
  }
}

/**
 * Runs an async task per item with bounded concurrency
 */
export async function mapWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<void>
): Promise<void> {
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const item = items[nextIndex]
      nextIndex += 1
      await task(item)
    }
  })
  await Promise.all(workers)
}
