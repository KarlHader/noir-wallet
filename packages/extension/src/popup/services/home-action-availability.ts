import { supportsNearPrivateExecution } from '@/core/chains/near'
import type { NearPrivateExecutionWalletSource } from '@/core/chains/near/execution-capability'
import { getNearMoveChainIds } from '@/core/chains/near/near-incognito-move'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import { nearPrivateSwapExecutionAvailable } from '@/popup/services/near-quote-asset-execution'
import { getPrivateTransferChainIds } from '@/popup/services/private-balance-transfer'
import { accountHidesNearShieldActions } from '@/popup/services/near-shield-visibility'

const PUBLIC_SWAP_FAMILIES = new Set(['zcash', 'evm', 'bitcoin'])

export interface HomeActionAvailability {
  readonly canDepositWithdraw: boolean
  readonly canDepositWithdrawNear: boolean
  readonly canSwapPublic: boolean
  readonly canSwapPrivate: boolean
}

function nearExecutionSource(account: AccountNetworksView): NearPrivateExecutionWalletSource {
  if (account.walletSource.kind === 'private-key') {
    return {
      kind: 'private-key',
      chainFamily: account.walletSource.chainFamily,
      accountIndex: account.accountIndex
    }
  }
  return { kind: account.walletSource.kind }
}

function canEnterNearPublicSwap(account: AccountNetworksView): boolean {
  if (!account.networks.some(network => network.chain.family === 'near')) return false
  const source = account.walletSource
  if (source.kind === 'private-key') {
    return source.chainFamily === 'near' && account.accountIndex === 0
  }
  return source.kind === 'software' || source.kind === 'hardware'
}

/**
 * Incognito NEAR actions need a signing key and a separate privacy address.
 * Hardware wallets can open Public Swap and cannot open those Incognito actions.
 */
export function resolveHomeActionAvailability(input: {
  readonly account: AccountNetworksView | null
  readonly mainnet: boolean
  readonly evmOperationsEnabled: boolean
  readonly enabledFlags: readonly string[]
}): HomeActionAvailability {
  const { account } = input
  if (!account) {
    return {
      canDepositWithdraw: false,
      canDepositWithdrawNear: false,
      canSwapPublic: false,
      canSwapPrivate: false
    }
  }
  const canMoveEvm =
    input.evmOperationsEnabled && getPrivateTransferChainIds(account, input.mainnet).length > 0
  const nearSource = nearExecutionSource(account)
  const nearNetwork = account.networks.find(network => network.chain.family === 'near')
  const nearPrivateSwap = nearPrivateSwapExecutionAvailable({
    enabledFlags: input.enabledFlags,
    walletSource: nearSource,
    privateExecutionAddress: nearNetwork?.privateExecutionAddress,
    mainAddresses: nearNetwork?.addresses.map(address => address.value)
  })
  const canMoveNear =
    supportsNearPrivateExecution(nearSource) &&
    getNearMoveChainIds({
      account,
      mainnet: input.mainnet,
      enabledFlags: input.enabledFlags
    }).length > 0 &&
    nearPrivateSwap
  const canSwapPublic =
    account.networks.some(network => PUBLIC_SWAP_FAMILIES.has(network.chain.family)) ||
    canEnterNearPublicSwap(account)
  const hideSharedNearShield = accountHidesNearShieldActions(account)
  return {
    canDepositWithdraw: !hideSharedNearShield && (canMoveEvm || canMoveNear),
    canDepositWithdrawNear: !hideSharedNearShield && canMoveNear,
    canSwapPublic,
    canSwapPrivate: !hideSharedNearShield && (canMoveEvm || nearPrivateSwap)
  }
}
