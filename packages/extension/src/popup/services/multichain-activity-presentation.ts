import { getActivityAssetEffects, type ActivityItem, type ActivitySegment } from '@/core/activity'
import type {
  TransactionAssetAmount,
  TransactionFailureCode,
  TransactionIntentSnapshot,
  TransactionParty,
  TransactionSegmentEvidence,
  TransactionSegmentTarget
} from '@/core/transactions/domain'
import { hasDestinationSettlementEvidence, isRheaIntentsRoute } from '@/core/transactions/domain'
import { formatSortAddress, formatSymbol } from '@/lib/format'
import { detectZcashAddressType } from '@/lib/zcash-memo'
import { parseAssetId } from '@/core/chains/registry'
import {
  NEAR_MAINNET_NATIVE_ASSET_ID,
  NEAR_MAINNET_WRAPPED_ASSET_ID
} from '@/core/chains/near/near-portfolio-assets'
import { ZCASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { resolveEvmChainIconAlias } from '@/config/icons'
import type {
  ActivityAssetMetadata,
  ActivityChainMetadata
} from '@/popup/services/activity-presentation-catalog'
import type { AccountNetworkView } from '@/popup/services/account-networks-client'
import {
  activityAddressKey,
  getActivityAddressMode,
  isExternalShieldDepositActivity,
  resolveOwnedActivitySettlement
} from '@/popup/services/activity-balance-route'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatActivityTokenAmount } from '@/popup/services/portfolio-format'
import type {
  ConfidentialFundingPlan,
  ConfidentialWithdrawRow
} from '@/core/services/confidential-funding'
import { getActivityInteractionPresentation } from '@/popup/services/activity-interaction-adapters'
import { getActivityAddressAlias } from '@/popup/services/activity-address-alias'
import { getActivityTransactionReferences } from '@/popup/services/activity-transaction-references'
import {
  getActivityAction,
  isPublicSendToShield,
  type ActivityPerspective
} from '@/popup/services/activity-action-label'
import type { TransactionProgressStep } from '@/popup/services/transaction-progress'
import { isInternalSwapProvider } from '@/popup/services/rhea-swap-client'
import {
  getLifecycleStatusPresentation,
  type TransactionPresentationTone
} from '@/lib/transaction-status-presentation'

const KIND_LABELS = Object.freeze({
  transfer: 'Sent',
  receive: 'Received',
  shield: 'Shielded',
  swap: 'Swapped',
  supply: 'Supplied',
  withdraw: 'Withdrawn',
  claim: 'Claimed',
  borrow: 'Borrowed',
  repay: 'Repaid',
  approve: 'Approve',
  cancel: 'Cancel transaction',
  'contract-call': 'Contract interaction'
} as const)

const FAILURE_LABELS: Readonly<Record<TransactionFailureCode, string>> = Object.freeze({
  'user-rejected': 'Cancelled by you',
  cancelled: 'Cancelled',
  invalid: 'Invalid transaction',
  expired: 'Approval expired',
  dropped: 'Dropped before confirmation',
  reverted: 'Reverted on network',
  'relay-failed': 'Relay failed',
  refunded: 'Refunded',
  'integrity-failure': 'Integrity check failed',
  unknown: 'Unable to determine the result'
})

const BITCOIN_OUTPOINT_REFERENCE_PATTERN = /^[0-9a-f]{64}:(0|[1-9]\d*)$/

export type ActivityStatusTone = TransactionPresentationTone

export interface ActivityDisplayAmount {
  readonly assetId: string
  readonly symbol: string
  readonly formatted: string
  readonly exact: string
  readonly iconUrl?: string
}

export interface ActivityDisplayChange extends ActivityDisplayAmount {
  readonly direction: 'incoming' | 'outgoing'
  readonly value: string
  readonly isRaw: boolean
}

export interface ActivitySwapPresentation {
  readonly source?: ActivityDisplayAmount
  readonly destination?: ActivityDisplayAmount
  readonly destinationIsSettled?: true
  readonly hideDestinationCredit?: true
  readonly isExternalDeposit?: true
  readonly recipientAddress?: string
  readonly sourceNetwork: string
  readonly destinationNetwork: string
  readonly sourceChainIconAlias?: string
  readonly destinationChainIconAlias?: string
  readonly sourceAccountMode?: 'Public' | 'Confidential' | 'Shield' | 'External'
  readonly sourceFundingSource?: 'transparent' | 'shielded'
  readonly destinationFundingSource?: 'transparent' | 'shielded'
  readonly destinationAccountMode?: 'Public' | 'Confidential' | 'Shield'
  readonly settledDestinationDomain?: 'public' | 'private'
}

export function resolveActivityChainMetadata(
  chainId: string | undefined,
  metadata: ReadonlyMap<string, ActivityChainMetadata>
): ActivityChainMetadata | undefined {
  if (!chainId) return undefined
  const registered = metadata.get(chainId)
  if (registered) return registered
  const rheaEvmChainId = /^rhea:([1-9]\d*)$/.exec(chainId)?.[1]
  return rheaEvmChainId ? metadata.get(`eip155:${rheaEvmChainId}`) : undefined
}

export function isAccountModeTransfer(
  item: ActivityItem,
  route: ActivitySwapPresentation
): boolean {
  return (
    item.snapshot?.shield !== undefined ||
    item.kind === 'transfer' ||
    (item.kind === 'swap' &&
      route.source?.assetId === route.destination?.assetId &&
      route.sourceAccountMode !== undefined &&
      route.destinationAccountMode !== undefined &&
      route.sourceAccountMode !== route.destinationAccountMode)
  )
}

export function isOwnedAccountTransfer(route: ActivitySwapPresentation): boolean {
  return (
    !route.isExternalDeposit &&
    route.sourceAccountMode !== undefined &&
    route.destinationAccountMode !== undefined &&
    route.sourceAccountMode !== route.destinationAccountMode
  )
}

export function isDirectAccountMove(item: ActivityItem, route: ActivitySwapPresentation): boolean {
  const sourceMode = route.sourceAccountMode
  const destinationMode = route.destinationAccountMode
  return (
    !item.snapshot?.shield &&
    item.snapshot?.direction === 'outgoing' &&
    item.snapshot.protocol?.provider === 'rhea-cross-chain-dex' &&
    item.snapshot.protocol.userAction === 'transfer' &&
    ((sourceMode === 'Public' && destinationMode === 'Confidential') ||
      (sourceMode === 'Confidential' && destinationMode === 'Public')) &&
    route.source?.assetId !== undefined &&
    route.source.assetId === route.destination?.assetId &&
    route.sourceNetwork === route.destinationNetwork
  )
}

