import type { ActivityItem, ActivityScope } from '@/core/activity'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { Network } from '@/types'
import type { AccountNetworkView } from './account-networks-client'
import type { EvmTransferReview } from './evm-wallet-client'
import { getPendingEvmActivityOrigin } from './multichain-activity-presentation'

export interface EvmActivityRecoveryTarget {
  readonly scope: ActivityScope
  readonly chainId: string
  readonly address: string
  readonly executionMode: 'main' | 'private'
}

export interface EvmActivityRecoveryNetwork {
  readonly chainId: string
  readonly name: string
  readonly icon: string
  readonly address: string
  readonly currency: { readonly symbol: string; readonly decimals: number }
}

export function getEvmActivityRecoveryNetworks(
  accountNetworks: readonly AccountNetworkView[],
  network: Network,
  endpointSettings: Parameters<typeof resolveEvmNetworkCatalog>[1],
  executionMode: EvmActivityRecoveryTarget['executionMode']
): readonly EvmActivityRecoveryNetwork[] {
  const catalog = resolveEvmNetworkCatalog(network, endpointSettings)
  return accountNetworks.flatMap(entry => {
    const { chain } = entry
    const { transaction } = chain.capabilities
    if (
      chain.family !== 'evm' ||
      transaction.status !== 'available' ||
      !transaction.actions.includes('native-transfer')
    ) {
      return []
    }
    const config = catalog.find(candidate => candidate.chainId === chain.id)
    const address =
      executionMode === 'private'
        ? entry.privateExecutionAddress
        : entry.addresses.find(candidate => candidate.preferredForReceive)?.value
    if (!config || !address) return []
    return [
      {
        chainId: chain.id,
        name: chain.displayName,
        icon: resolveChainIconAlias(chain.family, chain.displayName, chain.id),
        address,
        currency: config.nativeCurrency
      }
    ]
  })
}

function matchesRecoverySender(item: ActivityItem, target: EvmActivityRecoveryTarget): boolean {
  const sender = item.snapshot?.sender
  return (
    item.source === 'wallet-v2' &&
    item.scope.keyDomainId === target.scope.keyDomainId &&
    item.scope.accountId === target.scope.accountId &&
    sender?.chainId === target.chainId &&
    sender.address.toLowerCase() === target.address.toLowerCase()
  )
}

export function getRecoverableEvmActivity(
  items: readonly ActivityItem[],
  target: EvmActivityRecoveryTarget
): readonly ActivityItem[] {
  return items.filter(
    item =>
      matchesRecoverySender(item, target) &&
      getPendingEvmActivityOrigin(item, [target.chainId]) !== null
  )
}

export function wasEvmActivityBroadcast(
  items: readonly ActivityItem[],
  target: EvmActivityRecoveryTarget,
  transactionId: string
): boolean {
  return items.some(
    item =>
      item.id === transactionId &&
      matchesRecoverySender(item, target) &&
      item.segments.some(
        segment =>
          segment.role === 'origin' &&
          segment.target.kind === 'onchain' &&
          segment.target.chainId === target.chainId &&
          ['broadcast', 'confirming', 'final'].includes(segment.status) &&
          segment.evidence?.transactionHash !== undefined
      )
  )
}

export function readEvmActivityRecoveryReview(
  review: EvmTransferReview,
  target: EvmActivityRecoveryTarget,
  expectedNonce: string
) {
  const root = review.graph.root
  const summary = review.review.summary
  const address = target.address.toLowerCase()
  if (
    root.scope.keyDomainId !== target.scope.keyDomainId ||
    root.scope.accountId !== target.scope.accountId ||
    root.kind !== 'cancel' ||
    root.status !== 'prepared' ||
    root.relation !== undefined ||
    review.review.chainId !== target.chainId ||
    summary.schema !== 'evm.transaction.v1' ||
    summary.fields.nonce !== expectedNonce ||
    summary.fields.from.toLowerCase() !== address ||
    summary.fields.to?.toLowerCase() !== address ||
    summary.fields.valueWei !== '0' ||
    summary.fields.calldata.byteLength !== 0
  ) {
    return null
  }
  return { nonce: summary.fields.nonce, maximumFeeWei: summary.fields.maximumFeeWei }
}
