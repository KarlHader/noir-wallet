export interface NearShieldAccountRef {
  readonly key: string
  readonly keyDomainKey: string
  readonly nearOnly: boolean
  readonly createdAt: number
  /** Mnemonic wallets share one EVM Shield account and one NEAR PEA. */
  readonly sharesMnemonicPea: boolean
  /** Bound NEAR identity is the implicit account, which stays fully enabled. */
  readonly implicitIdentity: boolean
}

function isSharedPeaCandidate(account: NearShieldAccountRef): boolean {
  return (
    account.sharesMnemonicPea &&
    account.nearOnly &&
    !account.implicitIdentity &&
    account.keyDomainKey.length > 0
  )
}

function earliestAccount(accounts: readonly NearShieldAccountRef[]): NearShieldAccountRef {
  return accounts.reduce((earliest, account) => {
    if (account.createdAt < earliest.createdAt) return account
    if (account.createdAt === earliest.createdAt && account.key < earliest.key) return account
    return earliest
  })
}

/**
 * Hides Shield, Incognito, and other shared-PEA entries on a later named
 * NEAR-only mnemonic wallet. Imported NEAR keys and Ledger accounts sign in
 * with their own NEP-413 account, so they stay available. A missing catalog
 * hides a candidate instead of allowing it before siblings are known.
 */
export function hidesNearShieldActions(
  current: NearShieldAccountRef,
  catalog: readonly NearShieldAccountRef[] | null
): boolean {
  if (!isSharedPeaCandidate(current)) return false
  if (catalog === null) return true
  const domain = catalog.filter(
    account => account.sharesMnemonicPea && account.keyDomainKey === current.keyDomainKey
  )
  const known = domain.some(account => account.key === current.key) ? domain : [...domain, current]
  if (known.length < 2) return false
  return earliestAccount(known).key !== current.key
}
