import {
  validateNamedAccountId,
  type NearNamedAccountNetwork
} from '@/core/chains/near/named-account'

export type NearNamedAccountClaimPhase = 'unsent' | 'submitted'

export interface NearNamedAccountClaimObservation {
  readonly account: 'missing' | 'present' | 'unknown'
  readonly access?: 'missing' | 'limited' | 'full-access'
}

export type NearNamedAccountClaimDecision = 'submit' | 'finish' | 'wait' | 'fail'

/** Relayer has not accepted the claim. Past this age the unsent record is dropped. */
export const NEAR_NAMED_ACCOUNT_UNSENT_TTL_MS = 90_000

export const NEAR_NAMED_ACCOUNT_POLL_INTERVAL_MS = 2_000
export const NEAR_NAMED_ACCOUNT_MAX_POLLS = 60

/** Submitted claims whose account is still missing fail only after the active poll window. */
export const NEAR_NAMED_ACCOUNT_SUBMITTED_POLL_BUDGET_MS =
  NEAR_NAMED_ACCOUNT_MAX_POLLS * NEAR_NAMED_ACCOUNT_POLL_INTERVAL_MS

export type NearNamedAccountClaimStatus =
  | { readonly status: 'pending'; readonly accountId: string }
  | { readonly status: 'created'; readonly accountId: string }
  | { readonly status: 'idle' }

/**
 * A stored claim is pending, using the claim's target name.
 * With no claim, a current identity that already validates as a named account is created.
 * Anything else is idle.
 */
export function describeNearNamedAccountClaim(input: {
  readonly network: NearNamedAccountNetwork
  readonly claimNamedAccountId?: string | null
  readonly currentIdentity?: string | null
}): NearNamedAccountClaimStatus {
  if (typeof input.claimNamedAccountId === 'string' && input.claimNamedAccountId.length > 0) {
    return { status: 'pending', accountId: input.claimNamedAccountId }
  }
  if (
    typeof input.currentIdentity === 'string' &&
    validateNamedAccountId(input.currentIdentity, input.network) === 'ok'
  ) {
    return { status: 'created', accountId: input.currentIdentity }
  }
  return { status: 'idle' }
}

/**
 * Recovery never submits an unsent claim.
 * Full access finishes. A present account without that key fails.
 * Submitted plus an unknown chain read waits through both the 90s TTL and the poll budget.
 * Submitted plus a missing account fails once the poll budget has elapsed.
 * Unsent fails once its own 90s deadline has elapsed.
 */
export function decidePendingNearNamedAccountClaim(input: {
  readonly phase: NearNamedAccountClaimPhase
  readonly observation: NearNamedAccountClaimObservation
  readonly recover: boolean
  readonly ageMs: number
}): NearNamedAccountClaimDecision {
  const unsentExpired = input.ageMs >= NEAR_NAMED_ACCOUNT_UNSENT_TTL_MS
  const pollBudgetElapsed = input.ageMs >= NEAR_NAMED_ACCOUNT_SUBMITTED_POLL_BUDGET_MS
  if (input.observation.account === 'present') {
    return input.observation.access === 'full-access' ? 'finish' : 'fail'
  }
  if (input.phase === 'submitted' && input.observation.account === 'unknown') return 'wait'
  if (input.recover) {
    if (input.phase === 'unsent' || pollBudgetElapsed) return 'fail'
    return 'wait'
  }
  if (input.phase === 'submitted') return pollBudgetElapsed ? 'fail' : 'wait'
  if (input.observation.account === 'unknown') return unsentExpired ? 'fail' : 'wait'
  if (unsentExpired) return 'fail'
  return 'submit'
}
