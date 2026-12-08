import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { MnemonicWordCountSelector } from '../../components/onboarding/MnemonicWordCountSelector'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { OnboardingAccountNameField } from '../../components/onboarding/OnboardingAccountNameField'
import { getAccountNameValidationError } from '@/core/wallet/account-name'
import { getDefaultImportNetworkFamilies } from '@/core/wallet/account-network-selection'
import { availableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { AccountNetworkFamilyChoices } from '@/popup/components/account/AccountNetworkFamilyChoices'
import { NearAccountKindSelector } from '@/popup/components/near/NearAccountKindSelector'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { useTranslation } from '@/popup/i18n'
import { nearAccountMessages } from '@/popup/i18n/near-account-messages'
import { useNearAccountOnboardingStore } from '@/store/near-account-onboarding-store'

export function CreateWordCount() {
  const { t } = useOnboardingTranslation()
  const { t: nearText } = useTranslation(nearAccountMessages)
  const { navigate } = useNavigate()
  const nearAccountKind = useNearAccountOnboardingStore(state => state.nearAccountKind)
  const setNearAccountKind = useNearAccountOnboardingStore(state => state.setNearAccountKind)
  const {
    mnemonicWordCount,
    setMnemonicWordCount,
    accountName,
    setAccountName,
    selectedNetworkFamilies,
    setSelectedNetworkFamilies
  } = useOnboardingStore()
  const accountNameError = getAccountNameValidationError(accountName)
  const availableFamilies = availableSoftwareAccountFamilies()
  const selected =
    selectedNetworkFamilies ?? getDefaultImportNetworkFamilies(mnemonicWordCount, availableFamilies)

  return (
    <div className="page-container">
      <PageHeader title={t('createWallet')} showBack />

      <div className="page-content pt-6">
        <div className="mt-1">
          <OnboardingAccountNameField
            value={accountName}
            onChange={setAccountName}
            label={t('firstAccountName')}
          />
        </div>

        <div className="mt-5 pb-2">
          <p className="text-sm text-muted mb-3">{t('phraseLength')}</p>
          <p className="mb-3 text-sm leading-relaxed text-muted">{t('phraseRestoresAccounts')}</p>
          <MnemonicWordCountSelector value={mnemonicWordCount} onChange={setMnemonicWordCount} />
        </div>

        <div className="mt-5 pb-5">
          <h2 className="mb-2 text-sm text-muted">{t('networks')}</h2>
          <AccountNetworkFamilyChoices
            availableFamilies={availableFamilies}
            selectedFamilies={selected}
            onChange={setSelectedNetworkFamilies}
          />
        </div>
        {selected.includes('near') ? (
          <div className="pb-5">
            <p className="mb-3 text-sm text-muted">{nearText('accountKind')}</p>
            <NearAccountKindSelector value={nearAccountKind} onChange={setNearAccountKind} />
          </div>
        ) : null}
      </div>

      <div className="page-footer">
        <Button
          onClick={() => {
            setSelectedNetworkFamilies(selected)
            navigate('/onboarding/secure-wallet')
          }}
          disabled={Boolean(accountNameError) || selected.length === 0}
          className="w-full h-[45px]"
        >
          {t('continue')}
        </Button>
      </div>
    </div>
  )
}
