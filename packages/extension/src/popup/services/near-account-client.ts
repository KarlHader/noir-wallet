import { NEAR_NAMED_ACCOUNT_MAX_LENGTH } from '@/core/chains/near/named-account'

const RUNTIME_TOKEN_MAX_LENGTH = 4_096
const SECRET_FIELDS = new Set([
  'mnemonic',
  'privatekey',
  'private_key',
  'seed',
  'seedphrase',
  'seed_phrase',
  'secretkey',
  'secret_key'
])

export interface NearNamedAccountCheckPayload {
  readonly type: 'NEAR_NAMED_ACCOUNT_CHECK'
  readonly accountId: string
}

export interface NearNamedAccountCreateInput {
  readonly walletId: string
  readonly accountId: string
  readonly name: string
}

export interface NearNamedAccountCreatePayload {
  readonly type: 'NEAR_NAMED_ACCOUNT_CREATE'
  readonly walletId: string
  readonly accountId: string
  readonly name: string
}

export interface NearNamedAccountClaimStatusInput {
  readonly walletId: string
  readonly accountId: string
}

export interface NearNamedAccountClaimStatusPayload {
  readonly type: 'NEAR_NAMED_ACCOUNT_CLAIM_STATUS'
  readonly walletId: string
  readonly accountId: string
}

export type NearAccountRuntimeSend = (
  message:
    | NearNamedAccountCheckPayload
    | NearNamedAccountCreatePayload
    | NearNamedAccountClaimStatusPayload
) => Promise<unknown>

function singleToken(value: string, label: string, maxLength: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    /\s/u.test(value)
  ) {
    throw new Error(`${label} must be a single token`)
  }
  return value
}

function rejectSecretFields(value: object): void {
  for (const key of Object.keys(value)) {
    if (SECRET_FIELDS.has(key.toLowerCase())) {
      throw new Error('NEAR account request must not include secret material')
    }
  }
}

/** Availability check for the desired NEAR account id. */
export function buildNearNamedAccountCheckPayload(accountId: string): NearNamedAccountCheckPayload {
  return Object.freeze({
    type: 'NEAR_NAMED_ACCOUNT_CHECK',
    accountId: singleToken(accountId, 'NEAR account id', NEAR_NAMED_ACCOUNT_MAX_LENGTH)
  })
}

/**
 * Creation request for one wallet account and the desired NEAR name.
 * Secret fields are refused and are not copied onto the message.
 */
export function buildNearNamedAccountCreatePayload(
  input: NearNamedAccountCreateInput
): NearNamedAccountCreatePayload {
  rejectSecretFields(input)
  return Object.freeze({
    type: 'NEAR_NAMED_ACCOUNT_CREATE',
    walletId: singleToken(input.walletId, 'Wallet id', RUNTIME_TOKEN_MAX_LENGTH),
    accountId: singleToken(input.accountId, 'Account id', RUNTIME_TOKEN_MAX_LENGTH),
    name: singleToken(input.name, 'NEAR account name', NEAR_NAMED_ACCOUNT_MAX_LENGTH)
  })
}

/** Stored claim for one wallet account. This does not check whether a name is free. */
export function buildNearNamedAccountClaimStatusPayload(
  input: NearNamedAccountClaimStatusInput
): NearNamedAccountClaimStatusPayload {
  rejectSecretFields(input)
  return Object.freeze({
    type: 'NEAR_NAMED_ACCOUNT_CLAIM_STATUS',
    walletId: singleToken(input.walletId, 'Wallet id', RUNTIME_TOKEN_MAX_LENGTH),
    accountId: singleToken(input.accountId, 'Account id', RUNTIME_TOKEN_MAX_LENGTH)
  })
}

export interface NearAccountClient {
  readonly checkNamedAccount: (accountId: string, signal?: AbortSignal) => Promise<unknown>
  readonly createNamedAccount: (input: NearNamedAccountCreateInput) => Promise<unknown>
  readonly claimStatus: (input: NearNamedAccountClaimStatusInput) => Promise<unknown>
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError')
}

/** Stops the caller from waiting. The runtime message itself cannot be withdrawn. */
function abortable(request: Promise<unknown>, signal?: AbortSignal): Promise<unknown> {
  if (!signal) return request
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    request.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) reject(abortError())
        else resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Sends the named-account payloads through the caller-supplied runtime channel. */
export function createNearAccountClient(send: NearAccountRuntimeSend): NearAccountClient {
  return Object.freeze({
    checkNamedAccount(accountId: string, signal?: AbortSignal): Promise<unknown> {
      if (signal?.aborted) return Promise.reject(abortError())
      return abortable(send(buildNearNamedAccountCheckPayload(accountId)), signal)
    },
    createNamedAccount(input: NearNamedAccountCreateInput): Promise<unknown> {
      return send(buildNearNamedAccountCreatePayload(input))
    },
    claimStatus(input: NearNamedAccountClaimStatusInput): Promise<unknown> {
      return send(buildNearNamedAccountClaimStatusPayload(input))
    }
  })
}

export const nearAccountClient = createNearAccountClient(message =>
  chrome.runtime.sendMessage(message)
)
