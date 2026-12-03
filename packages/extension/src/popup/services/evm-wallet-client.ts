import { parseAccountId } from '@/core/accounts/domain'
import type { LedgerEvmSigningRequest } from '@/lib/ledger/evm'
import { bytesToBase64, hexToBytes } from '@/lib/bytes'
import { parseActivityReadModel, type ActivityReadModel } from '@/core/activity'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId, parseSigningSummary, type SigningSummary } from '@/core/keyring/domain'
import {
  getTransactionProtocolIntentKind,
  parseTransactionGraph,
  parseTransactionId,
  type TransactionGraph,
  type TransactionId,
  type NearIntentsTransactionBinding,
  type RheaSwapTransactionBinding,
  NETWORK_FEE_TIERS,
  type NetworkFeeTier
} from '@/core/transactions/domain'
import {
  parseEvmContractCallIntent,
  parseEvmFeeSelection,
  parseEvmTransferIntent,
  type EvmContractCallIntent,
  type EvmFeeSelection,
  type EvmFeeEstimate,
  type EvmNonceRecoveryState,
  type EvmTransferIntent
} from '@/infrastructure/chains/evm'
import {
  parseOnchainTransferActivityResponse,
  type OnchainTransferActivity
} from './onchain-transfer-activity'
import {
  assertExactKeys,
  EvmWalletClientError,
  parseClientInput,
  parseRuntimeError,
  parseRuntimeResult,
  readRecord,
  type RuntimeMessenger
} from '@/ports/runtime/evm-wallet-response'

export type { EvmFeeEstimate } from '@/infrastructure/chains/evm'

export {
  assertExactKeys,
  EvmWalletClientError,
  parseClientInput,
  parseRuntimeResult,
  readRecord,
  type EvmWalletClientErrorCode,
  type RuntimeMessenger as EvmRuntimeMessenger
} from '@/ports/runtime/evm-wallet-response'

export interface EvmTransferReview {
  readonly graph: TransactionGraph
  readonly review: {
    readonly chainId: string
    readonly operation: 'transaction'
    readonly summary: SigningSummary
    readonly payloadFingerprint: {
      readonly algorithm: 'sha256'
      readonly digestHex: string
    }
    readonly expiresAt: number
  }
}

export interface EvmTransferSubmission {
  readonly status: 'broadcast' | 'signed-pending-broadcast'
  readonly graph: TransactionGraph
}

export interface EvmConfirmationEstimate {
  readonly minimumSeconds: number
  readonly maximumSeconds: number
}