export function getActivityAccountRouteLabel(route: ActivitySwapPresentation): string {
  if (route.destinationFundingSource) {
    return `NEAR Confidential → ${route.destinationFundingSource === 'shielded' ? 'Zcash Shield' : 'Transparent'}`
  }
  const label = (mode: ActivitySwapPresentation['sourceAccountMode']) =>
    mode === 'Confidential' ? 'Incognito' : (mode ?? '')
  const source =
    route.sourceFundingSource === 'transparent'
      ? 'Transparent'
      : route.sourceFundingSource === 'shielded'
        ? 'Zcash Shield'
        : label(route.sourceAccountMode)
  return `${source} → ${route.sourceFundingSource ? 'NEAR Confidential' : label(route.destinationAccountMode)}`
}

export function getActivityRouteTitle(
  item: ActivityItem,
  route: ActivitySwapPresentation,
  perspective: ActivityPerspective = {},
  detail = false
): string {
  if (detail && isPublicSendToShield(item, perspective, route)) return 'Send to shield'
  if (
    item.snapshot?.shield ||
    route.sourceFundingSource ||
    route.destinationFundingSource ||
    (route.settledDestinationDomain &&
      route.settledDestinationDomain === perspective.viewedDomain) ||
    isDirectAccountMove(item, route) ||
    isAccountModeTransfer(item, route)
  )
    return getActivityAction(item, perspective, route).label
  return item.kind === 'swap' ? 'Swap' : getActivityAction(item, perspective, route).label
}

export function getClusterChildStatusLabel(
  row: ConfidentialWithdrawRow,
  plan?: ConfidentialFundingPlan
): string {
  if (
    plan &&
    ['failed', 'expired', 'cancelled', 'refunded'].includes(plan.phase) &&
    !plan.orderId &&
    !plan.batchSubmissionAttemptedAt &&
    !row.intentHash &&
    !row.transactionHash &&
    ['PREPARED', 'SIGNED'].includes(row.status.trim().toUpperCase())
  )
    return 'Not sent'

  switch (row.status.trim().toUpperCase()) {
    case 'SUCCESS':
    case 'COMPLETED':
      return 'Received'
    case 'REFUNDED':
      return 'Refunded'
    case 'FAILED':
      return 'Failed'
    case 'EXPIRED':
      return 'Expired'
    case 'CANCELLED':
      return 'Cancelled'
    default:
      return row.scheduledAt ? 'Scheduled' : 'Processing'
  }
}

export function getClusterBatchStatusLabel(plan: ConfidentialFundingPlan): string {
  switch (plan.phase) {
    case 'ready':
      return 'Received'
    case 'partial':
      return 'Partially received'
    case 'refunded':
      return 'Refunded'
    case 'failed':
      return 'Failed'
    case 'expired':
      return 'Expired'
    case 'cancelled':
      return 'Cancelled'
    case 'needs-auth':
      return 'Action required'
    default:
      return 'Processing'
  }
}

export function hasMatchingActivityTokenIcons(route: ActivitySwapPresentation): boolean {
  const { source, destination } = route
  if (!source || !destination) return false
  if (source.assetId === destination.assetId) return true
  if (source.symbol.toUpperCase() !== destination.symbol.toUpperCase()) return false
  return !source.iconUrl || !destination.iconUrl || source.iconUrl === destination.iconUrl
}

export function resolveActivityEvmAssetChainIconAlias(assetId?: string): string | undefined {
  const network = /^(?:eip155|rhea):([1-9]\d*)\//.exec(assetId ?? '')?.[1]
  return network ? resolveEvmChainIconAlias(`eip155:${network}`) : undefined
}

export function buildActivityExecutionAddressModes(
  networks: readonly AccountNetworkView[]
): ReadonlyMap<string, 'Public' | 'Confidential'> {
  const modes = new Map<string, 'Public' | 'Confidential'>()
  for (const network of networks) {
    for (const address of network.addresses) {
      modes.set(activityAddressKey(network.chain.id, address.value), 'Public')
      if (network.chain.family === 'evm') modes.set(address.value.toLowerCase(), 'Public')
    }
    if (
      (network.chain.family === 'evm' || network.chain.family === 'near') &&
      network.privateExecutionAddress
    ) {
      modes.set(
        activityAddressKey(network.chain.id, network.privateExecutionAddress),
        'Confidential'
      )
      if (network.chain.family === 'evm') {
        modes.set(network.privateExecutionAddress.toLowerCase(), 'Confidential')
      }
    }
  }
  return modes
}

export function getClusterSettledDestination(
  item: ActivityItem,
  plan: ConfidentialFundingPlan | null
): TransactionAssetAmount | undefined {
  const assetId = item.snapshot?.counterAmount?.assetId
  if (
    item.snapshot?.shield?.operation !== 'cluster' ||
    item.status !== 'final' ||
    item.reconfirming ||
    item.completeness !== 'complete' ||
    !plan ||
    plan.operation !== 'cluster' ||
    plan.phase !== 'ready' ||
    plan.transactionId !== item.id ||
    plan.keyDomainId !== item.scope.keyDomainId ||
    plan.accountId !== item.scope.accountId ||
    plan.destination.assetId !== assetId ||
    plan.withdraws.length === 0 ||
    plan.withdraws.length !== item.segments.filter(segment => segment.role === 'destination').length
  )
    return undefined

  let amountRaw = 0n
  const sequences = new Set<number>()
  for (const row of plan.withdraws) {
    if (
      !['SUCCESS', 'COMPLETED'].includes(row.status.toUpperCase()) ||
      !row.settledOutputRaw ||
      !/^[1-9]\d*$/.test(row.settledOutputRaw) ||
      sequences.has(row.sequence)
    )
      return undefined
    sequences.add(row.sequence)
    amountRaw += BigInt(row.settledOutputRaw)
  }
  return { assetId, amountRaw: amountRaw.toString() }
}

