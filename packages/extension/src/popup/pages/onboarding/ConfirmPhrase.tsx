import { useMemo } from 'react'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { WordTag } from '../../components/seed-phrase/WordTag'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useNearAccountOnboardingStore } from '@/store/near-account-onboarding-store'
import { useWalletStore } from '@/store/wallet-store'
import { shuffleVerificationWordOptions } from '@/core/wallet/recovery-phrase-confirmation'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'

const englishOrdinal = new Intl.PluralRules('en', { type: 'ordinal' })
const ordinalSuffix = { one: 'st', two: 'nd', few: 'rd', other: 'th', zero: 'th', many: 'th' }

export function ConfirmPhrase() {
  const { t, locale, errorText } = useOnboardingTranslation()
  const { navigate } = useNavigate()
  const {
    flowMode,
    seedPhrase,
    verificationIndices,
    selectedVerificationWords,
    error,
    isLoading,
    selectVerificationWord,
    verifySeedPhrase,
    createWallet,
    addWallet
  } = useOnboardingStore()

  const shuffledWordOptions = useMemo(() => {
    if (seedPhrase.length === 0 || verificationIndices.length !== 2) return []
    return shuffleVerificationWordOptions(seedPhrase, verificationIndices)
  }, [seedPhrase, verificationIndices])

  const formatPosition = (number: number) =>
    locale === 'en' ? `${number}${ordinalSuffix[englishOrdinal.select(number)]}` : number

  const handleNext = async () => {
    if (!verifySeedPhrase()) return
    const claimNamedAccount =
      useNearAccountOnboardingStore.getState().nearAccountKind === 'named' &&
      useOnboardingStore.getState().selectedNetworkFamilies?.includes('near') === true
    const success = flowMode === 'addWallet' ? await addWallet() : await createWallet()
    if (!success) return
    if (!claimNamedAccount) {
      navigate('/onboarding/congratulations')
      return
    }
    const wallet = useWalletStore.getState()
    navigate('/onboarding/near-named-account', {
      state: {
        done: flowMode === 'addWallet' ? 'home' : 'congratulations',
        ...(wallet.currentWalletId && wallet.currentAccountId
          ? { walletId: wallet.currentWalletId, accountId: wallet.currentAccountId }
          : {})
      }
    })
  }

  return (
    <div className="page-container">
      <PageHeader title={t('confirmPhrase')} showBack />

      <div className="flex-1 px-5 pt-3 overflow-y-auto">
        <p className="text-sm text-muted mb-4">
          {t('selectPhraseWords', {
            first: formatPosition(verificationIndices[0] + 1),
            second: formatPosition(verificationIndices[1] + 1)
          })}
        </p>

        <div className="flex flex-wrap gap-2">
          {shuffledWordOptions.map(option => (
            <WordTag
              key={option.optionId}
              word={option.word}
              selected={selectedVerificationWords.some(
                selected => selected.optionId === option.optionId
              )}
              onClick={() => !isLoading && selectVerificationWord(option)}
            />
          ))}
        </div>

        {selectedVerificationWords.length > 0 && (
          <div className="mt-4 p-3 bg-card rounded-lg">
            <p className="text-sm text-muted mb-2">{t('selectedWords')}</p>
            <div className="flex gap-2">
              {selectedVerificationWords.map((option, index) => (
                <span key={option.optionId} className="text-foreground font-mono">
                  {t('ordinal', { number: formatPosition(verificationIndices[index] + 1) })}:{' '}
                  {option.word}
                </span>
              ))}
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-4 text-sm text-danger">
            {errorText(error, 'createFailed')}
          </p>
        )}

        {isLoading && (
          <div className="mt-4 flex items-center gap-2 text-muted">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
            <span className="text-sm" role="status">
              {t('creatingWallet')}
            </span>
          </div>
        )}
      </div>

      <div className="px-5 pb-5">
        <Button
          onClick={handleNext}
          disabled={selectedVerificationWords.length !== 2 || isLoading}
          className="w-full h-[45px]"
        >
          {t(isLoading ? 'creating' : 'confirm')}
        </Button>
      </div>
    </div>
  )
}
