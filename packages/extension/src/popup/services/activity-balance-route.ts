import type { ActivityItem } from '@/core/activity'
import type { TransactionAssetAmount } from '@/core/transactions/domain'
import { getActivityBalanceDomains } from '@/core/activity/activity-balance-domains'
import { parseAssetId } from '@/core/chains/registry'

export type ActivityExecutionAddressModes = ReadonlyMap<string, 'Public' | 'Confidential'>
export {
  getActivityBalanceDomains,
  isExternalShieldDepositActivity,
  type ActivityBalanceDomain
} from '@/core/activity/activity-balance-domains'

export function activityAddressKey(chainId: string, address: string): string {
  return `${chainId}:${chainId.startsWith('eip155:') ? address.toLowerCase() : address}`
}

export function getActivityAddressMode(
  modes: ActivityExecutionAddressModes | undefined,
  chainId: string | undefined,
  address: string | undefined
) {
  return chainId && address ? modes?.get(activityAddressKey(chainId, address)) : undefined
}

export function resolveOwnedActivitySettlement(
  item: ActivityItem,
  modes?: ActivityExecutionAddressModes
) {
  if (item.status !== 'final' || item.reconfirming || item.snapshot?.shield) return undefined
  const snapshot = item.snapshot
  const protocol = snapshot?.protocol
  const walletRoute =
    item.source === 'wallet-v2' &&
    protocol?.provider === 'rhea-cross-chain-dex' &&
    protocol.isCrossChain &&
    (item.kind === 'transfer' || item.kind === 'swap')
  const zcashRoute =
    item.source === 'zcash-v1' &&
    (item.kind === 'swap' ||
      (item.kind === 'transfer' && item.segments.some(segment => segment.role === 'relay')))
  if (!walletRoute && !zcashRoute) return undefined

  const chainId = walletRoute ? protocol.destination.chainId : snapshot?.recipient?.chainId
  const address = walletRoute ? protocol.destination.recipient : snapshot?.recipient?.address
  const assetId = walletRoute ? protocol.destination.assetId : snapshot?.counterAmount?.assetId
  if (!chainId?.startsWith('eip155:') || !assetId || parseAssetId(assetId).chainId !== chainId) {
    return undefined
  }
  const mode = getActivityAddressMode(modes, chainId, address)
  if (!mode) return undefined
  const hasIndependentSettlement = item.segments.some(segment => {
    const hash = segment.evidence?.transactionHash?.toLowerCase()
    return (
      segment.role === 'destination' &&
      segment.status === 'final' &&
      !segment.reconfirming &&
      segment.target.kind === 'onchain' &&
      segment.target.chainId === chainId &&
      hash !== undefined &&
      /^0x[0-9a-f]{64}$/.test(hash) &&
      (!walletRoute ||
        segment.evidence?.blockHeight !== undefined ||
        segment.evidence?.blockHash !== undefined) &&
      !item.segments.some(
        origin =>
          origin.role === 'origin' && origin.evidence?.transactionHash?.toLowerCase() === hash
      )
    )
  })
  if (!hasIndependentSettlement) return undefined
  return {
    chainId,
    assetId,
    domain: mode === 'Public' ? ('public' as const) : ('private' as const)
  }
}

export function getConfidentialProtocolReceipts(items: readonly ActivityItem[]): ActivityItem[] {
  const receipts: ActivityItem[] = []
  for (const item of items) {
    const snapshot = item.snapshot
    const recipient = snapshot?.recipient
    const assetId = snapshot?.counterAmount?.assetId
    if (
      item.status !== 'final' ||
      item.reconfirming ||
      !recipient ||
      !assetId ||
      snapshot.direction !== 'self' ||
      snapshot.shield?.destinationDomain !== 'shield' ||
      getActivityBalanceDomains(item).includes('shield')
    )
      continue
    for (const segment of item.segments) {
      const evidence = segment.evidence
      if (
        segment.role !== 'destination' ||
        segment.status !== 'final' ||
        segment.reconfirming ||
        evidence?.replacementTransactionHash ||
        segment.target.kind !== 'protocol' ||
        segment.target.provider !== 'Confidential Intents' ||
        segment.target.account !== recipient.address
      )
        continue
      const amount: TransactionAssetAmount | undefined =
        evidence?.settledAmount ??
        evidence?.assetEffects?.changes.find(
          change => change.assetId === assetId && change.direction === 'incoming'
        )
      if (amount?.assetId !== assetId || !/^[1-9]\d*$/.test(amount.amountRaw)) continue
      const funding =
        snapshot.shield.operation === 'deposit'
          ? item.segments.find(entry => entry.role === 'relay')?.target
          : undefined
      const sender =
        funding?.kind === 'protocol' &&
        funding.provider === 'Confidential Intents' &&
        funding.account &&
        snapshot.sender
          ? { chainId: snapshot.sender.chainId, address: funding.account }
          : undefined
      receipts.push({
        id: `receive:${segment.id}`,
        source: item.source,
        scope: item.scope,
        kind: 'receive',
        assetDomains: ['shield'],
        status: 'final',
        completeness: 'complete',
        snapshot: {
          schemaVersion: 1,
          direction: 'incoming',
          primaryAmount: { assetId: amount.assetId, amountRaw: amount.amountRaw },
          ...(sender ? { sender } : {})
        },
        segments: [{ id: segment.id, role: 'origin', status: 'final', target: segment.target }],
        createdAt: item.updatedAt,
        updatedAt: item.updatedAt
      })
    }
  }
  return receipts
}
