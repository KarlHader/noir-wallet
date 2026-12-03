import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import {
  getBitcoinBalance,
  getPortfolioSnapshot,
  getZcashBalanceStatus,
  getZcashSyncStatus,
  portfolioSnapshotKey,
  readPortfolioSnapshot,
  readZcashBalance,
  readZcashBalances,
  refreshConfidentialSnapshot,
  refreshPortfolioSnapshot,
  setBitcoinBalanceAddressType,
  subscribeBitcoinBalance,
  subscribePortfolioSnapshot,
  subscribeZcashBalances,
  subscribeZcashBalanceStatus,
  subscribeZcashSyncStatus,
  type PortfolioRefreshOptions
} from '@/store/balance'

export function useZcashBalances() {
  return useSyncExternalStore(subscribeZcashBalances, readZcashBalances)
}

export function useZcashBalance(
  network: Network,
  walletId: string | null,
  accountId: string | null
) {
  const getSnapshot = useCallback(
    () => (walletId && accountId ? readZcashBalance(network, walletId, accountId) : null),
    [network, walletId, accountId]
  )
  return useSyncExternalStore(subscribeZcashBalances, getSnapshot)
}

export function useActiveZcashBalance() {
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  return useZcashBalance(network, walletId, accountId)
}

export function useZcashBalanceReadStatus(
  network: Network,
  walletId: string | null,
  accountId: string | null
) {
  const state = useSyncExternalStore(subscribeZcashBalanceStatus, getZcashBalanceStatus)
  return state.scope === `${network}:${walletId ?? ''}:${accountId ?? ''}`
    ? state.status
    : 'loading'
}

export function useZcashSyncReadStatus(
  network: Network,
  walletId: string | null,
  accountId: string | null
) {
  const state = useSyncExternalStore(subscribeZcashSyncStatus, getZcashSyncStatus)
  return state.scope === `${network}:${walletId ?? ''}:${accountId ?? ''}`
    ? state.status
    : 'loading'
}

export function useBitcoinBalanceCatalog(walletId: string | null, accountId: string | null) {
  const network = useWalletStore(state => state.currentNetwork)
  const endpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const scope = useMemo(
    () => (walletId && accountId ? { network, walletId, accountId, endpointRuntimeKey } : null),
    [network, walletId, accountId, endpointRuntimeKey]
  )
  const subscribe = useCallback(
    (listener: () => void) => (scope ? subscribeBitcoinBalance(scope, listener) : () => {}),
    [scope]
  )
  const getSnapshot = useCallback(() => (scope ? getBitcoinBalance(scope) : null), [scope])
  const catalog = useSyncExternalStore(subscribe, getSnapshot)
  const setActiveAddressType = useCallback(
    async (addressType: BitcoinSupportedAddressType) => {
      if (!scope) throw new Error('Bitcoin account selection unavailable')
      await setBitcoinBalanceAddressType(scope, addressType)
    },
    [scope]
  )
  return { catalog, setActiveAddressType }
}

export function usePortfolioSnapshot(
  walletId: string | null,
  accountId: string | null,
  options: {
    readonly enabled?: boolean
    readonly autoRefresh?: boolean
    readonly refreshConfidential?: boolean
    readonly confidentialAuthorize?: boolean
    readonly retryConfidentialInBackground?: boolean
    readonly detailAssetId?: string
  } = {}
) {
  const network = useWalletStore(state => state.currentNetwork)
  const endpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const enabled = options.enabled !== false && Boolean(walletId && accountId)
  const autoRefresh = options.autoRefresh !== false
  const refreshConfidential = options.refreshConfidential !== false
  const confidentialAuthorize = options.confidentialAuthorize
  const retryConfidentialInBackground = options.retryConfidentialInBackground
  const scope =
    enabled && walletId && accountId
      ? { network, walletId, accountId, endpointRuntimeKey, detailAssetId: options.detailAssetId }
      : null
  const key = scope ? portfolioSnapshotKey(scope) : ''
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribePortfolioSnapshot(key, listener, {
        autoRefresh,
        refreshConfidential,
        confidentialAuthorize,
        retryConfidentialInBackground
      }),
    [key, autoRefresh, refreshConfidential, confidentialAuthorize, retryConfidentialInBackground]
  )
  const getSnapshot = useCallback(() => getPortfolioSnapshot(key, scope ?? undefined), [key])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const readLatest = useCallback(() => readPortfolioSnapshot(key), [key])
  const refreshShield = useCallback(
    (options: Parameters<typeof refreshConfidentialSnapshot>[1]) =>
      refreshConfidentialSnapshot(key, options),
    [key]
  )
  const refresh = useCallback(
    (force = false, refreshOptions: Omit<PortfolioRefreshOptions, 'refreshConfidential'> = {}) =>
      refreshPortfolioSnapshot(key, force, { ...refreshOptions, refreshConfidential }),
    [key, refreshConfidential]
  )

  return { ...snapshot, scopeKey: key, refresh, refreshShield, readLatest }
}
