import {
  isOneClickConfidentialRoute,
  normalizeBuild,
  normalizeOrderStatus,
  normalizeQuote,
  readRheaSwapReportRecordId,
  type Quote,
  type QuoteRequest,
  type SwapBuild,
  type EvmApproval,
  type EvmTx,
  type SwapBuildDataRaw,
  type SwapBuildRequestRaw,
  type SwapOrderStatusDataRaw,
  type SwapOrderSubmitDataRaw,
  type SwapReportRequestRaw,
  type SwapQuoteDataRaw
} from '@/core/services/rhea-swap/rhea-swap-protocol'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  isEvmNativeQuoteAddress,
  parseRheaSwapQuoteRequest,
  publicConfidentialRefundViewer,
  readRheaSwapRouterName,
  toRheaSwapExecutionView,
  toRheaSwapToken,
  toRheaSwapProtocolRequest,
  usesPublicConfidentialTransferAdapter,
  type RheaSwapQuoteView,
  type RheaSwapReviewView,
  type RheaSwapOrderStatusView,
  type RheaSwapEvmTransactionPlan,
  type RheaSwapEvmSignaturePlan,
  type RheaSwapSolanaTransactionPlan,
  type RheaSwapNearTransactionBatchPlan,
  type RheaSwapSubmissionView,
  type RheaSwapToken,
  type RheaSwapCatalogResult,
  type PrivateQuotePurpose
} from '@/core/services/rhea-swap/rhea-swap-model'
import { isDeprecatedIntentsToken } from '@/core/services/intents-evm-assets'
import { isRheaIntentsRoute } from '@/core/transactions/domain/protocol'
import { readRheaDestinationHash } from '@/core/services/rhea-swap/rhea-order-status'
import {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/core/services/rhea-swap/rhea-swap-quote-validity'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'

const MAXIMUM_SESSION_RECORDS = 16

function mergeCatalogTokens(tokens: readonly RheaSwapToken[]): readonly RheaSwapToken[] {
  const unique = new Map<string, RheaSwapToken>()
  for (const token of tokens) {
    if (isDeprecatedIntentsToken(token)) continue
    const key = token.isNative
      ? `${token.rheaChainId}:native:${token.assetId}`
      : `${token.rheaChainId}:${token.rheaAddress}`
    const previous = unique.get(key)
    unique.set(
      key,
      previous
        ? Object.freeze({
            ...previous,
            sources: Object.freeze([...new Set([...previous.sources, ...token.sources])])
          })
        : token
    )
  }
  return Object.freeze([...unique.values()])
}

function sameQuoteAssetAddress(
  left: string,
  right: string,
  chain: string,
  isNative: boolean
): boolean {
  if (left === right) return true
  if (!/^[1-9]\d*$/.test(chain)) return false
  const evmAddress = /^0x[0-9a-fA-F]{40}$/
  if (
    evmAddress.test(left) &&
    evmAddress.test(right) &&
    left.toLowerCase() === right.toLowerCase()
  ) {
    return true
  }
  if (!isNative) return false
  return isEvmNativeQuoteAddress(chain, left) && isEvmNativeQuoteAddress(chain, right)
}

function toEvmCallView(tx: EvmTx): RheaSwapEvmTransactionPlan['transaction'] {
  return Object.freeze({
    chainId: tx.chainId,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    from: tx.from ?? null,
    ...(tx.gasLimit === undefined ? {} : { gasLimit: tx.gasLimit })
  })
}

function readExactEvmApproval(input: {
  readonly approval?: EvmApproval
  readonly chainId: number
  readonly sender: string
  readonly tokenIn: string
  readonly amountIn: string
}): RheaSwapEvmTransactionPlan['approval'] {
  if (!input.approval) return null
  const data = input.approval.tx.data.toLowerCase()
  const tokenContract = input.tokenIn.toLowerCase()
  if (
    !/^0x[0-9a-fA-F]{40}$/.test(input.sender) ||
    !/^0x[0-9a-f]{40}$/.test(tokenContract) ||
    !/^0x095ea7b3[0-9a-f]{128}$/.test(data) ||
    input.approval.tx.value !== '0'
  ) {
    throw new Error('RHEA Swap EVM approval is invalid')
  }
  const spender = `0x${data.slice(34, 74)}`
  const amountRaw = BigInt(`0x${data.slice(74, 138)}`).toString()
  if (
    input.approval.tx.to.toLowerCase() !== tokenContract ||
    spender !== input.approval.spender.toLowerCase() ||
    amountRaw !== input.amountIn ||
    input.approval.tx.chainId !== input.chainId ||
    (input.approval.tx.from && input.approval.tx.from.toLowerCase() !== input.sender.toLowerCase())
  ) {
    throw new Error('RHEA Swap EVM approval does not match the quoted source asset')
  }
  return Object.freeze({
    transaction: toEvmCallView(input.approval.tx),
    spender,
    amountRaw
  })
}

export interface RheaSwapQuoteSessionRecord {
  readonly schemaVersion: 1
  readonly quoteHandle: string
  readonly request: QuoteRequest
  readonly privateSwapScope?: Readonly<{
    walletId: string
    accountId: string
    zcashFundingSource?: 'transparent' | 'shielded'
    purpose?: PrivateQuotePurpose
  }>
  readonly quoteRaw: SwapQuoteDataRaw
  readonly receivedAt: number
  readonly expiresAt: number | null
  readonly build?: Readonly<{
    executionId: string
    request: SwapBuildRequestRaw
    raw: SwapBuildDataRaw
  }>
  readonly submission?: Readonly<{
    sourceHash: string
    orderId: string | null
    router: string
    statusChainId: string | null
    reportRequest: SwapReportRequestRaw
    reportStatus: 'pending' | 'reported' | 'failed'
    recordId?: string
    disposeAfterReport?: boolean
  }>
}

export interface RheaSwapQuoteSessionStore {
  readonly get: (quoteHandle: string) => Promise<RheaSwapQuoteSessionRecord | null>
  readonly put: (record: RheaSwapQuoteSessionRecord) => Promise<void>
  readonly delete: (quoteHandle: string) => Promise<void>
  readonly listUnreported: () => Promise<readonly string[]>
  readonly clear: () => Promise<void>
}

export type RheaSwapProtocolClient = Pick<
  import('./rhea-swap-catalog-client').RheaSwapCatalogClient,
  | 'getFromTokens'
  | 'getCrossChainToTokens'
  | 'quote'
  | 'buildSwap'
  | 'submitOrderRaw'
  | 'reportRaw'
  | 'getOrderStatusRaw'
> &
  Partial<
    Pick<
      import('./rhea-swap-catalog-client').RheaSwapCatalogClient,
      'getPublicConfidentialTransferStatus'
    >
  >

export class RheaSwapService {
  private readonly now: () => number
  private readonly createHandle: () => string
  private readonly catalogs = new Map<string, RheaSwapCatalogResult>()
  private readonly catalogRequests = new Map<string, Promise<RheaSwapCatalogResult>>()
  private portfolioTokens: readonly RheaSwapToken[] = Object.freeze([])
  private readonly reportDedup = new Map<string, DedupPromise<RheaSwapSubmissionView>>()
  private readonly sessionQueues = new Map<string, { queue: SerialTaskQueue; active: number }>()
  private clearingSessions = false
  private sessionEpoch = 0

  constructor(
    private readonly client: RheaSwapProtocolClient,
    private readonly sessions: RheaSwapQuoteSessionStore,
    options: { readonly now?: () => number; readonly createHandle?: () => string } = {}
  ) {
    this.now = options.now ?? Date.now
    this.createHandle = options.createHandle ?? (() => crypto.randomUUID())
  }

  async listTokens(input: {
    readonly direction: 'from' | 'cross-chain-to'
    readonly tokenListChainIds: readonly number[]
    readonly signal?: AbortSignal
    readonly refresh?: boolean
  }): Promise<RheaSwapCatalogResult> {
    const chainIds = this.parseTokenListChainIds(input.tokenListChainIds)
    const tokens: RheaSwapToken[] = []
    const failedChainIds: number[] = []
    let cursor = 0
    const worker = async () => {
      while (cursor < chainIds.length) {
        const chainId = chainIds[cursor++]
        try {
          const result = await this.readChainCatalog(input.direction, chainId, input)
          for (const token of result.tokens) tokens.push(token)
          if (result.failedChainIds.length > 0) failedChainIds.push(chainId)
        } catch {
          failedChainIds.push(chainId)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, chainIds.length) }, worker))
    const unique = new Map<string, RheaSwapToken>()
    for (const token of tokens) {
      if (isDeprecatedIntentsToken(token)) continue
      const key = token.isNative
        ? `${token.rheaChainId}:native:${token.assetId}`
        : `${token.rheaChainId}:${token.rheaAddress}`
      const previous = unique.get(key)
      unique.set(
        key,
        previous
          ? Object.freeze({
              ...previous,
              sources: Object.freeze([...new Set([...previous.sources, ...token.sources])])
            })
          : token
      )
    }
    // One row per chain address. A second native NEAR row would share wrap.near with
    // wNEAR and make the persisted NEAR catalog fail to parse, hiding its balances.
    const catalogTokens = [...unique.values()]
    return Object.freeze({
      tokens: Object.freeze(catalogTokens),
      failedChainIds: Object.freeze(failedChainIds.sort((left, right) => left - right))
    })
  }

  async quote(
    value: unknown,
    signal?: AbortSignal,
    privateSwapScope?: RheaSwapQuoteSessionRecord['privateSwapScope']
  ): Promise<RheaSwapQuoteView> {
    if (this.clearingSessions) throw new Error('RHEA Swap sessions are being cleared')
    const epoch = this.sessionEpoch
    const request = toRheaSwapProtocolRequest(
      parseRheaSwapQuoteRequest(value),
      privateSwapScope?.purpose
    )
    if (request.fromChain === 'zcash' && privateSwapScope) {
      const expectedFundingSource = request.sender.startsWith('u1') ? 'shielded' : 'transparent'
      if (
        (privateSwapScope.purpose === 'wallet-swap' &&
          (privateSwapScope.zcashFundingSource !== undefined ||
            expectedFundingSource === 'shielded') &&
          privateSwapScope.zcashFundingSource !== expectedFundingSource) ||
        (privateSwapScope.purpose === 'private-swap' &&
          (expectedFundingSource !== 'shielded' ||
            privateSwapScope.zcashFundingSource !== 'shielded'))
      ) {
        throw new Error('Swap funding source does not match the quoted Zcash account.')
      }
    }
    const quote = await this.client.quote(request, { signal, scope: privateSwapScope })
    this.assertQuoteMatchesRequest(quote, request)
    const quoteHandle = `rhea-quote:${this.createHandle()}`
    const record: RheaSwapQuoteSessionRecord = Object.freeze({
      schemaVersion: 1,
      quoteHandle,
      request,
      ...(privateSwapScope ? { privateSwapScope: Object.freeze({ ...privateSwapScope }) } : {}),
      quoteRaw: quote.raw,
      receivedAt: quote.receivedAt,
      expiresAt: quote.expiresAt ?? null
    })
    return this.runSessionOperation(quoteHandle, async () => {
      if (epoch !== this.sessionEpoch) throw new Error('RHEA Swap session was cleared')
      await this.sessions.put(record)
      return this.toQuoteView(record, quote)
    })
  }

  async selectRoute(quoteHandle: string, routeIndex: number): Promise<RheaSwapQuoteView> {
    const handle = this.parseQuoteHandle(quoteHandle)
    if (!Number.isSafeInteger(routeIndex) || routeIndex < 1 || routeIndex > 12) {
      throw new Error('RHEA Swap route selection is invalid')
    }
    return this.runSessionOperation(handle, async () => {
      if (this.clearingSessions) throw new Error('RHEA Swap sessions are being cleared')
      const epoch = this.sessionEpoch
      const record = await this.requireSession(handle)
      if (
        record.privateSwapScope?.purpose !== 'wallet-swap' &&
        record.privateSwapScope?.purpose !== 'private-swap'
      ) {
        throw new Error('RHEA Swap route selection is unavailable')
      }
      const original = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
      this.assertQuoteFresh(record, original)
      const alternatives = this.selectableAlternatives(original)
      const selected = alternatives[routeIndex - 1]
      if (!selected) throw new Error('RHEA Swap route is unavailable')
      const quoteRaw: SwapQuoteDataRaw = {
        ...record.quoteRaw,
        bestQuote: selected.raw,
        allQuotes: [
          record.quoteRaw.bestQuote,
          ...alternatives.filter(route => route !== selected).map(route => route.raw)
        ]
      }
      const quote = normalizeQuote(record.request, quoteRaw, record.receivedAt)
      this.assertQuoteMatchesRequest(quote, record.request)
      const expiresAt = Math.min(
        record.expiresAt ?? Number.MAX_SAFE_INTEGER,
        quote.expiresAt ?? Number.MAX_SAFE_INTEGER
      )
      const selectedRecord: RheaSwapQuoteSessionRecord = Object.freeze({
        schemaVersion: 1,
        quoteHandle: `rhea-quote:${this.createHandle()}`,
        request: record.request,
        privateSwapScope: record.privateSwapScope,
        quoteRaw,
        receivedAt: record.receivedAt,
        expiresAt: expiresAt === Number.MAX_SAFE_INTEGER ? null : expiresAt
      })
      this.assertQuoteFresh(selectedRecord, quote)
      if (epoch !== this.sessionEpoch) throw new Error('RHEA Swap session was cleared')
      await this.sessions.put(selectedRecord)
      return this.toQuoteView(selectedRecord, quote)
    })
  }

  async prepare(quoteHandle: string, signal?: AbortSignal): Promise<RheaSwapReviewView> {
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () => this.prepareOnce(handle, signal))
  }

  async readPrivateSwapRequest(quoteHandle: string): Promise<Readonly<{
    request: QuoteRequest
    scope: NonNullable<RheaSwapQuoteSessionRecord['privateSwapScope']>
  }> | null> {
    const record = await this.requireSession(quoteHandle)
    return record.privateSwapScope
      ? Object.freeze({ request: record.request, scope: record.privateSwapScope })
      : null
  }

  async readQuoteSecurityContext(quoteHandle: string): Promise<
    Readonly<{
      request: QuoteRequest
      scope: RheaSwapQuoteSessionRecord['privateSwapScope'] | null
    }>
  > {
    const record = await this.requireSession(quoteHandle)
    return Object.freeze({ request: record.request, scope: record.privateSwapScope ?? null })
  }

  async readQuoteView(quoteHandle: string): Promise<RheaSwapQuoteView> {
    const record = await this.requireSession(quoteHandle)
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    this.assertQuoteFresh(record, quote)
    return this.toQuoteView(record, quote)
  }

  private async prepareOnce(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapReviewView> {
    const record = await this.requireSession(quoteHandle)
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    this.assertQuoteFresh(record, quote)
    const build = await this.client.buildSwap({ quote, signal, scope: record.privateSwapScope })
    this.assertBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose)
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const updated = Object.freeze({
      ...record,
      build: Object.freeze({
        executionId: build.executionId,
        request: build.request,
        raw: build.raw
      })
    })
    await this.sessions.put(updated)
    const rawTimeEstimate = build.deposit?.timeEstimate
    const timeEstimateSeconds =
      typeof rawTimeEstimate === 'string' ? Number(rawTimeEstimate) : rawTimeEstimate
    return Object.freeze({
      ...this.toQuoteView(updated, quote),
      estimatedOut: build.estimatedOut,
      minAmountOut: build.minAmountOut,
      router: build.router,
      executionId: build.executionId,
      ...(record.request.confidentiality === 'basic' &&
      typeof timeEstimateSeconds === 'number' &&
      Number.isFinite(timeEstimateSeconds) &&
      timeEstimateSeconds > 0
        ? { timeEstimateSeconds }
        : {}),
      isCrossChain: build.isCrossChain,
      fromChain: build.fromChain,
      toChain: build.toChain,
      tokenIn: build.tokenIn,
      tokenOut: build.tokenOut,
      amountIn: build.amountIn,
      execution: toRheaSwapExecutionView(build)
    })
  }

  async readPreparedBuild(quoteHandle: string): Promise<SwapBuild> {
    const record = await this.requireSession(quoteHandle)
    if (!record.build) throw new Error('RHEA Swap has not been prepared')
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    this.assertQuoteFresh(record, quote)
    const build = normalizeBuild(record.build.raw, record.build.executionId, record.build.request)
    this.assertBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose)
    return build
  }

  async readZcashTransferDeadline(
    quoteHandle: string,
    transfer: {
      readonly executionId: string
      readonly to: string
      readonly amountZats: string
      readonly fundingSource?: 'transparent' | 'shielded'
    }
  ): Promise<number> {
    const record = await this.requireSession(quoteHandle)
    if (
      (record.privateSwapScope?.purpose === 'wallet-swap' ||
        (record.privateSwapScope?.purpose === 'private-swap' &&
          record.request.fromChain === 'zcash')) &&
      transfer.fundingSource !== (record.privateSwapScope.zcashFundingSource ?? 'transparent')
    ) {
      throw new Error('Swap funding source has changed. Get a new quote.')
    }
    const build = this.readBuild(record)
    if (
      build.execution.kind !== 'zcash-transfer' ||
      build.fromChain !== 'zcash' ||
      build.executionId !== transfer.executionId ||
      build.execution.depositAddress !== transfer.to ||
      build.execution.amount !== transfer.amountZats
    ) {
      throw new Error('RHEA Swap transfer does not match its prepared quote')
    }
    return getRheaSwapQuoteDeadline(record)
  }

  async readEvmTransactionPlan(quoteHandle: string): Promise<RheaSwapEvmTransactionPlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record)
    if (build.execution.kind !== 'evm-transaction') {
      throw new Error('RHEA Swap build is not an EVM transaction')
    }
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const expectedSender = build.request.sender.toLowerCase()
    if (
      (build.execution.tx.from && build.execution.tx.from.toLowerCase() !== expectedSender) ||
      String(build.execution.tx.chainId) !== String(build.fromChain)
    ) {
      throw new Error('RHEA Swap EVM transaction does not match its source account')
    }
    const approvalView = readExactEvmApproval({
      approval: build.execution.approval,
      chainId: build.execution.tx.chainId,
      sender: build.request.sender,
      tokenIn: build.request.tokenIn,
      amountIn: build.amountIn
    })
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      transaction: toEvmCallView(build.execution.tx),
      approval: approvalView
    })
  }

  async readEvmSignaturePlan(
    quoteHandle: string,
    allowExpired = false
  ): Promise<RheaSwapEvmSignaturePlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record, allowExpired)
    if (build.execution.kind !== 'evm-signature') {
      throw new Error('RHEA Swap build is not an EVM signature order')
    }
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const request = build.execution.request
    const sender = record.request.sender
    const domainChainId = request.typedData.domain.chainId
    const { receiver } = request.typedData.message
    const recipient = record.request.recipient ?? sender
    const orderReceiver =
      receiver === '0x0000000000000000000000000000000000000000' ? sender : receiver
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    if (
      !/^0x[0-9a-fA-F]{40}$/.test(sender) ||
      request.chainId !== Number(build.fromChain) ||
      request.router !== 'cow' ||
      build.router !== 'cow' ||
      quote.route.router !== 'cow' ||
      (request.signingScheme !== undefined && request.signingScheme !== 'eip712') ||
      (receiver !== undefined &&
        (typeof orderReceiver !== 'string' ||
          orderReceiver.toLowerCase() !== recipient.toLowerCase())) ||
      ((domainChainId !== undefined || build.request.enableDestinationSwap === false) &&
        String(domainChainId) !== String(request.chainId)) ||
      ((quote.id !== undefined || build.request.enableDestinationSwap === false) &&
        request.quoteId !== quote.id) ||
      (build.request.quoteId !== undefined && request.quoteId !== build.request.quoteId)
    ) {
      throw new Error('RHEA Swap signature order does not match its quote')
    }
    const typedDataJson = JSON.stringify(request.typedData)
    if (typedDataJson.length === 0 || typedDataJson.length > 256 * 1024) {
      throw new Error('RHEA Swap typed data is invalid')
    }
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      chainId: request.chainId,
      sender,
      signingScheme: request.signingScheme ?? null,
      typedDataJson,
      approval: readExactEvmApproval({
        approval: build.execution.approval,
        chainId: request.chainId,
        sender,
        tokenIn: build.request.tokenIn,
        amountIn: build.amountIn
      })
    })
  }

  async readSolanaTransactionPlan(quoteHandle: string): Promise<RheaSwapSolanaTransactionPlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record)
    if (build.execution.kind !== 'solana-transaction') {
      throw new Error('RHEA Swap build is not a Solana transaction')
    }
    if (
      build.execution.metadata?.version?.toLowerCase() === 'v1' ||
      (build.execution.format.toLowerCase() === 'base64' &&
        /^g[QRST]/.test(build.execution.transaction))
    ) {
      throw new Error('RHEA Swap Solana v1 transactions are not supported')
    }
    const metadata = build.execution.metadata
    const lookupTables = metadata?.addressLookupTableAddresses ?? []
    if (
      lookupTables.length > 32 ||
      (metadata?.txValidUntil !== undefined &&
        (!Number.isSafeInteger(metadata.txValidUntil) || metadata.txValidUntil < 0)) ||
      (metadata?.transactionSize !== undefined &&
        (!Number.isSafeInteger(metadata.transactionSize) ||
          metadata.transactionSize <= 0 ||
          metadata.transactionSize > 1_232))
    ) {
      throw new Error('RHEA Swap Solana metadata is invalid')
    }
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      chain: build.execution.chain,
      transaction: this.parseBoundedString(
        build.execution.transaction,
        'RHEA Swap Solana transaction',
        2_464
      ),
      format: this.parseBoundedString(build.execution.format, 'RHEA Swap Solana format', 32),
      metadata: Object.freeze({
        addressLookupTableAddresses: Object.freeze(
          lookupTables.map((address, index) =>
            this.parseBoundedString(address, `RHEA Swap Solana lookup table ${index}`, 64)
          )
        ),
        recentBlockhash:
          metadata?.recentBlockhash === undefined
            ? null
            : this.parseBoundedString(
                metadata.recentBlockhash,
                'RHEA Swap Solana recent blockhash',
                64
              ),
        txValidUntil: metadata?.txValidUntil ?? null,
        transactionSize: metadata?.transactionSize ?? null
      })
    })
  }

  async readNearTransactionBatchPlan(
    quoteHandle: string
  ): Promise<RheaSwapNearTransactionBatchPlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record)
    if (build.execution.kind !== 'near-transaction-batch') {
      throw new Error('RHEA Swap build is not a NEAR transaction batch')
    }
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    if (build.execution.transactions.length === 0 || build.execution.transactions.length > 16) {
      throw new Error('RHEA Swap NEAR transaction batch size is invalid')
    }
    const transactions = build.execution.transactions.map((transaction, index) => {
      if (transaction.actions.length === 0 || transaction.actions.length > 100) {
        throw new Error(`RHEA Swap NEAR transaction ${index} actions are invalid`)
      }
      const actionsJson = JSON.stringify(transaction.actions)
      if (actionsJson.length === 0 || actionsJson.length > 256 * 1024) {
        throw new Error(`RHEA Swap NEAR transaction ${index} is too large`)
      }
      const actions: unknown = JSON.parse(actionsJson)
      if (!Array.isArray(actions)) {
        throw new Error(`RHEA Swap NEAR transaction ${index} actions are invalid`)
      }
      return Object.freeze({
        signerId:
          transaction.signerId === undefined
            ? null
            : this.parseBoundedString(transaction.signerId, `RHEA Swap NEAR signer ${index}`, 64),
        receiverId: this.parseBoundedString(
          transaction.receiverId,
          `RHEA Swap NEAR receiver ${index}`,
          64
        ),
        actions: Object.freeze(actions)
      })
    })
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      chain: build.execution.chain,
      tokenIn: build.request.tokenIn,
      amountIn: build.amountIn,
      transactions: Object.freeze(transactions)
    })
  }

  async recordTransactionSubmission(
    quoteHandle: string,
    sourceHashValue: string
  ): Promise<RheaSwapSubmissionView> {
    const sourceHash = this.parseSourceHash(sourceHashValue)
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () =>
      this.recordTransactionSubmissionOnce(handle, sourceHash)
    )
  }

  private async recordTransactionSubmissionOnce(
    quoteHandle: string,
    sourceHash: string
  ): Promise<RheaSwapSubmissionView> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record, true)
    if (build.execution.kind === 'evm-signature') {
      throw new Error('RHEA Swap signature execution requires order submission')
    }
    return this.saveSubmission(record, build, {
      sourceHash,
      orderId:
        build.order?.orderId ?? build.deposit?.orderId ?? build.deposit?.depositAddress ?? null,
      router: build.order?.router ?? build.router,
      statusChainId: build.order?.chainId ?? null
    })
  }

  async submitSignedOrder(
    quoteHandle: string,
    signatureValue: string,
    signingSchemeValue?: string,
    signal?: AbortSignal
  ): Promise<RheaSwapSubmissionView> {
    const signature = this.parseSignature(signatureValue)
    const signingScheme =
      signingSchemeValue === undefined
        ? undefined
        : this.parseBoundedString(signingSchemeValue, 'RHEA Swap signing scheme', 64)
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () =>
      this.submitSignedOrderOnce(handle, signature, signingScheme, signal)
    )
  }

  private async submitSignedOrderOnce(
    quoteHandle: string,
    signature: string,
    signingScheme: string | undefined,
    signal: AbortSignal | undefined
  ): Promise<RheaSwapSubmissionView> {
    const record = await this.requireSession(quoteHandle)
    if (record.submission) return this.toSubmissionView(record)
    const build = this.readBuild(record, true)
    if (build.execution.kind !== 'evm-signature' || !build.quoteId) {
      throw new Error('RHEA Swap build does not accept a signature order')
    }
    const plan = await this.readEvmSignaturePlan(quoteHandle, true)
    if (signingScheme !== undefined && signingScheme !== 'eip712') {
      throw new Error('RHEA Swap CoW order signing scheme is invalid')
    }
    const submitted: SwapOrderSubmitDataRaw = await this.client.submitOrderRaw(
      {
        router: 'cow',
        quoteId: build.execution.request.quoteId,
        signature,
        signingScheme: 'eip712'
      },
      { signal }
    )
    const orderId = this.parseOrderId(submitted.orderId)
    const statusChainId = String(plan.chainId)
    if (
      submitted.router !== 'cow' ||
      (submitted.chainId !== undefined && String(submitted.chainId) !== statusChainId)
    ) {
      throw new Error('RHEA Swap submitted order does not match its quote')
    }
    return this.saveSubmission(record, build, {
      sourceHash: orderId,
      orderId,
      router: 'cow',
      statusChainId
    })
  }

  async reportSubmission(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapSubmissionView> {
    const handle = this.parseQuoteHandle(quoteHandle)
    let dedup = this.reportDedup.get(handle)
    if (!dedup) {
      dedup = new DedupPromise<RheaSwapSubmissionView>()
      this.reportDedup.set(handle, dedup)
    }
    try {
      return await dedup.run(() =>
        this.runSessionOperation(handle, () => this.reportSubmissionOnce(handle, signal))
      )
    } finally {
      if (!dedup.isPending) this.reportDedup.delete(handle)
    }
  }

  async canRecoverTransactionSubmission(quoteHandle: string): Promise<boolean> {
    const record = await this.sessions.get(this.parseQuoteHandle(quoteHandle))
    if (!record?.build) return false
    try {
      this.readBuild(record, true)
      return true
    } catch {
      return false
    }
  }

  async retryPendingReports(): Promise<boolean> {
    const handles = await this.sessions.listUnreported()
    const outcomes = await Promise.allSettled(handles.map(handle => this.reportSubmission(handle)))
    return outcomes.some(outcome => outcome.status === 'rejected')
  }

  async retireReportedSubmission(quoteHandle: string): Promise<void> {
    const handle = this.parseQuoteHandle(quoteHandle)
    await this.runSessionOperation(handle, async () => {
      const record = await this.requireSession(handle)
      if (!record.submission) return
      if (record.submission.reportStatus === 'reported') {
        await this.sessions.delete(handle)
        return
      }
      await this.sessions.put(
        Object.freeze({
          ...record,
          submission: Object.freeze({ ...record.submission, disposeAfterReport: true })
        })
      )
    })
  }

  private async reportSubmissionOnce(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapSubmissionView> {
    const record = await this.requireSession(quoteHandle)
    if (!record.submission) throw new Error('RHEA Swap has not been submitted')
    if (record.submission.reportStatus === 'reported') return this.toSubmissionView(record)
    try {
      const result =
        record.request.confidentiality === 'basic'
          ? undefined
          : await this.client.reportRaw(record.submission.reportRequest, { signal })
      const recordId = readRheaSwapReportRecordId(result?.id)
      const updated = Object.freeze({
        ...record,
        submission: Object.freeze({
          ...record.submission,
          reportStatus: 'reported' as const,
          ...(recordId === undefined ? {} : { recordId })
        })
      })
      if (updated.submission.disposeAfterReport) await this.sessions.delete(quoteHandle)
      else await this.sessions.put(updated)
      return this.toSubmissionView(updated)
    } catch (error) {
      await this.sessions
        .put(
          Object.freeze({
            ...record,
            submission: Object.freeze({ ...record.submission, reportStatus: 'failed' as const })
          })
        )
        .catch(() => {})
      throw error
    }
  }

  async getOrderStatus(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapOrderStatusView> {
    const record = await this.requireSession(quoteHandle)
    const submission = record.submission
    if (!submission) throw new Error('RHEA Swap has not been submitted')
    let status: SwapOrderStatusDataRaw
    if (
      usesPublicConfidentialTransferAdapter({
        referral: record.request.extensions?.referral
      })
    ) {
      if (!this.client.getPublicConfidentialTransferStatus || !submission.orderId) {
        throw new Error('Confidential transfer order is unavailable')
      }
      status = await this.client.getPublicConfidentialTransferStatus(submission.orderId, signal)
    } else {
      status = await this.readOrderObservation(submission, signal)
    }
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      orderId: record.submission.orderId,
      router: record.submission.router,
      status: normalizeOrderStatus(status),
      destinationHash: readRheaDestinationHash(status) ?? null
    })
  }

  private isOneClickOrder(record: RheaSwapQuoteSessionRecord): boolean {
    return isOneClickConfidentialRoute(
      record.request.confidentiality,
      record.request.extensions?.referral,
      record.quoteRaw?.bestQuote.bridge
    )
  }

  private async readPublicConfidentialObservation(
    record: RheaSwapQuoteSessionRecord,
    orderId: string | null,
    signal?: AbortSignal
  ): Promise<SwapOrderStatusDataRaw | null> {
    const scope = record.privateSwapScope
    if (!scope || !record.build || !this.client.getPublicConfidentialTransferStatus) return null
    const order = this.readBuild(record, true).deposit
    if (!order || order.depositAddress !== orderId) return null
    const viewer =
      order.viewer ??
      publicConfidentialRefundViewer(
        record.request.fromChain,
        record.request.sender,
        record.privateSwapScope?.purpose
      )
    if (!viewer) return null
    const { depositAddress, depositMemo } = order
    return this.client.getPublicConfidentialTransferStatus(
      { depositAddress, ...(depositMemo === undefined ? {} : { depositMemo }), viewer },
      { walletId: scope.walletId, accountId: scope.accountId },
      signal
    )
  }

  private async readOrderObservation(
    submission: NonNullable<RheaSwapQuoteSessionRecord['submission']>,
    signal?: AbortSignal
  ): Promise<SwapOrderStatusDataRaw> {
    const { orderId, recordId, router, statusChainId, sourceHash } = submission
    const intents = isRheaIntentsRoute(router)
    const readSettlement = (observation: SwapOrderStatusDataRaw) => {
      if (!intents) return observation
      if (observation.provider === 'evm_receipt') return undefined
      if (readRheaDestinationHash(observation)?.toLowerCase() === sourceHash.toLowerCase()) {
        return undefined
      }
      return observation
    }
    const orderQuery =
      orderId === null
        ? undefined
        : { orderId, router, ...(statusChainId === null ? {} : { chainId: statusChainId }) }
    let incompleteOrder: SwapOrderStatusDataRaw | undefined
    if (orderQuery && (intents || recordId === undefined)) {
      try {
        const observation = readSettlement(
          await this.client.getOrderStatusRaw(orderQuery, { signal })
        )
        if (observation) {
          const status = normalizeOrderStatus(observation)
          if (
            !intents ||
            recordId === undefined ||
            status === 'failed' ||
            status === 'refunded' ||
            status === 'expired' ||
            (status === 'completed' && readRheaDestinationHash(observation))
          ) {
            return observation
          }
          incompleteOrder = observation
        }
      } catch (error) {
        if (signal?.aborted || recordId === undefined) throw error
      }
    }
    if (recordId !== undefined) {
      try {
        const observation = readSettlement(
          await this.client.getOrderStatusRaw({ recordId }, { signal })
        )
        if (
          observation &&
          (!incompleteOrder ||
            (normalizeOrderStatus(observation) === 'completed' &&
              readRheaDestinationHash(observation)))
        ) {
          return observation
        }
      } catch (error) {
        if (signal?.aborted || !incompleteOrder) throw error
      }
    }
    if (incompleteOrder) return incompleteOrder
    if (orderQuery === undefined && recordId === undefined) {
      throw new Error('RHEA Swap has no order status key')
    }
    return { status: 'pending' }
  }

  async hasRecordedOrder(quoteHandle: string): Promise<boolean> {
    const record = await this.sessions.get(this.parseQuoteHandle(quoteHandle))
    return Boolean(record?.submission?.orderId)
  }

  discard(quoteHandle: string): Promise<void> {
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () => this.sessions.delete(handle))
  }

  async clearSessions(): Promise<void> {
    this.clearingSessions = true
    this.sessionEpoch += 1
    try {
      await Promise.all(
        [...this.sessionQueues.values()].map(state => state.queue.run(async () => {}))
      )
      await this.sessions.clear()
    } finally {
      this.clearingSessions = false
    }
  }

  private async runSessionOperation<T>(handle: string, operation: () => Promise<T>): Promise<T> {
    if (this.clearingSessions) throw new Error('RHEA Swap sessions are being cleared')
    let state = this.sessionQueues.get(handle)
    if (!state) {
      state = { queue: new SerialTaskQueue(), active: 0 }
      this.sessionQueues.set(handle, state)
    }
    state.active += 1
    try {
      return await state.queue.run(operation)
    } finally {
      state.active -= 1
      if (state.active === 0) this.sessionQueues.delete(handle)
    }
  }

  getCachedSourceTokens(): readonly RheaSwapToken[] {
    return this.portfolioTokens
  }

  private readChainCatalog(
    direction: 'from' | 'cross-chain-to',
    chainId: number,
    options: { readonly signal?: AbortSignal; readonly refresh?: boolean }
  ): Promise<RheaSwapCatalogResult> {
    const { signal, refresh } = options
    signal?.throwIfAborted()
    const key = `${direction}:${chainId}`
    const cached = this.catalogs.get(key)
    if (!refresh && cached) return Promise.resolve(cached)

    const load = async () => {
      const rows = await (direction === 'from'
        ? this.client.getFromTokens({ chainId }, { signal })
        : this.client.getCrossChainToTokens({ chainId }, { signal }))
      const tokens: RheaSwapToken[] = []
      let malformed = false
      for (const item of rows) {
        try {
          tokens.push(toRheaSwapToken(item))
        } catch {
          malformed = true
        }
      }
      return Object.freeze({
        tokens: Object.freeze(tokens),
        failedChainIds: Object.freeze(malformed ? [chainId] : [])
      })
    }

    if (signal) return load()
    const pending = this.catalogRequests.get(key)
    if (pending) return pending
    const request = load()
      .then(result => {
        if (
          result.failedChainIds.length === 0 &&
          result.tokens.length > 0 &&
          result.tokens.every(token => token.sources.length > 0 && !token.isDisplaySeed)
        ) {
          this.catalogs.set(key, result)
          if (direction === 'from') {
            this.portfolioTokens = Object.freeze([
              ...this.portfolioTokens.filter(token => token.tokenListChainId !== chainId),
              ...mergeCatalogTokens(result.tokens).map(token =>
                token.isNative
                  ? token
                  : Object.freeze({
                      ...token,
                      contractAddress: token.contractAddress ?? token.rheaAddress
                    })
              )
            ])
          }
        }
        return result
      })
      .finally(() => this.catalogRequests.delete(key))
    this.catalogRequests.set(key, request)
    return request
  }

  private parseTokenListChainIds(value: readonly number[]): readonly number[] {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > RHEA_SWAP_CHAIN_CATALOG.length
    ) {
      throw new Error('Invalid RHEA Swap chain list')
    }
    const supported = new Set(RHEA_SWAP_CHAIN_CATALOG.map(chain => chain.tokenListChainId))
    if (
      value.some(chainId => !Number.isSafeInteger(chainId) || !supported.has(chainId)) ||
      new Set(value).size !== value.length
    ) {
      throw new Error('Invalid RHEA Swap chain list')
    }
    return Object.freeze([...value])
  }

  private async requireSession(quoteHandle: string): Promise<RheaSwapQuoteSessionRecord> {
    const parsed = this.parseQuoteHandle(quoteHandle)
    const record = await this.sessions.get(parsed)
    if (!record || record.quoteHandle !== parsed || record.schemaVersion !== 1) {
      throw new Error('RHEA Swap quote session was not found')
    }
    return record
  }

  private readBuild(record: RheaSwapQuoteSessionRecord, allowExpired = false): SwapBuild {
    if (!record.build) throw new Error('RHEA Swap has not been prepared')
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    if (!allowExpired) this.assertQuoteFresh(record, quote)
    const build = normalizeBuild(record.build.raw, record.build.executionId, record.build.request)
    this.assertBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose)
    return build
  }

  private async saveSubmission(
    record: RheaSwapQuoteSessionRecord,
    build: SwapBuild,
    reference: {
      readonly sourceHash: string
      readonly orderId: string | null
      readonly router: string
      readonly statusChainId: string | null
    }
  ): Promise<RheaSwapSubmissionView> {
    if (record.submission) {
      const canRestoreMissingOrderId =
        record.submission.orderId === null && reference.orderId !== null
      if (
        record.submission.sourceHash !== reference.sourceHash ||
        (!canRestoreMissingOrderId && record.submission.orderId !== reference.orderId) ||
        record.submission.router !== reference.router ||
        record.submission.statusChainId !== reference.statusChainId
      ) {
        throw new Error('RHEA Swap submission is already bound to different evidence')
      }
      if (canRestoreMissingOrderId) {
        const updated: RheaSwapQuoteSessionRecord = Object.freeze({
          ...record,
          submission: Object.freeze({
            ...record.submission,
            orderId: reference.orderId,
            reportRequest: this.createReportRequest(build, reference)
          })
        })
        await this.sessions.put(updated)
        return this.toSubmissionView(updated)
      }
      return this.toSubmissionView(record)
    }
    const reportRequest = this.createReportRequest(build, reference)
    const updated: RheaSwapQuoteSessionRecord = Object.freeze({
      ...record,
      submission: Object.freeze({
        ...reference,
        reportRequest,
        reportStatus: 'pending' as const
      })
    })
    await this.sessions.put(updated)
    return this.toSubmissionView(updated)
  }

  private createReportRequest(
    build: SwapBuild,
    reference: { readonly sourceHash: string; readonly orderId: string | null }
  ): SwapReportRequestRaw {
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const executionDepositAddress =
      'depositAddress' in build.execution ? build.execution.depositAddress : undefined
    const depositAddress = build.deposit?.depositAddress ?? executionDepositAddress ?? ''
    if ('depositAddress' in build.execution && !depositAddress.trim()) {
      throw new Error('RHEA Swap deposit execution is missing its deposit address')
    }
    return Object.freeze({
      sender: build.request.sender,
      recipient: build.request.recipient ?? build.request.sender,
      from_hash: reference.sourceHash,
      from_token: build.request.tokenIn,
      to_token: build.request.tokenOut,
      deposit_address: depositAddress,
      from_chain: build.request.fromChain,
      to_chain: build.request.toChain,
      is_cross_chain: build.isCrossChain,
      amount_in: build.request.amountIn,
      estimated_out: build.estimatedOut,
      router: build.router,
      tx_type: build.isCrossChain ? 'cross-chain' : 'same-chain',
      ...(reference.orderId ? { swapId: reference.orderId } : {})
    })
  }

  private toSubmissionView(record: RheaSwapQuoteSessionRecord): RheaSwapSubmissionView {
    if (!record.build || !record.submission) throw new Error('RHEA Swap has not been submitted')
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: record.build.executionId,
      router: record.submission.router,
      sourceHash: record.submission.sourceHash,
      orderId: record.submission.orderId,
      statusChainId: record.submission.statusChainId,
      reportStatus: record.submission.reportStatus
    })
  }

  private parseSourceHash(value: string): string {
    return this.parseBoundedString(value, 'RHEA Swap source hash', 256)
  }

  private parseOrderId(value: unknown): string {
    return this.parseBoundedString(value, 'RHEA Swap order ID', 256)
  }

  private parseSignature(value: string): string {
    const signature = this.parseBoundedString(value, 'RHEA Swap signature', 1_024)
    if (!/^0x[0-9a-fA-F]+$/.test(signature) || signature.length % 2 !== 0) {
      throw new Error('RHEA Swap signature is invalid')
    }
    return signature
  }

  private parseBoundedString(value: unknown, label: string, maximum: number): string {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > maximum ||
      value.trim() !== value ||
      /[\u0000-\u001f\u007f-\u009f]/.test(value)
    ) {
      throw new Error(`${label} is invalid`)
    }
    return value
  }

  private parseQuoteHandle(value: string): string {
    if (!/^rhea-quote:[0-9A-Za-z:_-]{1,128}$/.test(value)) {
      throw new Error('Invalid RHEA Swap quote handle')
    }
    return value
  }

  private assertQuoteFresh(record: RheaSwapQuoteSessionRecord, quote: Quote): void {
    if (
      !isRheaSwapQuoteFresh(
        { receivedAt: record.receivedAt, expiresAt: record.expiresAt ?? quote.expiresAt ?? null },
        this.now()
      )
    ) {
      throw new Error('RHEA Swap quote expired')
    }
  }

  private assertQuoteMatchesRequest(quote: Quote, request: QuoteRequest): void {
    if (BigInt(quote.estimatedOut) <= 0n || BigInt(quote.minAmountOut) <= 0n) {
      throw new Error('Amount is below the minimum for this Swap route')
    }
    if (
      quote.fromChain !== request.fromChain ||
      quote.toChain !== request.toChain ||
      quote.tokenIn.address !== request.tokenIn.address ||
      quote.tokenOut.address !== request.tokenOut.address ||
      quote.amountIn !== request.amountIn ||
      quote.buildContext.request.sender !== request.sender ||
      quote.buildContext.request.recipient !== request.recipient ||
      quote.buildContext.request.confidentiality !== request.confidentiality
    ) {
      throw new Error('RHEA Swap quote does not match its request')
    }
    if (
      request.confidentiality === 'basic' &&
      !quote.route.router.toLowerCase().includes('nearintents')
    ) {
      throw new Error('RHEA Swap confidential quote did not use the Near Intents route')
    }
  }

  private assertBuildMatchesQuote(
    build: SwapBuild,
    quote: Quote,
    purpose?: PrivateQuotePurpose
  ): void {
    const mismatches = [
      ['isCrossChain', purpose === 'private-cross-chain-withdraw' && !build.isCrossChain],
      [
        'execution kind',
        purpose === 'private-cross-chain-withdraw' && build.execution.kind !== 'evm-transaction'
      ],
      ['fromChain', build.fromChain !== quote.fromChain],
      ['toChain', build.toChain !== quote.toChain],
      [
        'tokenIn.address',
        !sameQuoteAssetAddress(
          build.tokenIn.address,
          quote.tokenIn.address,
          quote.fromChain,
          quote.tokenIn.isNative === true
        )
      ],
      [
        'tokenOut.address',
        !sameQuoteAssetAddress(
          build.tokenOut.address,
          quote.tokenOut.address,
          quote.toChain,
          quote.tokenOut.isNative === true
        )
      ],
      [
        'tokenIn.decimals',
        quote.tokenIn.decimals !== undefined && build.tokenIn.decimals !== quote.tokenIn.decimals
      ],
      [
        'tokenOut.decimals',
        quote.tokenOut.decimals !== undefined && build.tokenOut.decimals !== quote.tokenOut.decimals
      ],
      ['amountIn', build.amountIn !== quote.amountIn],
      ['requested fromChain', build.request?.fromChain !== quote.buildContext.request.fromChain],
      ['requested toChain', build.request?.toChain !== quote.buildContext.request.toChain],
      ['requested tokenIn', build.request?.tokenIn !== quote.buildContext.request.tokenIn],
      ['requested tokenOut', build.request?.tokenOut !== quote.buildContext.request.tokenOut],
      ['requested amountIn', build.request?.amountIn !== quote.buildContext.request.amountIn],
      ['requested router', build.request?.router !== quote.route.router],
      [
        'requested bridge provider',
        build.request?.enableDestinationSwap === false &&
          build.request.bridgeProvider !== quote.buildContext.bridgeProvider
      ],
      ['requested expectedOut', build.request?.expectedOut !== quote.estimatedOut],
      ['requested minAmountOut', build.request?.minAmountOut !== quote.minAmountOut],
      ['sender', build.request?.sender !== quote.buildContext.request.sender],
      ['recipient', build.request?.recipient !== quote.buildContext.request.recipient],
      [
        'confidentiality',
        build.request?.confidentiality !== quote.buildContext.request.confidentiality
      ],
      [
        'confidentiality route',
        quote.buildContext.request.confidentiality === 'basic' &&
          !build.router.toLowerCase().includes('nearintents')
      ],
      [
        'output',
        BigInt(build.estimatedOut) <= 0n ||
          BigInt(build.minAmountOut) <= 0n ||
          BigInt(build.minAmountOut) > BigInt(build.estimatedOut)
      ]
    ] as const
    for (const [field, mismatch] of mismatches) {
      if (mismatch) throw new Error(`RHEA Swap build does not match its quote (${field})`)
    }
  }

  private toQuoteView(record: RheaSwapQuoteSessionRecord, quote: Quote): RheaSwapQuoteView {
    if (!record.request.recipient) throw new Error('RHEA Swap quote is missing its recipient')
    const bps = record.request.confidentiality === 'basic' ? quote.route.raw.appFeeBps : undefined
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      recipient: record.request.recipient,
      estimatedOut: quote.estimatedOut,
      minAmountOut: quote.minAmountOut,
      ...(typeof bps === 'number' && Number.isSafeInteger(bps) && bps >= 0 && bps <= 10_000
        ? { appFeeBps: bps }
        : {}),
      router: quote.route.router,
      routerName: readRheaSwapRouterName(quote.route.raw?.routerName),
      alternatives: Object.freeze(
        this.selectableAlternatives(quote).map((route, index) =>
          Object.freeze({
            index: index + 1,
            router: route.router,
            routerName: readRheaSwapRouterName(route.raw?.routerName),
            estimatedOut: route.amountOut,
            minAmountOut: route.minAmountOut
          })
        )
      ),
      receivedAt: quote.receivedAt,
      expiresAt: record.expiresAt
    })
  }

  private selectableAlternatives(quote: Quote): Quote['alternatives'] {
    return quote.alternatives
      .filter(
        route =>
          route.router.length <= 128 &&
          /^(0|[1-9]\d{0,77})$/.test(route.amountOut) &&
          /^(0|[1-9]\d{0,77})$/.test(route.minAmountOut) &&
          BigInt(route.amountOut) > 0n &&
          BigInt(route.minAmountOut) > 0n &&
          (route.router !== quote.route.router ||
            route.amountOut !== quote.route.amountOut ||
            route.minAmountOut !== quote.route.minAmountOut ||
            route.bridgeProvider !== quote.route.bridgeProvider)
      )
      .slice(0, 12)
  }
}

export class MemoryRheaSwapQuoteSessionStore implements RheaSwapQuoteSessionStore {
  private readonly records = new Map<string, RheaSwapQuoteSessionRecord>()

  async get(quoteHandle: string): Promise<RheaSwapQuoteSessionRecord | null> {
    return this.records.get(quoteHandle) ?? null
  }

  async listUnreported(): Promise<readonly string[]> {
    return [...this.records.values()]
      .filter(record => record.submission && record.submission.reportStatus !== 'reported')
      .map(record => record.quoteHandle)
  }

  async clear(): Promise<void> {
    this.records.clear()
  }

  async put(record: RheaSwapQuoteSessionRecord): Promise<void> {
    this.records.delete(record.quoteHandle)
    this.records.set(record.quoteHandle, record)
    while (this.records.size > MAXIMUM_SESSION_RECORDS) {
      const oldest = this.records.keys().next().value
      if (oldest === undefined) break
      this.records.delete(oldest)
    }
  }

  async delete(quoteHandle: string): Promise<void> {
    this.records.delete(quoteHandle)
  }
}
