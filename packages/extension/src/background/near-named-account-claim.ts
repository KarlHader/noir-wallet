export type NearNamedAccountClaimPhase = 'unsent' | 'submitted'

export interface NearNamedAccountClaimObservation {
  readonly account: 'missing' | 'present' | 'unknown'
  readonly access?: 'missing' | 'limited' | 'full-access'
}

export type NearNamedAccountClaimDecision = 'submit' | 'finish' | 'wait' | 'fail'

/**
 * Restart recovery never submits. A full-access key finishes the claim.
 * An account that exists without that key fails. A missing account is polled
 * only after a submit was recorded, and only until the claim expires.
 */
export function decidePendingNearNamedAccountClaim(input: {
  readonly phase: NearNamedAccountClaimPhase
  readonly observation: NearNamedAccountClaimObservation
  readonly recover: boolean
  readonly expired: boolean
}): NearNamedAccountClaimDecision {
  if (input.observation.account === 'present') {
    return input.observation.access === 'full-access' ? 'finish' : 'fail'
  }
  if (input.recover) {
    if (input.phase === 'unsent' || input.expired) return 'fail'
    return 'wait'
  }
  if (input.phase === 'submitted') return input.expired ? 'fail' : 'wait'
  if (input.observation.account === 'unknown') return input.expired ? 'fail' : 'wait'
  if (input.expired) return 'fail'
  return 'submit'
}
