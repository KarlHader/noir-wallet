import {
  hidesNearShieldActions,
  type NearShieldAccountRef
} from '@/core/chains/near/near-shared-shield'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  accountNetworksClient,
  type AccountNetworksView
} from '@/popup/services/account-networks-client'

const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

type ShieldVisibilityAccount = Pick<AccountNetworksView, 'networks'> &
  Partial<Pick<AccountNetworksView, 'walletId' | 'accountId' | 'walletCreatedAt' | 'walletSource'>>

function catalogCanBeRead(): boolean {
  return (
    typeof chrome !== 'undefined' && typeof chrome.runtime?.onMessage?.addListener === 'function'
  )
}

function implicitNearAddress(account: ShieldVisibilityAccount): string | null {
  for (const network of account.networks) {
    if (network.chain.family !== 'near') continue
    for (const address of network.addresses) {
      if (IMPLICIT_NEAR_ACCOUNT_ID.test(address.value)) return address.value
    }
  }
  return null
}

function preferredNearIdentity(account: ShieldVisibilityAccount): string | null {
  for (const network of account.networks) {
    if (network.chain.family !== 'near') continue
    const preferred = network.addresses.find(address => address.preferredForReceive)
    if (preferred && preferred.value.length > 0) return preferred.value
  }
  return null
}

function accountKey(account: ShieldVisibilityAccount): string | null {
  if (!account.walletId || !account.accountId) return null
  return `${account.walletId}:${account.accountId}`
}

function shieldAccountRef(
  account: ShieldVisibilityAccount & { readonly key: string }
): NearShieldAccountRef {
  const implicit = implicitNearAddress(account)
  const preferred = preferredNearIdentity(account)
  return Object.freeze({
    key: account.key,
    keyDomainKey: implicit ?? account.key,
    nearOnly:
      account.networks.length > 0 &&
      account.networks.every(network => network.chain.family === 'near'),
    createdAt: account.walletCreatedAt ?? 0,
    sharesMnemonicPea: account.walletSource?.kind === 'software',
    implicitIdentity: preferred !== null && IMPLICIT_NEAR_ACCOUNT_ID.test(preferred)
  })
}

/** Hides shared mnemonic PEA actions. A missing catalog does not allow a candidate. */
export function accountHidesNearShieldActions(
  account: ShieldVisibilityAccount | null | undefined
): boolean {
  const key = account ? accountKey(account) : null
  if (!account || !key || !catalogCanBeRead()) return false
  const current = shieldAccountRef({ ...account, key })
  try {
    const catalog = accountNetworksClient.readCachedCatalog(
      `${DEFAULT_NETWORK}:${account.walletId}:${account.accountId}`
    )
    if (!catalog) return hidesNearShieldActions(current, null)
    const accounts = catalog.accounts.map(item =>
      shieldAccountRef({ ...item, key: `${item.walletId}:${item.accountId}` })
    )
    const listed = accounts.find(item => item.key === key) ?? current
    return hidesNearShieldActions(listed, accounts)
  } catch {
    return hidesNearShieldActions(current, null)
  }
}
