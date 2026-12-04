import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  isEvmSpeedUpReplacement,
  isKnownNonMinedEvmFailure,
  parseTransactionGraph,
  parseTransactionId,
  parseTransactionIntentSnapshot,
  parseTransactionSegmentEvidence,
  parseTransactionSegmentTarget,
  TRANSACTION_FAILURE_CODES,
  TRANSACTION_KINDS,
  TRANSACTION_LIFECYCLE_STATUSES,
  TRANSACTION_SEGMENT_ROLES,
  type TransactionFailureCode,
  type TransactionGraph,
  type TransactionKind,
  type TransactionLifecycleStatus,
  type TransactionSegmentRole
} from '@/core/transactions/domain'
import type {
  ActivityCompleteness,
  ActivityItem,
  ActivityReadModel,
  ActivityScope,
  ActivitySource
} from './activity-types'
import {
  ACTIVITY_CANCELLATION_STATUSES,
  ACTIVITY_SOURCES,
  MAX_ZCASH_ACTIVITY_DISCOVERIES
} from './activity-types'

export const ACTIVITY_READ_LIMITS = Object.freeze({
  sourceItems: 10_200,
  resultItems: 2_000
})

const SOURCE_PRIORITY: Readonly<Record<ActivitySource, number>> = Object.freeze({
  'zcash-v1': 3,
  'wallet-v2': 2,
  rpc: 1
})

const ACTIVITY_COMPLETENESS = Object.freeze(['complete', 'partial'] as const)
const ACTIVITY_STRING_LIMIT = 512
const ACTIVITY_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = []
): boolean {
  const allowed = new Set([...required, ...optional])
  return (
    required.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    Object.keys(value).every(key => allowed.has(key))
  )
}

function parseBoundedString(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    value.length > ACTIVITY_STRING_LIMIT ||
    ACTIVITY_CONTROL_CHARACTERS.test(value)
  ) {
    throw new Error(`${label} must be a bounded non-empty string`)
  }
  return value
}

function parseNonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`)
  }
  return value
}

function parseFailureCode(value: unknown, label: string): TransactionFailureCode {
  if (
    typeof value !== 'string' ||
    !TRANSACTION_FAILURE_CODES.includes(value as TransactionFailureCode)
  ) {
    throw new Error(`Invalid ${label}`)
  }
  return value as TransactionFailureCode
}

function parseScope(value: unknown): ActivityScope {
  if (!isRecord(value) || !hasExactKeys(value, ['keyDomainId', 'accountId'])) {
    throw new Error('Invalid Activity scope')
  }
  return Object.freeze({
    keyDomainId: parseKeyDomainId(value.keyDomainId),
    accountId: parseAccountId(value.accountId)
  })
}

function parseAssetDomains(value: unknown, source: ActivitySource): ActivityItem['assetDomains'] {
  if (value === undefined) return undefined
  if (
    source !== 'zcash-v1' ||
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 2 ||
    value.some(domain => domain !== 'public' && domain !== 'shield') ||
    new Set(value).size !== value.length
  ) {
    throw new Error('Invalid Activity asset domains')
  }
  return Object.freeze([...value] as ('public' | 'shield')[])
}

function scopesMatch(left: ActivityScope, right: ActivityScope): boolean {
  return left.keyDomainId === right.keyDomainId && left.accountId === right.accountId
}

function assertReconfirming(
  status: TransactionLifecycleStatus,
  reconfirming: unknown,
  label: string
): void {
  if (reconfirming !== undefined && reconfirming !== true) {
    throw new Error(`${label} reconfirming must be true when present`)
  }
  if (reconfirming === true && status !== 'broadcast' && status !== 'confirming') {
    throw new Error(`${label} reconfirming requires a broadcast or confirming status`)
  }
}

export function inferPrivateExecutionAddressFromLocalGraphs(
  graphs: readonly TransactionGraph[],
  scope: ActivityScope,
  mainAddress: string
): string | null {
  if (!/^0x[0-9a-fA-F]{40}$/.test(mainAddress)) return null
  const candidates = new Set<string>()
  for (const graph of graphs) {
    if (!scopesMatch(graph.root.scope, scope)) continue
    const intent = graph.root.intent
    const sender = intent?.sender
    if (
      !intent?.evm ||
      intent.direction === 'incoming' ||
      !sender?.chainId.startsWith('eip155:') ||
      !/^0x[0-9a-fA-F]{40}$/.test(sender.address) ||
      !graph.segments.some(
        segment =>
          segment.role === 'origin' &&
          segment.target.kind === 'onchain' &&
          segment.target.chainId === sender.chainId
      )
    ) {
      continue
    }
    const address = sender.address.toLowerCase()
    if (address !== mainAddress.toLowerCase()) candidates.add(address)
  }
  return candidates.size === 1 ? [...candidates][0] : null
}

export function mapTransactionGraphToActivityItem(
  value: TransactionGraph,
  privateExecutionAddresses: ReadonlySet<string> = new Set()
): ActivityItem {
  const graph = parseTransactionGraph(value)
  const senderAddress = graph.root.intent?.sender?.address.toLowerCase()
  const recipientAddress = graph.root.intent?.recipient?.address.toLowerCase()
  const protocol = graph.root.intent?.protocol
  // Wallet-originated activity belongs to the signer, even when the recipient is another owned account.
  const privateExecution =
    (protocol?.provider === 'rhea-cross-chain-dex' && protocol.balanceTransfer === 'withdraw') ||
    (graph.root.intent?.direction !== 'incoming' && senderAddress !== undefined
      ? privateExecutionAddresses.has(senderAddress)
      : (senderAddress !== undefined && privateExecutionAddresses.has(senderAddress)) ||
        (recipientAddress !== undefined && privateExecutionAddresses.has(recipientAddress)))
  return Object.freeze({
    id: graph.root.id,
    source: 'wallet-v2',
    ...(privateExecution ? { accountMode: 'private' as const } : {}),
    scope: graph.root.scope,
    kind: graph.root.kind,
    status: graph.root.status,
    ...(graph.root.intent === undefined
      ? {}
      : {
          snapshot: graph.root.intent
        }),
    segments: Object.freeze(
      graph.segments.map(segment =>
        Object.freeze({
          id: segment.id,
          role: segment.role,
          target: segment.target,
          status: segment.status,
          ...(segment.evidence === undefined
            ? {}
            : {
                evidence:
                  graph.root.status === 'failed' ||
                  graph.root.reconfirming === true ||
                  segment.evidence.replacementTransactionHash !== undefined ||
                  segment.reconfirming === true
                    ? withoutAssetEffects(segment.evidence)
                    : segment.evidence
              }),
          ...(segment.failure === undefined ? {} : { failureCode: segment.failure.code }),
          ...(segment.reconfirming === true ? { reconfirming: true as const } : {})
        })
      )
    ),
    completeness: graph.root.intent === undefined ? 'partial' : 'complete',
    createdAt: graph.root.createdAt,
    updatedAt: graph.root.updatedAt,
    ...(graph.root.failure === undefined ? {} : { failureCode: graph.root.failure.code }),
    ...(graph.root.reconfirming === true ? { reconfirming: true as const } : {})
  })
}

function withoutAssetEffects(evidence: NonNullable<ActivityItem['segments'][number]['evidence']>) {
  const { assetEffects: _assetEffects, ...rest } = evidence
  return Object.freeze(rest)
}

function preferredAssetEffects(
  primary: NonNullable<ActivityItem['segments'][number]['evidence']>['assetEffects'],
  rpc: NonNullable<ActivityItem['segments'][number]['evidence']>['assetEffects']
) {
  if (!primary) return rpc
  if (!rpc) return primary
  if (primary.source !== rpc.source) return primary.source === 'receipt' ? primary : rpc
  return primary.completeness === 'complete' ? primary : rpc
}

function normalizeHexHash(chainId: string, hash: string): string {
  const namespace = chainId.slice(0, chainId.indexOf(':'))
  return (namespace === 'eip155' || namespace === 'bip122') && /^(?:0x)?[0-9a-fA-F]+$/.test(hash)
    ? hash.toLowerCase()
    : hash
}

export function isActivityReceive(item: ActivityItem): boolean {
  return (
    item.kind === 'receive' || (item.kind === 'transfer' && item.snapshot?.direction === 'incoming')
  )
}

function activityRecordKey(item: ActivityItem): string {
  return `${item.source}:${item.id}`
}

export function mergeActivityHistoryItems(
  previous: readonly ActivityItem[],
  incoming: readonly ActivityItem[],
  limit?: number
): readonly ActivityItem[] {
  const latest = new Map<string, ActivityItem>()
  for (const items of [previous, incoming]) {
    for (const item of items) {
      const key = activityRecordKey(item)
      const existing = latest.get(key)
      if (!existing || item.updatedAt >= existing.updatedAt) latest.set(key, item)
    }
  }
  const sorted = [...latest.values()].sort(
    (left, right) =>
      right.updatedAt - left.updatedAt ||
      right.createdAt - left.createdAt ||
      left.id.localeCompare(right.id)
  )
  return Object.freeze(limit === undefined ? sorted : sorted.slice(0, limit))
}

function itemIdentityKeys(item: ActivityItem): readonly string[] {
  const keys = [`source:${activityRecordKey(item)}`]
  if (isActivityReceive(item)) return keys
  for (const segment of item.segments) {
    if (segment.target.kind !== 'onchain' || !segment.evidence?.transactionHash) continue
    if (item.segments.length > 1 && segment.role !== 'origin') {
      continue
    }
    const namespace = segment.target.chainId.split(':', 1)[0]
    const mode =
      namespace === 'eip155' || namespace === 'near'
        ? `:${item.accountMode ?? 'main'}`
        : item.source === 'zcash-v1' && item.assetDomains?.[0] === 'shield'
          ? ':shield'
          : ''
    keys.push(
      `hash:${segment.target.chainId}:${normalizeHexHash(
        segment.target.chainId,
        segment.evidence.transactionHash
      )}${mode}`
    )
  }
  return Object.freeze(keys)
}

function reconcileRpcDuplicate(primary: ActivityItem, rpc: ActivityItem): ActivityItem {
  if (primary.source !== 'wallet-v2' || rpc.source !== 'rpc') return primary
  const kind = primary.kind === 'contract-call' && rpc.kind === 'approve' ? 'approve' : primary.kind
  const rpcTerminal = rpc.status === 'final' || rpc.status === 'failed'
  if (
    !rpcTerminal ||
    primary.status === 'failed' ||
    (primary.status === 'final' && rpc.status === 'failed') ||
    primary.reconfirming === true ||
    primary.segments.some(segment => segment.evidence?.replacementTransactionHash !== undefined) ||
    primary.segments.length !== 1 ||
    rpc.segments.length !== 1
  ) {
    return kind === primary.kind ? primary : Object.freeze({ ...primary, kind })
  }
  const primarySegment = primary.segments[0]
  const rpcSegment = rpc.segments[0]
  if (
    primarySegment.reconfirming === true ||
    primarySegment.target.kind !== 'onchain' ||
    rpcSegment.target.kind !== 'onchain' ||
    primarySegment.target.chainId !== rpcSegment.target.chainId ||
    !primarySegment.evidence?.transactionHash ||
    !rpcSegment.evidence?.transactionHash ||
    normalizeHexHash(primarySegment.target.chainId, primarySegment.evidence.transactionHash) !==
      normalizeHexHash(rpcSegment.target.chainId, rpcSegment.evidence.transactionHash)
  ) {
    return kind === primary.kind ? primary : Object.freeze({ ...primary, kind })
  }
  if (
    primarySegment.evidence.assetEffects?.source === 'receipt' &&
    ((primarySegment.evidence.blockHash !== undefined &&
      rpcSegment.evidence.blockHash !== undefined &&
      primarySegment.evidence.blockHash.toLowerCase() !==
        rpcSegment.evidence.blockHash.toLowerCase()) ||
      (primarySegment.evidence.blockHeight !== undefined &&
        rpcSegment.evidence.blockHeight !== undefined &&
        primarySegment.evidence.blockHeight !== rpcSegment.evidence.blockHeight))
  ) {
    return primary
  }

  const {
    failureCode: _segmentFailure,
    reconfirming: _segmentReconfirming,
    ...segment
  } = primarySegment
  const { failureCode: _itemFailure, reconfirming: _itemReconfirming, ...item } = primary
  const failureCode = rpc.status === 'failed' ? (rpc.failureCode ?? 'unknown') : undefined
  const effects =
    rpc.status === 'final' && primary.reconfirming !== true && primarySegment.reconfirming !== true
      ? preferredAssetEffects(
          primarySegment.evidence.assetEffects,
          rpcSegment.evidence.assetEffects
        )
      : undefined
  const { assetEffects: _primaryEffects, ...primaryEvidence } = primarySegment.evidence
  const { assetEffects: _rpcEffects, ...rpcEvidence } = rpcSegment.evidence
  return Object.freeze({
    ...item,
    kind,
    status: rpc.status,
    segments: Object.freeze([
      Object.freeze({
        ...segment,
        status: rpc.status,
        evidence: Object.freeze({
          ...primaryEvidence,
          ...rpcEvidence,
          ...(effects === undefined ? {} : { assetEffects: effects })
        }),
        ...(failureCode === undefined ? {} : { failureCode })
      })
    ]),
    updatedAt: primary.updatedAt,
    ...(failureCode === undefined ? {} : { failureCode })
  })
}

function assertItem(item: ActivityItem, scope: ActivityScope): void {
  if (!scopesMatch(item.scope, scope)) {
    throw new Error('Activity item does not match the requested Account scope')
  }
  parseAssetDomains(item.assetDomains, item.source)
  if (
    item.cancellationStatus !== undefined &&
    (!isActivityCancellationStatus(item.cancellationStatus) ||
      item.source !== 'wallet-v2' ||
      item.kind === 'cancel' ||
      !item.segments.some(segment => isEvmOrigin(segment)))
  ) {
    throw new Error('Invalid Activity cancellation status')
  }
  if (
    item.evmReplacement &&
    (item.source !== 'wallet-v2' ||
      item.kind === 'cancel' ||
      item.evmReplacement.id === item.id ||
      !item.segments.some(isEvmOrigin))
  ) {
    throw new Error('Invalid Activity EVM replacement')
  }
  if (
    !Number.isSafeInteger(item.createdAt) ||
    item.createdAt < 0 ||
    !Number.isSafeInteger(item.updatedAt) ||
    item.updatedAt < item.createdAt
  ) {
    throw new Error('Invalid Activity item timestamp')
  }
  if (item.segments.length > 32) {
    throw new Error('Activity item segment limit exceeded')
  }
  if (item.completeness === 'complete' && item.snapshot === undefined) {
    throw new Error('Complete Activity item requires a snapshot')
  }
  assertReconfirming(item.status, item.reconfirming, 'Activity item')
  for (const segment of item.segments) {
    assertReconfirming(segment.status, segment.reconfirming, 'Activity segment')
    if (segment.evidence?.assetEffects) {
      if (!segment.evidence.transactionHash || segment.target.kind !== 'onchain') {
        throw new Error('Activity asset effects require an onchain transaction hash')
      }
      for (const change of segment.evidence.assetEffects.changes) {
        if (!change.assetId.startsWith(`${segment.target.chainId}/`)) {
          throw new Error('Activity asset effect chain does not match segment')
        }
      }
    }
  }
}

function isUnbroadcastUserCancellation(item: ActivityItem): boolean {
  if (
    item.status !== 'failed' ||
    (item.failureCode !== 'user-rejected' && item.failureCode !== 'cancelled')
  ) {
    return false
  }
  if (
    item.failureCode === 'cancelled' &&
    item.segments.some(
      segment =>
        segment.role === 'relay' &&
        segment.target.kind === 'protocol' &&
        segment.target.provider === 'Confidential Intents' &&
        segment.failureCode === 'cancelled'
    )
  ) {
    return false
  }
  return item.segments.every(segment => segment.evidence?.transactionHash === undefined)
}

function parseActivitySegment(value: unknown): ActivityItem['segments'][number] {
  if (
    !isRecord(value) ||
    !hasExactKeys(
      value,
      ['id', 'role', 'target', 'status'],
      ['evidence', 'failureCode', 'reconfirming']
    ) ||
    typeof value.role !== 'string' ||
    !TRANSACTION_SEGMENT_ROLES.includes(value.role as TransactionSegmentRole) ||
    typeof value.status !== 'string' ||
    !TRANSACTION_LIFECYCLE_STATUSES.includes(value.status as TransactionLifecycleStatus) ||
    (value.reconfirming !== undefined && value.reconfirming !== true)
  ) {
    throw new Error('Invalid Activity segment')
  }
  const status = value.status as TransactionLifecycleStatus
  const failureCode =
    value.failureCode === undefined
      ? undefined
      : parseFailureCode(value.failureCode, 'Activity segment failure code')
  if ((status === 'failed') !== (failureCode !== undefined)) {
    throw new Error('Activity segment failure does not match its status')
  }
  const target = parseTransactionSegmentTarget(value.target)
  const evidence =
    value.evidence === undefined ? undefined : parseTransactionSegmentEvidence(value.evidence)
  if (evidence?.assetEffects) {
    if (
      target.kind !== 'onchain' ||
      evidence.assetEffects.changes.some(change => !change.assetId.startsWith(`${target.chainId}/`))
    ) {
      throw new Error('Activity asset effect chain does not match segment')
    }
  }
  return Object.freeze({
    id: parseBoundedString(value.id, 'Activity segment ID'),
    role: value.role as TransactionSegmentRole,
    target,
    status,
    ...(evidence === undefined ? {} : { evidence }),
    ...(failureCode === undefined ? {} : { failureCode }),
    ...(value.reconfirming === true ? { reconfirming: true as const } : {})
  })
}

export function parseActivityItem(value: unknown, scope: ActivityScope): ActivityItem {
  if (
    !isRecord(value) ||
    !hasExactKeys(
      value,
      [
        'id',
        'source',
        'scope',
        'kind',
        'status',
        'segments',
        'completeness',
        'createdAt',
        'updatedAt'
      ],
      [
        'snapshot',
        'failureCode',
        'reconfirming',
        'accountMode',
        'assetDomains',
        'cancellationStatus',
        'evmReplacement'
      ]
    ) ||
    typeof value.source !== 'string' ||
    !ACTIVITY_SOURCES.includes(value.source as ActivitySource) ||
    typeof value.kind !== 'string' ||
    !TRANSACTION_KINDS.includes(value.kind as TransactionKind) ||
    typeof value.status !== 'string' ||
    !TRANSACTION_LIFECYCLE_STATUSES.includes(value.status as TransactionLifecycleStatus) ||
    typeof value.completeness !== 'string' ||
    !ACTIVITY_COMPLETENESS.includes(value.completeness as ActivityCompleteness) ||
    !Array.isArray(value.segments) ||
    value.segments.length > 32 ||
    (value.reconfirming !== undefined && value.reconfirming !== true) ||
    (value.cancellationStatus !== undefined &&
      !isActivityCancellationStatus(value.cancellationStatus))
  ) {
    throw new Error('Invalid Activity item')
  }
  if (value.accountMode !== undefined && value.accountMode !== 'private') {
    throw new Error('Invalid Activity account mode')
  }
  const itemScope = parseScope(value.scope)
  if (!scopesMatch(itemScope, scope)) {
    throw new Error('Activity item does not match the read model scope')
  }
  const status = value.status as TransactionLifecycleStatus
  const source = value.source as ActivitySource
  const completeness = value.completeness as ActivityCompleteness
  const assetDomains = parseAssetDomains(value.assetDomains, source)
  const snapshot =
    value.snapshot === undefined ? undefined : parseTransactionIntentSnapshot(value.snapshot)
  if (completeness === 'complete' && snapshot === undefined) {
    throw new Error('Complete Activity item requires a snapshot')
  }
  const failureCode =
    value.failureCode === undefined
      ? undefined
      : parseFailureCode(value.failureCode, 'Activity failure code')
  if ((status === 'failed') !== (failureCode !== undefined)) {
    throw new Error('Activity failure does not match its status')
  }
  const createdAt = parseNonNegativeInteger(value.createdAt, 'Activity createdAt')
  const updatedAt = parseNonNegativeInteger(value.updatedAt, 'Activity updatedAt')
  if (updatedAt < createdAt) throw new Error('Activity updatedAt precedes createdAt')
  const segments = Object.freeze(value.segments.map(parseActivitySegment))
  if (new Set(segments.map(segment => segment.id)).size !== segments.length) {
    throw new Error('Duplicate Activity segment ID')
  }
  const item = Object.freeze({
    id: parseBoundedString(value.id, 'Activity item ID'),
    source,
    ...(value.accountMode === 'private' ? { accountMode: 'private' as const } : {}),
    ...(assetDomains === undefined ? {} : { assetDomains }),
    scope: itemScope,
    kind: value.kind as TransactionKind,
    status,
    ...(snapshot === undefined ? {} : { snapshot }),
    segments,
    completeness,
    createdAt,
    updatedAt,
    ...(failureCode === undefined ? {} : { failureCode }),
    ...(value.reconfirming === true ? { reconfirming: true as const } : {}),
    ...(value.cancellationStatus === undefined
      ? {}
      : { cancellationStatus: value.cancellationStatus }),
    ...(value.evmReplacement === undefined
      ? {}
      : { evmReplacement: parseActivityEvmReplacement(value.evmReplacement) })
  })
  assertItem(item, scope)
  return item
}

function parseActivityEvmReplacement(value: unknown): NonNullable<ActivityItem['evmReplacement']> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['id', 'action', 'status']) ||
    (value.action !== 'cancel' && value.action !== 'speed-up') ||
    (value.status !== 'signed' && value.status !== 'broadcast' && value.status !== 'confirming')
  ) {
    throw new Error('Invalid Activity EVM replacement')
  }
  return Object.freeze({
    id: parseTransactionId(value.id),
    action: value.action,
    status: value.status
  })
}

function isActivityCancellationStatus(
  value: unknown
): value is NonNullable<ActivityItem['cancellationStatus']> {
  return ACTIVITY_CANCELLATION_STATUSES.some(status => status === value)
}

function isEvmOrigin(segment: ActivityItem['segments'][number]): boolean {
  return (
    segment.role === 'origin' &&
    segment.target.kind === 'onchain' &&
    segment.target.chainId.startsWith('eip155:')
  )
}

export function parseActivityReadModel(value: unknown): ActivityReadModel {
  if (
    !isRecord(value) ||
    !hasExactKeys(
      value,
      ['scope', 'items', 'partialItemCount'],
      ['hasMore', 'zcashDiscoveryTxids']
    ) ||
    !Array.isArray(value.items) ||
    value.items.length > ACTIVITY_READ_LIMITS.resultItems
  ) {
    throw new Error('Invalid Activity read model')
  }
  const scope = parseScope(value.scope)
  const items = Object.freeze(value.items.map(item => parseActivityItem(item, scope)))
  const partialItemCount = parseNonNegativeInteger(
    value.partialItemCount,
    'Activity partial item count'
  )
  if (partialItemCount !== items.filter(item => item.completeness === 'partial').length) {
    throw new Error('Activity partial item count does not match its items')
  }
  if (new Set(items.map(activityRecordKey)).size !== items.length) {
    throw new Error('Duplicate Activity item ID')
  }
  if (value.hasMore !== undefined && typeof value.hasMore !== 'boolean') {
    throw new Error('Invalid Activity pagination state')
  }
  const discovered = value.zcashDiscoveryTxids
  if (
    discovered !== undefined &&
    (!Array.isArray(discovered) ||
      discovered.length > MAX_ZCASH_ACTIVITY_DISCOVERIES ||
      !discovered.every(txid => typeof txid === 'string' && /^[a-f0-9]{64}$/.test(txid)) ||
      new Set(discovered).size !== discovered.length)
  ) {
    throw new Error('Invalid Zcash Activity discoveries')
  }
  return Object.freeze({
    scope,
    items,
    partialItemCount,
    ...(discovered === undefined ? {} : { zcashDiscoveryTxids: Object.freeze([...discovered]) }),
    ...(value.hasMore === undefined ? {} : { hasMore: value.hasMore })
  })
}

export function buildActivityReadModel(input: {
  readonly scope: ActivityScope
  readonly localGraphs: readonly TransactionGraph[]
  readonly supplementalItems?: readonly ActivityItem[]
  readonly privateExecutionAddresses?: readonly string[]
  readonly limit?: number
  readonly hasMore?: boolean
}): ActivityReadModel {
  const scope = parseScope(input.scope)
  const supplementalItems = input.supplementalItems ?? []
  if (
    input.localGraphs.length > ACTIVITY_READ_LIMITS.sourceItems ||
    supplementalItems.length > ACTIVITY_READ_LIMITS.sourceItems
  ) {
    throw new Error('Activity source item limit exceeded')
  }
  const limit = input.limit ?? 50
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > ACTIVITY_READ_LIMITS.resultItems) {
    throw new Error('Activity result limit is out of range')
  }

  const privateAddressValues = input.privateExecutionAddresses ?? []
  if (
    privateAddressValues.length > 32 ||
    privateAddressValues.some(address => !/^(?:0x[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(address))
  ) {
    throw new Error('Invalid Activity Private Execution Address set')
  }
  const privateExecutionAddresses = new Set(
    privateAddressValues.map(address => address.toLowerCase())
  )
  const confirmedSpeedUps = new Map<string, TransactionGraph[]>()
  const activeReplacements = new Map<string, TransactionGraph>()
  const replacementUpdates = new Map<string, number>()
  const failedCancellationHashes = new Map<string, Set<string>>()
  const hiddenEvmReplacements = new Set<string>()
  const hiddenEvmReplacementKeys = new Set<string>()
  const originals = new Map(input.localGraphs.map(graph => [graph.root.id, graph]))
  const cancellations = new Map<
    string,
    Map<
      string,
      {
        readonly status: NonNullable<ActivityItem['cancellationStatus']>
        readonly createdAt: number
      }
    >
  >()
  for (const graph of input.localGraphs) {
    const { id, kind, scope: graphScope, relation, status, createdAt } = graph.root
    if (relation?.kind !== 'replacement-of') continue
    const origin = graph.segments.find(isEvmOrigin)
    if (id === relation.transactionId || !scopesMatch(graphScope, scope) || !origin) continue
    const original = originals.get(relation.transactionId)
    const originalOrigin = original?.segments.find(isEvmOrigin)
    if (
      original &&
      originalOrigin?.target.kind === 'onchain' &&
      origin.target.kind === 'onchain' &&
      originalOrigin.target.chainId === origin.target.chainId &&
      (kind === 'cancel' || isEvmSpeedUpReplacement(original, graph)) &&
      origin.evidence?.transactionHash
    ) {
      replacementUpdates.set(
        original.root.id,
        Math.max(
          replacementUpdates.get(original.root.id) ?? original.root.updatedAt,
          graph.root.updatedAt
        )
      )
      if (status === 'signed' || status === 'broadcast' || status === 'confirming') {
        const previous = activeReplacements.get(original.root.id)
        if (!previous || createdAt > previous.root.createdAt) {
          activeReplacements.set(original.root.id, graph)
        }
      }
    }
    hiddenEvmReplacements.add(id)
    for (const key of itemIdentityKeys(
      mapTransactionGraphToActivityItem(graph, privateExecutionAddresses)
    )) {
      if (key.startsWith('hash:')) hiddenEvmReplacementKeys.add(key)
    }
    if (kind === 'cancel') {
      if (
        origin?.target.kind === 'onchain' &&
        origin.evidence?.transactionHash &&
        isActivityCancellationStatus(status)
      ) {
        const byChain = cancellations.get(relation.transactionId) ?? new Map()
        const previous = byChain.get(origin.target.chainId)
        if (!previous || createdAt > previous.createdAt) {
          byChain.set(origin.target.chainId, { status, createdAt })
          cancellations.set(relation.transactionId, byChain)
        }
        const winningHash = origin.evidence.replacementTransactionHash?.toLowerCase()
        if (
          originalOrigin?.target.kind === 'onchain' &&
          originalOrigin.target.chainId === origin.target.chainId &&
          (isKnownNonMinedEvmFailure(graph) ||
            (status === 'failed' &&
              origin.failure?.code === 'dropped' &&
              originalOrigin.status === 'final' &&
              winningHash !== undefined &&
              winningHash === originalOrigin.evidence?.transactionHash?.toLowerCase()))
        ) {
          const hashes = failedCancellationHashes.get(relation.transactionId) ?? new Set<string>()
          hashes.add(origin.evidence.transactionHash.toLowerCase())
          failedCancellationHashes.set(relation.transactionId, hashes)
        }
      }
      continue
    }
    if (status !== 'final') continue
    const linked = confirmedSpeedUps.get(relation.transactionId) ?? []
    linked.push(graph)
    confirmedSpeedUps.set(relation.transactionId, linked)
  }
  const candidates = [
    ...input.localGraphs
      .filter(graph => !hiddenEvmReplacements.has(graph.root.id))
      .map(graph => {
        const originalItem = mapTransactionGraphToActivityItem(graph, privateExecutionAddresses)
        const origin = graph.segments.find(segment => segment.role === 'origin')
        const cancellation =
          origin?.target.kind === 'onchain' && graph.root.kind !== 'cancel'
            ? cancellations.get(graph.root.id)?.get(origin.target.chainId)
            : undefined
        let item = cancellation
          ? Object.freeze({ ...originalItem, cancellationStatus: cancellation.status })
          : originalItem
        const replacementUpdatedAt = replacementUpdates.get(graph.root.id)
        if (replacementUpdatedAt !== undefined && replacementUpdatedAt > item.updatedAt) {
          item = Object.freeze({ ...item, updatedAt: replacementUpdatedAt })
        }
        const replacementHash = origin?.evidence?.replacementTransactionHash
        if (
          origin &&
          replacementHash &&
          failedCancellationHashes.get(graph.root.id)?.has(replacementHash.toLowerCase())
        ) {
          item = Object.freeze({
            ...item,
            segments: Object.freeze(
              item.segments.map(segment => {
                if (segment.id !== origin.id || !segment.evidence) return segment
                const { replacementTransactionHash: _failedHash, ...evidence } = segment.evidence
                return Object.freeze({ ...segment, evidence: Object.freeze(evidence) })
              })
            )
          })
        }
        const activeReplacement = activeReplacements.get(graph.root.id)?.root
        if (
          activeReplacement?.status === 'signed' ||
          activeReplacement?.status === 'broadcast' ||
          activeReplacement?.status === 'confirming'
        ) {
          item = Object.freeze({
            ...item,
            evmReplacement: Object.freeze({
              id: activeReplacement.id,
              action:
                activeReplacement.kind === 'cancel' ? ('cancel' as const) : ('speed-up' as const),
              status: activeReplacement.status
            })
          })
        }
        if (origin?.status !== 'final' || !replacementHash || !item.snapshot) return item
        const replacement = confirmedSpeedUps.get(graph.root.id)?.find(candidate => {
          const replacementOrigin = candidate.segments.find(segment => segment.role === 'origin')
          return (
            replacementOrigin?.status === 'final' &&
            replacementOrigin.evidence?.transactionHash?.toLowerCase() ===
              replacementHash.toLowerCase() &&
            isEvmSpeedUpReplacement(graph, candidate)
          )
        })
        const next = replacement?.root.intent
        const fee = next?.feeLimit
        const transaction = next?.evm?.unsignedTransaction
        if (!fee || !transaction || fee.assetId !== item.snapshot.feeLimit?.assetId) return item
        const maxFeePerGas =
          transaction.type === 'legacy' ? transaction.gasPrice : transaction.maxFeePerGas
        if (fee.amountRaw !== (BigInt(transaction.gasLimit) * BigInt(maxFeePerGas)).toString()) {
          return item
        }
        // The stored intent remains immutable; only the displayed maximum reflects the confirmed replacement.
        return Object.freeze({
          ...item,
          snapshot: Object.freeze({ ...item.snapshot, feeLimit: fee, evm: next.evm })
        })
      })
      .filter(item => !isUnbroadcastUserCancellation(item)),
    ...supplementalItems.filter(
      item =>
        !scopesMatch(item.scope, scope) ||
        !itemIdentityKeys(item).some(key => hiddenEvmReplacementKeys.has(key))
    )
  ]
  for (const item of candidates) assertItem(item, scope)
  candidates.sort(
    (left, right) =>
      SOURCE_PRIORITY[right.source] - SOURCE_PRIORITY[left.source] ||
      right.updatedAt - left.updatedAt ||
      right.createdAt - left.createdAt ||
      left.id.localeCompare(right.id)
  )

  const identityIndexes = new Map<string, number>()
  const deduplicated: ActivityItem[] = []
  for (const item of candidates) {
    const keys = itemIdentityKeys(item)
    const duplicateIndex = keys.reduce<number | undefined>(
      (found, key) => found ?? identityIndexes.get(key),
      undefined
    )
    if (duplicateIndex !== undefined) {
      const reconciled = reconcileRpcDuplicate(deduplicated[duplicateIndex], item)
      assertItem(reconciled, scope)
      deduplicated[duplicateIndex] = reconciled
      continue
    }
    const index = deduplicated.length
    keys.forEach(key => identityIndexes.set(key, index))
    deduplicated.push(item)
  }
  deduplicated.sort(
    (left, right) =>
      right.createdAt - left.createdAt ||
      right.updatedAt - left.updatedAt ||
      left.id.localeCompare(right.id)
  )
  const items = Object.freeze(deduplicated.slice(0, limit))
  return Object.freeze({
    scope,
    items,
    partialItemCount: items.filter(item => item.completeness === 'partial').length,
    ...(input.hasMore || deduplicated.length > limit ? { hasMore: true } : {})
  })
}
