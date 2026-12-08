export type NearAccountKind = 'named' | 'implicit'

export interface NearAccountCandidate {
  readonly accountId: string
  readonly kind: NearAccountKind
  readonly balanceRaw: string
}

export interface NearAccountSelection {
  readonly accountIds: readonly string[]
  readonly createNamed: boolean
}

export type NearAccountSelectionValidation =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason: 'empty_selection' | 'create_named_with_named_account'
    }

export interface ManualNamedAccountSelection {
  readonly candidates: readonly NearAccountCandidate[]
  readonly selection: NearAccountSelection
  readonly showCreateNamed: boolean
}

const YOCTO_BALANCE = /^(0|[1-9][0-9]*)$/

function yoctoBalance(value: string): bigint | null {
  if (typeof value !== 'string' || !YOCTO_BALANCE.test(value)) return null
  return BigInt(value)
}

/** Yocto balances exceed Number.MAX_SAFE_INTEGER, so ordering uses BigInt. */
function compareBalanceDescending(left: string, right: string): number {
  const leftBalance = yoctoBalance(left)
  const rightBalance = yoctoBalance(right)
  if (leftBalance === null && rightBalance === null) return 0
  if (leftBalance === null) return 1
  if (rightBalance === null) return -1
  if (leftBalance === rightBalance) return 0
  return leftBalance > rightBalance ? -1 : 1
}

function assertKind(candidate: NearAccountCandidate): void {
  if (candidate.kind !== 'named' && candidate.kind !== 'implicit') {
    throw new Error('NEAR account kind is invalid')
  }
}

/** Named accounts by balance descending, then implicit accounts in input order. */
export function sortNearAccountCandidates(
  candidates: readonly NearAccountCandidate[]
): NearAccountCandidate[] {
  const named: NearAccountCandidate[] = []
  const implicit: NearAccountCandidate[] = []
  for (const candidate of candidates) {
    assertKind(candidate)
    if (candidate.kind === 'named') named.push(candidate)
    else implicit.push(candidate)
  }
  named.sort((left, right) => compareBalanceDescending(left.balanceRaw, right.balanceRaw))
  return [...named, ...implicit]
}

/** The create row is offered only when creation is allowed and no named account is present. */
export function showCreateNamedRow(
  candidates: readonly NearAccountCandidate[],
  allowCreateNamed: boolean
): boolean {
  return allowCreateNamed && !candidates.some(candidate => candidate.kind === 'named')
}

/**
 * Selects the highest-balance named account when one exists.
 * With no named account, software creation selects the create row and leaves implicit accounts unselected.
 * Hardware, which cannot create a name, selects the implicit account instead.
 */
export function defaultNearAccountSelection(
  candidates: readonly NearAccountCandidate[],
  allowCreateNamed: boolean
): NearAccountSelection {
  const ordered = sortNearAccountCandidates(candidates)
  const named = ordered.find(candidate => candidate.kind === 'named')
  if (named) return { accountIds: [named.accountId], createNamed: false }
  if (allowCreateNamed) return { accountIds: [], createNamed: true }
  const implicit = ordered.find(candidate => candidate.kind === 'implicit')
  if (implicit) return { accountIds: [implicit.accountId], createNamed: false }
  return { accountIds: [], createNamed: false }
}

/**
 * Selects a named account the user typed in. That account is now a named candidate,
 * so the create row is hidden and createNamed is cleared.
 */
export function selectManualNamedAccount(
  candidates: readonly NearAccountCandidate[],
  added: NearAccountCandidate,
  allowCreateNamed: boolean
): ManualNamedAccountSelection {
  if (added.kind !== 'named') {
    throw new Error('Manual NEAR account selection requires a named account')
  }
  const nextCandidates = sortNearAccountCandidates([
    ...candidates.filter(candidate => candidate.accountId !== added.accountId),
    added
  ])
  return {
    candidates: nextCandidates,
    selection: { accountIds: [added.accountId], createNamed: false },
    showCreateNamed: showCreateNamedRow(nextCandidates, allowCreateNamed)
  }
}

/** Rejects an empty choice, and rejects createNamed once any named candidate exists. */
export function validateSelection(
  selection: NearAccountSelection,
  candidates: readonly NearAccountCandidate[]
): NearAccountSelectionValidation {
  if (selection.createNamed && candidates.some(candidate => candidate.kind === 'named')) {
    return { ok: false, reason: 'create_named_with_named_account' }
  }
  if (!selection.createNamed && selection.accountIds.length === 0) {
    return { ok: false, reason: 'empty_selection' }
  }
  return { ok: true }
}
