import type { RheaSwapSignedOrderResult } from '@/core/services/rhea-swap'
import {
  createRheaSwapSignedBatchGraph,
  createRheaSwapSignedSourceGraph,
  parseTransactionEventId,
  parseTransactionId,
  parseTransactionSegmentId,
  type RheaSwapTransactionBinding,
  type TransactionAccountScope,
  type TransactionFailureCode,
  type TransactionGraph,
  type TransactionSegmentId
} from '@/core/transactions/domain'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import type { TransactionRepository } from '@/ports/repositories'
import type { RheaSwapPendingStore } from './rhea-swap-pending-store'
import type { RheaSwapService } from './rhea-swap-service'

const sourceNames = { near: 'NEAR', solana: 'Solana' } as const
type NativeChain = keyof typeof sourceNames
type NativeSource =
  | Readonly<{ chain: 'near'; hashes: readonly string[] }>
  | Readonly<{ chain: 'solana'; hash: string }>

type GraphRecord = Readonly<{
  scope: TransactionAccountScope
  quoteHandle: string
  binding: RheaSwapTransactionBinding
  graphSuffix: string
  graphCreatedAt: number
}>

export function rheaNearOriginSegmentId(suffix: string, index: number): TransactionSegmentId {
  return parseTransactionSegmentId(`segment:rhea-near:origin:${index}:${suffix}`)
}

export async function persistRheaSwapNativeGraph(
  repository: Pick<TransactionRepository, 'get' | 'create'>,
  pending: GraphRecord,
  source: NativeSource
): Promise<TransactionGraph> {
  const { chain } = source
  const { scope, quoteHandle, binding, graphSuffix, graphCreatedAt } = pending
  const transactionId = parseTransactionId(`tx:rhea-${chain}:${graphSuffix}`)
  const conflict = `RHEA Swap ${sourceNames[chain]} transaction ID conflicts with an existing record`
  const existing = await repository.get(scope, transactionId)
  if (existing) {
    const protocol = existing.root.intent?.protocol
    if (protocol?.provider !== 'rhea-cross-chain-dex' || protocol.quoteHandle !== quoteHandle) {
      throw new Error(conflict)
    }
    return existing
  }

  const graphInput = { transactionId, scope, binding, now: graphCreatedAt }
  const segmentIds = {
    relay: parseTransactionSegmentId(`segment:rhea-${chain}:relay:${graphSuffix}`),
    destination: parseTransactionSegmentId(`segment:rhea-${chain}:destination:${graphSuffix}`),
    refund: parseTransactionSegmentId(`segment:rhea-${chain}:refund:${graphSuffix}`)
  }
  const graph =
    source.chain === 'near'
      ? createRheaSwapSignedBatchGraph({
          ...graphInput,
          sourceHashes: source.hashes,
          segmentIds: {
            ...segmentIds,
            origins: source.hashes.map((_, index) => rheaNearOriginSegmentId(graphSuffix, index))
          }
        })
      : createRheaSwapSignedSourceGraph({
          ...graphInput,
          sourceHash: source.hash,
          segmentIds: {
            ...segmentIds,
            origin: parseTransactionSegmentId(`segment:rhea-solana:origin:${graphSuffix}`)
          }
        })
  const created = await writeLocalActivity('create', repository, graph)
  if (created.status === 'id-conflict') throw new Error(conflict)
  return created.graph
}

