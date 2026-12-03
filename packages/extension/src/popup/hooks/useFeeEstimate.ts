import { useCallback, useEffect, useRef, useState } from 'react'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { ZCASH_SYNC_REQUIRED } from '@/core/zcash/transfer-result'
import type { FeeQuote, FeeTier, QuotedFeeEstimate } from '@/config/fee'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useWalletStore } from '@/store/wallet-store'
import type { FundingSource } from '@/types'
import { classifyError } from '@/lib/errors'
import {
  isZcashSendSyncRequired,
  useZcashSendSyncRecovery,
  type ZcashSendEstimateOutcome,
  type ZcashSendSyncRecoveryOptions
} from './useZcashSendSyncRecovery'

interface TierEstimate {
  insufficientBalance: boolean
  feeZats: number | null
  feeQuote: FeeQuote | null
  loading: boolean
  error: boolean
  errorMessage: string | null
  retry: () => void
}

export interface FeeEstimateState extends TierEstimate {
  feeByTier: Record<FeeTier, number | null>
  loadingByTier: Record<FeeTier, boolean>
  waitingForSync: boolean
  markSyncRequired: (error: unknown, startedAtHeight?: number | null) => boolean
}

interface UseFeeEstimateArgs {
  type: 'send' | 'shield'
  to?: string
  amount?: string
  memo?: string
  fundingSource?: FundingSource
  feeTier?: FeeTier
  enabled?: boolean
  debounceMs?: number
  estimate?: (tier: FeeTier) => Promise<QuotedFeeEstimate>
  scopeKey?: string
  syncRecovery?: ZcashSendSyncRecoveryOptions
}

type EstimateState = Omit<TierEstimate, 'retry'> & {
  key: string
  syncRequiredAtHeight?: number | null
}
type Recovery = ReturnType<typeof useZcashSendSyncRecovery>
const emptyEstimate = {
  insufficientBalance: false,
  feeZats: null,
  feeQuote: null,
  loading: false,
  error: false,
  errorMessage: null
}