export function getActivitySwapPresentation(
  item: ActivityItem,
  assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>,
  chainMetadata: ReadonlyMap<string, ActivityChainMetadata>,
  executionAddressModes: ReadonlyMap<string, 'Public' | 'Confidential'> = new Map(),
  confirmedDestination?: TransactionAssetAmount
): ActivitySwapPresentation | null {
  if (
    item.snapshot?.shield === undefined &&
    item.kind !== 'swap' &&
    !(
      item.kind === 'transfer' &&
      ((item.snapshot?.protocol?.provider === 'rhea-cross-chain-dex' &&
        item.snapshot.protocol.userAction === 'transfer') ||
        (item.source === 'zcash-v1' && item.segments.some(segment => segment.role === 'relay')))
    )
  ) {
    return null
  }

  const isExternalDeposit = isExternalShieldDepositActivity(item)
  const source = resolveActivityDisplayAmount(item.snapshot?.primaryAmount, assetMetadata)
  const settledDestination =
    item.status === 'final' && item.completeness === 'complete'
      ? item.segments.find(segment => segment.role === 'destination' && segment.status === 'final')
      : undefined
  const settlementHash = settledDestination?.evidence?.transactionHash
  const sameTransactionReceipt = settlementHash
    ? item.segments.find(
        segment =>
          segment.role === 'origin' &&
          segment.status === 'final' &&
          !segment.reconfirming &&
          segment.evidence?.transactionHash === settlementHash &&
          segment.evidence.assetEffects?.source === 'receipt'
      )?.evidence?.assetEffects
    : undefined
  const settledAmount =
    confirmedDestination ??
    settledDestination?.evidence?.settledAmount ??
    (settledDestination?.evidence?.assetEffects ?? sameTransactionReceipt)?.changes.find(
      change =>
        change.direction === 'incoming' && change.assetId === item.snapshot?.counterAmount?.assetId
    )
  const quotedDestination = settledAmount ?? item.snapshot?.counterAmount
  const destination =
    item.kind === 'swap'
      ? resolveSwapDestinationDisplayAmount(quotedDestination, assetMetadata)
      : resolveActivityDisplayAmount(quotedDestination, assetMetadata)
  const originSegment = item.segments.find(
    segment => segment.role === 'origin' && segment.target.kind === 'onchain'
  )
  const destinationSegment = item.segments.find(
    segment => segment.role === 'destination' && segment.target.kind === 'onchain'
  )
  const sourceChainId = item.snapshot?.primaryAmount
    ? parseAssetId(item.snapshot.primaryAmount.assetId).chainId
    : originSegment?.target.kind === 'onchain'
      ? originSegment.target.chainId
      : item.snapshot?.sender?.chainId
  const destinationChainId =
    item.source === 'zcash-v1' && item.snapshot?.recipient
      ? item.snapshot.recipient.chainId
      : item.snapshot?.counterAmount
        ? parseAssetId(item.snapshot.counterAmount.assetId).chainId
        : destinationSegment?.target.kind === 'onchain'
          ? destinationSegment.target.chainId
          : item.snapshot?.recipient?.chainId
  const sourceChain = resolveActivityChainMetadata(sourceChainId, chainMetadata)
  const destinationChain = resolveActivityChainMetadata(destinationChainId, chainMetadata)
  const shield = item.snapshot?.shield
  const confidentialDestination =
    item.source === 'zcash-v1' &&
    item.segments.some(
      segment =>
        segment.role === 'destination' &&
        segment.target.kind === 'protocol' &&
        segment.target.provider === 'NEAR Confidential'
    )
  const recipientAddress =
    confidentialDestination || shield?.destinationDomain === 'shield'
      ? undefined
      : (item.snapshot?.protocol?.destination.recipient ??
        (item.source === 'zcash-v1' || shield ? item.snapshot?.recipient?.address : undefined))
  const senderAddress = item.snapshot?.sender?.address
  const shieldDomainLabel = (domain: 'public' | 'private' | 'shield') =>
    domain === 'shield' ? 'Shield' : domain === 'private' ? 'Confidential' : 'Public'
  const settlement = resolveOwnedActivitySettlement(item, executionAddressModes)
  const protocol = item.snapshot?.protocol
  const privateWithdraw =
    protocol?.provider === 'rhea-cross-chain-dex' && protocol.balanceTransfer === 'withdraw'
  const sourceAccountMode = privateWithdraw
    ? 'Confidential'
    : confidentialDestination || (settlement && item.source === 'zcash-v1')
      ? shieldDomainLabel(item.assetDomains?.includes('shield') ? 'shield' : 'public')
      : isExternalDeposit
        ? 'External'
        : shield
          ? shieldDomainLabel(shield.sourceDomain)
          : senderAddress
            ? (getActivityAddressMode(
                executionAddressModes,
                item.snapshot?.sender?.chainId,
                senderAddress
              ) ?? executionAddressModes.get(senderAddress.toLowerCase()))
            : undefined
  const destinationAccountMode = privateWithdraw
    ? 'Public'
    : confidentialDestination
      ? 'Confidential'
      : shield
        ? shieldDomainLabel(shield.destinationDomain)
        : settlement
          ? shieldDomainLabel(settlement.domain)
          : (getActivityAddressMode(
              executionAddressModes,
              item.snapshot?.recipient?.chainId,
              recipientAddress
            ) ??
            (recipientAddress
              ? executionAddressModes.get(recipientAddress.toLowerCase())
              : undefined))
  const hideDestinationCredit =
    !shield &&
    !privateWithdraw &&
    item.kind === 'transfer' &&
    protocol?.provider === 'rhea-cross-chain-dex' &&
    protocol.userAction === 'transfer' &&
    !executionAddressModes.has(
      activityAddressKey(protocol.destination.chainId, protocol.destination.recipient)
    )

  return Object.freeze({
    ...(source ? { source } : {}),
    ...(destination ? { destination } : {}),
    ...(settledAmount ? { destinationIsSettled: true as const } : {}),
    ...(hideDestinationCredit ? { hideDestinationCredit: true as const } : {}),
    ...(isExternalDeposit ? { isExternalDeposit: true as const } : {}),
    ...(recipientAddress ? { recipientAddress } : {}),
    sourceNetwork:
      shield?.sourceDomain === 'shield'
        ? 'NEAR Confidential'
        : (sourceChain?.displayName ?? 'Unknown network'),
    destinationNetwork:
      confidentialDestination || shield?.destinationDomain === 'shield'
        ? 'NEAR Confidential'
        : (destinationChain?.displayName ?? 'Unknown network'),
    ...(shield?.sourceDomain === 'shield'
      ? { sourceChainIconAlias: 'near' }
      : sourceChain?.iconAlias
        ? { sourceChainIconAlias: sourceChain.iconAlias }
        : {}),
    ...(confidentialDestination || shield?.destinationDomain === 'shield'
      ? { destinationChainIconAlias: 'near' }
      : destinationChain?.iconAlias
        ? { destinationChainIconAlias: destinationChain.iconAlias }
        : {}),
    ...(sourceAccountMode ? { sourceAccountMode } : {}),
    ...(confidentialDestination && item.assetDomains
      ? {
          sourceFundingSource: item.assetDomains.includes('shield')
            ? ('shielded' as const)
            : ('transparent' as const)
        }
      : {}),
    ...(destinationAccountMode ? { destinationAccountMode } : {}),
    ...(settlement ? { settledDestinationDomain: settlement.domain } : {}),
    ...(shield?.sourceDomain === 'shield' &&
    shield.destinationDomain === 'public' &&
    (destinationChainId === ZCASH_CHAIN_IDS.mainnet ||
      destinationChainId === ZCASH_CHAIN_IDS.testnet) &&
    recipientAddress
      ? { destinationFundingSource: detectZcashAddressType(recipientAddress) }
      : {})
  })
}

