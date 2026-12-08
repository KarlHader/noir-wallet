export interface NearShieldAccountRef {
  readonly key: string
  readonly keyDomainKey: string
  readonly nearOnly: boolean
  readonly createdAt: number
}

/**
 * Additional NEAR-only accounts that share a key domain hide Incognito, Shield,
 * and Deposit/Withdraw. The earliest account in that domain keeps them.
 * A domain with one account keeps them too.
 */
export function hidesNearShieldActions(
  accountKey: string,
  accounts: readonly NearShieldAccountRef[]
): boolean {
  const current = accounts.find(account => account.key === accountKey)
  if (!current?.nearOnly || current.keyDomainKey.length === 0) return false
  const domain = accounts.filter(account => account.keyDomainKey === current.keyDomainKey)
  if (domain.length < 2) return false
  const first = domain.reduce((earliest, account) => {
    if (account.createdAt < earliest.createdAt) return account
    if (account.createdAt === earliest.createdAt && account.key < earliest.key) return account
    return earliest
  })
  return first.key !== current.key
}
