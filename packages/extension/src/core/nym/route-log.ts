import type { NymRouteStep, NymRouteTrace } from './fetch-router'
import {
  lightwalletdMethod,
  nymDestinationHost,
  type NymRouteGroup,
  type NymRouting
} from './private-broadcast-protocol'
import type { NymRequestKind, NymRouteDecision } from './route-policy'

/**
 * The debug log of a context's Nym requests. It follows a request from the context that made
 * it, so a request its caller gave up on can be told from one the tunnel failed, and names it
 * the same way as the tunnel's own log. Only requests the policy routes are written, so the
 * log is not buried under the wallet's direct traffic. A line carries the request's name, kind,
 * HTTP method, host, endpoint words and RPC method names; never a query, address, transaction
 * ID, access key or payload.
 */

/**
 * What each kind of request is called in the log. A switch covers a transaction's broadcast
 * and the status lookups that follow it, but the log tells them apart, so one line says whether
 * the wallet was sending the transaction, asking a chain about one it already sent, or asking
 * a swap service how an order is going.
 */
export const NYM_KIND_LOG_NAMES: Readonly<Record<NymRequestKind, string>> = Object.freeze({
  feeQuote: 'estimate',
  evmEstimate: 'estimate',
  solanaEstimate: 'estimate',
  nearEstimate: 'estimate',
  swapQuote: 'estimate',
  broadcast: 'broadcast',
  evmBroadcast: 'broadcast',
  solanaBroadcast: 'broadcast',
  nearBroadcast: 'broadcast',
  bitcoinBroadcast: 'broadcast',
  swapOrder: 'broadcast',
  transactionLookup: 'transaction status',
  evmTransactionLookup: 'transaction status',
  solanaTransactionLookup: 'transaction status',
  nearTransactionLookup: 'transaction status',
  bitcoinTransactionLookup: 'transaction status',
  swapStatus: 'swap order status',
  transparentHistory: 'Zcash history',
  evmHistory: 'EVM history',
  bitcoinHistory: 'Bitcoin history',
  solanaHistory: 'Solana history',
  nearHistory: 'NEAR history'
})

/** What each switch is called in the log, in the words of the setting the user sees. */
export const NYM_GROUP_LOG_NAMES: Readonly<Record<NymRouteGroup, string>> = Object.freeze({
  estimate: 'Estimates and quotes',
  broadcast: 'Broadcast and status',
  history: 'Activity history'
})

/** The decision of a request worth logging: one the policy routes through Nym. */
export type NymRoutedDecision = Extract<NymRouteDecision, { route: 'nym' }>

export interface NymLoggedRequest {
  readonly url: string
  readonly method: string
  readonly bodyText?: string | null
}

// A short plain word, optionally versioned (`v3`), names an endpoint. Every other path segment
// may be an address, a transaction ID or an access key, and is masked.
const ENDPOINT_WORD = /^[A-Za-z][A-Za-z_-]{0,23}\d{0,2}$/
const RPC_METHOD = /^[A-Za-z][\w.]{0,63}$/
// Enough for a JSON-RPC envelope; a larger body is named by its destination alone.
const MAX_PARSED_BODY_CHARS = 64 * 1024
const MAX_ERROR_CHARS = 200

function endpointPath(url: URL): string {
  const grpcMethod = lightwalletdMethod(url)
  if (grpcMethod !== null) return RPC_METHOD.test(grpcMethod) ? ` grpc ${grpcMethod}` : ''
  const segments = url.pathname.split('/').filter(Boolean)
  return segments.map(segment => (ENDPOINT_WORD.test(segment) ? `/${segment}` : '/*')).join('')
}

/** The JSON-RPC method of a call, and how many more calls a batch carries. */
function rpcMethod(bodyText: string | null | undefined): string {
  if (!bodyText || bodyText.length > MAX_PARSED_BODY_CHARS) return ''
  let body: unknown
  try {
    body = JSON.parse(bodyText)
  } catch {
    return ''
  }
  const calls: unknown[] = Array.isArray(body) ? body : [body]
  const first = calls[0]
  if (!first || typeof first !== 'object') return ''
  const method: unknown = (first as Record<string, unknown>).method
  if (typeof method !== 'string' || !RPC_METHOD.test(method)) return ''
  return ` rpc ${method}${calls.length > 1 ? ` +${calls.length - 1}` : ''}`
}

