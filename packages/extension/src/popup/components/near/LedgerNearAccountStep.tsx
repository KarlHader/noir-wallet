import { useCallback, useEffect, useRef, useState } from 'react'
import {
  defaultNearAccountSelection,
  validateSelection,
  type NearAccountCandidate
} from '@/core/chains/near/near-account-selection'
import type { Network } from '@/types'
import { loadNearHardwareAccountCandidates } from '@/popup/services/near-hardware-account-candidates'
import { NearAccountSelectList } from './NearAccountSelectList'

const NO_NEAR_CANDIDATES: readonly NearAccountCandidate[] = Object.freeze([])

export interface LedgerNearAccountStepProps {
  readonly publicKey: string
  readonly implicitAccountId: string
  readonly network: Network
  readonly initialCandidates?: readonly NearAccountCandidate[]
  readonly onContinue: (accountIds: readonly string[]) => void
}

function implicitCandidate(accountId: string): NearAccountCandidate {
  return Object.freeze({ accountId, kind: 'implicit', balanceRaw: '0' })
}

/**
 * Hardware NEAR account picker. Ledger and Keystone both use this list.
 * Named accounts can be selected. Creating a new named account is not offered.
 */
export function LedgerNearAccountStep({
  publicKey,
  implicitAccountId,
  network,
  initialCandidates = NO_NEAR_CANDIDATES,
  onContinue
}: LedgerNearAccountStepProps) {
  const seeded = useRef(initialCandidates.length > 0)
  const [candidates, setCandidates] = useState<readonly NearAccountCandidate[]>(initialCandidates)
  const [selectedIds, setSelectedIds] = useState<readonly string[]>(
    () => defaultNearAccountSelection(initialCandidates, false).accountIds
  )
  const [loading, setLoading] = useState(initialCandidates.length === 0)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const discover = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError(null)
    try {
      const loaded = await loadNearHardwareAccountCandidates(network, publicKey, controller.signal)
      if (controller.signal.aborted) return
      setCandidates(loaded.accounts)
      setSelectedIds(defaultNearAccountSelection(loaded.accounts, false).accountIds)
    } catch {
      if (controller.signal.aborted) return
      const implicit = implicitCandidate(implicitAccountId)
      setCandidates([implicit])
      setSelectedIds([implicit.accountId])
      setError('NEAR account lookup failed.')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [implicitAccountId, network, publicKey])

  useEffect(() => {
    if (seeded.current) return undefined
    void discover()
    return () => abortRef.current?.abort()
  }, [discover])

  const continueWith = (accountIds: readonly string[]) => {
    const known = new Set(candidates.map(candidate => candidate.accountId))
    const selected = accountIds.filter(accountId => known.has(accountId))
    if (!validateSelection({ accountIds: selected, createNamed: false }, candidates).ok) return
    onContinue(selected)
  }

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-[440px] flex-1 flex-col">
      <NearAccountSelectList
        candidates={candidates}
        selectedIds={selectedIds}
        createNamed={false}
        showCreateNamed={false}
        loading={loading}
        error={error}
        onToggleAccount={(accountId, selected) => {
          setSelectedIds(current =>
            selected
              ? current.includes(accountId)
                ? current
                : [...current, accountId]
              : current.filter(id => id !== accountId)
          )
        }}
        onCreateNamedChange={() => undefined}
        onImport={() => continueWith(selectedIds)}
        onManualImport={() => onContinue([implicitAccountId])}
        onRetry={() => void discover()}
      />
    </div>
  )
}
