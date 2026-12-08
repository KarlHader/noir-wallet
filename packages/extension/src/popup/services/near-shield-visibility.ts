import { hidesNearShieldActions } from '@/core/chains/near/near-shared-shield'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  accountNetworksClient,
  type AccountNetworksView
} from '@/popup/services/account-networks-client'

const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

type ShieldVisibilityAccount = Pick<AccountNetworksView, 'networks'> &
  Partial<Pick<AccountNetworksView, 'walletId' | 'accountId' | 'walletCreatedAt'>>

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

function accountKey(account: ShieldVisibilityAccount): string | null {
  if (!account.walletId || !account.accountId) return null
  return `${account.walletId}:${account.accountId}`
}

/** Hides shared-key NEAR shield actions once the account catalog is loaded. */
export function accountHidesNearShieldActions(
  account: ShieldVisibilityAccount | null | undefined
): boolean {
  const key = account ? accountKey(account) : null
  if (!account || !key || !catalogCanBeRead()) return false
  try {
    const catalog = accountNetworksClient.readCachedCatalog(
      `${DEFAULT_NETWORK}:${account.walletId}:${account.accountId}`
    )
    if (!catalog) return false
    const accounts = catalog.accounts.map(item => {
      const implicit = implicitNearAddress(item)
      const itemKey = `${item.walletId}:${item.accountId}`
      return Object.freeze({
        key: itemKey,
        keyDomainKey: implicit ?? itemKey,
        nearOnly:
          item.networks.length > 0 &&
          item.networks.every(network => network.chain.family === 'near'),
        createdAt: item.walletCreatedAt ?? 0
      })
    })
    return hidesNearShieldActions(key, accounts)
  } catch {
    return false
  }
}
