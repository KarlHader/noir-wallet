import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { incognitoSetupScopeKey, useIncognitoSetupStore } from '@/store/incognito-setup-store'
import type { Network } from '@/types/wallet'

export function useIncognitoSetup(
  network: Network,
  walletId: string | null,
  accountId: string | null,
  supported: boolean
) {
  const scope = useMemo(
    () =>
      supported && walletId && accountId ? { network, keyDomainId: walletId, accountId } : null,
    [network, walletId, accountId, supported]
  )
  const key = scope ? incognitoSetupScopeKey(scope) : null
  const status = useIncognitoSetupStore(state => (key ? state.entries.get(key) : undefined))
  const activeScope = useRef<typeof scope>(null)
  useLayoutEffect(() => {
    activeScope.current = scope
    return () => {
      activeScope.current = null
    }
  }, [scope])

  useEffect(() => {
    if (scope) return useIncognitoSetupStore.getState().watch(scope)
  }, [scope])

  return {
    status: scope ? (status ?? 'loading') : 'unsupported',
    retry: () => {
      if (scope && activeScope.current === scope) useIncognitoSetupStore.getState().retry(scope)
    },
    complete: async () => {
      if (!scope || activeScope.current !== scope) return false
      const completed = await useIncognitoSetupStore.getState().complete(scope)
      return completed && activeScope.current === scope
    }
  } as const
}
