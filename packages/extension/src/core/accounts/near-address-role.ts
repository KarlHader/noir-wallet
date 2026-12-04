import { parseNearAccountId } from '@/core/chains/near'

export type NearAddressRole = 'main' | 'incognito' | 'external'

/**
 * This account's own Main account ID and PEA implicit account.
 * Address-book labels and other accounts are not part of the identity.
 */
export interface NearAccountAddressIdentity {
  readonly mainAccountId: string
  readonly peaImplicitAccountId?: string | null
}

function canonicalNearAccountId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const accountId = parseNearAccountId(value)
    return accountId === value ? accountId : null
  } catch {
    return null
  }
}

function implicitAccountId(value: unknown): string | null {
  const accountId = canonicalNearAccountId(value)
  return accountId !== null && /^[0-9a-f]{64}$/.test(accountId) ? accountId : null
}

/**
 * Recognizes only this account's Main account ID and its own PEA implicit account.
 * A label, an external address, or another account does not establish a role.
 */
export function resolveNearAddressRole(
  address: string,
  account?: NearAccountAddressIdentity | null
): NearAddressRole {
  const recipient = canonicalNearAccountId(address)
  if (recipient === null || account == null || typeof account !== 'object') return 'external'
  const main = canonicalNearAccountId(account.mainAccountId)
  const pea = implicitAccountId(account.peaImplicitAccountId)
  if (pea !== null && pea !== main && recipient === pea) return 'incognito'
  if (main !== null && recipient === main) return 'main'
  return 'external'
}

export function isCurrentAccountNearIncognitoAddress(
  address: string,
  account?: NearAccountAddressIdentity | null
): boolean {
  return resolveNearAddressRole(address, account) === 'incognito'
}

export type NearDirectoryAddressRole = 'public' | 'incognito' | 'external'

/** Local account directory entry. Chain identity may be nested or flat. */
export interface NearDirectoryAccount {
  readonly networks: readonly {
    readonly chain?: { readonly id: string }
    readonly chainId?: string
    readonly addresses: readonly { readonly value: string }[]
    readonly privateExecutionAddress?: string
  }[]
}

/**
 * Classifies an address from every local NEAR account on one chain.
 * A PEA match wins over a Main account ID. This does not change the
 * sender-local identity used by resolveNearAddressRole.
 */
export function resolveNearDirectoryAddressRole(
  address: string,
  chainId: string,
  accounts: readonly NearDirectoryAccount[] = []
): NearDirectoryAddressRole {
  const recipient = canonicalNearAccountId(address)
  if (recipient === null) return 'external'
  const networks = accounts.flatMap(account =>
    account.networks.filter(network => (network.chain?.id ?? network.chainId) === chainId)
  )
  if (networks.some(network => implicitAccountId(network.privateExecutionAddress) === recipient)) {
    return 'incognito'
  }
  return networks.some(network =>
    network.addresses.some(candidate => canonicalNearAccountId(candidate.value) === recipient)
  )
    ? 'public'
    : 'external'
}

/** Canonical PEA account IDs stored for one NEAR chain. */
export function collectNearDirectoryIncognitoAccountIds(
  chainId: string,
  accounts: readonly NearDirectoryAccount[] = []
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const account of accounts) {
    for (const network of account.networks) {
      if ((network.chain?.id ?? network.chainId) !== chainId) continue
      const pea = implicitAccountId(network.privateExecutionAddress)
      if (pea !== null) ids.add(pea)
    }
  }
  return ids
}
