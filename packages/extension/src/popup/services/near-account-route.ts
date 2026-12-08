import { nearNamedAccountRouteState } from '@/core/chains/near/near-multi-account'
import { useWalletStore } from '@/store/wallet-store'

/** Claim-page state for the wallet that is current after import. */
export function currentNearNamedAccountRouteState(flowMode: 'onboarding' | 'addWallet') {
  const wallet = useWalletStore.getState()
  return nearNamedAccountRouteState({
    flowMode,
    walletId: wallet.currentWalletId,
    accountId: wallet.currentAccountId
  })
}
