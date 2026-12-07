import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useTranslation } from './index'
import { createTranslator } from './messages'
import { createSendCopy } from './send-copy'
import { sendMessages } from './send-messages'

const SendCopyContext = createContext(false)
const english = createTranslator(sendMessages, 'en')

export function SendCopyScope({
  enabled = true,
  children
}: {
  enabled?: boolean
  children: ReactNode
}) {
  return <SendCopyContext.Provider value={enabled}>{children}</SendCopyContext.Provider>
}

export function useSendCopyEnabled() {
  return useContext(SendCopyContext)
}

export function useSendCopy(enabledOverride?: boolean) {
  const scoped = useSendCopyEnabled()
  const enabled = enabledOverride ?? scoped
  const { locale, t } = useTranslation(sendMessages)
  const copy = useMemo(() => createSendCopy(enabled ? locale : 'en'), [enabled, locale])
  return { t: enabled ? t : english, copy }
}
