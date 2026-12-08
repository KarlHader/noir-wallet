import {
  getZcashChainId,
  type ChainDefinition,
  type TransactionAction
} from '@/core/chains/registry'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { KeySource, Network } from '@/types/wallet'
import type { AccountNetworksView } from './account-networks-client'
import { getShieldTransferChainIds } from './shield-transfer'
import { canAuthorizeNearConfidentialShield } from './shield-login'
import { accountHidesNearShieldActions } from './near-shield-visibility'
import type { ShieldProvider } from './asset-domains'
import { shieldSwapZecSourceParam, type ShieldSwapZecSourceKind } from './shield-swap-zec-sources'

export const SHIELD_ACTIONS = [
  { action: 'send', label: 'Send' },
  { action: 'receive', label: 'Receive' },
  { action: 'swap', label: 'Swap' }
] as const

type ShieldAction = (typeof SHIELD_ACTIONS)[number]['action']

export function buildShieldActionPath(
  action: ShieldAction,
  options: {
    readonly provider?: ShieldProvider
    readonly assetId?: string | null
    readonly account?: { readonly walletId: string; readonly accountId: string } | null
    readonly originPath?: string
    readonly shieldZecSource?: ShieldSwapZecSourceKind
  } = {}
): string {
  const { provider, assetId, account, originPath, shieldZecSource } = options
  const query = new URLSearchParams()
  if (provider) query.set('provider', provider)
  if (assetId) query.set(action === 'swap' ? 'source' : 'assetId', assetId)
  if (account) {
    query.set(action === 'receive' ? 'walletId' : 'sourceWalletId', account.walletId)
    query.set(action === 'receive' ? 'accountId' : 'sourceAccountId', account.accountId)
  }
  if (action === 'receive') {
    query.set('mode', 'shield')
    return `/receive?${query}`
  }
  if (action === 'send') {
    query.set('sourceMode', 'shield')
    if (originPath) query.set('originPath', originPath)
    return `/send?${query}`
  }
  query.set('balanceDomain', 'shield')
  const zecSource = shieldZecSource ?? (provider === 'zcash-shield' ? 'native-shielded' : null)
  if (zecSource) query.set('shieldZecSource', shieldSwapZecSourceParam(zecSource))
  return `/swap?${query}`
}

export function canSignChainAction(chain: ChainDefinition | undefined, action: TransactionAction) {
  return (
    chain?.capabilities.signing.status === 'available' &&
    chain.capabilities.transaction.status === 'available' &&
    chain.capabilities.transaction.actions.includes(action)
  )
}

export function selectNativeZcashActions(
  chain: ChainDefinition | undefined,
  keySource?: KeySource
) {
  const canSignTransfer = canSignChainAction(chain, 'native-transfer')
  const canSpendTransparent = !getFundingSourceUnavailableReason(keySource, 'transparent')
  return {
    canSendPublic: canSignTransfer && canSpendTransparent,
    canSendShield: canSignTransfer && !getFundingSourceUnavailableReason(keySource, 'shielded'),
    canReceive: chain?.capabilities.address.status === 'available',
    canShield: canSpendTransparent && canSignChainAction(chain, 'shield')
  }
}

export function selectHomeActions(account: AccountNetworksView | null, network: Network) {
  const mainnet = network === 'mainnet'
  const hideSharedNearShield = accountHidesNearShieldActions(account)
  const canManageNear =
    !hideSharedNearShield &&
    (getShieldTransferChainIds(account, mainnet).length > 0 ||
      canAuthorizeNearConfidentialShield(account, mainnet))
  const chains = account?.networks.map(({ chain }) => chain) ?? []
  const zcash = chains.find(chain => chain.id === getZcashChainId(network))
  const otherPublicChains = chains.filter(
    chain =>
      chain.network.kind === network &&
      (chain.family === 'evm' || chain.family === 'bitcoin' || chain.family === 'near')
  )
  const vendor =
    account?.walletSource.kind === 'hardware' ? account.walletSource.hardware.vendor : undefined
  const nativeZcash = selectNativeZcashActions(
    zcash,
    isZcashHardwareKeySource(vendor) ? vendor : undefined
  )
  const canSendPublic =
    nativeZcash.canSendPublic ||
    otherPublicChains.some(chain => canSignChainAction(chain, 'native-transfer'))
  const providersFor = (action: ShieldAction): readonly ShieldProvider[] => {
    const zcashAvailable =
      (action === 'send' && nativeZcash.canSendShield) ||
      (action === 'receive' && nativeZcash.canReceive)
    return [
      ...(canManageNear ? (['near-confidential'] as const) : []),
      ...(zcashAvailable ? (['zcash-shield'] as const) : [])
    ]
  }
  return {
    canManageNear,
    canSendPublic,
    canReceivePublic:
      nativeZcash.canReceive ||
      otherPublicChains.some(chain => chain.capabilities.address.status === 'available'),
    canShield: canManageNear || nativeZcash.canShield,
    canUnshield: canManageNear || nativeZcash.canSendShield,
    sendFromNativeShield: nativeZcash.canSendShield && !canSendPublic,
    providersFor
  }
}