export function getActivityTransferRecipient(item: ActivityItem): string | undefined {
  const protocol = item.snapshot?.protocol
  if (
    item.kind === 'transfer' &&
    (protocol?.provider === 'rhea-cross-chain-dex' || protocol?.provider === 'near-intents') &&
    protocol.userAction === 'transfer'
  ) {
    return protocol.destination.recipient
  }
  return item.snapshot?.recipient?.address
}

export function getActivitySendSubtitle(
  item: ActivityItem,
  route?: ActivitySwapPresentation | null,
  chainMetadata?: ReadonlyMap<string, ActivityChainMetadata>,
  perspective: ActivityPerspective = {}
): string | undefined {
  if (isPublicSendToShield(item, perspective, route)) return 'To shield'
  const snapshot = item.snapshot
  const protocol = snapshot?.protocol
  const recipient = getActivityTransferRecipient(item)
  const sourceChainId = protocol?.origin?.chainId ?? snapshot?.sender?.chainId
  const destinationChainId = protocol?.destination.chainId ?? snapshot?.recipient?.chainId
  if (
    item.kind === 'shield' ||
    snapshot?.shield?.destinationDomain === 'shield' ||
    route?.destinationFundingSource === 'shielded' ||
    route?.destinationNetwork === 'NEAR Confidential' ||
    (recipient &&
      (destinationChainId === ZCASH_CHAIN_IDS.mainnet ||
        destinationChainId === ZCASH_CHAIN_IDS.testnet) &&
      detectZcashAddressType(recipient) === 'shielded')
  ) {
    return 'Shield'
  }
  if (route?.destinationAccountMode === 'Confidential') return 'Incognito Deposit'
  if (
    route?.sourceAccountMode === 'Confidential' ||
    (sourceChainId &&
      sourceChainId === destinationChainId &&
      ((protocol?.provider === 'rhea-cross-chain-dex' && protocol.isCrossChain) ||
        (item.source === 'zcash-v1' && item.segments.some(segment => segment.role === 'relay'))))
  ) {
    return 'Privately'
  }

  const sourceNetwork =
    (chainMetadata && resolveActivityChainMetadata(sourceChainId, chainMetadata)?.displayName) ??
    route?.sourceNetwork
  const destinationNetwork =
    (chainMetadata &&
      resolveActivityChainMetadata(destinationChainId, chainMetadata)?.displayName) ??
    route?.destinationNetwork
  if (
    sourceNetwork &&
    destinationNetwork &&
    sourceNetwork !== 'Unknown network' &&
    destinationNetwork !== 'Unknown network' &&
    sourceNetwork !== destinationNetwork
  ) {
    const label = (name: string) => (name === 'Ethereum' ? 'Eth' : name)
    return `From ${label(sourceNetwork)} to ${label(destinationNetwork)}`
  }
  return recipient
    ? `To ${getActivityAddressAlias(destinationChainId, recipient) ?? formatSortAddress(recipient)}`
    : undefined
}

export function getActivitySwapSourceMethodLabel(
  item: ActivityItem,
  sourceSymbol?: string
): string | null {
  const sourceAssetId = item.snapshot?.primaryAmount?.assetId
  if (
    item.kind !== 'swap' ||
    item.snapshot?.evm?.methodSelector !== '0xa9059cbb' ||
    !sourceAssetId ||
    parseAssetId(sourceAssetId).namespace !== 'erc20'
  ) {
    return null
  }
  return `${sourceSymbol || 'Token'} transfer`
}

export function getActivityDisplayChanges(
  item: ActivityItem,
  assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>
): readonly ActivityDisplayChange[] {
  // Preserve the wallet's reviewed amount; observed effects only fill missing display data.
  if (
    item.source === 'wallet-v2' &&
    resolveActivityDisplayAmount(item.snapshot?.primaryAmount, assetMetadata)
  ) {
    return []
  }
  const changes = getActivityAssetEffects(item)?.changes ?? []
  return changes
    .map(change => {
      const metadata = assetMetadata.get(change.assetId)?.metadata ?? change.metadata
      const display = resolveActivityDisplayAmount(change, assetMetadata)
      return Object.freeze({
        ...(display ?? {
          assetId: change.assetId,
          symbol: formatSortAddress(parseAssetId(change.assetId).reference),
          formatted: formatActivityTokenAmount(change.amountRaw, 0),
          exact: change.amountRaw
        }),
        direction: change.direction,
        value: metadata
          ? formatBaseUnitAmount(change.amountRaw, metadata.decimals)
          : change.amountRaw,
        isRaw: metadata === undefined
      })
    })
    .sort((left, right) =>
      left.direction === right.direction
        ? left.assetId.localeCompare(right.assetId)
        : left.direction === 'outgoing'
          ? -1
          : 1
    )
}

export function getConfirmedFailedActivityAmount(
  item: ActivityItem,
  assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>,
  direction: 'incoming' | 'outgoing',
  assetId?: string
): ActivityDisplayAmount | undefined {
  if (item.status !== 'failed' || item.reconfirming || !assetId) return undefined
  const role = direction === 'incoming' ? 'destination' : 'origin'
  const amounts = item.segments.flatMap(segment => {
    const evidence = segment.evidence
    if (
      segment.role !== role ||
      segment.status !== 'final' ||
      segment.failureCode ||
      segment.reconfirming ||
      segment.target.kind !== 'onchain' ||
      !assetId.startsWith(`${segment.target.chainId}/`) ||
      !evidence?.transactionHash ||
      evidence.replacementTransactionHash
    ) {
      return []
    }
    if (direction === 'incoming' && evidence.settledAmount?.assetId === assetId) {
      return [evidence.settledAmount]
    }
    return (
      evidence.assetEffects?.changes.filter(
        change => change.assetId === assetId && change.direction === direction
      ) ?? []
    )
  })
  return amounts.length === 1 ? resolveActivityDisplayAmount(amounts[0], assetMetadata) : undefined
}

/** A wrap.near swap credit is native NEAR. Chain wNEAR transfers keep their own asset. */
function resolveSwapDestinationDisplayAmount(
  amount: TransactionAssetAmount | undefined,
  assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>
): ActivityDisplayAmount | undefined {
  if (amount?.assetId !== NEAR_MAINNET_WRAPPED_ASSET_ID) {
    return resolveActivityDisplayAmount(amount, assetMetadata)
  }
  const native = resolveActivityDisplayAmount(
    { assetId: parseAssetId(NEAR_MAINNET_NATIVE_ASSET_ID).id, amountRaw: amount.amountRaw },
    assetMetadata
  )
  return native ?? resolveActivityDisplayAmount(amount, assetMetadata)
}

