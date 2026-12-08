import { accountCanCompleteIncognitoSetup } from '@/core/dapp/dapp-execution-mode'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import { accountHidesNearShieldActions } from '@/popup/services/near-shield-visibility'

type IncognitoCardAccount = Pick<
  AccountNetworksView,
  'accountIndex' | 'walletSource' | 'networks'
> &
  Partial<Pick<AccountNetworksView, 'walletId' | 'accountId' | 'walletCreatedAt'>>

/**
 * Home and asset detail share this gate. The setup record is account-scoped;
 * imported NEAR keys carry the account index because only index 0 can sign.
 */
export function canCompleteIncognitoSetup(
  account: IncognitoCardAccount | null | undefined
): boolean {
  if (!account || accountHidesNearShieldActions(account)) return false
  const walletSource =
    account.walletSource.kind === 'private-key'
      ? {
          kind: 'private-key' as const,
          chainFamily: account.walletSource.chainFamily
        }
      : { kind: account.walletSource.kind }
  return accountCanCompleteIncognitoSetup({
    accountIndex: account.accountIndex,
    walletSource,
    networks: account.networks.map(network => Object.freeze({ chainId: network.chain.id }))
  })
}
