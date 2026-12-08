import { resolveShieldLoginKind, type ShieldLoginKind } from '@/core/accounts/confidential-identity'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import type { AccountNetworksView } from './account-networks-client'
import { getShieldTransferChainIds } from './shield-transfer'
import { accountHidesNearShieldActions } from './near-shield-visibility'

export function accountShieldLoginKind(
  account: AccountNetworksView | null | undefined
): ShieldLoginKind {
  if (!account) return 'unavailable'
  return resolveShieldLoginKind({
    walletSource: account.walletSource,
    accountIndex: account.accountIndex
  })
}

function hasPreferredNearMainnetAddress(account: AccountNetworksView): boolean {
  return account.networks.some(
    network =>
      network.chain.family === 'near' &&
      network.chain.id === NEAR_MAINNET_CHAIN_ID &&
      network.addresses.some(address => address.preferredForReceive && address.value.length > 0)
  )
}

/**
 * Whether this account can connect NEAR Confidential Shield.
 * Mnemonic and imported EVM keys, plus EVM-only hardware, use the EVM chain
 * check. An imported NEAR key and a Ledger with NEAR use the NEAR address.
 */
export function canAuthorizeNearConfidentialShield(
  account: AccountNetworksView | null | undefined,
  mainnet: boolean
): boolean {
  if (!mainnet || !account || accountHidesNearShieldActions(account)) return false
  const kind = accountShieldLoginKind(account)
  if (kind === 'near' || kind === 'near-ledger') return hasPreferredNearMainnetAddress(account)
  if (kind === 'evm') return getShieldTransferChainIds(account, true).length > 0
  return false
}
