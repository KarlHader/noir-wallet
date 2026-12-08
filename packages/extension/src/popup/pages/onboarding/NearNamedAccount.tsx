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
  readNearNamedAccountClaimStatus,
  readNearNamedAccountCreate,
  readNearNamedAccountRouteState,
  type NearAccountTransportIssue
} from '@/popup/services/near-account-status'
import { useOnboardingStore } from '@/store/onboarding-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'

const CHECK_DELAY_MS = 400
const CLAIM_STATUS_POLL_MS = 2_000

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
  const [claimResolved, setClaimResolved] = useState(false)
  const [pendingAccountId, setPendingAccountId] = useState<string | null>(null)
  const [claimFailed, setClaimFailed] = useState(false)
  const prefixRef = useRef(prefix)
  prefixRef.current = prefix

  const leave = () => {
    if (done === 'home') replace('/')
    else navigate('/onboarding/congratulations')
  }
  const leaveRef = useRef(leave)
  leaveRef.current = leave

  useEffect(() => {
    void rehydrateWalletStore().catch(() => undefined)
  }, [])

  useEffect(() => {
    let cancelled = false
    const wallet = useWalletStore.getState()
    const walletId = route.walletId ?? wallet.currentWalletId
    const accountId = route.accountId ?? wallet.currentAccountId
    if (!walletId || !accountId) {
      setClaimResolved(true)
      return
    }
    void (async () => {
      try {
        const response = await nearAccountClient.claimStatus({ walletId, accountId })
        if (cancelled) return
        const result = readNearNamedAccountClaimStatus(response)
        if (result.status === 'created') {
          leaveRef.current()
          return
        }
        if (result.status === 'pending') {
          setPendingAccountId(result.accountId)
          setPrefix(normalizePrefix(result.accountId, suffix))
          setClaimFailed(false)
        }
      } catch {
        // A missed status read leaves the create form usable.
      } finally {
        if (!cancelled) setClaimResolved(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [route.accountId, route.walletId, suffix])

  useEffect(() => {
    if (!pendingAccountId) return
    let cancelled = false
    const timer = window.setInterval(() => {
      void (async () => {
        const wallet = useWalletStore.getState()
        const walletId = route.walletId ?? wallet.currentWalletId
        const accountId = route.accountId ?? wallet.currentAccountId
        if (!walletId || !accountId) return
        try {
          const response = await nearAccountClient.claimStatus({ walletId, accountId })
          if (cancelled) return
          const result = readNearNamedAccountClaimStatus(response)
          if (result.status === 'created') {
            leaveRef.current()
            return
          }
          if (result.status === 'pending') {
            setPendingAccountId(result.accountId)
            setPrefix(normalizePrefix(result.accountId, suffix))
            return
          }
          if (result.status === 'idle') {
            setPendingAccountId(null)
            setClaimFailed(true)
          }
        } catch {
          // Keep the stored name on screen and try again on the next tick.
        }
      })()
    }, CLAIM_STATUS_POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [pendingAccountId, route.accountId, route.walletId, suffix])

  useEffect(() => {
    if (!claimResolved || pendingAccountId) return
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
  }, [prefix, suffix, network, checkNonce, claimResolved, pendingAccountId])

  const issueText = (
    issue: NearAccountTransportIssue,
    failedKey: 'checkFailed' | 'createFailed'
  ) => {
    if (issue === 'rate_limited') return t('rateLimited')
    if (issue === 'paused') return t('creationPaused')
    return t(failedKey)
  }

  const createAccount = async () => {
    if (availability.kind !== 'available' || submitting || pendingAccountId) return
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
    setClaimFailed(false)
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
      if (result.status === 'pending') {
        setPendingAccountId(nearName)
        setPrefix(normalizePrefix(nearName, suffix))
        setClaimFailed(false)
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
    if (pendingAccountId) return
    setClaimFailed(false)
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
            onChange={event => {
              setClaimFailed(false)
              setPrefix(normalizePrefix(event.target.value, suffix))
            }}
            aria-label={t('createAccount')}
            aria-describedby="near-named-account-status"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            disabled={submitting || !claimResolved || pendingAccountId !== null}
            maxLength={NEAR_NAMED_ACCOUNT_MAX_LENGTH}
            className="min-w-0 flex-1 bg-transparent font-mono text-sm text-foreground outline-none disabled:opacity-50"
          />
          <span className="shrink-0 font-mono text-sm text-muted">.{suffix}</span>
          <button
            type="button"
            aria-label={t('refresh')}
            onClick={refresh}
            disabled={submitting || !claimResolved || pendingAccountId !== null}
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
        {pendingAccountId ? (
          <InlineError className="mt-3" message={t('stillCreating')} role="status" />
        ) : null}
        {claimFailed && !pendingAccountId ? (
          <InlineError
            className="mt-3"
            message={t('createFailed')}
            retryLabel={t('retry')}
            onRetry={() => void createAccount()}
          />
        ) : null}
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
          disabled={
            !claimResolved ||
            pendingAccountId !== null ||
            availability.kind !== 'available' ||
            submitting
          }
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