export function resolveActivityDisplayAmount(
  amount: TransactionAssetAmount | undefined,
  assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>
): ActivityDisplayAmount | undefined {
  if (!amount) return undefined
  const metadata = assetMetadata.get(amount.assetId)?.metadata ?? amount.metadata
  if (!metadata) return undefined
  const iconUrl = metadata.iconUrl ?? amount.metadata?.iconUrl
  return Object.freeze({
    assetId: amount.assetId,
    symbol: formatSymbol(metadata.symbol),
    formatted: formatActivityTokenAmount(amount.amountRaw, metadata.decimals),
    exact: formatBaseUnitDecimalAmount(amount.amountRaw, metadata.decimals),
    ...(iconUrl ? { iconUrl } : {})
  })
}

function getActivitySegmentLabel(segment: ActivitySegment, item?: ActivityItem): string {
  if (segment.target.kind === 'protocol' && segment.target.provider === 'Confidential Intents') {
    if (segment.role === 'origin') {
      if (item?.snapshot?.shield?.sourceDomain === 'shield') return 'Shield authorization'
      return segment.status === 'final' ? 'Deposit confirmed' : 'Shield authorization'
    }
    if (segment.role === 'relay') {
      return segment.status === 'final' ? 'Received' : 'Shield processing'
    }
  }
  switch (segment.role) {
    case 'origin':
      return isSignedOrderOrigin(segment) ? 'Order submitted' : 'Origin transaction'
    case 'relay': {
      if (segment.target.kind !== 'onchain' && isInternalSwapProvider(segment.target.provider)) {
        return 'Crosschain'
      }
      return isIntentsRelaySegment(segment, item) ? 'Intents processing' : 'Cross-chain'
    }
    case 'destination':
      return segment.target.kind === 'protocol' ? 'Protocol position' : 'Destination transaction'
    case 'refund':
      return 'Refund transaction'
  }
}

function isIntentsRelaySegment(segment: ActivitySegment, item?: ActivityItem): boolean {
  if (segment.role !== 'relay' || segment.target.kind === 'onchain') return false
  if (segment.target.provider.toLowerCase().includes('intents')) return true
  const binding = item?.snapshot?.protocol
  return (
    segment.target.provider === 'RHEA CrossChainDex' &&
    binding?.provider === 'rhea-cross-chain-dex' &&
    isRheaIntentsRoute(binding.router)
  )
}

function isSignedOrderOrigin(segment: ActivitySegment): boolean {
  return (
    segment.role === 'origin' &&
    segment.target.kind === 'relay' &&
    segment.target.provider === 'RHEA Signed Order'
  )
}

function getSingleTransactionSwapOrigin(item: ActivityItem): ActivitySegment | undefined {
  const binding = item.snapshot?.protocol
  if (
    item.kind !== 'swap' ||
    binding?.provider !== 'rhea-cross-chain-dex' ||
    binding.isCrossChain !== false ||
    !binding.origin?.chainId ||
    binding.origin.chainId !== binding.destination?.chainId
  )
    return undefined

  const origins = item.segments.filter(segment => segment.role === 'origin')
  const [origin] = origins
  if (origins.length !== 1 || origin?.target.kind !== 'onchain') return undefined
  if (item.segments.some(segment => segment.role === 'refund' && segment.status !== 'created'))
    return undefined

  const references = getActivityTransactionReferences(item)
  if (references.some(reference => reference.id !== origin.id)) return undefined
  if (!isRheaIntentsRoute(binding.router)) return origin

  const settledWithOrigin =
    item.status === 'final' &&
    references.length === 1 &&
    item.segments.some(
      segment => segment.role === 'destination' && segment.evidence?.transactionHash
    )
  return settledWithOrigin ? origin : undefined
}

export function getActivityDetailTitle(
  item: ActivityItem,
  interactionTitle?: string,
  perspective: ActivityPerspective = {},
  route?: ActivitySwapPresentation | null
): string {
  if (isPublicSendToShield(item, perspective, route)) return 'Send to shield'
  if (item.snapshot?.shield) {
    return getActivityAction(item, perspective, route).label
  }
  if (route?.sourceFundingSource) return getActivityAction(item, perspective, route).label
  if (isConfidentialFundingActivity(item)) return item.kind === 'swap' ? 'Swap' : 'Deposit'
  if (item.failureCode === 'refunded') return 'Refund'
  if (item.kind === 'transfer') return getActivityAction(item, perspective, route).label
  switch (item.kind) {
    case 'receive':
      return 'Receive'
    case 'shield':
      return perspective.viewedDomain ? getActivityAction(item, perspective, route).label : 'Shield'
    case 'swap':
      return 'Swap'
    case 'supply':
      return 'Supply'
    case 'withdraw':
      return 'Withdraw'
    case 'claim':
      return 'Claim'
    case 'borrow':
      return 'Borrow'
    case 'repay':
      return 'Repay'
    case 'approve':
      return 'Approve'
    case 'cancel':
      return 'Cancel transaction'
    case 'contract-call':
      return interactionTitle ?? 'On-chain interaction'
  }
}

function isConfidentialFundingActivity(item: ActivityItem): boolean {
  return (
    item.kind !== 'receive' &&
    !item.snapshot?.shield &&
    item.segments.some(
      segment =>
        segment.target.kind === 'protocol' && segment.target.provider === 'Confidential Intents'
    )
  )
}

function isPartiallyCompleted(item: ActivityItem): boolean {
  if (!isConfidentialFundingActivity(item)) return false
  const destinations = item.segments.filter(segment => segment.role === 'destination')
  return (
    destinations.some(segment => segment.status === 'final') &&
    destinations.some(segment => segment.status === 'failed')
  )
}

interface ActivityStatusPresentation {
  readonly label: string
  readonly tone: ActivityStatusTone
}

interface ActivityRowTextPresentation {
  readonly title: string
  readonly subtitle: string
}

type ActivityRecoveryAction = 'retry-evm-broadcast' | 'retry-bitcoin-broadcast' | 'none'

function hasSameAssetAmount(
  left: TransactionAssetAmount | undefined,
  right: TransactionAssetAmount | undefined
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.assetId === right.assetId &&
      left.amountRaw === right.amountRaw)
  )
}

function hasSameParty(
  left: TransactionParty | undefined,
  right: TransactionParty | undefined
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.chainId === right.chainId &&
      left.address === right.address)
  )
}

