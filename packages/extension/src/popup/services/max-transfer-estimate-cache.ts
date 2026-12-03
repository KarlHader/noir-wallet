import { DedupPromise, TimeoutError, withTimeout } from '@/lib/async-utils'
import { safeBig } from '@/lib/big'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import {
  TRANSFER_SYNC_REQUIRED_MESSAGE,
  ZcashSyncRequiredError
} from '@/core/zcash/transfer-result'
import { classifyError } from '@/lib/errors'
import { sanitizeDiagnosticMessage } from '@/lib/diagnostic-log'
import { logger } from '@/lib/logger'
import type { FeeQuote, FeeTier } from '@/config/fee'
import type { FundingSource } from '@/types'
import { resolveTransferMaximum } from './transfer-maximum'
import { zcashWalletRuntimeClient, type MaxTransferEstimate } from './zcash-wallet-runtime-client'

export interface MaxTransferContext {
  readonly memo?: string
  readonly fundingSource: FundingSource
  readonly enabled: boolean
  readonly walletId: string | null
  readonly accountId: string | null
  readonly network: string
  readonly available: string
  readonly pending: string
  readonly rpcPreference: unknown
  readonly rpcScope: string
  readonly scopeKey?: string
  readonly timeoutMs?: number
}

type Client = Pick<typeof zcashWalletRuntimeClient, 'getFeeQuote' | 'estimateMaxTransfer'>

function entryKey(to: string, tier: FeeTier): string {
  return JSON.stringify([to, tier])
}

function contextKey(context: MaxTransferContext): string {
  return JSON.stringify([
    context.memo,
    context.fundingSource,
    context.enabled,
    context.walletId,
    context.accountId,
    context.network,
    context.available,
    context.pending,
    context.rpcPreference,
    context.rpcScope,
    context.scopeKey,
    context.timeoutMs
  ])
}

function validEstimate(
  estimate: MaxTransferEstimate,
  tier: FeeTier,
  now: number,
  quoteId?: string
): boolean {
  return (
    !!estimate.feeQuote &&
    (quoteId === undefined || estimate.feeQuote.id === quoteId) &&
    estimate.feeQuote.expiresAt > now &&
    Number(estimate.marginalFeeZats) ===
      marginalFeeForTier(tier, estimate.feeQuote.standardMarginalFeeZats) &&
    /^(0|[1-9]\d*)$/.test(estimate.maxAmountZats) &&
    /^[1-9]\d*$/.test(estimate.feeZats)
  )
}

export class MaxTransferEstimateCache {
  private context: MaxTransferContext
  private scope: string
  private generation = 0
  private quote: FeeQuote | null = null
  private quoteRequest = new DedupPromise<FeeQuote>()
  private estimates = new Map<string, MaxTransferEstimate>()
  private pending = new Map<string, Promise<MaxTransferEstimate | null>>()
  private errors = new Map<
    string,
    { message: string; timedOut?: true; insufficientBalance?: true; syncRequired?: true }
  >()
  private revisions = new Map<string, number>()

  constructor(
    context: MaxTransferContext,
    private readonly onChange: () => void = () => {},
    private readonly client: Client = zcashWalletRuntimeClient,
    private readonly now: () => number = Date.now
  ) {
    this.context = context
    this.scope = contextKey(context)
  }

  get scopeKey(): string {
    return this.scope
  }

  get canEstimate(): boolean {
    return this.context.enabled && safeBig(this.context.available).gt(0)
  }

  setContext(context: MaxTransferContext): void {
    const nextScope = contextKey(context)
    if (nextScope === this.scope) return
    this.context = context
    this.scope = nextScope
    this.generation += 1
    this.quote = null
    this.quoteRequest = new DedupPromise<FeeQuote>()
    this.estimates.clear()
    this.pending.clear()
    this.errors.clear()
    this.revisions.clear()
  }

  peek(
    to: string,
    tier: FeeTier
  ): {
    estimate: MaxTransferEstimate | null
    pending: boolean
    error: boolean
    errorMessage: string | null
    insufficientBalance?: true
    timedOut?: true
    syncRequired?: true
  } {
    const key = entryKey(to, tier)
    const estimate = this.estimates.get(key)
    const failure = this.errors.get(key)
    return {
      estimate:
        this.canEstimate && estimate && validEstimate(estimate, tier, this.now(), this.quote?.id)
          ? estimate
          : null,
      pending: this.pending.has(key),
      error: failure !== undefined,
      errorMessage: failure?.message ?? null,
      ...(failure?.insufficientBalance ? { insufficientBalance: true } : {}),
      ...(failure?.timedOut ? { timedOut: true } : {}),
      ...(failure?.syncRequired ? { syncRequired: true } : {})
    }
  }

  async get(
    to: string,
    tier: FeeTier,
    retry = false,
    refresh: boolean | 'entry' = false
  ): Promise<MaxTransferEstimate | null> {
    if (!this.canEstimate || !to) return null
    if (refresh === true) this.refresh()
    const key = entryKey(to, tier)
    if (refresh === 'entry') {
      this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1)
      this.estimates.delete(key)
      this.pending.delete(key)
    }
    const current = this.peek(to, tier).estimate
    if (current) return current
    const pending = this.pending.get(key)
    if (pending) return pending
    if (this.errors.has(key) && !retry && refresh !== 'entry') return null

