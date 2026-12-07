import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import {
  NYM_TUNNEL_PORT_MESSAGE,
  nymRequestLabel,
  planNymTunnelClient,
  type NymFetchRequest,
  type NymFetchResponse,
  type NymTunnelCommand,
  type NymTunnelReply
} from '@/core/nym/private-broadcast-protocol'
import { createNymPrewarmTrigger } from '@/core/nym/prewarm'
import {
  decodeNymRelayBody,
  encodeNymRelayBody,
  isNymRequestTag,
  type NymRelayRequest,
  type NymRelayResponse
} from '@/core/nym/private-fetch-relay'
import { describeNymRequest, NYM_KIND_LOG_NAMES } from '@/core/nym/route-log'
import {
  classifyNymRequest,
  isUserAwaitedNymKind,
  NYM_KIND_GROUPS,
  type NymRequestKind
} from '@/core/nym/route-policy'
import { createNymTunnelStatusReporter, NYM_TUNNEL_STATUS_MESSAGE } from '@/core/nym/tunnel-status'
import {
  NymTunnelSupervisor,
  type NymTunnelLink,
  type NymTunnelWait
} from '@/core/nym/tunnel-supervisor'
import { readNymPrewarmOriginsFromBackground } from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { withTimeout } from '@/lib/async-utils'

const TUNNEL_PAGE_PATH = 'src/offscreen/nym-tunnel.html'
const RESET_MESSAGE = 'Private broadcast network was reset'

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

function debug(message: string): void {
  if (__DEBUG_LOGS__) console.info(`[NymTunnel] ${message}`)
}

// Enough for a JSON-RPC envelope; larger bodies are labelled by their destination alone.
const MAX_LABELLED_BODY_BYTES = 64 * 1024

/** How a request's caller named it: its log number, and the kind it routed the request as. */
export interface NymCallerLabel {
  readonly tag?: string
  readonly kind?: NymRequestKind
}

const callerLabels = new WeakMap<NymFetchRequest, NymCallerLabel>()

function noteCallerLabel(request: NymFetchRequest, label: NymCallerLabel): void {
  if (label.tag !== undefined || label.kind !== undefined) callerLabels.set(request, label)
}

/**
 * Names a request in the debug log by its caller's tag and kind, falling back to what the
 * request itself says. Like the caller's own log, it carries no address, amount, or payload.
 */
export function nymTunnelRequestLabel(request: NymFetchRequest, caller?: NymCallerLabel): string {
  const tag = caller?.tag === undefined ? '' : `${caller.tag} `
  const described = {
    url: request.url,
    method: request.method,
    bodyText: requestBodyText(request.body, MAX_LABELLED_BODY_BYTES)
  }
  const classified = classifyNymRequest(described)
  // The caller's kind wins: it knows what a method shared by two kinds was asked for.
  const kind = caller?.kind ?? (classified.route === 'nym' ? classified.kind : null)
  if (kind === null) return `${tag}${nymRequestLabel(request)}`
  const decision = { route: 'nym', kind, group: NYM_KIND_GROUPS[kind] } as const
  return `${tag}[nym-${NYM_KIND_LOG_NAMES[kind]}] ${describeNymRequest(described, decision)}`
}

/**
 * Debug builds ask a public IP echo through each new tunnel: the address it reports is the
 * exit that destinations see, so per-exit refusals (such as HTTP 403) can be told apart.
 */
const EXIT_ADDRESS_REQUEST: NymFetchRequest = {
  url: 'https://api.ipify.org/',
  method: 'GET',
  headers: [['accept', 'text/plain']],
  body: null
}
const EXIT_ADDRESS_TIMEOUT_MS = 30_000

function readExitAddress(response: NymFetchResponse | undefined): string {
  if (!response) return 'unknown (no answer)'
  if (response.status !== 200) return `unknown (HTTP ${response.status})`
  const text = new TextDecoder().decode(response.body).trim()
  return /^[0-9a-fA-F:.]{3,45}$/.test(text) ? text : 'unknown (unexpected answer)'
}

/** The client the next tunnel uses; null until the first tunnel of this document. */
let tunnelClientId: string | null = null

/** Picks the next tunnel's client and deletes the stored state of replaced clients. */
async function prepareTunnelClient(): Promise<string> {
  let names: (string | undefined)[] = []
  try {
    names = (await indexedDB.databases()).map(database => database.name)
  } catch {
    debug('could not list tunnel clients')
  }
  const plan = planNymTunnelClient(tunnelClientId, names, () => crypto.randomUUID())
  tunnelClientId = plan.clientId
  for (const name of plan.staleDatabases) {
    // Completes once the discarded tunnel's Worker has released the database.
    indexedDB.deleteDatabase(name).onerror = () =>
      debug('could not delete a replaced tunnel client')
  }
  return plan.clientId
}

