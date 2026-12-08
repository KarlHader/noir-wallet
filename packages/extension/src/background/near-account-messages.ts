import { NearAccountRelayerResponseError } from '@/infrastructure/chains/near/near-account-relayer-client'

import {
  checkManualNearAccount,
  checkNearNamedAccount,
  createNearNamedAccount,
  getNearNamedAccountClaimStatus,
  NearNamedAccountRequestError,
  resumeNearNamedAccountClaims
} from './near-named-account'

const NEAR_NAMED_ACCOUNT_MESSAGES = new Set([
  'NEAR_NAMED_ACCOUNT_CHECK',
  'NEAR_NAMED_ACCOUNT_CREATE',
  'NEAR_NAMED_ACCOUNT_CLAIM_STATUS',
  'NEAR_NAMED_ACCOUNT_MANUAL_CHECK'
])

function publicError(error: unknown): string {
  if (
    error instanceof NearNamedAccountRequestError ||
    error instanceof NearAccountRelayerResponseError
  ) {
    return error.code
  }
  return 'NEAR named account request failed'
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string') throw new NearNamedAccountRequestError('invalid')
  return value
}

async function dispatch(
  message: Readonly<Record<string, unknown>> & { readonly type: string }
): Promise<unknown> {
  if (message.type === 'NEAR_NAMED_ACCOUNT_CHECK') {
    return checkNearNamedAccount(requiredString(message.accountId))
  }
  if (message.type === 'NEAR_NAMED_ACCOUNT_CREATE') {
    return createNearNamedAccount({
      walletId: requiredString(message.walletId),
      accountId: requiredString(message.accountId),
      name: requiredString(message.name)
    })
  }
  if (message.type === 'NEAR_NAMED_ACCOUNT_CLAIM_STATUS') {
    return getNearNamedAccountClaimStatus({
      walletId: requiredString(message.walletId),
      accountId: requiredString(message.accountId)
    })
  }
  if (message.type === 'NEAR_NAMED_ACCOUNT_MANUAL_CHECK') {
    return checkManualNearAccount(
      requiredString(message.accountId),
      requiredString(message.publicKey)
    )
  }
  throw new NearNamedAccountRequestError('invalid')
}

export function routeNearNamedAccountMessage(
  message: Readonly<Record<string, unknown>> & { readonly type: string },
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
): boolean {
  if (!NEAR_NAMED_ACCOUNT_MESSAGES.has(message.type)) return false
  void Promise.resolve()
    .then(() => dispatch(message))
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.warn(
        '[NEAR named account] Request failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
      sendResponse({ error: publicError(error) })
    })
  return true
}

queueMicrotask(() => {
  void resumeNearNamedAccountClaims().catch(error => {
    console.warn(
      '[NEAR named account] Pending claim recovery failed:',
      error instanceof Error ? error.name : 'UnknownError'
    )
  })
})
