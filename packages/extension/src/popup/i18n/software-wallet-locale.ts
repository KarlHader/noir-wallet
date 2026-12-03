import { useLocation } from 'react-router-dom'
import { useLocale } from './index'

export function useSoftwareWalletLocale() {
  const { pathname } = useLocation()
  const locale = useLocale()
  return pathname === '/onboarding' ||
    pathname.startsWith('/onboarding/') ||
    pathname === '/unlock' ||
    pathname === '/view-seed-phrase'
    ? locale
    : undefined
}
