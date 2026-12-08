import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { nearImportSelectionForFamilies } from '@/core/chains/near/near-multi-account'
import { currentNearNamedAccountRouteState } from '@/popup/services/near-account-route'
import { useNearAccountOnboardingStore } from '@/store/near-account-onboarding-store'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'

export function ImportPassword() {
  const { t } = useOnboardingTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword, importWallet, importNearSoftwareAccounts } = useOnboardingStore()

  const handleSubmit = async (data: { new: string }) => {
    setPassword(data.new)
    const state = useOnboardingStore.getState()
    const selection = nearImportSelectionForFamilies(
      state.selectedNetworkFamilies,
      useNearAccountOnboardingStore.getState().selection
    )
    const success = selection ? await importNearSoftwareAccounts(selection) : await importWallet()
    if (success) {
      if (selection) useNearAccountOnboardingStore.getState().reset()
      if (selection?.createNamed) {
        navigate('/onboarding/near-named-account', {
          state: currentNearNamedAccountRouteState(state.flowMode)
        })
      } else {
        navigate('/onboarding/congratulations')
      }
    } else {
      const error = useOnboardingStore.getState().error
      throw new Error(error || 'Failed to import wallet')
    }
  }

  const handleBack = () => {
    goBack()
  }

  return (
    <PasswordForm
      mode="import"
      title={t('createPassword')}
      description={t('importPasswordDescription')}
      submitText={t('importWalletButton')}
      showTerms={true}
      onSubmit={handleSubmit}
      onBack={handleBack}
    />
  )
}
