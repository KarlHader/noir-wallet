/**
 * Requests that must leave through the Nym tunnel. Extension pages ask the background, which
 * forwards to the offscreen document that owns the tunnel. A failure is returned to the
 * caller; nothing falls back to a direct request.
 */

import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import type { NymRequestLabel } from './fetch-router'
import { NYM_UNAVAILABLE_ERROR } from './private-broadcast-protocol'
import { isNymRequestKind, type NymRequestKind } from './route-policy'

export const NYM_PRIVATE_FETCH_MESSAGE = 'NYM_PRIVATE_FETCH'
export const NYM_PRIVATE_FETCH_OFFSCREEN_MESSAGE = 'NYM_PRIVATE_FETCH_OFFSCREEN'

const RELAY_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type NymRelayMethod = (typeof RELAY_METHODS)[number]

// Runtime messages are JSON, so a body crosses contexts as text or as base64 characters. The
// bound leaves room for the largest request the wallet sends, a 2 MB raw transaction in hex.
const MAX_REQUEST_BODY_CHARS = 4 * 1024 * 1024
const MAX_HEADERS = 64
// A context name and that context's request number, such as `bg#12`.
const RELAY_TAG = /^[a-z]{1,8}#\d{1,9}$/

export interface NymRelayRequest {
  url: string
  method: NymRelayMethod
  headers: [string, string][]
  bodyText: string | null
  /** A body that is not UTF-8 text; `bodyText` is then empty. */
  bodyBase64?: string
  /** Debug builds name the request, so the tunnel's log can be matched to its caller's. */
  tag?: string
  /**
   * The kind the caller routed the request as. The tunnel reads a request's kind from its own
   * copy, which cannot tell what a method shared by two kinds was asked for, so the caller says.
   */
  kind?: NymRequestKind
}

export interface NymRelayResponse {
  status: number
  statusText: string
  headers: [string, string][]
  bodyText: string
  /** A body that is not UTF-8 text; `bodyText` is then empty. */
  bodyBase64?: string
}

export type NymRelayReply = { ok: true; response: NymRelayResponse } | { ok: false; error: string }

function isStringPair(value: unknown): value is [string, string] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    typeof value[1] === 'string'
  )
}

function isRelayMethod(value: unknown): value is NymRelayMethod {
  return typeof value === 'string' && (RELAY_METHODS as readonly string[]).includes(value)
}

/** A context name and that context's request number, such as `bg#12`. */
export function isNymRequestTag(value: unknown): value is string {
  return typeof value === 'string' && RELAY_TAG.test(value)
}

/**
 * Splits body bytes into the relay's two body fields. Valid UTF-8 travels as text, which
 * decodes back to the same bytes; anything else (gRPC-web frames) travels as base64.
 */
export function encodeNymRelayBody(bytes: Uint8Array): { bodyText: string; bodyBase64?: string } {
  try {
    return { bodyText: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  } catch {
    return { bodyText: '', bodyBase64: bytesToBase64(bytes) }
  }
}

export function decodeNymRelayBody(body: {
  bodyText: string | null
  bodyBase64?: string
}): Uint8Array<ArrayBuffer> | null {
  if (body.bodyBase64 !== undefined) return new Uint8Array(base64ToBytes(body.bodyBase64))
  return body.bodyText === null ? null : new TextEncoder().encode(body.bodyText)
}

export function parseNymRelayRequest(value: unknown): NymRelayRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid private request')
  }
  const { url, method, headers, bodyText, bodyBase64, tag, kind } = value as Record<string, unknown>
  if (typeof url !== 'string' || new URL(url).protocol !== 'https:') {
    throw new Error('Private requests must use HTTPS')
  }
  if (!isRelayMethod(method)) throw new Error('Invalid private request method')
  if (!Array.isArray(headers) || headers.length > MAX_HEADERS || !headers.every(isStringPair)) {
    throw new Error('Invalid private request headers')
  }
  if (
    bodyText !== null &&
    (typeof bodyText !== 'string' || bodyText.length > MAX_REQUEST_BODY_CHARS)
  ) {
    throw new Error('Invalid private request body')
  }
  const request: NymRelayRequest = {
    url,
    method,
    headers: headers.map(([name, v]) => [name, v]),
    bodyText
  }
  if (bodyBase64 !== undefined) {
    if (
      bodyText !== '' ||
      typeof bodyBase64 !== 'string' ||
      bodyBase64.length > MAX_REQUEST_BODY_CHARS
    ) {
      throw new Error('Invalid private request body')
    }
    request.bodyBase64 = bodyBase64
  }
  if (tag !== undefined) {
    if (!isNymRequestTag(tag)) throw new Error('Invalid private request tag')
    request.tag = tag
  }
  if (kind !== undefined) {
    if (!isNymRequestKind(kind)) throw new Error('Invalid private request kind')
    request.kind = kind
  }
  return request
}

