import { useCallback, useEffect, useRef, useState } from 'react'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { markNymIntroNoticeShown, readNymIntroNoticeShown } from '@/lib/nym-intro-notice'

/**
 * Introduces Nym routing once, to a user who has not seen the introduction yet. `blocked`
 * holds it back while another notice is in front.
 */
export function useNymIntroNotice(ready: boolean, blocked = false) {
  const available = NYM_PRIVATE_BROADCAST.available
  const [pending, setPending] = useState(false)
  const hasChecked = useRef(false)

  useEffect(() => {
    if (!ready || !available || hasChecked.current) return
    hasChecked.current = true
    readNymIntroNoticeShown()
      .then(shown => {
        if (!shown) setPending(true)
      })
      .catch(error => {
        console.warn('[NymIntro] Failed to read shown state:', error)
      })
  }, [ready, available])

  const isOpen = pending && !blocked

  useEffect(() => {
    if (!isOpen) return
    // Recorded when it appears, so closing the wallet without answering does not repeat it.
    markNymIntroNoticeShown().catch(error => {
      console.warn('[NymIntro] Failed to persist shown state:', error)
    })
  }, [isOpen])

  const dismiss = useCallback(() => setPending(false), [])

  return { isOpen, dismiss }
}