function useEstimateForTier(
  {
    type,
    to,
    amount,
    memo,
    fundingSource = 'shielded',
    feeTier = 'standard',
    enabled = true,
    debounceMs = 500,
    estimate,
    scopeKey
  }: UseFeeEstimateArgs,
  draftKey: string,
  selected: boolean,
  recovery: Recovery
) {
  const [generation, setGeneration] = useState(0)
  const [state, setState] = useState<EstimateState>({ ...emptyEstimate, key: '' })
  const sequence = useRef(0)
  const { canEstimateNormally, getPersistedHeight, markSyncRequired } = recovery
  const retry = useCallback(() => {
    if (canEstimateNormally()) setGeneration(value => value + 1)
  }, [canEstimateNormally])
  const active = enabled && (type === 'shield' || (!!to && !!amount && Number(amount) > 0))
  const key = JSON.stringify([draftKey, feeTier, active, scopeKey, generation])

  const request = useCallback(
    async (recovering: boolean): Promise<ZcashSendEstimateOutcome> => {
      if (!active || (!recovering && !canEstimateNormally())) return 'discarded'
      const current = ++sequence.current
      const startedAtHeight = getPersistedHeight()
      setState({ ...emptyEstimate, loading: true, key })
      try {
        let expectedQuoteId: string | undefined
        const result = estimate
          ? await estimate(feeTier)
          : await (async () => {
              const quote = await zcashWalletRuntimeClient.getFeeQuote()
              expectedQuoteId = quote.id
              const marginalFeeZats = marginalFeeForTier(feeTier, quote.standardMarginalFeeZats)
              return type === 'shield'
                ? zcashWalletRuntimeClient.estimateShieldFee(marginalFeeZats, quote.id)
                : zcashWalletRuntimeClient.estimateTransferFee({
                    to: to!,
                    amount: amount!,
                    memo,
                    fundingSource,
                    marginalFeeZats,
                    feeQuoteId: quote.id
                  })
            })()
        if (current !== sequence.current) return 'discarded'
        const feeZats = Number(result.feeZats)
        if (
          !Number.isSafeInteger(feeZats) ||
          feeZats <= 0 ||
          (expectedQuoteId !== undefined && result.feeQuote.id !== expectedQuoteId) ||
          result.feeQuote.expiresAt <= Date.now() ||
          Number(result.marginalFeeZats) !==
            marginalFeeForTier(feeTier, result.feeQuote.standardMarginalFeeZats)
        )
          throw new Error('Invalid network fee estimate')
        setState({
          insufficientBalance: false,
          feeZats,
          feeQuote: result.feeQuote,
          loading: false,
          error: false,
          errorMessage: null,
          key
        })
        return 'success'
      } catch (error) {
        if (current !== sequence.current) return 'discarded'
        const failure = classifyError(error)
        const syncRequired = isZcashSendSyncRequired(error)
        setState({
          ...emptyEstimate,
          error: true,
          errorMessage: failure.userMessage,
          insufficientBalance: Boolean(failure.balanceAsset),
          ...(!recovering && syncRequired ? { syncRequiredAtHeight: startedAtHeight } : {}),
          key
        })
        return syncRequired ? 'sync-required' : 'error'
      }
    },
    [
      active,
      amount,
      canEstimateNormally,
      estimate,
      feeTier,
      fundingSource,
      getPersistedHeight,
      key,
      memo,
      to,
      type
    ]
  )

  useEffect(() => {
    setState({ ...emptyEstimate, loading: active, key })
    if (!active) return
    const timer = setTimeout(() => void request(false), debounceMs)
    return () => {
      clearTimeout(timer)
      sequence.current += 1
    }
  }, [active, debounceMs, key, request])

  const currentState = state.key === key ? state : null
  const syncRequiredAtHeight = currentState?.syncRequiredAtHeight
  useEffect(() => {
    if (selected && syncRequiredAtHeight !== undefined) {
      markSyncRequired(ZCASH_SYNC_REQUIRED, syncRequiredAtHeight)
    }
  }, [markSyncRequired, selected, syncRequiredAtHeight])
  const quote = currentState?.feeQuote
  useEffect(() => {
    if (!quote) return
    const timer = setTimeout(retry, Math.max(0, quote.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [quote, retry])

  return currentState
    ? {
        feeZats: currentState.feeZats,
        feeQuote: currentState.feeQuote,
        loading: currentState.loading,
        error: currentState.error,
        insufficientBalance: currentState.insufficientBalance,
        errorMessage: currentState.errorMessage,
        retry,
        request
      }
    : { ...emptyEstimate, loading: active, retry, request }
}

/** Each tier keeps the fee produced by its own WASM proposal. */
export function useFeeEstimate(args: UseFeeEstimateArgs): FeeEstimateState {
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const rpcPreference = useSettingsStore(state => state.rpcEndpointPreferences.zcash)
  const rpcScope = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const draftKey = JSON.stringify([
    network,
    walletId,
    accountId,
    args.type,
    args.to,
    args.amount,
    args.memo,
    args.fundingSource,
    rpcPreference,
    rpcScope,
    args.syncRecovery?.draftKey
  ])
  const fastSelected = args.feeTier === 'fast'
  const recovery = useZcashSendSyncRecovery({
    options: args.type === 'send' ? args.syncRecovery : undefined,
    draftKey,
    retryKey: JSON.stringify([fastSelected, args.scopeKey]),
    canRetry: args.enabled !== false && !!args.to && Number(args.amount) > 0,
    retry: () => requestSelected(true)
  })
  const standard = useEstimateForTier(
    { ...args, feeTier: 'standard' },
    draftKey,
    !fastSelected,
    recovery
  )
  const fast = useEstimateForTier({ ...args, feeTier: 'fast' }, draftKey, fastSelected, recovery)
  const { request: requestSelected, ...selected } = fastSelected ? fast : standard
  const retry = useCallback(() => {
    standard.retry()
    fast.retry()
  }, [standard.retry, fast.retry])
  return {
    ...selected,
    retry,
    waitingForSync: recovery.waitingForSync,
    markSyncRequired: recovery.markSyncRequired,
    feeByTier: { standard: standard.feeZats, fast: fast.feeZats },
    loadingByTier: { standard: standard.loading, fast: fast.loading }
  }
}