export interface EvmExternalSignatureRequired {
  readonly status: 'external-signature-required'
  readonly graph: TransactionGraph
  readonly transactionId: TransactionId
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export type EvmTransferApprovalResult = EvmTransferSubmission | EvmExternalSignatureRequired

export interface EvmTransferPrepareOptions {
  readonly nearIntentsBinding?: NearIntentsTransactionBinding
  readonly rheaSwapBinding?: RheaSwapTransactionBinding
  readonly feeTier?: NetworkFeeTier
  readonly feeSelection?: EvmFeeSelection
  readonly executionMode?: 'main' | 'private'
  readonly debugRequestId?: string
}

export interface EvmContractCallPrepareOptions {
  readonly rheaSwapBinding?: RheaSwapTransactionBinding
  readonly feeTier?: NetworkFeeTier
  readonly feeSelection?: EvmFeeSelection
  readonly executionMode?: 'main' | 'private'
  readonly debugRequestId?: string
}

export interface EvmExternalSigningRequest {
  readonly vendor: 'keystone' | 'ledger'
  readonly ledgerRequest?: Extract<LedgerEvmSigningRequest, { kind: 'transaction' }>
  readonly transactionId: TransactionId
  readonly scope: { readonly keyDomainId: string; readonly accountId: string }
  readonly summary: SigningSummary
  readonly chainId: string
  readonly request: { readonly encoding: 'base64'; readonly value: string }
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export interface EvmWalletClient {
  readonly estimateTransferFee: (
    intent: EvmTransferIntent,
    options?: Pick<EvmTransferPrepareOptions, 'feeTier' | 'feeSelection' | 'executionMode'>
  ) => Promise<EvmFeeEstimate>
  readonly estimateContractCallFee: (
    intent: EvmContractCallIntent,
    options?: Pick<EvmContractCallPrepareOptions, 'feeTier' | 'feeSelection' | 'executionMode'>
  ) => Promise<EvmFeeEstimate>
  readonly getConfirmationEstimate: (request: {
    readonly chainId: string
    readonly maxFeePerGasWei: string
    readonly maxPriorityFeePerGasWei: string
  }) => Promise<EvmConfirmationEstimate | null>
  readonly getActivity: (
    action: 'read' | 'refresh',
    executionMode?: 'main' | 'private' | 'all',
    options?: {
      readonly chainIds?: readonly string[]
      readonly historyPageCount?: number
      readonly protocolProvider?: 'Confidential Intents'
    }
  ) => Promise<ActivityReadModel | null>
  readonly prepareTransfer: (
    intent: EvmTransferIntent,
    options?: EvmTransferPrepareOptions
  ) => Promise<EvmTransferReview>
  readonly prepareContractCall: (
    intent: EvmContractCallIntent,
    options?: EvmContractCallPrepareOptions
  ) => Promise<EvmTransferReview>
  readonly getTokenAllowance: (
    chainId: string,
    token: string,
    spender: string,
    expectedOwner: string,
    executionMode?: 'main' | 'private'
  ) => Promise<string>
  readonly prepareCancel: (
    chainId: string,
    originalTransactionId: TransactionId,
    executionMode?: 'main' | 'private',
    feeSelection?: EvmFeeSelection
  ) => Promise<EvmTransferReview>
  readonly prepareSpeedUp: (
    chainId: string,
    originalTransactionId: TransactionId,
    executionMode?: 'main' | 'private',
    feeSelection?: EvmFeeSelection
  ) => Promise<EvmTransferReview>
  readonly estimateReplacementFee: (
    action: 'cancel' | 'speed-up',
    chainId: string,
    originalTransactionId: TransactionId,
    executionMode: 'main' | 'private',
    feeSelection: EvmFeeSelection
  ) => Promise<EvmFeeEstimate>
  readonly estimateNonceRecoveryFee: (
    chainId: string,
    executionMode: 'main' | 'private',
    feeSelection: EvmFeeSelection
  ) => Promise<EvmFeeEstimate>
  readonly getNonceRecovery: (
    chainId: string,
    executionMode?: 'main' | 'private'
  ) => Promise<EvmNonceRecoveryState | null>
  readonly prepareNonceRecovery: (
    chainId: string,
    executionMode?: 'main' | 'private',
    feeSelection?: EvmFeeSelection
  ) => Promise<EvmTransferReview>
  readonly getPendingTransfer: (transactionId: TransactionId) => Promise<EvmTransferReview | null>
  readonly approveTransfer: (
    transactionId: TransactionId,
    payloadFingerprint: string
  ) => Promise<EvmTransferApprovalResult>
  readonly rejectTransfer: (transactionId: TransactionId) => Promise<TransactionGraph>
  readonly getExternalSigningRequest: (
    transactionId: TransactionId
  ) => Promise<EvmExternalSigningRequest | null>
  readonly submitExternalSignature: (
    transactionId: TransactionId,
    payloadFingerprint: string,
    signatureCborBase64: string
  ) => Promise<EvmTransferSubmission>
  readonly resumeTransfer: (transactionId: TransactionId) => Promise<EvmTransferSubmission>
  readonly getTransferActivity: (graph: TransactionGraph) => Promise<OnchainTransferActivity | null>
}

function parseFeeEstimate(
  value: unknown,
  expectedChainId: string,
  nativeTransfer: boolean
): EvmFeeEstimate {
  const record = readRecord(value, 'EVM fee estimate')
  const expectedKeys = [
    'chainId',
    'maximumFeeWei',
    'maxFeePerGasWei',
    'maxPriorityFeePerGasWei',
    'gasLimit'
  ]
  const hasAmountIndependent = Object.prototype.hasOwnProperty.call(record, 'amountIndependent')
  const hasFeeModel = Object.prototype.hasOwnProperty.call(record, 'transactionType')
  const hasTierPreviews = Object.prototype.hasOwnProperty.call(record, 'tierMaximumFeeWei')
  assertExactKeys(
    record,
    [
      ...expectedKeys,
      ...(hasFeeModel ? ['transactionType', 'gasPriceWei'] : []),
      ...(hasTierPreviews ? ['tierMaximumFeeWei'] : []),
      ...(hasAmountIndependent ? ['amountIndependent'] : [])
    ],
    'EVM fee estimate'
  )
  if (hasAmountIndependent && typeof record.amountIndependent !== 'boolean') {
    throw new Error('Invalid EVM amount-independent estimate')
  }
  if (record.chainId !== expectedChainId)
    throw new Error('EVM fee estimate chain does not match the request')
  const values = [
    'maximumFeeWei',
    'maxFeePerGasWei',
    'maxPriorityFeePerGasWei',
    'gasLimit'
  ] as const
  for (const key of values) {
    if (typeof record[key] !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(record[key])) {
      throw new Error(`Invalid EVM fee estimate ${key}`)
    }
  }
  const gasLimit = BigInt(record.gasLimit as string)
  const maxFeePerGas = BigInt(record.maxFeePerGasWei as string)
  if (
    gasLimit === 0n ||
    maxFeePerGas === 0n ||
    gasLimit * maxFeePerGas !== BigInt(record.maximumFeeWei as string)
  ) {
    throw new Error('Invalid EVM maximum fee estimate')
  }
  if (BigInt(record.maxPriorityFeePerGasWei as string) > maxFeePerGas) {
    throw new Error('Invalid EVM priority fee estimate')
  }
  if (
    hasFeeModel &&
    !(
      (record.transactionType === 'eip1559' && record.gasPriceWei === null) ||
      (record.transactionType === 'legacy' &&
        record.gasPriceWei === record.maxFeePerGasWei &&
        record.maxPriorityFeePerGasWei === '0')
    )
  ) {
    throw new Error('Invalid EVM fee model estimate')
  }
  if (record.amountIndependent === true && (!nativeTransfer || gasLimit !== 21_000n)) {
    throw new Error('Invalid EVM amount-independent estimate')
  }
  if (hasTierPreviews) {
    const tiers = readRecord(record.tierMaximumFeeWei, 'EVM fee tier previews')
    for (const [tier, fee] of Object.entries(tiers)) {
      if (
        !NETWORK_FEE_TIERS.some(known => known === tier) ||
        typeof fee !== 'string' ||
        !/^[1-9][0-9]{0,77}$/.test(fee)
      ) {
        throw new Error('Invalid EVM fee tier preview')
      }
    }
    record.tierMaximumFeeWei = Object.freeze(tiers)
  }
  return Object.freeze(record) as unknown as EvmFeeEstimate
}

function readTimestamp(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`Invalid ${label}`)
  }
  return value as number
}

function assertGraphTransactionId(graph: TransactionGraph, expected: TransactionId): void {
  if (graph.root.id !== expected) {
    throw new Error('EVM transaction response does not match the request')
  }
}

