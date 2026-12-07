import { useEffect, type ComponentProps } from 'react'
import type { PortfolioReadModel } from '@/core/portfolio'
import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import { getShieldTransferChainIds } from '@/popup/services/shield-transfer'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import { PortfolioShell } from './PortfolioShell'
import { resolvePortfolioChainSelection } from '@/popup/services/portfolio-presentation'
import { isPortfolioModelForScope, needsPortfolioBalanceRecovery } from '@/core/portfolio/recovery'
import { withNearConfidentialZecChain } from '@/core/portfolio/near-confidential-holdings'
import type { AssetPriceReadModel } from '@/core/prices'
import { ListSkeleton } from '../ui/skeleton'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { needsPortfolioPriceRecovery } from '@/core/portfolio/portfolio-fiat'
import { projectPortfolioForDomain, type AssetDomain } from '@/popup/services/asset-domains'
import { useTranslation } from '@/popup/i18n'
import { portfolioMessages } from '@/popup/i18n/portfolio-messages'

const FAST_TRANSACTION_RECHECK_INTERVAL_MS = 5_000

export interface MultichainPortfolioPanelProps {
  listHeader?: ComponentProps<typeof PortfolioShell>['listHeader']
  domain?: AssetDomain
  walletId: string | null
  accountId: string | null
  model: PortfolioReadModel | null
  activeAccount?: AccountNetworksView | null
  status: 'loading' | 'ready' | 'error'
  prices: AssetPriceReadModel | null
  priceStatus?: 'loading' | 'ready' | 'error'
  balancesHidden?: boolean
  onRefresh: (forceDiscovery?: boolean) => Promise<void>
  onSelectAsset?: (assetId: string) => void
  onSelectConfidentialAsset?: (tokenId: string) => void
  onManageTokens?: () => void
  onShieldForAsset?: ComponentProps<typeof PortfolioShell>['onShieldForAsset']
}

export function MultichainPortfolioPanel({
  listHeader,
  domain = 'all',
  walletId,
  accountId,
  model,
  activeAccount,
  status,
  prices,
  priceStatus,
  balancesHidden,
  onRefresh: load,
  onSelectAsset,
  onSelectConfidentialAsset,
  onManageTokens,
  onShieldForAsset
}: MultichainPortfolioPanelProps) {
  const scopeKey = JSON.stringify([walletId ?? '', accountId ?? ''])
  const network = useWalletStore(state => state.currentNetwork)
  const chainListScopeKey = JSON.stringify([network, walletId ?? '', accountId ?? ''])
  const persistedChainSelection = useSettingsStore(
    state => state.portfolioChainSelectionByAccount[scopeKey]
  )
  const portfolioViewMode = useSettingsStore(state => state.portfolioViewMode)
  const setPortfolioViewMode = useSettingsStore(state => state.setPortfolioViewMode)
  const setPortfolioChainSelection = useSettingsStore(state => state.setPortfolioChainSelection)
  const chainListExpanded = useSettingsStore(
    state => state.expandedPortfolioChainLists[chainListScopeKey] === true
  )
  const setPortfolioChainListExpanded = useSettingsStore(
    state => state.setPortfolioChainListExpanded
  )

  useEffect(() => {
    if (!walletId || !accountId) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const recheck = async () => {
      if (!document.hidden) {
        await chrome.runtime
          .sendMessage({ type: 'RECHECK_FAST_PENDING_TRANSACTIONS' })
          .catch(() => {})
      }
      if (active) timer = setTimeout(() => void recheck(), FAST_TRANSACTION_RECHECK_INTERVAL_MS)
    }
    timer = setTimeout(() => void recheck(), FAST_TRANSACTION_RECHECK_INTERVAL_MS)
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [accountId, walletId])

  const visibleModel = isPortfolioModelForScope(model, walletId, accountId) ? model : null
  const scopedAccount =
    activeAccount?.walletId === walletId && activeAccount?.accountId === accountId
      ? activeAccount
      : null
  const projectedModel =
    domain === 'all'
      ? visibleModel
      : visibleModel
        ? projectPortfolioForDomain(visibleModel, domain, {
            evmPrivateAvailable: supportsEvmPrivateExecution(scopedAccount?.walletSource),
            evmShieldAvailable:
              getShieldTransferChainIds(scopedAccount, network === 'mainnet').length > 0
          })
        : null
  const domainModel =
    domain === 'all' || domain === 'shield'
      ? withNearConfidentialZecChain(projectedModel, network)
      : projectedModel
  const availableChainIds = resolvePortfolioChainSelection(
    domainModel,
    null,
    __ENABLED_CHAIN_FEATURE_FLAGS__
  )
  const selectedChainIds = resolvePortfolioChainSelection(
    domainModel,
    persistedChainSelection,
    __ENABLED_CHAIN_FEATURE_FLAGS__
  )
  const balanceRecoveryNeeded = needsPortfolioBalanceRecovery(visibleModel, status)
  const recoveryNeeded = balanceRecoveryNeeded || needsPortfolioPriceRecovery(visibleModel, prices)
  const { t } = useTranslation(portfolioMessages, domain === 'public' ? undefined : 'en')

  if (!visibleModel || !domainModel) {
    return <ListSkeleton rows={3} label={t('loadingPortfolio')} className="px-5 py-3" />
  }

  return (
    <PortfolioShell
      listHeader={listHeader}
      model={domainModel}
      sourceModel={visibleModel}
      network={network}
      domain={domain}
      prices={prices}
      priceStatus={priceStatus}
      balancesHidden={balancesHidden}
      view={portfolioViewMode}
      onViewChange={setPortfolioViewMode}
      chainListExpanded={chainListExpanded}
      onChainListExpandedChange={expanded => {
        if (walletId && accountId) setPortfolioChainListExpanded(chainListScopeKey, expanded)
      }}
      refreshing={status === 'loading' || priceStatus === 'loading' || recoveryNeeded}
      refreshDisabled={status === 'loading' || priceStatus === 'loading'}
      selectedChainIds={selectedChainIds}
      onSelectedChainIdsChange={chainIds =>
        setPortfolioChainSelection(
          scopeKey,
          chainIds.length === availableChainIds.length ? null : chainIds
        )
      }
      onSelectAsset={onSelectAsset}
      onShieldForAsset={domain === 'public' ? onShieldForAsset : undefined}
      onSelectConfidentialAsset={onSelectConfidentialAsset}
      onRefresh={() => void load(true)}
      onManageTokens={onManageTokens}
    />
  )
}
