import { create } from 'zustand'
import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { dappExecutionModeClient } from '@/popup/services/dapp-execution-mode-client'
import { subscribePortfolioUpdates } from '@/store/balance'

type SetupStatus = 'loading' | 'available' | 'complete' | 'error'

interface SetupWatch {
  readonly scope: DAppExecutionModeScope
  readonly unsubscribe: () => void
  consumers: number
}

interface IncognitoSetupStore {
  readonly entries: ReadonlyMap<string, SetupStatus>
  watch: (scope: DAppExecutionModeScope) => () => void
  retry: (scope: DAppExecutionModeScope) => void
  refresh: () => void
  complete: (scope: DAppExecutionModeScope) => Promise<boolean>
  clear: () => void
}

export function incognitoSetupScopeKey(scope: DAppExecutionModeScope): string {
  return JSON.stringify([scope.network, scope.keyDomainId, scope.accountId])
}

export const useIncognitoSetupStore = create<IncognitoSetupStore>((set, get) => {
  const watches = new Map<string, SetupWatch>()
  const reads = new Map<string, { refreshPending: boolean }>()
  let sessionRevision = 0

  function update(key: string, status: SetupStatus): void {
    set(state => {
      if (state.entries.get(key) === status) return state
      return { entries: new Map(state.entries).set(key, status) }
    })
  }

  function read(scope: DAppExecutionModeScope): void {
    const key = incognitoSetupScopeKey(scope)
    const pending = reads.get(key)
    if (pending) {
      pending.refreshPending = true
      return
    }

    const request = { refreshPending: false }
    reads.set(key, request)
    if (!get().entries.has(key)) update(key, 'loading')

    function finish(status: SetupStatus): void {
      if (reads.get(key) !== request) return
      reads.delete(key)
      update(key, status)
      if (request.refreshPending && watches.has(key)) read(scope)
    }

    void dappExecutionModeClient.readPrivateSetup(scope).then(
      completed => finish(completed ? 'complete' : 'available'),
      () => finish('error')
    )
  }

  return {
    entries: new Map(),
    watch: scope => {
      const key = incognitoSetupScopeKey(scope)
      const existing = watches.get(key)
      const watch = existing ?? {
        scope,
        consumers: 0,
        unsubscribe: subscribePortfolioUpdates(
          { network: scope.network, walletId: scope.keyDomainId, accountId: scope.accountId },
          channel => {
            if (channel === 'portfolio') read(scope)
          }
        )
      }
      watch.consumers += 1
      if (!existing) {
        watches.set(key, watch)
        read(scope)
      }
      return () => {
        watch.consumers -= 1
        if (watch.consumers !== 0) return
        watch.unsubscribe()
        watches.delete(key)
      }
    },
    retry: scope => {
      update(incognitoSetupScopeKey(scope), 'loading')
      read(scope)
    },
    refresh: () => {
      for (const { scope } of watches.values()) read(scope)
    },
    complete: async scope => {
      const revision = sessionRevision
      await dappExecutionModeClient.completePrivateSetup(scope)
      if (sessionRevision !== revision) return false
      const key = incognitoSetupScopeKey(scope)
      reads.delete(key)
      update(key, 'complete')
      return true
    },
    clear: () => {
      sessionRevision += 1
      reads.clear()
      set({ entries: new Map() })
    }
  }
})