function assertGraphTransferIntent(graph: TransactionGraph, expected: EvmTransferIntent): void {
  const intent = graph.root.intent
  const selfTransfer =
    intent?.direction === 'self' &&
    intent.sender !== undefined &&
    intent.recipient !== undefined &&
    intent.sender.chainId === intent.recipient.chainId &&
    intent.sender.address.toLowerCase() === intent.recipient.address.toLowerCase()
  if (
    (intent?.direction !== 'outgoing' && !selfTransfer) ||
    intent?.primaryAmount === undefined ||
    intent.primaryAmount.assetId !== expected.assetId ||
    intent.primaryAmount.amountRaw !== expected.amountRaw ||
    intent.recipient?.address.toLowerCase() !== expected.recipient.toLowerCase()
  ) {
    throw new Error('EVM transfer response does not match the requested intent')
  }
}

function assertGraphSigningContext(graph: TransactionGraph, chainId: string): void {
  const originSegments = graph.segments.filter(
    segment =>
      segment.role === 'origin' &&
      segment.target.kind === 'onchain' &&
      segment.target.chainId === chainId
  )
  if (originSegments.length !== 1 || graph.root.intent?.sender?.chainId !== chainId) {
    throw new Error('EVM signing review does not match its transaction graph')
  }
  const protocol = graph.root.intent.protocol
  if (graph.root.relation?.kind === 'replacement-of' && graph.root.kind !== 'cancel') {
    const transaction = graph.root.intent.evm?.unsignedTransaction
    if (
      graph.segments.length !== 1 ||
      !transaction ||
      `eip155:${transaction.chainId}` !== chainId ||
      (protocol !== undefined && protocol.origin.chainId !== chainId)
    ) {
      throw new Error('EVM signing review has an invalid replacement graph')
    }
    // A speed-up keeps the original business intent but signs only its source transaction.
    return
  }
  if (protocol === undefined) {
    if (graph.root.kind === 'contract-call' || graph.root.kind === 'approve') {
      if (
        graph.segments.length !== 1 ||
        graph.root.intent.direction !== 'contract' ||
        graph.root.intent.recipient?.chainId !== chainId ||
        !graph.root.intent.recipient.address
      ) {
        throw new Error('EVM signing review has an invalid contract graph')
      }
      return
    }
    if (graph.root.kind === 'cancel') {
      const sender = graph.root.intent.sender
      const recipient = graph.root.intent.recipient
      if (
        graph.segments.length !== 1 ||
        graph.root.intent.direction !== 'self' ||
        graph.root.intent.primaryAmount !== undefined ||
        !sender ||
        !recipient ||
        sender.chainId !== chainId ||
        recipient.chainId !== chainId ||
        sender.address.toLowerCase() !== recipient.address.toLowerCase() ||
        (graph.root.relation !== undefined && graph.root.relation.kind !== 'replacement-of')
      ) {
        throw new Error('EVM signing review has an invalid cancellation graph')
      }
      return
    }
    if (graph.root.kind !== 'transfer' || graph.segments.length !== 1) {
      throw new Error('EVM signing review has an invalid transfer graph')
    }
    return
  }
  const sourceTarget =
    protocol.provider === 'near-intents' ? protocol.depositAddress : protocol.sourceTarget
  if (
    graph.root.kind !== getTransactionProtocolIntentKind(protocol) ||
    protocol.origin.chainId !== chainId ||
    graph.root.intent.recipient?.address !== sourceTarget ||
    graph.segments.length !== 4 ||
    graph.segments.filter(segment => segment.role === 'relay').length !== 1 ||
    graph.segments.filter(segment => segment.role === 'destination').length !== 1 ||
    graph.segments.filter(segment => segment.role === 'refund').length !== 1
  ) {
    throw new Error('EVM signing review has an invalid protocol graph')
  }
}

function parseTransferReview(
  value: unknown,
  expectedTransactionId?: TransactionId,
  expectedIntent?: EvmTransferIntent
): EvmTransferReview {
  const record = readRecord(value, 'EVM transfer review')
  assertExactKeys(record, ['graph', 'review'], 'EVM transfer review')
  const graph = parseTransactionGraph(record.graph)
  if (graph.root.status !== 'prepared') {
    throw new Error('EVM transfer review requires a prepared transaction')
  }
  if (expectedTransactionId !== undefined) {
    assertGraphTransactionId(graph, expectedTransactionId)
  }
  if (expectedIntent !== undefined) {
    assertGraphTransferIntent(graph, expectedIntent)
  }
  const review = readRecord(record.review, 'EVM signing review')
  assertExactKeys(
    review,
    ['chainId', 'operation', 'summary', 'payloadFingerprint', 'expiresAt'],
    'EVM signing review'
  )
  if (typeof review.chainId !== 'string') throw new Error('Invalid EVM signing chain')
  const chainId = parseChainId(review.chainId)
  if (chainId.namespace !== 'eip155' || review.operation !== 'transaction') {
    throw new Error('Invalid EVM signing context')
  }
  const fingerprint = readRecord(review.payloadFingerprint, 'EVM payload fingerprint')
  assertExactKeys(fingerprint, ['algorithm', 'digestHex'], 'EVM payload fingerprint')
  if (
    fingerprint.algorithm !== 'sha256' ||
    typeof fingerprint.digestHex !== 'string' ||
    !/^[0-9a-f]{64}$/.test(fingerprint.digestHex)
  ) {
    throw new Error('Invalid EVM payload fingerprint')
  }
  const summary = parseSigningSummary(review.summary, {
    family: 'evm',
    chainId: chainId.id,
    operation: 'transaction'
  })
  assertGraphSigningContext(graph, chainId.id)
  if (graph.root.relation?.kind === 'replacement-of' && graph.root.kind !== 'cancel') {
    const transaction = graph.root.intent!.evm!.unsignedTransaction!
    if (
      summary.schema !== 'evm.transaction.v1' ||
      summary.fields.from.toLowerCase() !== graph.root.intent!.sender!.address.toLowerCase() ||
      summary.fields.to?.toLowerCase() !== transaction.to.toLowerCase() ||
      summary.fields.transactionType !== transaction.type ||
      summary.fields.nonce !== transaction.nonce ||
      summary.fields.valueWei !== transaction.value ||
      summary.fields.gasLimit !== transaction.gasLimit ||
      summary.fields.calldata.value !== transaction.input ||
      summary.fields.maximumFeeWei !== graph.root.intent!.feeLimit?.amountRaw ||
      (transaction.type === 'legacy'
        ? summary.fields.gasPriceWei !== transaction.gasPrice
        : summary.fields.maxFeePerGasWei !== transaction.maxFeePerGas ||
          summary.fields.maxPriorityFeePerGasWei !== transaction.maxPriorityFeePerGas)
    ) {
      throw new Error('EVM replacement graph does not match its signing summary')
    }
  }
  if (graph.root.kind === 'contract-call' || graph.root.kind === 'approve') {
    const intent = graph.root.intent
    if (
      summary.schema !== 'evm.transaction.v1' ||
      intent?.sender?.address.toLowerCase() !== summary.fields.from.toLowerCase() ||
      intent?.recipient?.address.toLowerCase() !== summary.fields.to?.toLowerCase() ||
      (intent?.primaryAmount?.amountRaw ?? '0') !== summary.fields.valueWei ||
      intent?.feeLimit?.amountRaw !== summary.fields.maximumFeeWei
    ) {
      throw new Error('EVM contract graph does not match its signing summary')
    }
  }
  return Object.freeze({
    graph,
    review: Object.freeze({
      chainId: chainId.id,
      operation: 'transaction' as const,
      summary,
      payloadFingerprint: Object.freeze({
        algorithm: 'sha256' as const,
        digestHex: fingerprint.digestHex
      }),
      expiresAt: readTimestamp(review.expiresAt, 'EVM signing expiry')
    })
  })
}

