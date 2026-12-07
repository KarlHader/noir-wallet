import {
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  type ExternalShieldDepositScope
} from '@/core/services/confidential-funding'
import { ConfidentialFundingApiError } from '@/services/confidential/confidential-funding-api'
import type { ConfidentialFundingCoordinator } from '@/background/confidential-funding-coordinator'

type BalanceErrorCode = 'authorization_required' | 'account_unavailable' | 'balance_unavailable'

function classifyBalanceReadError(error: unknown): BalanceErrorCode {
  if (error instanceof ConfidentialFundingApiError && error.status === 401)
    return 'authorization_required'
  if (error instanceof ConfidentialFundingApiError && error.status === 403)
    return 'account_unavailable'
  const message = error instanceof Error ? error.message : ''
  if (
    message === 'Confidential authorization is required' ||
    message === CONFIDENTIAL_SESSION_REQUIRED_ERROR
  )
    return 'authorization_required'
  if (/account|wallet|network changed|locked|unlock|credential/i.test(message))
    return 'account_unavailable'
  return 'balance_unavailable'
}

type BalanceRefresh = ReturnType<ConfidentialFundingCoordinator['refreshBalances']>
type BalanceContext = Readonly<{
  coordinator: ConfidentialFundingCoordinator
  isCurrentBalanceScope: (scope: ExternalShieldDepositScope) => Promise<boolean>
}>
type BalanceRequest = Readonly<{
  scope: ExternalShieldDepositScope
  authorize: boolean
  automatic?: boolean
}>

const automaticReads = new WeakMap<ConfidentialFundingCoordinator, Map<string, BalanceRefresh>>()
const balanceRetryDelays = [2_000, 4_000, 8_000] as const

function recoverConfidentialBalances(
  { coordinator, isCurrentBalanceScope }: BalanceContext,
  { scope, authorize }: BalanceRequest
): BalanceRefresh {
  const pending = automaticReads.get(coordinator) ?? new Map<string, BalanceRefresh>()
  automaticReads.set(coordinator, pending)
  const key = JSON.stringify([scope.network, scope.keyDomainId, scope.accountId, authorize])
  const existing = pending.get(key)
  if (existing) return existing
  const operation = (async () => {
    let retryIndex = 0
    let authorizeRead = authorize
    let retryExpiredSession = authorize
    for (;;) {
      if (!(await isCurrentBalanceScope(scope))) throw new Error('Active Wallet Account changed')
      try {
        return await coordinator.refreshBalances(scope, authorizeRead, true, false)
      } catch (error) {
        if (
          retryExpiredSession &&
          error instanceof ConfidentialFundingApiError &&
          error.status === 401
        ) {
          retryExpiredSession = false
          authorizeRead = true
          continue
        }
        authorizeRead = false
        const delay = balanceRetryDelays[retryIndex++]
        if (delay === undefined || classifyBalanceReadError(error) !== 'balance_unavailable')
          throw error
        await new Promise<void>(resolve => setTimeout(resolve, delay))
      }
    }
  })().finally(() => pending.delete(key))
  pending.set(key, operation)
  return operation
}

export async function refreshConfidentialBalanceSource(
  context: BalanceContext,
  request: BalanceRequest
) {
  try {
    return await (request.automatic
      ? recoverConfidentialBalances(context, request)
      : context.coordinator.refreshBalances(request.scope, request.authorize, true))
  } catch (error) {
    const cause = error instanceof Error ? error : new Error('Shield balance unavailable')
    throw Object.assign(cause, { balanceErrorCode: classifyBalanceReadError(error) })
  }
}
