import { useCallback, useEffect, useRef, useState } from 'react'
import { markNymIntroNoticeShown, readNymIntroNoticeShown } from '@/lib/nym-intro-notice'
import { useNymRoutingPreference } from './useNymRoutingPreference'

/** Introduces Nym routing once, to a user who has not turned it on. Decided once per visit. */
export function useNymIntroNotice(ready: boolean) {
  const { available, loaded, enabled } = useNymRoutingPreference()
  const [isOpen, setIsOpen] = useState(false)
  const hasChecked = useRef(false)

  useEffect(() => {
    if (!ready || !available || !loaded || hasChecked.current) return
    hasChecked.current = true
    if (enabled) {
      // Already in use: nothing to introduce, also not after the user turns it off again.
      void markNymIntroNoticeShown().catch(() => undefined)
      return
    }
    readNymIntroNoticeShown()
      .then(shown => {
        if (!shown) setIsOpen(true)
      })
      .catch(error => {
        console.warn('[NymIntro] Failed to read shown state:', error)
      })
  }, [ready, available, loaded, enabled])

  const dismiss = useCallback(async (): Promise<void> => {
    setIsOpen(false)
    try {
      await markNymIntroNoticeShown()
    } catch (error) {
      console.warn('[NymIntro] Failed to persist dismissed state:', error)
    }
  }, [])

  return { isOpen, dismiss }
}
