import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/popup/i18n'
import { portfolioMessages } from '@/popup/i18n/portfolio-messages'
import Big from '@/lib/big'
import { parseAssetId } from '@/core/chains/registry'
import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import { resolveEvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import { resolveConfidentialIdentity } from '@/core/accounts/confidential-identity'
import type { ActivityItem } from '@/core/activity'
import { findAssetPrice } from '@/core/prices'
import {
  formatPercentage,
  formatFiatAmount,
  formatTokenPrice,
  formatBaseUnitAmount
} from '@/lib/number-format'

import { resolveChainIconAlias } from '@/lib/chain-icon'
import { cn } from '@/lib/utils'
import { formatSortAddress, formatSymbol } from '@/lib/format'
import {
  getAssetDetailBalanceFiat,
  getAssetDetailCategories,
  getNativeZcashDetailFallback,
  getZcashPrivacyBalanceDisplay,
  sumZcashDetailBalanceRaw
} from '@/popup/services/asset-detail-balance'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { PageTabsList, PageTabsTrigger } from '@/popup/components/common/PageTabs'
import { Tabs, TabsContent } from '@/popup/components/ui/tabs'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import { InlineError } from '@/popup/components/common/InlineError'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import zecLendingArtwork from '@/images/zec-lending.webp'
import zcashChainIcon from '@/images/zcash-chain.svg'
import { AssetDetailBalanceRow } from './AssetDetailBalanceRow'
import { PrivateAddressWarningDialog } from '@/popup/components/account/PrivateAddressWarningDialog'
import {
  getPrivateTransferChainIds,
  type BalanceTransferIntent
} from '@/popup/services/private-balance-transfer'
import { getShieldTransferChainIds } from '@/popup/services/shield-transfer'
import { canAuthorizeNearConfidentialShield } from '@/popup/services/shield-login'
import {
  resolveNearConfidentialZecDetail,
  resolveNearConfidentialZecHolding
} from '@/core/portfolio/near-confidential-holdings'
import {
  nearIncognitoReceiveUnavailableMessage,
  selectNearReceiveAddress
} from '@/popup/services/near-send-receive-page'

import { formatDisplayTokenAmount } from '@/popup/services/portfolio-format'
import { useAssetMarketHistory } from '@/popup/hooks/useAssetPrices'
import {
  formatChainAddressExplorerUrl,
  formatChainAssetExplorerUrl
} from '@/popup/services/chain-explorer'
import { useNavigate } from '@/popup/provider/Router'
import { resolveHomeActionAvailability } from '@/popup/services/home-action-availability'
import { canCompleteIncognitoSetup } from '@/popup/services/incognito-card-availability'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { useLendingMarketRate } from '@/popup/hooks/useLendingMarketRate'
import { BalanceSkeleton, ListSkeleton, Skeleton } from '@/popup/components/ui/skeleton'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import {
  useBitcoinBalanceCatalog,
  usePortfolioSnapshot,
  useZcashBalance
} from '@/popup/hooks/usePortfolioSnapshot'
import { MultichainActivityPanel } from '@/popup/components/transaction/MultichainActivityPanel'
import { MultichainActivityDetail } from '@/popup/components/transaction/MultichainActivityDetail'
import { openModal } from '@/popup/provider/ModalManager'
import { MarketPriceChart } from '@/popup/components/portfolio/MarketPriceChart'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { BitcoinAccountTypeSelector } from '@/popup/components/bitcoin/BitcoinAccountTypeSelector'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import {
  buildShieldActionPath,
  canSignChainAction,
  selectNativeZcashActions,
  SHIELD_ACTIONS
} from '@/popup/services/shield-action-selection'
import { shieldFundsPath, type ShieldFundsDirection } from '@/popup/services/shield-funds-route'
import { canSwapNativeShieldZec } from '@/popup/services/shield-swap-zec-sources'
import type { KeySource } from '@/types/wallet'
import type { AssetDomain, ShieldProvider } from '@/popup/services/asset-domains'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'

const DETAIL_MODES: readonly { value: AssetDomain; label: string }[] = [
  { value: 'all', label: 'Total' },
  { value: 'shield', label: 'Shield' },
  { value: 'public', label: 'Public' },
  { value: 'private', label: 'Incognito' }
]

export function AssetDetail() {
  const location = useLocation()
  const sendOriginPath = `${location.pathname}${location.search}`
  const [searchParams] = useSearchParams()
  const requestedAssetId = searchParams.get('assetId')
  const requestedAsset = useMemo(() => {
    if (!requestedAssetId) return null
    try {
      return parseAssetId(requestedAssetId)
    } catch {
      return null
    }
  }, [requestedAssetId])
  const { goBack, navigate } = useNavigate()
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const {
    activeAccount: storageV2Account,
    loading: accountNetworksLoading,
    contextChanging: accountContextChanging,
    error: accountNetworksError,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: storageV2Account
  })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const modeScopeKey = JSON.stringify([currentNetwork, effectiveWalletId, effectiveAccountId])
  const detailScopeKey = JSON.stringify([modeScopeKey, requestedAssetId])
  const sendOriginHistory = effectiveAccount
    ? {
        originPath: sendOriginPath,
        network: currentNetwork,
        walletId: effectiveAccount.walletId,
        accountId: effectiveAccount.accountId,
        entryKey: location.key
      }
    : undefined
  const zcashSendScopeQuery =
    effectiveWalletId && effectiveAccountId
      ? `&sourceWalletId=${encodeURIComponent(effectiveWalletId)}&sourceAccountId=${encodeURIComponent(effectiveAccountId)}`
      : ''
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const [assetRefresh, setAssetRefresh] = useState<{ key: string; success: boolean } | null>(null)
  const [assetRetry, setAssetRetry] = useState<{ scope: string; attempt: number } | null>(null)
  const retryAttempt = assetRetry?.scope === detailScopeKey ? assetRetry.attempt : 0
  const {
    model,
    status,
    initialChainBalancesPending,
    scopeKey: portfolioScopeKey,
    refresh,
    prices
  } = useWalletAssets(effectiveWalletId, effectiveAccountId, {
    detailAssetId: requestedAsset?.id
  })
  const cachedZcashBalance = useZcashBalance(currentNetwork, effectiveWalletId, effectiveAccountId)
  const priceStatus = !prices ? 'loading' : prices.status === 'error' ? 'error' : 'ready'
  const [bitcoinAccountAction, setBitcoinAccountAction] = useState<{
    scope: string
    error: string | null
  } | null>(null)
  const bitcoinAccountSwitching =
    bitcoinAccountAction?.scope === detailScopeKey && bitcoinAccountAction.error === null
  const bitcoinAccountError =
    bitcoinAccountAction?.scope === detailScopeKey ? bitcoinAccountAction.error : null
  const { copyToClipboard, showToast, isCopied, copyFailed } = useCopyToClipboard()
  const [privateCopy, setPrivateCopy] = useState<{ scope: string; address: string } | null>(null)
  const privateCopyAddress = privateCopy?.scope === detailScopeKey ? privateCopy.address : null
  useEffect(() => {
    setPrivateCopy(null)
  }, [detailScopeKey])

  const load = useCallback((forceRefresh = false) => refresh(forceRefresh), [refresh])

  const visibleModel = isPortfolioModelForScope(model, effectiveWalletId, effectiveAccountId)
    ? model
    : null
  const requestedChainId = requestedAsset?.chainId ?? null
  const requestedAccountNetwork =
    requestedChainId !== null &&
    storageV2Account?.walletId === effectiveWalletId &&
    storageV2Account.accountId === effectiveAccountId &&
    storageV2Account.networks.find(network => network.chain.id === requestedChainId)
  const requestedChainEnabled = Boolean(requestedAccountNetwork)
  const nativeAsset = visibleModel?.assets.find(item => item.asset.id === requestedAssetId)
  const zcashFallback = useMemo(
    () =>
      !nativeAsset && requestedAccountNetwork && requestedAssetId
        ? getNativeZcashDetailFallback(currentNetwork, requestedAssetId, cachedZcashBalance)
        : null,
    [nativeAsset, requestedAccountNetwork, requestedAssetId, currentNetwork, cachedZcashBalance]
  )
  const waitingForNativeZcash = Boolean(zcashFallback && !cachedZcashBalance)
  const confidentialOnlyDetail = useMemo(
    () =>
      nativeAsset || zcashFallback || !requestedAssetId
        ? null
        : resolveNearConfidentialZecDetail({
            model: visibleModel,
            network: currentNetwork,
            walletId: effectiveWalletId,
            accountId: effectiveAccountId,
            assetId: requestedAssetId
          }),
    [
      nativeAsset,
      zcashFallback,
      visibleModel,
      currentNetwork,
      effectiveWalletId,
      effectiveAccountId,
      requestedAssetId
    ]
  )
  const asset = nativeAsset ?? zcashFallback ?? confidentialOnlyDetail?.asset ?? null
  const {
    history: visibleHistory,
    range: historyRange,
    availableRanges: historyRanges,
    status: historyStatus,
    setRange: setHistoryRange,
    retry: retryHistory
  } = useAssetMarketHistory(asset?.asset.id)
  const chain =
    confidentialOnlyDetail?.chain ??
    visibleModel?.chains.find(item => item.chain.id === asset?.asset.chainId) ??
    (zcashFallback && requestedAccountNetwork
      ? {
          chain: requestedAccountNetwork.chain,
          status: 'loading' as const,
          assets: [],
          errorCodes: []
        }
      : null)
  const bitcoinDetail = chain?.chain.family === 'bitcoin'
  const { catalog: bitcoinCatalog, setActiveAddressType } = useBitcoinBalanceCatalog(
    bitcoinDetail ? effectiveWalletId : null,
    bitcoinDetail ? effectiveAccountId : null
  )
  const assetRefreshKey =
    (!asset || zcashFallback) &&
    visibleModel &&
    requestedChainEnabled &&
    portfolioScopeKey &&
    !accountContextChanging
      ? JSON.stringify([portfolioScopeKey, requestedAssetId, retryAttempt])
      : null
  useEffect(() => {
    if (!assetRefreshKey || !requestedChainId) return
    let active = true
    void refresh(retryAttempt > 0, { additionalChainIds: [requestedChainId] }).then(success => {
      if (active) setAssetRefresh({ key: assetRefreshKey, success })
    })
    return () => {
      active = false
    }
  }, [assetRefreshKey, retryAttempt, requestedChainId, refresh])
  const displayPrices = prices
  const lendingRate = useLendingMarketRate(
    currentNetwork === 'mainnet' &&
      requestedChainEnabled &&
      storageV2Account?.walletSource.kind === 'software' &&
      searchParams.get('view') !== 'info'
      ? asset?.asset.id
      : undefined
  )
  const evmAccountNetwork = storageV2Account?.networks.find(
    network => network.chain.id === chain?.chain.id && network.chain.family === 'evm'
  )
  const evmMainAddress = evmAccountNetwork?.addresses.find(
    address => address.preferredForReceive
  )?.value
  const privateTransferEligible = Boolean(
    currentNetwork === 'mainnet' &&
    supportsEvmPrivateExecution(storageV2Account?.walletSource) &&
    evmAccountNetwork?.privateExecutionAddress &&
    evmMainAddress
  )
  const evmOperationsEnabled = resolveEvmFeatureRuntimePolicy(
    __ENABLED_CHAIN_FEATURE_FLAGS__
  ).newOperationsEnabled
  const moveAndSwapActions = resolveHomeActionAvailability({
    account: storageV2Account ?? null,
    mainnet: currentNetwork === 'mainnet',
    evmOperationsEnabled,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
  })
  const shieldChainIds = getShieldTransferChainIds(storageV2Account, currentNetwork === 'mainnet')
  // Chain membership only. NEAR shield login opens near-confidential actions below.
  const evmShieldEligible = Boolean(chain && shieldChainIds.includes(chain.chain.id))
  const nearConfidentialAuthorized = canAuthorizeNearConfidentialShield(
    storageV2Account,
    currentNetwork === 'mainnet'
  )
  const hasConfidentialCapability =
    currentNetwork === 'mainnet' &&
    (shieldChainIds.length > 0 || getPrivateTransferChainIds(storageV2Account, true).length > 0)
  const canUseNearConfidential = hasConfidentialCapability || nearConfidentialAuthorized
  const refreshConfidentialBalances =
    evmShieldEligible ||
    (chain?.chain.family === 'zcash' && shieldChainIds.length > 0) ||
    privateTransferEligible ||
    (nearConfidentialAuthorized &&
      (Boolean(confidentialOnlyDetail) ||
        chain?.chain.family === 'near' ||
        chain?.chain.family === 'zcash')) ||
    (chain?.chain.family === 'zcash' &&
      getPrivateTransferChainIds(storageV2Account, currentNetwork === 'mainnet').length > 0)
  const { confidential } = usePortfolioSnapshot(effectiveWalletId, effectiveAccountId, {
    enabled: refreshConfidentialBalances,
    autoRefresh: false,
    confidentialAuthorize: false
  })
  const loadingConfidentialBalance =
    refreshConfidentialBalances &&
    Boolean(portfolioScopeKey) &&
    visibleModel?.confidential?.status !== 'ready' &&
    (!confidential.attempted || confidential.connecting)
  const categories =
    asset && !waitingForNativeZcash
      ? getAssetDetailCategories(
          asset,
          visibleModel,
          privateTransferEligible,
          findAssetPrice(displayPrices, asset.asset.id)?.priceUsd,
          evmShieldEligible
        )
      : null
  const nearConfidentialZec = asset
    ? resolveNearConfidentialZecHolding({
        model: visibleModel,
        network: currentNetwork,
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        assetId: asset.asset.id
      })
    : null
  const enabledIncognito = useSettingsStore(state => state.incognitoCardScopes[modeScopeKey])
  const supportsIncognito = !accountContextChanging && canCompleteIncognitoSetup(storageV2Account)
  const { status: incognitoStatus } = useIncognitoSetup(
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    supportsIncognito
  )
  const showIncognito = supportsIncognito && (enabledIncognito || incognitoStatus === 'complete')
  const detailModes = DETAIL_MODES.filter(mode => mode.value !== 'private' || showIncognito)
  const requestedDomain = searchParams.get('domain')
  const initialDomain =
    requestedDomain === 'public' || requestedDomain === 'private' || requestedDomain === 'shield'
      ? requestedDomain
      : requestedDomain === 'all'
        ? 'all'
        : searchParams.get('history') === 'shield'
          ? 'shield'
          : searchParams.get('mode') === 'private'
            ? 'private'
            : 'all'
  const detailMode: AssetDomain =
    initialDomain === 'private' && !showIncognito
      ? 'all'
      : confidentialOnlyDetail && initialDomain === 'public'
        ? 'shield'
        : categories && !categories.domains.includes(initialDomain)
          ? 'all'
          : initialDomain
  const actionDomain = detailMode === 'private' ? 'private' : 'public'
  const { t } = useTranslation(
    portfolioMessages,
    (initialDomain === 'public' || initialDomain === 'all') &&
      (detailMode === 'public' || detailMode === 'all') &&
      chain?.chain.family !== 'bitcoin'
      ? undefined
      : 'en'
  )
  const activityFilterDomain = detailMode === 'all' ? undefined : detailMode
  const selectDetailMode = (domain: AssetDomain) => {
    const query = new URLSearchParams(searchParams)
    query.set('domain', domain)
    query.delete('history')
    navigate(`/asset-detail?${query}`, { replace: true })
  }
  const handlePrivateTransfer = (intent: BalanceTransferIntent) => {
    if (!asset) return
    const moveAssetHint = {
      scope: `${currentNetwork}:${effectiveWalletId ?? ''}:${effectiveAccountId ?? ''}:${chainEndpointRuntimeKey}`,
      assetId: asset.asset.id,
      symbol: asset.metadata.symbol,
      iconUrl: asset.metadata.iconUrl
    }
    if (!privateTransferEligible) return
    navigate(
      `/transfer?${new URLSearchParams({
        assetId: asset.asset.id,
        entry: 'asset-detail',
        from: intent === 'deposit' ? 'public' : 'private',
        to: intent === 'deposit' ? 'private' : 'public',
        mode: 'private',
        intent
      })}`,
      { state: { moveAssetHint } }
    )
  }
  // NEAR Incognito cannot call handlePrivateTransfer: that handler returns
  // immediately unless the account can move an EVM balance privately.
  const openNearPrivateTransfer = (intent: BalanceTransferIntent) => {
    if (!asset || !moveAndSwapActions.canDepositWithdrawNear) return
    const moveAssetHint = {
      scope: `${currentNetwork}:${effectiveWalletId ?? ''}:${effectiveAccountId ?? ''}:${chainEndpointRuntimeKey}`,
      assetId: asset.asset.id,
      symbol: asset.metadata.symbol,
      iconUrl: asset.metadata.iconUrl
    }
    navigate(
      `/transfer?${new URLSearchParams({
        assetId: asset.asset.id,
        entry: 'asset-detail',
        from: intent === 'deposit' ? 'public' : 'private',
        to: intent === 'deposit' ? 'private' : 'public',
        mode: 'private',
        intent
      })}`,
      { state: { moveAssetHint } }
    )
  }
  const quote = asset ? findAssetPrice(displayPrices, asset.asset.id) : undefined
  const explorerUrl =
    asset && chain ? formatChainAssetExplorerUrl(chain.chain.id, asset.asset, currentNetwork) : ''
  const zcashKeySource: KeySource | undefined = storageV2Account
    ? storageV2Account.walletSource.kind === 'hardware'
      ? isZcashHardwareKeySource(storageV2Account.walletSource.hardware.vendor)
        ? storageV2Account.walletSource.hardware.vendor
        : undefined
      : storageV2Account.walletSource.kind
    : currentWallet?.keySource
  const zcashFundingSource = getFundingSourceUnavailableReason(zcashKeySource, 'transparent')
    ? 'shielded'
    : 'transparent'
  const nativeZcash = selectNativeZcashActions(
    chain?.chain.family === 'zcash' ? chain.chain : undefined,
    zcashKeySource
  )
  const canSend = Boolean(
    chain?.chain.family === 'zcash'
      ? nativeZcash.canSendPublic
      : chain &&
          ['evm', 'bitcoin', 'near'].includes(chain.chain.family) &&
          canSignChainAction(
            chain.chain,
            asset?.asset.kind === 'token' ? 'token-transfer' : 'native-transfer'
          )
  )
  const canReceive = Boolean(
    chain &&
    chain.chain.capabilities.address.status === 'available' &&
    ['zcash', 'evm', 'bitcoin', 'near'].includes(chain.chain.family)
  )
  const canSwap = Boolean(asset && canSend)
  const canSwapNativeZec =
    !confidentialOnlyDetail &&
    chain?.chain.family === 'zcash' &&
    canSwapNativeShieldZec({
      account: storageV2Account,
      network: currentNetwork,
      enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
      keySource: zcashKeySource
    })
  const display = useMemo(() => {
    if (!asset) return null
    return {
      total: formatDisplayTokenAmount(asset.balance.totalRaw, asset.metadata.decimals),
      pending: formatDisplayTokenAmount(asset.balance.pendingRaw, asset.metadata.decimals)
    }
  }, [asset])
  const zcashDisplay = useMemo(() => {
    if (chain?.chain.family !== 'zcash' || !asset) return null
    return getZcashPrivacyBalanceDisplay(asset.balance, asset.metadata.decimals)
  }, [asset, chain?.chain.family])

  const handleSend = (domain: 'public' | 'private' = actionDomain) => {
    if (!asset || !chain || !canSend) return
    if (chain.chain.family === 'evm' && domain === 'private') {
      handlePrivateTransfer('withdraw')
      return
    }
    if (chain.chain.family === 'zcash') {
      navigate(
        `/send?provider=zcash-shield&from=transparent&originPath=${encodeURIComponent(sendOriginPath)}${zcashSendScopeQuery}`,
        { state: { sendOriginHistory } }
      )
      return
    }
    const query = new URLSearchParams({
      assetId: asset.asset.id,
      originPath: sendOriginPath
    })
    if (effectiveWalletId && effectiveAccountId) {
      query.set('sourceWalletId', effectiveWalletId)
      query.set('sourceAccountId', effectiveAccountId)
    }
    if (domain === 'private') query.set('mode', 'private')
    if (chain.chain.family === 'evm') {
      if (domain === 'public') query.set('sourceMode', 'main')
    }
    navigate(`/send?${query.toString()}`, {
      state: {
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        sendOriginHistory
      }
    })
  }

  const handleReceive = (mode: 'public' | 'incognito' = 'public') => {
    if (!chain || !asset || !canReceive || !effectiveWalletId || !effectiveAccountId) return
    const query = new URLSearchParams({
      walletId: effectiveWalletId,
      accountId: effectiveAccountId,
      chainId: chain.chain.id,
      assetId: asset.asset.id,
      mode: mode === 'incognito' ? 'incognito' : 'public'
    })
    navigate(`/receive?${query.toString()}`)
  }

  const handleBitcoinAccountChange = async (addressType: BitcoinSupportedAddressType) => {
    if (
      !effectiveWalletId ||
      !effectiveAccountId ||
      accountContextChanging ||
      bitcoinAccountSwitching
    )
      return
    const action = { scope: detailScopeKey, error: null }
    setBitcoinAccountAction(action)
    try {
      await setActiveAddressType(addressType)
      setBitcoinAccountAction(current => (current === action ? null : current))
    } catch {
      setBitcoinAccountAction(current =>
        current === action ? { ...action, error: 'Unable to switch the Bitcoin account.' } : current
      )
    }
  }

  const handleSwap = (
    domain: 'public' | 'private' = actionDomain,
    fundingSource: 'transparent' | 'shielded' = zcashFundingSource
  ) => {
    if (!asset || !canSwap) return
    const query = new URLSearchParams({ source: asset.asset.id })
    if (effectiveWalletId && effectiveAccountId) {
      query.set('sourceWalletId', effectiveWalletId)
      query.set('sourceAccountId', effectiveAccountId)
    }
    if (chain?.chain.family === 'zcash' && fundingSource === 'shielded') {
      query.set('balanceDomain', 'shield')
      query.set('shieldZecSource', 'native')
    } else {
      query.set('balanceDomain', domain)
      if (chain?.chain.family === 'zcash') query.set('fundingSource', fundingSource)
    }
    navigate(`/swap?${query.toString()}`)
  }

  const confidentialActions = () => {
    if (!asset || !canUseNearConfidential) return []
    return SHIELD_ACTIONS.map(({ action, label }) => ({
      action,
      label,
      onClick: () => handleShieldAction(action, 'near-confidential')
    }))
  }

  const accountActions = (domain: 'public' | 'private') => [
    ...(domain === 'public'
      ? [
          {
            action: 'send' as const,
            label: 'Send',
            disabled: !canSend,
            onClick: () => handleSend(domain)
          },
          {
            action: 'receive' as const,
            label: 'Receive',
            disabled: !canReceive,
            onClick: () => handleReceive()
          }
        ]
      : []),
    ...(domain === 'private' && chain?.chain.family === 'near'
      ? [
          {
            action: 'deposit' as const,
            label: 'Deposit',
            disabled: !moveAndSwapActions.canDepositWithdrawNear,
            onClick: () => openNearPrivateTransfer('deposit')
          },
          {
            action: 'withdraw' as const,
            label: 'Withdraw',
            disabled: !moveAndSwapActions.canDepositWithdrawNear,
            onClick: () => openNearPrivateTransfer('withdraw')
          }
        ]
      : []),
    ...(privateTransferEligible && domain === 'private' && chain?.chain.family !== 'near'
      ? [
          {
            action: 'deposit' as const,
            label: 'Deposit',
            onClick: () => handlePrivateTransfer('deposit')
          },
          {
            action: 'withdraw' as const,
            label: 'Withdraw',
            onClick: () => handlePrivateTransfer('withdraw')
          }
        ]
      : []),
    {
      action: 'swap' as const,
      label: 'Swap',
      disabled:
        !canSwap ||
        (domain === 'private' &&
          chain?.chain.family === 'near' &&
          !moveAndSwapActions.canSwapPrivate) ||
        (domain === 'private' && chain?.chain.family !== 'near' && !privateTransferEligible),
      onClick: () => handleSwap(domain)
    }
  ]

  const zcashActions = (privacy: 'transparent' | 'shielded') => {
    if (privacy === 'shielded') {
      return SHIELD_ACTIONS.map(({ action, label }) => ({
        action,
        label,
        disabled:
          action === 'receive'
            ? !canReceive
            : action === 'swap'
              ? !canSwapNativeZec
              : !nativeZcash.canSendShield,
        onClick: () => handleShieldAction(action, 'zcash-shield')
      }))
    }
    return [
      {
        action: 'send' as const,
        label: 'Send',
        disabled: !nativeZcash.canSendPublic,
        onClick: () =>
          navigate(
            `/send?provider=zcash-shield&from=${privacy}&originPath=${encodeURIComponent(sendOriginPath)}${zcashSendScopeQuery}`,
            { state: { sendOriginHistory } }
          )
      },
      {
        action: 'receive' as const,
        label: 'Receive',
        disabled: !canReceive,
        onClick: () => handleReceive()
      },
      {
        action: 'deposit' as const,
        label: 'Shield',
        disabled: !nativeZcash.canShield,
        onClick: () => asset && navigate(shieldFundsPath('shield', asset.asset.id, 'zcash-shield'))
      },
      {
        action: 'swap' as const,
        label: 'Swap',
        disabled: !canSwap,
        onClick: () => handleSwap('public', privacy)
      }
    ].filter(action => zcashFundingSource === 'transparent' || action.action === 'receive')
  }

  const handleShieldAction = (action: 'send' | 'receive' | 'swap', provider?: ShieldProvider) => {
    if (!asset || !chain) return
    if (confidentialOnlyDetail && !canUseNearConfidential) return
    const preferNativeSwap =
      action === 'swap' &&
      canSwapNativeZec &&
      (!canUseNearConfidential ||
        !nearConfidentialZec ||
        BigInt(nearConfidentialZec.availableRaw) === 0n)
    const useNative =
      preferNativeSwap ||
      (action !== 'swap' && chain.chain.family === 'zcash' && !canUseNearConfidential)
    const defaultProvider = confidentialOnlyDetail
      ? 'near-confidential'
      : useNative
        ? 'zcash-shield'
        : undefined
    navigate(
      buildShieldActionPath(action, {
        provider: provider ?? defaultProvider,
        assetId: asset.asset.id,
        account: effectiveAccount,
        originPath: sendOriginPath
      }),
      action === 'send' ? { state: { sendOriginHistory } } : undefined
    )
  }

  const handleShieldFunds = (direction: ShieldFundsDirection) => {
    if (!asset || !chain) return
    const useNative =
      chain.chain.family === 'zcash' &&
      !confidentialOnlyDetail &&
      (direction === 'shield'
        ? nativeZcash.canShield
        : nativeZcash.canSendShield &&
          (BigInt(categories?.raw.shield ?? '0') > 0n ||
            !nearConfidentialZec ||
            BigInt(nearConfidentialZec.availableRaw) === 0n))
    const provider = useNative ? 'zcash-shield' : 'near-confidential'
    const nearConfidentialFunds =
      provider === 'near-confidential' &&
      nearConfidentialAuthorized &&
      (Boolean(confidentialOnlyDetail) ||
        chain.chain.family === 'near' ||
        (detailMode === 'shield' && direction === 'unshield'))
    if (useNative || hasConfidentialCapability || nearConfidentialFunds)
      navigate(shieldFundsPath(direction, asset.asset.id, provider))
  }

  const handleActivityClick = useCallback(
    async (item: ActivityItem) => {
      await openModal({
        showCloseButton: true,
        body: (resolve: (value: unknown) => void, close: () => void) => (
          <MultichainActivityDetail
            item={item}
            network={currentNetwork}
            portfolio={visibleModel}
            accountNetworks={storageV2Account?.networks}
            perspective={{ viewedDomain: activityFilterDomain }}
            onClose={() => {
              close()
              resolve(undefined)
            }}
            onContinueSwap={transactionId =>
              navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
            }
          />
        )
      })
    },
    [currentNetwork, visibleModel, navigate, storageV2Account?.networks, activityFilterDomain]
  )

  const accountLoading = accountContextChanging || (!storageV2Account && accountNetworksLoading)
  const assetRefreshing = assetRefreshKey !== null && assetRefresh?.key !== assetRefreshKey
  const assetRefreshFailed =
    assetRefreshKey !== null && assetRefresh?.key === assetRefreshKey && !assetRefresh.success
  const awaitingAsset =
    accountLoading ||
    assetRefreshing ||
    status === 'loading' ||
    (status !== 'error' && initialChainBalancesPending && !visibleModel)
  if (
    (!asset || !chain || !display || waitingForNativeZcash) &&
    requestedChainId &&
    awaitingAsset
  ) {
    return (
      <div className="page-container">
        <PageHeader title={t('assetDetails')} showBack />
        <div role="status" aria-label={t('loadingAsset')} className="page-content space-y-4">
          <div className="flex flex-col items-center pt-1">
            <Skeleton className="size-12 rounded-full" />
            <Skeleton className="mt-4 h-7 w-36" />
            <Skeleton className="mt-2 h-3 w-24" />
          </div>
          <div className="flex justify-center gap-8 py-1">
            <Skeleton className="size-11 rounded-full" />
            <Skeleton className="size-11 rounded-full" />
          </div>
          <div className="border-t border-border pt-4">
            <Skeleton className="h-7 w-24" />
            <Skeleton className="mt-2 h-3 w-16" />
            <Skeleton className="mt-2 h-24 rounded-xl" />
          </div>
          <div className="border-t border-border pt-4">
            <Skeleton className="h-4 w-24" />
            <ListSkeleton rows={2} label={t('loadingActivity')} className="mt-2 px-0 py-1" />
          </div>
        </div>
      </div>
    )
  }

  if (
    !requestedAssetId ||
    !asset ||
    !chain ||
    !display ||
    (waitingForNativeZcash && assetRefreshFailed)
  ) {
    const refreshFailed =
      Boolean(requestedChainId) &&
      (status === 'error' || assetRefreshFailed || accountNetworksError)
    return (
      <div className="page-container">
        <PageHeader title={t('assetDetails')} showBack />
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
          <Icon icon="lucide:circle-alert" width={40} height={40} className="text-muted" />
          <p className={cn('mt-4 text-base font-medium', !refreshFailed && 'text-muted')}>
            {t('assetUnavailable')}
          </p>
          {refreshFailed ? (
            <InlineError
              message={t('refreshAssetFailed')}
              retryLabel={t('retry')}
              onRetry={() => {
                if (accountNetworksError) void refreshAccountNetworks()
                if (assetRefreshFailed)
                  setAssetRetry({ scope: detailScopeKey, attempt: retryAttempt + 1 })
                else if (status === 'error') void load(true)
              }}
              className="mt-4 w-full text-left"
            />
          ) : (
            <p className="mt-1 text-sm leading-5 text-muted">{t('assetNotInAccount')}</p>
          )}
        </div>
      </div>
    )
  }

  const chainAlias = resolveChainIconAlias(
    chain.chain.family,
    chain.chain.displayName,
    chain.chain.id
  )
  const isZcashAsset = chain.chain.family === 'zcash'
  const isTotalDetail = detailMode === 'all'
  const nativeRaw = categories?.raw[detailMode] ?? null
  const displayRaw = confidentialOnlyDetail
    ? (nearConfidentialZec?.availableRaw ?? null)
    : isZcashAsset && canUseNearConfidential && (detailMode === 'all' || detailMode === 'shield')
      ? (sumZcashDetailBalanceRaw(nativeRaw, nearConfidentialZec?.availableRaw ?? null) ??
        nativeRaw)
      : nativeRaw
  const detailAmount =
    displayRaw === null ? '—' : formatDisplayTokenAmount(displayRaw, asset.metadata.decimals)
  const detailBalanceLoading =
    detailMode === 'shield' && displayRaw === null && loadingConfidentialBalance
  const detailFiat = getAssetDetailBalanceFiat(displayRaw, asset.metadata.decimals, quote?.priceUsd)
  const contractAddress = asset.asset.kind === 'token' ? asset.asset.reference : null
  const hasPendingBalance = asset.balance.pendingRaw !== '0'
  const change = quote?.marketChange ? new Big(quote.marketChange.percent24h) : null
  const formattedChange = quote?.marketChange
    ? formatPercentage(quote.marketChange.percent24h, { maxDigits: 2, showPlus: true })
    : null
  const preferredBitcoinAddress =
    bitcoinCatalog?.walletId === effectiveWalletId &&
    bitcoinCatalog.accountId === effectiveAccountId &&
    bitcoinCatalog.chainId === chain.chain.id
      ? bitcoinCatalog.addresses.find(address => !address.change && address.addressIndex === 0)
      : undefined
  const accountNetwork = storageV2Account?.networks.find(
    network => network.chain.id === chain.chain.id
  )
  const publicAddress =
    chain.chain.family === 'zcash'
      ? accountNetwork?.addresses.find(address => address.privacy === 'transparent')?.value
      : (preferredBitcoinAddress?.value ??
        accountNetwork?.addresses.find(address => address.preferredForReceive)?.value)
  const nearKeySource =
    storageV2Account?.walletSource.kind === 'hardware'
      ? 'hardware'
      : storageV2Account?.walletSource.kind === 'private-key'
        ? 'imported'
        : 'software'
  const nearIncognitoReceive =
    chain.chain.family === 'near'
      ? selectNearReceiveAddress({
          mode: 'incognito',
          keySource: nearKeySource,
          mainAccountId: publicAddress,
          persistedPeaAccountId: accountNetwork?.privateExecutionAddress
        })
      : null
  const nearPublicReceive =
    chain.chain.family === 'near'
      ? selectNearReceiveAddress({
          mode: 'public',
          keySource: nearKeySource,
          mainAccountId: publicAddress,
          persistedPeaAccountId: accountNetwork?.privateExecutionAddress
        })
      : null
  const confidentialIdentity = resolveConfidentialIdentity(
    storageV2Account
      ? {
          walletSource: storageV2Account.walletSource,
          accountIndex: storageV2Account.accountIndex
        }
      : null
  )
  const evmIntentsAddress =
    confidentialIdentity.kind === 'evm'
      ? storageV2Account?.networks
          .find(network => network.chain.family === 'evm')
          ?.addresses.find(address => address.preferredForReceive)?.value
      : undefined
  const formatBalanceFiat = (value: string | null | undefined) =>
    value == null ? '—' : formatFiatAmount(value, { showSign: true })
  const renderBalanceAddress = (
    address: string | undefined,
    label: string,
    privateAddress = false
  ) =>
    address ? (
      <>
        <span className="min-w-0 truncate" title={address}>
          {formatSortAddress(address)}
        </span>
        <button
          type="button"
          aria-label={`Copy ${label} address`}
          onClick={() => {
            if (privateAddress) setPrivateCopy({ scope: detailScopeKey, address })
            else void copyToClipboard(address, label)
          }}
          className="wallet-interactive pointer-events-auto flex size-5 shrink-0 items-center justify-center rounded text-muted hover:text-foreground"
        >
          <CopyFeedbackIcon copied={isCopied(label)} width={12} />
        </button>
      </>
    ) : null
  const historyAddress =
    detailMode === 'public'
      ? nearPublicReceive?.status === 'address'
        ? nearPublicReceive.address
        : publicAddress
      : detailMode === 'private' && nearIncognitoReceive?.status === 'address'
        ? nearIncognitoReceive.address
        : detailMode === 'private' && privateTransferEligible
          ? accountNetwork?.privateExecutionAddress
          : undefined
  const historyUrl = historyAddress
    ? formatChainAddressExplorerUrl(chain.chain.id, historyAddress, currentNetwork)
    : null
  const historyFooter = historyUrl ? (
    <div className="flex justify-center border-t border-border/60 px-5 py-4 text-xs">
      <a
        href={historyUrl}
        aria-label={t('moreActivityOnExplorer')}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
      >
        {t('more')}
        <Icon icon="lucide:external-link" width={12} height={12} aria-hidden="true" />
      </a>
    </div>
  ) : null
  const hardware = storageV2Account
    ? storageV2Account.walletSource.kind === 'hardware'
    : isZcashHardwareKeySource(currentWallet?.keySource)
  if (searchParams.get('view') === 'info') {
    return (
      <div className="page-container">
        <CopyToast show={showToast} error={copyFailed} message="Address copied" />
        <PageHeader title={t('tokenDetails')} showBack onBack={goBack} />
        <div className="page-content">
          <div className="flex items-center gap-3 py-5">
            <TokenIcon
              assetId={asset.asset.id}
              symbol={formatSymbol(asset.metadata.symbol)}
              icon={asset.metadata.iconUrl}
              size={48}
            />
            <div>
              <p className="font-medium">{formatSymbol(asset.metadata.name)}</p>
              <p className="text-sm text-muted">{formatSymbol(asset.metadata.symbol)}</p>
            </div>
          </div>
          <dl className="divide-y divide-border/60">
            <div className="flex justify-between gap-4 py-4 text-sm">
              <dt className="text-muted">{t('network')}</dt>
              <dd>{chain.chain.displayName}</dd>
            </div>
            {preferredBitcoinAddress && (
              <div className="flex items-center gap-3 py-4">
                <div className="min-w-0 flex-1">
                  <dt className="text-xs text-muted">Receive address</dt>
                  <dd className="mt-2 break-all font-mono text-sm">
                    {preferredBitcoinAddress.value}
                  </dd>
                </div>
                <button
                  type="button"
                  aria-label="Copy Bitcoin receive address"
                  onClick={() =>
                    void copyToClipboard(preferredBitcoinAddress.value, 'bitcoin-address')
                  }
                  className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
                >
                  <CopyFeedbackIcon copied={isCopied('bitcoin-address')} />
                </button>
                <button
                  type="button"
                  aria-label="Receive Bitcoin"
                  onClick={() => handleReceive()}
                  disabled={!canReceive}
                  className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
                >
                  <Icon icon="lucide:chevron-right" width={17} height={17} />
                </button>
              </div>
            )}
            {contractAddress && (
              <div className="flex items-center gap-3 py-4">
                <div className="min-w-0 flex-1">
                  <dt className="text-xs text-muted">{t('contractAddress')}</dt>
                  <dd className="mt-2 break-all font-mono text-sm">{contractAddress}</dd>
                </div>
                <button
                  type="button"
                  aria-label={t('copyContractAddress')}
                  onClick={() => void copyToClipboard(contractAddress, 'contract-address')}
                  className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
                >
                  <CopyFeedbackIcon copied={isCopied('contract-address')} />
                </button>
              </div>
            )}
          </dl>
          {explorerUrl && (
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="mt-3 inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
            >
              {contractAddress ? 'View token on explorer' : 'View network explorer'}
              <Icon icon="lucide:external-link" width={15} height={15} />
            </a>
          )}
        </div>
      </div>
    )
  }
  return (
    <Tabs
      className="page-container gap-0"
      value={detailMode}
      onValueChange={nextMode => {
        const mode = DETAIL_MODES.find(({ value }) => value === nextMode)
        if (mode) selectDetailMode(mode.value)
      }}
    >
      <CopyToast show={showToast} error={copyFailed} message="Address copied" />
      <PrivateAddressWarningDialog
        address={privateCopyAddress}
        onClose={() => setPrivateCopy(null)}
        onConfirm={() => {
          if (!privateCopyAddress) return
          void copyToClipboard(privateCopyAddress, 'Incognito', { toastOnSuccess: true }).then(
            copied => {
              if (copied) setPrivateCopy(current => (current === privateCopy ? null : current))
            }
          )
        }}
      />
      <PageHeader
        title={formatSymbol(asset.metadata.symbol)}
        showBack
        onBack={goBack}
        action={{
          ariaLabel: 'Token details',
          icon: <Icon icon="lucide:ellipsis-vertical" width={19} height={19} />,
          onClick: () => {
            const query = new URLSearchParams(searchParams)
            query.set('view', 'info')
            navigate(`/asset-detail?${query}`)
          }
        }}
      />

      <PageTabsList
        aria-label={t('balanceView')}
        className="h-11 w-full shrink-0 border-b border-white/8 px-5"
      >
        {detailModes.map(({ value, label }) => (
          <PageTabsTrigger
            key={value}
            value={value}
            disabled={
              !categories?.domains.includes(value) ||
              (Boolean(confidentialOnlyDetail) && value === 'public')
            }
          >
            {value === 'public' ? t('public') : value === 'all' ? t('total') : label}
          </PageTabsTrigger>
        ))}
      </PageTabsList>

      <TabsContent value={detailMode} className="page-content pb-5 pt-0">
        <section className="flex flex-col items-center py-5 text-center">
          <div data-testid="asset-detail-token-icon">
            {isZcashAsset && !confidentialOnlyDetail ? (
              <div className="relative inline-block size-[52px]">
                <img src={zcashChainIcon} alt="ZEC" className="size-full rounded-full" />
                <img
                  src={zcashChainIcon}
                  alt="Zcash"
                  className="absolute -bottom-0.5 -right-0.5 size-[45%] rounded-[20%] ring-1 ring-background"
                />
              </div>
            ) : (
              <TokenIcon
                assetId={asset.asset.id}
                symbol={formatSymbol(asset.metadata.symbol)}
                icon={asset.metadata.iconUrl}
                blockchain={chainAlias}
                size={52}
              />
            )}
          </div>
          <p
            className="mt-4 max-w-full break-all text-[26px] font-medium leading-tight"
            title={
              displayRaw === null
                ? undefined
                : `${formatBaseUnitAmount(displayRaw, asset.metadata.decimals)} ${formatSymbol(asset.metadata.symbol)}`
            }
          >
            {detailBalanceLoading ? (
              <BalanceSkeleton className="h-6 w-24" />
            ) : (
              `${detailAmount} ${formatSymbol(asset.metadata.symbol)}`
            )}
          </p>
          {detailBalanceLoading || (priceStatus === 'loading' && detailFiat === null) ? (
            <Skeleton className="mt-2 h-4 w-20" />
          ) : (
            <p className="mt-1.5 text-sm text-muted">
              {detailFiat === null ? '—' : formatFiatAmount(detailFiat, { showSign: true })}
            </p>
          )}
        </section>

        {detailMode !== 'all' && (
          <div
            data-wallet-action-domain={detailMode}
            className="wallet-action-row grid auto-cols-fr grid-flow-col items-start gap-2 pb-3"
          >
            {detailMode === 'private' ? (
              chain.chain.family === 'near' ? (
                <>
                  <WalletActionButton
                    icon={<WalletActionIcon action="deposit" />}
                    label="Deposit"
                    disabled={!moveAndSwapActions.canDepositWithdrawNear}
                    onClick={() => openNearPrivateTransfer('deposit')}
                  />
                  <WalletActionButton
                    icon={<WalletActionIcon action="withdraw" />}
                    label="Withdraw"
                    disabled={!moveAndSwapActions.canDepositWithdrawNear}
                    onClick={() => openNearPrivateTransfer('withdraw')}
                  />
                  <WalletActionButton
                    icon={<WalletActionIcon action="swap" />}
                    label="Swap"
                    disabled={!canSwap || !moveAndSwapActions.canSwapPrivate}
                    onClick={() => handleSwap('private')}
                  />
                </>
              ) : (
                <>
                  <WalletActionButton
                    icon={<WalletActionIcon action="deposit" />}
                    label="Deposit"
                    disabled={!privateTransferEligible}
                    onClick={() => handlePrivateTransfer('deposit')}
                  />
                  <WalletActionButton
                    icon={<WalletActionIcon action="withdraw" />}
                    label="Withdraw"
                    disabled={!privateTransferEligible}
                    onClick={() => handlePrivateTransfer('withdraw')}
                  />
                  <WalletActionButton
                    icon={<WalletActionIcon action="swap" />}
                    label="Swap"
                    disabled={!privateTransferEligible || !canSwap}
                    onClick={() => handleSwap('private')}
                  />
                </>
              )
            ) : (
              <>
                <WalletActionButton
                  icon={<WalletActionIcon action="send" shielded={detailMode === 'shield'} />}
                  label="Send"
                  disabled={
                    detailMode === 'shield'
                      ? !canUseNearConfidential &&
                        (Boolean(confidentialOnlyDetail) || !nativeZcash.canSendShield)
                      : !canSend
                  }
                  onClick={() => {
                    if (detailMode === 'shield') handleShieldAction('send')
                    else handleSend('public')
                  }}
                />
                <WalletActionButton
                  icon={<WalletActionIcon action="receive" shielded={detailMode === 'shield'} />}
                  label="Receive"
                  disabled={
                    detailMode === 'public'
                      ? !canReceive
                      : !canUseNearConfidential &&
                        (Boolean(confidentialOnlyDetail) || !nativeZcash.canReceive)
                  }
                  onClick={() =>
                    detailMode === 'shield' ? handleShieldAction('receive') : handleReceive()
                  }
                />
                <WalletActionButton
                  icon={<WalletActionIcon action="shield" />}
                  label="Shield"
                  disabled={
                    !hasConfidentialCapability &&
                    !nativeZcash.canShield &&
                    !(nearConfidentialAuthorized && chain.chain.family === 'near')
                  }
                  onClick={() => handleShieldFunds('shield')}
                />
                {detailMode === 'shield' && (
                  <WalletActionButton
                    icon={<WalletActionIcon action="unshield" />}
                    label="Unshield"
                    disabled={!canUseNearConfidential && !nativeZcash.canSendShield}
                    onClick={() => handleShieldFunds('unshield')}
                  />
                )}
                <WalletActionButton
                  icon={<WalletActionIcon action="swap" />}
                  label="Swap"
                  disabled={
                    detailMode === 'shield'
                      ? !canUseNearConfidential && !canSwapNativeZec
                      : !canSwap
                  }
                  onClick={() =>
                    detailMode === 'shield'
                      ? handleShieldAction('swap')
                      : handleSwap('public', 'transparent')
                  }
                />
              </>
            )}
          </div>
        )}

        {lendingRate && (
          <a
            href={lendingRate.url}
            target="_blank"
            rel="noopener noreferrer"
            className="wallet-interactive mb-2 flex min-h-[74px] items-center justify-between gap-2 rounded-xl bg-wallet-surface px-3.5 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <div className="flex min-w-0 flex-col items-start gap-1">
              <div className="flex flex-wrap items-center gap-x-1 text-base">
                <span>Lending APR</span>
                {lendingRate.apr === undefined ? (
                  <div role="status" aria-label="Loading APR">
                    <Skeleton className="h-3.5 w-12" />
                  </div>
                ) : (
                  <span className="font-semibold tabular-nums">{lendingRate.apr ?? '—'}</span>
                )}
              </div>
              <span className="inline-flex min-h-6 items-center gap-1 rounded-full bg-white/[0.06] px-2 text-xs text-wallet-secondary">
                Earn now
                <Icon aria-hidden="true" icon="lucide:chevron-right" width={12} height={12} />
              </span>
            </div>
            {isZcashAsset ? (
              <img
                src={zecLendingArtwork}
                alt=""
                width={64}
                height={48}
                className="translate-y-1 shrink-0"
              />
            ) : (
              <span aria-hidden="true" className="shrink-0">
                <TokenIcon
                  assetId={asset.asset.id}
                  symbol={formatSymbol(asset.metadata.symbol)}
                  icon={asset.metadata.iconUrl}
                  size={36}
                />
              </span>
            )}
          </a>
        )}

        {detailMode === 'all' &&
          (chain.chain.family === 'evm' || chain.chain.family === 'near') && (
            <section className="py-2" aria-label={t('accountBalances')}>
              {detailModes
                .map(({ value }) => value)
                .filter(
                  (domain): domain is 'public' | 'private' | 'shield' =>
                    domain !== 'all' && Boolean(categories?.domains.includes(domain))
                )
                .map(domain => {
                  const raw = categories?.raw[domain] ?? null
                  return (
                    <AssetDetailBalanceRow
                      key={domain}
                      shielded={domain === 'shield'}
                      onSelect={() => selectDetailMode(domain)}
                      label={
                        domain === 'shield'
                          ? 'Shield'
                          : domain === 'private'
                            ? 'Incognito'
                            : 'Public'
                      }
                      subtitle={
                        domain === 'shield'
                          ? (renderBalanceAddress(evmIntentsAddress, 'Shield') ??
                            'NEAR Confidential Intents')
                          : domain === 'private'
                            ? chain.chain.family === 'near'
                              ? nearIncognitoReceive?.status === 'address'
                                ? renderBalanceAddress(
                                    nearIncognitoReceive.address,
                                    'Incognito',
                                    true
                                  )
                                : nearIncognitoReceiveUnavailableMessage(nearKeySource)
                              : renderBalanceAddress(
                                  accountNetwork?.privateExecutionAddress,
                                  'Incognito',
                                  true
                                )
                            : renderBalanceAddress(
                                nearPublicReceive?.status === 'address'
                                  ? nearPublicReceive.address
                                  : publicAddress,
                                'Public'
                              )
                      }
                      balance={
                        domain === 'shield' && raw === null && loadingConfidentialBalance ? (
                          <BalanceSkeleton className="h-4 w-20" />
                        ) : raw === null ? (
                          '—'
                        ) : (
                          `${formatDisplayTokenAmount(raw, asset.metadata.decimals)} ${formatSymbol(asset.metadata.symbol)}`
                        )
                      }
                      fiat={formatBalanceFiat(categories?.fiat[domain])}
                      actions={domain === 'shield' ? confidentialActions() : accountActions(domain)}
                    />
                  )
                })}
            </section>
          )}

        {bitcoinCatalog && (
          <section className="border-t border-border py-4" aria-label="Bitcoin accounts">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold">Bitcoin account</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!effectiveWalletId || !effectiveAccountId) return
                  const query = new URLSearchParams({
                    walletId: effectiveWalletId,
                    accountId: effectiveAccountId
                  })
                  navigate(`/addresses-list?${query.toString()}`)
                }}
                className="shrink-0 text-xs font-medium text-primary hover:underline"
              >
                Addresses
              </button>
            </div>
            <BitcoinAccountTypeSelector
              value={bitcoinCatalog.activeAddressType}
              hardware={hardware}
              className={cn('mt-3', bitcoinAccountSwitching && 'pointer-events-none opacity-60')}
              onChange={handleBitcoinAccountChange}
            />
            {bitcoinAccountError && (
              <p role="alert" className="mt-2 text-xs text-danger">
                {bitcoinAccountError}
              </p>
            )}
          </section>
        )}

        {isZcashAsset && (isTotalDetail || detailMode === 'shield') && (
          <section className="py-2" aria-label="Zcash balance breakdown">
            {!confidentialOnlyDetail && (
              <AssetDetailBalanceRow
                label="Zcash Shield"
                shielded
                onSelect={isTotalDetail ? () => selectDetailMode('shield') : undefined}
                actions={isTotalDetail ? zcashActions('shielded') : undefined}
                subtitle={renderBalanceAddress(
                  accountNetwork?.addresses.find(address => address.privacy === 'shielded')?.value,
                  'Zcash Shield'
                )}
                balance={
                  categories?.raw.shield != null && zcashDisplay
                    ? `${zcashDisplay.shielded} ZEC`
                    : '—'
                }
                fiat={formatBalanceFiat(categories?.fiat.shield)}
                pending={
                  zcashDisplay?.shieldedPending
                    ? `${zcashDisplay.shieldedPending} ZEC pending`
                    : undefined
                }
              />
            )}
            {(canUseNearConfidential || confidentialOnlyDetail) && (
              <AssetDetailBalanceRow
                label="NEAR Confidential"
                shielded
                onSelect={isTotalDetail ? () => selectDetailMode('shield') : undefined}
                actions={isTotalDetail ? confidentialActions() : undefined}
                balance={
                  nearConfidentialZec ? (
                    `${formatDisplayTokenAmount(nearConfidentialZec.availableRaw, asset.metadata.decimals)} ZEC`
                  ) : loadingConfidentialBalance ? (
                    <BalanceSkeleton className="h-4 w-20" />
                  ) : (
                    '—'
                  )
                }
                fiat={formatBalanceFiat(
                  getAssetDetailBalanceFiat(
                    nearConfidentialZec?.availableRaw ?? null,
                    asset.metadata.decimals,
                    quote?.priceUsd
                  )
                )}
              />
            )}
            {isTotalDetail && !confidentialOnlyDetail && (
              <AssetDetailBalanceRow
                label="Public"
                onSelect={() => selectDetailMode('public')}
                actions={zcashActions('transparent')}
                subtitle={renderBalanceAddress(publicAddress, 'Transparent')}
                balance={
                  zcashDisplay && !waitingForNativeZcash ? `${zcashDisplay.transparent} ZEC` : '—'
                }
                fiat={formatBalanceFiat(categories?.fiat.public)}
                pending={
                  zcashDisplay?.transparentPending
                    ? `${zcashDisplay.transparentPending} ZEC pending`
                    : undefined
                }
              />
            )}
          </section>
        )}

        {(historyStatus !== 'unsupported' || quote) && (
          <section className="py-4">
            <MarketPriceChart
              points={visibleHistory?.points ?? null}
              range={historyRange}
              loading={historyStatus === 'loading'}
              priceLoading={priceStatus === 'loading'}
              priceLabel={quote ? formatTokenPrice(quote.priceUsd, { showSign: true }) : null}
              changeLabel={formattedChange}
              changeDirection={change?.gt(0) ? 'positive' : change?.lt(0) ? 'negative' : 'neutral'}
              priceAsOf={quote?.freshness === 'stale' ? quote.sourceUpdatedAt : undefined}
              showRanges={historyStatus !== 'unsupported'}
              availableRanges={historyRanges}
              onRangeChange={setHistoryRange}
              error={
                historyStatus === 'error' && !visibleHistory?.points.length
                  ? 'Chart unavailable'
                  : null
              }
              onRetry={retryHistory}
            />
          </section>
        )}

        {detailMode === 'all' && hasPendingBalance && !isZcashAsset && (
          <section
            className="space-y-3 border-t border-border py-4"
            aria-label={t('balanceBreakdown')}
          >
            <h2 className="text-sm font-semibold">{t('balance')}</h2>
            <div className="flex items-center justify-between gap-4 text-sm">
              <span className="text-muted">{t('pending')}</span>
              <span
                className="min-w-0 break-all text-right text-sm"
                title={`${formatBaseUnitAmount(asset.balance.pendingRaw, asset.metadata.decimals)} ${formatSymbol(asset.metadata.symbol)}`}
              >
                {display.pending} {formatSymbol(asset.metadata.symbol)}
              </span>
            </div>
          </section>
        )}

        {detailMode !== 'all' && (
          <section className="border-t border-border pt-4">
            <h2 className="text-sm font-semibold">{t('recentActivity')}</h2>
            <div className="-mx-5 mt-2">
              <MultichainActivityPanel
                walletId={effectiveWalletId}
                accountId={effectiveAccountId}
                network={currentNetwork}
                portfolio={model}
                accountNetworks={storageV2Account?.networks}
                filterAssetId={asset.asset.id}
                filterDomain={activityFilterDomain}
                showStatusFilter={detailMode === 'shield'}
                accountMode={'main'}
                showToolbar={false}
                pageSize={5}
                localPagination
                historyFooter={historyFooter}
                compact
                onItemClick={item => void handleActivityClick(item)}
              />
            </div>
          </section>
        )}
      </TabsContent>
    </Tabs>
  )
}