/**
 * A client always reconnects to its stored entry gateway, so a gateway that stopped working
 * would fail every later setup. After a failed setup the next tunnel registers a new client.
 */
function replaceTunnelClient(failedClientId: string): void {
  if (tunnelClientId !== failedClientId) return
  tunnelClientId = crypto.randomUUID()
  debug('tunnel setup failed: the next tunnel registers a new client and entry gateway')
}

function createFrameLink(
  element: HTMLIFrameElement,
  port: MessagePort,
  clientId: string
): NymTunnelLink {
  const pending = new Map<number, (reply: NymTunnelReply) => void>()
  let nextId = 1
  let closed = false
  port.onmessage = (event: MessageEvent<NymTunnelReply>) => {
    pending.get(event.data.id)?.(event.data)
  }

  async function command(
    body: DistributiveOmit<NymTunnelCommand, 'id'>,
    timeoutMs: number
  ): Promise<NymFetchResponse | undefined> {
    if (closed) throw new Error(RESET_MESSAGE)
    const id = nextId++
    const reply = await withTimeout(
      new Promise<NymTunnelReply>(resolve => {
        pending.set(id, resolve)
        port.postMessage({ ...body, id } as NymTunnelCommand)
      }),
      timeoutMs,
      `Nym tunnel ${body.kind}`
    ).finally(() => pending.delete(id))
    if (!reply.ok) throw new Error(reply.error)
    return reply.response
  }

  return {
    async setup(timeoutMs) {
      try {
        await command({ kind: 'setup', clientId }, timeoutMs)
      } catch (error) {
        // A reset (Nym routing turned off) says nothing about the gateway.
        if (!closed) replaceTunnelClient(clientId)
        throw error
      }
      if (__DEBUG_LOGS__) {
        // Runs beside the build; requests logged after this line leave from the same exit
        // until the next "tunnel ready".
        void command(
          { kind: 'fetch', request: EXIT_ADDRESS_REQUEST },
          EXIT_ADDRESS_TIMEOUT_MS
        ).then(
          response => debug(`tunnel exit IP: ${readExitAddress(response)}`),
          error =>
            debug(
              `tunnel exit IP: unknown (${error instanceof Error ? error.message : 'lookup failed'})`
            )
        )
      }
    },
    async fetch(request, timeoutMs) {
      const response = await command({ kind: 'fetch', request }, timeoutMs)
      if (!response) throw new Error('Nym tunnel returned no response')
      return response
    },
    isAlive: () => !closed && element.isConnected,
    close() {
      if (closed) return
      closed = true
      for (const resolve of pending.values()) {
        resolve({ id: -1, ok: false, error: RESET_MESSAGE })
      }
      pending.clear()
      port.close()
      // Removing the document terminates its tunnel Worker and the gateway connection.
      element.remove()
    }
  }
}

/**
 * Loads the tunnel page in an iframe, so a tunnel that connected to an unusable exit can be
 * discarded and rebuilt without touching the Zcash Worker.
 */
async function openTunnelFrame(): Promise<NymTunnelLink> {
  const clientId = await prepareTunnelClient()
  const element = document.createElement('iframe')
  element.hidden = true
  element.src = chrome.runtime.getURL(TUNNEL_PAGE_PATH)
  return withTimeout(
    new Promise<NymTunnelLink>((resolve, reject) => {
      element.addEventListener('error', () => reject(new Error('Tunnel page failed to load')))
      element.addEventListener('load', () => {
        const channel = new MessageChannel()
        element.contentWindow?.postMessage({ type: NYM_TUNNEL_PORT_MESSAGE }, location.origin, [
          channel.port2
        ])
        resolve(createFrameLink(element, channel.port1, clientId))
      })
      document.body.append(element)
    }),
    NYM_PRIVATE_BROADCAST.tunnelSetupTimeoutMs,
    'Nym tunnel page'
  ).catch(error => {
    element.remove()
    throw error
  })
}

/** The Nym tunnel owned by the offscreen document. */
export const nymTunnelHost = new NymTunnelSupervisor({
  openLink: openTunnelFrame,
  now: () => performance.now(),
  setupTimeoutMs: NYM_PRIVATE_BROADCAST.tunnelSetupTimeoutMs,
  healthCheckTimeoutMs: NYM_PRIVATE_BROADCAST.healthCheckTimeoutMs,
  recheckTimeoutMs: NYM_PRIVATE_BROADCAST.recheckTimeoutMs,
  healthFreshMs: NYM_PRIVATE_BROADCAST.healthFreshMs,
  fetchTimeoutMs: NYM_PRIVATE_BROADCAST.fetchTimeoutMs,
  maxBuildAttempts: NYM_PRIVATE_BROADCAST.maxTunnelBuildAttempts,
  log: debug,
  label: request => nymTunnelRequestLabel(request, callerLabels.get(request))
})

