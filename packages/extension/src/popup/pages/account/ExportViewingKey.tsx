import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { NETWORKS, BUILD_DEFAULT_NETWORK } from '@/config/networks'
import { supportsZcashViewingKeyExport } from '@/core/wallet/account-network-selection'
import { didCredentialSessionEnd } from '@/core/wallet/credential-session-state'
import { getAccountDisplayName } from '@/lib/format'
import { resolvePersistedNetworkMode, SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import { CopyToast, useCopyToClipboard } from '../../components/common/CopyToast'
import { InlineError } from '../../components/common/InlineError'
import { PageHeader } from '../../components/common/PageHeader'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { TransactionNotice } from '../../components/transaction/TransactionNotice'
import { zcashWalletRuntimeClient } from '../../services/zcash-wallet-runtime-client'

const viewingKeyTitle = 'Unified Full Viewing Key (UFVK)'

export function ExportViewingKey() {
  const [searchParams] = useSearchParams()
  const { key: locationKey } = useLocation()
  const walletId = searchParams.get('walletId')
  const accountId = searchParams.get('accountId')
  const { wallets, accountDisplayNames, currentNetwork } = useWalletStore()
  const wallet = wallets.find(item => item.id === walletId)
  const account = wallet?.accounts.find(item => item.id === accountId)

  if (!wallet || !account || !supportsZcashViewingKeyExport(wallet, account, currentNetwork)) {
    return (
      <div className="page-container">
        <PageHeader title={viewingKeyTitle} showBack />
        <div className="page-content">
          <InlineError message="The Zcash viewing key is unavailable for this account." />
        </div>
      </div>
    )
  }

  return (
    <ViewingKeyExport
      key={JSON.stringify([locationKey, currentNetwork, wallet.id, account.id])}
      walletId={wallet.id}
      accountId={account.id}
      accountName={getAccountDisplayName(wallet.id, account.id, account.name, accountDisplayNames)}
      network={currentNetwork}
    />
  )
}

function ViewingKeyExport({
  walletId,
  accountId,
  accountName,
  network
}: {
  readonly walletId: string
  readonly accountId: string
  readonly accountName: string
  readonly network: Network
}) {
  const [password, setPassword] = useState('')
  const [viewingKey, setViewingKey] = useState('')
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [expired, setExpired] = useState(false)
  const active = useRef(false)
  const exportInFlight = useRef(false)
  const { copyToClipboard, copyFailed, showToast } = useCopyToClipboard()

  useLayoutEffect(() => {
    active.current = true

    const expire = () => {
      active.current = false
      setPassword('')
      setViewingKey('')
      setExpired(true)
    }
    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (didCredentialSessionEnd(changes, areaName)) {
        expire()
        return
      }
      const settings = areaName === 'local' ? changes[SETTINGS_STORAGE_KEY] : undefined
      if (settings) {
        try {
          if (resolvePersistedNetworkMode(settings.newValue, BUILD_DEFAULT_NETWORK) !== network) {
            expire()
          }
        } catch {
          expire()
        }
      }
    }
    chrome.storage.onChanged.addListener(onStorageChange)
    window.addEventListener('pagehide', expire)
    return () => {
      active.current = false
      chrome.storage.onChanged.removeListener(onStorageChange)
      window.removeEventListener('pagehide', expire)
    }
  }, [network])

  const canUseExport = () => active.current && useWalletStore.getState().currentNetwork === network

  const reveal = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!password || exportInFlight.current || !canUseExport()) return

    exportInFlight.current = true
    setExporting(true)
    setError('')
    setPassword('')
    try {
      const result = await zcashWalletRuntimeClient.exportViewingKey(walletId, accountId, password)
      if (canUseExport()) setViewingKey(result)
    } catch (reason) {
      if (canUseExport()) {
        setError(
          reason instanceof Error ? reason.message : 'Could not export the Zcash viewing key.'
        )
      }
    } finally {
      exportInFlight.current = false
      if (canUseExport()) setExporting(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={viewingKeyTitle} showBack />
      {expired ? (
        <div className="page-content">
          <InlineError message="Reopen the Zcash viewing key export to continue." />
        </div>
      ) : (
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={reveal}>
          <div className="page-content space-y-5">
            <p className="break-words text-sm text-muted">
              {accountName} · {NETWORKS[network].name}
            </p>
            <TransactionNotice message="Anyone with this viewing key can see past and future shielded transactions for this account, including amounts and readable memos. The key is read-only." />
            {viewingKey ? (
              <div className="select-all break-all rounded-xl border border-border bg-card p-4 font-mono text-xs leading-5">
                {viewingKey}
              </div>
            ) : (
              <div>
                <label htmlFor="viewing-key-password" className="mb-2 block text-sm text-muted">
                  Wallet password
                </label>
                <Input
                  id="viewing-key-password"
                  type="password"
                  autoComplete="current-password"
                  className="h-[46px] rounded-xl"
                  value={password}
                  disabled={exporting}
                  onChange={event => {
                    setPassword(event.target.value)
                    setError('')
                  }}
                />
              </div>
            )}
            {error && <InlineError message={error} />}
          </div>
          <div className="page-footer">
            {viewingKey ? (
              <Button
                type="button"
                className="h-[45px] w-full"
                onClick={() => {
                  if (canUseExport()) {
                    void copyToClipboard(viewingKey, undefined, { toastOnSuccess: true })
                  }
                }}
              >
                Copy viewing key
              </Button>
            ) : (
              <Button
                type="submit"
                variant="destructive"
                className="h-[45px] w-full"
                disabled={!password}
                isLoading={exporting}
              >
                Reveal viewing key
              </Button>
            )}
          </div>
        </form>
      )}
      <CopyToast show={!expired && showToast} error={copyFailed} />
    </div>
  )
}
