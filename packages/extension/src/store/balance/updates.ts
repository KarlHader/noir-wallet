import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { Network } from '@/types'

export type BalanceChannel = 'portfolio' | 'bitcoin' | 'zcash' | 'confidential'

export function isBalanceChannel(value: unknown): value is BalanceChannel {
  return (
    value === 'portfolio' || value === 'bitcoin' || value === 'zcash' || value === 'confidential'
  )
}

let revision = 0

export function notifyBalanceChanged(
  scope: { readonly keyDomainId: string; readonly accountId: string; readonly network?: Network },
  channel: BalanceChannel = 'portfolio'
): Promise<void> {
  return chrome.runtime
    .sendMessage({
      type: 'PORTFOLIO_UPDATED',
      walletId: scope.keyDomainId,
      accountId: scope.accountId,
      network: scope.network ?? DEFAULT_NETWORK,
      channel,
      epoch: performance.timeOrigin,
      revision: ++revision
    })
    .catch(() => {})
}