export function parseNymRelayReply(value: unknown): NymRelayResponse {
  if (!value || typeof value !== 'object') throw new Error('Private network unavailable')
  const reply = value as Partial<NymRelayReply> & { response?: Partial<NymRelayResponse> }
  if (reply.ok !== true) {
    throw new Error(
      typeof (reply as { error?: unknown }).error === 'string'
        ? (reply as { error: string }).error
        : 'Private network unavailable'
    )
  }
  const response = reply.response
  if (
    !response ||
    !Number.isSafeInteger(response.status) ||
    typeof response.statusText !== 'string' ||
    !Array.isArray(response.headers) ||
    !response.headers.every(isStringPair) ||
    typeof response.bodyText !== 'string' ||
    (response.bodyBase64 !== undefined && typeof response.bodyBase64 !== 'string')
  ) {
    throw new Error('Invalid private network response')
  }
  return response as NymRelayResponse
}

type Relay = (request: NymRelayRequest) => Promise<NymRelayResponse>

let relay: Relay = async request =>
  parseNymRelayReply(await chrome.runtime.sendMessage({ type: NYM_PRIVATE_FETCH_MESSAGE, request }))

/** The background replaces the page relay with a direct hand-off to the offscreen document. */
export function setNymPrivateFetchRelay(next: Relay): void {
  relay = next
}

export function nymRelayFetch(request: NymRelayRequest): Promise<NymRelayResponse> {
  return relay(request)
}

/**
 * Relays `request` and waits for its answer. The tunnel cannot withdraw a request it was
 * handed, so `signal` only stops the wait.
 */
export async function nymRelayFetchUntil(
  request: NymRelayRequest,
  signal?: AbortSignal
): Promise<NymRelayResponse> {
  if (signal?.aborted) throw signal.reason
  const relayed = nymRelayFetch(request)
  if (!signal) return relayed
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      relayed,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      })
    ])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

/** The relay could not answer; nothing was retried on the direct path. */
export class NymPrivateFetchError extends TypeError {
  constructor(message: string) {
    super(message)
    this.name = 'NymPrivateFetchError'
  }
}

/**
 * Whether a routed request was rejected by the tunnel or on the way to it. A destination that
 * answers, with any status, never rejects one, so another endpoint would fare no better.
 */
export function isNymTunnelError(error: unknown): boolean {
  return (
    error instanceof NymPrivateFetchError ||
    // The router itself, when it could not read the user's Nym choice.
    (error instanceof TypeError && error.message.startsWith(NYM_UNAVAILABLE_ERROR))
  )
}

/** Whether a tunnel failure says the request never left, so sending it again is safe. */
export function isNymUnsentError(error: unknown): boolean {
  return isNymTunnelError(error) && (error as Error).message.startsWith(NYM_UNAVAILABLE_ERROR)
}

const NULL_BODY_STATUSES = new Set([204, 205, 304])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * A fetch for requests that must leave through the Nym tunnel, so callers keep their own HTTP
 * status, size, and timeout handling. Relay failures reject with `NymPrivateFetchError`.
 * `label` names the request in the tunnel's debug log.
 */
export async function nymPrivateFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  label?: NymRequestLabel
): Promise<Response> {
  // Normalizes the method, headers and body exactly as the platform fetch would send them.
  const request = new Request(input, init)
  const signal = request.signal
  if (!isRelayMethod(request.method)) {
    throw new NymPrivateFetchError('Private requests do not support this HTTP method')
  }
  let response: NymRelayResponse
  try {
    const body = request.body === null ? null : new Uint8Array(await request.arrayBuffer())
    response = await nymRelayFetchUntil(
      {
        url: request.url,
        method: request.method,
        headers: [...request.headers],
        ...(body === null ? { bodyText: null } : encodeNymRelayBody(body)),
        ...(label === undefined
          ? {}
          : { tag: label.tag, ...(isNymRequestKind(label.kind) ? { kind: label.kind } : {}) })
      },
      signal
    )
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw new NymPrivateFetchError(
      error instanceof Error ? error.message : 'Private network unavailable'
    )
  }
  if (response.status < 200 || response.status > 599) {
    throw new NymPrivateFetchError('Private network returned an invalid HTTP status')
  }
  // The tunnel hands a redirect back unfollowed; a caller that forbids redirects must not
  // receive it as an ordinary answer.
  if (request.redirect === 'error' && REDIRECT_STATUSES.has(response.status)) {
    throw new NymPrivateFetchError('Private network request was redirected')
  }
  try {
    return new Response(
      NULL_BODY_STATUSES.has(response.status) ? null : decodeNymRelayBody(response),
      { status: response.status, statusText: response.statusText, headers: response.headers }
    )
  } catch {
    throw new NymPrivateFetchError('Private network returned an invalid HTTP response')
  }
}
