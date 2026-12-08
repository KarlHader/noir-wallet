import { create } from 'zustand'
import type {
  NearAccountKind,
  NearAccountSelection
} from '@/core/chains/near/near-account-selection'

export interface NearAccountOnboardingState {
  nearAccountKind: NearAccountKind
  selection: NearAccountSelection
  setNearAccountKind: (kind: NearAccountKind) => void
  setSelection: (selection: NearAccountSelection) => void
  reset: () => void
}

function initialSelection(): NearAccountSelection {
  return { accountIds: [], createNamed: false }
}

/**
 * In-memory NEAR account choices for create and import flows.
 * This store is not persisted and does not hold recovery material.
 */
export const useNearAccountOnboardingStore = create<NearAccountOnboardingState>(set => ({
  nearAccountKind: 'named',
  selection: initialSelection(),
  setNearAccountKind: nearAccountKind => {
    if (nearAccountKind !== 'named' && nearAccountKind !== 'implicit') return
    set({ nearAccountKind })
  },
  setSelection: selection =>
    set({
      selection: {
        accountIds: [...selection.accountIds],
        createNamed: selection.createNamed === true
      }
    }),
  reset: () =>
    set({
      nearAccountKind: 'named',
      selection: initialSelection()
    })
}))
