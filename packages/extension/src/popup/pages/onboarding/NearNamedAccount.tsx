import { useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { PageHeader } from '../../components/common/PageHeader'
import { Button } from '../../components/ui/button'
import { InlineError } from '../../components/common/InlineError'
import { useLocation, useNavigate } from '../../provider/Router'
import {
  generateNamedAccountPrefix,
  NEAR_NAMED_ACCOUNT_MAX_LENGTH,
  validateNamedAccountId
} from '@/core/chains/near/named-account'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/popup/i18n'
import { nearAccountMessages } from '@/popup/i18n/near-account-messages'
import { nearAccountClient } from '@/popup/services/near-account-client'
import {
  readNearNamedAccountCheck,
  readNearNamedAccountCreate,
  readNearNamedAccountRouteState,
  type NearAccountTransportIssue
} from '@/popup/services/near-account-status'
import { useOnboardingStore } from '@/store/onboarding-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'

const CHECK_DELAY_MS = 400

type Availability =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'available'; readonly accountId: string }
  | { readonly kind: 'taken' }
  | { readonly kind: 'invalid' }

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function normalizePrefix(value: string, suffix: string): string {
  const compact = value.toLowerCase().replace(/\s+/g, '')
  const suffixText = `.${suffix}`
  const withoutSuffix = compact.endsWith(suffixText)
    ? compact.slice(0, -suffixText.length)
    : compact
  return withoutSuffix.slice(0, NEAR_NAMED_ACCOUNT_MAX_LENGTH)
}

/**
 * Claim page shown after the wallet is already stored.
 * The recovery phrase is cleared before navigation, so this page must not read it.
 * A successful check only enables Create. Create starts NEAR_NAMED_ACCOUNT_CREATE and does not provision another wallet.
 */