/** Names a request by what it asks and where, without anything that identifies the user. */
export function describeNymRequest(request: NymLoggedRequest, decision: NymRouteDecision): string {
  let path = ''
  try {
    path = endpointPath(new URL(request.url))
  } catch {
    // An unreadable URL is named by its host label alone.
  }
  const kind = decision.route === 'nym' ? `${decision.kind} ` : ''
  return `${kind}${request.method} ${nymDestinationHost(request.url)}${path}${rpcMethod(request.bodyText)}`
}

/** The saved Nym choice as one line. */
export function describeNymRouting(routing: NymRouting | null): string {
  if (!routing) return 'the Nym setting could not be read: routed requests are blocked'
  if (!routing.enabled) return 'Nym is OFF: every request is sent directly'
  const names = (routed: boolean) =>
    Object.entries(NYM_GROUP_LOG_NAMES)
      .filter(([group]) => routing.groups[group as NymRouteGroup] === routed)
      .map(([, name]) => name)
      .join(', ') || 'none'
  return `Nym is ON: through Nym: ${names(true)}; direct: ${names(false)}`
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text
}

export type NymRouteLogLevel = 'info' | 'warn'

export interface NymRouteLogOptions {
  /** Names the context in request tags, which the tunnel's log repeats. */
  context: string
  now(): number
  /** Failures and HTTP errors are written at `warn`, every other step at `info`. */
  write(level: NymRouteLogLevel, line: string): void
}

export type NymRouteLog = (request: NymLoggedRequest, decision: NymRoutedDecision) => NymRouteTrace

/** A context's `trace`: numbers each of its routed requests and writes that request's steps. */
export function createNymRouteLog(options: NymRouteLogOptions): NymRouteLog {
  let count = 0
  return (request, decision) => {
    const tag = `${options.context}#${++count}`
    const startedAt = options.now()
    const elapsed = () => Math.round(options.now() - startedAt)
    const group = NYM_GROUP_LOG_NAMES[decision.group]
    const name = NYM_KIND_LOG_NAMES[decision.kind]
    const described = describeNymRequest(request, decision)
    // The tunnel's log marks its requests `nym-`; one its switch released keeps the bare name.
    const label = (step: NymRouteStep) =>
      `${tag} [${step.step === 'direct' ? '' : 'nym-'}${name}] ${described}`

    function line(step: NymRouteStep): [NymRouteLogLevel, string] {
      switch (step.step) {
        case 'direct':
          return [
            'info',
            step.why === 'nym-off' ? 'direct (Nym is off)' : `direct (the ${group} group is off)`
          ]
        case 'blocked':
          return ['warn', 'NOT SENT: the Nym setting could not be read']
        case 'tunnel':
          return ['info', 'handed to the tunnel']
        case 'answered':
          return [
            step.status >= 400 ? 'warn' : 'info',
            `answered HTTP ${step.status} after ${elapsed()} ms`
          ]
        case 'failed':
          return [
            'warn',
            step.callerStopped
              ? `the caller stopped waiting after ${elapsed()} ms (${errorText(step.error)}); the tunnel may still deliver the request`
              : `FAILED after ${elapsed()} ms: ${errorText(step.error)}`
          ]
      }
    }

    return {
      tag,
      report(step) {
        const [level, message] = line(step)
        options.write(level, `${label(step)}: ${message}`)
      }
    }
  }
}

/**
 * The log of the context that is running, set by the context that installs the router. A
 * caller that decides a request's route itself, instead of leaving it to the router, writes to
 * the same log so its requests are numbered and timed alongside the routed ones.
 */
let contextLog: NymRouteLog | null = null

export function setNymRouteLog(log: NymRouteLog | null): void {
  contextLog = log
}

/** Starts a log entry for a request this context routes itself; null in a release build. */
export function traceNymRequest(
  request: NymLoggedRequest,
  decision: NymRoutedDecision
): NymRouteTrace | null {
  return contextLog ? contextLog(request, decision) : null
}
