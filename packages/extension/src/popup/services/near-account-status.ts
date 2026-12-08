export type NearAccountTransportIssue = 'rate_limited' | 'paused' | 'failed'

export type NearNamedAccountCheckResult =
  | { readonly status: 'available' }
  | { readonly status: 'taken' }
  | { readonly status: 'invalid' }
  | { readonly status: 'issue'; readonly issue: NearAccountTransportIssue }

export type NearNamedAccountCreateResult =
  | { readonly status: 'created' }
  | { readonly status: 'pending' }
  | { readonly status: 'taken' }
  | { readonly status: 'issue'; readonly issue: NearAccountTransportIssue }

export type NearNamedAccountClaimStatusResult =
  | { readonly status: 'pending'; readonly accountId: string }
  | { readonly status: 'created'; readonly accountId: string }
  | { readonly status: 'idle' }
  | { readonly status: 'issue'; readonly issue: NearAccountTransportIssue }

export interface NearNamedAccountRouteState {
  readonly done: 'home' | 'congratulations' | null
  readonly walletId: string | null
  readonly accountId: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function transportIssue(row: Record<string, unknown>): 'rate_limited' | 'paused' | 'taken' | null {
  const numeric = [row.status, row.httpStatus, row.statusCode].find(
    value => typeof value === 'number'
  )
  const code =
    typeof row.code === 'string' ? row.code : typeof row.reason === 'string' ? row.reason : ''
  const error = typeof row.error === 'string' ? row.error : ''
  if (numeric === 429 || code === 'rate_limited' || error === 'rate_limited') return 'rate_limited'
  if (
    numeric === 503 ||
    code === 'service_paused' ||
    error === 'service_paused' ||
    code === 'budget_exhausted' ||
    error === 'budget_exhausted'
  ) {
    return 'paused'
  }
  if (
    numeric === 409 ||
    code === 'account_unavailable' ||
    error === 'account_unavailable' ||
    code === 'taken' ||
    error === 'taken'
  ) {
    return 'taken'
  }
  return null
}

/** Runtime responses are `{ result }` on success and `{ error }` on failure. */
function responseBody(response: Record<string, unknown>): Record<string, unknown> {
  return isRecord(response.result) ? response.result : response
}

/** Interprets NEAR_NAMED_ACCOUNT_CHECK. An unhandled message stays a failure, not "taken". */
export function readNearNamedAccountCheck(response: unknown): NearNamedAccountCheckResult {
  const row = isRecord(response) ? response : null
  if (!row) return { status: 'issue', issue: 'failed' }
  const body = responseBody(row)
  const transport = transportIssue(row) ?? transportIssue(body)
  if (transport === 'rate_limited' || transport === 'paused') {
    return { status: 'issue', issue: transport }
  }
  const status = typeof body.status === 'string' ? body.status : ''
  if (status === 'available' || (body.available === true && body.success !== false)) {
    return { status: 'available' }
  }
  if (status === 'invalid') return { status: 'invalid' }
  if (status === 'taken' || body.available === false || transport === 'taken') {
    return { status: 'taken' }
  }
  return { status: 'issue', issue: 'failed' }
}

/**
 * Interprets NEAR_NAMED_ACCOUNT_CREATE.
 * created and already_created leave the page. pending stays on the page.
 */
export function readNearNamedAccountCreate(response: unknown): NearNamedAccountCreateResult {
  const row = isRecord(response) ? response : null
  if (!row) return { status: 'issue', issue: 'failed' }
  const body = responseBody(row)
  const transport = transportIssue(row) ?? transportIssue(body)
  if (transport === 'rate_limited' || transport === 'paused') {
    return { status: 'issue', issue: transport }
  }
  if (transport === 'taken' || body.available === false || body.status === 'taken') {
    return { status: 'taken' }
  }
  const status = typeof body.status === 'string' ? body.status : ''
  const error = typeof row.error === 'string' ? row.error : ''
  if (status === 'pending' || error === 'pending') return { status: 'pending' }
  if (
    status === 'created' ||
    status === 'already_created' ||
    (body.success === true && body.error === undefined && status === '')
  ) {
    return { status: 'created' }
  }
  return { status: 'issue', issue: 'failed' }
}

/** Interprets NEAR_NAMED_ACCOUNT_CLAIM_STATUS. An error is not a finished account. */
export function readNearNamedAccountClaimStatus(
  response: unknown
): NearNamedAccountClaimStatusResult {
  const row = isRecord(response) ? response : null
  if (!row || typeof row.error === 'string') return { status: 'issue', issue: 'failed' }
  const body = responseBody(row)
  const status = typeof body.status === 'string' ? body.status : ''
  const accountId = typeof body.accountId === 'string' ? body.accountId : ''
  if ((status === 'pending' || status === 'created') && accountId.length > 0) {
    return { status, accountId }
  }
  if (status === 'idle') return { status: 'idle' }
  return { status: 'issue', issue: 'failed' }
}

export function readNearNamedAccountRouteState(value: unknown): NearNamedAccountRouteState {
  const row = isRecord(value) ? value : {}
  const done = row.done === 'home' || row.done === 'congratulations' ? row.done : null
  const walletId = typeof row.walletId === 'string' && row.walletId.length > 0 ? row.walletId : null
  const accountId =
    typeof row.accountId === 'string' && row.accountId.length > 0 ? row.accountId : null
  return { done, walletId, accountId }
}
