import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeeQuote, FeeTier } from '@/config/fee'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { ZEC_DECIMALS } from '@/config/wallet'
import type { FundingSource } from '@/types'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveZcashBalance } from './usePortfolioSnapshot'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { ZCASH_SYNC_REQUIRED } from '@/core/zcash/transfer-result'
import { safeBig } from '@/lib/big'
import type { MaxTransferEstimate } from '@/popup/services/zcash-wallet-runtime-client'
import {
  MaxTransferEstimateCache,
  type MaxTransferContext
} from '@/popup/services/max-transfer-estimate-cache'
import {
  useZcashSendSyncRecovery,
  type ZcashSendEstimateOutcome,
  type ZcashSendSyncRecoveryOptions
} from './useZcashSendSyncRecovery'

interface TierEstimate {
  insufficientBalance: boolean
  maxAmount: string | null
  fee: string | null
  feeQuote: FeeQuote | null
  loading: boolean
  error: boolean
  errorMessage: string | null
  timedOut: boolean
  request: (refresh?: boolean) => Promise<void>
  update: (estimate: MaxTransferEstimate, to: string) => void
  estimateForTarget: (to: string) => Promise<MaxTransferEstimate | null>
}

export interface MaxTransferEstimateState extends TierEstimate {
  feeByTier: Record<FeeTier, number | null>
  loadingByTier: Record<FeeTier, boolean>
  waitingForSync: boolean
  markSyncRequired: (error: unknown, startedAtHeight?: number | null) => boolean
}

interface UseMaxTransferEstimateArgs {
  to?: string
  memo?: string
  feeTier: FeeTier
  fundingSource?: FundingSource
  enabled?: boolean
  scopeKey?: string
  timeoutMs?: number
  syncRecovery?: ZcashSendSyncRecoveryOptions
}

function tierState(
  cache: MaxTransferEstimateCache,
  to: string | undefined,
  tier: FeeTier,
  active: boolean
): Pick<
  TierEstimate,
  | 'maxAmount'
  | 'fee'
  | 'feeQuote'
  | 'loading'
  | 'error'
  | 'errorMessage'
  | 'timedOut'
  | 'insufficientBalance'
> {
  if (!active || !to)
    return {
      maxAmount: null,
      fee: null,
      feeQuote: null,
      loading: false,
      error: false,
      errorMessage: null,
      insufficientBalance: false,
      timedOut: false
    }
  const { estimate, error, errorMessage, timedOut, insufficientBalance } = cache.peek(to, tier)
  return {
    maxAmount: estimate ? formatBaseUnitDecimalAmount(estimate.maxAmountZats, ZEC_DECIMALS) : null,
    fee: estimate ? formatBaseUnitDecimalAmount(estimate.feeZats, ZEC_DECIMALS) : null,
    feeQuote: estimate?.feeQuote ?? null,
    loading: !estimate && !error,
    error,
    errorMessage,
    insufficientBalance: Boolean(insufficientBalance),
    timedOut: timedOut === true
  }
}

