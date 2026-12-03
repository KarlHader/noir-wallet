import { useEffect, useState } from 'react'
import type { SyncReason } from '@/types'
import {
  getHomeZcashSyncIssue,
  HOME_ZCASH_SYNC_RETRY_DELAY_MS
} from '../services/home-zcash-sync-issue'

export function useHomeZcashSyncIssue(scope: string | null, reason: SyncReason | null | undefined) {
  const issue = getHomeZcashSyncIssue(reason)
  const retryKey = scope && issue?.action === 'retry' ? JSON.stringify([scope, reason]) : null
  const [confirmedRetry, setConfirmedRetry] = useState<string | null>(null)

  useEffect(() => {
    setConfirmedRetry(null)
    if (!retryKey) return
    const timer = window.setTimeout(
      () => setConfirmedRetry(retryKey),
      HOME_ZCASH_SYNC_RETRY_DELAY_MS
    )
    return () => window.clearTimeout(timer)
  }, [retryKey])

  if (!scope || (retryKey && confirmedRetry !== retryKey)) return null
  return issue
}
