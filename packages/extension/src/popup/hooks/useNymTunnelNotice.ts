import { useCallback, useEffect, useState } from 'react'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import {
  IDLE_NYM_TUNNEL_STATUS,
  NYM_TUNNEL_STATUS_STORAGE_KEY,
  nymTunnelNotice,
  parseNymTunnelStatus
} from '@/core/nym/tunnel-status'

/**
 * What to tell the user about the Nym tunnel right now: that a request of theirs is waiting
 * for it, or that one just failed on it. Follows the report the background keeps in session
 * storage.
 */
export function useNymTunnelNotice() {
  const [status, setStatus] = useState(IDLE_NYM_TUNNEL_STATUS)
  const [now, setNow] = useState(() => Date.now())
  const [dismissedFailedAt, setDismissedFailedAt] = useState<number | null>(null)

  useEffect(() => {
    if (!NYM_PRIVATE_BROADCAST.available) return
    let active = true
    // A change that arrives before the first read is the newer of the two.
    let changed = false
    const apply = (value: unknown) => {
      setStatus(parseNymTunnelStatus(value))
      setNow(Date.now())
    }
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const change = changes[NYM_TUNNEL_STATUS_STORAGE_KEY]
      if (area !== 'session' || !change) return
      changed = true
      apply(change.newValue)
    }
    chrome.storage.onChanged.addListener(onChanged)
    void chrome.storage.session.get(NYM_TUNNEL_STATUS_STORAGE_KEY).then(
      stored => {
        if (active && !changed) apply(stored[NYM_TUNNEL_STATUS_STORAGE_KEY])
      },
      () => undefined
    )
    return () => {
      active = false
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [])

  const { kind, nextChangeAt } = nymTunnelNotice(status, now, dismissedFailedAt)

  useEffect(() => {
    if (nextChangeAt === null) return
    // `now` is a dependency so a timer that fired a moment early is set again.
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextChangeAt - now) + 50)
    return () => window.clearTimeout(timer)
  }, [nextChangeAt, now])

  const dismiss = useCallback(() => setDismissedFailedAt(status.failedAt), [status.failedAt])

  return { kind, dismiss }
}
