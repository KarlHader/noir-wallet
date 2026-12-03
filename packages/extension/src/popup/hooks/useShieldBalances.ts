import { useCallback, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types/wallet'
import { needsShieldHardwareTab, openShieldHardwareTab } from '@/popup/services/shield-hardware-tab'
import { usePortfolioSnapshot } from './usePortfolioSnapshot'

type BalanceScope = Readonly<{ network: Network; keyDomainId: string; accountId: string }>

export function useShieldBalances({
  active,
  enabled,
  scope,
  hardware,
  authorizationPath,
  retryInBackground = false
}: Readonly<{
  active: boolean
  enabled: boolean
  scope: BalanceScope | null
  hardware: boolean
  authorizationPath?: string
  retryInBackground?: boolean
}>) {
  const { pathname, search } = useLocation()
  const network = useWalletStore(state => state.currentNetwork)
  const connectPath = authorizationPath ?? `${pathname}${search}`
  const balanceEnabled = active && enabled && scope?.network === network
  const { model, settled, scopeKey, confidential, refreshShield } = usePortfolioSnapshot(
    scope?.keyDomainId ?? null,
    scope?.accountId ?? null,
    {
      enabled: balanceEnabled,
      autoRefresh: false,
      confidentialAuthorize: !hardware,
      retryConfidentialInBackground: retryInBackground
    }
  )
  const [hardwareTab, setHardwareTab] = useState<{ scopeKey: string; error?: string } | null>(null)
  const tabState = balanceEnabled && hardwareTab?.scopeKey === scopeKey ? hardwareTab : null
  const openingTab = Boolean(tabState && !tabState.error)

  const freshAssets =
    model?.confidential?.status === 'ready' && model.confidential.freshness === 'fresh'
      ? model.confidential.assets
      : null
  const balances = useMemo(
    () =>
      freshAssets?.map(asset => ({ tokenId: asset.tokenId, available: asset.availableRaw })) ??
      null,
    [freshAssets]
  )
  const spendableBalances = useMemo(
    () =>
      freshAssets?.map(asset => ({
        tokenId: asset.tokenId,
        available: asset.spendableRaw ?? asset.availableRaw
      })) ?? null,
    [freshAssets]
  )

  const refreshBalances = useCallback(
    async (
      authorize = !hardware || confidential.failure?.code === 'authorization_required'
    ): Promise<boolean> => {
      if (!balanceEnabled || openingTab) return false
      if (authorize && needsShieldHardwareTab(hardware)) {
        const attempt = { scopeKey }
        setHardwareTab(attempt)
        try {
          await openShieldHardwareTab(connectPath)
          setHardwareTab(current => (current === attempt ? null : current))
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Shield balance unavailable'
          setHardwareTab(current =>
            current === attempt ? { ...attempt, error: message } : current
          )
        }
        return false
      }
      setHardwareTab(null)
      return refreshShield({ authorize })
    },
    [
      balanceEnabled,
      confidential.failure?.code,
      connectPath,
      hardware,
      openingTab,
      refreshShield,
      scopeKey
    ]
  )

  const connecting = openingTab || confidential.connecting
  return {
    balances,
    spendableBalances,
    loading: balanceEnabled && (!settled || connecting || (!balances && !confidential.attempted)),
    connecting,
    needsHardwareAuthorization:
      balanceEnabled && hardware && confidential.failure?.code === 'authorization_required',
    error: connecting ? null : (tabState?.error ?? confidential.failure?.message ?? null),
    errorCode: connecting
      ? null
      : tabState?.error
        ? 'balance_unavailable'
        : (confidential.failure?.code ?? null),
    refreshBalances
  }
}