/** Readies the tunnel while a send is being prepared; a no-op while Nym routing is off. */
export const prewarmNymTunnelForSend = createNymPrewarmTrigger({
  now: () => performance.now(),
  minIntervalMs: NYM_PRIVATE_BROADCAST.prewarmIntervalMs,
  loadOrigins: readNymPrewarmOriginsFromBackground,
  prewarm: origins => nymTunnelHost.prewarm(origins)
})

/** The body as text when it is text, for classifying a request without keeping its payload. */
function requestBodyText(body: Uint8Array | null, maxBytes: number): string | null {
  if (!body || body.byteLength > maxBytes) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    return null
  }
}

/** Reads of the chain and swap services, which are safe to repeat. */
const REPEATABLE_KINDS: ReadonlySet<NymRequestKind> = new Set([
  'evmEstimate',
  'evmTransactionLookup',
  'evmHistory',
  'solanaEstimate',
  'solanaTransactionLookup',
  'nearEstimate',
  'nearTransactionLookup',
  'bitcoinTransactionLookup',
  'bitcoinHistory',
  'solanaHistory',
  'nearHistory',
  'swapQuote',
  'swapStatus'
])

/** The kind the tunnel reads from its own copy of a request; null for one it would not route. */
function ownRequestKind(request: NymFetchRequest): NymRequestKind | null {
  const decision = classifyNymRequest({
    url: request.url,
    method: request.method,
    bodyText: requestBodyText(request.body, Number.POSITIVE_INFINITY)
  })
  return decision.route === 'nym' ? decision.kind : null
}

/**
 * A request that must not be sent twice (a broadcast, a swap order) or that belongs to a Zcash
 * category is sent only after the tunnel proved it reaches the destination. Reads are safe to
 * repeat, so a ready tunnel carries them at once.
 */
function needsProvenDestination(kind: NymRequestKind | null): boolean {
  return kind === null || !REPEATABLE_KINDS.has(kind)
}

/** Tells the wallet's pages, by way of the background, how the requests users wait on fare. */
const tunnelStatus = createNymTunnelStatusReporter({
  now: () => Date.now(),
  publish: status => {
    // Nobody listens while the service worker restarts; the next change reports again.
    void chrome.runtime
      .sendMessage({ type: NYM_TUNNEL_STATUS_MESSAGE, ...status })
      .catch(() => undefined)
  }
})

/**
 * Sends a request and, when a user is waiting on its kind, follows it for the pages' notice.
 * An estimate or quote also gives up on a tunnel that is not ready in time.
 */
function sendThroughTunnel(
  request: NymFetchRequest,
  kind: NymRequestKind | null,
  withdrawn: AbortSignal | undefined,
  proveFirst: boolean
): Promise<NymFetchResponse> {
  if (kind === null || !isUserAwaitedNymKind(kind)) {
    return nymTunnelHost.fetch(request, withdrawn, proveFirst)
  }
  const estimate = NYM_KIND_GROUPS[kind] === 'estimate'
  return tunnelStatus.track(sent => {
    const wait: NymTunnelWait = { onSent: sent }
    // The Zcash Worker bounds its own fee quote and withdraws it.
    if (estimate && !withdrawn) wait.limitMs = NYM_PRIVATE_BROADCAST.estimateTunnelWaitMs
    return nymTunnelHost.fetch(request, withdrawn, proveFirst, wait)
  }, estimate)
}

/** Drops the tunnel and its record, when the user turns Nym routing off. */
export function closeNymTunnel(): void {
  nymTunnelHost.close()
  tunnelStatus.reset()
}

/** The Zcash Worker's own requests, named by the Worker's log number. */
export function nymTunnelWorkerFetch(
  request: NymFetchRequest,
  withdrawn: AbortSignal,
  tag?: string
): Promise<NymFetchResponse> {
  if (isNymRequestTag(tag)) noteCallerLabel(request, { tag })
  return sendThroughTunnel(request, ownRequestKind(request), withdrawn, true)
}

export async function nymTunnelRelayFetch(request: NymRelayRequest): Promise<NymRelayResponse> {
  const tunnelRequest: NymFetchRequest = {
    url: request.url,
    method: request.method,
    headers: request.headers,
    body: decodeNymRelayBody(request)
  }
  noteCallerLabel(tunnelRequest, { tag: request.tag, kind: request.kind })
  const ownKind = ownRequestKind(tunnelRequest)
  const response = await sendThroughTunnel(
    tunnelRequest,
    // The caller's kind wins: it knows what a method shared by two kinds was asked for.
    request.kind ?? ownKind,
    undefined,
    needsProvenDestination(ownKind)
  )
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    ...encodeNymRelayBody(response.body)
  }
}
