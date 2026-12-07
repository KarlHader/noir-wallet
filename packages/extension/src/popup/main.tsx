import '@/lib/buffer-polyfill'
// Before every module that sends requests, so their fetch calls follow the Nym router.
import '@/core/nym/install-fetch-router'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { addCollection } from '@iconify/react'
import walletUiIcons from './lib/wallet-ui-icons.json'
import walletPrivateIcon from './lib/wallet-private-icon.json'
import walletDesignIcons from './lib/wallet-design-icons.json'
import './index.css'
import { initializeRuntimeNetwork } from '@/lib/runtime-network'
import { LocaleProvider } from './i18n'
import { getBrowserWalletLocale, readLocalePreference } from './i18n/locale'
import { createTranslator } from './i18n/messages'
import { shellMessages } from './i18n/shell-messages'

// Navigation and action icons must remain available without the Iconify API.
addCollection(walletUiIcons)
addCollection(walletPrivateIcon)
addCollection(walletDesignIcons)

if (new URLSearchParams(window.location.search).get('surface') === 'side-panel') {
  document.documentElement.dataset.surface = 'side-panel'
}

const browserLocale = getBrowserWalletLocale()
const initialPreferenceReady = readLocalePreference().catch(() => 'browser' as const)

async function bootstrap(): Promise<void> {
  const [initialPreference] = await Promise.all([
    initialPreferenceReady,
    initializeRuntimeNetwork()
  ])
  const { default: App } = await import('./App')
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <LocaleProvider initialPreference={initialPreference} browserLocale={browserLocale}>
        <App />
      </LocaleProvider>
    </React.StrictMode>
  )
}

void bootstrap().catch(async error => {
  console.error('[Popup] Network initialization failed:', error)
  const preference = await initialPreferenceReady
  const locale = preference === 'browser' ? browserLocale : preference
  const t = createTranslator(shellMessages, locale)
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <main
      lang={locale}
      className="flex min-h-screen items-center justify-center bg-background p-6 text-center text-foreground"
    >
      <div>
        <h1 className="text-lg font-semibold">{t('walletUnavailable')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('networkStartupFailed')}</p>
      </div>
    </main>
  )
})
