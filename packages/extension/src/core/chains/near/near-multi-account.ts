import { parseNearAccountId } from './identifiers'

export interface NearMultiAccountSelection {
  readonly accountIds: readonly string[]
  readonly createNamed: boolean
}

export interface NearMultiAccountPlan {
  /** Null means wallet 1 stays the implicit account until a name claim binds it. */
  readonly primaryAccountId: string | null
  readonly immediateAdditionalAccountIds: readonly string[]
  readonly deferredImplicitAccountId: string | null
}

export function assertNearMultiAccountSelection(
  selection: NearMultiAccountSelection
): readonly string[] {
  if (
    selection == null ||
    (selection.createNamed !== true && selection.createNamed !== false) ||
    !Array.isArray(selection.accountIds)
  ) {
    throw new Error('Invalid NEAR account selection')
  }
  const accountIds = selection.accountIds.map(accountId =>
    parseNearAccountId(accountId, 'NEAR account ID')
  )
  if (new Set(accountIds).size !== accountIds.length) {
    throw new Error('NEAR account selection contains a duplicate account')
  }
  if (!selection.createNamed && accountIds.length === 0) {
    throw new Error('Select a NEAR account')
  }
  return Object.freeze(accountIds)
}

/**
 * Wallet 1 is the implicit account when a name will be claimed.
 * Otherwise it is the first selected account.
 * The implicit NEAR-only wallet is deferred only when both that account and a new name are selected.
 */
export function planNearMultiAccountImport(
  selection: NearMultiAccountSelection,
  implicitAccountId: string
): NearMultiAccountPlan {
  const accountIds = assertNearMultiAccountSelection(selection)
  const implicit = parseNearAccountId(implicitAccountId, 'NEAR implicit account')
  if (selection.createNamed) {
    return Object.freeze({
      primaryAccountId: null,
      immediateAdditionalAccountIds: Object.freeze(accountIds.filter(id => id !== implicit)),
      deferredImplicitAccountId: accountIds.includes(implicit) ? implicit : null
    })
  }
  const primaryAccountId = accountIds[0]
  if (primaryAccountId === undefined) throw new Error('Select a NEAR account')
  return Object.freeze({
    primaryAccountId,
    immediateAdditionalAccountIds: Object.freeze(accountIds.slice(1)),
    deferredImplicitAccountId: null
  })
}

/**
 * Import uses a stored NEAR selection only when NEAR is one of the chosen families
 * and the choice is not the empty implicit fallback.
 */
export function nearImportSelectionForFamilies(
  families: readonly string[] | null | undefined,
  selection: NearMultiAccountSelection
): NearMultiAccountSelection | null {
  if (!families?.includes('near')) return null
  if (selection.createNamed !== true && selection.accountIds.length === 0) return null
  if (selection.createNamed !== true && selection.createNamed !== false) return null
  return Object.freeze({
    accountIds: Object.freeze([...selection.accountIds]),
    createNamed: selection.createNamed === true
  })
}

/**
 * Hardware wallet 1 keeps the historical public-root hash.
 * Every later selected account is a separate NEAR wallet.
 */
export function planHardwareNearWallets(accountIds: readonly string[]): {
  readonly primaryAccountId: string
  readonly additionalAccountIds: readonly string[]
} {
  if (!Array.isArray(accountIds) || accountIds.length === 0) {
    throw new Error('Select a NEAR account')
  }
  const ids = accountIds.map(accountId => parseNearAccountId(accountId, 'NEAR account ID'))
  if (new Set(ids).size !== ids.length) {
    throw new Error('NEAR account selection contains a duplicate account')
  }
  const primaryAccountId = ids[0]
  if (primaryAccountId === undefined) throw new Error('Select a NEAR account')
  return Object.freeze({
    primaryAccountId,
    additionalAccountIds: Object.freeze(ids.slice(1))
  })
}

/** Same claim-page state ConfirmPhrase writes after a wallet is stored. */
export function nearNamedAccountRouteState(input: {
  readonly flowMode: 'onboarding' | 'addWallet'
  readonly walletId?: string | null
  readonly accountId?: string | null
}): {
  readonly done: 'home' | 'congratulations'
  readonly walletId?: string
  readonly accountId?: string
} {
  return Object.freeze({
    done: input.flowMode === 'addWallet' ? 'home' : 'congratulations',
    ...(input.walletId && input.accountId
      ? { walletId: input.walletId, accountId: input.accountId }
      : {})
  })
}

const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