    this.errors.delete(key)
    const generation = this.generation
    const revision = this.revisions.get(key) ?? 0
    const isCurrent = () =>
      generation === this.generation && (this.revisions.get(key) ?? 0) === revision
    const supersededEstimate = () => (refresh === 'entry' ? null : this.peek(to, tier).estimate)
    const { memo, fundingSource } = this.context
    const timeoutMs = this.context.timeoutMs
    const deadline = timeoutMs === undefined ? undefined : this.now() + timeoutMs
    const withinDeadline = <Result>(operation: () => Promise<Result>) => {
      if (deadline === undefined) return operation()
      const remainingMs = deadline - this.now()
      if (remainingMs <= 0) throw new TimeoutError('Zcash Max estimate timed out')
      return withTimeout(operation(), remainingMs, 'Zcash Max estimate')
    }
    const promise = (async () => {
      let stage = 'network fee quote'
      try {
        let quote = await this.getQuote(generation, withinDeadline)
        if (!quote || !isCurrent()) return null
        const estimateWithQuote = (selected: FeeQuote) =>
          withinDeadline(() =>
            resolveTransferMaximum({
              mode: 'exact',
              estimate: () =>
                this.client.estimateMaxTransfer({
                  to,
                  memo,
                  fundingSource,
                  marginalFeeZats: marginalFeeForTier(tier, selected.standardMarginalFeeZats),
                  feeQuoteId: selected.id
                })
            })
          )
        let estimate: MaxTransferEstimate
        try {
          stage = 'maximum transfer proposal'
          estimate = await estimateWithQuote(quote)
        } catch (cause) {
          if (
            !(cause instanceof Error) ||
            cause.message !==
              'Network fee expired or changed. Review the updated fee before confirming.'
          )
            throw cause
          if (!isCurrent()) return supersededEstimate()
          // A Worker/RPC reload can invalidate an otherwise unexpired quote.
          // Refresh this read-only preview once; execution still reviews its fee.
          if (this.quote?.id === quote.id) this.quote = null
          stage = 'network fee quote refresh'
          quote = await this.getQuote(generation, withinDeadline)
          if (!quote || !isCurrent()) return null
          stage = 'maximum transfer proposal'
          estimate = await estimateWithQuote(quote)
        }
        if (generation !== this.generation) return null
        if (!isCurrent()) return supersededEstimate()
        stage = 'maximum transfer validation'
        if (!validEstimate(estimate, tier, this.now(), quote.id) || this.quote?.id !== quote.id)
          throw new Error('Invalid maximum transfer fee estimate')
        this.estimates.set(key, estimate)
        this.onChange()
        return estimate
      } catch (cause) {
        if (isCurrent()) {
          const classified = classifyError(cause)
          const syncRequired =
            cause instanceof ZcashSyncRequiredError ||
            classified.technicalMessage === TRANSFER_SYNC_REQUIRED_MESSAGE
          this.errors.set(key, {
            message: classified.balanceAsset
              ? classified.userMessage
              : sanitizeDiagnosticMessage(classified.technicalMessage),
            ...(classified.balanceAsset ? { insufficientBalance: true } : {}),
            ...(cause instanceof TimeoutError ? { timedOut: true } : {}),
            ...(syncRequired ? { syncRequired: true } : {})
          })
          logger.warn(
            `Zcash Max estimate failed at ${stage}`,
            this.context.walletId ?? undefined,
            this.context.accountId ?? undefined,
            cause
          )
          this.onChange()
        }
        return null
      }
    })().finally(() => {
      if (this.pending.get(key) === promise) {
        this.pending.delete(key)
        this.onChange()
      }
    })
    this.pending.set(key, promise)
    this.onChange()
    return promise
  }

  update(to: string, tier: FeeTier, estimate: MaxTransferEstimate): void {
    if (!this.canEstimate || !to) return
    const key = entryKey(to, tier)
    this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1)
    if (!validEstimate(estimate, tier, this.now())) {
      this.estimates.delete(key)
      this.errors.set(key, { message: 'Invalid maximum transfer fee estimate' })
    } else {
      if (this.quote?.id !== estimate.feeQuote.id) {
        this.estimates.clear()
        this.errors.clear()
      }
      this.quote = estimate.feeQuote
      this.estimates.set(key, estimate)
      this.errors.delete(key)
    }
    this.onChange()
  }

  private refresh(): void {
    this.generation += 1
    this.quote = null
    this.quoteRequest = new DedupPromise<FeeQuote>()
    this.estimates.clear()
    this.pending.clear()
    this.errors.clear()
    this.revisions.clear()
    this.onChange()
  }

  private async getQuote(
    generation: number,
    withinDeadline: (operation: () => Promise<FeeQuote>) => Promise<FeeQuote>
  ): Promise<FeeQuote | null> {
    if (this.quote && this.quote.expiresAt > this.now()) return this.quote
    const quote = await withinDeadline(() => this.quoteRequest.run(() => this.client.getFeeQuote()))
    if (generation !== this.generation) return null
    if (this.quote && this.quote.expiresAt > this.now()) return this.quote
    if (quote.expiresAt <= this.now()) throw new Error('Expired maximum transfer fee quote')
    this.quote = quote
    this.estimates.clear()
    return quote
  }
}
