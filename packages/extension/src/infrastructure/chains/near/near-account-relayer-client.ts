import { parseNearAccountId, parseNearBase58, parseNearPublicKey } from '@/core/chains/near'
import { getNearAccountRelayerOrigin } from '@/config/near-account-relayer'
import { FetchResponseTooLargeError, fetchWithTimeout, jsonRequestInit } from '@/lib/fetch-utils'

const RELAYER_PATH = '/v1/near/named-accounts'
const RELAYER_TIMEOUT_MS = 30_000
const RELAYER_MAX_BYTES = 4_096
const PROOF_RECIPIENT = 'noir-near-account-relayer'

export const NEAR_ACCOUNT_RELAYER_ERROR_CODES = Object.freeze([
  'invalid_request',
  'network_mismatch',
  'invalid_public_key',
  'invalid_account_id',
  'reserved_account_id',
  'invalid_proof',
  'proof_expired',
  'proof_replayed',
  'account_unavailable',
  'key_quota_exceeded',
  'rate_limited',
  'payload_too_large',
  'upstream_error',
  'service_paused',
  'budget_exhausted'
] as const)

export type NearAccountRelayerErrorCode = (typeof NEAR_ACCOUNT_RELAYER_ERROR_CODES)[number]

const ERROR_STATUSES: Readonly<Record<NearAccountRelayerErrorCode, readonly number[]>> =
  Object.freeze({
    invalid_request: Object.freeze([400, 403, 404, 405]),
    network_mismatch: Object.freeze([400]),
    invalid_public_key: Object.freeze([400]),
    invalid_account_id: Object.freeze([400]),
    reserved_account_id: Object.freeze([400]),
    invalid_proof: Object.freeze([400, 401]),
    proof_expired: Object.freeze([401]),
    proof_replayed: Object.freeze([401]),
    account_unavailable: Object.freeze([409]),
    key_quota_exceeded: Object.freeze([409]),
    rate_limited: Object.freeze([429]),
    payload_too_large: Object.freeze([413]),
    upstream_error: Object.freeze([502]),
    service_paused: Object.freeze([503]),
    budget_exhausted: Object.freeze([503])
  })

export class NearAccountRelayerResponseError extends Error {
  readonly code: NearAccountRelayerErrorCode
  readonly httpStatus: number

  constructor(code: NearAccountRelayerErrorCode, httpStatus: number) {
    super(code)
    this.name = 'NearAccountRelayerResponseError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

export type NearAccountRelayerSuccess =
  | {
      readonly status: 'created'
      readonly httpStatus: 201
      readonly accountId: string
      readonly transactionHash: string
    }
  | {
      readonly status: 'already_created'
      readonly httpStatus: 200
      readonly accountId: string
    }
  | {
      readonly status: 'pending'
      readonly httpStatus: 202
      readonly accountId: string
      readonly transactionHash: string
    }

export interface NearNamedAccountRelayerProof {
  readonly message: string
  readonly nonce: string
  readonly recipient: string
  readonly signature: string
}

export interface SubmitNearNamedAccountInput {
  readonly network: 'mainnet' | 'testnet'
  readonly accountId: string
  readonly publicKey: string
  readonly proof: NearNamedAccountRelayerProof
  readonly origin?: string
  readonly fetchImpl?: typeof fetch
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return (
    actual.length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
  )
}

function isRelayerErrorCode(value: unknown): value is NearAccountRelayerErrorCode {
  return (
    typeof value === 'string' &&
    (NEAR_ACCOUNT_RELAYER_ERROR_CODES as readonly string[]).includes(value)
  )
}

function transactionHash(value: unknown): string | null {
  try {
    return parseNearBase58(value, 32, 'NEAR transaction hash')
  } catch {
    return null
  }
}

/**
 * Accepts only the relayer's documented success and error bodies.
 * Extra fields are rejected. The body is not copied into the thrown error.
 */
export function parseNearAccountRelayerResponse(
  httpStatus: number,
  body: unknown,
  expectedAccountId: string
): NearAccountRelayerSuccess {
  if (!isRecord(body)) throw new Error('NEAR account relayer response is invalid')
  if (exactKeys(body, ['error'])) {
    if (!isRelayerErrorCode(body.error) || !ERROR_STATUSES[body.error].includes(httpStatus)) {
      throw new Error('NEAR account relayer response is invalid')
    }
    throw new NearAccountRelayerResponseError(body.error, httpStatus)
  }
  const accountId = typeof body.accountId === 'string' ? body.accountId : null
  if (accountId === null || accountId !== expectedAccountId) {
    throw new Error('NEAR account relayer response is invalid')
  }
  if (
    httpStatus === 201 &&
    exactKeys(body, ['status', 'accountId', 'transactionHash']) &&
    body.status === 'created'
  ) {
    const hash = transactionHash(body.transactionHash)
    if (hash === null) throw new Error('NEAR account relayer response is invalid')
    return Object.freeze({ status: 'created', httpStatus: 201, accountId, transactionHash: hash })
  }
  if (
    httpStatus === 200 &&
    exactKeys(body, ['status', 'accountId']) &&
    body.status === 'already_created'
  ) {
    return Object.freeze({ status: 'already_created', httpStatus: 200, accountId })
  }
  if (
    httpStatus === 202 &&
    exactKeys(body, ['status', 'accountId', 'transactionHash']) &&
    body.status === 'pending'
  ) {
    const hash = transactionHash(body.transactionHash)
    if (hash === null) throw new Error('NEAR account relayer response is invalid')
    return Object.freeze({ status: 'pending', httpStatus: 202, accountId, transactionHash: hash })
  }
  throw new Error('NEAR account relayer response is invalid')
}

export async function submitNearNamedAccount(
  input: SubmitNearNamedAccountInput
): Promise<NearAccountRelayerSuccess> {
  const network = input.network
  if (network !== 'mainnet' && network !== 'testnet') {
    throw new Error('NEAR account relayer network is invalid')
  }
  const accountId = parseNearAccountId(input.accountId, 'NEAR account ID')
  const publicKey = parseNearPublicKey(input.publicKey)
  const proof = input.proof
  if (
    proof.recipient !== PROOF_RECIPIENT ||
    typeof proof.message !== 'string' ||
    proof.message.length === 0 ||
    proof.message.length > 1024 ||
    typeof proof.nonce !== 'string' ||
    typeof proof.signature !== 'string'
  ) {
    throw new Error('NEAR account relayer proof is invalid')
  }
  const origin = (input.origin ?? getNearAccountRelayerOrigin(network)).replace(/\/$/u, '')
  let response: Response
  try {
    response = await fetchWithTimeout(`${origin}${RELAYER_PATH}`, {
      ...jsonRequestInit(
        {
          method: 'POST',
          cache: 'no-store',
          credentials: 'omit'
        },
        {
          network,
          accountId,
          publicKey,
          proof: {
            message: proof.message,
            nonce: proof.nonce,
            recipient: proof.recipient,
            signature: proof.signature
          }
        }
      ),
      timeoutMs: RELAYER_TIMEOUT_MS,
      maxBytes: RELAYER_MAX_BYTES,
      acceptHttpErrors: true,
      fetcher: input.fetchImpl
    })
  } catch (error) {
    if (error instanceof FetchResponseTooLargeError) {
      throw new Error('NEAR account relayer response is invalid')
    }
    throw new Error('NEAR account relayer is unavailable')
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error('NEAR account relayer response is invalid')
  }
  return parseNearAccountRelayerResponse(response.status, body, accountId)
}