function hasSameIntentSnapshot(
  left: TransactionIntentSnapshot | undefined,
  right: TransactionIntentSnapshot | undefined
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.schemaVersion === right.schemaVersion &&
      left.direction === right.direction &&
      left.shield?.operation === right.shield?.operation &&
      left.shield?.sourceDomain === right.shield?.sourceDomain &&
      left.shield?.destinationDomain === right.shield?.destinationDomain &&
      left.shield?.errorStatus === right.shield?.errorStatus &&
      hasSameAssetAmount(left.primaryAmount, right.primaryAmount) &&
      hasSameAssetAmount(left.counterAmount, right.counterAmount) &&
      hasSameAssetAmount(left.feeLimit, right.feeLimit) &&
      hasSameAssetAmount(left.networkFee, right.networkFee) &&
      hasSameParty(left.sender, right.sender) &&
      hasSameParty(left.recipient, right.recipient))
  )
}

function hasSameSegmentTarget(
  left: TransactionSegmentTarget,
  right: TransactionSegmentTarget
): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'relay' && right.kind === 'relay') return left.provider === right.provider
  if (left.kind === 'protocol' && right.kind === 'protocol') {
    return left.provider === right.provider && left.account === right.account
  }
  return (
    left.kind === 'onchain' &&
    right.kind === 'onchain' &&
    left.chainId === right.chainId &&
    left.chainAccountId === right.chainAccountId
  )
}

export function getActivityRecoveryAction(
  item: ActivityItem,
  evmChainIds: readonly string[],
  bitcoinChainId?: string
): ActivityRecoveryAction {
  const segment = item.segments[0]
  const eligible =
    item.source === 'wallet-v2' &&
    item.completeness === 'complete' &&
    item.kind === 'transfer' &&
    item.status === 'signed' &&
    item.failureCode === undefined &&
    item.snapshot?.direction === 'outgoing' &&
    item.segments.length === 1 &&
    segment?.role === 'origin' &&
    segment.status === 'signed' &&
    segment.failureCode === undefined &&
    segment.target.kind === 'onchain' &&
    typeof segment.evidence?.transactionHash === 'string'
  if (!eligible || segment.target.kind !== 'onchain') return 'none'
  if (
    evmChainIds.includes(segment.target.chainId) &&
    item.snapshot?.primaryAmount?.assetId.startsWith(`${segment.target.chainId}/`) === true &&
    /^0x[0-9a-f]{64}$/.test(segment.evidence?.transactionHash ?? '')
  ) {
    return 'retry-evm-broadcast'
  }
  if (
    bitcoinChainId !== undefined &&
    segment.target.chainId === bitcoinChainId &&
    item.snapshot?.primaryAmount?.assetId.startsWith(`${bitcoinChainId}/`) === true &&
    /^[0-9a-f]{64}$/.test(segment.evidence?.transactionHash ?? '')
  ) {
    return 'retry-bitcoin-broadcast'
  }
  return 'none'
}

export function getPendingEvmActivityOrigin(
  item: ActivityItem,
  evmChainIds: readonly string[]
): ActivitySegment | null {
  const segment = item.segments.find(candidate => candidate.role === 'origin')
  return item.source === 'wallet-v2' &&
    item.completeness === 'complete' &&
    item.kind !== 'cancel' &&
    item.status !== 'final' &&
    item.status !== 'failed' &&
    !item.reconfirming &&
    item.failureCode === undefined &&
    item.snapshot?.direction !== 'incoming' &&
    item.snapshot?.evm !== undefined &&
    !hasDestinationSettlementEvidence(item.segments) &&
    segment !== undefined &&
    segment.status === 'broadcast' &&
    !segment.reconfirming &&
    segment.target.kind === 'onchain' &&
    evmChainIds.includes(segment.target.chainId) &&
    /^0x[0-9a-f]{64}$/.test(segment.evidence?.transactionHash ?? '') &&
    segment.evidence?.blockHeight === undefined &&
    segment.evidence?.blockHash === undefined &&
    (segment.evidence?.confirmations ?? 0) === 0 &&
    segment.evidence?.replacementTransactionHash === undefined
    ? segment
    : null
}

export function canCancelEvmActivity(item: ActivityItem, evmChainIds: readonly string[]): boolean {
  return getPendingEvmActivityOrigin(item, evmChainIds) !== null
}

export function canSpeedUpEvmActivity(
  item: ActivityItem,
  evmChainIds: readonly string[],
  now = Date.now(),
  shieldQuoteExpiresAt?: number
): boolean {
  return Boolean(
    getPendingEvmActivityOrigin(item, evmChainIds) &&
    item.snapshot?.evm?.unsignedTransaction &&
    (item.snapshot.protocol === undefined || item.snapshot.protocol.expiresAt > now) &&
    (shieldQuoteExpiresAt === undefined || shieldQuoteExpiresAt > now)
  )
}

export function isActivityRecoveryTransition(
  source: ActivityItem,
  next: ActivityItem,
  evmChainIds: readonly string[],
  bitcoinChainId?: string
): boolean {
  const sourceSegment = source.segments[0]
  const nextSegment = next.segments[0]

  return (
    getActivityRecoveryAction(source, evmChainIds, bitcoinChainId) !== 'none' &&
    next.source === 'wallet-v2' &&
    next.id === source.id &&
    next.scope.keyDomainId === source.scope.keyDomainId &&
    next.scope.accountId === source.scope.accountId &&
    next.kind === source.kind &&
    next.createdAt === source.createdAt &&
    next.updatedAt >= source.updatedAt &&
    next.completeness === source.completeness &&
    hasSameIntentSnapshot(next.snapshot, source.snapshot) &&
    next.segments.length === 1 &&
    nextSegment?.id === sourceSegment?.id &&
    nextSegment.role === sourceSegment.role &&
    hasSameSegmentTarget(nextSegment.target, sourceSegment.target) &&
    nextSegment.evidence?.transactionHash === sourceSegment.evidence?.transactionHash &&
    (next.status === 'signed' || next.status === 'broadcast') &&
    nextSegment.status === next.status &&
    next.failureCode === undefined &&
    nextSegment.failureCode === undefined
  )
}

function findLatestOnchainEvidence(item: ActivityItem): TransactionSegmentEvidence | undefined {
  return [...item.segments].reverse().find(segment => segment.target.kind === 'onchain')?.evidence
}

export function getActivityCancellationPresentation(
  item: ActivityItem
): ActivityStatusPresentation | null {
  const status = item.cancellationStatus
  if (!status) return null
  if (status === 'final') return { label: 'Confirmed', tone: 'success' }
  const origin = item.segments.find(segment => segment.role === 'origin')
  if (origin?.status === 'final') return { label: 'Original confirmed first', tone: 'warning' }
  if (status === 'signed') return { label: 'Submission unconfirmed', tone: 'warning' }
  if (status === 'failed') return { label: 'Not completed', tone: 'warning' }
  return { label: 'Pending', tone: 'neutral' }
}