/** Keep both tier fees available while prioritizing the selected Max proposal. */
export function useMaxTransferEstimate({
  to,
  memo,
  feeTier,
  fundingSource = 'shielded',
  enabled = true,
  scopeKey: estimateScopeKey,
  timeoutMs,
  syncRecovery
}: UseMaxTransferEstimateArgs): MaxTransferEstimateState {
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const rpcPreference = useSettingsStore(state => state.rpcEndpointPreferences.zcash)
  const rpcScope = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const balance = useActiveZcashBalance()
  const sourceBalance = getFundingBalance(balance, fundingSource)
  const context: MaxTransferContext = {
    memo,
    fundingSource,
    enabled,
    walletId,
    accountId,
    network,
    available: sourceBalance.available,
    pending: sourceBalance.pending,
    rpcPreference,
    rpcScope,
    scopeKey: estimateScopeKey,
    timeoutMs
  }
  const mountedRef = useRef(false)
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const [, setVersion] = useState(0)
  const [generation, setGeneration] = useState(0)
  const cacheRef = useRef<MaxTransferEstimateCache | null>(null)
  if (!cacheRef.current) {
    cacheRef.current = new MaxTransferEstimateCache(context, () => {
      if (mountedRef.current && enabledRef.current) setVersion(value => value + 1)
    })
  } else cacheRef.current.setContext(context)
  const cache = cacheRef.current
  const scopeKey = cache.scopeKey
  const active = cache.canEstimate && !!to
  const selectedRequestRef = useRef('')
  const selectedRequest = JSON.stringify([scopeKey, to, feeTier])
  selectedRequestRef.current = selectedRequest
  const recovery = useZcashSendSyncRecovery({
    options: syncRecovery,
    draftKey: JSON.stringify([
      network,
      walletId,
      accountId,
      to,
      memo,
      fundingSource,
      rpcPreference,
      rpcScope,
      estimateScopeKey,
      syncRecovery?.draftKey
    ]),
    retryKey: selectedRequest,
    canRetry: active,
    retry: async (): Promise<ZcashSendEstimateOutcome> => {
      if (!to) return 'discarded'
      const estimate = await cache.get(to, feeTier, true, 'entry')
      if (!mountedRef.current || selectedRequestRef.current !== selectedRequest) return 'discarded'
      const current = cache.peek(to, feeTier)
      if (estimate && estimate === current.estimate) return 'success'
      if (current.syncRequired) return 'sync-required'
      return current.error ? 'error' : 'discarded'
    }
  })
  const recoveryEnabled = !!syncRecovery && syncRecovery.active !== false
  const { canEstimateNormally, getPersistedHeight, markSyncRequired } = recovery

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const estimateSelected = useCallback(
    async (retry: boolean, refresh = false) => {
      if (!to || selectedRequestRef.current !== selectedRequest || !canEstimateNormally())
        return null
      const startedAtHeight = getPersistedHeight()
      const estimate = await cache.get(to, feeTier, retry, refresh)
      if (
        mountedRef.current &&
        selectedRequestRef.current === selectedRequest &&
        cache.peek(to, feeTier).syncRequired
      )
        markSyncRequired(ZCASH_SYNC_REQUIRED, startedAtHeight)
      return estimate
    },
    [cache, canEstimateNormally, feeTier, getPersistedHeight, markSyncRequired, selectedRequest, to]
  )
  const estimateForTarget = useCallback(
    (target: string) => {
      if (target === to) return estimateSelected(true)
      return cache.scopeKey === scopeKey && canEstimateNormally()
        ? cache.get(target, feeTier, true)
        : Promise.resolve(null)
    },
    [cache, canEstimateNormally, estimateSelected, feeTier, scopeKey, to]
  )
  const request = useCallback(
    async (refresh = false) => {
      if (!canEstimateNormally()) return
      const pending = estimateSelected(true, refresh)
      if (refresh && mountedRef.current && enabledRef.current) {
        setGeneration(value => value + 1)
      }
      await pending
    },
    [canEstimateNormally, estimateSelected]
  )
  const update = useCallback(
    (estimate: MaxTransferEstimate, target: string) => {
      if (cache.scopeKey === scopeKey) cache.update(target, feeTier, estimate)
    },
    [cache, feeTier, scopeKey]
  )

  useEffect(() => {
    if (!active || !to) return
    const timer = setTimeout(() => {
      void estimateSelected(false).then(() => {
        if (timeoutMs !== undefined) return
        if (
          !mountedRef.current ||
          selectedRequestRef.current !== selectedRequest ||
          !canEstimateNormally() ||
          (recoveryEnabled && cache.peek(to, feeTier).syncRequired)
        )
          return
        const otherTier = feeTier === 'standard' ? 'fast' : 'standard'
        void cache.get(to, otherTier)
      })
    }, 300)
    return () => clearTimeout(timer)
  }, [
    active,
    cache,
    canEstimateNormally,
    estimateSelected,
    selectedRequest,
    feeTier,
    generation,
    recoveryEnabled,
    timeoutMs,
    to
  ])

  const selected = tierState(cache, to, feeTier, active)
  useEffect(() => {
    if (!selected.feeQuote) return
    const timer = setTimeout(
      () => {
        if (canEstimateNormally()) setGeneration(value => value + 1)
      },
      Math.max(0, selected.feeQuote.expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [canEstimateNormally, selected.feeQuote])

  const standard = tierState(cache, to, 'standard', active)
  const fast = tierState(cache, to, 'fast', active)
  return {
    ...selected,
    request,
    update,
    estimateForTarget,
    waitingForSync: recovery.waitingForSync,
    markSyncRequired,
    feeByTier: {
      standard: standard.fee === null ? null : safeBig(standard.fee).mul(1e8).toNumber(),
      fast: fast.fee === null ? null : safeBig(fast.fee).mul(1e8).toNumber()
    },
    loadingByTier: { standard: standard.loading, fast: fast.loading }
  }
}
