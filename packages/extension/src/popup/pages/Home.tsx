import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { Tabs, TabsContent } from '../components/ui/tabs'
import { PageTabsList, PageTabsTrigger } from '../components/common/PageTabs'
import { DAppConnectPrompt } from '../components/dapp/DAppConnectPrompt'
import { ConnectedDAppBar } from '../components/dapp/ConnectedDAppBar'
import { HomeDAppList } from '../components/dapp/HomeDAppList'
import { AccountSwitcher } from '../components/account/AccountSwitcher'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { addIncognitoNetworkPath } from '@/popup/services/account-network-presentation'
import { availableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { canCompleteIncognitoSetup } from '@/popup/services/incognito-card-availability'
import { HomeBalanceOverview } from '../components/portfolio/HomeBalanceOverview'
import { openModal } from '../provider/ModalManager'
import { useDAppConnection } from '../hooks/useDAppConnection'
import { useLocation, useNavigate } from '../provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { buildAccountKey, useAccountDataStore } from '@/store/account-data-store'
import { useZcashBalances, useZcashSyncReadStatus } from '@/popup/hooks/usePortfolioSnapshot'
import { getAccountDisplayName } from '@/lib/format'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { useSpeedUp } from '../hooks/useSpeedUp'
import { useResyncZcash } from '../hooks/useResyncZcash'
import { useHomeZcashTipProbe } from '../hooks/useHomeZcashTipProbe'
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover'
import { ExtensionUpdateBanner } from '../components/shell/ExtensionUpdateBanner'
import { SidebarModeToggle } from '../components/shell/SidebarModeToggle'
import { HomeAdBanner } from '../components/shell/HomeAdBanner'
import { NymIntroSheet } from '../components/shell/NymIntroSheet'
import { LegacyPoolPrivacyNotice } from '../components/zcash/LegacyPoolPrivacyNotice'
import { useLegacyPoolPrivacyNotice } from '../hooks/useLegacyPoolPrivacyNotice'
import { useNymIntroNotice } from '../hooks/useNymIntroNotice'
import { hasLegacyOrchardBalance } from '@/lib/legacy-pool-privacy-notice'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import { InlineError } from '@/popup/components/common/InlineError'
import { useHomeQuickShield } from '../components/portfolio/HomeQuickShield'
import { MultichainPortfolioPanel } from '../components/portfolio/MultichainPortfolioPanel'
import { Button } from '../components/ui/button'
import { HomeShieldProviders } from '../components/portfolio/ShieldProviderGrid'
import { resolveConfidentialDetailAssetId } from '@/core/portfolio/near-confidential-holdings'
import { useHomeZcashSyncIssue } from '../hooks/useHomeZcashSyncIssue'
import { MultichainActivityPanel } from '../components/transaction/MultichainActivityPanel'
import { EvmActivityRecovery } from '../components/evm/EvmActivityRecovery'
import { MultichainActivityDetail } from '../components/transaction/MultichainActivityDetail'
import type { ActivityItem } from '@/core/activity'
import { resolveEvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import {
  clearHomeActivityAssetFilter,
  clearHomeTransactionFocus,
  homeTabPath,
  homeAssetDomainPath,
  legacyShieldHomePath,
  resolveHomeAssetDomain,
  resolveHomeDefaultTab,
  type HomeAssetDomain
} from '../services/home-navigation'
import { summarizePortfolioFiat } from '@/core/portfolio/portfolio-fiat'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { useActiveAccountNetworks } from '../hooks/useActiveAccountNetworks'
import { useWalletAssets } from '../hooks/useWalletAssets'
import { useShieldBalances } from '../hooks/useShieldBalances'
import { useHomeScrollPosition } from '../hooks/useHomeScrollPosition'
import { getAssetDomainRaw } from '../services/asset-domains'
import { useSettingsStore } from '@/store/settings-store'
import { ZcashSyncProgress } from '../components/zcash/ZcashSyncProgress'
import { useDAppExecutionMode } from '../hooks/useDAppExecutionMode'
import { DAppExecutionModeClientError } from '../services/dapp-execution-mode-client'
import { useDialog } from '../hooks/useDialog'
import { toast } from '@/store/toast-store'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import { resolveEffectiveActiveAccountIdentity } from '../lib/effective-active-account'
import {
  getHomeAssetBreakdown,
  resolveHomeCachedTotal,
  resolveHomeAssetDomainDisplay,
  resolveHomePortfolioTotalStatus
} from '../services/home-asset-breakdown'
import { buildShieldActionPath, selectHomeActions } from '../services/shield-action-selection'
import { canSwapNativeShieldZec } from '../services/shield-swap-zec-sources'
import { resolveHomeActionAvailability } from '../services/home-action-availability'
import { prewarmInitialSwapCatalog } from '../services/swap-catalog-loading'
import {
  createSwapTokenPreferenceScope,
  resolveSharedSwapPair
} from '../services/swap-token-selection'
import { useSwapPreferences } from '@/store/swap-store'
import { isRetainedV1ZcashOnlyAccount } from '@/core/wallet/account-network-selection'
import { useTranslation } from '@/popup/i18n'
import { portfolioMessages } from '@/popup/i18n/portfolio-messages'

const evmOperationsEnabled = resolveEvmFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
).newOperationsEnabled
const canUseSharedPortfolioTotalCache = __ENABLED_CHAIN_FEATURE_FLAGS__.length > 1

export function Home() {
  const { t: navCopy } = useTranslation(portfolioMessages)
  const openResyncZcash = useResyncZcash()
  const { confirm } = useDialog()
  const navigate = useNavigate()
  const location = useLocation()
  const {
    currentDApp,
    connectedDApps,
    currentAccountAuthorized,
    canConnectCurrentAccount,
    disconnectDApp,
    connectCurrentAccount
  } = useDAppConnection()
  const { requestSpeedUp, speedUpSheet } = useSpeedUp()
  const {
    getCurrentAccount,
    getCurrentWallet,
    currentNetwork,
    currentWalletId,
    currentAccountId,
    accountDisplayNames
  } = useWalletStore()
  const portfolioValues = useAccountDataStore(state => state.portfolioValues)
  const setPortfolioValueFor = useAccountDataStore(state => state.setPortfolioValueFor)
  const balances = useZcashBalances()
  const [syncActionScope, setSyncActionScope] = useState<string | null>(null)
  const [focusTransactionId, setFocusTransactionId] = useState<string | null>(() =>
    new URLSearchParams(location.search).get('transactionId')
  )
  useEffect(() => {
    const shieldPath = legacyShieldHomePath(location.search)
    if (shieldPath) navigate.replace(shieldPath)
  }, [location.search, navigate])
  useEffect(() => {
    const transactionId = new URLSearchParams(location.search).get('transactionId')
    if (legacyShieldHomePath(location.search)) return
    if (transactionId) setFocusTransactionId(transactionId)
    const cleanPath = clearHomeTransactionFocus(location.search)
    if (cleanPath !== null) navigate.replace(cleanPath)
  }, [location.search, navigate])
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const setBalancesHidden = useSettingsStore(state => state.setBalancesHidden)
  const {
    activeAccount: storageV2Account,
    catalog: accountCatalog,
    publicCatalog: publicAccountCatalog,
    loading: accountNetworksLoading,
    error: accountNetworksError,
    contextChanging: accountContextChanging,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()

  const currentAccount = getCurrentAccount()
  const currentWallet = getCurrentWallet()
  const showV1NetworkGuide = isRetainedV1ZcashOnlyAccount(
    currentWallet,
    currentAccount,
    currentNetwork
  )
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: storageV2Account
  })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const { isSyncing, syncProgress, currentHeight, latestHeight, etaMs, syncReason } =
    useAccountDataStore(state => state.getWalletSyncState(currentNetwork, effectiveWalletId ?? ''))
  const syncReadStatus = useZcashSyncReadStatus(
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId
  )
  const swapSelections = useSwapPreferences(state => state.tokenSelections)
  const swapEnabledChains = storageV2Account?.networks.map(network => network.chain)
  const swapEnabledChainKey = swapEnabledChains?.map(chain => chain.id).join('|')
  useEffect(() => {
    if (
      !effectiveWalletId ||
      !effectiveAccountId ||
      !swapEnabledChains?.length ||
      !useSwapPreferences.persist.hasHydrated()
    )
      return
    const scope = createSwapTokenPreferenceScope(
      effectiveWalletId,
      effectiveAccountId,
      currentNetwork
    )
    const selection = resolveSharedSwapPair(
      scope ? swapSelections[scope] : undefined,
      swapEnabledChains
    )
    let active = true
    const warm = () => {
      if (active)
        void prewarmInitialSwapCatalog({
          enabledChains: swapEnabledChains,
          savedSourceAssetId: selection.tokenInId,
          savedDestinationAssetId: selection.tokenOutId
        })
    }
    const idleId = window.requestIdleCallback?.(warm, { timeout: 1500 })
    const timeoutId = idleId === undefined ? window.setTimeout(warm, 250) : undefined
    return () => {
      active = false
      if (idleId !== undefined) window.cancelIdleCallback(idleId)
      if (timeoutId !== undefined) window.clearTimeout(timeoutId)
    }
  }, [effectiveWalletId, effectiveAccountId, currentNetwork, swapEnabledChainKey, swapSelections])
  const {
    model: portfolioSnapshot,
    status: portfolioSnapshotStatus,
    settled: portfolioSettled,
    initialChainBalancesPending,
    refresh: refreshWalletAssets,
    prices: assetPrices
  } = useWalletAssets(effectiveWalletId, effectiveAccountId)
  const refreshPortfolio = useCallback(
    async (forceDiscovery = false) => {
      await refreshWalletAssets(forceDiscovery, { forceDiscovery })
    },
    [refreshWalletAssets]
  )
  const assetPriceStatus = !assetPrices
    ? 'loading'
    : assetPrices.status === 'error'
      ? 'error'
      : 'ready'
  const accountResolving = !storageV2Account && (accountNetworksLoading || accountContextChanging)
  const scopedPortfolio = isPortfolioModelForScope(
    portfolioSnapshot,
    effectiveWalletId,
    effectiveAccountId
  )
    ? portfolioSnapshot
    : null
  const hasCachedBalances =
    scopedPortfolio?.chains.some(chain => chain.status === 'ready' || chain.assets.length > 0) ||
    scopedPortfolio?.confidential?.status === 'ready' ||
    Boolean(scopedPortfolio?.confidential?.assets.length)
  const portfolioLoading = !hasCachedBalances && (accountResolving || initialChainBalancesPending)
  const multichainPortfolio = portfolioLoading ? null : scopedPortfolio
  const portfolioLoadStatus = portfolioLoading ? 'loading' : portfolioSnapshotStatus
  const supportsEvmDAppExecutionMode =
    storageV2Account?.networks.some(network => network.chain.family === 'evm') ??
    Boolean(evmOperationsEnabled && currentAccount)
  const dappExecutionMode = useDAppExecutionMode(
    Boolean(supportsEvmDAppExecutionMode && effectiveWalletId && effectiveAccountId),
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork
  )
  const connectedDApp = currentDApp && !('disconnectedBySite' in currentDApp) ? currentDApp : null
  const currentDAppUsesEvm = Boolean(
    connectedDApp?.evmAuthorization ||
    connectedDApp?.chainAuthorizations?.some(grant => grant.chainId.startsWith('eip155:'))
  )
  const [pendingModeChange, setPendingModeChange] = useState<{
    scopeKey: string
    mode: DAppExecutionMode | null
  } | null>(null)
  const requestedMode = useRef<DAppExecutionMode | null>(null)
  const modeChangeRunning = useRef(false)
  const modeChangeRunId = useRef(0)
  const modeScopeKey = JSON.stringify([currentNetwork, effectiveWalletId, effectiveAccountId])
  const activeModeChange = pendingModeChange?.scopeKey === modeScopeKey ? pendingModeChange : null
  const modeSwitchPending = activeModeChange !== null
  const latestModeScopeKey = useRef(modeScopeKey)
  latestModeScopeKey.current = modeScopeKey
  useEffect(() => {
    modeChangeRunId.current += 1
    modeChangeRunning.current = false
    requestedMode.current = null
    setPendingModeChange(null)
    return () => {
      modeChangeRunId.current += 1
    }
  }, [modeScopeKey])
  const accountDisplayName =
    storageV2Account?.accountDisplayName ??
    (currentAccount && currentWalletId
      ? getAccountDisplayName(
          currentWalletId,
          currentAccount.id,
          currentAccount.name,
          accountDisplayNames
        )
      : 'Account 1')
  const supportsZcash =
    storageV2Account?.networks.some(network => network.chain.family === 'zcash') ??
    Boolean(currentAccount)
  useHomeZcashTipProbe(
    storageV2Account?.active &&
      supportsZcash &&
      effectiveWalletId &&
      effectiveAccountId &&
      !accountContextChanging
      ? modeScopeKey
      : null
  )
  const moveAndSwapActions = resolveHomeActionAvailability({
    account: storageV2Account ?? null,
    mainnet: currentNetwork === 'mainnet',
    evmOperationsEnabled,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
  })
  const activeTab = resolveHomeDefaultTab(location.search)
  const hardwareWallet =
    storageV2Account?.walletSource.kind === 'hardware' ||
    isZcashHardwareKeySource(currentWallet?.keySource)
  const modeActionsReady =
    !accountContextChanging &&
    (hardwareWallet || !supportsEvmDAppExecutionMode || dappExecutionMode.ready)
  const modeSelectionDisabled = accountContextChanging || (!modeActionsReady && !modeSwitchPending)
  const privateDAppMode = !hardwareWallet && dappExecutionMode.state?.mode === 'private'
  const { region: homeScrollRegion, nextPosition: nextHomeScrollPosition } = useHomeScrollPosition(
    location.key,
    modeScopeKey
  )
  const homeTabs = useRef<HTMLDivElement>(null)
  const enabledIncognito = useSettingsStore(state => state.incognitoCardScopes[modeScopeKey])
  const enableIncognitoCard = useSettingsStore(state => state.enableIncognitoCard)
  const canCompleteIncognito = canCompleteIncognitoSetup(storageV2Account)
  const hasEvmNetwork = storageV2Account?.networks.some(network => network.chain.family === 'evm')
  const needsIncognitoNetwork =
    storageV2Account?.walletSource.kind === 'software' &&
    !hasEvmNetwork &&
    availableSoftwareAccountFamilies().includes('evm')
  // Adding an EVM network stays ahead of the setup dialog for mnemonic wallets.
  const incognitoReady = canCompleteIncognito && !needsIncognitoNetwork
  const incognitoSetup = useIncognitoSetup(
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    incognitoReady && !accountContextChanging
  )
  const existingIncognito = incognitoSetup.status === 'complete'
  const incognitoEnabled =
    !accountContextChanging && incognitoReady && (enabledIncognito || existingIncognito)
  const requestedAssetDomain = resolveHomeAssetDomain(location.search)
  const assetDomain =
    requestedAssetDomain === 'private' && !incognitoEnabled ? 'public' : requestedAssetDomain
  const walletMode = assetDomain === 'private' ? 'private' : 'public'
  const isShieldView = assetDomain === 'shield'
  useEffect(() => {
    if (existingIncognito && effectiveWalletId && effectiveAccountId && !accountContextChanging) {
      enableIncognitoCard(modeScopeKey)
    }
  }, [
    existingIncognito,
    effectiveWalletId,
    effectiveAccountId,
    accountContextChanging,
    enableIncognitoCard,
    modeScopeKey
  ])
  const selectAssetDomain = (domain: HomeAssetDomain) => {
    if (domain === assetDomain) return
    setFocusTransactionId(null)
    navigate.replace(homeAssetDomainPath(location.search, domain))
  }
  const homeActions = selectHomeActions(storageV2Account, currentNetwork)
  const shieldBalanceScope =
    !accountContextChanging &&
    effectiveWalletId &&
    effectiveAccountId &&
    storageV2Account?.walletId === effectiveWalletId &&
    storageV2Account.accountId === effectiveAccountId
      ? { network: currentNetwork, keyDomainId: effectiveWalletId, accountId: effectiveAccountId }
      : null
  const shieldBalances = useShieldBalances({
    active: isShieldView && shieldBalanceScope !== null,
    enabled: homeActions.canManageNear,
    scope: shieldBalanceScope,
    hardware: hardwareWallet,
    authorizationPath: '/shield-provider?provider=near-confidential',
    retryInBackground: true
  })
  const showShieldBalanceLoading = shieldBalances.balances === null && shieldBalances.loading
  const showNearConfidentialSetup =
    hardwareWallet &&
    shieldBalances.balances === null &&
    !shieldBalances.loading &&
    shieldBalances.errorCode === 'authorization_required'
  const accountActionsReady = shieldBalanceScope !== null
  const canSwapShield = homeActions.providersFor('swap').length > 0
  const nativeZecSwapContext = {
    account: storageV2Account,
    network: currentNetwork,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    keySource: currentWallet?.keySource
  }
  const canSwapNativeZec = canSwapNativeShieldZec(nativeZecSwapContext)
  const shieldSendProviders = homeActions.providersFor('send')
  const shieldReceiveProviders = homeActions.providersFor('receive')
  const openSend = () => {
    const useShield = isShieldView || homeActions.sendFromNativeShield
    const useNative =
      !isShieldView ||
      (shieldSendProviders.length === 1 && shieldSendProviders[0] === 'zcash-shield')
    const sendPath = useShield
      ? buildShieldActionPath('send', {
          account: effectiveAccount,
          provider: useNative ? 'zcash-shield' : undefined
        })
      : '/send?mode=public'
    navigate.navigate(sendPath, {
      state: {
        walletId: effectiveWalletId,
        accountId: effectiveAccountId
      }
    })
  }
  const openSwap = () => {
    const account =
      effectiveWalletId && effectiveAccountId
        ? { walletId: effectiveWalletId, accountId: effectiveAccountId }
        : null
    if (isShieldView) {
      navigate.navigate(
        buildShieldActionPath('swap', {
          account,
          provider: !canSwapShield && canSwapNativeZec ? 'zcash-shield' : undefined
        })
      )
      return
    }
    const query = new URLSearchParams()
    if (effectiveWalletId && effectiveAccountId) {
      query.set('sourceWalletId', effectiveWalletId)
      query.set('sourceAccountId', effectiveAccountId)
    }
    query.set('balanceDomain', assetDomain)
    navigate.navigate(`/swap?${query.toString()}`)
  }
  const activityFilterAssetId = new URLSearchParams(location.search).get('assetId') || null
  const activityFilterAsset = activityFilterAssetId
    ? multichainPortfolio?.assets.find(asset => asset.asset.id === activityFilterAssetId)
    : undefined
  const activityFilterLabel = activityFilterAsset?.metadata.symbol ?? 'Asset'
  const previousActivityScope = useRef<string | null>(null)
  useEffect(() => {
    if (!effectiveWalletId || !effectiveAccountId) return
    const previousScope = previousActivityScope.current
    previousActivityScope.current = modeScopeKey
    if (previousScope && previousScope !== modeScopeKey && activityFilterAssetId) {
      navigate.replace(clearHomeActivityAssetFilter(location.search))
    }
  }, [
    activityFilterAssetId,
    effectiveWalletId,
    effectiveAccountId,
    modeScopeKey,
    location.search,
    navigate
  ])
  const network = currentNetwork
  const isTestnet = network === 'testnet'
  const hasLegacyPoolBalance = hasLegacyOrchardBalance(
    currentWallet?.accounts.map(account =>
      currentWalletId
        ? balances.get(buildAccountKey(currentNetwork, currentWalletId, account.id))
        : null
    ) ?? []
  )
  const legacyPoolPrivacyNotice = useLegacyPoolPrivacyNotice(hasLegacyPoolBalance)
  const nymIntroNotice = useNymIntroNotice(Boolean(currentWallet), legacyPoolPrivacyNotice.isOpen)

  const multichainFiat = useMemo(
    () => summarizePortfolioFiat(multichainPortfolio, assetPrices),
    [multichainPortfolio, assetPrices]
  )
  const multichainTotalUsd = multichainFiat.totalUsd
  const portfolioTotalStatus = resolveHomePortfolioTotalStatus(
    multichainPortfolio,
    portfolioLoadStatus,
    assetPriceStatus,
    effectiveWalletId,
    effectiveAccountId,
    multichainFiat
  )
  const assetBreakdown = getHomeAssetBreakdown({
    livePortfolioTotal: portfolioTotalStatus === 'ready' || portfolioTotalStatus === 'partial',
    portfolio: multichainPortfolio,
    prices: assetPrices
  })

  useEffect(() => {
    if (
      !canUseSharedPortfolioTotalCache ||
      !effectiveWalletId ||
      !effectiveAccountId ||
      !multichainPortfolio ||
      multichainPortfolio.scope.keyDomainId !== effectiveWalletId ||
      multichainPortfolio.scope.accountId !== effectiveAccountId ||
      multichainPortfolio.status === 'loading' ||
      multichainPortfolio.status === 'error' ||
      !assetPrices ||
      assetPriceStatus === 'loading'
    ) {
      return
    }

    setPortfolioValueFor(network, effectiveWalletId, effectiveAccountId, {
      valuationBasis: 'wallet-assets-v2',
      totalUsd: multichainTotalUsd,
      updatedAt: Date.now(),
      complete:
        multichainPortfolio.status === 'ready' &&
        assetPriceStatus === 'ready' &&
        multichainFiat.missingAssetCount === 0 &&
        multichainFiat.staleAssetCount === 0
    })
  }, [
    assetPriceStatus,
    assetPrices,
    effectiveAccountId,
    effectiveWalletId,
    multichainFiat.missingAssetCount,
    multichainFiat.staleAssetCount,
    multichainPortfolio,
    multichainTotalUsd,
    network,
    setPortfolioValueFor
  ])

  const balanceDisplay = resolveHomeAssetDomainDisplay({
    portfolio: multichainPortfolio,
    walletId: effectiveWalletId,
    accountId: effectiveAccountId,
    loadStatus: portfolioLoadStatus,
    settled: portfolioSettled,
    priceStatus: assetPriceStatus,
    totalStatus: portfolioTotalStatus,
    fiat: multichainFiat,
    breakdown: assetBreakdown,
    cachedTotalUsd: canUseSharedPortfolioTotalCache
      ? resolveHomeCachedTotal(
          portfolioValues,
          network,
          effectiveWalletId,
          effectiveAccountId,
          undefined
        )
      : null
  })

  const handleMultichainActivityClick = async (item: ActivityItem) => {
    setFocusTransactionId(null)
    await openModal({
      showCloseButton: true,
      body: (resolve: (value: unknown) => void, close: () => void) => (
        <MultichainActivityDetail
          item={item}
          network={network}
          portfolio={multichainPortfolio}
          accountNetworks={storageV2Account?.networks}
          perspective={{ viewedDomain: assetDomain }}
          onSpeedUp={requestSpeedUp}
          onClose={() => {
            close()
            resolve(undefined)
          }}
          onContinueSwap={transactionId =>
            navigate.navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
          }
        />
      )
    })
  }

  const handleDAppClick = async () => {
    if (!modeActionsReady || modeSwitchPending) return
    navigate.navigate(`/dapp-connections?mode=${privateDAppMode ? 'private' : 'public'}`)
  }

  const handleDAppExecutionModeChange = (mode: DAppExecutionMode) => {
    if (modeSelectionDisabled) return
    const current = dappExecutionMode.state
    if (!current) return
    if (mode === 'private' && !current.privateAvailable) {
      toast.error('Incognito mode is unavailable for this account')
      return
    }
    requestedMode.current = mode
    if (modeChangeRunning.current) {
      setPendingModeChange({ scopeKey: modeScopeKey, mode })
      return
    }
    if (current.mode === mode) return
    modeChangeRunning.current = true
    const runId = ++modeChangeRunId.current
    setPendingModeChange({
      scopeKey: modeScopeKey,
      mode: mode === 'private' && !current.privateSetupCompleted ? null : mode
    })
    void (async () => {
      let committed = current
      while (requestedMode.current && requestedMode.current !== committed.mode) {
        const target = requestedMode.current
        const confirmPrivateSetup = target === 'private' && !committed.privateSetupCompleted
        if (confirmPrivateSetup) {
          const accepted = await confirm({
            title: 'Enable Incognito DApp address?',
            message: 'Connected sites will use your Incognito address for this account.',
            confirmText: 'Enable'
          })
          if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
            return
          if (!accepted) break
          if (requestedMode.current !== target) continue
          setPendingModeChange({ scopeKey: modeScopeKey, mode: target })
        }
        let next
        let confirmAffectedOperations = false
        while (true) {
          try {
            next = await dappExecutionMode.setMode(target, {
              confirmPrivateSetup,
              confirmAffectedOperations
            })
            break
          } catch (error) {
            if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
              return
            if (requestedMode.current !== target) break
            if (
              !(error instanceof DAppExecutionModeClientError) ||
              error.code !== 'affected-operations-confirmation-required' ||
              confirmAffectedOperations ||
              !error.impact
            )
              throw error
            const count = error.impact.pendingApprovalCount
            const accepted = await confirm({
              title: 'Change DApp address?',
              message: `${count} pending dApp ${count === 1 ? 'request' : 'requests'} will be cancelled.`,
              confirmText: 'Change address'
            })
            if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey)
              return
            if (!accepted || requestedMode.current !== target) break
            confirmAffectedOperations = true
          }
        }
        if (!next) {
          if (requestedMode.current !== target) continue
          break
        }
        if (runId !== modeChangeRunId.current || latestModeScopeKey.current !== modeScopeKey) return
        if (next.mode === committed.mode) {
          if (requestedMode.current === committed.mode) break
          throw new Error('Mode change was not applied')
        }
        committed = next
      }
    })()
      .catch(error => {
        if (runId === modeChangeRunId.current && latestModeScopeKey.current === modeScopeKey) {
          toast.error(error instanceof Error ? error.message : 'Unable to change dApp account mode')
        }
      })
      .finally(() => {
        if (runId === modeChangeRunId.current && latestModeScopeKey.current === modeScopeKey) {
          requestedMode.current = null
          modeChangeRunning.current = false
          setPendingModeChange(null)
        }
      })
  }

  const showZcashSyncStatus =
    supportsZcash &&
    walletMode === 'public' &&
    !accountContextChanging &&
    syncReadStatus === 'available'
  const showInlineSyncProgress = showZcashSyncStatus && isSyncing
  const syncIssue = useHomeZcashSyncIssue(
    showZcashSyncStatus && !isSyncing ? modeScopeKey : null,
    syncReason
  )
  const syncActionPending = syncActionScope === modeScopeKey
  const quickShield = useHomeQuickShield({
    active: !accountContextChanging,
    activeAccount: storageV2Account,
    walletId: effectiveWalletId,
    accountId: effectiveAccountId,
    domain: assetDomain,
    model: multichainPortfolio,
    prices: assetPrices,
    balancesHidden
  })
  const shieldPortfolioEmpty =
    !accountContextChanging &&
    !initialChainBalancesPending &&
    portfolioSettled &&
    !balanceDisplay.loading.shield &&
    multichainPortfolio !== null &&
    multichainPortfolio.assets.every(asset => getAssetDomainRaw(asset, 'shield') === '0') &&
    !multichainPortfolio.confidential?.assets.some(asset => BigInt(asset.availableRaw) > 0n)
  const showShieldIntro =
    isShieldView &&
    shieldPortfolioEmpty &&
    (showNearConfidentialSetup ||
      (quickShield.eligible && !showShieldBalanceLoading && !shieldBalances.errorCode))
  const showProviders = isShieldView
  const dappModeControl =
    !hardwareWallet && supportsEvmDAppExecutionMode
      ? {
          busy: !modeActionsReady || dappExecutionMode.updating || modeSwitchPending,
          incognitoAvailable: dappExecutionMode.state?.privateAvailable === true,
          onChange: handleDAppExecutionModeChange
        }
      : undefined
  const darkDAppBar = assetDomain !== 'public'

  const retryZcashSync = async () => {
    if (syncActionPending || latestModeScopeKey.current !== modeScopeKey) return
    setSyncActionScope(modeScopeKey)
    try {
      const response = await chrome.runtime.sendMessage({ type: 'BACKGROUND_SYNC' })
      if (response?.success !== true) throw new Error('Unable to retry Zcash sync')
    } catch {
      if (latestModeScopeKey.current === modeScopeKey) toast.error('Unable to retry Zcash sync')
    } finally {
      setSyncActionScope(scope => (scope === modeScopeKey ? null : scope))
    }
  }

  const handleSyncIssueAction = async () => {
    if (syncActionPending || latestModeScopeKey.current !== modeScopeKey) return
    if (syncIssue?.action === 'retry') {
      void retryZcashSync()
    } else if (syncIssue?.action === 'restore' && currentWalletId && currentAccountId) {
      setSyncActionScope(modeScopeKey)
      try {
        await openResyncZcash(
          currentWalletId,
          currentAccountId,
          currentAccount?.birthdayHeight || 0,
          {
            recovery: true
          }
        )
      } catch {
        if (latestModeScopeKey.current === modeScopeKey)
          toast.error('Unable to open Zcash recovery')
      } finally {
        setSyncActionScope(scope => (scope === modeScopeKey ? null : scope))
      }
    }
  }

  return (
    <div className="page-container min-h-0 overflow-hidden" data-home-domain={assetDomain}>
      <LegacyPoolPrivacyNotice
        open={legacyPoolPrivacyNotice.isOpen}
        onDismiss={legacyPoolPrivacyNotice.dismiss}
      />
      <NymIntroSheet
        open={nymIntroNotice.isOpen}
        onDismiss={nymIntroNotice.dismiss}
        onSetNow={() => {
          nymIntroNotice.dismiss()
          navigate.navigate('/security-privacy')
        }}
      />
      <header className="home-wallet-header flex h-14 shrink-0 items-center justify-between gap-3 px-4">
        <AccountSwitcher
          accountName={accountDisplayName}
          accountIdentity={effectiveAccount}
          accountCatalog={accountCatalog}
          publicAccountCatalog={publicAccountCatalog}
          accountCatalogError={accountNetworksError}
          defaultEvmMode={walletMode}
          className="min-w-0"
        />
        <div data-testid="home-header-actions" className="flex items-center justify-end">
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={navCopy('openMenu')}
                title={navCopy('menu')}
                className="wallet-interactive flex size-7 items-center justify-center rounded-md hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
              >
                <Icon icon="lucide:menu" width={21} height={21} />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" sideOffset={8} className="w-48 border-white/10 p-1">
              <SidebarModeToggle compact />
              {(
                [
                  ['accounts', 'lucide:wallet', '/account-list'],
                  ['dappConnections', 'lucide:plug', '/dapp-connections'],
                  ['settings', 'lucide:settings', '/settings']
                ] as const
              ).map(([label, icon, path]) => (
                <button
                  key={path}
                  type="button"
                  onClick={() =>
                    path === '/dapp-connections' ? void handleDAppClick() : navigate.navigate(path)
                  }
                  disabled={
                    path === '/dapp-connections' && (!modeActionsReady || modeSwitchPending)
                  }
                  className="wallet-interactive flex h-10 w-full items-center gap-3 rounded-md px-3 text-left text-sm hover:bg-white/5 active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Icon icon={icon} width={16} height={16} />
                  {navCopy(label)}
                </button>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </header>

      <div
        ref={homeScrollRegion}
        data-testid="home-scroll-container"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-pt-10 [container-type:size]"
      >
        <div className="home-balance-header shrink-0 overflow-hidden rounded-b-[20px]">
          <HomeBalanceOverview
            key={modeScopeKey}
            domain={assetDomain}
            display={balanceDisplay}
            showIncognito={incognitoReady || needsIncognitoNetwork}
            hidden={balancesHidden}
            incognitoEnabled={incognitoEnabled}
            onAddIncognitoNetwork={
              needsIncognitoNetwork && effectiveWalletId && effectiveAccountId
                ? () =>
                    navigate.navigate(
                      addIncognitoNetworkPath(effectiveWalletId, effectiveAccountId)
                    )
                : undefined
            }
            onEnableIncognito={
              incognitoSetup.status === 'available' ? incognitoSetup.complete : undefined
            }
            modeSelectionDisabled={
              accountContextChanging || !effectiveAccountId || !effectiveWalletId
            }
            quickShieldLabel={
              !shieldPortfolioEmpty && quickShield.eligible
                ? (quickShield.label ?? 'Assets')
                : undefined
            }
            onQuickShield={quickShield.onOpen}
            shieldEmpty={shieldPortfolioEmpty}
            onExploreShieldProviders={() =>
              navigate.replace(homeTabPath(location.search, 'providers'))
            }
            onToggleHidden={() => setBalancesHidden(!balancesHidden)}
            onSelect={selectAssetDomain}
          />
        </div>

        <ExtensionUpdateBanner />

        <div
          data-testid="home-mode-content"
          data-wallet-palette={assetDomain === 'public' ? 'public' : undefined}
          className="home-mode-content flex min-h-0 flex-1 flex-col bg-background pt-5 text-foreground"
        >
          {accountNetworksError && !accountResolving && !storageV2Account && (
            <InlineError
              className="mb-4 px-5"
              message={
                assetDomain === 'public'
                  ? navCopy('loadAddressesFailed')
                  : 'Unable to load account addresses'
              }
              retryLabel={assetDomain === 'public' ? navCopy('retry') : 'Retry'}
              retrying={accountNetworksLoading}
              onRetry={() => void refreshAccountNetworks()}
            />
          )}

          <div
            data-testid="home-actions"
            data-wallet-action-domain={assetDomain}
            className={`wallet-action-row mb-6 grid auto-cols-fr grid-flow-col items-start gap-2 ${assetDomain === 'private' ? 'px-3' : 'px-2'}`}
          >
            {assetDomain === 'private' ? (
              <>
                <WalletActionButton
                  icon={<WalletActionIcon action="deposit" />}
                  label="Deposit"
                  disabled={!accountActionsReady || !moveAndSwapActions.canDepositWithdraw}
                  onClick={() =>
                    navigate.navigate(
                      '/transfer?intent=deposit&mode=private&from=public&to=private'
                    )
                  }
                />
                <WalletActionButton
                  icon={<WalletActionIcon action="withdraw" />}
                  label="Withdraw"
                  disabled={!accountActionsReady || !moveAndSwapActions.canDepositWithdraw}
                  onClick={() =>
                    navigate.navigate(
                      '/transfer?intent=withdraw&mode=private&from=private&to=public'
                    )
                  }
                />
              </>
            ) : (
              <>
                <WalletActionButton
                  icon={<WalletActionIcon action="send" shielded={isShieldView} />}
                  label="Send"
                  disabled={
                    !accountActionsReady ||
                    (isShieldView
                      ? shieldSendProviders.length === 0
                      : !homeActions.canSendPublic && !homeActions.sendFromNativeShield)
                  }
                  onClick={openSend}
                />
                <WalletActionButton
                  icon={<WalletActionIcon action="receive" shielded={isShieldView} />}
                  label="Receive"
                  disabled={
                    !accountActionsReady ||
                    (isShieldView
                      ? shieldReceiveProviders.length === 0
                      : !homeActions.canReceivePublic)
                  }
                  onClick={() =>
                    navigate.navigate(
                      isShieldView
                        ? buildShieldActionPath('receive', {
                            account: effectiveAccount,
                            provider:
                              shieldReceiveProviders.length === 1 &&
                              shieldReceiveProviders[0] === 'zcash-shield'
                                ? 'zcash-shield'
                                : undefined
                          })
                        : '/receive'
                    )
                  }
                />
              </>
            )}
            {assetDomain !== 'private' && (
              <WalletActionButton
                icon={<WalletActionIcon action="shield" />}
                label="Shield"
                disabled={!accountActionsReady || !homeActions.canShield}
                onClick={() => navigate.navigate('/shield')}
              />
            )}
            {isShieldView && (
              <WalletActionButton
                icon={<WalletActionIcon action="unshield" />}
                label="Unshield"
                disabled={!accountActionsReady || !homeActions.canUnshield}
                onClick={() => navigate.navigate('/unshield')}
              />
            )}
            <WalletActionButton
              icon={<WalletActionIcon action="swap" />}
              label="Swap"
              disabled={
                isTestnet ||
                !accountActionsReady ||
                (assetDomain === 'public' &&
                  (!homeActions.canSendPublic || !moveAndSwapActions.canSwapPublic)) ||
                (assetDomain === 'private' && !moveAndSwapActions.canSwapPrivate) ||
                (isShieldView && !canSwapShield && !canSwapNativeZec)
              }
              onClick={openSwap}
            />
          </div>

          <HomeAdBanner />

          {/* Tabs */}
          <Tabs
            ref={homeTabs}
            value={activeTab}
            onValueChange={value => {
              if (
                value === 'assets' ||
                value === 'dapp' ||
                value === 'providers' ||
                value === 'activity'
              ) {
                if (value !== 'activity') setFocusTransactionId(null)
                const path = homeTabPath(location.search, value)
                if (path === `${location.pathname}${location.search}`) return
                const scrollRegion = homeScrollRegion.current
                const tabs = homeTabs.current
                if (scrollRegion && tabs) {
                  const distanceToTabs =
                    tabs.getBoundingClientRect().top - scrollRegion.getBoundingClientRect().top
                  nextHomeScrollPosition.current =
                    scrollRegion.scrollTop + Math.min(0, distanceToTabs)
                }
                navigate.replace(path)
              }
            }}
            className="relative min-h-[100cqh] w-full flex-1 gap-0"
          >
            <div className="home-portfolio-tabs sticky top-0 z-10 flex h-10 shrink-0 items-center gap-3 bg-background px-[17px]">
              <PageTabsList className="h-full flex-1 gap-9">
                <PageTabsTrigger value="assets">
                  {assetDomain === 'public' ? navCopy('tokens') : 'Tokens'}
                </PageTabsTrigger>
                <PageTabsTrigger value={showProviders ? 'providers' : 'dapp'}>
                  {showProviders ? 'Providers' : 'DApps'}
                </PageTabsTrigger>
                <PageTabsTrigger value="activity">
                  {assetDomain === 'public' ? navCopy('activity') : 'Activity'}
                </PageTabsTrigger>
              </PageTabsList>
              {showInlineSyncProgress && (
                <ZcashSyncProgress
                  className="shrink-0"
                  syncProgress={syncProgress}
                  currentHeight={currentHeight}
                  latestHeight={latestHeight}
                  etaMs={etaMs}
                />
              )}
            </div>
            <div className="flex flex-1 flex-col">
              {syncIssue && activeTab !== 'dapp' && (
                <div
                  className={
                    syncIssue.description
                      ? 'mx-5 mt-2 mb-3 rounded-xl border border-danger/20 bg-danger/5 px-3 py-2'
                      : 'px-5 py-1'
                  }
                >
                  <div className="flex min-h-7 flex-wrap items-center justify-end gap-2">
                    <span
                      role="status"
                      className={`flex min-w-0 items-center gap-1 text-xs ${syncIssue.description ? 'mr-auto' : ''} ${syncIssue.tone === 'warning' ? 'text-warning' : 'text-danger'}`}
                    >
                      <Icon icon={syncIssue.icon} width={13} height={13} className="shrink-0" />
                      {syncIssue.label}
                    </span>
                    {(syncIssue.action === 'retry' ||
                      Boolean(currentWalletId && currentAccountId)) && (
                      <button
                        type="button"
                        onClick={handleSyncIssueAction}
                        disabled={syncActionPending}
                        className="wallet-interactive shrink-0 rounded-sm px-2 py-1 text-xs font-medium text-primary enabled:hover:bg-primary/10 enabled:active:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-50"
                      >
                        {syncIssue.action === 'restore'
                          ? 'Restore'
                          : syncActionPending
                            ? 'Retrying...'
                            : 'Retry'}
                      </button>
                    )}
                  </div>
                  {syncIssue.description && (
                    <p className="mt-1 text-xs leading-4 text-muted">{syncIssue.description}</p>
                  )}
                </div>
              )}
              {showProviders ? (
                <TabsContent value="providers" className="mt-0">
                  {activeTab === 'providers' && (
                    <HomeShieldProviders
                      network={currentNetwork}
                      account={storageV2Account}
                      model={multichainPortfolio}
                      status={portfolioLoadStatus}
                      refresh={refreshPortfolio}
                      prices={assetPrices}
                      pricesLoading={assetPriceStatus === 'loading'}
                      balancesHidden={balancesHidden}
                      loadingShieldBalances={showShieldBalanceLoading}
                    />
                  )}
                </TabsContent>
              ) : (
                <TabsContent value="dapp" className="mt-0">
                  <HomeDAppList account={effectiveAccount} connections={connectedDApps} />
                </TabsContent>
              )}
              <TabsContent
                value="assets"
                className="mt-0 flex flex-col data-[state=inactive]:hidden"
              >
                {showShieldIntro ? (
                  <section className="mx-4 mt-12 rounded-lg bg-wallet-surface px-4 py-6 text-center">
                    <p className="text-base font-medium">
                      {showNearConfidentialSetup
                        ? 'Set up NEAR Confidential'
                        : quickShield.label
                          ? `${quickShield.label} available to shield`
                          : 'Assets available to shield'}
                    </p>
                    <p className="mt-1 text-sm text-wallet-secondary">
                      {showNearConfidentialSetup
                        ? 'Confirm on your hardware wallet.'
                        : 'Move eligible tokens from Public to Shield.'}
                    </p>
                    <Button
                      size="wallet"
                      className="mt-4 h-10 gap-1 px-7"
                      aria-haspopup={showNearConfidentialSetup ? undefined : 'dialog'}
                      onClick={event => {
                        if (showNearConfidentialSetup) void shieldBalances.refreshBalances(true)
                        else quickShield.onOpen(event.currentTarget)
                      }}
                    >
                      {showNearConfidentialSetup ? 'Continue' : 'Shield tokens now'}
                      <Icon icon="lucide:arrow-right" width={14} aria-hidden="true" />
                    </Button>
                  </section>
                ) : !multichainPortfolio && portfolioLoadStatus === 'error' ? (
                  <InlineError
                    className="mx-5 my-3"
                    message={
                      assetDomain === 'public'
                        ? navCopy('loadPortfolioFailed')
                        : 'Unable to load portfolio'
                    }
                    retryLabel={assetDomain === 'public' ? navCopy('retry') : 'Retry'}
                    onRetry={() => void refreshPortfolio(true)}
                  />
                ) : (
                  <MultichainPortfolioPanel
                    domain={assetDomain}
                    activeAccount={storageV2Account}
                    walletId={effectiveWalletId}
                    accountId={effectiveAccountId}
                    model={multichainPortfolio}
                    status={portfolioLoadStatus}
                    prices={assetPrices}
                    priceStatus={assetPriceStatus}
                    balancesHidden={balancesHidden}
                    onShieldForAsset={quickShield.onShieldForAsset}
                    onRefresh={refreshPortfolio}
                    onSelectAsset={assetId => {
                      navigate.navigate(
                        `/asset-detail?assetId=${encodeURIComponent(assetId)}&domain=${assetDomain}&mode=${walletMode}`
                      )
                    }}
                    onSelectConfidentialAsset={tokenId => {
                      const assetId = resolveConfidentialDetailAssetId(multichainPortfolio, tokenId)
                      navigate.navigate(
                        assetId
                          ? `/asset-detail?assetId=${encodeURIComponent(assetId)}&domain=shield&mode=${walletMode}`
                          : `/shield-provider?provider=near-confidential&assetId=${encodeURIComponent(tokenId)}`
                      )
                    }}
                    onManageTokens={() => navigate.navigate('/manage-tokens')}
                  />
                )}
                {showV1NetworkGuide && currentWalletId && currentAccountId && (
                  <div className="mt-auto pt-5">
                    <button
                      type="button"
                      onClick={() =>
                        navigate.navigate(
                          `/account-networks?walletId=${encodeURIComponent(currentWalletId)}&accountId=${encodeURIComponent(currentAccountId)}&guide=v1`
                        )
                      }
                      className="wallet-interactive mx-4 mb-6 flex min-h-[73px] w-[calc(100%-2rem)] flex-col justify-center rounded-lg border border-border bg-wallet-surface px-3 text-left hover:bg-accent active:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="text-base font-medium">
                          {assetDomain === 'public' ? navCopy('addNetworks') : 'Add More Networks'}
                        </span>
                        <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary">
                          {assetDomain === 'public' ? navCopy('addNow') : 'Add now'}{' '}
                          <Icon icon="lucide:chevron-right" width={14} height={14} />
                        </span>
                      </span>
                      <span className="mt-1 text-xs text-muted">
                        {assetDomain === 'public'
                          ? navCopy('moreNetworks')
                          : 'Ethereum, BNB Chain, Base and more…'}
                      </span>
                    </button>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="activity" className="mt-0">
                {activityFilterAssetId && (
                  <div className="flex min-h-10 items-center justify-between gap-2 border-b border-border px-5 py-2">
                    <span className="min-w-0 truncate text-sm text-wallet-secondary">
                      {activityFilterLabel}
                    </span>
                    <button
                      type="button"
                      aria-label="Clear activity asset filter"
                      title="Clear filter"
                      onClick={() =>
                        navigate.replace(clearHomeActivityAssetFilter(location.search))
                      }
                      className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <Icon icon="lucide:x" width={15} height={15} />
                    </button>
                  </div>
                )}
                <MultichainActivityPanel
                  walletId={effectiveWalletId}
                  accountId={effectiveAccountId}
                  network={network}
                  portfolio={multichainPortfolio}
                  accountNetworks={storageV2Account?.networks}
                  accountMode={assetDomain === 'private' ? 'private' : 'main'}
                  allExecutionModes={assetDomain === 'shield'}
                  filterAssetId={activityFilterAssetId ?? undefined}
                  filterDomain={assetDomain}
                  showToolbar={!activityFilterAssetId}
                  showStatusFilter={isShieldView}
                  toolbarAction={
                    !activityFilterAssetId &&
                    !accountContextChanging &&
                    storageV2Account?.active &&
                    storageV2Account.walletId === effectiveWalletId &&
                    storageV2Account.accountId === effectiveAccountId &&
                    (assetDomain === 'public' || (assetDomain === 'private' && incognitoReady)) && (
                      <EvmActivityRecovery
                        key={JSON.stringify([modeScopeKey, assetDomain])}
                        scope={{
                          keyDomainId: storageV2Account.walletId,
                          accountId: storageV2Account.accountId
                        }}
                        network={currentNetwork}
                        executionMode={assetDomain === 'private' ? 'private' : 'main'}
                        accountNetworks={storageV2Account.networks}
                        onItemClick={handleMultichainActivityClick}
                      />
                    )
                  }
                  focusTransactionId={focusTransactionId}
                  onItemClick={handleMultichainActivityClick}
                />
              </TabsContent>
            </div>
          </Tabs>
        </div>
      </div>

      {connectedDApp && currentAccountAuthorized && (
        <ConnectedDAppBar
          dapp={connectedDApp}
          account={effectiveAccount}
          executionMode={hardwareWallet ? 'main' : (dappExecutionMode.state?.mode ?? null)}
          darkPalette={darkDAppBar}
          modeControl={dappModeControl}
          onManage={handleDAppClick}
          onDisconnect={disconnectDApp}
        />
      )}
      {connectedDApp && !currentAccountAuthorized && canConnectCurrentAccount && (
        <DAppConnectPrompt
          host={connectedDApp.host}
          favicon={connectedDApp.favicon}
          accountName={accountDisplayName}
          executionMode={
            hardwareWallet || !currentDAppUsesEvm || !supportsEvmDAppExecutionMode
              ? 'main'
              : (dappExecutionMode.state?.mode ?? null)
          }
          darkPalette={darkDAppBar}
          modeControl={currentDAppUsesEvm ? dappModeControl : undefined}
          onConnect={() => connectCurrentAccount(connectedDApp.origin)}
        />
      )}

      {speedUpSheet}
      {quickShield.dialog}
    </div>
  )
}