export function getActivityStatusPresentation(item: ActivityItem): ActivityStatusPresentation {
  if (isPartiallyCompleted(item)) return { label: 'Partially completed', tone: 'warning' }
  if (item.kind === 'approve' && (item.status === 'broadcast' || item.status === 'confirming')) {
    return { label: 'Confirming', tone: 'neutral' }
  }
  const singleTransactionOrigin = getSingleTransactionSwapOrigin(item)
  const evidence = singleTransactionOrigin?.evidence ?? findLatestOnchainEvidence(item)
  if (
    item.source === 'zcash-v1' &&
    item.status === 'confirming' &&
    !item.reconfirming &&
    evidence?.confirmations !== undefined &&
    evidence.requiredConfirmations !== undefined &&
    evidence.requiredConfirmations > 0 &&
    evidence.confirmations >= evidence.requiredConfirmations
  ) {
    return { label: `Finalizing · ${evidence.confirmations} confirmations`, tone: 'neutral' }
  }
  const relay = item.segments.find(
    segment =>
      segment.role === 'relay' &&
      (segment.target.kind === 'relay' || segment.target.kind === 'protocol')
  )
  if (
    relay &&
    item.status !== 'final' &&
    item.status !== 'failed' &&
    !item.reconfirming &&
    !singleTransactionOrigin
  ) {
    const intentsRelay = isIntentsRelaySegment(relay, item)
    const waitingLabel = intentsRelay ? 'Waiting for Intents' : 'Waiting for relay'
    const origin = item.segments.find(segment => segment.role === 'origin')
    const destination = item.segments.find(segment => segment.role === 'destination')
    if (item.source === 'zcash-v1' && intentsRelay) {
      if (destination?.status === 'confirming' && destination.evidence?.transactionHash) {
        return { label: 'Destination confirming', tone: 'neutral' }
      }
      if (relay.status === 'confirming') return { label: waitingLabel, tone: 'neutral' }
      if (origin?.status === 'final') return { label: waitingLabel, tone: 'neutral' }
      if (origin?.status === 'broadcast') return { label: 'Source submitted', tone: 'neutral' }
      return getLifecycleStatusPresentation({ status: item.status })
    }
    if (destination?.status === 'confirming') {
      return { label: 'Destination confirming', tone: 'neutral' }
    }
    if (destination?.status === 'broadcast') {
      return { label: 'Destination sent', tone: 'neutral' }
    }
    if (relay.status === 'final') return { label: 'Finalizing', tone: 'neutral' }
    if (relay.status === 'confirming' || relay.status === 'broadcast') {
      return {
        label: intentsRelay ? 'Intents processing' : 'Cross-chain processing',
        tone: 'neutral'
      }
    }
    if (origin?.status === 'confirming') {
      return { label: 'Deposit confirming', tone: 'neutral' }
    }
    if (origin?.status === 'final') return { label: waitingLabel, tone: 'neutral' }
    if (origin && isSignedOrderOrigin(origin) && origin.status === 'broadcast') {
      return { label: 'Order submitted', tone: 'neutral' }
    }
    if (origin?.status === 'broadcast') return { label: 'Source submitted', tone: 'neutral' }
  }
  return getLifecycleStatusPresentation({
    status: item.status,
    evidence,
    failureCode: item.failureCode,
    reconfirming: item.reconfirming
  })
}

export function getActivitySegmentStatusPresentation(
  segment: ActivitySegment,
  parent?: Pick<ActivityItem, 'status' | 'failureCode'>
): ActivityStatusPresentation {
  if (parent?.status === 'failed' && segment.status === 'created') {
    return { label: 'Not started', tone: 'neutral' }
  }
  return getLifecycleStatusPresentation({
    status: segment.status,
    evidence: segment.evidence,
    failureCode: segment.failureCode,
    reconfirming: segment.reconfirming
  })
}

function resolveShieldAuthorizationOrigin(
  item: ActivityItem,
  origin: ActivitySegment | undefined
): ActivitySegment | undefined {
  const hasShieldRelay = item.segments.some(segment => segment.role === 'relay')
  const shield = item.snapshot?.shield
  if (!hasShieldRelay || !shield || origin?.target.kind !== 'protocol') return undefined
  const mergesAuthorizationWithRelay =
    (shield.operation === 'withdraw' && item.snapshot?.direction === 'outgoing') ||
    (item.snapshot?.direction === 'self' && shield.operation !== 'swap')
  return mergesAuthorizationWithRelay ? origin : undefined
}

export function getActivityProgressSteps(
  item: ActivityItem,
  chainName: (chainId: string) => string
): readonly TransactionProgressStep[] {
  if (getSingleTransactionSwapOrigin(item)) return []
  const origin = item.segments.find(segment => segment.role === 'origin')
  const shieldSendAuthorization = resolveShieldAuthorizationOrigin(item, origin)
  return item.segments
    .filter(
      segment =>
        segment !== shieldSendAuthorization &&
        (segment.role !== 'refund' ||
          segment.status !== 'created' ||
          segment.evidence?.transactionHash !== undefined) &&
        (segment.role !== 'destination' ||
          item.failureCode !== 'refunded' ||
          segment.status !== 'created')
    )
    .map(segment => {
      if (
        shieldSendAuthorization &&
        segment.role === 'relay' &&
        shieldSendAuthorization.status !== 'final'
      ) {
        const authorizationStatus = shieldSendAuthorization.status
        return {
          id: segment.id,
          label: 'Shield processing',
          detail: segment.target.kind === 'protocol' ? segment.target.provider : undefined,
          state:
            authorizationStatus === 'failed'
              ? 'failed'
              : authorizationStatus === 'created'
                ? 'pending'
                : 'active',
          statusLabel:
            authorizationStatus === 'failed'
              ? 'Authorization failed'
              : authorizationStatus === 'created'
                ? 'Waiting for authorization'
                : 'Authorizing'
        } as const
      }
      const presentation = getActivitySegmentStatusPresentation(segment, item)
      const signedOrderSubmitted =
        isSignedOrderOrigin(segment) &&
        (segment.status === 'broadcast' ||
          segment.status === 'confirming' ||
          segment.status === 'final')
      const intentsRelay = isIntentsRelaySegment(segment, item)
      const waitingForRelay =
        segment.role === 'relay' &&
        segment.status === 'created' &&
        item.status !== 'final' &&
        item.status !== 'failed' &&
        !item.reconfirming &&
        ((origin?.status === 'final' && (segment.target.kind === 'relay' || intentsRelay)) ||
          (intentsRelay && origin && isSignedOrderOrigin(origin)))
      const legacyRelayUnverified =
        item.source === 'zcash-v1' && intentsRelay && segment.status === 'confirming'
      const waitingLabel = intentsRelay ? 'Waiting for Intents' : 'Waiting for relay'
      const state =
        segment.status === 'final' || signedOrderSubmitted
          ? 'complete'
          : segment.status === 'failed'
            ? 'failed'
            : segment.status === 'broadcast' || segment.status === 'confirming' || waitingForRelay
              ? 'active'
              : 'pending'
      return {
        id: segment.id,
        label: getActivitySegmentLabel(segment, item),
        detail:
          segment.target.kind === 'onchain'
            ? chainName(segment.target.chainId)
            : isInternalSwapProvider(segment.target.provider)
              ? undefined
              : segment.target.provider,
        state,
        statusLabel: signedOrderSubmitted
          ? 'Submitted'
          : segment.status === 'final' && segment.target.kind !== 'onchain'
            ? 'Completed'
            : waitingForRelay || legacyRelayUnverified
              ? waitingLabel
              : intentsRelay &&
                  segment.status === 'created' &&
                  (origin?.status === 'broadcast' || origin?.status === 'confirming')
                ? 'Waiting for deposit'
                : intentsRelay && segment.status === 'confirming'
                  ? 'Processing'
                  : presentation.label
      }
    })
}