export async function applyRheaSwapNativeBroadcast(input: {
  repository: Pick<TransactionRepository, 'get' | 'applySegmentEvent'>
  chain: NativeChain
  graph: TransactionGraph
  originId?: TransactionSegmentId
  sourceHash: string
  createId: () => string
  now: () => number
}): Promise<TransactionGraph> {
  const { repository, chain, graph, originId, sourceHash, createId, now } = input
  const label = `RHEA Swap ${sourceNames[chain]}`
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = attempt === 0 ? graph : await repository.get(graph.root.scope, graph.root.id)
    const origin = current?.segments.find(segment =>
      originId ? segment.id === originId : segment.role === 'origin'
    )
    if (!current || !origin) throw new Error(`${label} graph was not found`)
    if (
      origin.status === 'broadcast' ||
      origin.status === 'confirming' ||
      origin.status === 'final'
    ) {
      if (origin.evidence?.transactionHash !== sourceHash) {
        throw new Error(`${label} graph has conflicting broadcast evidence`)
      }
      return current
    }
    const result = await writeLocalActivity('applySegmentEvent', repository, {
      scope: current.root.scope,
      transactionId: current.root.id,
      segmentId: origin.id,
      event: Object.freeze({
        id: parseTransactionEventId(`event:rhea-${chain}:broadcast:${createId()}`),
        status: 'broadcast',
        cause: 'progress',
        observedAt: now(),
        evidence: Object.freeze({ transactionHash: sourceHash, requiredConfirmations: 1 })
      }),
      expectedRootRevision: current.root.revision,
      expectedSegmentRevision: origin.revision
    })
    if (result.status === 'applied' && result.graph) return result.graph
    if (result.status !== 'revision-conflict') {
      throw new Error(`${label} broadcast evidence could not be persisted`)
    }
  }
  throw new Error(`${label} broadcast evidence conflicted during persistence`)
}

export async function applyRheaSwapNativeFailure(input: {
  repository: Pick<TransactionRepository, 'get' | 'applySegmentEvent'>
  chain: NativeChain
  graph: TransactionGraph
  originId?: TransactionSegmentId
  sourceHash: string
  failureCode: Extract<TransactionFailureCode, 'invalid' | 'reverted'>
  createId: () => string
  now: () => number
}): Promise<TransactionGraph> {
  const { repository, chain, graph, originId, sourceHash, failureCode, createId, now } = input
  const label = `RHEA Swap ${sourceNames[chain]}`
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = attempt === 0 ? graph : await repository.get(graph.root.scope, graph.root.id)
    const origin = current?.segments.find(segment =>
      originId ? segment.id === originId : segment.role === 'origin'
    )
    if (!current || !origin) throw new Error(`${label} graph was not found`)
    if (origin.status === 'failed') return current
    const observedAt = now()
    const result = await writeLocalActivity('applySegmentEvent', repository, {
      scope: current.root.scope,
      transactionId: current.root.id,
      segmentId: origin.id,
      event: Object.freeze({
        id: parseTransactionEventId(`event:rhea-${chain}:failed:${createId()}`),
        status: 'failed',
        cause: 'failure',
        observedAt,
        evidence: Object.freeze({ transactionHash: sourceHash, requiredConfirmations: 1 }),
        failure: Object.freeze({ code: failureCode, occurredAt: observedAt })
      }),
      expectedRootRevision: current.root.revision,
      expectedSegmentRevision: origin.revision
    })
    if (result.status === 'applied' && result.graph) return result.graph
    if (result.status !== 'revision-conflict') {
      throw new Error(`${label} failure evidence could not be persisted`)
    }
  }
  throw new Error(`${label} failure evidence conflicted during persistence`)
}

type CompletionOptions = Readonly<{
  service: Pick<RheaSwapService, 'reportSubmission'>
  pending: Pick<RheaSwapPendingStore<never>, 'delete'>
  scheduleMonitoring: () => Promise<void>
}>

export async function completeRheaSwapExecution(
  options: CompletionOptions,
  quoteHandle: string,
  result: RheaSwapSignedOrderResult
): Promise<RheaSwapSignedOrderResult> {
  await options.scheduleMonitoring()
  await options.service.reportSubmission(quoteHandle).catch(() => {})
  await options.pending.delete(quoteHandle)
  return Object.freeze(result)
}

export async function recoverRheaSwapExecutions<
  Pending extends {
    readonly quoteHandle: string
    readonly payloadFingerprint: string
  }
>(
  store: Pick<RheaSwapPendingStore<Pending>, 'list'>,
  isSigned: (value: Pending) => boolean,
  confirm: (quoteHandle: string, fingerprint: string) => Promise<RheaSwapSignedOrderResult>
): Promise<number> {
  const pending = (await store.list()).filter(isSigned)
  const results = await Promise.allSettled(
    pending.map(value => confirm(value.quoteHandle, value.payloadFingerprint))
  )
  return results.filter(result => result.status === 'fulfilled').length
}