function parseSubmission(
  value: unknown,
  expectedTransactionId: TransactionId
): EvmTransferSubmission {
  const record = readRecord(value, 'EVM transfer submission')
  assertExactKeys(record, ['status', 'graph'], 'EVM transfer submission')
  if (record.status !== 'broadcast' && record.status !== 'signed-pending-broadcast') {
    throw new Error('Invalid EVM transfer submission status')
  }
  const graph = parseTransactionGraph(record.graph)
  assertGraphTransactionId(graph, expectedTransactionId)
  const expectedStatus = record.status === 'broadcast' ? 'broadcast' : 'signed'
  if (graph.root.status !== expectedStatus) {
    throw new Error('EVM transfer submission status does not match its graph')
  }
  return Object.freeze({ status: record.status, graph })
}

function parseApprovalResult(
  value: unknown,
  expectedTransactionId: TransactionId
): EvmTransferApprovalResult {
  const record = readRecord(value, 'EVM transfer approval result')
  if (record.status !== 'external-signature-required') {
    return parseSubmission(value, expectedTransactionId)
  }
  assertExactKeys(
    record,
    ['status', 'graph', 'transactionId', 'payloadFingerprint', 'expiresAt'],
    'EVM external signing handoff'
  )
  const graph = parseTransactionGraph(record.graph)
  assertGraphTransactionId(graph, expectedTransactionId)
  if (
    graph.root.status !== 'approved' ||
    record.transactionId !== expectedTransactionId ||
    typeof record.payloadFingerprint !== 'string' ||
    !/^[0-9a-f]{64}$/.test(record.payloadFingerprint)
  ) {
    throw new Error('EVM external signing handoff does not match its transaction')
  }
  return Object.freeze({
    status: 'external-signature-required' as const,
    graph,
    transactionId: expectedTransactionId,
    payloadFingerprint: record.payloadFingerprint,
    expiresAt: readTimestamp(record.expiresAt, 'EVM signing expiry')
  })
}

function parseCanonicalBase64(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 512 * 1024 ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function parseExternalSigningRequest(
  value: unknown,
  expectedTransactionId: TransactionId
): EvmExternalSigningRequest | null {
  if (value === null) return null
  const record = readRecord(value, 'EVM external signing request')
  const vendor = record.vendor === 'ledger' ? 'ledger' : 'keystone'
  assertExactKeys(
    record,
    vendor === 'ledger'
      ? [
          'transactionId',
          'chainId',
          'scope',
          'summary',
          'request',
          'payloadFingerprint',
          'expiresAt',
          'vendor',
          'ledgerRequest'
        ]
      : record.vendor === 'keystone'
        ? [
            'transactionId',
            'chainId',
            'scope',
            'summary',
            'request',
            'payloadFingerprint',
            'expiresAt',
            'vendor'
          ]
        : [
            'transactionId',
            'chainId',
            'scope',
            'summary',
            'request',
            'payloadFingerprint',
            'expiresAt'
          ],
    'EVM external signing request'
  )
  const request = readRecord(record.request, 'EVM external signing payload')
  assertExactKeys(request, ['encoding', 'value'], 'EVM external signing payload')
  if (
    record.transactionId !== expectedTransactionId ||
    typeof record.chainId !== 'string' ||
    request.encoding !== 'base64' ||
    typeof record.payloadFingerprint !== 'string' ||
    !/^[0-9a-f]{64}$/.test(record.payloadFingerprint)
  ) {
    throw new Error('EVM external signing request does not match its transaction')
  }
  const chainId = parseChainId(record.chainId)
  if (chainId.namespace !== 'eip155') {
    throw new Error('EVM external signing request has an invalid chain')
  }
  const scope = readRecord(record.scope, 'EVM external signing scope')
  assertExactKeys(scope, ['keyDomainId', 'accountId'], 'EVM external signing scope')
  const keyDomainId = parseKeyDomainId(scope.keyDomainId)
  const accountId = parseAccountId(scope.accountId)
  const summary = parseSigningSummary(record.summary, {
    family: 'evm',
    chainId: chainId.id,
    operation: 'transaction'
  })
  let ledgerRequest: Extract<LedgerEvmSigningRequest, { kind: 'transaction' }> | undefined
  if (vendor === 'ledger') {
    const ledger = readRecord(record.ledgerRequest, 'Ledger EVM signing request')
    assertExactKeys(
      ledger,
      ['kind', 'derivationPath', 'expectedAddress', 'unsignedTransactionHex'],
      'Ledger EVM signing request'
    )
    if (
      ledger.kind !== 'transaction' ||
      typeof ledger.derivationPath !== 'string' ||
      !/^m\/44'\/60'\/(?:0|[1-9][0-9]*)'\/0\/(?:0|[1-9][0-9]*)$/.test(ledger.derivationPath) ||
      typeof ledger.expectedAddress !== 'string' ||
      !/^0x[0-9a-fA-F]{40}$/.test(ledger.expectedAddress) ||
      typeof ledger.unsignedTransactionHex !== 'string' ||
      !/^0x02(?:[0-9a-fA-F]{2})+$/.test(ledger.unsignedTransactionHex) ||
      bytesToBase64(hexToBytes(ledger.unsignedTransactionHex)) !== request.value
    ) {
      throw new Error('Ledger EVM signing request does not match its transaction')
    }
    ledgerRequest = Object.freeze({
      kind: 'transaction',
      derivationPath: ledger.derivationPath,
      expectedAddress: ledger.expectedAddress,
      unsignedTransactionHex: ledger.unsignedTransactionHex
    })
  }
  return Object.freeze({
    vendor,
    ...(ledgerRequest ? { ledgerRequest } : {}),
    transactionId: expectedTransactionId,
    scope: Object.freeze({ keyDomainId, accountId }),
    summary,
    chainId: chainId.id,
    request: Object.freeze({
      encoding: 'base64' as const,
      value: parseCanonicalBase64(request.value, 'EVM signing request')
    }),
    payloadFingerprint: record.payloadFingerprint,
    expiresAt: readTimestamp(record.expiresAt, 'EVM signing expiry')
  })
}

function parseFingerprint(value: string): string {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new EvmWalletClientError('invalid-request', 'The EVM wallet request is invalid')
  }
  return value
}