export function softwareNearAccountId(
  accounts: readonly { readonly derivationIndex: number; readonly nearAccountId?: string }[]
): string | undefined {
  const account = accounts.find(item => item.derivationIndex === 0) ?? accounts[0]
  return account?.nearAccountId
}

export interface SoftwareNearWallet1Lookup {
  readonly nearAccountId?: string
  readonly nearImplicitIdentityOnly: boolean
}

/**
 * Wallet 1 is the first selected account.
 * createNamed reuses a wallet only when its stored identity is still implicit.
 */
export function softwareNearWallet1Lookup(
  selection: NearMultiAccountSelection
): SoftwareNearWallet1Lookup {
  const accountIds = assertNearMultiAccountSelection(selection)
  if (selection.createNamed) return Object.freeze({ nearImplicitIdentityOnly: true })
  const nearAccountId = accountIds[0]
  if (nearAccountId === undefined) throw new Error('Select a NEAR account')
  return Object.freeze({ nearAccountId, nearImplicitIdentityOnly: false })
}

/**
 * Same secret reuses a wallet. A requested NEAR account id also has to match.
 * Omitting the id keeps the previous seed-only match.
 * implicitIdentityOnly matches only an unset identity or a 64-hex implicit account.
 */
export function nearImportDedupMatches(input: {
  readonly secretsMatch: boolean
  readonly existingNearAccountId?: string
  readonly requestedNearAccountId?: string
  readonly implicitIdentityOnly?: boolean
}): boolean {
  if (!input.secretsMatch) return false
  if (input.implicitIdentityOnly === true) {
    return (
      input.existingNearAccountId === undefined ||
      IMPLICIT_NEAR_ACCOUNT_ID.test(input.existingNearAccountId)
    )
  }
  if (input.requestedNearAccountId === undefined) return true
  return input.existingNearAccountId === input.requestedNearAccountId
}

/**
 * A stored account id is not replaced by a different one.
 * Claiming a name may move an implicit account onto that new name.
 */
export function canBindSoftwareNearAccount(input: {
  readonly existingNearAccountId?: string
  readonly requestedNearAccountId: string
  readonly allowImplicitClaim?: boolean
}): boolean {
  if (
    input.existingNearAccountId === undefined ||
    input.existingNearAccountId === input.requestedNearAccountId
  ) {
    return true
  }
  return (
    input.allowImplicitClaim === true && IMPLICIT_NEAR_ACCOUNT_ID.test(input.existingNearAccountId)
  )
}

/**
 * Implicit wallets omit the id so the private-key hash stays the legacy preimage.
 * A second implicit wallet, opened after the name claim, must include the id
 * so it does not collide with that legacy wallet.
 */
export function privateKeyIdentityAccountId(input: {
  readonly accountId: string
  readonly implicitAccountId: string
  readonly separateImplicitWallet: boolean
}): string | undefined {
  if (input.accountId !== input.implicitAccountId) return input.accountId
  return input.separateImplicitWallet ? input.implicitAccountId : undefined
}

export interface PrivateKeyNearIdentityDomain {
  readonly keyDomainId: string
  readonly identityValue?: string
  readonly implicitAddress: string
}

/**
 * A name claim keeps the original key domain id and replaces the implicit identity.
 * Reimporting that name reuses the domain. Reimporting without an account id does not.
 */
export function resolvePrivateKeyNearKeyDomainId(input: {
  readonly domains: readonly PrivateKeyNearIdentityDomain[]
  readonly requestedAccountId?: string
  readonly implicitAccountId: string
  readonly legacyKeyDomainId: string
  readonly scopedKeyDomainId: string
}): string {
  if (input.requestedAccountId !== undefined) {
    const named = input.domains.find(
      domain =>
        domain.implicitAddress === input.implicitAccountId &&
        domain.identityValue === input.requestedAccountId
    )
    return named?.keyDomainId ?? input.scopedKeyDomainId
  }

  const legacy = input.domains.find(domain => domain.keyDomainId === input.legacyKeyDomainId)
  if (
    legacy === undefined ||
    (legacy.implicitAddress === input.implicitAccountId &&
      (legacy.identityValue === undefined ||
        legacy.identityValue.length === 0 ||
        legacy.identityValue === input.implicitAccountId))
  ) {
    return input.legacyKeyDomainId
  }

  const companion = input.domains.find(
    domain =>
      domain.implicitAddress === input.implicitAccountId &&
      domain.identityValue === input.implicitAccountId
  )
  return companion?.keyDomainId ?? input.scopedKeyDomainId
}