export function NearNamedAccount() {
  const { t } = useTranslation(nearAccountMessages)
  const { navigate, replace } = useNavigate()
  const location = useLocation()
  const flowMode = useOnboardingStore(state => state.flowMode)
  const network = DEFAULT_NETWORK
  const suffix = network === 'mainnet' ? 'near' : 'testnet'
  const route = readNearNamedAccountRouteState(location.state)
  const done = route.done ?? (flowMode === 'addWallet' ? 'home' : 'congratulations')
  const [prefix, setPrefix] = useState(generateNamedAccountPrefix)
  const [availability, setAvailability] = useState<Availability>({ kind: 'idle' })
  const [checkIssue, setCheckIssue] = useState<NearAccountTransportIssue | null>(null)
  const [createIssue, setCreateIssue] = useState<NearAccountTransportIssue | null>(null)
  const [checkNonce, setCheckNonce] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const prefixRef = useRef(prefix)
  prefixRef.current = prefix

  useEffect(() => {
    void rehydrateWalletStore().catch(() => undefined)
  }, [])

  useEffect(() => {
    const accountId = `${prefix}.${suffix}`
    const controller = new AbortController()
    setAvailability({ kind: 'idle' })
    setCheckIssue(null)
    setCreateIssue(null)
    const timer = window.setTimeout(() => {
      void (async () => {
        if (controller.signal.aborted) return
        if (validateNamedAccountId(accountId, network) !== 'ok') {
          setAvailability({ kind: 'invalid' })
          return
        }
        setAvailability({ kind: 'checking' })
        try {
          const response = await nearAccountClient.checkNamedAccount(accountId, controller.signal)
          if (controller.signal.aborted) return
          const result = readNearNamedAccountCheck(response)
          if (result.status === 'available') setAvailability({ kind: 'available', accountId })
          else if (result.status === 'taken') setAvailability({ kind: 'taken' })
          else if (result.status === 'invalid') setAvailability({ kind: 'invalid' })
          else {
            setAvailability({ kind: 'idle' })
            setCheckIssue(result.issue)
          }
        } catch (error) {
          if (controller.signal.aborted || isAbortError(error)) return
          setAvailability({ kind: 'idle' })
          setCheckIssue('failed')
        }
      })()
    }, CHECK_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [prefix, suffix, network, checkNonce])

  const leave = () => {
    if (done === 'home') replace('/')
    else navigate('/onboarding/congratulations')
  }

  const issueText = (
    issue: NearAccountTransportIssue,
    failedKey: 'checkFailed' | 'createFailed'
  ) => {
    if (issue === 'rate_limited') return t('rateLimited')
    if (issue === 'paused') return t('creationPaused')
    return t(failedKey)
  }

  const createAccount = async () => {
    if (availability.kind !== 'available' || submitting) return
    const nearName = availability.accountId
    const wallet = useWalletStore.getState()
    const walletId = route.walletId ?? wallet.currentWalletId
    const accountId = route.accountId ?? wallet.currentAccountId
    if (!walletId || !accountId) {
      setCreateIssue('failed')
      return
    }
    setSubmitting(true)
    setCreateIssue(null)
    try {
      const response = await nearAccountClient.createNamedAccount({
        walletId,
        accountId,
        name: nearName
      })
      const result = readNearNamedAccountCreate(response)
      if (result.status === 'created') {
        leave()
        return
      }
      if (`${prefixRef.current}.${suffix}` !== nearName) return
      if (result.status === 'taken') {
        setAvailability({ kind: 'taken' })
        return
      }
      setCreateIssue(result.issue)
    } catch {
      setCreateIssue('failed')
    } finally {
      setSubmitting(false)
    }
  }

  const refresh = () => {
    try {
      setPrefix(generateNamedAccountPrefix())
    } catch {
      setAvailability({ kind: 'invalid' })
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={t('createAccount')} showBack onBack={leave} backDisabled={submitting} />
      <div className="page-content">
        <div className="flex h-12 items-center gap-2 rounded-full border border-white/15 bg-card px-4 focus-within:ring-2 focus-within:ring-ring/50">
          <input
            value={prefix}
            onChange={event => setPrefix(normalizePrefix(event.target.value, suffix))}
            aria-label={t('createAccount')}
            aria-describedby="near-named-account-status"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            disabled={submitting}
            maxLength={NEAR_NAMED_ACCOUNT_MAX_LENGTH}
            className="min-w-0 flex-1 bg-transparent font-mono text-sm text-foreground outline-none disabled:opacity-50"
          />
          <span className="shrink-0 font-mono text-sm text-muted">.{suffix}</span>
          <button
            type="button"
            aria-label={t('refresh')}
            onClick={refresh}
            disabled={submitting}
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
          >
            <Icon icon="lucide:refresh-cw" width={16} height={16} />
          </button>
        </div>
        <p id="near-named-account-status" role="status" className="mt-3 min-h-5 text-sm">
          {availability.kind === 'checking' ? (
            <span className="text-muted">{t('checking')}</span>
          ) : null}
          {availability.kind === 'available' ? (
            <span className="flex items-center gap-2 text-primary">
              <Icon icon="lucide:check" width={16} height={16} aria-hidden="true" />
              <span className="break-all font-mono">{availability.accountId}</span>
              <span className="sr-only">{t('available')}</span>
            </span>
          ) : null}
          {availability.kind === 'taken' ? <span className="text-danger">{t('taken')}</span> : null}
          {availability.kind === 'invalid' ? (
            <span className="text-danger">{t('invalid')}</span>
          ) : null}
        </p>
        {checkIssue ? (
          <InlineError
            className="mt-3"
            message={issueText(checkIssue, 'checkFailed')}
            retryLabel={t('retry')}
            retrying={availability.kind === 'checking'}
            onRetry={() => setCheckNonce(nonce => nonce + 1)}
          />
        ) : null}
        {createIssue ? (
          <InlineError
            className={cn('mt-3', checkIssue && 'mt-2')}
            message={issueText(createIssue, 'createFailed')}
            retryLabel={t('retry')}
            retrying={submitting}
            onRetry={() => void createAccount()}
          />
        ) : null}
      </div>
      <div className="page-footer flex flex-col gap-3">
        <Button
          type="button"
          size="wallet"
          className="w-full"
          disabled={availability.kind !== 'available' || submitting}
          isLoading={submitting}
          onClick={() => void createAccount()}
        >
          {t('create')}
        </Button>
        <Button
          type="button"
          variant="link"
          className="h-auto w-full"
          disabled={submitting}
          onClick={leave}
        >
          {t('useImplicit')}
        </Button>
      </div>
    </div>
  )
}
