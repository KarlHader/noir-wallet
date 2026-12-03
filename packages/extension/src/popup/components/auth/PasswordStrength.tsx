import { useMemo } from 'react'
import { getPasswordStrength } from '@/core/wallet/password-policy'
import { useOnboardingTranslation } from '../onboarding/useOnboardingTranslation'

interface PasswordStrengthProps {
  password: string
}

export function PasswordStrength({ password }: PasswordStrengthProps) {
  const { t } = useOnboardingTranslation()
  const { strength, score } = useMemo(() => getPasswordStrength(password), [password])

  const feedback = {
    'Too Weak': { color: 'bg-danger', label: t('strengthTooWeak') },
    Weak: { color: 'bg-warning', label: t('strengthWeak') },
    Medium: { color: 'bg-warning', label: t('strengthMedium') },
    Strong: { color: 'bg-success', label: t('strengthStrong') }
  }[strength]

  const maxBars = 4
  const filledBars = Math.min(score, maxBars)

  if (!password) return null

  return (
    <div className="space-y-2">
      <div className="flex gap-1">
        {Array.from({ length: maxBars }).map((_, i) => (
          <div
            key={i}
            className={`h-1.5 flex-1 rounded-full transition-colors duration-300 ${
              i < filledBars ? feedback.color : 'bg-white/20'
            }`}
          />
        ))}
      </div>
      <p className="text-xs text-default-500">{feedback.label}</p>
    </div>
  )
}
