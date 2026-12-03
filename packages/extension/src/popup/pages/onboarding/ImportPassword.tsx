import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'

export function ImportPassword() {
  const { t } = useOnboardingTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword, importWallet } = useOnboardingStore()

  const handleSubmit = async (data: { new: string }) => {
    setPassword(data.new)
    const success = await importWallet()
    if (success) {
      navigate('/onboarding/congratulations')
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
