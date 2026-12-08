import { useEffect, useState } from 'react'
import { PageHeader } from '../../components/common/PageHeader'
import { Button } from '../../components/ui/button'
import { NearAccountSelectList } from '@/popup/components/near/NearAccountSelectList'
import { NearManualAccountEntry } from '@/popup/components/near/NearManualAccountEntry'
import { ImportZcashHistorySheet } from '@/popup/components/onboarding/ImportZcashHistorySheet'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { useTranslation } from '@/popup/i18n'
import { nearAccountMessages } from '@/popup/i18n/near-account-messages'
import { readSoftwareNearPreview } from '@/popup/services/near-account-preview'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { useNavigate } from '../../provider/Router'
import {
  defaultNearAccountSelection,
  selectManualNamedAccount,
  showCreateNamedRow,
  validateSelection,
  type NearAccountCandidate
} from '@/core/chains/near/near-account-selection'
import { nearImportSelectionForFamilies } from '@/core/chains/near/near-multi-account'
import { currentNearNamedAccountRouteState } from '@/popup/services/near-account-route'
import { useNearAccountOnboardingStore } from '@/store/near-account-onboarding-store'
import { useOnboardingStore } from '@/store/onboarding-store'

type DiscoveryPhase = 'loading' | 'ready' | 'failed'

/**
 * NEAR account choice during mnemonic import.
 * Candidates come from the existing software address preview. This page does not ask the list to fetch.
 */
export function ImportNearAccounts() {
  const { t } = useTranslation(nearAccountMessages)
  const { errorText } = useOnboardingTranslation()
  const { navigate, replace } = useNavigate()
  const { importedSeedPhrase, isLoading, error } = useOnboardingStore()
  const [phase, setPhase] = useState<DiscoveryPhase>('loading')
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [candidates, setCandidates] = useState<readonly NearAccountCandidate[]>([])
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([])
  const [createNamed, setCreateNamed] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)

  useEffect(() => {
    if (!importedSeedPhrase) {
      replace('/onboarding/import')
      return
    }
    const families = useOnboardingStore.getState().selectedNetworkFamilies
    if (!families?.includes('near')) {
      replace('/onboarding/import-accounts')
      return
    }
    let cancelled = false
    setPhase('loading')
    setCandidates([])
    setSelectedIds([])
    setCreateNamed(false)
    setManualOpen(false)
    void zcashWalletRuntimeClient
      .previewSoftwareWalletAddresses({
        mnemonic: importedSeedPhrase,
        selectedNetworkFamilies: ['near']
      })
      .then(previews => {
        if (cancelled) return
        const parsed = readSoftwareNearPreview(previews)
        if (!parsed.ok) {
          setPhase('failed')
          return
        }
        const selection = defaultNearAccountSelection(parsed.candidates, true)
        setCandidates(parsed.candidates)
        setSelectedIds(selection.accountIds)
        setCreateNamed(selection.createNamed)
        setPhase('ready')
      })
      .catch(() => {
        if (!cancelled) setPhase('failed')
      })
    return () => {
      cancelled = true
    }
  }, [importedSeedPhrase, previewAttempt, replace])

  const continueAfterSelection = () => {
    const state = useOnboardingStore.getState()
    if (state.selectedNetworkFamilies?.includes('zcash')) {
      setHistoryOpen(true)
      return
    }
    if (state.flowMode === 'addWallet') {
      const selection = nearImportSelectionForFamilies(
        state.selectedNetworkFamilies,
        useNearAccountOnboardingStore.getState().selection
      )
      const imported = selection
        ? state.addImportedNearAccounts(selection)
        : state.addImportedWallet()
      void imported.then(success => {
        if (!success) return
        if (selection) useNearAccountOnboardingStore.getState().reset()
        if (selection?.createNamed) {
          navigate('/onboarding/near-named-account', {
            replace: true,
            state: currentNearNamedAccountRouteState('addWallet')
          })
          return
        }
        replace('/onboarding/congratulations')
      })
      return
    }
    navigate('/onboarding/import-password')
  }

  const importSelected = () => {
    const selection = { accountIds: selectedIds, createNamed }
    if (!validateSelection(selection, candidates).ok) return
    useNearAccountOnboardingStore.getState().setSelection(selection)
    continueAfterSelection()
  }

  const continueImplicit = () => {
    useNearAccountOnboardingStore.getState().setSelection({ accountIds: [], createNamed: false })
    continueAfterSelection()
  }

  const addManualAccount = (accountId: string) => {
    try {
      const added = selectManualNamedAccount(
        candidates,
        { accountId, kind: 'named', balanceRaw: '' },
        true
      )
      setCandidates(added.candidates)
      setSelectedIds(added.selection.accountIds)
      setCreateNamed(added.selection.createNamed)
      setPhase('ready')
      setManualOpen(false)
    } catch {
      setPhase('failed')
    }
  }

  const listError =
    phase === 'failed'
      ? t('discoveryFailed')
      : phase === 'ready' && error
        ? errorText(error, 'importFailed')
        : null

  return (
    <div className="page-container">
      <PageHeader title={t('accountList')} showBack backDisabled={isLoading} />
      {manualOpen ? (
        <div className="shrink-0 px-4 pt-3">
          <NearManualAccountEntry
            disabled={isLoading || phase === 'loading'}
            onAdd={addManualAccount}
          />
        </div>
      ) : null}
      <NearAccountSelectList
        candidates={candidates}
        selectedIds={selectedIds}
        createNamed={createNamed}
        showCreateNamed={phase === 'ready' && showCreateNamedRow(candidates, true)}
        loading={phase === 'loading' || isLoading}
        error={listError}
        onToggleAccount={(accountId, selected) => {
          setSelectedIds(current =>
            selected
              ? current.includes(accountId)
                ? current
                : [...current, accountId]
              : current.filter(id => id !== accountId)
          )
        }}
        onCreateNamedChange={setCreateNamed}
        onImport={importSelected}
        onManualImport={() => setManualOpen(true)}
        onRetry={phase === 'failed' ? () => setPreviewAttempt(attempt => attempt + 1) : undefined}
      />
      {phase === 'failed' ? (
        <div className="page-footer !pt-0">
          <Button
            type="button"
            variant="link"
            className="h-auto w-full"
            disabled={isLoading}
            onClick={continueImplicit}
          >
            {t('continueImplicit')}
          </Button>
        </div>
      ) : null}
      {historyOpen ? <ImportZcashHistorySheet onClose={() => setHistoryOpen(false)} /> : null}
    </div>
  )
}