function getActivityTitle(
  item: ActivityItem,
  chainId?: string,
  perspective: ActivityPerspective = {},
  route?: ActivitySwapPresentation | null
): string {
  if (item.snapshot?.shield) return getActivityAction(item, perspective, route).label
  if (isConfidentialFundingActivity(item)) return item.kind === 'swap' ? 'Swap' : 'Deposit'
  if (item.failureCode === 'refunded') return 'Refunded'
  const protocol = item.snapshot?.protocol
  if (protocol?.provider === 'rhea-cross-chain-dex' && protocol.balanceTransfer === 'withdraw')
    return getActivityAction(item, perspective, route).label
  const interaction = getActivityInteractionPresentation(item, chainId)
  if (interaction) return interaction.title
  return item.snapshot?.direction === 'incoming' && item.kind === 'transfer'
    ? 'Received'
    : KIND_LABELS[item.kind]
}

export function getActivityRowTextPresentation(
  item: ActivityItem,
  primarySymbol: string | undefined,
  rawCounterSymbol: string | undefined,
  networkName: string,
  chainId?: string,
  perspective: ActivityPerspective = {},
  route?: ActivitySwapPresentation | null,
  chainMetadata?: ReadonlyMap<string, ActivityChainMetadata>
): ActivityRowTextPresentation {
  const interaction = getActivityInteractionPresentation(item, chainId)
  const title = interaction?.title ?? getActivityTitle(item, chainId, perspective, route)
  const symbol = formatSymbol(primarySymbol)
  const counterSymbol = formatSymbol(rawCounterSymbol)
  const sender = item.snapshot?.sender?.address
  const direction = item.snapshot?.direction
  const isIncoming = item.kind === 'receive' || direction === 'incoming'
  const action = getActivityAction(item, perspective, route)
  if (isPublicSendToShield(item, perspective, route))
    return { title: 'Send', subtitle: 'To shield' }

  if (item.kind === 'shield') {
    return {
      title: perspective.viewedDomain
        ? symbol
          ? `${action.label} ${symbol}`
          : action.label
        : symbol
          ? `Shielded ${symbol}`
          : 'Shielded',
      subtitle: 'Transparent → Shielded'
    }
  }

  if (item.kind === 'swap') {
    if (item.failureCode === 'refunded') {
      return {
        title,
        subtitle: symbol ? `Returned ${symbol}` : networkName
      }
    }
    return {
      title,
      subtitle:
        symbol && counterSymbol
          ? `${symbol} → ${counterSymbol}`
          : symbol || counterSymbol || networkName
    }
  }

  if (interaction) {
    const addressLabel = interaction.targetAddress
      ? (getActivityAddressAlias(chainId, interaction.targetAddress) ??
        formatSortAddress(interaction.targetAddress))
      : null
    return {
      title,
      subtitle: addressLabel ? `${interaction.targetLabel}: ${addressLabel}` : networkName
    }
  }

  const incomingPerspective =
    action.side === 'destination' || (action.side === 'none' && isIncoming)
  const counterparty = incomingPerspective ? sender : getActivityTransferRecipient(item)
  const counterpartyChainId = incomingPerspective
    ? item.snapshot?.sender?.chainId
    : item.snapshot?.recipient?.chainId
  const counterpartyLabel = incomingPerspective ? 'From' : 'To'
  const defaultSubtitle = counterparty
    ? `${counterpartyLabel}: ${getActivityAddressAlias(counterpartyChainId, counterparty) ?? formatSortAddress(counterparty)}`
    : networkName
  if (perspective.viewedDomain === 'shield' && action.label === 'Receive') {
    return { title: action.label, subtitle: defaultSubtitle }
  }
  return {
    title: symbol
      ? `${item.kind === 'transfer' && perspective.viewedDomain ? action.label : title} ${symbol}`
      : title,
    subtitle:
      item.kind === 'transfer' && action.label === 'Send' && !incomingPerspective
        ? (getActivitySendSubtitle(item, route, chainMetadata) ?? defaultSubtitle)
        : defaultSubtitle
  }
}

export function getActivityFailureLabel(
  failureCode: TransactionFailureCode,
  evidence?: TransactionSegmentEvidence,
  source?: ActivityItem['source'],
  snapshot?: TransactionIntentSnapshot
): string {
  if (failureCode === 'relay-failed' && snapshot?.shield?.errorStatus === 'APP_FEE_REJECTED_2002') {
    return 'Fee does not match'
  }
  if (failureCode === 'expired' && source === 'zcash-v1') {
    return 'Expired before it was mined'
  }
  if (failureCode === 'dropped' && evidence?.replacementTransactionHash) {
    return 'Replaced by a confirmed transaction'
  }
  return FAILURE_LABELS[failureCode]
}

export function getActivityExternalReferenceLabel(segment: ActivitySegment): string {
  if (segment.target.kind === 'relay') return 'Relay reference'
  if (segment.target.kind === 'protocol') return 'Protocol reference'
  if (
    segment.failureCode === 'dropped' &&
    segment.evidence?.replacementTransactionHash !== undefined &&
    BITCOIN_OUTPOINT_REFERENCE_PATTERN.test(segment.evidence.externalReference ?? '')
  ) {
    return 'Spent input'
  }
  return 'Network reference'
}
