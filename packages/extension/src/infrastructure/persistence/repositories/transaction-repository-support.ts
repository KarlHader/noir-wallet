import { parseAccountId, type AccountId } from '@/core/accounts/domain'
import type { ChainId } from '@/core/chains/domain'
import { parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import { parsePreparedEvmTransfer } from '@/infrastructure/chains/evm/evm-transaction-builder'
import {
  TRANSACTION_LIFECYCLE_STATUSES,
  applyTransactionSegmentEvent,
  isTerminalTransactionStatus,
  parseTransactionEventId,
  parseTransactionGraph,
  parseTransactionId,
  parseTransactionSegmentEvent,
  parseTransactionSegmentId,
  reconcileTransactionRoot,
  type TransactionAccountScope,
  type TransactionEventId,
  type TransactionGraph,
  type TransactionId,
  type TransactionLifecycleStatus,
  type TransactionSegmentEvent,
  type TransactionSegmentId
} from '@/core/transactions/domain'
import type {
  ApplyTransactionSegmentEventInput,
  BackfillConfidentialEvmOriginInput,
  BackfillConfidentialEvmOriginResult,
  TransactionListQuery,
  TransactionMutationResult
} from '@/ports/repositories'

export const TRANSACTION_REPOSITORY_LIMITS = Object.freeze({
  list: 200,
  confidentialActivity: 10_000,
  recordsPerAccount: 10_000,
  eventsPerTransaction: 10_000
})

const UNPERSISTABLE_TRANSACTION_STATUSES = new Set<TransactionLifecycleStatus>([
  'created',
  'prepared',
  'approved'
])

export interface ParsedTransactionScope {
  readonly keyDomainId: KeyDomainId
  readonly accountId: AccountId
}

export interface ParsedTransactionListQuery {
  readonly scope: ParsedTransactionScope
  readonly chainId?: string
  readonly statuses?: ReadonlySet<TransactionLifecycleStatus>
  readonly limit: number
  readonly protocolProvider?: 'Confidential Intents'
}

export interface ParsedTransactionMutation {
  readonly scope: ParsedTransactionScope
  readonly transactionId: TransactionId
  readonly segmentId: TransactionSegmentId
  readonly event: TransactionSegmentEvent
  readonly expectedRootRevision: number
  readonly expectedSegmentRevision: number
}

export function isTransactionRepositoryRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function hasOnlyTransactionRepositoryKeys(
  value: Record<string, unknown>,
  allowed: readonly string[]
): boolean {
  return Object.keys(value).every(key => allowed.includes(key))
}

export function parseTransactionRepositoryScope(value: unknown): ParsedTransactionScope {
  if (
    !isTransactionRepositoryRecord(value) ||
    Object.keys(value).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(value, 'keyDomainId') ||
    !Object.prototype.hasOwnProperty.call(value, 'accountId')
  ) {
    throw new Error('Invalid transaction Account scope')
  }
  return Object.freeze({
    keyDomainId: parseKeyDomainId(value.keyDomainId),
    accountId: parseAccountId(value.accountId)
  })
}

export function parseEvmActivityPrune(
  originChainId: ChainId,
  protectedTransactionIds: readonly TransactionId[]
) {
  const { id: chainId, namespace } = parseChainId(originChainId)
  if (namespace !== 'eip155') throw new Error('Activity pruning requires an EVM chain')
  return { chainId, protectedIds: new Set(protectedTransactionIds.map(parseTransactionId)) }
}

export function selectPrunableEvmActivity(
  graphs: readonly TransactionGraph[],
  { chainId, protectedIds }: ReturnType<typeof parseEvmActivityPrune>
): TransactionId[] {
  const activeIds = new Set(protectedIds)
  const relatedIds = new Set<TransactionId>()
  for (const graph of graphs) {
    if (
      !isTerminalTransactionStatus(graph.root.status) ||
      graph.segments.some(
        segment =>
          segment.status === 'signed' ||
          segment.status === 'broadcast' ||
          segment.status === 'confirming'
      )
    ) {
      activeIds.add(graph.root.id)
    }
    if (activeIds.has(graph.root.id) && graph.root.relation) {
      relatedIds.add(graph.root.relation.transactionId)
    }
  }

  return graphs.flatMap(graph => {
    const { id, intent, relation } = graph.root
    if (
      activeIds.has(id) ||
      relatedIds.has(id) ||
      intent?.protocol ||
      graph.segments.length !== 1
    ) {
      return []
    }

    const origins = graph.segments.filter(
      segment =>
        segment.role === 'origin' &&
        segment.target.kind === 'onchain' &&
        segment.target.chainId === chainId
    )
    if (origins.length === 0) return []
    const hasRecoveryEvidence = origins.some(({ evidence, status }) => {
      if (!evidence?.transactionHash) return false
      if (relation?.kind === 'replacement-of' && activeIds.has(relation.transactionId)) return true
      if (
        intent?.sender?.chainId !== chainId ||
        (intent.evm?.nonce === undefined &&
          !/^evm-nonce:(0|[1-9][0-9]*)$/.test(evidence.externalReference ?? ''))
      ) {
        return false
      }
      if (graph.root.status === 'failed' && evidence.blockHash === undefined) return true
      return (
        isTerminalTransactionStatus(status) &&
        evidence.blockHash !== undefined &&
        evidence.blockHeight !== undefined
      )
    })
    return hasRecoveryEvidence ? [] : [id]
  })
}

export function transactionScopeKey(scope: ParsedTransactionScope): string {
  return JSON.stringify([scope.keyDomainId, scope.accountId])
}

export function transactionGraphMatchesScope(
  graph: TransactionGraph,
  scope: ParsedTransactionScope
): boolean {
  return (
    graph.root.scope.keyDomainId === scope.keyDomainId &&
    graph.root.scope.accountId === scope.accountId
  )
}

export function backfillConfidentialEvmOrigin(
  graph: TransactionGraph | undefined,
  input: BackfillConfidentialEvmOriginInput
): BackfillConfidentialEvmOriginResult {
  const scope = parseTransactionRepositoryScope(input.scope)
  const transactionId = parseTransactionId(input.transactionId)
  if (!graph || !transactionGraphMatchesScope(graph, scope) || graph.root.id !== transactionId) {
    return { status: 'not-found' }
  }
  const revision = parseTransactionRepositoryRevision(input.expectedRootRevision, 'root revision')
  if (graph.root.revision !== revision) return { status: 'revision-conflict', graph }
  if (!Number.isSafeInteger(input.observedAt) || input.observedAt < 0) {
    throw new Error('Invalid confidential EVM origin observation time')
  }
  const prepared = parsePreparedEvmTransfer(input.preparedTransfer)
  const origin = graph.segments.find(segment => segment.role === 'origin')
  const intent = graph.root.intent
  const nonceReference = `evm-nonce:${prepared.transaction.nonce}`
  if (
    !/^tx:confidential:[^:]+$/.test(transactionId) ||
    !['signed', 'broadcast', 'confirming'].includes(graph.root.status) ||
    !intent?.shield ||
    !['deposit', 'cluster'].includes(intent.shield.operation) ||
    !['public', 'private'].includes(intent.shield.sourceDomain) ||
    origin?.target.kind !== 'onchain' ||
    !['signed', 'broadcast', 'confirming'].includes(origin.status) ||
    origin.id !== `segment:confidential:${transactionId.slice('tx:confidential:'.length)}:origin` ||
    !origin.evidence ||
    origin.target.chainId !== prepared.chainId ||
    intent.sender?.chainId !== prepared.chainId ||
    (intent.sender.address.toLowerCase() !== input.legacySenderAddress.toLowerCase() &&
      intent.sender.address.toLowerCase() !== prepared.from.toLowerCase()) ||
    intent.primaryAmount?.assetId !== prepared.assetId ||
    intent.primaryAmount.amountRaw !== prepared.amountRaw ||
    origin.evidence?.transactionHash !== input.transactionHash ||
    !/^0x[0-9a-fA-F]{64}$/.test(input.transactionHash) ||
    (origin.evidence.externalReference !== undefined &&
      origin.evidence.externalReference !== nonceReference) ||
    (intent.evm !== undefined &&
      (intent.evm.nonce !== prepared.transaction.nonce ||
        intent.sender.address.toLowerCase() !== prepared.from.toLowerCase()))
  ) {
    return { status: 'binding-conflict', graph }
  }
  const evm = {
    schemaVersion: 1 as const,
    nonce: prepared.transaction.nonce,
    maxFeePerGasWei:
      prepared.transaction.type === 'legacy'
        ? prepared.transaction.gasPrice
        : prepared.transaction.maxFeePerGas,
    maxPriorityFeePerGasWei:
      prepared.transaction.type === 'legacy' ? '0' : prepared.transaction.maxPriorityFeePerGas,
    gasLimit: prepared.transaction.gasLimit,
    ...(prepared.transaction.input.length >= 10
      ? { methodSelector: prepared.transaction.input.slice(0, 10).toLowerCase() }
      : {}),
    unsignedTransaction: prepared.transaction
  }
  if (
    intent.evm &&
    Object.entries(intent.evm).some(([key, value]) => {
      const expected = evm[key as keyof typeof evm]
      return JSON.stringify(value) !== JSON.stringify(expected)
    })
  ) {
    return { status: 'binding-conflict', graph }
  }
  if (
    intent.sender.address.toLowerCase() === prepared.from.toLowerCase() &&
    JSON.stringify(intent.evm) === JSON.stringify(evm) &&
    origin.evidence.externalReference === nonceReference
  ) {
    return { status: 'unchanged', graph }
  }
  const observedAt = Math.max(input.observedAt, graph.root.updatedAt, origin.updatedAt)
  const updated = parseTransactionGraph({
    root: {
      ...graph.root,
      intent: {
        ...intent,
        sender: { chainId: prepared.chainId, address: prepared.from },
        evm
      },
      updatedAt: observedAt,
      revision: graph.root.revision + 1
    },
    segments: graph.segments.map(segment =>
      segment.id === origin.id
        ? {
            ...segment,
            evidence: { ...segment.evidence, externalReference: nonceReference },
            updatedAt: observedAt,
            revision: segment.revision + 1
          }
        : segment
    )
  })
  return { status: 'applied', graph: updated }
}

export function assertPersistableTransactionGraph(graph: TransactionGraph): void {
  if (isExternalShieldDepositAwaitingPayment(graph)) return
  if (UNPERSISTABLE_TRANSACTION_STATUSES.has(graph.root.status)) {
    throw new Error('Transaction repository requires a signed transaction graph')
  }
  const hasSignedOrigin = graph.segments.some(segment => {
    if (segment.role !== 'origin' || UNPERSISTABLE_TRANSACTION_STATUSES.has(segment.status)) {
      return false
    }
    if (segment.target.kind === 'onchain') {
      return segment.evidence?.transactionHash !== undefined
    }
    if (
      (graph.root.kind === 'swap' ||
        (graph.root.kind === 'withdraw' &&
          (graph.root.intent?.shield?.operation === 'withdraw' ||
            graph.root.intent?.shield?.operation === 'cluster' ||
            graph.root.intent?.shield?.operation === 'confidential-transfer'))) &&
      graph.root.id.startsWith('tx:confidential:') &&
      segment.target.kind === 'protocol' &&
      segment.target.provider === 'Confidential Intents' &&
      segment.target.account === graph.root.intent?.sender?.address &&
      /^signed-payload:sha256:[0-9a-f]{64}$/.test(segment.evidence?.externalReference ?? '')
    ) {
      return true
    }
    return (
      graph.root.intent?.protocol?.provider === 'rhea-cross-chain-dex' &&
      segment.target.kind === 'relay' &&
      segment.evidence?.externalReference !== undefined
    )
  })
  if (!hasSignedOrigin) {
    throw new Error('Transaction repository requires signed origin transaction evidence')
  }
}

function isExternalShieldDepositAwaitingPayment(graph: TransactionGraph): boolean {
  const intent = graph.root.intent
  const [origin, relay, destination] = graph.segments
  const match = /^tx:confidential-external:(.+)$/.exec(graph.root.id)
  if (
    !match ||
    graph.root.status !== 'created' ||
    graph.root.kind !== 'shield' ||
    intent?.direction !== 'incoming' ||
    intent.shield?.operation !== 'deposit' ||
    intent.shield.sourceDomain !== 'public' ||
    intent.shield.destinationDomain !== 'shield' ||
    !intent.primaryAmount ||
    intent.primaryAmount.amountRaw === '0' ||
    intent.counterAmount?.assetId !== intent.primaryAmount.assetId ||
    !intent.recipient ||
    graph.segments.length !== 3 ||
    graph.root.segmentIds.length !== 3 ||
    !origin ||
    !relay ||
    !destination
  )
    return false
  const suffix = match[1]
  return (
    origin.id === `segment:confidential-external:${suffix}:origin` &&
    relay.id === `segment:confidential-external:${suffix}:relay` &&
    destination.id === `segment:confidential-external:${suffix}:destination` &&
    graph.root.segmentIds[0] === origin.id &&
    graph.root.segmentIds[1] === relay.id &&
    graph.root.segmentIds[2] === destination.id &&
    origin.role === 'origin' &&
    origin.status === 'created' &&
    origin.target.kind === 'onchain' &&
    origin.target.chainId === intent.recipient.chainId &&
    intent.primaryAmount.assetId.startsWith(`${origin.target.chainId}/`) &&
    origin.evidence?.externalReference === intent.recipient.address &&
    origin.evidence.transactionHash === undefined &&
    origin.dependsOn.length === 0 &&
    relay.role === 'relay' &&
    relay.status === 'created' &&
    relay.target.kind === 'protocol' &&
    relay.target.provider === 'Confidential Intents' &&
    /^quote:.+$/.test(relay.evidence?.externalReference ?? '') &&
    relay.dependsOn.length === 1 &&
    relay.dependsOn[0] === origin.id &&
    destination.role === 'destination' &&
    destination.status === 'created' &&
    destination.target.kind === 'protocol' &&
    destination.target.provider === 'Confidential Intents' &&
    destination.target.account === relay.target.account &&
    destination.dependsOn.length === 1 &&
    destination.dependsOn[0] === relay.id
  )
}

export function transactionGraphFingerprint(graph: TransactionGraph): string {
  return JSON.stringify(graph)
}

export function transactionEventFingerprint(value: unknown): string {
  return JSON.stringify(value)
}

export function parseTransactionRepositoryRevision(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`)
  }
  return value
}

export function parseTransactionListQuery(value: TransactionListQuery): ParsedTransactionListQuery {
  if (
    !isTransactionRepositoryRecord(value) ||
    !Object.prototype.hasOwnProperty.call(value, 'scope') ||
    !hasOnlyTransactionRepositoryKeys(value, [
      'scope',
      'chainId',
      'statuses',
      'limit',
      'protocolProvider'
    ])
  ) {
    throw new Error('Invalid transaction list query')
  }
  const scope = parseTransactionRepositoryScope(value.scope)
  const limit =
    value.limit === undefined ? 50 : parseTransactionRepositoryRevision(value.limit, 'query.limit')
  if (
    (value.protocolProvider !== undefined && value.protocolProvider !== 'Confidential Intents') ||
    limit === 0 ||
    limit >
      (value.protocolProvider === 'Confidential Intents'
        ? TRANSACTION_REPOSITORY_LIMITS.confidentialActivity
        : TRANSACTION_REPOSITORY_LIMITS.list)
  ) {
    throw new Error('Transaction query limit is out of range')
  }
  const chainId = value.chainId === undefined ? undefined : parseChainId(value.chainId).id
  let statuses: ReadonlySet<TransactionLifecycleStatus> | undefined
  if (value.statuses !== undefined) {
    if (
      !Array.isArray(value.statuses) ||
      value.statuses.length === 0 ||
      new Set(value.statuses).size !== value.statuses.length ||
      value.statuses.some(status => !TRANSACTION_LIFECYCLE_STATUSES.includes(status))
    ) {
      throw new Error('Invalid transaction status query')
    }
    statuses = new Set(value.statuses)
  }
  return Object.freeze({
    scope,
    limit,
    ...(value.protocolProvider === undefined ? {} : { protocolProvider: value.protocolProvider }),
    ...(chainId === undefined ? {} : { chainId }),
    ...(statuses === undefined ? {} : { statuses })
  })
}

export function parseTransactionMutation(
  value: ApplyTransactionSegmentEventInput
): ParsedTransactionMutation {
  if (
    !isTransactionRepositoryRecord(value) ||
    Object.keys(value).length !== 6 ||
    !hasOnlyTransactionRepositoryKeys(value, [
      'scope',
      'transactionId',
      'segmentId',
      'event',
      'expectedRootRevision',
      'expectedSegmentRevision'
    ])
  ) {
    throw new Error('Invalid transaction mutation')
  }
  return Object.freeze({
    scope: parseTransactionRepositoryScope(value.scope),
    transactionId: parseTransactionId(value.transactionId),
    segmentId: parseTransactionSegmentId(value.segmentId),
    event: parseTransactionSegmentEvent(value.event),
    expectedRootRevision: parseTransactionRepositoryRevision(
      value.expectedRootRevision,
      'expectedRootRevision'
    ),
    expectedSegmentRevision: parseTransactionRepositoryRevision(
      value.expectedSegmentRevision,
      'expectedSegmentRevision'
    )
  })
}

export function parseTransactionRepositoryIdentity(
  scope: TransactionAccountScope,
  transactionId: TransactionId
): {
  readonly scope: ParsedTransactionScope
  readonly transactionId: TransactionId
}
export function parseTransactionRepositoryIdentity(
  scope: TransactionAccountScope,
  transactionId: TransactionId,
  eventId: TransactionEventId
): {
  readonly scope: ParsedTransactionScope
  readonly transactionId: TransactionId
  readonly eventId: TransactionEventId
}
export function parseTransactionRepositoryIdentity(
  scope: TransactionAccountScope,
  transactionId: TransactionId,
  eventId?: TransactionEventId
): {
  readonly scope: ParsedTransactionScope
  readonly transactionId: TransactionId
  readonly eventId?: TransactionEventId
} {
  return Object.freeze({
    scope: parseTransactionRepositoryScope(scope),
    transactionId: parseTransactionId(transactionId),
    ...(eventId === undefined ? {} : { eventId: parseTransactionEventId(eventId) })
  })
}

export function collectKnownTransactionEvents(
  graph: TransactionGraph
): ReadonlyMap<TransactionEventId, null> {
  const events = new Map<TransactionEventId, null>()
  if (graph.root.lastEventId !== undefined) events.set(graph.root.lastEventId, null)
  for (const segment of graph.segments) {
    if (segment.lastEventId !== undefined) events.set(segment.lastEventId, null)
  }
  return events
}

export function applyParsedTransactionMutation(
  graph: TransactionGraph | undefined,
  input: ParsedTransactionMutation
): TransactionMutationResult {
  if (!graph || !transactionGraphMatchesScope(graph, input.scope)) {
    return Object.freeze({ status: 'not-found' })
  }
  const segmentIndex = graph.segments.findIndex(segment => segment.id === input.segmentId)
  if (segmentIndex < 0) {
    return Object.freeze({ status: 'not-found', graph })
  }
  const segment = graph.segments[segmentIndex]
  if (
    graph.root.revision !== input.expectedRootRevision ||
    segment.revision !== input.expectedSegmentRevision
  ) {
    return Object.freeze({ status: 'revision-conflict', graph })
  }

  const nextSegment = applyTransactionSegmentEvent(segment, input.event)
  if (nextSegment === segment) {
    return Object.freeze({ status: 'ignored-stale', graph })
  }
  const nextSegments = [...graph.segments]
  nextSegments[segmentIndex] = nextSegment
  const nextRoot = reconcileTransactionRoot(graph.root, nextSegments, {
    id: input.event.id,
    observedAt: input.event.observedAt,
    ...(input.event.cause === 'reorg' ? { allowReorg: true } : {})
  })
  const nextGraph = parseTransactionGraph({ root: nextRoot, segments: nextSegments })
  return Object.freeze({ status: 'applied', graph: nextGraph })
}