export function createEvmWalletClient(sendMessage: RuntimeMessenger): EvmWalletClient {
  const send = async <T>(
    message: Readonly<Record<string, unknown>>,
    parseResult: (value: unknown) => T
  ): Promise<T> => parseRuntimeResult(await sendMessage(message), parseResult)

  return Object.freeze({
    getConfirmationEstimate: async (request: {
      readonly chainId: string
      readonly maxFeePerGasWei: string
      readonly maxPriorityFeePerGasWei: string
    }) => {
      const chainId = parseClientInput(() => parseChainId(request.chainId))
      if (
        chainId.namespace !== 'eip155' ||
        !/^(?:0|[1-9][0-9]{0,77})$/.test(request.maxFeePerGasWei) ||
        !/^(?:0|[1-9][0-9]{0,77})$/.test(request.maxPriorityFeePerGasWei) ||
        BigInt(request.maxFeePerGasWei) > (1n << 256n) - 1n ||
        BigInt(request.maxPriorityFeePerGasWei) > BigInt(request.maxFeePerGasWei)
      ) {
        throw new EvmWalletClientError(
          'invalid-request',
          'Invalid EVM confirmation estimate request'
        )
      }
      return send(
        { type: 'GET_EVM_CONFIRMATION_ESTIMATE', ...request, chainId: chainId.id },
        value => {
          if (value === null) return null
          const result = readRecord(value, 'EVM confirmation estimate')
          assertExactKeys(result, ['minimumSeconds', 'maximumSeconds'], 'EVM confirmation estimate')
          if (
            !Number.isSafeInteger(result.minimumSeconds) ||
            !Number.isSafeInteger(result.maximumSeconds) ||
            (result.minimumSeconds as number) < 1 ||
            (result.maximumSeconds as number) < (result.minimumSeconds as number)
          ) {
            throw new EvmWalletClientError('invalid-response', 'Invalid EVM confirmation estimate')
          }
          return Object.freeze({
            minimumSeconds: result.minimumSeconds as number,
            maximumSeconds: result.maximumSeconds as number
          })
        }
      )
    },
    getActivity: async (
      action: 'read' | 'refresh',
      executionMode: 'main' | 'private' | 'all' = 'all',
      options: {
        readonly chainIds?: readonly string[]
        readonly historyPageCount?: number
        readonly protocolProvider?: 'Confidential Intents'
      } = {}
    ) => {
      const requestedChainIds = options.chainIds
      const chainIds =
        requestedChainIds === undefined
          ? undefined
          : parseClientInput(() => {
              if (requestedChainIds.length === 0 || requestedChainIds.length > 64) {
                throw new Error('Invalid Activity refresh chain IDs')
              }
              const normalized = requestedChainIds.map(chainId => parseChainId(chainId).id)
              if (new Set(normalized).size !== normalized.length) {
                throw new Error('Duplicate Activity refresh chain IDs')
              }
              return Object.freeze(normalized)
            })
      const historyPageCount = options.historyPageCount
      if (
        historyPageCount !== undefined &&
        (!Number.isSafeInteger(historyPageCount) || historyPageCount < 1 || historyPageCount > 10)
      ) {
        throw new EvmWalletClientError('invalid-response', 'Invalid Activity history page count')
      }
      return send(
        {
          type: 'GET_ACTIVITY',
          action,
          executionMode,
          ...(chainIds === undefined ? {} : { chainIds }),
          ...(historyPageCount === undefined ? {} : { historyPageCount }),
          ...(options.protocolProvider === undefined
            ? {}
            : { protocolProvider: options.protocolProvider })
        },
        value => (value === null ? null : parseActivityReadModel(value))
      )
    },
    estimateTransferFee: async (
      intent: EvmTransferIntent,
      options?: Pick<EvmTransferPrepareOptions, 'feeTier' | 'feeSelection' | 'executionMode'>
    ) => {
      const parsedIntent = parseClientInput(() => parseEvmTransferIntent(intent))
      if (options?.feeTier !== undefined && options.feeSelection !== undefined) {
        throw new EvmWalletClientError('invalid-response', 'EVM fee selection is ambiguous')
      }
      const feeSelection = options?.feeSelection ?? options?.feeTier
      const parsedFeeSelection =
        feeSelection === undefined
          ? undefined
          : parseClientInput(() => parseEvmFeeSelection(feeSelection))
      const executionMode = options?.executionMode ?? 'main'
      if (executionMode !== 'main' && executionMode !== 'private') {
        throw new EvmWalletClientError('invalid-response', 'Invalid EVM transfer execution mode')
      }
      const chainId = parseAssetId(parsedIntent.assetId).chainId
      return send(
        {
          type: 'ESTIMATE_EVM_TRANSFER_FEE',
          intent: parsedIntent,
          ...(parsedFeeSelection === undefined ? {} : { feeSelection: parsedFeeSelection }),
          executionMode
        },
        value =>
          parseFeeEstimate(
            value,
            chainId,
            parseAssetId(parsedIntent.assetId).namespace === 'slip44'
          )
      )
    },
    estimateContractCallFee: async (
      intent: EvmContractCallIntent,
      options?: Pick<EvmContractCallPrepareOptions, 'feeTier' | 'feeSelection' | 'executionMode'>
    ) => {
      const parsedIntent = parseClientInput(() => parseEvmContractCallIntent(intent))
      if (options?.feeTier !== undefined && options.feeSelection !== undefined) {
        throw new EvmWalletClientError('invalid-response', 'EVM fee selection is ambiguous')
      }
      const feeSelection = options?.feeSelection ?? options?.feeTier
      const parsedFeeSelection =
        feeSelection === undefined
          ? undefined
          : parseClientInput(() => parseEvmFeeSelection(feeSelection))
      const executionMode = options?.executionMode ?? 'main'
      if (executionMode !== 'main' && executionMode !== 'private') {
        throw new EvmWalletClientError(
          'invalid-response',
          'Invalid EVM contract call execution mode'
        )
      }
      return send(
        {
          type: 'ESTIMATE_EVM_CONTRACT_CALL_FEE',
          intent: parsedIntent,
          ...(parsedFeeSelection === undefined ? {} : { feeSelection: parsedFeeSelection }),
          executionMode
        },
        value => parseFeeEstimate(value, parsedIntent.chainId, false)
      )
    },
    prepareTransfer: async (intent: EvmTransferIntent, options?: EvmTransferPrepareOptions) => {
      const parsedIntent = parseClientInput(() => parseEvmTransferIntent(intent))
      if (options?.feeTier !== undefined && options.feeSelection !== undefined) {
        throw new EvmWalletClientError('invalid-response', 'EVM fee selection is ambiguous')
      }
      const feeSelection =
        options?.feeSelection !== undefined
          ? parseClientInput(() => parseEvmFeeSelection(options.feeSelection))
          : options?.feeTier === undefined
            ? undefined
            : parseClientInput(() => parseEvmFeeSelection(options.feeTier))
      const executionMode = options?.executionMode ?? 'main'
      if (executionMode !== 'main' && executionMode !== 'private') {
        throw new EvmWalletClientError('invalid-response', 'Invalid EVM transfer execution mode')
      }
      return send(
        {
          type: 'PREPARE_EVM_TRANSFER',
          intent: parsedIntent,
          ...(options?.nearIntentsBinding === undefined
            ? {}
            : { nearIntentsBinding: options.nearIntentsBinding }),
          ...(options?.rheaSwapBinding === undefined
            ? {}
            : { rheaSwapBinding: options.rheaSwapBinding }),
          ...(feeSelection === undefined ? {} : { feeSelection }),
          executionMode,
          ...(options?.debugRequestId === undefined
            ? {}
            : { debugRequestId: options.debugRequestId })
        },
        value => parseTransferReview(value, undefined, parsedIntent)
      )
    },
    prepareContractCall: async (
      intent: EvmContractCallIntent,
      options?: EvmContractCallPrepareOptions
    ) => {
      const parsedIntent = parseClientInput(() => parseEvmContractCallIntent(intent))
      if (options?.feeTier !== undefined && options.feeSelection !== undefined) {
        throw new EvmWalletClientError('invalid-response', 'EVM fee selection is ambiguous')
      }
      const feeSelection =
        options?.feeSelection !== undefined
          ? parseClientInput(() => parseEvmFeeSelection(options.feeSelection))
          : options?.feeTier === undefined
            ? undefined
            : parseClientInput(() => parseEvmFeeSelection(options.feeTier))
      const executionMode = options?.executionMode ?? 'main'
      if (executionMode !== 'main' && executionMode !== 'private') {
        throw new EvmWalletClientError(
          'invalid-response',
          'Invalid EVM contract call execution mode'
        )
      }
      return send(
        {
          type: 'PREPARE_EVM_CONTRACT_CALL',
          intent: parsedIntent,
          ...(options?.rheaSwapBinding === undefined
            ? {}
            : { rheaSwapBinding: options.rheaSwapBinding }),
          ...(feeSelection === undefined ? {} : { feeSelection }),
          executionMode,
          ...(options?.debugRequestId === undefined
            ? {}
            : { debugRequestId: options.debugRequestId })
        },
        value => parseTransferReview(value)
      )
    },
    getTokenAllowance: async (
      chainId: string,
      token: string,
      spender: string,
      expectedOwner: string,
      executionMode: 'main' | 'private' = 'main'
    ) => {
      const parsedChainId = parseClientInput(() => parseChainId(chainId).id)
      if (
        !parsedChainId.startsWith('eip155:') ||
        [token, spender, expectedOwner].some(value => !/^0x[0-9a-fA-F]{40}$/.test(value)) ||
        (executionMode !== 'main' && executionMode !== 'private')
      ) {
        throw new EvmWalletClientError('invalid-request', 'Invalid EVM allowance request')
      }
      return send(
        {
          type: 'GET_EVM_TOKEN_ALLOWANCE',
          chainId: parsedChainId,
          token,
          spender,
          expectedOwner,
          executionMode
        },
        value => {
          if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(value)) {
            throw new Error('Invalid EVM allowance response')
          }
          return value
        }
      )
    },
    prepareCancel: async (
      chainId: string,
      originalTransactionId: TransactionId,
      executionMode: 'main' | 'private' = 'main',
      feeSelection?: EvmFeeSelection
    ) => {
      const parsedChainId = parseClientInput(() => parseChainId(chainId).id)
      const parsedTransactionId = parseClientInput(() => parseTransactionId(originalTransactionId))
      const parsedFeeSelection =
        feeSelection === undefined
          ? undefined
          : parseClientInput(() => parseEvmFeeSelection(feeSelection))
      if (!parsedChainId.startsWith('eip155:')) {
        throw new EvmWalletClientError('invalid-response', 'EVM cancel requires an EVM chain')
      }
      return send(
        {
          type: 'PREPARE_EVM_CANCEL',
          chainId: parsedChainId,
          originalTransactionId: parsedTransactionId,
          executionMode,
          ...(parsedFeeSelection === undefined ? {} : { feeSelection: parsedFeeSelection })
        },
        value => {
          const prepared = parseTransferReview(value)
          if (
            prepared.review.chainId !== parsedChainId ||
            prepared.graph.root.relation?.kind !== 'replacement-of' ||
            prepared.graph.root.relation.transactionId !== parsedTransactionId
          ) {
            throw new Error('EVM cancellation review does not match its request')
          }
          return prepared
        }
      )
    },
    prepareSpeedUp: async (
      chainId: string,
      originalTransactionId: TransactionId,
      executionMode: 'main' | 'private' = 'main',
      feeSelection?: EvmFeeSelection
    ) => {
      const parsedChainId = parseClientInput(() => parseChainId(chainId).id)
      const parsedTransactionId = parseClientInput(() => parseTransactionId(originalTransactionId))
      const parsedFeeSelection =
        feeSelection === undefined
          ? undefined
          : parseClientInput(() => parseEvmFeeSelection(feeSelection))
      if (!parsedChainId.startsWith('eip155:')) {
        throw new EvmWalletClientError('invalid-response', 'EVM speed-up requires an EVM chain')
      }
      return send(
        {
          type: 'PREPARE_EVM_SPEED_UP',
          chainId: parsedChainId,
          originalTransactionId: parsedTransactionId,
          executionMode,
          ...(parsedFeeSelection === undefined ? {} : { feeSelection: parsedFeeSelection })
        },
        value => {
          const prepared = parseTransferReview(value)
          if (
            prepared.review.chainId !== parsedChainId ||
            prepared.graph.root.relation?.kind !== 'replacement-of' ||
            prepared.graph.root.relation.transactionId !== parsedTransactionId
          ) {
            throw new Error('EVM speed-up review does not match its request')
          }
          return prepared
        }
      )
    },
    estimateReplacementFee: async (
      action: 'cancel' | 'speed-up',
      chainId: string,
      originalTransactionId: TransactionId,
      executionMode: 'main' | 'private',
      feeSelection: EvmFeeSelection
    ) => {
      const parsedChainId = parseClientInput(() => parseChainId(chainId).id)
      const parsedTransactionId = parseClientInput(() => parseTransactionId(originalTransactionId))
      const parsedFeeSelection = parseClientInput(() => parseEvmFeeSelection(feeSelection))
      if (!parsedChainId.startsWith('eip155:') || (action !== 'cancel' && action !== 'speed-up')) {
        throw new EvmWalletClientError(
          'invalid-request',
          'Invalid EVM replacement estimate request'
        )
      }
      return send(
        {
          type: 'ESTIMATE_EVM_REPLACEMENT_FEE',
          action,
          chainId: parsedChainId,
          originalTransactionId: parsedTransactionId,
          executionMode,
          feeSelection: parsedFeeSelection
        },
        value => parseFeeEstimate(value, parsedChainId, false)
      )
    },
    estimateNonceRecoveryFee: async (
      chainId: string,
      executionMode: 'main' | 'private',
      feeSelection: EvmFeeSelection
    ) => {
      const parsedChainId = parseClientInput(() => parseChainId(chainId).id)
      const parsedFeeSelection = parseClientInput(() => parseEvmFeeSelection(feeSelection))
      if (!parsedChainId.startsWith('eip155:')) {
        throw new EvmWalletClientError(
          'invalid-request',
          'Invalid EVM nonce recovery estimate request'
        )
      }
      return send(
        {
          type: 'ESTIMATE_EVM_NONCE_RECOVERY_FEE',
          chainId: parsedChainId,
          executionMode,
          feeSelection: parsedFeeSelection
        },
        value => parseFeeEstimate(value, parsedChainId, false)
      )
    },
    getNonceRecovery: async (chainId: string, executionMode: 'main' | 'private' = 'main') => {
      const parsedChainId = parseClientInput(() => parseChainId(chainId).id)
      if (!parsedChainId.startsWith('eip155:')) {
        throw new EvmWalletClientError('invalid-response', 'EVM recovery requires an EVM chain')
      }
      return send(
        { type: 'GET_EVM_NONCE_RECOVERY', chainId: parsedChainId, executionMode },
        value => {
          if (value === null) return null
          const record = readRecord(value, 'EVM nonce recovery')
          const allowed = [
            'chainId',
            'pendingNonce',
            'highestLocalNonce',
            'action',
            'transactionId'
          ]
          if (
            Object.keys(record).some(key => !allowed.includes(key)) ||
            record.chainId !== parsedChainId ||
            typeof record.pendingNonce !== 'string' ||
            !/^(0|[1-9][0-9]{0,19})$/.test(record.pendingNonce) ||
            typeof record.highestLocalNonce !== 'string' ||
            !/^(0|[1-9][0-9]{0,19})$/.test(record.highestLocalNonce) ||
            BigInt(record.highestLocalNonce) < BigInt(record.pendingNonce) ||
            (record.action !== 'retry-broadcast' && record.action !== 'fill-gap') ||
            (record.action === 'fill-gap' && record.transactionId !== undefined) ||
            (record.action !== 'fill-gap' && record.transactionId === undefined)
          ) {
            throw new EvmWalletClientError('invalid-response', 'Invalid EVM nonce recovery')
          }
          return Object.freeze({
            chainId: parsedChainId,
            pendingNonce: record.pendingNonce,
            highestLocalNonce: record.highestLocalNonce,
            action: record.action,
            ...(record.transactionId === undefined
              ? {}
              : { transactionId: parseTransactionId(record.transactionId) })
          }) as EvmNonceRecoveryState
        }
      )
    },
    prepareNonceRecovery: async (
      chainId: string,
      executionMode: 'main' | 'private' = 'main',
      feeSelection?: EvmFeeSelection
    ) => {
      const parsedChainId = parseClientInput(() => parseChainId(chainId).id)
      if (!parsedChainId.startsWith('eip155:')) {
        throw new EvmWalletClientError('invalid-response', 'EVM recovery requires an EVM chain')
      }
      const parsedFeeSelection =
        feeSelection === undefined
          ? undefined
          : parseClientInput(() => parseEvmFeeSelection(feeSelection))
      return send(
        {
          type: 'PREPARE_EVM_NONCE_RECOVERY',
          chainId: parsedChainId,
          executionMode,
          ...(parsedFeeSelection === undefined ? {} : { feeSelection: parsedFeeSelection })
        },
        value => {
          const review = parseTransferReview(value)
          if (review.review.chainId !== parsedChainId || review.graph.root.kind !== 'cancel') {
            throw new Error('EVM nonce recovery review does not match its request')
          }
          return review
        }
      )
    },
    getPendingTransfer: async (transactionId: TransactionId) => {
      const parsedTransactionId = parseClientInput(() => parseTransactionId(transactionId))
      return send(
        {
          type: 'GET_PENDING_EVM_TRANSFER',
          transactionId: parsedTransactionId
        },
        value =>
          value === null ? null : parseTransferReview(value, parsedTransactionId, undefined)
      )
    },
    approveTransfer: async (transactionId: TransactionId, payloadFingerprint: string) => {
      const parsedTransactionId = parseClientInput(() => parseTransactionId(transactionId))
      return send(
        {
          type: 'APPROVE_EVM_TRANSFER',
          transactionId: parsedTransactionId,
          payloadFingerprint: parseClientInput(() => parseFingerprint(payloadFingerprint))
        },
        value => parseApprovalResult(value, parsedTransactionId)
      )
    },
    rejectTransfer: async (transactionId: TransactionId) => {
      const parsedTransactionId = parseClientInput(() => parseTransactionId(transactionId))
      return send({ type: 'REJECT_EVM_TRANSFER', transactionId: parsedTransactionId }, value => {
        const graph = parseTransactionGraph(value)
        assertGraphTransactionId(graph, parsedTransactionId)
        return graph
      })
    },
    getExternalSigningRequest: async (transactionId: TransactionId) => {
      const parsedTransactionId = parseClientInput(() => parseTransactionId(transactionId))
      return send(
        { type: 'GET_KEYSTONE_EVM_SIGNING_REQUEST', transactionId: parsedTransactionId },
        value => parseExternalSigningRequest(value, parsedTransactionId)
      )
    },
    submitExternalSignature: async (
      transactionId: TransactionId,
      payloadFingerprint: string,
      signatureCborBase64: string
    ) => {
      const parsedTransactionId = parseClientInput(() => parseTransactionId(transactionId))
      return send(
        {
          type: 'SUBMIT_KEYSTONE_EVM_SIGNATURE',
          transactionId: parsedTransactionId,
          payloadFingerprint: parseClientInput(() => parseFingerprint(payloadFingerprint)),
          signatureCborBase64: parseClientInput(() =>
            /^0x[0-9a-f]{130}$/.test(signatureCborBase64)
              ? signatureCborBase64
              : parseCanonicalBase64(signatureCborBase64, 'Keystone EVM signature')
          )
        },
        value => parseSubmission(value, parsedTransactionId)
      )
    },
    resumeTransfer: async (transactionId: TransactionId) => {
      const parsedTransactionId = parseClientInput(() => parseTransactionId(transactionId))
      return send({ type: 'RESUME_EVM_TRANSFER', transactionId: parsedTransactionId }, value =>
        parseSubmission(value, parsedTransactionId)
      )
    },
    getTransferActivity: async (graph: TransactionGraph) => {
      const parsedGraph = parseClientInput(() => parseTransactionGraph(graph))
      const response = await sendMessage({ type: 'GET_ACTIVITY', action: 'read' })
      const envelope = readRecord(response, 'Activity response')
      if (Object.prototype.hasOwnProperty.call(envelope, 'error')) {
        assertExactKeys(envelope, ['error'], 'Activity error response')
        throw parseRuntimeError(envelope.error)
      }
      try {
        return parseOnchainTransferActivityResponse(envelope, parsedGraph)
      } catch {
        throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime result')
      }
    }
  })
}

export const evmWalletClient = createEvmWalletClient(message => chrome.runtime.sendMessage(message))
