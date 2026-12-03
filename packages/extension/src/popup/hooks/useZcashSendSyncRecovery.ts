import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { TRANSFER_SYNC_REQUIRED_MESSAGE, ZCASH_SYNC_REQUIRED } from '@/core/zcash/transfer-result'

export interface ZcashSendSyncRecoveryOptions {
  persistedHeight?: number | null
  active?: boolean
  draftKey?: string
}

export type ZcashSendEstimateOutcome = 'success' | 'sync-required' | 'error' | 'discarded'

export function isZcashSendSyncRequired(error: unknown): boolean {
  if (typeof error === 'string') {
    return error === ZCASH_SYNC_REQUIRED || error === TRANSFER_SYNC_REQUIRED_MESSAGE
  }
  return (
    !!error &&
    typeof error === 'object' &&
    (('code' in error && error.code === ZCASH_SYNC_REQUIRED) ||
      ('message' in error && error.message === TRANSFER_SYNC_REQUIRED_MESSAGE))
  )
}

function validHeight(height: number | null | undefined): number | null {
  return height != null && Number.isSafeInteger(height) && height > 0 ? height : null
}

interface Waiting {
  draftKey: string
  afterHeight: number | null
}

interface RecoveryArgs {
  options?: ZcashSendSyncRecoveryOptions
  draftKey: string
  retryKey: string
  canRetry: boolean
  retry: () => Promise<ZcashSendEstimateOutcome>
}

export function useZcashSendSyncRecovery({
  options,
  draftKey,
  retryKey,
  canRetry,
  retry
}: RecoveryArgs) {
  const enabled = !!options && options.active !== false
  const height = validHeight(options?.persistedHeight)
  const [waiting, setWaiting] = useState<Waiting | null>(null)
  const wait = enabled && waiting?.draftKey === draftKey ? waiting : null
  const latest = useRef({ draftKey, enabled, retryKey, height, wait, canRetry })
  latest.current = { draftKey, enabled, retryKey, height, wait, canRetry }
  const observedHeight = useRef(height)
  const pending = useRef<Waiting | null>(null)

  const markSyncRequired = useCallback(
    (error: unknown, startedAtHeight?: number | null) => {
      const current = latest.current
      if (!current.enabled || current.draftKey !== draftKey || !isZcashSendSyncRequired(error))
        return false
      const afterHeight =
        current.height !== null && startedAtHeight !== undefined
          ? validHeight(startedAtHeight)
          : current.height
      setWaiting(previous =>
        previous?.draftKey === draftKey ? previous : { draftKey, afterHeight }
      )
      return true
    },
    [draftKey]
  )
  const getPersistedHeight = useCallback(() => latest.current.height, [])
  const canEstimateNormally = useCallback(() => latest.current.wait === null, [])
  const retryEstimate = useEffectEvent(retry)

  useEffect(() => {
    if (waiting && !wait) setWaiting(current => (current === waiting ? null : current))
  }, [wait, waiting])

  useEffect(() => {
    const previousHeight = observedHeight.current
    observedHeight.current = height
    if (!wait) return
    const movedBack = previousHeight !== null && (height === null || height < previousHeight)
    if (movedBack || (height !== null && wait.afterHeight !== null && height < wait.afterHeight)) {
      setWaiting(current => (current === wait ? { ...wait, afterHeight: height } : current))
      return
    }
    if (
      !canRetry ||
      height === null ||
      (wait.afterHeight !== null && height <= wait.afterHeight) ||
      pending.current === wait
    )
      return

    pending.current = wait
    const settle = (outcome: ZcashSendEstimateOutcome) => {
      if (pending.current !== wait) return
      const current = latest.current
      if (current.wait !== wait) return
      setWaiting(previous => {
        if (previous !== wait) return previous
        if (current.height === null || current.height < height) {
          return { ...wait, afterHeight: current.height }
        }
        if (current.retryKey !== retryKey || !current.canRetry) return { ...wait }
        return outcome === 'success' || outcome === 'error'
          ? null
          : { ...wait, afterHeight: height }
      })
    }
    void retryEstimate().then(settle, () => settle('error'))
  }, [canRetry, height, retryKey, wait])

  return {
    waitingForSync: wait !== null,
    markSyncRequired,
    getPersistedHeight,
    canEstimateNormally
  }
}
