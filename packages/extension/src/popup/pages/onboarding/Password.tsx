import { PasswordForm } from '../../components/auth/PasswordForm'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'

export function Password() {
  const { t } = useOnboardingTranslation()
  const { navigate, goBack } = useNavigate()
  const { setPassword } = useOnboardingStore()

  const handleSubmit = async (data: { new: string }) => {
    // Store the password
    setPassword(data.new)
    // Navigate to next step
    navigate('/onboarding/create-word-count')
  }

  const handleBack = () => {
    goBack()
  }

  return (
    <PasswordForm
      mode="create"
      title={t('createPassword')}
      description={t('createPasswordDescription')}
      submitText={t('create')}
      showTerms={true}
      onSubmit={handleSubmit}
      onBack={handleBack}
    />
  )
}
