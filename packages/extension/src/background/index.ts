import '@/lib/buffer-polyfill'
// Before every module that sends requests, so their fetch calls follow the Nym router.
import '@/core/nym/install-fetch-router'
import {
  initializeAnalyticsReporting,
  handleAnalyticsAlarm,
  ANALYTICS_OUTBOX_ALARM,
  ANALYTICS_EVENTS,
  handleAnalyticsMessage,
  trackEvent
} from '@/background/analytics/reporter'
import { lookupTokenContractIcon } from './token-contract-icon'
import { openTokenManager } from './token-manager-window'
import { handleEvmWalletChoiceMessage } from './evm-wallet-choice'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isNativeHardwareWalletId } from '@/core/wallet/native-hardware-identity'
import {
  isAccountChainEnabled,
  isAccountNetworkEnabled,
  parseSelectedChainIds,
  parseSelectedNetworkFamilies
} from '@/core/wallet/account-network-selection'
import { setAccountNetworkSelection } from '@/lib/wallet-metadata-storage'
import {
  COMBINED_EVM_SWAP_ALARM,
  CombinedEvmSwap,
  CombinedEvmSwapReviewError
} from './combined-evm-swap'
import {
  saveSwapApprovalContinuation,
  readSwapApprovalContinuation,
  continueSwapAfterApproval,
  clearSwapApprovalContinuation,
  clearAllSwapApprovalContinuations
} from './swap-approval-continuation'
import { resolveWalletUnlockPath } from '@/core/wallet/wallet-unlock-path'
import { parseLedgerPcztSignatures } from '@/lib/ledger/signature'
import { safeBig } from '@/lib/big'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import type { LedgerSigningPayload } from '@/core/worker/types'
import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { parseEvmTransferIntent } from '@/infrastructure/chains/evm'
import { isNoirPublicConfidentialTransferReferral } from '@/config/intents'

import {
  projectZcashOperationEvent,
  resolveZcashAnalyticsOperation,
  zcashOperationCollector,
  type ZcashAnalyticsOperation,
  type ZcashOperationAnalyticsContext
} from '@/lib/analytics/operations'
import { dappHandler } from './dapp-handler'
import {
  attachShieldFundingRuntime,
  createBackgroundShieldFundingRuntime,
  handleShieldDappChainRequest,
  routeConfidentialFundingMessage
} from './shield-runtime'
import { routeNearNamedAccountMessage } from './near-account-messages'
import { resumeNearNamedAccountClaims } from './near-named-account'
import { toShieldProviderErrorShape } from '@/core/dapp/shield-provider'
import { evmDAppOperationStore } from './evm-dapp-operation-store'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { FOREGROUND_ZCASH_PROBE_PORT, UI_CONFIG } from '@/config/extension'
import { WALLET_CONFIG, ZEC_DECIMALS, type MnemonicWordCount } from '@/config/wallet'
import {
  DEFAULT_NETWORK,
  getNetworkConfig,
  getZcashRpcPoolKey,
  initializeRuntimeNetwork,
  isRuntimeNetworkInitialized
} from '@/lib/runtime-network'
import { inspectZcashTransparentAccountHistory } from '@/core/wallet/zcash-account-history'
import { prepareTransparentSpend } from '@/core/wallet/transparent-spend-preflight'
import { closeAllPopupWindows } from './window-manager'
import { pendingRequestsManager } from './pending-requests'
import { getApprovalContext, estimateApprovalFee } from './approval-context'
import { SecureStorage } from '../core/wallet/secure-storage'
import { needsUnlock } from '../lib/lock-utils'
import { transactionMonitor } from './transaction-monitor'
import { zcashTxMonitor, computeExpiryHeight } from './zcash-tx-monitor'
import {
  appendDiagnosticLog,
  formatLogError,
  handleDiagnosticLogMessage,
  logDebugTiming,
  logger,
  traceDebugStage
} from '@/lib/logger'
import { syncJobStore } from '@/lib/sync-job-store'
import { toHardwarePcztError } from '@/core/zcash/hardware-pczt'
import { formatHardwareSigningError } from '@/lib/hardware-signing-error'
import { hasWalletDb, loadTransactions, observeLegacyTransactionCommits } from '@/lib/indexed-db'
import { isExternalActivityReceipt } from '@/core/activity/activity-notification'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { observeTransactionGraphCommits } from '@/infrastructure/persistence/repositories/indexed-db-transaction-repository'
import { ACTIVITY_RECEIPTS_ALARM, ActivityNotifications } from './activity-notifications'
import {
  useWalletStore,
  prepareWalletStoreForUse,
  rehydrateWalletStore,
  waitForHydration,
  flushWalletStore
} from '@/store/wallet-store'
import { transactionRecorder } from './transaction-recorder'
import { useAccountDataStore } from '@/store/account-data-store'
import {
  syncScheduler,
  SYNC_KEEPALIVE_ALARM,
  withSyncPriority,
  withTxSyncPause
} from './sync-scheduler'
import {
  catchUpAfterOnChainTx,
  markWalletNeedsCatchUp,
  refreshAfterOnChainBroadcast
} from './tx-sync'
import { getRetryableWalletRpcUserMessage } from '@/core/zcash/wallet-rpc-errors'
import {
  clearPreparedHardwareSignRequest,
  consumePreparedHardwareSignRequest,
  hardwareSignRequestDeadline,
  isHardwareSignRequestFresh,
  readHardwareSignRequest,
  writePreparedHardwareSignRequest,
  type HardwareSignKind
} from '@/lib/hardware-tab'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { WalletCleanupCoordinator } from './wallet-cleanup'
import {
  getShieldableTransparentBalance,
  hasEnoughTransparentBalanceToShield,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import type {
  TransactionStatusUpdatedMessage,
  ZcashTxCompletedMessage
} from '@/types/transaction-messages'
import { initializeExtensionUpdates, refreshExtensionUpdateNotice } from './extension-update'
import type { Network, QuoteBinding, SendTransactionParams, TransactionType } from '@/types'
import { isIntentsSettledTransaction } from '@/lib/cross-chain-transaction'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import {
  buildAccountKey,
  isAccountScopeForNetwork,
  resolveAccountScope,
  type AccountScope
} from '@/core/wallet/account-scope'
import {
  applyZeroIndexerOptionsToActiveWorker,
  closeNymTunnelInOffscreen,
  forwardKeyringRpcToOffscreen,
  forwardNymPrivateFetchToOffscreen,
  getWorkerClient,
  prewarmNymTunnelInOffscreen
} from '@/core/worker/client'
import { createNymPrewarmTrigger } from '@/core/nym/prewarm'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import {
  isNymRouteGroup,
  nymPrewarmOrigins,
  nymRoutedCategories
} from '@/core/nym/private-broadcast-protocol'
import { readNymRouting } from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { createNymRoutingSettings } from './nym-routing-settings'
import {
  NYM_TUNNEL_STATUS_MESSAGE,
  NYM_TUNNEL_STATUS_STORAGE_KEY,
  parseNymTunnelStatus
} from '@/core/nym/tunnel-status'
import {
  NYM_PRIVATE_FETCH_MESSAGE,
  parseNymRelayRequest,
  setNymPrivateFetchRelay,
  type NymRelayReply
} from '@/core/nym/private-fetch-relay'
import {
  addCustomZeroIndexerNode,
  getZeroIndexerBroadcastOptions,
  getZeroIndexerNodeStatus,
  removeCustomZeroIndexerNode,
  selectZeroIndexerNode
} from './zero-indexer-node-settings'
import {
  readZeroIndexerEnabled,
  writeZeroIndexerEnabled
} from '@/infrastructure/chains/zero-indexer-preferences'
import {
  isTransactionSubmissionUnknown,
  isZcashPreBroadcastError,
  requireSuccessfulTransfer
} from '@/core/zcash/transfer-result'
import { encodeWorkerRpcError } from '@/core/worker/rpc-errors'
import { CredentialAuthenticationError } from '@/infrastructure/keyring/credential-envelope-authentication'
import {
  SETTINGS_STORAGE_KEY,
  resolvePersistedAutoLockMs,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/lib/wallet-settings-storage'
import {
  findChainEndpointOverride,
  getChainEndpointRuntimeKey,
  getActiveChainEndpointSettings,
  type ChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import {
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog
} from '@/core/chains/evm-runtime-config'
import { AutoLockCoordinator, WALLET_AUTO_LOCK_ALARM } from './auto-lock'
import { credentialLifecycle } from './credential-lifecycle'
import { credentialSession } from './credential-session'
import { switchActiveAccountPersistently } from './account-switch'
import {
  getContentScriptSenderOrigin,
  getOwnExtensionSenderContext,
  hasExactRuntimeKeys,
  isOwnExtensionRouteSender,
  isRuntimeRecord,
  isTrustedRuntimeMessageSender,
  isTrustedExtensionSender,
  parseDAppRuntimeRequestMessage,
  parseTrustedExtensionRuntimeMessage,
  parseWorkerRpcRuntimeMessage
} from '@/lib/runtime-message-security'
import { authorizeMultichainExtensionCommand } from './multichain-rpc-policy'
import {
  BackgroundEvmTransactionMonitor,
  EVM_TRANSACTION_MONITOR_ALARM
} from './evm-transaction-monitor'
import { createBackgroundEvmPortfolioCoordinator } from './evm-portfolio'
import { BalanceStore } from '@/store/balance/background'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { ChromeDetectedNearAssetCatalogRepository } from '@/infrastructure/chains/near/near-detected-asset-catalog'
import { createBackgroundActivityCoordinator } from './activity'
import {
  discoverZcashTransparentReceipts,
  readZcashTransparentDiscoveries,
  refreshZcashReceiveConfirmations
} from './zcash-receive-confirmations'
import {
  observeActivityReceipts,
  observePortfolioBalances,
  setObservationPriceReader
} from './analytics/observations'
import {
  createBackgroundRheaSwapService,
  readBackgroundRheaSwapCatalog,
  prewarmBackgroundRheaSwapCatalog,
  getCachedBackgroundRheaSwapTokens,
  readRheaZcashTransferDeadline,
  recoverRheaWithdrawActivity
} from './rhea-swap'
import { getSafeRheaSwapRuntimeErrorMessage } from '@/core/services/rhea-swap/rhea-swap-error'
import { resolveRheaSwapCanonicalAssetId } from '@/core/services/rhea-swap/rhea-swap-asset-identity'
import { isNearIncognitoQuoteSender } from '@/core/chains/near/near-incognito-move'
import {
  assertPrivateQuoteRoute,
  getPrivateWithdrawAsset,
  isPrivateWithdrawPurpose,
  RHEA_SWAP_CHAIN_CATALOG,
  parseRheaSwapQuoteRequest,
  toRheaSwapProtocolRequest,
  type PrivateQuotePurpose
} from '@/core/services/rhea-swap/rhea-swap-model'
import {
  isRheaIntentsRoute,
  parseRheaSwapTransactionBinding,
  parseTransactionId,
  type RheaSwapTransactionBinding,
  type TransactionGraph
} from '@/core/transactions/domain'
import {
  RHEA_SWAP_TRANSACTION_MONITOR_ALARM,
  RheaSwapTransactionMonitor,
  recoverSignedRheaSwaps,
  recoverSignedRheaSwapsAndPoll,
  scheduleRheaSwapTransactionMonitorRetry
} from './rhea-swap-transaction-monitor'
import { prepareRheaSwapZcashDestinationCatchUp } from './rhea-swap-zcash-sync'
import { createBackgroundRheaSwapEvmSignatureCoordinator } from './rhea-swap-evm-signature'
import {
  createBackgroundRheaSwapSolanaCoordinator,
  type RheaSwapSolanaCoordinator
} from './rhea-swap-solana'
import {
  createBackgroundRheaSwapNearCoordinator,
  type RheaSwapNearCoordinator
} from './rhea-swap-near'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId, type ChainAccount } from '@/core/accounts/domain'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry,
  getBitcoinChainId,
  getZcashChainId,
  parseAssetId,
  parseChainId,
  type AssetDefinitionInput
} from '@/core/chains/registry'

import {
  computeEvmSigningPayloadFingerprint,
  createConfiguredEvmRpcClient,
  EvmRpcError,
  EvmTransactionError,
  type EvmSigningPreparePayload,
  ChromeSessionEvmPendingTransferStore,
  type PeaEvmExecutionAccount,
  type DetectedEvmAssetCoordinator,
  type UserEvmAssetCoordinator
} from '@/infrastructure/chains/evm'
import { estimateEvmFirstConfirmation } from './evm-confirmation-estimate'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import {
  createBackgroundEvmTransferRuntime,
  hasBackgroundEvmTransferCapability,
  type BackgroundEvmTransferRouter
} from './evm-transfer'

import { CONFIDENTIAL_FUNDING_MONITOR_ALARM } from './confidential-funding'
import type { ConfidentialFundingCoordinator } from './confidential-funding-coordinator'
import type { NativeZecIntentsSwapReview } from '@/core/services/native-zec-intents-swap'
import { markNativeZecIntentsSwapTerminal } from './native-zec-intents-swap'
import { ChromeConfidentialFundingStore } from './confidential-funding-store'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import {
  applyTokenDisplayPolicy,
  isPortfolioTokenVisible,
  type TokenDisplayPolicy,
  type PortfolioScope
} from '@/core/portfolio'
import { mapEvmWalletRuntimeError } from './evm-wallet-runtime-error'
import {
  isNewWalletFamilyEnabled,
  resolveBitcoinFeatureRuntimePolicy,
  resolveEvmFeatureRuntimePolicy,
  resolveNearFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import { accountContextTransition } from './account-context-transition'
import { createBackgroundAdditionalReceiveTargetsCoordinator } from './receive-targets'
import { createBackgroundAccountNetworksCoordinator } from './account-networks'
import { WalletDAppConnectionCoordinator } from './wallet-dapp-connection'
import {
  CurrentDAppEvmNetworkCoordinator,
  initializeEvmSiteNetworks,
  type CurrentDAppEvmNetworkSelectionContext,
  type CurrentDAppEvmNetworkState
} from './wallet-dapp-evm-networks'
import { createBackgroundEvmDAppHandler, registerEvmDAppSendQueueNotification } from './evm-dapp'
import { EvmDAppNetworkSwitchCoordinator } from './evm-dapp-network-switch'
import { EvmDAppOriginRuntime } from './evm-dapp-origin-runtime'
import {
  type ParsedEip1193ChainRequest,
  Eip1193ProviderError,
  toEip1193ErrorShape,
  type EvmDAppRuntimeMethod
} from '@/core/dapp/eip1193'
import { createBackgroundBitcoinDAppHandler } from './bitcoin-dapp'
import {
  BitcoinProviderError,
  toBitcoinProviderErrorShape,
  type BitcoinDAppRuntimeMethod
} from '@/core/dapp/bitcoin-provider'
import {
  NativeTransferProviderError,
  toNativeTransferProviderErrorShape,
  type NearDAppRuntimeMethod,
  type SolanaDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import { createBackgroundSolanaDAppHandler } from './solana-dapp'
import { createBackgroundNearDAppHandler } from './near-dapp'
import {
  BackgroundMultichainSessionDAppHandler,
  toCaip25ErrorShape
} from './multichain-session-dapp-handler'
import { readFirstPartyDAppSessionSnapshot } from './first-party-dapp-session'
import { caip25SessionAllowsMethod, type Caip25RuntimeMethod } from '@/core/dapp/caip25'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { isExplicitMultichainConnectRequest } from './dapp-unlock-policy'
import {
  addSoftwareWallet,
  generateAddWalletMnemonic,
  generatePrimaryWalletMnemonic,
  previewSoftwareWalletAddresses,
  provisionPrimarySoftwareWallet,
  type SoftwareWalletProvisioningMode
} from './software-wallet-provisioning'
import { provisionKeystoneHardware, provisionLedgerHardware } from './hardware-wallet-provisioning'
import {
  importPrivateKeyNearAccounts,
  importSoftwareNearAccounts,
  nearSelectionFromMessage
} from './near-multi-account-import'
import {
  exportPrivateKey,
  importPrivateKeyWallet,
  previewPrivateKeyWallet
} from './private-key-wallet'
import {
  BackgroundBitcoinTransactionMonitor,
  BITCOIN_TRANSACTION_MONITOR_ALARM
} from './bitcoin-transaction-monitor'
import {
  BackgroundNearIntentsTransactionMonitor,
  NEAR_INTENTS_TRANSACTION_MONITOR_ALARM
} from './near-intents-transaction-monitor'
import {
  createBackgroundBitcoinTransferController,
  hasBackgroundBitcoinTransferCapability,
  reloadBackgroundBitcoinRuntime
} from './bitcoin-transfer'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { mapBitcoinWalletRuntimeError } from './bitcoin-wallet-runtime-error'
import { ChromeSessionBitcoinPendingTransferStore } from '@/infrastructure/chains/bitcoin'
import {
  ChainEndpointSettingsCoordinator,
  resolveConfiguredBitcoinRpcUrl
} from './chain-endpoint-settings'

import { ChromeSessionSolanaPendingTransferStore } from '@/infrastructure/chains/solana'
import { ChromeSessionNearPendingTransferStore } from '@/infrastructure/chains/near'

import { validateVotingDecisions } from '@/lib/voting'

import { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import type { NetworkAccountMetadataInput } from '@/infrastructure/keyring/network-account-metadata-coordinator'
import {
  NEAR_CHAIN_FEATURE_FLAG,
  SOLANA_CHAIN_FEATURE_FLAG
} from '@/config/multichain-feature-flags'
import { deriveSoftwareEd25519NetworkMetadata } from './software-ed25519-metadata'
import { connectionHasEvmAuthorization, dappManager } from '@/core/dapp/dapp-manager'
import {
  DAppExecutionModeConfirmationRequiredError,
  DAppExecutionModeTransitionCoordinator,
  accountCanCompleteIncognitoSetup,
  parseDAppExecutionModeScope,
  type DAppExecutionMode,
  type DAppExecutionModeScope,
  type DAppExecutionModeState
} from '@/core/dapp/dapp-execution-mode'
import {
  dappExecutionModeCoordinator,
  dappExecutionModeRequestGate,
  readAccountIncognitoSetup
} from './dapp-execution-mode'
import { createSolanaWalletRuntimeError } from '@/core/chains/solana'
import { mapSolanaWalletRuntimeError } from './solana-wallet-runtime-error'
import { createBackgroundSolanaTransferController } from './solana-transfer'
import {
  createBackgroundNativeTransactionMonitor,
  NEAR_TRANSACTION_MONITOR_ALARM,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from './native-transaction-monitor'
import { createNearWalletRuntimeError } from '@/core/chains/near'
import { mapNearWalletRuntimeError } from './near-wallet-runtime-error'
import { createBackgroundNearTransferController } from './near-transfer'
import { hasKeystoneWalletMissingNetworkProjection } from '@/store/wallet-network-projection'
import {
  configureLedgerSigningCoordinator,
  registerLedgerSigningTabLifecycle,
  getLedgerSigningRequest,
  submitLedgerSigningResponse,
  cancelLedgerSigning,
  cancelAllLedgerSigning
} from './ledger-signing-coordinator'
import {
  cancelAllKeystoneEvmSigning,
  cancelKeystoneEvmSigning,
  getKeystoneEvmSigningRequest,
  registerKeystoneEvmSigningTabLifecycle,
  submitKeystoneEvmSigningResponse
} from './keystone-evm-message-signing'
import { readLedgerProvisioningCredential } from './ledger-signing-bridge'

import type { ChromeTokenVisibilityRepository } from '@/infrastructure/portfolio/chrome-token-visibility'
import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import { createBackgroundUserEvmAssetRuntime } from './user-evm-assets'
import type { SwapToken } from '@/core/services/intents-api'
import { ASSET_PRICE_ALARM, ASSET_PRICE_PORT } from '@/core/prices/asset-price-channel'
import { createBackgroundAssetPriceStore } from '@/store/price/background'
import { backgroundSwapTokenCatalog, SWAP_CATALOG_REFRESH_ALARM } from './swap-token-catalog'
import {
  resolveManagedIntentsAssets,
  resolveSwapTokenAssetIds
} from '@/core/services/intents-managed-assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'
import { MAINNET_STARTER_PORTFOLIO_ASSET_IDS } from '@/core/chains/registry/product-chain-definitions'
import {
  createIntentsWalletAssetCatalog,
  resolveIntentsWalletAsset,
  type IntentsProtocolAssetPriceMapping
} from '@/core/services/intents-wallet-assets'

import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import {
  applyExtensionDisplayMode,
  enqueueExtensionDisplayModeUpdate,
  getAppliedSidePanelMode,
  initializeExtensionDisplayMode,
  persistSidePanelMode
} from './extension-display-mode'
import { computePassiveSyncDelayMinutes, shouldRequestPeriodicSync } from './passive-sync-policy'
import { fetchZcashChainTip } from '@/infrastructure/chains/zcash/zcash-chain-tip'
import { DedupPromise, SerialTaskQueue, TimeoutError, withTimeout } from '@/lib/async-utils'

import {
  refreshRpcEndpointRegistry,
  RPC_REGISTRY_CACHE_KEY,
  syncActiveRpcEndpointPreferencesFromStorage
} from '@/infrastructure/chains/rpc-endpoints'

// Background txid lookups reach the offscreen tunnel directly instead of messaging themselves.
if (NYM_PRIVATE_BROADCAST.available) setNymPrivateFetchRelay(forwardNymPrivateFetchToOffscreen)

const MULTICHAIN_WORKER_RPC_METHODS = new Set(['multichain.execute', 'multichain.abort'])
if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__) {
  MULTICHAIN_WORKER_RPC_METHODS.add('multichain.conformance-execute')
  MULTICHAIN_WORKER_RPC_METHODS.add('multichain.conformance-restart')
}

const runtimeNetworkReady = initializeRuntimeNetwork()

const evmFeatureRuntimePolicy = resolveEvmFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__)
const bitcoinFeatureRuntimePolicy = resolveBitcoinFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
)
const solanaBetaEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(SOLANA_CHAIN_FEATURE_FLAG)
const nearBetaEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(NEAR_CHAIN_FEATURE_FLAG)

function areSolanaOperationsEnabled(): boolean {
  return resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
}

function areNearOperationsEnabled(): boolean {
  return resolveNearFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
}

let evmTransactionMonitor: BackgroundEvmTransactionMonitor | null = null
let bitcoinTransactionMonitor: BackgroundBitcoinTransactionMonitor | null = null
let nearIntentsTransactionMonitor: BackgroundNearIntentsTransactionMonitor | null = null
type NativeTransactionMonitor = ReturnType<typeof createBackgroundNativeTransactionMonitor>
let solanaTransactionMonitor: NativeTransactionMonitor | null = null
let nearTransactionMonitor: NativeTransactionMonitor | null = null

type EnabledPrivateKeyChainFamily = 'eip155' | 'bip122' | 'solana' | 'near'

function resolveEnabledPrivateKeyChainFamily(value: unknown): EnabledPrivateKeyChainFamily {
  if (
    (value === 'eip155' || value === 'bip122' || value === 'solana' || value === 'near') &&
    isNewWalletFamilyEnabled(value, __ENABLED_CHAIN_FEATURE_FLAGS__)
  )
    return value
  throw new Error('Private-key chain is not enabled in this build')
}

function resolveEnabledPrivateKeyExportChainId(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Private-key export chain is invalid')
  if (value.startsWith('solana:')) resolveEnabledPrivateKeyChainFamily('solana')
  if (value.startsWith('near:')) resolveEnabledPrivateKeyChainFamily('near')
  return value
}
let evmPortfolioConformanceCoordinator: ReturnType<
  typeof createBackgroundEvmPortfolioCoordinator
> | null = null
const balanceStore = new BalanceStore({
  bitcoinAddressBalancesEnabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
  ready: () => multichainStartupReady,
  hasUnlockSession: () =>
    networkRestartRequired || walletLockCleanupPending
      ? Promise.resolve(false)
      : credentialSession.hasUnlockSession(),
  readConfidentialSource: () => confidentialFundingCoordinator,
  readTokenDisplayPolicy,
  readAssetInventory: model => ({
    userAssets: userEvmAssetRecords,
    detectedAssets: detectedEvmAssetRecords,
    protocolAssets: Object.freeze([
      ...intentsProtocolAssets,
      ...(confidentialFundingCoordinator?.getPortfolioAssetDefinitions(model) ?? [])
    ])
  }),
  discoverTokens: refreshDetectedEvmAssetsForActiveAccount,
  observe: model => {
    void assetPriceStore.then(store => store.onPortfolioChanged()).catch(() => {})
    void readAssetPrices()
      .then(prices => observePortfolioBalances(model, prices))
      .catch(() => {})
  }
})
let activityCoordinator!: ReturnType<typeof createBackgroundActivityCoordinator>
const walletStorageRepository = new IndexedDbStorageV2Repository()
async function readActiveWalletScope() {
  if (networkRestartRequired) return null
  const active = (await readActiveStorageV2Snapshot(walletStorageRepository))?.manifest
    .activeAccount
  return active ? { ...active, network: DEFAULT_NETWORK } : null
}
const activityNotifications = new ActivityNotifications({
  activeScope: readActiveWalletScope,
  hasUnlockSession: () =>
    walletLockCleanupPending ? Promise.resolve(false) : credentialSession.hasUnlockSession(),
  assetMetadata: assetId =>
    userEvmAssetRecords.find(asset => asset.assetId === assetId)?.metadata ??
    detectedEvmAssetRecords.find(asset => asset.assetId === assetId)?.metadata,
  readActivity: async (refresh, scope) => {
    if (!refresh)
      return activityCoordinator.readActive({ accountMode: 'all', includeSupplemental: false })
    await rehydrateWalletStore()
    const { network, keyDomainId, accountId } = scope
    const account = useWalletStore.getState().getAccount(keyDomainId, accountId)
    const snapshot = await readActiveStorageV2Snapshot(walletStorageRepository)
    const storedChains = (snapshot?.chainAccounts ?? [])
      .filter(
        chain => chain.scope.keyDomainId === keyDomainId && chain.scope.accountId === accountId
      )
      .map(chain => chain.scope.chainId)
    const customEvm = resolveEvmNetworkCatalog(network, getActiveChainEndpointSettings()).filter(
      chain => chain.source === 'custom'
    )
    const chainIds = createBuildFeatureGatedChainRegistry(
      createInitialProductChainRegistry(network, customEvm)
    )
      .list()
      .filter(chain => {
        if (account && !isAccountChainEnabled(account, network, chain.family, chain.id))
          return false
        return (
          storedChains.includes(chain.id) ||
          (chain.family === 'evm' && storedChains.some(id => id.startsWith('eip155:'))) ||
          (chain.family === 'zcash' && Boolean(account))
        )
      })
      .map(chain => chain.id)
    const zcashChainId = getZcashChainId(network)
    if (account && chainIds.some(chainId => chainId === zcashChainId)) {
      const syncJob = await syncJobStore.get(keyDomainId, network).catch(() => null)
      if (syncJob?.status === 'completed') {
        activityNotifications.historyRead(scope, zcashChainId, 'shield')
      }
    }
    const activity = await activityCoordinator.readActive({ accountMode: 'all', chainIds })
    if (!activity) return null
    const enabled = new Set(chainIds)
    return {
      ...activity,
      items: activity.items.filter(
        item =>
          !isExternalActivityReceipt(item) ||
          item.segments.some(
            segment => segment.target.kind === 'onchain' && enabled.has(segment.target.chainId)
          )
      )
    }
  }
})

async function refreshLegacySwapReceipt(
  scope: AccountScope,
  binding: QuoteBinding,
  hash: string
): Promise<void> {
  if (
    networkRestartRequired ||
    !isAccountScopeForNetwork(scope, DEFAULT_NETWORK) ||
    !binding.recipient ||
    binding.recipientType === 'CONFIDENTIAL_INTENTS'
  ) {
    return
  }
  let chainId = binding.destinationChain?.includes(':') ? binding.destinationChain : undefined
  if (!chainId && binding.destinationAsset) {
    const assetId = resolveRheaSwapCanonicalAssetId(binding.destinationAsset, DEFAULT_NETWORK)
    if (assetId) chainId = parseAssetId(assetId).chainId
  }
  if (!chainId) return
  await activityCoordinator?.refreshSwapReceipt(
    { keyDomainId: parseKeyDomainId(scope.walletId), accountId: parseAccountId(scope.accountId) },
    chainId,
    binding.recipient,
    hash
  )
}

function readSwapDestinationReceipt(graph: TransactionGraph) {
  const binding = graph.root.intent?.protocol
  if (
    graph.root.kind !== 'swap' ||
    graph.root.status === 'failed' ||
    !binding ||
    (binding.provider === 'rhea-cross-chain-dex' && !isRheaIntentsRoute(binding.router))
  ) {
    return null
  }
  const { chainId, recipient } = binding.destination
  const destination = graph.segments.find(
    segment =>
      segment.role === 'destination' &&
      segment.target.kind === 'onchain' &&
      segment.target.chainId === chainId &&
      segment.status !== 'failed'
  )
  const hash = destination?.evidence?.transactionHash
  if (!hash) return null
  return { chainId, recipient, hash }
}

transactionMonitor.setSwapReceiptRefresher(refreshLegacySwapReceipt)
observeTransactionGraphCommits((network, graph, previous) => {
  void activityNotifications.observeGraph(network, graph, previous).catch(() => {})
  if (networkRestartRequired || network !== DEFAULT_NETWORK) return
  const receipt = readSwapDestinationReceipt(graph)
  if (!receipt) return
  const prior = previous && readSwapDestinationReceipt(previous)
  if (
    prior?.hash === receipt.hash &&
    prior.chainId === receipt.chainId &&
    prior.recipient === receipt.recipient
  ) {
    return
  }
  void activityCoordinator
    ?.refreshSwapReceipt(graph.root.scope, receipt.chainId, receipt.recipient, receipt.hash)
    .catch(() => {})
})
observeLegacyTransactionCommits((accountKey, previous, current) => {
  const scope = resolveAccountScope({ accountKey }, useWalletStore.getState().wallets)
  if (!scope || !isAccountScopeForNetwork(scope, DEFAULT_NETWORK)) return
  const before = new Map(previous.map(transaction => [transaction.id, transaction]))
  for (const transaction of current) {
    const binding = transaction.quoteBinding
    const hash = transaction.destinationTxHash
    if (
      transaction.network !== DEFAULT_NETWORK ||
      transaction.type !== 'swap' ||
      transaction.status === 'failed' ||
      !hash ||
      binding?.provider !== 'rhea-cross-chain-dex' ||
      !binding.router ||
      !isRheaIntentsRoute(binding.router)
    ) {
      continue
    }
    const prior = before.get(transaction.id)
    if (prior?.destinationTxHash === hash && prior.status !== 'failed') continue
    void refreshLegacySwapReceipt(scope, binding, hash).catch(() => {})
  }
  void Promise.resolve()
    .then(() =>
      activityNotifications.observeZcash(
        {
          network: DEFAULT_NETWORK,
          keyDomainId: parseKeyDomainId(scope.walletId),
          accountId: parseAccountId(scope.accountId)
        },
        previous,
        current
      )
    )
    .catch(() => {})
})
const assetPriceStore = runtimeNetworkReady.then(network =>
  createBackgroundAssetPriceStore(network, () => balanceStore.readCachedActive())
)
const readAssetPrices = () => assetPriceStore.then(store => store.readCached())
setObservationPriceReader(readAssetPrices)
const rheaSwapService =
  DEFAULT_NETWORK === 'mainnet'
    ? createBackgroundRheaSwapService(resolvePrivateWithdrawRefundAddress)
    : null
const combinedSwapRepository = new IndexedDbTransactionRepository()
const combinedEvmSwap = new CombinedEvmSwap({
  router: () => evmTransferRouter,
  quote: rheaSwapService,
  readAccount: async () => {
    const active = await readActiveWalletScope()
    return {
      network: DEFAULT_NETWORK,
      walletId: active?.keyDomainId ?? null,
      accountId: active?.accountId ?? null,
      unlockEpoch:
        !active || networkRestartRequired || walletLockCleanupPending
          ? null
          : await credentialSession.getUnlockEpoch()
    }
  },
  readGraph: (scope, id) => combinedSwapRepository.get(scope, parseTransactionId(id)),
  validateQuote: async (binding, executionMode) => {
    await requireCurrentPrivateSwapQuote(binding.quoteHandle, executionMode, binding)
  },
  checkApproval: async (scope, chainId) => {
    await evmTransactionMonitor?.pollApprovalScope(chainId, scope)
  },
  schedule: async () => {
    if (!(await chrome.alarms.get(COMBINED_EVM_SWAP_ALARM))) {
      await chrome.alarms.create(COMBINED_EVM_SWAP_ALARM, { delayInMinutes: 0.5 })
    }
  }
})
const rheaSwapTransactionMonitor = rheaSwapService
  ? new RheaSwapTransactionMonitor(rheaSwapService, {
      loadZcashAccountScopes: getZcashAccountScopes,
      recoverWithdrawActivity: recoverRheaWithdrawActivity,
      recheckEvmTransactions: async () => {
        await evmTransactionMonitor?.init()
      },
      revealDestinationAsset: revealSettledSwapDestinationAsset,
      prepareZcashDestinationCatchUp: scope =>
        prepareRheaSwapZcashDestinationCatchUp(scope, {
          getNetwork: () => backgroundZcashWalletRuntime.getNetwork(),
          accountExists: (walletId, accountId) =>
            Boolean(useWalletStore.getState().getAccount(walletId, accountId)),
          getActiveScope: () => {
            const state = useWalletStore.getState()
            return {
              network: state.currentNetwork,
              walletId: state.currentWalletId,
              accountId: state.currentAccountId
            }
          },
          markNeedsCatchUp: markWalletNeedsCatchUp,
          catchUp: catchUpAfterOnChainTx,
          onCatchUpError: error => {
            console.warn('[RHEA Swap Monitor] Zcash destination catch-up failed', {
              errorName: error instanceof Error ? error.name : 'UnknownError'
            })
          }
        }),
      refreshPortfolio: async ({ scope, chainIds }) => {
        await balanceStore.invalidate({ network: DEFAULT_NETWORK, ...scope }, chainIds)
      }
    })
  : null
const rheaSwapEvmSignatureCoordinator = rheaSwapService
  ? createBackgroundRheaSwapEvmSignatureCoordinator(
      rheaSwapService,
      new EvmMultichainSigningClient({ credentials: credentialSession })
    )
  : null
let userEvmAssetCoordinator: UserEvmAssetCoordinator | null = null
let detectedEvmAssetCoordinator: DetectedEvmAssetCoordinator | null = null
let tokenVisibility: ChromeTokenVisibilityRepository | null = null
let userEvmAssetRecords: readonly UserEvmAssetRecord[] = Object.freeze([])
let detectedEvmAssetRecords: readonly DetectedEvmAssetRecord[] = Object.freeze([])
let additionalReceiveTargetsCoordinator!: ReturnType<
  typeof createBackgroundAdditionalReceiveTargetsCoordinator
>
let accountNetworksCoordinator!: ReturnType<typeof createBackgroundAccountNetworksCoordinator>

async function readDirectoryNearPrivateExecutionAddress(
  keyDomainId: string,
  accountId: string,
  chainId: string
): Promise<string | null> {
  try {
    const catalog = await accountNetworksCoordinator.readCatalog({ deriveMissingAddresses: true })
    const address = catalog?.accounts
      .find(item => item.walletId === keyDomainId && item.accountId === accountId)
      ?.networks.find(network => network.chainId === chainId)?.privateExecutionAddress
    return typeof address === 'string' && /^[0-9a-f]{64}$/.test(address) ? address : null
  } catch {
    return null
  }
}

async function resolvePrivateWithdrawRefundAddress(scope: {
  readonly walletId: string
  readonly accountId: string
}) {
  if (!confidentialFundingCoordinator) throw new Error('Shield refund account is unavailable')
  return confidentialFundingCoordinator.resolveShieldAccountAddress({
    keyDomainId: scope.walletId,
    accountId: scope.accountId
  })
}

async function requireCurrentPrivateSwapQuote(
  quoteHandle: string,
  executionMode?: 'main' | 'private',
  binding?: RheaSwapTransactionBinding,
  executionAccount?: PeaEvmExecutionAccount
): Promise<RheaSwapTransactionBinding | undefined> {
  if (!rheaSwapService) throw new Error('RHEA Swap is unavailable')
  const quote = await rheaSwapService.readQuoteSecurityContext(quoteHandle)
  const catalog = await accountNetworksCoordinator.readCatalog()
  if (!catalog && /^[1-9]\d*$/.test(quote.request.fromChain)) {
    throw new Error('Wallet accounts are unavailable')
  }
  if (!quote.scope) {
    throw new Error('Swap quote needs to be refreshed before signing.')
  }
  const account = catalog?.accounts.find(candidate => candidate.active)
  assertPrivateQuoteRoute(
    quote.request,
    account ?? null,
    quote.scope.purpose ?? 'private-swap',
    quote.scope
  )
  const dappPrivateAccount =
    quote.scope.purpose === 'private-dapp-transfer' &&
    executionAccount?.kind === 'pea' &&
    executionAccount.address.toLowerCase() === quote.request.sender.toLowerCase()
  const expectedExecutionMode =
    quote.scope.purpose === 'public-private-send' ||
    quote.scope.purpose === 'wallet-swap' ||
    quote.scope.purpose === 'public-cross-chain-send' ||
    quote.scope.purpose === 'confidential-funding' ||
    quote.scope.purpose === 'public-private-move' ||
    dappPrivateAccount
      ? 'main'
      : 'private'
  if (
    executionMode &&
    (executionMode !== expectedExecutionMode ||
      (quote.scope.purpose === 'private-dapp-transfer' && !dappPrivateAccount))
  ) {
    throw new Error('Private quote execution mode changed. Get a new quote.')
  }
  if (binding) {
    const isCrossChainWithdraw = quote.scope.purpose === 'private-cross-chain-withdraw'
    const isSameChainWithdraw = quote.scope.purpose === 'private-transfer'
    const isWithdraw = isPrivateWithdrawPurpose(quote.scope.purpose)
    if (
      binding.quoteHandle !== quoteHandle ||
      binding.sender.toLowerCase() !== quote.request.sender.toLowerCase() ||
      binding.destination.recipient.toLowerCase() !== quote.request.recipient?.toLowerCase() ||
      (binding.balanceTransfer !== undefined && !isWithdraw) ||
      (isCrossChainWithdraw &&
        (!binding.isCrossChain ||
          binding.origin.protocolChainId !== quote.request.fromChain ||
          binding.destination.protocolChainId !== quote.request.toChain ||
          binding.origin.assetId !==
            getPrivateWithdrawAsset(quote.request.fromChain, quote.request.tokenIn)?.id ||
          binding.destination.assetId !==
            getPrivateWithdrawAsset(quote.request.toChain, quote.request.tokenOut)?.id)) ||
      (isSameChainWithdraw &&
        (binding.origin.protocolChainId !== quote.request.fromChain ||
          binding.destination.protocolChainId !== quote.request.toChain ||
          !binding.origin.chainId.startsWith('eip155:') ||
          binding.origin.chainId !== binding.destination.chainId ||
          binding.origin.assetId !== binding.destination.assetId ||
          binding.sender.toLowerCase() === binding.destination.recipient.toLowerCase())) ||
      ((isWithdraw ||
        quote.scope.purpose === 'private-cross-chain-send' ||
        quote.scope.purpose === 'private-dapp-transfer' ||
        quote.scope.purpose === 'public-private-send' ||
        quote.scope.purpose === 'public-cross-chain-send') &&
        binding.userAction !== 'transfer')
    ) {
      throw new Error('Private quote execution does not match its reviewed route.')
    }
    if (!isWithdraw) return binding
    const build = await rheaSwapService.readPreparedBuild(quoteHandle)
    const viewer = build.deposit?.viewer
    const refundAddress = await resolvePrivateWithdrawRefundAddress(quote.scope)
    if (
      build.executionId !== binding.executionId ||
      viewer?.chainFamily !== 'evm' ||
      viewer.signingMode !== 'public' ||
      viewer.walletAddress.toLowerCase() !== refundAddress.toLowerCase()
    ) {
      throw new Error('Withdraw refund account changed. Get a new quote.')
    }
    return Object.freeze({ ...binding, balanceTransfer: 'withdraw', refundDomain: 'shield' })
  }
}
let evmTransferController: ReturnType<
  typeof createBackgroundEvmTransferRuntime
>['activeController'] = null
let evmTransferRouter: BackgroundEvmTransferRouter | null = null
let confidentialFundingCoordinator: ConfidentialFundingCoordinator | null = null
const confidentialFundingStore = new ChromeConfidentialFundingStore()
let bitcoinTransferController: ReturnType<typeof createBackgroundBitcoinTransferController> | null =
  null
let solanaTransferController: ReturnType<typeof createBackgroundSolanaTransferController> | null =
  null
let rheaSwapSolanaCoordinator: RheaSwapSolanaCoordinator | null = null
let nearTransferController: ReturnType<typeof createBackgroundNearTransferController> | null = null
let rheaSwapNearCoordinator: RheaSwapNearCoordinator | null = null
let intentsProtocolAssets: readonly AssetDefinitionInput[] = Object.freeze([])
let intentsFullCatalogTokens: readonly SwapToken[] = Object.freeze([])
let intentsProtocolAssetIds: readonly string[] = Object.freeze([])
let intentsProtocolPriceMappings: readonly IntentsProtocolAssetPriceMapping[] = Object.freeze([])
let intentsProtocolAssetRefresh: Promise<void> | null = null
let intentsProtocolCatalogKey = ''
let evmDAppHandler!: ReturnType<typeof createBackgroundEvmDAppHandler>
let evmDAppOrigins: EvmDAppOriginRuntime
let bitcoinDAppHandler!: ReturnType<typeof createBackgroundBitcoinDAppHandler>
let solanaDAppHandler: ReturnType<typeof createBackgroundSolanaDAppHandler> | null = null
let nearDAppHandler: ReturnType<typeof createBackgroundNearDAppHandler> | null = null
let multichainSessionDAppHandler: BackgroundMultichainSessionDAppHandler | null = null
const chainEndpointSettingsCoordinator = new ChainEndpointSettingsCoordinator()
const evmDAppNetworkSwitchCoordinator = new EvmDAppNetworkSwitchCoordinator()

function refreshAssetPrices(assetId?: string) {
  return assetPriceStore.then(store => store.refresh(assetId))
}
const networkSwitchBitcoinDerivation = new BitcoinMultichainDerivationClient({
  credentials: credentialSession
})
const accountNetworksPeaDerivation = new EvmMultichainSigningClient({
  credentials: credentialSession
})
const networkSwitchEvmPending = new ChromeSessionEvmPendingTransferStore()
const networkSwitchBitcoinPending = new ChromeSessionBitcoinPendingTransferStore()
const networkSwitchSolanaPending = new ChromeSessionSolanaPendingTransferStore()
const networkSwitchNearPending = new ChromeSessionNearPendingTransferStore()
let networkRestartRequired = false
const NETWORK_MODE_RESTART_ALARM = 'network-mode-restart'
let multichainRuntimeKey = ''
let currentDAppEvmRuntimeGeneration = crypto.randomUUID()
let multichainRuntimeReady: Promise<void> = runtimeNetworkReady.then(() => undefined)

const walletDAppConnection = new WalletDAppConnectionCoordinator({
  getCurrentTabDApp: () => dappManager.getCurrentTabDAppForWallet(),
  getConnection: origin => dappManager.getConnection(origin),
  loadActiveAccount: () => accountNetworksCoordinator.readActiveAccount(),
  getEvmChainId: async dapp => (await evmDAppOrigins.get(dapp.origin)).getCaip2ChainId(),
  getZcashChainId: () => getZcashChainId(DEFAULT_NETWORK),
  connectEvm: async origin =>
    (await evmDAppOrigins.get(origin)).connectCurrentAccountToDApp(origin),
  connectZcash: origin => dappHandler.connectCurrentAccountToDApp(origin),
  connectSession: (origin, chainIds, account) =>
    dappManager.addCaip25AuthorizedAccount(origin, chainIds, account),
  notifyChainAccountsChanged: async (origin, chainIds) => {
    const evm = await evmDAppOrigins.get(origin)
    if (chainIds.includes(evm.getCaip2ChainId())) {
      await evm.notifyAccountsChanged(origin)
    }
    if (chainIds.includes(getBitcoinChainId(DEFAULT_NETWORK))) {
      await bitcoinDAppHandler.notifyAccountsChanged(origin)
    }
    if (
      solanaDAppHandler &&
      chainIds.includes(resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
    ) {
      await solanaDAppHandler.notifyAccountsChanged(origin)
    }
    if (
      nearDAppHandler &&
      chainIds.includes(resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
    ) {
      await nearDAppHandler.notifyAccountsChanged(origin)
    }
  },
  notifySessionChanged: async origin => {
    await multichainSessionDAppHandler?.notifySessionChanged(origin)
  },
  runActiveOperation: async operation => {
    await rehydrateWalletStore()
    await multichainRuntimeReady
    return accountContextTransition.runActiveOperation(operation)
  }
})

const currentDAppEvmNetworks = new CurrentDAppEvmNetworkCoordinator({
  read: async (): Promise<CurrentDAppEvmNetworkState | null> => {
    await rehydrateWalletStore()
    const dapp = await dappManager.getCurrentTabDApp()
    if (!dapp) return null
    const wallet = useWalletStore.getState()
    const active = await accountNetworksCoordinator.readActiveAccount()
    const networkState = await dappManager.getEvmNetworkState(dapp.origin)
    if (
      !active ||
      !networkState ||
      !wallet.currentWalletId ||
      !wallet.currentAccountId ||
      wallet.currentNetwork !== DEFAULT_NETWORK ||
      active.reference.walletId !== wallet.currentWalletId ||
      active.reference.accountId !== wallet.currentAccountId
    )
      return null
    const sourceChainId = (await evmDAppOrigins.get(dapp.origin)).getCaip2ChainId()
    if (!active.chainIds.includes(sourceChainId)) return null
    const authorization = await dappManager.getChainAuthorization(dapp.origin, sourceChainId)
    if (
      !authorization?.accounts.some(
        ref => ref.walletId === wallet.currentWalletId && ref.accountId === wallet.currentAccountId
      )
    )
      return null
    const unlockEpoch = await credentialSession.getUnlockEpoch()
    if (!unlockEpoch) return null
    const catalog = resolveEvmNetworkCatalog(
      DEFAULT_NETWORK,
      await chainEndpointSettingsCoordinator.read()
    )
    const options = catalog
      .filter(network => active.chainIds.includes(network.chainId))
      .filter(
        network =>
          !dapp.caip25Session ||
          dapp.caip25Session.scopes.some(
            scope =>
              scope.chainId === network.chainId &&
              (scope.accounts === undefined ||
                scope.accounts.some(
                  ref =>
                    ref.walletId === wallet.currentWalletId &&
                    ref.accountId === wallet.currentAccountId
                ))
          )
      )
      .map(({ chainId, displayName, iconChain }) => ({ chainId, displayName, iconChain }))
    return {
      origin: dapp.origin,
      activeChainId: sourceChainId,
      options,
      selectionContext: {
        origin: dapp.origin,
        walletId: wallet.currentWalletId,
        accountId: wallet.currentAccountId,
        networkMode: DEFAULT_NETWORK,
        activeChainId: sourceChainId,
        authorizationRevision: await dappManager.getAuthorizationRevision(dapp.origin),
        authorizationSnapshot: JSON.stringify(authorization),
        unlockEpoch,
        runtimeKey: currentDAppEvmRuntimeGeneration
      }
    }
  },
  commit: (chainId, context, validate) =>
    commitEvmDAppActiveChain(
      chainId,
      context.origin,
      true,
      context.activeChainId,
      context.authorizationRevision,
      validate
    )
})

async function notifyEvmAccountsChanged(): Promise<void> {
  const connections = await dappManager.getAllConnections()
  await Promise.allSettled(
    connections.filter(connectionHasEvmAuthorization).map(async connection => {
      const handler = await evmDAppOrigins.get(connection.origin)
      await handler.notifyAccountsChanged(connection.origin)
    })
  )
}

async function notifyEvmSiteChainChanged(origin: string, previousChainId: string): Promise<void> {
  const handler = await evmDAppOrigins.get(origin)
  const chainId = handler.getCaip2ChainId()
  if (chainId === previousChainId) return
  await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
  await handler.notifyAccountsChanged(origin)
}

async function requireActiveDAppExecutionModeScope(): Promise<DAppExecutionModeScope> {
  const account = await accountNetworksCoordinator.readActiveAccount()
  if (!account) throw new Error('No active wallet account')
  return Object.freeze({
    network: DEFAULT_NETWORK,
    keyDomainId: account.reference.walletId,
    accountId: account.reference.accountId
  })
}

async function notifyDAppExecutionModeChanged(
  scope: DAppExecutionModeScope,
  state: DAppExecutionModeState
): Promise<void> {
  dappHandler.cancelPendingApprovalsForContext(scope.keyDomainId, scope.accountId, 'evm')
  void multichainStartupReady
    .then(() => multichainRuntimeReady)
    .then(() =>
      accountContextTransition.runActiveOperation(async () => {
        const active = await requireActiveDAppExecutionModeScope()
        if (
          active.network !== scope.network ||
          active.keyDomainId !== scope.keyDomainId ||
          active.accountId !== scope.accountId ||
          (await dappExecutionModeCoordinator.read(scope)).mode !== state.mode
        ) {
          return
        }
        await Promise.allSettled([
          notifyEvmAccountsChanged(),
          multichainSessionDAppHandler?.notifyAllSessionsChanged({ storedAuthorizationOnly: true })
        ])
      })
    )
    .catch(() => {})
}

const dappExecutionModeTransitionCoordinator = new DAppExecutionModeTransitionCoordinator(
  dappExecutionModeCoordinator,
  {
    count: async scope => {
      const inMemory = dappHandler.countPendingApprovalsForContext(
        scope.keyDomainId,
        scope.accountId,
        'evm'
      )
      const persisted = await evmDAppOperationStore.listForScope(scope.keyDomainId, scope.accountId)
      return Math.max(inMemory, persisted.length)
    },
    cancel: async scope => {
      const inMemory = dappHandler.cancelPendingApprovalsForContext(
        scope.keyDomainId,
        scope.accountId,
        'evm'
      )
      const persisted = await evmDAppOperationStore.listForScope(scope.keyDomainId, scope.accountId)
      for (const operation of persisted) {
        await evmTransferRouter?.rejectForScope(operation.transactionId, {
          keyDomainId: parseKeyDomainId(scope.keyDomainId),
          accountId: parseAccountId(scope.accountId)
        })
        await evmDAppOperationStore.delete(operation.transactionId)
      }
      return Math.max(inMemory, persisted.length)
    }
  },
  notifyDAppExecutionModeChanged,
  dappExecutionModeRequestGate
)

async function dispatchDAppChainRequest(
  chainId: 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near',
  request: {
    readonly method: string
    readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
  },
  origin: string,
  tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string },
  expectedChainId?: string
): Promise<unknown> {
  if (chainId === 'evm') {
    const result = await evmDAppOrigins.request(
      {
        method: request.method as EvmDAppRuntimeMethod,
        ...(request.params === undefined ? {} : { params: request.params })
      },
      origin,
      tabInfo,
      async activeChainId => {
        if (expectedChainId && expectedChainId !== activeChainId) {
          throw new Eip1193ProviderError(
            4901,
            'The site network changed. Review the request again.'
          )
        }
        await assertCaip25MethodPermission(chainId, request.method, origin, activeChainId)
      }
    )
    if (
      request.method === 'eth_requestAccounts' ||
      request.method === 'wallet_requestPermissions'
    ) {
      const evm = await evmDAppOrigins.get(origin)
      if (!(await dappManager.getEvmNetworkState(origin))) {
        await dappManager.setEvmActiveChain(origin, evm.getCaip2ChainId(), {
          approve: true,
          expectedActiveChainId: null
        })
      }
    }
    if (
      request.method === 'eth_requestAccounts' ||
      request.method === 'wallet_requestPermissions' ||
      request.method === 'wallet_revokePermissions'
    ) {
      await multichainSessionDAppHandler?.notifySessionChanged(origin)
    }
    if (request.method === 'wallet_revokePermissions') evmDAppOrigins.invalidate(origin)
    return result
  }
  await assertCaip25MethodPermission(chainId, request.method, origin)
  const params = Array.isArray(request.params) ? request.params : undefined
  if (chainId === 'bitcoin') {
    return bitcoinDAppHandler.request(
      {
        method: request.method as BitcoinDAppRuntimeMethod,
        ...(params === undefined ? {} : { params })
      },
      origin,
      tabInfo
    )
  }
  if (chainId === 'solana') {
    if (!solanaDAppHandler) throw new Error('Solana dApp runtime is unavailable')
    return solanaDAppHandler.request(
      {
        method: request.method as SolanaDAppRuntimeMethod,
        ...(params === undefined ? {} : { params })
      },
      origin,
      tabInfo
    )
  }
  if (chainId === 'near') {
    if (!nearDAppHandler) throw new Error('NEAR dApp runtime is unavailable')
    return nearDAppHandler.request(
      {
        method: request.method as NearDAppRuntimeMethod,
        ...(params === undefined ? {} : { params })
      },
      origin,
      tabInfo
    )
  }
  return request.method === 'zcash_disconnect'
    ? handleDAppDisconnect(origin)
    : handleDAppRequest(request, origin, tabInfo)
}

const CAIP25_CONNECTION_METHODS = new Set([
  'zcash_requestAccounts',
  'zcash_disconnect',
  'eth_requestAccounts',
  'wallet_requestPermissions',
  'wallet_revokePermissions',
  'wallet_switchEthereumChain',
  'wallet_addEthereumChain',
  'connect',
  'requestAccounts',
  'disconnect',
  'switchNetwork',
  'switchChain'
])

async function assertCaip25MethodPermission(
  family: 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near',
  method: string,
  origin: string,
  activeEvmChainId?: string
): Promise<void> {
  if (CAIP25_CONNECTION_METHODS.has(method)) return
  const chainId =
    family === 'zcash'
      ? getZcashChainId(DEFAULT_NETWORK)
      : family === 'evm'
        ? (activeEvmChainId ?? (await evmDAppOrigins.get(origin)).getCaip2ChainId())
        : family === 'bitcoin'
          ? getBitcoinChainId(DEFAULT_NETWORK)
          : family === 'solana'
            ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
            : resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
  const session = await dappManager.getCaip25Session(origin)
  const scope = session?.scopes.find(candidate => candidate.chainId === chainId)
  if (!scope || caip25SessionAllowsMethod(session, chainId, method)) return
  const message = `${method} is not authorized for CAIP-25 scope ${chainId}.`
  if (family === 'evm') throw new Eip1193ProviderError(4100, message)
  if (family === 'bitcoin') throw new BitcoinProviderError(4100, message)
  if (family === 'solana' || family === 'near') {
    throw new NativeTransferProviderError(4100, message)
  }
  throw new Error(message)
}

async function handleEvmDAppNetworkRequest(
  requested: ParsedEip1193ChainRequest,
  origin: string,
  action: 'switch' | 'add',
  tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string }
): Promise<void> {
  const runtime = await evmDAppOrigins.get(origin)
  const networkState = await dappManager.getEvmNetworkState(origin)
  const account = useWalletStore.getState()
  const accountIdentity = [
    account.currentWalletId,
    account.currentAccountId,
    account.currentNetwork
  ]
  const sourceChainId = runtime.getCaip2ChainId()
  const sourceRuntimeKey = multichainRuntimeKey
  const sourceRuntimeGeneration = currentDAppEvmRuntimeGeneration
  const authorizationRevision = await dappManager.getAuthorizationRevision(origin)
  const authorization = JSON.stringify(
    await dappManager.getChainAuthorization(origin, sourceChainId)
  )
  if (action === 'switch') {
    const grant = await dappManager.getChainAuthorization(origin, sourceChainId)
    if (
      !grant?.accounts.some(
        ref =>
          ref.walletId === account.currentWalletId && ref.accountId === account.currentAccountId
      )
    ) {
      throw new Eip1193ProviderError(
        4100,
        'Connect the current EVM account before switching networks.'
      )
    }
  }
  const readUnlockEpoch = async () =>
    account.currentWalletId
      ? (await credentialSession.getCredentialBinding(account.currentWalletId).catch(() => null))
          ?.globalUnlockEpoch
      : undefined
  const unlockEpoch = await readUnlockEpoch()
  const validateRequest = async (): Promise<void> => {
    const current = useWalletStore.getState()
    if (
      sourceRuntimeKey !== multichainRuntimeKey ||
      sourceRuntimeGeneration !== currentDAppEvmRuntimeGeneration ||
      sourceChainId !== (await evmDAppOrigins.get(origin)).getCaip2ChainId() ||
      JSON.stringify(networkState) !==
        JSON.stringify(await dappManager.getEvmNetworkState(origin)) ||
      JSON.stringify(accountIdentity) !==
        JSON.stringify([
          current.currentWalletId,
          current.currentAccountId,
          current.currentNetwork
        ]) ||
      authorization !==
        JSON.stringify(await dappManager.getChainAuthorization(origin, sourceChainId)) ||
      unlockEpoch !== (await readUnlockEpoch()) ||
      authorizationRevision !== (await dappManager.getAuthorizationRevision(origin))
    ) {
      throw new Eip1193ProviderError(
        4001,
        'Wallet context changed. Review the network request again.'
      )
    }
  }
  await validateRequest()
  await evmDAppNetworkSwitchCoordinator.run(
    requested,
    origin,
    action,
    JSON.stringify([accountIdentity, sourceChainId, sourceRuntimeKey, authorization, unlockEpoch]),
    {
      readSettings: () => chainEndpointSettingsCoordinator.read(),
      isChainAuthorized: async chainId => {
        const state = await dappManager.getEvmNetworkState(origin)
        return state?.approvedChainIds.includes(chainId) === true
      },
      validateRequest,
      commitCustomNetwork: async network => {
        await updateChainEndpointSettings(async () => {
          await validateRequest()
          return chainEndpointSettingsCoordinator.saveCustomEvmNetwork(
            network,
            undefined,
            validateRequest
          )
        })
      },
      commitActiveChain: (chainId, site, approvedByUser) =>
        commitEvmDAppActiveChain(
          chainId,
          site,
          approvedByUser,
          networkState?.activeChainId ?? null,
          authorizationRevision,
          validateRequest
        ),
      requestApproval: async (approvalOrigin, approvalAction, data) => {
        const executionMode =
          account.currentWalletId && account.currentAccountId
            ? (
                await dappExecutionModeCoordinator.read({
                  network: DEFAULT_NETWORK,
                  keyDomainId: account.currentWalletId,
                  accountId: account.currentAccountId
                })
              ).mode
            : 'main'
        await validateRequest()
        return dappHandler.requestExternalApproval(approvalOrigin, approvalAction, {
          ...data,
          executionMode,
          ...(tabInfo.favIconUrl === undefined ? {} : { favicon: tabInfo.favIconUrl }),
          ...(tabInfo.pageUrl === undefined ? {} : { faviconPageUrl: tabInfo.pageUrl })
        })
      }
    }
  )
}

function commitEvmDAppActiveChain(
  chainId: string,
  origin: string,
  approvedByUser: boolean,
  expectedActiveChainId: string | null,
  expectedRevision: number,
  validateRequest: () => Promise<void>
): Promise<void> {
  return accountContextTransition.runActiveOperation(async () => {
    await validateRequest()
    await dappManager.setEvmActiveChain(origin, chainId, {
      approve: approvedByUser,
      expectedActiveChainId,
      expectedRevision
    })
    evmDAppOrigins.invalidate(origin)
    dappHandler.cancelPendingApprovals(origin, 'evm')
    const handler = await evmDAppOrigins.get(origin)
    await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
    await handler.notifyAccountsChanged(origin)
    await multichainSessionDAppHandler?.notifySessionChanged(origin)
  })
}

function applyChainEndpointSettings(
  settings: unknown,
  expectedSettings?: unknown
): Promise<ChainEndpointSettings> {
  return updateChainEndpointSettings(() =>
    chainEndpointSettingsCoordinator.apply(settings, expectedSettings)
  )
}

function updateChainEndpointSettings(
  update: () => Promise<ChainEndpointSettings>
): Promise<ChainEndpointSettings> {
  const previousReadiness = multichainRuntimeReady
  let reconfiguring = false
  const operation = previousReadiness
    .catch(() => {})
    .then(() =>
      accountContextTransition.runActiveOperation(async () => {
        const previous = await chainEndpointSettingsCoordinator.read()
        const siteChains = new Map<string, string>()
        for (const connection of await dappManager.getAllConnections()) {
          const state = await dappManager.getEvmNetworkState(connection.origin)
          if (state) siteChains.set(connection.origin, state.activeChainId)
        }
        const result = await update()
        reconfiguring = true
        await reloadMultichainRuntime(result)
        await Promise.all(
          [...siteChains].map(([origin, chainId]) => notifyEvmSiteChainChanged(origin, chainId))
        )
        const previousZcashRpc = previous.overrides.find(
          override => override.chainId === getZcashChainId(DEFAULT_NETWORK)
        )?.rpc?.url
        const nextZcashRpc = result.overrides.find(
          override => override.chainId === getZcashChainId(DEFAULT_NETWORK)
        )?.rpc?.url
        if (previousZcashRpc !== nextZcashRpc) {
          await waitForHydration()
          await backgroundZcashWalletRuntime.applyRpcEndpointChange()
          syncScheduler.onRequestSync()
        }
        return result
      })
    )
  // Validation and concurrent-edit rejections leave the existing runtime ready.
  multichainRuntimeReady = operation.then(
    () => undefined,
    error => {
      if (reconfiguring) throw error
      return previousReadiness
    }
  )
  void multichainRuntimeReady.catch(() => {})
  return operation
}

async function reloadMultichainRuntime(
  settings: ChainEndpointSettings,
  force = false,
  cancelAwaitingApprovals = true
): Promise<void> {
  const solanaOperationsEnabled = areSolanaOperationsEnabled()
  const nearOperationsEnabled = areNearOperationsEnabled()
  const nextKey = getChainEndpointRuntimeKey(settings)
  if (!force && nextKey === multichainRuntimeKey) return
  const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
  const activeEvm = resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings)
  const previousEvmChainId = evmDAppHandler?.getCaip2ChainId()
  await initializeEvmSiteNetworks(
    dappManager,
    previousEvmChainId && catalog.some(network => network.chainId === previousEvmChainId)
      ? previousEvmChainId
      : activeEvm.chainId
  )
  const isRuntimeReconfiguration = multichainRuntimeKey !== ''
  const endpointRuntimeChanged = isRuntimeReconfiguration && nextKey !== multichainRuntimeKey
  const shouldCancelAwaitingApprovals = isRuntimeReconfiguration && cancelAwaitingApprovals
  if (endpointRuntimeChanged || shouldCancelAwaitingApprovals) {
    currentDAppEvmRuntimeGeneration = crypto.randomUUID()
    evmDAppHandler?.deactivate()
    evmDAppOrigins?.deactivate()
  }
  const customEvmNetworks = catalog.filter(network => network.source === 'custom')
  const priceStore = await assetPriceStore
  const userAssets = await createBackgroundUserEvmAssetRuntime(
    catalog,
    customEvmNetworks,
    priceStore
  )
  userEvmAssetCoordinator = userAssets.coordinator
  detectedEvmAssetCoordinator = userAssets.detectedCoordinator
  tokenVisibility = userAssets.visibility
  userEvmAssetRecords = userAssets.records
  detectedEvmAssetRecords = userAssets.detectedRecords
  if (userAssets.catalogStatus === 'error') {
    console.warn(
      '[User EVM Assets] Stored catalog failed validation; built-in assets remain active'
    )
  }
  const bitcoinRpcUrl = resolveConfiguredBitcoinRpcUrl(settings)

  if (shouldCancelAwaitingApprovals) {
    await evmTransferRouter?.cancelAllAwaitingApprovals()
    await solanaTransferController?.cancelAllAwaitingApprovals()
    await nearTransferController?.cancelAllAwaitingApprovals()
  }
  await reloadBackgroundBitcoinRuntime(bitcoinRpcUrl, shouldCancelAwaitingApprovals)

  evmTransactionMonitor = evmFeatureRuntimePolicy.transactionRecoveryEnabled
    ? new BackgroundEvmTransactionMonitor(catalog)
    : null
  bitcoinTransactionMonitor = bitcoinFeatureRuntimePolicy.transactionRecoveryEnabled
    ? new BackgroundBitcoinTransactionMonitor(bitcoinRpcUrl)
    : null
  evmPortfolioConformanceCoordinator = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
    ? createBackgroundEvmPortfolioCoordinator(activeEvm)
    : null
  const knownAssetIds = new Set(
    [
      ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks),
      ...userAssets.definitions,
      ...intentsProtocolAssets
    ].map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference.replace(/_/g, '%5F')}`)
  )
  const detectedNearAssets = nearOperationsEnabled
    ? await new ChromeDetectedNearAssetCatalogRepository(DEFAULT_NETWORK)
        .list()
        .then(records =>
          records.flatMap(record =>
            knownAssetIds.has(record.assetId)
              ? []
              : [
                  Object.freeze({
                    chainId: record.chainId,
                    namespace: 'nep141' as const,
                    reference: record.contractId,
                    kind: 'token' as const,
                    metadata: record.metadata,
                    source: 'discovered' as const,
                    verification: 'unverified' as const
                  })
                ]
          )
        )
        .catch(() => [])
    : []
  balanceStore.configure(
    catalog,
    customEvmNetworks,
    userAssets.definitions,
    intentsProtocolAssets,
    settings,
    {
      detectedAssets: detectedNearAssets,
      resolvePrivateExecutionAddress: (chainAccount: ChainAccount) =>
        readDirectoryNearPrivateExecutionAddress(
          chainAccount.scope.keyDomainId,
          chainAccount.scope.accountId,
          chainAccount.scope.chainId
        )
    }
  )
  activityCoordinator = createBackgroundActivityCoordinator(
    bitcoinRpcUrl,
    settings,
    (scope, chainId, mode) =>
      activityNotifications.historyRead({ ...scope, network: DEFAULT_NETWORK }, chainId, mode),
    async scope => {
      await rehydrateWalletStore()
      const network = DEFAULT_NETWORK
      const zcashChainId = getZcashChainId(network)
      const account = useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
      if (
        account &&
        isAccountChainEnabled(account, network, 'zcash', zcashChainId) &&
        (await discoverZcashTransparentReceipts(network, scope.keyDomainId, account))
      ) {
        activityNotifications.historyRead({ ...scope, network }, zcashChainId)
      }
    },
    () => {
      if (!networkRestartRequired) {
        void chrome.runtime.sendMessage({ type: 'TRANSACTION_STATUS_UPDATED' }).catch(() => {})
      }
    },
    (scope, chainId) =>
      readDirectoryNearPrivateExecutionAddress(scope.keyDomainId, scope.accountId, chainId)
  )
  additionalReceiveTargetsCoordinator = createBackgroundAdditionalReceiveTargetsCoordinator(
    customEvmNetworks,
    () => balanceStore.readBitcoinAddressBalances()
  )
  accountNetworksCoordinator = createBackgroundAccountNetworksCoordinator(
    customEvmNetworks,
    networkSwitchBitcoinDerivation,
    accountNetworksPeaDerivation,
    scope => {
      if (scope.chainId !== getZcashChainId(DEFAULT_NETWORK)) return null
      return (
        useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
          ?.networkAddresses?.[DEFAULT_NETWORK]?.shielded || null
      )
    }
  )
  const evmTransferRuntime =
    evmFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundEvmTransferCapability(activeEvm)
      ? createBackgroundEvmTransferRuntime(
          catalog,
          activeEvm,
          userAssets.definitions,
          requireCurrentPrivateSwapQuote,
          async graph => {
            if (!graph.root.intent?.shield) return
            const coordinator = confidentialFundingCoordinator
            if (!coordinator) throw new Error('Shield funding is unavailable')
            await coordinator.assertSpeedUpAllowed(graph)
          }
        )
      : null
  evmTransferController = evmTransferRuntime?.activeController ?? null
  evmTransferRouter = evmTransferRuntime?.router ?? null
  confidentialFundingCoordinator = evmFeatureRuntimePolicy.newOperationsEnabled
    ? createBackgroundShieldFundingRuntime({
        evmNetworks: catalog,
        customEvmNetworks,
        userEvmAssets: userAssets.definitions,
        protocolAssets: intentsProtocolAssets,
        protocolTokens: intentsFullCatalogTokens,
        endpointSettings: settings,
        store: confidentialFundingStore,
        balanceStore
      })
    : null
  attachShieldFundingRuntime(confidentialFundingCoordinator, {
    transactionMonitor,
    resumeRecovery: !isRuntimeReconfiguration
  })
  bitcoinTransferController =
    bitcoinFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundBitcoinTransferCapability()
      ? createBackgroundBitcoinTransferController()
      : null
  solanaTransferController = solanaOperationsEnabled
    ? createBackgroundSolanaTransferController(intentsProtocolAssets, settings)
    : null
  rheaSwapSolanaCoordinator =
    solanaOperationsEnabled && rheaSwapService
      ? createBackgroundRheaSwapSolanaCoordinator(rheaSwapService, settings)
      : null
  solanaTransactionMonitor = solanaTransferController
    ? createBackgroundNativeTransactionMonitor('solana', solanaTransferController)
    : null
  nearTransferController = nearOperationsEnabled
    ? createBackgroundNearTransferController(intentsProtocolAssets, settings)
    : null
  rheaSwapNearCoordinator =
    nearOperationsEnabled && rheaSwapService
      ? createBackgroundRheaSwapNearCoordinator(rheaSwapService, settings)
      : null
  nearTransactionMonitor = nearTransferController
    ? createBackgroundNativeTransactionMonitor('near', nearTransferController)
    : null
  const nextEvmDAppHandler = createBackgroundEvmDAppHandler(
    evmTransferController,
    activeEvm,
    handleEvmDAppNetworkRequest,
    rheaSwapService && rheaSwapEvmSignatureCoordinator
      ? {
          service: rheaSwapService,
          signatureCoordinator: rheaSwapEvmSignatureCoordinator
        }
      : undefined
  )
  evmDAppHandler = nextEvmDAppHandler
  evmDAppOrigins = new EvmDAppOriginRuntime({
    readChainId: async origin =>
      (await dappManager.getEvmNetworkState(origin))?.activeChainId ?? activeEvm.chainId,
    createHandler: chainId => {
      const network = catalog.find(item => item.chainId === chainId)
      if (!network)
        throw new Eip1193ProviderError(4902, 'The site network is no longer configured.')
      return createBackgroundEvmDAppHandler(
        evmTransferRuntime?.controllers.get(chainId) ?? null,
        network,
        handleEvmDAppNetworkRequest,
        rheaSwapService && rheaSwapEvmSignatureCoordinator
          ? { service: rheaSwapService, signatureCoordinator: rheaSwapEvmSignatureCoordinator }
          : undefined
      )
    }
  })
  bitcoinDAppHandler = createBackgroundBitcoinDAppHandler(bitcoinTransferController, bitcoinRpcUrl)
  solanaDAppHandler = solanaOperationsEnabled ? createBackgroundSolanaDAppHandler(settings) : null
  nearDAppHandler = nearOperationsEnabled ? createBackgroundNearDAppHandler(settings) : null
  const solanaScope = solanaOperationsEnabled
    ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    : undefined
  const nearScope = nearOperationsEnabled
    ? resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    : undefined
  multichainSessionDAppHandler = new BackgroundMultichainSessionDAppHandler({
    openTokenManager,
    readTokenList: async scope => {
      const model = await balanceStore.readCachedActive()
      if (
        !model ||
        model.scope.keyDomainId !== scope.keyDomainId ||
        model.scope.accountId !== scope.accountId
      ) {
        throw new Error('Wallet account changed')
      }
      const visible = applyTokenDisplayPolicy(model, await readTokenDisplayPolicy())
      return visible.assets
        .filter(row => scope.chainIds.includes(row.asset.chainId))
        .map(row => ({
          assetId: row.asset.id,
          chainId: row.asset.chainId,
          contractAddress: row.asset.kind === 'native' ? null : row.asset.reference,
          symbol: row.metadata.symbol,
          decimals: row.metadata.decimals,
          enabled: true
        }))
    },
    analytics: trackEvent,
    network: DEFAULT_NETWORK,
    evmNetworks: catalog,
    readFirstPartySnapshot: () => readFirstPartyDAppSessionSnapshot(accountNetworksCoordinator),
    manager: dappManager,
    approval: dappHandler,
    zcash: dappHandler,
    evm: evmDAppHandler,
    getActiveEvmChainId: async origin => (await evmDAppOrigins.get(origin)).getCaip2ChainId(),
    bitcoin: bitcoinDAppHandler,
    bitcoinEnabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
    solana: solanaDAppHandler,
    near: nearDAppHandler,
    ...(solanaScope === undefined
      ? {}
      : {
          solanaScope: {
            chainId: solanaScope.chainId,
            chainName: solanaScope.displayName,
            iconChain: 'solana'
          }
        }),
    ...(nearScope === undefined
      ? {}
      : {
          nearScope: {
            chainId: nearScope.chainId,
            chainName: nearScope.displayName,
            iconChain: 'near'
          }
        }),
    dispatch: dispatchDAppChainRequest
  })
  priceStore.configure({
    userEvmAssets: userAssets.definitions,
    protocolAssets: intentsProtocolAssets,
    protocolPriceMappings: intentsProtocolPriceMappings,
    customEvmNetworks
  })
  if (DEFAULT_NETWORK === 'mainnet') {
    nearIntentsTransactionMonitor ??= new BackgroundNearIntentsTransactionMonitor()
  } else {
    nearIntentsTransactionMonitor = null
    await chrome.alarms.clear(NEAR_INTENTS_TRANSACTION_MONITOR_ALARM)
  }
  multichainRuntimeKey = nextKey

  await Promise.all([
    evmTransactionMonitor?.init(),
    bitcoinTransactionMonitor?.init(),
    balanceStore.readCachedActive()
  ])
}

function scheduleMultichainRuntimeReload(
  settings?: ChainEndpointSettings,
  force = false,
  cancelAwaitingApprovals = true
): Promise<void> {
  const operation = multichainRuntimeReady
    .catch(() => {})
    .then(async () => {
      const next = settings ?? (await chainEndpointSettingsCoordinator.read())
      return accountContextTransition.runActiveOperation(() =>
        reloadMultichainRuntime(next, force, cancelAwaitingApprovals)
      )
    })
  multichainRuntimeReady = operation
  return operation
}

function getPortfolioSwapChainIds(): readonly number[] {
  const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
  return RHEA_SWAP_CHAIN_CATALOG.filter(
    chain =>
      (chain.walletFamily === 'evm' &&
        evmFeatureRuntimePolicy.newOperationsEnabled &&
        networks.some(network => network.chainId === `eip155:${chain.apiChainId}`)) ||
      (chain.walletFamily === 'solana' && areSolanaOperationsEnabled()) ||
      (chain.walletFamily === 'near' && areNearOperationsEnabled())
  ).map(chain => chain.tokenListChainId)
}

function getStartupSwapChainIds(): readonly number[] {
  const enabled = new Set(getPortfolioSwapChainIds())
  for (const chain of RHEA_SWAP_CHAIN_CATALOG) {
    if (
      chain.walletFamily === 'zcash' ||
      (chain.walletFamily === 'bitcoin' && bitcoinFeatureRuntimePolicy.newOperationsEnabled)
    ) {
      enabled.add(chain.tokenListChainId)
    }
  }
  return [...enabled]
}

function refreshIntentsProtocolAssets(force = false): Promise<void> {
  if (
    DEFAULT_NETWORK !== 'mainnet' ||
    (!areSolanaOperationsEnabled() &&
      !areNearOperationsEnabled() &&
      !evmFeatureRuntimePolicy.newOperationsEnabled)
  ) {
    return Promise.resolve()
  }
  if (intentsProtocolAssetRefresh) return intentsProtocolAssetRefresh

  const applyCatalog = async (fullCatalog: readonly SwapToken[]) => {
    if (fullCatalog.length === 0) throw new Error('Intents token catalog is unavailable')
    if (!force && fullCatalog === intentsFullCatalogTokens && intentsProtocolCatalogKey) return
    const key = JSON.stringify(
      fullCatalog.map(token => [
        token.assetId,
        token.symbol,
        token.blockchain,
        token.contractAddress,
        token.decimals,
        token.icon,
        token.coingeckoIcon,
        token.coingeckoId
      ])
    )
    intentsFullCatalogTokens = fullCatalog
    if (key === intentsProtocolCatalogKey && !force) return
    const walletTokens = fullCatalog.filter(token =>
      resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
    )
    if (walletTokens.length > 0) {
      const catalog = createIntentsWalletAssetCatalog(walletTokens, DEFAULT_NETWORK)
      intentsProtocolAssets = catalog.definitions
      intentsProtocolAssetIds = Object.freeze(
        catalog.preferences.map(preference => preference.assetId)
      )
      intentsProtocolPriceMappings = catalog.priceMappings
      await tokenVisibility?.synchronizeProtocolDefaults(catalog.preferences)
    } else {
      intentsProtocolAssets = Object.freeze([])
      intentsProtocolAssetIds = Object.freeze([])
      intentsProtocolPriceMappings = Object.freeze([])
    }
    await refreshMultichainRuntimeForUserAssets(false)
    void refreshAssetPrices().catch(error => {
      console.warn(
        '[Intents assets] Market data refresh after catalog change failed:',
        error instanceof Error ? error.message : 'Unknown error'
      )
    })
    intentsProtocolCatalogKey = key
    const model = await balanceStore.readCachedActive()
    if (model) {
      void refreshDetectedEvmAssetsForActiveAccount(model.scope).catch(() => {})
      void notifyBalanceChanged(model.scope)
    }
  }
  const operation = (async () => {
    const input = { direction: 'from' as const, tokenListChainIds: getPortfolioSwapChainIds() }
    if (input.tokenListChainIds.length === 0) return
    const cached = getCachedBackgroundRheaSwapTokens()
    if (cached.length > 0) await applyCatalog(cached)
    await readBackgroundRheaSwapCatalog(input)
    const refreshed = getCachedBackgroundRheaSwapTokens()
    if (refreshed.length > 0 && refreshed !== cached) await applyCatalog(refreshed)
  })()
  intentsProtocolAssetRefresh = operation
  void operation.then(
    () => {
      if (intentsProtocolAssetRefresh === operation) intentsProtocolAssetRefresh = null
    },
    () => {
      if (intentsProtocolAssetRefresh === operation) intentsProtocolAssetRefresh = null
    }
  )
  return operation
}

async function revealSettledSwapDestinationAsset(assetId: string): Promise<void> {
  await refreshIntentsProtocolAssets()
  const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
  const asset = resolveManagedIntentsAssets(
    intentsFullCatalogTokens,
    DEFAULT_NETWORK,
    networks
  ).find(candidate => candidate.assetId === assetId)
  if (!asset) return
  const bundledEvmAsset =
    asset.management === 'evm' &&
    getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK).some(
      candidate =>
        candidate.chainId === asset.chainId &&
        candidate.namespace === 'erc20' &&
        candidate.reference.toLowerCase() === asset.reference.toLowerCase()
    )
  if (
    asset.management === 'evm' &&
    !bundledEvmAsset &&
    !userEvmAssetRecords.some(record => record.assetId === assetId)
  ) {
    const coordinator = userEvmAssetCoordinator
    if (!coordinator) return
    await coordinator.ensure({
      chainId: asset.chainId,
      contractAddress: asset.reference,
      expectedDecimals: asset.decimals,
      ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
    })
    await refreshMultichainRuntimeForUserAssets(false, [asset.chainId])
  }
  await tokenVisibility?.revealUserSelectedAsset(asset.assetId)
}

async function refreshMultichainRuntimeForUserAssets(
  cancelAwaitingApprovals = true,
  chainIds?: readonly string[]
): Promise<void> {
  await scheduleMultichainRuntimeReload(undefined, true, cancelAwaitingApprovals)
  await balanceStore.refreshActive(chainIds).catch(error => {
    console.warn('[User EVM Assets] Portfolio refresh after catalog change failed', error)
  })
}

async function readTokenDisplayPolicy(): Promise<TokenDisplayPolicy> {
  const overrides = await tokenVisibility?.readUserOverrides().catch(() => undefined)
  const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
  return {
    allowedAssetIds: resolveSwapTokenAssetIds(
      getCachedBackgroundRheaSwapTokens(),
      DEFAULT_NETWORK,
      networks
    ),
    visibleAssetIds: new Set([
      ...(overrides?.visibleAssetIds ?? []),
      ...(DEFAULT_NETWORK === 'mainnet' ? MAINNET_STARTER_PORTFOLIO_ASSET_IDS : []),
      ...userEvmAssetRecords.flatMap(record =>
        record.source === 'user-added' ? [record.assetId] : []
      ),
      ...(DEFAULT_NETWORK === 'testnet'
        ? [
            ...userEvmAssetRecords.map(record => record.assetId),
            ...detectedEvmAssetRecords.map(record => record.assetId),
            ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
              .filter(asset => asset.kind === 'token')
              .map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference}`)
          ]
        : [])
    ]),
    hiddenAssetIds: new Set(overrides?.hiddenAssetIds ?? [])
  }
}

const tokenDiscoveryRefreshes = new Map<string, DedupPromise<void>>()

async function refreshDetectedEvmAssetsForActiveAccount(
  scope: PortfolioScope,
  force = false
): Promise<void> {
  const coordinator = detectedEvmAssetCoordinator
  if (!coordinator) return
  const active = await additionalReceiveTargetsCoordinator.readActive(scope)
  if (!active || coordinator !== detectedEvmAssetCoordinator) return
  const byAddress = new Map<string, Set<string>>()
  for (const target of active.targets) {
    if (target.kind !== 'evm') continue
    const key = target.address.toLowerCase()
    const chainIds = byAddress.get(key) ?? new Set<string>()
    chainIds.add(target.chainId)
    byAddress.set(key, chainIds)
  }
  const key = JSON.stringify([active.generationId, active.keyDomainId, active.accountId])
  const refresh = tokenDiscoveryRefreshes.get(key) ?? new DedupPromise<void>()
  tokenDiscoveryRefreshes.set(key, refresh)
  try {
    await refresh.run(async () => {
      const changed = await coordinator.refresh(
        [...byAddress].map(([address, chainIds]) =>
          Object.freeze({ address, chainIds: Object.freeze([...chainIds]) })
        ),
        { force }
      )
      if (!changed) return
      await refreshMultichainRuntimeForUserAssets(false)
      const model = await balanceStore.readCachedActive()
      if (!model) return
      await notifyBalanceChanged(model.scope)
    })
  } finally {
    if (!refresh.isPending && tokenDiscoveryRefreshes.get(key) === refresh) {
      tokenDiscoveryRefreshes.delete(key)
    }
  }
}

async function prepareSoftwareWalletNetworkMetadata(target: Network): Promise<void> {
  await rehydrateWalletStore()
  const wallets = useWalletStore
    .getState()
    .wallets.filter(wallet => !isZcashHardwareKeySource(wallet.keySource))
  const metadata: NetworkAccountMetadataInput[] = []

  for (const wallet of wallets) {
    if (!(await credentialSession.bindZcashCredential(wallet.id))) {
      throw new Error('The Wallet credential session expired. Unlock and try again.')
    }
    const zcashAddresses = await backgroundZcashWalletRuntime.deriveSoftwareWalletAddresses(
      wallet.id,
      target
    )
    for (const account of wallet.accounts) {
      const zcash = zcashAddresses[account.id]
      if (!zcash) throw new Error('Unable to derive the target Zcash Account')
      const bitcoin = await networkSwitchBitcoinDerivation.deriveAddress(
        parseKeyDomainId(wallet.id),
        {
          chainId: parseChainId(getBitcoinChainId(target)).id,
          addressType: 'p2wpkh',
          accountIndex: account.derivationIndex,
          change: false,
          addressIndex: 0
        }
      )
      const ed25519 = await deriveSoftwareEd25519NetworkMetadata({
        keyDomainId: wallet.id,
        accountIndex: account.derivationIndex,
        network: target,
        solanaEnabled: solanaBetaEnabled,
        nearEnabled: nearBetaEnabled
      })
      metadata.push({
        keyDomainId: parseKeyDomainId(wallet.id),
        accountId: parseAccountId(account.id),
        accountIndex: account.derivationIndex,
        zcashNetwork: target,
        zcashChainId: getZcashChainId(target),
        zcashAddresses: zcash,
        bitcoin,
        ...ed25519
      })
      useWalletStore.getState().updateAccountInWallets(wallet.id, account.id, {
        networkAddresses: {
          ...account.networkAddresses,
          [target]: zcash
        },
        networkBirthdayHeights: {
          ...account.networkBirthdayHeights,
          [target]: account.networkBirthdayHeights?.[target] ?? 0
        }
      })
    }
  }
  if (metadata.length > 0) {
    await credentialLifecycle.synchronizeNetworkAccountMetadata(metadata)
  }
  useWalletStore.getState().setCurrentNetwork(target)
  await flushWalletStore()
}

async function synchronizeCurrentSoftwareWalletNetworkMetadata(): Promise<void> {
  if (nearBetaEnabled) {
    await credentialLifecycle.reconcileImportedNearAccounts(DEFAULT_NETWORK)
  }
  if (!solanaBetaEnabled && !nearBetaEnabled) return
  await prepareSoftwareWalletNetworkMetadata(DEFAULT_NETWORK)
  const currentWalletId = useWalletStore.getState().currentWalletId
  const currentWallet = currentWalletId
    ? useWalletStore.getState().getWallet(currentWalletId)
    : null
  if (
    currentWalletId &&
    !isZcashHardwareKeySource(currentWallet?.keySource) &&
    !(await credentialSession.bindZcashCredential(currentWalletId))
  ) {
    throw new Error('Unable to restore the active Zcash credential binding')
  }
}

async function persistNetworkMode(target: Network): Promise<void> {
  await withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const raw = stored[SETTINGS_STORAGE_KEY]
    await chrome.storage.local.set({
      [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(raw, { networkMode: target })
    })
  })
}

async function switchGlobalNetworkMode(target: Network): Promise<{ restartRequired: true }> {
  if (networkRestartRequired) throw new Error('A wallet restart is already required')
  if (target === DEFAULT_NETWORK) throw new Error('The requested network mode is already active')
  if (!(await credentialSession.hasUnlockSession())) {
    throw new Error('Unlock the wallet before switching networks')
  }
  cancelAllKeystoneEvmSigning('Network mode changed. Review this action again.')
  await cancelAllLedgerSigning('Network mode changed. Review this action again.')
  const hardwareMissingTargetMetadata = hasKeystoneWalletMissingNetworkProjection(
    useWalletStore.getState().wallets,
    target
  )
  if (hardwareMissingTargetMetadata) {
    throw new Error(
      'Reconnect the hardware wallet for the target network before switching networks'
    )
  }
  const [evmPending, bitcoinPending, solanaPending, nearPending] = await Promise.all([
    networkSwitchEvmPending.list(),
    networkSwitchBitcoinPending.list(),
    networkSwitchSolanaPending.list(),
    networkSwitchNearPending.list()
  ])
  if (evmPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed EVM transaction before switching networks')
  }
  if (bitcoinPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed Bitcoin transaction before switching networks')
  }
  if (solanaPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed Solana transaction before switching networks')
  }
  if (nearPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed NEAR transaction before switching networks')
  }

  return accountContextTransition.runActiveOperation(async () => {
    syncScheduler.pauseForTx()
    syncScheduler.abortSync()
    let targetProjectionPrepared = false
    let targetModePersisted = false
    try {
      const idle = await syncScheduler.waitForActiveSyncIdle(30_000)
      if (!idle) throw new Error('Wallet sync did not stop before network switch')
      await prepareSoftwareWalletNetworkMetadata(target)
      targetProjectionPrepared = true
      pendingRequestsManager.cancelAll()
      await Promise.all([
        evmTransferRouter?.cancelAllAwaitingApprovals(),
        bitcoinTransferController?.cancelAllAwaitingApprovals(),
        solanaTransferController?.cancelAllAwaitingApprovals(),
        nearTransferController?.cancelAllAwaitingApprovals()
      ])
      await dappManager.clearConnections()
      await confidentialFundingStore.clearShieldSiteGrants()
      await performWalletLockState()
      networkRestartRequired = true
      await persistNetworkMode(target)
      targetModePersisted = true
      await clearAllSwapApprovalContinuations()
      await chrome.alarms.create(NETWORK_MODE_RESTART_ALARM, { when: Date.now() + 500 })
      return { restartRequired: true as const }
    } catch (error) {
      networkRestartRequired = false
      if (targetModePersisted) {
        try {
          await persistNetworkMode(DEFAULT_NETWORK)
        } catch {
          networkRestartRequired = true
          chrome.runtime.reload()
          throw new Error('Network mode recovery failed; Noir Wallet is restarting')
        }
      }
      if (
        targetProjectionPrepared ||
        useWalletStore.getState().currentNetwork !== DEFAULT_NETWORK
      ) {
        useWalletStore.getState().setCurrentNetwork(DEFAULT_NETWORK)
        await flushWalletStore()
      }
      throw error
    } finally {
      if (!networkRestartRequired) {
        syncScheduler.resumeAfterTx()
      }
    }
  })
}
accountContextTransition.registerInvalidator({
  invalidate: async request => {
    const scope = {
      keyDomainId: parseKeyDomainId(request.scope.walletId),
      accountId: parseAccountId(request.scope.accountId)
    }
    const controller = evmTransferRouter
    if (!controller) return
    await (request.mode === 'scope'
      ? controller.cancelAwaitingApprovalsForScope(scope)
      : controller.cancelAwaitingApprovalsExceptScope(scope))
  }
})
accountContextTransition.registerInvalidator({
  invalidate: async request => {
    const scope = {
      keyDomainId: parseKeyDomainId(request.scope.walletId),
      accountId: parseAccountId(request.scope.accountId)
    }
    const controller = nearTransferController
    if (!controller) return
    await (request.mode === 'scope'
      ? controller.cancelAwaitingApprovalsForScope(scope)
      : controller.cancelAwaitingApprovalsExceptScope(scope))
  }
})
accountContextTransition.registerInvalidator({
  invalidate: async request => {
    const scope = {
      keyDomainId: parseKeyDomainId(request.scope.walletId),
      accountId: parseAccountId(request.scope.accountId)
    }
    const controller = solanaTransferController
    if (!controller) return
    await (request.mode === 'scope'
      ? controller.cancelAwaitingApprovalsForScope(scope)
      : controller.cancelAwaitingApprovalsExceptScope(scope))
  }
})
accountContextTransition.registerInvalidator({
  invalidate: async request => {
    const scope = {
      keyDomainId: parseKeyDomainId(request.scope.walletId),
      accountId: parseAccountId(request.scope.accountId)
    }
    const controller = bitcoinTransferController
    if (!controller) return
    await (request.mode === 'scope'
      ? controller.cancelAwaitingApprovalsForScope(scope)
      : controller.cancelAwaitingApprovalsExceptScope(scope))
  }
})
const evmSigningConformanceClient = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
  ? new EvmMultichainSigningClient({ credentials: credentialSession })
  : null

let walletLockCleanupPending = false
const readAutoLockDuration = async () => {
  const settings = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return resolvePersistedAutoLockMs(
    settings[SETTINGS_STORAGE_KEY],
    WALLET_CONFIG.SECURITY.AUTO_LOCK.DEFAULT_MS,
    WALLET_CONFIG.SECURITY.AUTO_LOCK.OPTIONS.map(option => option.value)
  )
}
const backgroundAutoLock = new AutoLockCoordinator({
  readLastActivityTime: () => SecureStorage.getLastActivityTime(),
  readAutoLockMs: readAutoLockDuration,
  hasUnlockSession: () => credentialSession.hasUnlockSession(),
  hasUnlockedRuntime: () => !backgroundZcashWalletRuntime.isLocked() || walletLockCleanupPending,
  lockOrphanedRuntime: () =>
    enqueueWalletSessionTransition(async () => {
      // V1 unlock establishes its Zcash runtime before publishing the session.
      // Check again after that transition to avoid locking a completed unlock.
      if (await credentialSession.hasUnlockSession()) return 'active' as const
      if (!backgroundZcashWalletRuntime.isLocked() || walletLockCleanupPending) {
        await completeWalletLock(beginWalletLockQuiesce())
      }
      return 'locked' as const
    }),
  lock: () =>
    enqueueWalletSessionTransition(async () => {
      const [hasSession, lastActivityTime, autoLockMs] = await Promise.all([
        credentialSession.hasUnlockSession(),
        SecureStorage.getLastActivityTime(),
        readAutoLockDuration()
      ])
      if (
        hasSession &&
        (autoLockMs === 0 ||
          (lastActivityTime !== null && lastActivityTime + autoLockMs > Date.now()))
      ) {
        return 'active' as const
      }
      if (hasSession || !backgroundZcashWalletRuntime.isLocked() || walletLockCleanupPending) {
        await completeWalletLock(beginWalletLockQuiesce())
      }
      return 'locked' as const
    }),
  scheduleAlarm: async when => {
    await chrome.alarms.create(WALLET_AUTO_LOCK_ALARM, { when })
  },
  clearAlarm: async () => {
    await chrome.alarms.clear(WALLET_AUTO_LOCK_ALARM)
  }
})
export { zcashTxMonitor }

export const BALANCE_SYNC_ALARM = 'wallet-balance-sync'
const BALANCE_SYNC_SCHEDULE_STATE_KEY = 'wallet-balance-sync-schedule'

if (__EXTENSION_UPDATES_ENABLED__) {
  initializeExtensionUpdates()
}

logger.configureDiagnostics(appendDiagnosticLog)
configureLedgerSigningCoordinator(async scope => {
  if (networkRestartRequired || !(await credentialSession.hasUnlockSession()))
    throw new Error('Wallet is locked or restarting')
  const namespace = parseChainId(scope.chainId).namespace
  const family =
    namespace === 'eip155'
      ? 'evm'
      : namespace === 'solana'
        ? 'solana'
        : namespace === 'near'
          ? 'near'
          : namespace === 'bip122'
            ? 'bitcoin'
            : null
  if (!family) throw new Error('Unsupported Ledger chain')
  await credentialLifecycle.assertActiveAccountSupportsChain(
    scope.keyDomainId,
    scope.accountId,
    family
  )
})
registerLedgerSigningTabLifecycle()
registerKeystoneEvmSigningTabLifecycle()

logger.info(`Background service worker started version=${__APP_VERSION__} build=${__BUILD_TIME__}`)

const trustedStorageAccessReady = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
])
  .then(() => true)
  .catch(error => {
    console.error('[Security] Failed to restrict extension storage access:', error)
    return false
  })

const LEGACY_EXTENSION_PERMISSIONS = [
  'clipboardRead',
  'windows',
  'tabs',
  'history',
  'webNavigation'
] as const

async function removeLegacyExtensionPermissions(): Promise<void> {
  const granted = await chrome.permissions.getAll()
  const obsolete = LEGACY_EXTENSION_PERMISSIONS.filter(permission =>
    granted.permissions?.includes(permission)
  )
  if (obsolete.length === 0) return

  const removed = await chrome.permissions.remove({ permissions: obsolete })
  if (removed) {
    console.log('[Background] Removed legacy extension permissions:', obsolete.join(', '))
  } else {
    console.warn('[Background] Unable to remove legacy extension permissions:', obsolete.join(', '))
  }
}

removeLegacyExtensionPermissions().catch(error => {
  console.warn('[Background] Failed to remove legacy extension permissions:', error)
})

enqueueExtensionDisplayModeUpdate(initializeExtensionDisplayMode).catch(error => {
  console.warn('[Background] Failed to restore extension display mode:', error)
})

// Network-bound services start only after the persisted global mode is resolved.
const multichainStartupReady = runtimeNetworkReady.then(async () => {
  void backgroundSwapTokenCatalog.prepareCacheStorage().catch(() => {})
  await prepareWalletStoreForUse()
  await accountContextTransition
    .runActiveOperation(() => credentialLifecycle.reconcileNativeWalletDeletions())
    .catch(error => {
      logger.error(
        '[Wallet] Reimported wallet metadata recovery failed',
        undefined,
        undefined,
        error
      )
    })
  await scheduleMultichainRuntimeReload()
  if (DEFAULT_NETWORK === 'mainnet' && rheaSwapService) {
    void prewarmBackgroundRheaSwapCatalog(getStartupSwapChainIds()).catch(error => {
      console.warn(
        '[RHEA Swap] Token catalog prewarm failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
    })
  }
  if (DEFAULT_NETWORK === 'mainnet') {
    void backgroundSwapTokenCatalog.refresh().catch(error => {
      console.warn(
        '[Intents assets] Startup token catalog prewarm failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
    })
  }
})

function rheaSignedRecoveryJobs() {
  return [
    {
      name: 'EVM',
      recover: () => rheaSwapEvmSignatureCoordinator?.recoverSigned() ?? Promise.resolve(0)
    },
    {
      name: 'Solana',
      recover: () => rheaSwapSolanaCoordinator?.recoverSigned() ?? Promise.resolve(0)
    },
    {
      name: 'NEAR',
      recover: () => rheaSwapNearCoordinator?.recoverSigned() ?? Promise.resolve(0)
    }
  ]
}

const backgroundNetworkServicesReady = multichainStartupReady
  .then(async () => {
    // Solana and NEAR recovery acquire the account operation lock themselves.
    await Promise.all([
      DEFAULT_NETWORK === 'mainnet'
        ? transactionMonitor.init()
        : chrome.alarms.clear('transaction-monitor-alarm').then(() => undefined),
      zcashTxMonitor.init(),
      solanaTransactionMonitor?.init(),
      nearTransactionMonitor?.init(),
      rheaSwapTransactionMonitor?.init().catch(error => {
        console.warn('[RHEA Swap Monitor] Startup poll failed:', error)
      }) ?? Promise.resolve()
    ])
    if (await recoverSignedRheaSwaps(rheaSignedRecoveryJobs())) {
      await scheduleRheaSwapTransactionMonitorRetry().catch(error => {
        console.warn('[RHEA Swap Monitor] Could not schedule signed recovery retry:', error)
      })
    }
    void refreshIntentsProtocolAssets().catch(error => {
      console.warn('[Intents assets] Protocol token catalog is unavailable', error)
    })
    await nearIntentsTransactionMonitor?.init()
  })
  .catch(error => {
    console.warn('[Background] Network runtime initialization failed:', error)
    throw error
  })

async function ensureBalanceSyncAlarm(probeFailed?: boolean): Promise<void> {
  const stored = await chrome.storage.session.get(BALANCE_SYNC_SCHEDULE_STATE_KEY)
  const previous = Number(stored[BALANCE_SYNC_SCHEDULE_STATE_KEY]?.failureCount ?? 0)
  let failureCount = previous
  if (probeFailed === true) failureCount = Math.min(previous + 1, 8)
  if (probeFailed === false) failureCount = 0
  const periodInMinutes = computePassiveSyncDelayMinutes({
    baseMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MINUTES,
    maxMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MAX_BACKOFF_MINUTES,
    failureCount
  })
  if (failureCount !== previous) {
    await chrome.storage.session.set({ [BALANCE_SYNC_SCHEDULE_STATE_KEY]: { failureCount } })
  }
  const existing = await chrome.alarms.get(BALANCE_SYNC_ALARM)
  if (existing?.periodInMinutes !== periodInMinutes) {
    await chrome.alarms.create(BALANCE_SYNC_ALARM, {
      delayInMinutes: periodInMinutes,
      periodInMinutes
    })
  }
}

function routineLagKey(network: Network, walletId: string): string {
  return `zcash-routine-lag:${network}:${walletId}`
}

syncScheduler.onPassiveSyncOutcome = (status, network, walletId) => {
  if (status === 'aborted' || status === 'skipped') return
  if (status === 'completed') {
    void chrome.storage.session.remove(routineLagKey(network, walletId)).catch(() => {})
  }
  void ensureBalanceSyncAlarm(status === 'failed').catch(error => {
    console.warn('[Background] Failed to schedule next balance sync after scan:', error)
  })
}

ensureBalanceSyncAlarm().catch(error => {
  console.warn('[Background] Failed to schedule balance sync alarm:', error)
})

// ============================================
// Silent WASM Initialization on Extension Start
// ============================================

/**
 * Silently initialize WASM and Worker
 * Called on Background startup to pre-warm the WASM environment
 */
let backgroundInitializationPromise: Promise<void> | null = null
let appliedZcashRpcPoolKey: string | undefined

function applyRefreshedZcashRpcPool(fromStorage = false): Promise<void> {
  return accountContextTransition.runActiveOperation(async () => {
    if (networkRestartRequired || appliedZcashRpcPoolKey === undefined) return
    if (fromStorage) await syncActiveRpcEndpointPreferencesFromStorage()
    const override = findChainEndpointOverride(
      getActiveChainEndpointSettings(),
      getZcashChainId(DEFAULT_NETWORK)
    )
    if (override?.rpc) return
    const poolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
    if (poolKey === appliedZcashRpcPoolKey) return
    await backgroundZcashWalletRuntime.reloadZcashRpcConnections()
    appliedZcashRpcPoolKey = poolKey
    syncScheduler.onRequestSync()
  })
}

function silentInitializeWasm(): Promise<void> {
  if (!backgroundInitializationPromise) {
    backgroundInitializationPromise = performSilentWasmInitialization()
  }
  return backgroundInitializationPromise
}

async function performSilentWasmInitialization(): Promise<void> {
  try {
    await runtimeNetworkReady
    await prepareWalletStoreForUse()

    restoreStuckWithdrawMonitors().catch(err => {
      console.warn('[Background] Failed to restore stuck withdraw monitors:', err)
    })

    await backgroundZcashWalletRuntime.initialize()
    await walletCleanupCoordinator.resumePendingCleanup()

    appliedZcashRpcPoolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
    void refreshRpcEndpointRegistry()
      .then(() => applyRefreshedZcashRpcPool())
      .catch(error => {
        console.warn('[Background] RPC registry refresh failed:', error)
      })

    syncScheduler.resumeInterrupted().catch(err => {
      console.warn('[Background] Failed to resume interrupted sync:', err)
    })
  } catch (error) {
    console.warn('[Background] Silent WASM initialization failed:', error)
    throw error
  }
}

async function restoreStuckWithdrawMonitors(): Promise<void> {
  const accountScopes = getZcashAccountScopes()
  if (accountScopes.length > 0) {
    await Promise.all([
      DEFAULT_NETWORK === 'mainnet'
        ? transactionMonitor.restorePendingWithdrawals(accountScopes)
        : Promise.resolve(),
      zcashTxMonitor.restoreStuckWithdrawals(accountScopes),
      backgroundNetworkServicesReady.then(() =>
        rheaSwapTransactionMonitor?.restorePendingZcashSwaps(accountScopes)
      )
    ])
  }
}

function getZcashAccountScopes(): AccountScope[] {
  const { wallets, currentNetwork } = useWalletStore.getState()
  return wallets.flatMap(wallet =>
    wallet.accounts
      .filter(account => isAccountNetworkEnabled(account, currentNetwork, 'zcash'))
      .map(account => ({
        accountKey: `${currentNetwork}_${wallet.id}_${account.id}`,
        walletId: wallet.id,
        accountId: account.id
      }))
  )
}

// ============================================
// Extension Event Listeners
// ============================================

registerEvmDAppSendQueueNotification()
chrome.notifications.onClicked.addListener(id => {
  void activityNotifications.open(id).catch(() => {})
})
void multichainStartupReady.then(() => activityNotifications.initialize()).catch(() => {})

chrome.runtime.onInstalled.addListener(details => {
  if (details.reason === 'install') {
    trackEvent(ANALYTICS_EVENTS.EXTENSION_INSTALLED)
  } else if (details.reason === 'update') {
    trackEvent(ANALYTICS_EVENTS.EXTENSION_UPDATED, {
      params: { previous_version: details.previousVersion }
    })
  }

  if (details.reason === 'install' || details.reason === 'update') {
    silentInitializeWasm().catch(console.warn)
  }
})

// Service Worker activation - ensure WASM is ready
chrome.runtime.onStartup.addListener(() => {
  silentInitializeWasm()
    .then(() => handlePeriodicBalanceSyncAlarm())
    .catch(console.warn)
})

async function checkOffscreenHealth(): Promise<void> {
  if (!chrome.offscreen?.hasDocument) return
  try {
    const alive = await chrome.offscreen.hasDocument()
    if (!alive) {
      console.warn(
        '%c[Background] Offscreen Document disappeared during sync!',
        'background: #FF4444; color: #fff; font-weight: bold; padding: 4px 8px; border-radius: 4px;'
      )
    }
  } catch (err) {
    console.warn('[Background] Offscreen health check error:', err)
  }
}

const routineTipProbes = new Map<string, DedupPromise<number>>()
let routineTip: { key: string; height: number; observedAt: number } | undefined

async function requestPeriodicBalanceSync(
  homeSignal?: AbortSignal
): Promise<'scheduled' | 'idle' | 'skipped' | 'probe-failed'> {
  if (homeSignal?.aborted || syncScheduler.isRunning() || syncScheduler.isTxPaused())
    return 'skipped'
  await Promise.all([rehydrateWalletStore(), useAccountDataStore.persist.rehydrate()])
  const { currentWalletId, currentNetwork, currentAccountId } = useWalletStore.getState()
  if (!currentWalletId || homeSignal?.aborted) return 'skipped'
  const currentAccount = currentAccountId
    ? useWalletStore.getState().getAccount(currentWalletId, currentAccountId)
    : null
  if (!currentAccount || !isAccountNetworkEnabled(currentAccount, currentNetwork, 'zcash')) {
    return 'skipped'
  }

  const rpcConfig = getNetworkConfig(currentNetwork)
  const rpcPoolKey = getZcashRpcPoolKey(rpcConfig)
  const isCurrent = () => {
    const state = useWalletStore.getState()
    const account = state.getAccount(currentWalletId, currentAccount.id)
    return (
      !homeSignal?.aborted &&
      !syncScheduler.isRunning() &&
      !syncScheduler.isTxPaused() &&
      state.currentNetwork === currentNetwork &&
      state.currentWalletId === currentWalletId &&
      state.currentAccountId === currentAccountId &&
      getZcashRpcPoolKey(getNetworkConfig(currentNetwork)) === rpcPoolKey &&
      !!account &&
      isAccountNetworkEnabled(account, currentNetwork, 'zcash')
    )
  }
  const [hasUnlockSession, snapshot] = await Promise.all([
    credentialSession.hasUnlockSession(),
    hasWalletDb(`${currentNetwork}_${currentWalletId}`)
  ])
  if (!isCurrent() || (!hasUnlockSession && (homeSignal || !snapshot))) return 'skipped'
  const key = `${currentNetwork}:${currentWalletId}:${rpcPoolKey}`
  let networkHeight: number
  try {
    if (
      routineTip?.key === key &&
      Date.now() - routineTip.observedAt < WALLET_CONFIG.SYNC.ROUTINE_TIP_CACHE_MS
    ) {
      networkHeight = routineTip.height
    } else {
      let probe = routineTipProbes.get(key)
      if (!probe) {
        probe = new DedupPromise<number>()
        routineTipProbes.set(key, probe)
      }
      try {
        networkHeight = await probe.run(
          () => fetchZcashChainTip(currentNetwork, rpcConfig),
          height => {
            routineTip = { key, height, observedAt: Date.now() }
          }
        )
      } finally {
        if (routineTipProbes.get(key) === probe) routineTipProbes.delete(key)
      }
    }
  } catch {
    return isCurrent() ? 'probe-failed' : 'skipped'
  }
  if (!isCurrent()) return 'skipped'
  const { currentHeight } = useAccountDataStore
    .getState()
    .getWalletSyncState(currentNetwork, currentWalletId)
  const lagKey = routineLagKey(currentNetwork, currentWalletId)
  const now = Date.now()
  const stored = (await chrome.storage.session.get(lagKey))[lagKey]
  if (!isCurrent()) return 'skipped'
  if (networkHeight <= currentHeight) {
    if (typeof stored === 'number') await chrome.storage.session.remove(lagKey)
    return 'idle'
  }
  const lagObservedAt = typeof stored === 'number' && stored <= now ? stored : now
  if (lagObservedAt !== stored) await chrome.storage.session.set({ [lagKey]: lagObservedAt })
  if (!isCurrent() || (homeSignal && !(await credentialSession.hasUnlockSession())))
    return 'skipped'
  if (
    !shouldRequestPeriodicSync({
      isSchedulerRunning: syncScheduler.isRunning(),
      isWalletLocked: !hasUnlockSession,
      hasPersistedSnapshot: snapshot,
      currentHeight,
      networkHeight,
      lagObservedAt,
      now,
      minBlockGap: WALLET_CONFIG.SYNC.BACKGROUND_MIN_GAP_BLOCKS,
      maxLagMs: WALLET_CONFIG.SYNC.ROUTINE_MAX_LAG_MS
    })
  ) {
    return 'idle'
  }

  return isCurrent() && syncScheduler.requestPassiveSync() ? 'scheduled' : 'skipped'
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== FOREGROUND_ZCASH_PROBE_PORT) return
  if (
    !port.sender ||
    getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
  ) {
    port.disconnect()
    return
  }
  const controller = new AbortController()
  port.onDisconnect.addListener(() => controller.abort())
  void requestPeriodicBalanceSync(controller.signal)
    .catch(() => {})
    .finally(() => port.disconnect())
})

syncScheduler.onRoutineYielded = () => {
  void requestPeriodicBalanceSync().catch(() => {})
}

chrome.runtime.onConnect.addListener(port => {
  if (balanceStore.attach(port)) return
  if (port.name !== ASSET_PRICE_PORT) return
  if (
    !port.sender ||
    getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
  ) {
    port.disconnect()
    return
  }
  let disconnected = false
  port.onDisconnect.addListener(() => {
    disconnected = true
  })
  void assetPriceStore
    .then(store => {
      if (!disconnected) store.attach(port)
    })
    .catch(() => {
      if (!disconnected) port.disconnect()
    })
})

async function handlePeriodicBalanceSyncAlarm(): Promise<void> {
  refreshActiveZcashReceiveConfirmations()
  const result = await requestPeriodicBalanceSync().catch(error => {
    console.warn('[Background] Periodic balance sync request failed:', error)
    return 'probe-failed' as const
  })
  if (result === 'idle' || result === 'probe-failed') {
    await ensureBalanceSyncAlarm(result === 'probe-failed').catch(error => {
      console.warn('[Background] Failed to schedule next balance sync probe:', error)
    })
  }
}

function refreshActiveZcashReceiveConfirmations(): void {
  const { currentWalletId, currentAccountId } = useWalletStore.getState()
  if (currentWalletId && currentAccountId) {
    void refreshZcashReceiveConfirmations(DEFAULT_NETWORK, currentWalletId, currentAccountId).catch(
      () => {}
    )
  }
}

void trustedStorageAccessReady.then(() => initializeAnalyticsReporting()).catch(() => {})

chrome.alarms.onAlarm.addListener(alarm => {
  if (balanceStore.onAlarm(alarm.name)) return
  if (alarm.name === ASSET_PRICE_ALARM) {
    void assetPriceStore.then(store => store.onAlarm()).catch(() => {})
    return
  }
  if (alarm.name === COMBINED_EVM_SWAP_ALARM) {
    void multichainStartupReady.then(() => combinedEvmSwap.poll()).catch(() => {})
    return
  }
  if (alarm.name === ANALYTICS_OUTBOX_ALARM) {
    void handleAnalyticsAlarm(alarm.name).catch(() => {})
    return
  }
  if (alarm.name === NETWORK_MODE_RESTART_ALARM) {
    void chrome.alarms.clear(NETWORK_MODE_RESTART_ALARM).finally(() => chrome.runtime.reload())
    return
  }
  void runtimeNetworkReady
    .then(() => {
      if (alarm.name === SWAP_CATALOG_REFRESH_ALARM) {
        if (DEFAULT_NETWORK === 'mainnet') {
          void backgroundSwapTokenCatalog.refresh().catch(() => {})
          void refreshIntentsProtocolAssets().catch(() => {})
        } else {
          void chrome.alarms.clear(SWAP_CATALOG_REFRESH_ALARM)
        }
      }
      if (alarm.name === WALLET_AUTO_LOCK_ALARM) {
        backgroundAutoLock.reconcile().catch(error => {
          console.warn('[Background] Auto-lock reconciliation failed:', error)
        })
      }
      if (alarm.name === 'transaction-monitor-alarm') {
        if (DEFAULT_NETWORK === 'mainnet') {
          transactionMonitor.handleAlarm().catch(console.warn)
        } else {
          chrome.alarms.clear('transaction-monitor-alarm')
        }
      }
      if (alarm.name === 'zcash-tx-monitor-alarm') {
        zcashTxMonitor.handleAlarm().catch(console.warn)
      }
      if (alarm.name === EVM_TRANSACTION_MONITOR_ALARM) {
        evmTransactionMonitor?.handleAlarm().catch(error => {
          console.warn('[EVM Transaction Monitor] Poll failed:', error)
        })
      }
      if (alarm.name === BITCOIN_TRANSACTION_MONITOR_ALARM) {
        bitcoinTransactionMonitor?.handleAlarm().catch(error => {
          const { currentWalletId, currentAccountId } = useWalletStore.getState()
          logger.warn(
            `Bitcoin transaction monitor failed: ${formatLogError(error)}`,
            currentWalletId ?? undefined,
            currentAccountId ?? undefined
          )
        })
      }
      if (alarm.name === SOLANA_TRANSACTION_MONITOR_ALARM) {
        solanaTransactionMonitor?.handleAlarm().catch(error => {
          console.warn('[Solana Transaction Monitor] Poll failed:', error)
        })
      }
      if (alarm.name === NEAR_TRANSACTION_MONITOR_ALARM) {
        nearTransactionMonitor?.handleAlarm().catch(error => {
          console.warn('[NEAR Transaction Monitor] Poll failed:', error)
        })
      }
      if (alarm.name === NEAR_INTENTS_TRANSACTION_MONITOR_ALARM) {
        nearIntentsTransactionMonitor?.handleAlarm().catch(error => {
          console.warn('[Near Intents Transaction Monitor] Poll failed:', error)
        })
      }
      if (alarm.name === RHEA_SWAP_TRANSACTION_MONITOR_ALARM) {
        void recoverSignedRheaSwapsAndPoll(
          rheaSignedRecoveryJobs(),
          rheaSwapTransactionMonitor
        ).catch(error => {
          console.warn('[RHEA Swap Monitor] Poll failed:', error)
        })
      }
      if (alarm.name === CONFIDENTIAL_FUNDING_MONITOR_ALARM) {
        confidentialFundingCoordinator?.resumeAll().catch(error => {
          console.warn('[Confidential Funding Monitor] Poll failed:', error)
        })
      }
      if (alarm.name === BALANCE_SYNC_ALARM) {
        void handlePeriodicBalanceSyncAlarm()
      }
      if (alarm.name === ACTIVITY_RECEIPTS_ALARM) {
        void multichainStartupReady
          .then(() => activityNotifications.refreshReceipts())
          .catch(error => {
            console.warn(
              '[Activity] Receipt check failed:',
              error instanceof Error ? error.name : 'UnknownError'
            )
          })
      }
      if (alarm.name === SYNC_KEEPALIVE_ALARM) {
        if (syncScheduler.isRunning()) {
          refreshActiveZcashReceiveConfirmations()
          checkOffscreenHealth().catch(err => {
            console.warn('[Background] Offscreen health check failed:', err)
          })
        } else {
          chrome.alarms.clear(SYNC_KEEPALIVE_ALARM)
        }
      }
    })
    .catch(error => {
      console.warn('[Background] Alarm skipped because network initialization failed:', error)
    })
})

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[RPC_REGISTRY_CACHE_KEY]?.newValue !== undefined) {
    void applyRefreshedZcashRpcPool(true).catch(error => {
      console.warn('[Background] RPC registry reload failed:', error)
    })
  }
  if (
    areaName === 'session' &&
    (changes.session_password?.newValue !== undefined ||
      changes.session_key_material?.newValue !== undefined)
  ) {
    handleWalletLock().catch(error => {
      console.warn('[Background] Failed to reject legacy session credentials:', error)
    })
    return
  }
  if (
    areaName === 'local' &&
    (Object.prototype.hasOwnProperty.call(changes, SecureStorage.LAST_ACTIVITY_KEY) ||
      Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY))
  ) {
    const activity = changes[SecureStorage.LAST_ACTIVITY_KEY]?.newValue
    if (typeof activity === 'number' && Number.isSafeInteger(activity) && activity >= 0) {
      credentialSession.touch(activity).catch(error => {
        console.warn('[Background] Credential session activity update failed:', error)
      })
    }
    backgroundAutoLock.reconcile().catch(error => {
      console.warn('[Background] Auto-lock scheduling failed:', error)
    })
    if (Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY)) {
      if (networkRestartRequired) return
      scheduleMultichainRuntimeReload().catch(error => {
        console.warn('[Multichain Runtime] Settings reload failed:', error)
      })
    }
  }
})

Promise.all([trustedStorageAccessReady, runtimeNetworkReady])
  .then(([storageRestricted]) => {
    if (!storageRestricted) return
    return chrome.storage.session.get(['session_password', 'session_key_material']).then(legacy => {
      if (legacy.session_password !== undefined || legacy.session_key_material !== undefined) {
        return handleWalletLock()
      }
      return backgroundAutoLock.reconcile().then(() => undefined)
    })
  })
  .catch(error => {
    console.warn('[Background] Initial credential session reconciliation failed:', error)
  })

// Don't initialize dappHandler here - wait until wallet unlocked

const walletCleanupCoordinator = new WalletCleanupCoordinator(
  handleAccountSwitched,
  async () => {
    await evmTransferRouter?.clearPendingTransfers()
    await bitcoinTransferController?.clearPendingTransfers()
    await solanaTransferController?.clearPendingTransfers()
    await nearTransferController?.clearPendingTransfers()
    await rheaSwapTransactionMonitor?.clear()
  },
  (walletId, accountIds) =>
    rheaSwapTransactionMonitor?.removeAccounts(walletId, accountIds) ?? Promise.resolve()
)

const zeroIndexerUpdateQueue = new SerialTaskQueue()

function enqueueZeroIndexerUpdate<T>(operation: () => Promise<T>): Promise<T> {
  return zeroIndexerUpdateQueue.run(operation)
}

async function applyLatestZeroIndexerRuntime(): Promise<string | undefined> {
  try {
    const enabled = await readZeroIndexerEnabled()
    const options = await getZeroIndexerBroadcastOptions(DEFAULT_NETWORK, enabled)
    await applyZeroIndexerOptionsToActiveWorker(DEFAULT_NETWORK, options)
    return undefined
  } catch {
    return 'Saved. The active wallet will use this setting after it reconnects.'
  }
}

function assertViewingKeyExportAvailable(signal?: AbortSignal): void {
  signal?.throwIfAborted()
  if (networkRestartRequired || walletLockCleanupPending) {
    throw new Error('Viewing key export was interrupted. Try again.')
  }
}

const nymRoutingSettings = createNymRoutingSettings({
  applySendTimeout: () => enqueueZeroIndexerUpdate(applyLatestZeroIndexerRuntime),
  openTunnel: async () => prewarmNymTunnelInOffscreen(await getNymPrewarmOrigins()),
  closeTunnel: async () => {
    await closeNymTunnelInOffscreen()
    // With no offscreen document there is nobody left to withdraw the tunnel's last report.
    await chrome.storage.session.remove(NYM_TUNNEL_STATUS_STORAGE_KEY)
  }
})

/**
 * Readies the tunnel while an extension page is in use, so the first estimate, quote or
 * history read does not wait for it to be built. A no-op while nothing is routed.
 */
const prewarmNymTunnelForOpenWallet = createNymPrewarmTrigger({
  now: () => performance.now(),
  minIntervalMs: NYM_PRIVATE_BROADCAST.prewarmIntervalMs,
  loadOrigins: getNymPrewarmOrigins,
  prewarm: prewarmNymTunnelInOffscreen
})

/** The Zcash destinations to prove ahead of routed requests; empty while nothing is routed. */
async function getNymPrewarmOrigins(): Promise<string[]> {
  const routing = await readNymRouting()
  if (!routing.enabled || !Object.values(routing.groups).some(Boolean)) return []
  const routes = nymRoutedCategories(routing)
  const zeroIndexer =
    routes.broadcast || routes.transactionLookup
      ? await readZeroIndexerEnabled()
          .then(enabled => getZeroIndexerBroadcastOptions(DEFAULT_NETWORK, enabled))
          .catch(() => null)
      : null
  return nymPrewarmOrigins([...(zeroIndexer?.urls ?? []), getNetworkConfig(DEFAULT_NETWORK).rpcUrl])
}

const handleRuntimeMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
  message,
  sender,
  sendResponse
) => {
  const runtimeMessage = isRuntimeRecord(message) ? message : null
  if (!runtimeMessage || typeof runtimeMessage.type !== 'string') {
    return false
  }

  if (networkRestartRequired && runtimeMessage.type !== 'GET_NETWORK_MODE') {
    sendResponse({ error: 'Noir Wallet is restarting to apply the network change' })
    return true
  }

  if (
    NYM_PRIVATE_BROADCAST.available &&
    getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
  ) {
    prewarmNymTunnelForOpenWallet()
  }

  if (runtimeMessage.type === 'DAPP_REQUEST') {
    const candidateRequestId = runtimeMessage.requestId
    const requestId =
      typeof candidateRequestId === 'string' &&
      candidateRequestId.length > 0 &&
      candidateRequestId.length <= 128
        ? candidateRequestId
        : undefined
    const origin = getContentScriptSenderOrigin(sender, chrome.runtime.id)
    if (!origin) {
      sendResponse({
        ...(requestId ? { requestId } : {}),
        error: 'Unauthorized dApp request sender'
      })
      return true
    }

    let parsedMessage
    try {
      parsedMessage = parseDAppRuntimeRequestMessage(runtimeMessage)
    } catch {
      sendResponse({ ...(requestId ? { requestId } : {}), error: 'Invalid dApp request' })
      return true
    }

    const respond = (
      response:
        | { result: unknown }
        | { error: string | { readonly code: number; readonly message: string } }
    ) => {
      sendResponse({ requestId: parsedMessage.requestId, ...response })
    }

    let viewingKeySource: { signal: AbortSignal; dispose: () => void } | undefined
    if (parsedMessage.request.method === 'zcash_exportViewingKey') {
      const tabId = sender.tab?.id
      if (tabId === undefined || sender.documentLifecycle !== 'active') {
        respond({ error: 'The requesting page is no longer active' })
        return true
      }
      const lifetime = new AbortController()
      const abort = () =>
        lifetime.abort(new Error('The requesting page changed or the request expired'))
      const onRemoved = (removedTabId: number) => {
        if (removedTabId === tabId) abort()
      }
      const onUpdated = (updatedTabId: number, update: chrome.tabs.TabChangeInfo) => {
        if (updatedTabId === tabId && (update.status === 'loading' || update.url !== undefined)) {
          abort()
        }
      }
      chrome.tabs.onRemoved.addListener(onRemoved)
      chrome.tabs.onUpdated.addListener(onUpdated)
      const timeout = setTimeout(abort, 120_000)
      viewingKeySource = {
        signal: lifetime.signal,
        dispose: () => {
          clearTimeout(timeout)
          chrome.tabs.onRemoved.removeListener(onRemoved)
          chrome.tabs.onUpdated.removeListener(onUpdated)
        }
      }
    }

    const handling = trustedStorageAccessReady.then(async storageRestricted => {
      if (!storageRestricted) {
        respond({ error: 'Wallet security initialization failed' })
        return
      }

      try {
        if (viewingKeySource) {
          await ensureDAppHandlerReady()
          const { signal } = viewingKeySource
          assertViewingKeyExportAvailable(signal)
          const result = await dappHandler.exportViewingKey(origin, signal)
          assertViewingKeyExportAvailable(signal)
          respond({ result })
          return
        }
        const { chainId, request } = parsedMessage
        if (
          chainId === 'evm' ||
          chainId === 'bitcoin' ||
          chainId === 'solana' ||
          chainId === 'near' ||
          chainId === 'multichain'
        ) {
          await multichainStartupReady
          await multichainRuntimeReady
        }
        if (chainId === 'evm' && !evmFeatureRuntimePolicy.newOperationsEnabled) {
          respond({
            error: {
              code: 4200,
              message: 'The EVM provider is unavailable in this wallet build.'
            }
          })
          return
        }
        if (chainId === 'bitcoin' && !bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
          respond({
            error: {
              code: 4200,
              message: 'The Bitcoin provider is unavailable in this wallet build.'
            }
          })
          return
        }
        if (chainId === 'solana' && !areSolanaOperationsEnabled()) {
          respond({
            error: {
              code: 4200,
              message: 'The Solana provider is unavailable in this wallet build.'
            }
          })
          return
        }
        if (chainId === 'near' && !areNearOperationsEnabled()) {
          respond({
            error: {
              code: 4200,
              message: 'The NEAR provider is unavailable in this wallet build.'
            }
          })
          return
        }
        if (
          isExplicitMultichainConnectRequest(parsedMessage) ||
          (chainId === 'multichain' && request.method === 'wallet_createSession')
        ) {
          const unlockRequired = await needsUnlock({
            hasUnlockSession: () => credentialSession.hasUnlockSession()
          })
          const requestedScopes =
            chainId === 'multichain' &&
            request.params &&
            !Array.isArray(request.params) &&
            isRuntimeRecord(Reflect.get(request.params, 'scopes'))
              ? (Reflect.get(request.params, 'scopes') as Record<string, unknown>)
              : null
          const activeAccount = await accountNetworksCoordinator.readActiveAccount()
          const automaticSession =
            chainId === 'multichain' &&
            request.method === 'wallet_createSession' &&
            (await dappManager.canAutoConnectSession(origin))
          const needsZcashRuntime = Boolean(
            !automaticSession &&
            requestedScopes &&
            Object.prototype.hasOwnProperty.call(
              requestedScopes,
              getZcashChainId(DEFAULT_NETWORK)
            ) &&
            activeAccount?.chainIds.includes(getZcashChainId(DEFAULT_NETWORK))
          )
          if (unlockRequired) await promptUnlock({ restoreZcashRuntime: needsZcashRuntime })
        }
        const declaredFaviconUrl = parsedMessage.siteMetadata?.faviconUrl
        const tabFaviconUrl = declaredFaviconUrl?.startsWith('data:image/')
          ? declaredFaviconUrl
          : typeof sender.tab?.favIconUrl === 'string' && sender.tab.favIconUrl.length > 0
            ? sender.tab.favIconUrl
            : declaredFaviconUrl
        const tabInfo = {
          ...(sender.tab?.title === undefined ? {} : { title: sender.tab.title }),
          ...(tabFaviconUrl === undefined ? {} : { favIconUrl: tabFaviconUrl }),
          ...(sender.tab?.url === undefined ? {} : { pageUrl: sender.tab.url })
        }
        let result: unknown
        if (chainId === 'shield') {
          result = await handleShieldDappChainRequest({
            method: request.method,
            params: request.params,
            origin,
            getCoordinator: () => confidentialFundingCoordinator,
            promptUnlock: () => promptUnlock(),
            readActiveAccount: () => accountNetworksCoordinator.readActiveAccount(),
            requestExternalApproval: (approvalOrigin, action, summary) =>
              dappHandler.requestExternalApproval(approvalOrigin, action, summary)
          })
        } else if (chainId === 'multichain') {
          if (!multichainSessionDAppHandler) {
            throw new Error('Multichain session runtime is unavailable')
          }
          const previousChainId =
            request.method === 'wallet_createSession'
              ? (await evmDAppOrigins.get(origin)).getCaip2ChainId()
              : null
          result = await multichainSessionDAppHandler.request(
            {
              method: request.method as Caip25RuntimeMethod,
              ...(request.params === undefined ? {} : { params: request.params })
            },
            origin,
            tabInfo
          )
          if (previousChainId !== null) await notifyEvmSiteChainChanged(origin, previousChainId)
        } else {
          result = await dispatchDAppChainRequest(chainId, request, origin, tabInfo)
          if (
            isExplicitMultichainConnectRequest(parsedMessage) ||
            request.method === 'zcash_requestAccounts' ||
            request.method === 'zcash_disconnect' ||
            request.method === 'disconnect' ||
            request.method === 'wallet_revokePermissions'
          ) {
            await multichainSessionDAppHandler?.notifySessionChanged(origin)
          }
        }
        respond({ result })
      } catch (error) {
        respond({
          error:
            parsedMessage.chainId === 'multichain'
              ? toCaip25ErrorShape(error)
              : parsedMessage.chainId === 'evm'
                ? toEip1193ErrorShape(error)
                : parsedMessage.chainId === 'bitcoin'
                  ? toBitcoinProviderErrorShape(error)
                  : parsedMessage.chainId === 'solana' || parsedMessage.chainId === 'near'
                    ? toNativeTransferProviderErrorShape(error)
                    : parsedMessage.chainId === 'shield'
                      ? toShieldProviderErrorShape(error)
                      : error instanceof Error
                        ? error.message
                        : 'dApp request failed'
        })
      }
    })
    void handling.finally(() => viewingKeySource?.dispose())
    return true
  }

  if (!isTrustedExtensionSender(sender, chrome.runtime.id)) {
    if (runtimeMessage.type === 'WORKER_RPC') {
      sendResponse({ error: 'Unauthorized Worker RPC sender' })
      return true
    }
    return false
  }

  if (runtimeMessage.type === 'RUN_ZCASH_VOTING') {
    const action = runtimeMessage.action
    const actions = new Set([
      'discoverRounds',
      'checkEligibility',
      'roundStatus',
      'prepareRound',
      'roundProposals',
      'submitDelegation',
      'submitBallot',
      'resumeRound',
      'clearRound'
    ])
    const readActions = new Set(['discoverRounds', 'roundStatus', 'roundProposals'])
    const roundActions = new Set([...actions].filter(value => value !== 'discoverRounds'))
    const expectedKeys =
      action === 'discoverRounds'
        ? ['type', 'action', 'walletId', 'accountId']
        : action === 'submitBallot'
          ? ['type', 'action', 'walletId', 'accountId', 'roundId', 'decisions']
          : ['type', 'action', 'walletId', 'accountId', 'roundId']
    if (
      typeof action !== 'string' ||
      !actions.has(action) ||
      !hasExactRuntimeKeys(runtimeMessage, expectedKeys) ||
      typeof runtimeMessage.walletId !== 'string' ||
      runtimeMessage.walletId.length === 0 ||
      typeof runtimeMessage.accountId !== 'string' ||
      runtimeMessage.accountId.length === 0 ||
      (roundActions.has(action) &&
        (typeof runtimeMessage.roundId !== 'string' ||
          runtimeMessage.roundId.length === 0 ||
          runtimeMessage.roundId.length > 256 ||
          /[\u0000-\u001f\u007f-\u009f]/.test(runtimeMessage.roundId)))
    ) {
      sendResponse({ success: false, error: 'Invalid Zcash voting request' })
      return true
    }

    void accountContextTransition
      .runActiveOperation(async () => {
        await rehydrateWalletStore()
        const state = useWalletStore.getState()
        const walletId = state.currentWalletId
        const accountId = state.currentAccountId
        if (!walletId || !accountId) throw new Error('Select an active Zcash account')
        if (runtimeMessage.walletId !== walletId || runtimeMessage.accountId !== accountId) {
          throw new Error('Active account changed. Review this action again.')
        }
        const wallet = state.getWallet(walletId)
        if (!wallet || isZcashHardwareKeySource(wallet.keySource)) {
          throw new Error('Voting requires a software wallet')
        }
        await assertActiveBackgroundAccountScope(walletId, accountId)
        const account = wallet.accounts.find(candidate => candidate.id === accountId)
        if (!account) throw new Error('Active Zcash account is unavailable')
        const catalog = await accountNetworksCoordinator.readCatalog()
        const activeAccount = catalog?.accounts.find(
          candidate => candidate.active && candidate.accountId === accountId
        )
        if (
          !activeAccount ||
          activeAccount.walletId !== walletId ||
          activeAccount.walletSource.kind !== 'software' ||
          !activeAccount.networks.some(
            network => network.chainId === getZcashChainId(DEFAULT_NETWORK)
          )
        ) {
          throw new Error('The active account does not support Zcash voting')
        }

        const readyReadCore = readActions.has(action)
          ? backgroundZcashWalletRuntime.getReadyAccountCore(walletId, accountId)
          : null
        const execute = async () => {
          const core = readyReadCore ?? (await prepareWalletCoreForTx(walletId, accountId))
          switch (action) {
            case 'discoverRounds':
              return core.discoverVotingRounds()
            case 'checkEligibility':
              return core.checkVotingEligibility(runtimeMessage.roundId as string)
            case 'roundStatus':
              return core.getVotingRoundStatus(runtimeMessage.roundId as string)
            case 'prepareRound':
              return core.prepareVotingRound(runtimeMessage.roundId as string)
            case 'roundProposals':
              return core.getVotingRoundProposals(runtimeMessage.roundId as string)
            case 'submitDelegation': {
              const binding = await credentialSession.getCredentialBinding(walletId)
              return core.submitVotingDelegation(runtimeMessage.roundId as string, {
                credentialGenerationId: binding.credentialGenerationId,
                globalUnlockEpoch: binding.globalUnlockEpoch
              })
            }
            case 'submitBallot':
              return core
                .getVotingRoundProposals(runtimeMessage.roundId as string)
                .then(proposals =>
                  core.submitVotingBallot(
                    runtimeMessage.roundId as string,
                    validateVotingDecisions(proposals, runtimeMessage.decisions)
                  )
                )
            case 'resumeRound':
              return core.resumeVotingRound(runtimeMessage.roundId as string)
            case 'clearRound':
              return core.clearVotingRound(runtimeMessage.roundId as string)
          }
        }
        if (readyReadCore) {
          if (!(await credentialSession.hasUnlockSession())) {
            throw new Error('Wallet locked and no attested credential session is available')
          }
          return execute()
        }
        return withTxSyncPause(walletId, execute)
      })
      .then(result => sendResponse({ success: true, result }))
      .catch(error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Zcash voting request failed'
        })
      )
    return true
  }

  if (
    runtimeMessage.type === 'START_COMBINED_EVM_SWAP' ||
    runtimeMessage.type === 'GET_COMBINED_EVM_SWAP'
  ) {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      sendResponse({ error: 'Unauthorized Swap sender' })
      return true
    }
    void multichainStartupReady
      .then(() => multichainRuntimeReady)
      .then(() =>
        runtimeMessage.type === 'START_COMBINED_EVM_SWAP'
          ? combinedEvmSwap.start(runtimeMessage.input)
          : combinedEvmSwap.get(parseTransactionId(runtimeMessage.transactionId))
      )
      .then(
        result => sendResponse({ result }),
        error => {
          if (runtimeMessage.type === 'START_COMBINED_EVM_SWAP') {
            const reason =
              error instanceof CombinedEvmSwapReviewError
                ? error.reason
                : mapEvmWalletRuntimeError(error).code
            logger.warn(`[Swap] ${runtimeMessage.type} failed (${reason})`)
          }
          sendResponse({ error: 'Swap review is unavailable. Review the Swap again.' })
        }
      )
    return true
  }

  if (
    runtimeMessage.type === 'SAVE_SWAP_APPROVAL_CONTINUATION' ||
    runtimeMessage.type === 'GET_SWAP_APPROVAL_CONTINUATION' ||
    runtimeMessage.type === 'CONTINUE_SWAP_AFTER_APPROVAL' ||
    runtimeMessage.type === 'CLEAR_SWAP_APPROVAL_CONTINUATION'
  ) {
    const type = runtimeMessage.type
    const canRead = getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
    if (!canRead) {
      sendResponse({ error: 'Unauthorized Swap continuation sender' })
      return true
    }
    void (async () => {
      const readActive = async () => {
        await rehydrateWalletStore()
        const state = useWalletStore.getState()
        const catalog = await accountNetworksCoordinator.readCatalog()
        const account = catalog?.accounts.find(candidate => candidate.active)
        return {
          network: state.currentNetwork,
          walletId: account?.walletId ?? null,
          accountId: account?.accountId ?? null
        }
      }
      if (type === 'SAVE_SWAP_APPROVAL_CONTINUATION') {
        if (!evmTransferRouter) throw new Error('EVM transfer is unavailable')
        return saveSwapApprovalContinuation(runtimeMessage.input, evmTransferRouter, readActive)
      }
      if (typeof runtimeMessage.transactionId !== 'string')
        throw new Error('Invalid transaction ID')
      if (type === 'GET_SWAP_APPROVAL_CONTINUATION')
        return readSwapApprovalContinuation(runtimeMessage.transactionId, readActive)
      if (type === 'CONTINUE_SWAP_AFTER_APPROVAL') {
        if (!evmTransferRouter) throw new Error('EVM transfer is unavailable')
        return continueSwapAfterApproval(
          runtimeMessage.transactionId,
          evmTransferRouter,
          readActive,
          async record => {
            const quoteHandle = record.quoteHandle
            const quoteRequestKey = record.quoteRequestKey
            const service = rheaSwapService
            if (!quoteHandle || !quoteRequestKey || !service) return null
            return accountContextTransition.runActiveOperation(async () => {
              try {
                await requireCurrentPrivateSwapQuote(quoteHandle, record.sourceMode)
                const { request, scope } = await service.readQuoteSecurityContext(quoteHandle)
                const requestKey: unknown = JSON.parse(quoteRequestKey)
                if (
                  !Array.isArray(requestKey) ||
                  requestKey.length !== 4 ||
                  requestKey[0] !== record.sourceAssetId ||
                  requestKey[1] !== record.destinationAssetId ||
                  JSON.stringify(
                    toRheaSwapProtocolRequest(
                      parseRheaSwapQuoteRequest(requestKey[3]),
                      isNoirPublicConfidentialTransferReferral(request.extensions?.referral)
                        ? scope?.purpose
                        : undefined
                    )
                  ) !== JSON.stringify(request)
                )
                  return null
                const source = parseAssetId(record.sourceAssetId)
                if (
                  typeof request.tokenIn.decimals !== 'number' ||
                  request.fromChain !== record.chainId.slice('eip155:'.length) ||
                  request.sender.toLowerCase() !== record.owner.toLowerCase() ||
                  request.recipient?.toLowerCase() !== record.recipientAddress.toLowerCase() ||
                  request.tokenIn.address.toLowerCase() !== record.token.toLowerCase() ||
                  request.amountIn !==
                    parseDisplayUnitAmount(record.amountIn, request.tokenIn.decimals) ||
                  source.chainId !== record.chainId ||
                  source.namespace !== 'erc20' ||
                  source.reference.toLowerCase() !== record.token.toLowerCase()
                )
                  return null
                let approval
                try {
                  approval = (await service.readEvmTransactionPlan(quoteHandle)).approval
                } catch {
                  approval = (await service.readEvmSignaturePlan(quoteHandle)).approval
                }
                if (
                  !approval ||
                  approval.transaction.to.toLowerCase() !== record.token.toLowerCase() ||
                  approval.spender.toLowerCase() !== record.spender.toLowerCase() ||
                  approval.amountRaw !== record.amountRaw
                )
                  return null
                return service.readQuoteView(quoteHandle)
              } catch {
                return null
              }
            })
          }
        )
      }
      await clearSwapApprovalContinuation(runtimeMessage.transactionId)
      return true
    })()
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Swap continuation failed' })
      )
    return true
  }
  if (
    [
      'GET_LEDGER_SIGNING_REQUEST',
      'SUBMIT_LEDGER_SIGNING_RESPONSE',
      'CANCEL_LEDGER_SIGNING_REQUEST',
      'GET_LEDGER_PROVISIONING_CREDENTIAL',
      'GET_HARDWARE_TRANSFER_VENDOR'
    ].includes(message.type)
  ) {
    if (!isTrustedRuntimeMessageSender(message.type, sender, chrome.runtime.id)) {
      sendResponse({ error: 'Unauthorized Ledger runtime sender' })
      return true
    }
    try {
      message = parseTrustedExtensionRuntimeMessage(runtimeMessage)
    } catch {
      sendResponse({ error: 'Invalid Ledger runtime message' })
      return true
    }
  }
  if (
    message.type === 'GET_LEDGER_SIGNING_REQUEST' ||
    message.type === 'SUBMIT_LEDGER_SIGNING_RESPONSE' ||
    message.type === 'CANCEL_LEDGER_SIGNING_REQUEST'
  ) {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign')) {
      sendResponse({ error: 'Unauthorized Ledger signing sender' })
      return true
    }
    const operation =
      message.type === 'GET_LEDGER_SIGNING_REQUEST'
        ? getLedgerSigningRequest(message.requestId, sender.tab?.id)
        : message.type === 'SUBMIT_LEDGER_SIGNING_RESPONSE'
          ? submitLedgerSigningResponse(message.requestId, message.response, sender.tab?.id)
          : getLedgerSigningRequest(message.requestId, sender.tab?.id).then(() =>
              cancelLedgerSigning(message.requestId)
            )
    void operation
      .then(result => sendResponse({ result: result ?? true }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Ledger signing failed' })
      )
    return true
  }
  if (message.type === 'GET_LEDGER_PROVISIONING_CREDENTIAL') {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-connect')) {
      sendResponse({ error: 'Unauthorized Ledger setup sender' })
      return true
    }
    void readLedgerProvisioningCredential(message.walletId)
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Ledger Wallet unavailable'
        })
      )
    return true
  }
  if (message.type === 'GET_HARDWARE_TRANSFER_VENDOR') {
    const operation =
      message.family === 'evm'
        ? evmTransferRouter?.getExternalSigningRequest(message.transactionId)
        : message.family === 'bitcoin'
          ? bitcoinTransferController?.getExternalSigningRequest(message.transactionId)
          : undefined
    if (!operation) {
      sendResponse({ error: 'Hardware signing unavailable' })
      return true
    }
    void operation
      .then(result => sendResponse({ result: result?.vendor ?? 'keystone' }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Hardware signing unavailable'
        })
      )
    return true
  }
  if (NYM_PRIVATE_BROADCAST.available && message.type === NYM_PRIVATE_FETCH_MESSAGE) {
    const reply = (value: NymRelayReply) => sendResponse(value)
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      reply({ ok: false, error: 'Unauthorized private request sender' })
      return true
    }
    let request
    try {
      request = parseNymRelayRequest(runtimeMessage.request)
    } catch {
      reply({ ok: false, error: 'Invalid private request' })
      return true
    }
    void forwardNymPrivateFetchToOffscreen(request).then(
      response => reply({ ok: true, response }),
      error =>
        reply({
          ok: false,
          error: error instanceof Error ? error.message : 'Private network unavailable'
        })
    )
    return true
  }

  if (message.type === 'WORKER_RPC') {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      sendResponse({ error: 'Unauthorized Worker RPC sender' })
      return true
    }
    let rpcMessage
    try {
      rpcMessage = parseWorkerRpcRuntimeMessage(runtimeMessage)
    } catch {
      sendResponse({ error: 'Invalid Worker RPC message' })
      return true
    }

    if (rpcMessage.method === 'zeroIndexer.setOptions') {
      sendResponse({ error: 'Privacy broadcast settings are Background-only' })
      return true
    }

    if (rpcMessage.method === 'wallet.exportViewingKey') {
      sendResponse({ error: 'Viewing key Worker RPC is Background-only' })
      return true
    }

    if (rpcMessage.method.startsWith('multichain.')) {
      if (!MULTICHAIN_WORKER_RPC_METHODS.has(rpcMessage.method)) {
        sendResponse({ error: 'Unsupported Multichain Worker RPC method' })
        return true
      }
      if (rpcMessage.method === 'multichain.execute') {
        const authorization = authorizeMultichainExtensionCommand(rpcMessage.payload.command)
        if (!authorization.allowed) {
          sendResponse({
            error:
              authorization.reason === 'invalid-command'
                ? 'Invalid Multichain Worker command'
                : 'Multichain capability is Background-only'
          })
          return true
        }
      }
      let forwardedMethod = rpcMessage.method
      if (
        __MULTICHAIN_CONFORMANCE_RPC_ENABLED__ &&
        (rpcMessage.method === 'multichain.conformance-execute' ||
          rpcMessage.method === 'multichain.conformance-restart')
      ) {
        forwardedMethod =
          rpcMessage.method === 'multichain.conformance-execute'
            ? 'multichain.execute'
            : 'multichain.restart'
      }
      void forwardKeyringRpcToOffscreen(forwardedMethod, rpcMessage.payload)
        .then(result => sendResponse({ result }))
        .catch(error => {
          sendResponse({
            error: error instanceof Error ? error.message : 'Worker RPC routing failed'
          })
        })
      return true
    }

    if (
      __MULTICHAIN_CONFORMANCE_RPC_ENABLED__ &&
      rpcMessage.method.startsWith('session.conformance-')
    ) {
      const forwardedMethod =
        rpcMessage.method === 'session.conformance-unlock'
          ? 'session.unlock'
          : rpcMessage.method === 'session.conformance-attest'
            ? 'session.attest'
            : rpcMessage.method === 'session.conformance-lock'
              ? 'session.lock'
              : null
      if (!forwardedMethod) {
        sendResponse({ error: 'Unsupported credential session conformance method' })
        return true
      }
      void forwardKeyringRpcToOffscreen(forwardedMethod, rpcMessage.payload)
        .then(result => sendResponse({ result }))
        .catch(error => {
          sendResponse({
            error: error instanceof Error ? error.message : 'Credential session routing failed'
          })
        })
      return true
    }

    if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__ && rpcMessage.method === 'evm.conformance-poll') {
      if (!evmTransactionMonitor) {
        sendResponse({ error: 'EVM transaction monitor is unavailable' })
        return true
      }
      void evmTransactionMonitor
        .pollConformanceScopes(rpcMessage.payload.scopes)
        .then(result => sendResponse({ result }))
        .catch(error => {
          sendResponse({
            error: error instanceof Error ? error.message : 'EVM monitor poll failed'
          })
        })
      return true
    }

    if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__ && rpcMessage.method === 'evm.conformance-sign') {
      if (
        !evmSigningConformanceClient ||
        !hasExactRuntimeKeys(rpcMessage.payload, ['keyDomainId', 'signingPayload']) ||
        typeof rpcMessage.payload.keyDomainId !== 'string' ||
        !isRuntimeRecord(rpcMessage.payload.signingPayload)
      ) {
        sendResponse({ error: 'Invalid EVM signing conformance request' })
        return true
      }
      const keyDomainId = parseKeyDomainId(rpcMessage.payload.keyDomainId)
      const signingPayload = rpcMessage.payload
        .signingPayload as unknown as EvmSigningPreparePayload
      void Promise.all([
        evmSigningConformanceClient.prepare(keyDomainId, signingPayload),
        computeEvmSigningPayloadFingerprint(signingPayload.transaction)
      ])
        .then(async ([prepared, hostFingerprint]) => ({
          prepared,
          signed: await evmSigningConformanceClient.confirm(keyDomainId, prepared.commandId),
          hostFingerprint
        }))
        .then(result => sendResponse({ result }))
        .catch(error => {
          sendResponse({
            error: error instanceof Error ? error.message : 'EVM signing conformance failed'
          })
        })
      return true
    }

    if (rpcMessage.method.startsWith('session.') || rpcMessage.method.startsWith('credential.')) {
      sendResponse({ error: 'Credential session RPC is Background-only' })
      return true
    }

    void forwardKeyringRpcToOffscreen(rpcMessage.method, rpcMessage.payload)
      .then(result => sendResponse({ result }))
      .catch(error => {
        sendResponse(encodeWorkerRpcError(error))
      })
    return true
  }

  // Internal Background-to-Offscreen route; handled only by the Offscreen Document.
  if (message.type === 'KEYRING_WORKER_RPC') {
    return false
  }

  if (message.type === 'ZCASH_TRANSACTION_OUTCOME') {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document') {
      sendResponse({ error: 'Unauthorized transaction outcome sender' })
      return true
    }
    void multichainStartupReady
      .then(() =>
        accountContextTransition.runActiveOperation(async () => {
          const scope = getZcashAccountScopes().find(item => item.accountKey === message.accountKey)
          if (!scope || typeof message.transactionId !== 'string') return
          const transaction = (await loadTransactions(scope.accountKey)).find(
            item => item.id === message.transactionId
          )
          if (!transaction?.txHash) return
          void chrome.runtime
            .sendMessage({
              type: 'ZCASH_TX_COMPLETED',
              accountKey: scope.accountKey,
              transactionId: transaction.id,
              txHash: transaction.txHash
            })
            .catch(() => {})
          void chrome.runtime
            .sendMessage({ type: 'TRANSACTION_UPDATED', accountKey: scope.accountKey })
            .catch(() => {})
          await zcashTxMonitor.restoreStuckWithdrawals([scope])
          if (transaction.type === 'swap') {
            await rheaSwapTransactionMonitor?.restorePendingZcashSwaps([scope])
          }
        })
      )
      .then(() => sendResponse({ success: true }))
      .catch(() => sendResponse({ error: 'Transaction monitoring deferred' }))
    return true
  }

  // Ignore OFFSCREEN_READY messages - they are handled by client.ts
  if (message.type === 'OFFSCREEN_READY') {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document') {
      sendResponse({ error: 'Unauthorized Offscreen ready sender' })
      return true
    }
    return false
  }

  // Background broadcasts this event to extension pages after an independent
  // Bitcoin refresh. The sender does not need a response from this listener.
  if (message.type === 'PORTFOLIO_UPDATED') {
    return false
  }

  if (
    message.type === 'DAPP_APPROVAL_RESULT' ||
    message.type === 'DAPP_NETWORK_FEE_TIER_CHANGE' ||
    message.type === 'DAPP_EVM_FEE_SELECTION_CHANGE' ||
    message.type === 'DAPP_EVM_FEE_TIER_PREVIEWS' ||
    message.type === 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE' ||
    message.type === 'HW_SIGN_RESULT' ||
    message.type === 'UNLOCK_SUCCESS' ||
    message.type === 'CLEAR_WALLET_INIT_STATE' ||
    message.type === 'RECONCILE_WALLET_STATE' ||
    message.type === 'SYNC_ABORT_WALLET' ||
    message.type === 'SYNC_CLEAR_ABORT'
  ) {
    return false
  }

  if (!isTrustedRuntimeMessageSender(message.type, sender, chrome.runtime.id)) {
    sendResponse({ error: 'Unauthorized runtime message sender' })
    return true
  }

  try {
    message = parseTrustedExtensionRuntimeMessage(runtimeMessage)
  } catch {
    sendResponse({ error: 'Invalid or unsupported runtime message' })
    return true
  }

  if (message.type === 'SYNC_PROGRESS') {
    syncScheduler.applySyncProgressMessage(message)
    return false
  }

  if (
    handleDiagnosticLogMessage(
      message,
      sendResponse,
      () => getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'offscreen-document'
    )
  )
    return true

  if (message.type === 'ANALYTICS_EVENT' || message.type === 'ANALYTICS_PAGE_VIEW') {
    handleAnalyticsMessage(message)
    return false
  }

  if (message.type === 'SET_EXTENSION_DISPLAY_MODE') {
    if (typeof message.sidePanelMode !== 'boolean') {
      sendResponse({ success: false, error: 'Invalid extension display mode' })
      return true
    }

    const updateDisplayMode = async () => {
      // Chrome can destroy the side-panel page as soon as it is disabled, so
      // renew activity in Background instead of relying on the page's event handler.
      const lastUserActivityAt = Date.now()
      await credentialSession.touch(lastUserActivityAt)
      await chrome.storage.local.set({
        [SecureStorage.LAST_ACTIVITY_KEY]: lastUserActivityAt
      })

      const previousMode = getAppliedSidePanelMode()
      if (message.sidePanelMode) {
        await applyExtensionDisplayMode(true)
        try {
          await persistSidePanelMode(true)
        } catch (error) {
          await applyExtensionDisplayMode(previousMode).catch(() => {})
          throw error
        }
        return
      }

      // Disabling the panel can destroy the sender page immediately. Persist
      // first so the next toolbar click reliably restores popup mode.
      await persistSidePanelMode(false)
      try {
        await applyExtensionDisplayMode(false)
      } catch (error) {
        await Promise.allSettled([
          persistSidePanelMode(previousMode),
          applyExtensionDisplayMode(previousMode)
        ])
        throw error
      }
    }

    enqueueExtensionDisplayModeUpdate(updateDisplayMode)
      .then(() => sendResponse({ success: true, sidePanelMode: getAppliedSidePanelMode() }))
      .catch(error => {
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to change extension display mode'
        })
      })
    return true
  }

  if (message.type === 'GET_EXTENSION_DISPLAY_MODE') {
    enqueueExtensionDisplayModeUpdate(async () => getAppliedSidePanelMode())
      .then(sidePanelMode => sendResponse({ success: true, sidePanelMode }))
      .catch(error => {
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read extension display mode'
        })
      })
    return true
  }

  if (message.type === 'WALLET_UNLOCK') {
    handleWalletUnlock(message.password)
      .then(sendResponse)
      .catch(error => {
        sendResponse({ error: error.message })
      })
    return true
  }

  if (message.type === 'CHECK_WALLET_AUTO_LOCK') {
    backgroundAutoLock
      .reconcile()
      .then(() => credentialSession.hasUnlockSession())
      .then(active => sendResponse({ active }))
      .catch(() => sendResponse({ error: 'Unable to check wallet auto-lock' }))
    return true
  }

  if (message.type === 'GET_WALLET_SESSION_STATE') {
    credentialSession
      .hasUnlockSession()
      .then(active => {
        sendResponse({ active })
        if (!active) {
          void backgroundAutoLock.reconcile().catch(error => {
            console.warn('[Background] Auto-lock reconciliation failed:', error)
          })
        }
      })
      .catch(() => sendResponse({ active: false }))
    return true
  }

  if (message.type === 'GET_BACKGROUND_INITIALIZATION_STATE') {
    silentInitializeWasm()
      .then(() => sendResponse({ ready: true }))
      .catch(() => sendResponse({ ready: false }))
    return true
  }

  if (message.type === 'GET_NETWORK_MODE') {
    sendResponse({
      result: { networkMode: DEFAULT_NETWORK, restartRequired: networkRestartRequired }
    })
    return true
  }

  if (message.type === 'GET_ZERO_INDEXER_OPTIONS') {
    if (
      getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document' ||
      (message.network !== 'mainnet' && message.network !== 'testnet')
    ) {
      sendResponse({ success: false, error: 'Invalid privacy broadcast network' })
      return true
    }
    if (message.network !== DEFAULT_NETWORK) {
      sendResponse({ success: true, options: null })
      return true
    }
    void readZeroIndexerEnabled()
      .then(enabled => getZeroIndexerBroadcastOptions(DEFAULT_NETWORK, enabled))
      .then(options => sendResponse({ success: true, options }))
      .catch(() =>
        sendResponse({ success: false, error: 'Could not load privacy broadcast configuration' })
      )
    return true
  }

  if (message.type === 'GET_ZERO_INDEXER_ENABLED') {
    void readZeroIndexerEnabled()
      .then(enabled => sendResponse({ success: true, enabled }))
      .catch(() => sendResponse({ success: false, error: 'Could not load privacy preference' }))
    return true
  }

  if (message.type === 'SET_ZERO_INDEXER_ENABLED') {
    if (typeof message.enabled !== 'boolean') {
      sendResponse({ success: false, error: 'Invalid privacy broadcast preference' })
      return true
    }
    void enqueueZeroIndexerUpdate(async () => {
      await writeZeroIndexerEnabled(message.enabled)
      const warning = await applyLatestZeroIndexerRuntime()
      return { enabled: message.enabled, warning }
    })
      .then(({ enabled, warning }) => {
        sendResponse({ success: true, enabled, ...(warning ? { warning } : {}) })
      })
      .catch(error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Could not save privacy preference'
        })
      )
    return true
  }

  if (message.type === 'GET_NYM_PRIVATE_BROADCAST_ENABLED') {
    void readNymRouting()
      .then(routing => sendResponse({ success: true, ...routing }))
      .catch(() => sendResponse({ success: false, error: 'Could not load privacy preference' }))
    return true
  }

  if (message.type === 'SET_NYM_ROUTE_GROUP') {
    const { group, enabled } = message
    if (
      !NYM_PRIVATE_BROADCAST.available ||
      !isNymRouteGroup(group) ||
      typeof enabled !== 'boolean'
    ) {
      sendResponse({ success: false, error: 'Invalid Nym route group' })
      return true
    }
    void nymRoutingSettings.setGroup(group, enabled).then(
      routing => sendResponse({ success: true, ...routing }),
      error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Could not save privacy preference'
        })
    )
    return true
  }

  if (message.type === 'SET_NYM_PRIVATE_BROADCAST_ENABLED') {
    if (!NYM_PRIVATE_BROADCAST.available || typeof message.enabled !== 'boolean') {
      sendResponse({ success: false, error: 'Invalid privacy broadcast preference' })
      return true
    }
    void nymRoutingSettings.setEnabled(message.enabled).then(
      routing => sendResponse({ success: true, ...routing }),
      error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Could not save privacy preference'
        })
    )
    return true
  }

  if (message.type === 'GET_NYM_PREWARM_ORIGINS') {
    void getNymPrewarmOrigins()
      .then(origins => sendResponse({ success: true, origins }))
      .catch(() => sendResponse({ success: false }))
    return true
  }

  if (message.type === NYM_TUNNEL_STATUS_MESSAGE) {
    // The wallet's pages read the tunnel's latest report from session storage.
    void chrome.storage.session
      .set({ [NYM_TUNNEL_STATUS_STORAGE_KEY]: parseNymTunnelStatus(message) })
      .catch(() => undefined)
    return false
  }

  if (message.type === 'GET_ZERO_INDEXER_NODE_STATUS') {
    if (message.refresh !== undefined && typeof message.refresh !== 'boolean') {
      sendResponse({ success: false, error: 'Invalid node refresh request' })
      return true
    }
    void getZeroIndexerNodeStatus(message.refresh === true)
      .then(status => sendResponse({ success: true, status }))
      .catch(() => sendResponse({ success: false, error: 'Could not load broadcast nodes' }))
    return true
  }

  if (
    message.type === 'SELECT_ZERO_INDEXER_NODE' ||
    message.type === 'ADD_CUSTOM_ZERO_INDEXER_NODE' ||
    message.type === 'REMOVE_CUSTOM_ZERO_INDEXER_NODE'
  ) {
    void enqueueZeroIndexerUpdate(async () => {
      const status =
        message.type === 'SELECT_ZERO_INDEXER_NODE'
          ? await selectZeroIndexerNode(message.endpointId)
          : message.type === 'ADD_CUSTOM_ZERO_INDEXER_NODE'
            ? await addCustomZeroIndexerNode(message.label, message.url)
            : await removeCustomZeroIndexerNode(message.endpointId)
      const warning = await applyLatestZeroIndexerRuntime()
      return { status, warning }
    })
      .then(({ status, warning }) => {
        sendResponse({ success: true, status, ...(warning ? { warning } : {}) })
      })
      .catch(error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Could not update broadcast nodes'
        })
      )
    return true
  }

  if (message.type === 'SWITCH_NETWORK_MODE') {
    void switchGlobalNetworkMode(message.networkMode as Network)
      .then(result => sendResponse({ result }))
      .catch(error => {
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Network mode could not be switched'
        })
      })
    return true
  }

  if (message.type === 'CLEAR_EVM_ACTIVITY') {
    void Promise.resolve()
      .then(async () => {
        if (!evmTransferRouter) throw new Error('EVM transfers are unavailable')
        const count = await evmTransferRouter.clearActivity(
          message.chainId as string,
          {
            keyDomainId: parseKeyDomainId(message.walletId),
            accountId: parseAccountId(message.accountId)
          },
          async () => {
            const settings = await chainEndpointSettingsCoordinator.read()
            if (
              networkRestartRequired ||
              message.networkMode !== DEFAULT_NETWORK ||
              walletLockCleanupPending ||
              resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings).chainId !==
                message.chainId ||
              !(await credentialSession.hasUnlockSession())
            ) {
              throw new Error('The wallet is locked or the active network changed')
            }
          }
        )
        if (count > 0)
          void chrome.runtime.sendMessage({ type: 'TRANSACTION_UPDATED' }).catch(() => {})
        sendResponse({ result: count })
      })
      .catch(() =>
        sendResponse({
          error: 'Could not clear activity. Check the account and network and try again.'
        })
      )
    return true
  }

  if (message.type === 'GET_CHAIN_ENDPOINT_SETTINGS') {
    void chainEndpointSettingsCoordinator
      .read()
      .then(result => sendResponse({ result }))
      .catch(() => sendResponse({ error: 'Chain endpoint settings are unavailable' }))
    return true
  }

  if (message.type === 'APPLY_CHAIN_ENDPOINT_SETTINGS') {
    void applyChainEndpointSettings(message.settings, message.expectedSettings)
      .then(result => {
        sendResponse({ result })
      })
      .catch(error => {
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Chain endpoint settings could not be applied'
        })
      })
    return true
  }

  if (
    message.type === 'SAVE_CUSTOM_EVM_NETWORK' ||
    message.type === 'REMOVE_CUSTOM_EVM_NETWORK' ||
    message.type === 'SELECT_ACTIVE_EVM_CHAIN'
  ) {
    void updateChainEndpointSettings(() => {
      if (message.type === 'SAVE_CUSTOM_EVM_NETWORK') {
        return chainEndpointSettingsCoordinator.saveCustomEvmNetwork(
          message.network,
          message.expectedNetwork
        )
      }
      if (message.type === 'REMOVE_CUSTOM_EVM_NETWORK') {
        return chainEndpointSettingsCoordinator.removeCustomEvmNetwork(message.network)
      }
      return chainEndpointSettingsCoordinator.selectActiveEvmChain(message.chainId as string)
    })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Network settings could not be saved'
        })
      )
    return true
  }

  if (message.type === 'GET_USER_EVM_ASSETS') {
    if (!userEvmAssetCoordinator) {
      sendResponse({ error: 'User EVM Tokens are unavailable' })
      return true
    }
    void userEvmAssetCoordinator
      .list()
      .then(result => sendResponse({ result }))
      .catch(() => sendResponse({ error: 'User EVM Tokens could not be loaded' }))
    return true
  }

  if (message.type === 'GET_MANAGED_TOKEN_ASSETS') {
    if (!userEvmAssetCoordinator || !detectedEvmAssetCoordinator || !tokenVisibility) {
      sendResponse({ error: 'Managed Tokens are unavailable' })
      return true
    }
    void (async () => {
      const policy = await readTokenDisplayPolicy()
      const model = await balanceStore.readCachedActive()
      const held = new Set<string>(
        model?.assets.flatMap(row => (BigInt(row.balance.totalRaw) > 0n ? [row.asset.id] : [])) ??
          []
      )
      for (const row of model?.confidential?.assets ?? []) {
        if (row.assetId && BigInt(row.availableRaw) > 0n) held.add(row.assetId)
      }
      const ids = new Set([
        ...policy.hiddenAssetIds,
        ...userEvmAssetRecords.map(record => record.assetId),
        ...detectedEvmAssetRecords.map(record => record.assetId),
        ...intentsProtocolAssetIds,
        ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
          .filter(asset => asset.kind === 'token')
          .map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference}`)
      ])
      const hiddenAssetIds = [...ids].filter(
        id => !isPortfolioTokenVisible(id, held.has(id), policy)
      )
      sendResponse({
        result: {
          userAssets: userEvmAssetRecords,
          detectedAssets: detectedEvmAssetRecords.filter(
            record =>
              policy.allowedAssetIds.has(record.assetId) ||
              policy.visibleAssetIds.has(record.assetId)
          ),
          hiddenAssetIds,
          protocolAssetIds: intentsProtocolAssetIds
        }
      })
    })().catch(() => sendResponse({ error: 'Managed Tokens could not be loaded' }))
    return true
  }

  if (message.type === 'INSPECT_USER_EVM_ASSET') {
    if (!userEvmAssetCoordinator) {
      sendResponse({ error: 'User EVM Tokens are unavailable' })
      return true
    }
    void userEvmAssetCoordinator
      .inspect({ chainId: message.chainId, contractAddress: message.contractAddress })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Token contract could not be verified'
        })
      )
    return true
  }

  if (message.type === 'ADD_USER_EVM_ASSET') {
    if (!userEvmAssetCoordinator) {
      sendResponse({ error: 'User EVM Tokens are unavailable' })
      return true
    }
    const coordinator = userEvmAssetCoordinator
    void credentialSession
      .hasUnlockSession()
      .then(async unlocked => {
        if (!unlocked) throw new Error('Unlock the wallet before adding a Token')
        const result = await coordinator.add(message.candidate)
        await tokenVisibility?.setHidden(result.assetId, false)
        await refreshMultichainRuntimeForUserAssets(true, [result.chainId])
        void refreshAssetPrices(result.assetId).catch(() => {})
        return result
      })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Token could not be added'
        })
      )
    return true
  }

  if (message.type === 'ENABLE_INTENTS_EVM_ASSETS') {
    if (!userEvmAssetCoordinator || !tokenVisibility) {
      sendResponse({ error: 'EVM Tokens are unavailable' })
      return true
    }
    if (
      !Array.isArray(message.assets) ||
      message.assets.length === 0 ||
      message.assets.length > 64
    ) {
      sendResponse({ error: 'Invalid Intents EVM Token list' })
      return true
    }
    let inputs: Array<{
      chainId: string
      contractAddress: string
      expectedDecimals: number
      iconUrl?: string
    }>
    try {
      inputs = message.assets.map((value: unknown) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          throw new Error('Invalid Intents EVM Token')
        }
        const record = value as Record<string, unknown>
        if (
          typeof record.chainId !== 'string' ||
          typeof record.contractAddress !== 'string' ||
          !Number.isSafeInteger(record.expectedDecimals) ||
          (record.expectedDecimals as number) < 0 ||
          (record.expectedDecimals as number) > 255 ||
          (record.iconUrl !== undefined && typeof record.iconUrl !== 'string')
        ) {
          throw new Error('Invalid Intents EVM Token')
        }
        return {
          chainId: record.chainId,
          contractAddress: record.contractAddress,
          expectedDecimals: record.expectedDecimals as number,
          ...(record.iconUrl === undefined ? {} : { iconUrl: record.iconUrl })
        }
      })
    } catch {
      sendResponse({ error: 'Invalid Intents EVM Token list' })
      return true
    }
    const coordinator = userEvmAssetCoordinator
    const visibility = tokenVisibility
    void credentialSession
      .hasUnlockSession()
      .then(async unlocked => {
        if (!unlocked) throw new Error('Unlock the wallet before changing Token visibility')
        const existingSources = new Map(
          userEvmAssetRecords.map(asset => [asset.assetId, asset.source] as const)
        )
        const enabled: UserEvmAssetRecord[] = []
        const errors: string[] = []
        for (const input of inputs) {
          try {
            const record = await coordinator.ensure(input)
            if (message.show) await visibility.setHidden(record.assetId, false)
            enabled.push(record)
          } catch (error) {
            errors.push(error instanceof Error ? error.message : 'Token could not be enabled')
          }
        }
        if (enabled.some(asset => existingSources.get(asset.assetId) !== asset.source)) {
          await refreshMultichainRuntimeForUserAssets(false, [
            ...new Set(enabled.map(asset => asset.chainId))
          ])
        }
        if (enabled.length === 0) {
          throw new Error(errors[0] || 'Tokens could not be enabled')
        }
        return { assets: enabled, failed: errors.length }
      })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Tokens could not be enabled'
        })
      )
    return true
  }

  if (message.type === 'REMOVE_USER_EVM_ASSET') {
    if (!userEvmAssetCoordinator) {
      sendResponse({ error: 'User EVM Tokens are unavailable' })
      return true
    }
    const coordinator = userEvmAssetCoordinator
    void credentialSession
      .hasUnlockSession()
      .then(async unlocked => {
        if (!unlocked) throw new Error('Unlock the wallet before removing a Token')
        const chainId = parseAssetId(message.assetId).chainId
        const removed = await coordinator.remove(message.assetId)
        if (!removed) throw new Error('The Token is not in the user asset list')
        await refreshMultichainRuntimeForUserAssets(true, [chainId])
        return { removed: true as const }
      })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Token could not be removed'
        })
      )
    return true
  }

  if (message.type === 'SET_TOKEN_HIDDEN') {
    if (!tokenVisibility) {
      sendResponse({ error: 'Token visibility is unavailable' })
      return true
    }
    const visibility = tokenVisibility
    void credentialSession
      .hasUnlockSession()
      .then(async unlocked => {
        if (!unlocked) throw new Error('Unlock the wallet before changing Token visibility')
        await visibility.setHidden(message.assetId, message.hidden)
        return { hidden: message.hidden as boolean }
      })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Token visibility could not be changed'
        })
      )
    return true
  }

  if (message.type === 'GET_EVM_PORTFOLIO') {
    if (!evmPortfolioConformanceCoordinator) {
      sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
      return true
    }
    const operation =
      message.action === 'read'
        ? evmPortfolioConformanceCoordinator.readCachedActive()
        : evmPortfolioConformanceCoordinator.refreshActive()
    void operation
      .then(result => sendResponse({ result }))
      .catch(error => {
        sendResponse({ error: mapEvmWalletRuntimeError(error) })
      })
    return true
  }

  if (message.type === 'GET_SWAP_TOKEN_CATALOG') {
    void backgroundSwapTokenCatalog
      .read()
      .then(tokens => {
        sendResponse({ result: tokens })
        if (!intentsProtocolCatalogKey) void refreshIntentsProtocolAssets().catch(() => {})
      })
      .catch(() =>
        sendResponse({ error: 'Token list is temporarily unavailable. Please try again shortly.' })
      )
    return true
  }

  if (message.type === 'REFRESH_INTENTS_PROTOCOL_ASSETS') {
    void refreshIntentsProtocolAssets(message.force === true)
      .then(() => sendResponse({ result: { refreshed: true } }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error && error.message.length <= 256
              ? error.message
              : 'Intents Token catalog could not be refreshed'
        })
      )
    return true
  }

  if (message.type === 'GET_TOKEN_CONTRACT_ICON') {
    void lookupTokenContractIcon(message.identity as string, () => true).then(
      result => sendResponse({ result }),
      () => sendResponse({ result: null })
    )
    return true
  }

  if (balanceStore.route(message, sendResponse)) return true

  if (message.type === 'GET_ACTIVITY') {
    void activityCoordinator
      .readActive({
        includeSupplemental: message.action !== 'read',
        accountMode: message.executionMode ?? 'all',
        chainIds: Array.isArray(message.chainIds) ? message.chainIds : undefined,
        historyPageCount: message.historyPageCount,
        protocolProvider: message.protocolProvider
      })
      .then(result => {
        if (result && message.action !== 'read') {
          void Promise.allSettled([readAssetPrices(), balanceStore.readCachedActive()])
            .then(([prices, portfolio]) =>
              observeActivityReceipts(
                result.scope,
                result.items,
                prices.status === 'fulfilled' ? prices.value : undefined,
                portfolio.status === 'fulfilled' ? (portfolio.value?.assets ?? []) : []
              )
            )
            .catch(() => {})
        }
        const zcashDiscoveryTxids =
          result && !message.protocolProvider && message.executionMode !== 'private'
            ? readZcashTransparentDiscoveries(
                DEFAULT_NETWORK,
                result.scope.keyDomainId,
                result.scope.accountId
              )
            : []
        sendResponse({
          result: zcashDiscoveryTxids.length ? { ...result, zcashDiscoveryTxids } : result
        })
      })
      .catch(error => {
        console.warn(
          '[Background] Activity request failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
        sendResponse({
          error: createEvmWalletRuntimeError('request-failed')
        })
      })
    return true
  }

  if (message.type === 'GET_BITCOIN_ACTIVITY') {
    void activityCoordinator
      .readActive({ includeSupplemental: message.action !== 'read', accountMode: 'main' })
      .then(result => sendResponse({ result }))
      .catch(error => {
        console.warn(
          '[Background] Bitcoin Activity request failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
        sendResponse({
          error: createBitcoinWalletRuntimeError('request-failed')
        })
      })
    return true
  }

  if (message.type === 'GET_BITCOIN_WALLET_IDENTITY') {
    if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
      sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
      return true
    }
    void bitcoinDAppHandler
      .getActiveWalletIdentity()
      .then(result => sendResponse({ result }))
      .catch(error => sendResponse({ error: mapBitcoinWalletRuntimeError(error) }))
    return true
  }

  if (message.type === 'REFRESH_ASSET_PRICES') {
    void runtimeNetworkReady
      .then(async network => {
        if (message.network !== network) return null
        const assetId =
          typeof message.assetId === 'string' ? parseAssetId(message.assetId).id : undefined
        if (typeof message.swapTokenDecimals === 'number') {
          return assetId
            ? (await assetPriceStore).refreshSwapPrice(assetId, message.swapTokenDecimals)
            : null
        }
        return refreshAssetPrices(assetId)
      })
      .then(result => sendResponse({ result }))
      .catch(() => sendResponse({ result: null }))
    return true
  }

  if (
    message.type === 'GET_RHEA_SWAP_TOKENS' ||
    message.type === 'QUOTE_RHEA_SWAP' ||
    message.type === 'SELECT_RHEA_SWAP_ROUTE' ||
    message.type === 'PREPARE_RHEA_SWAP' ||
    message.type === 'GET_RHEA_SWAP_EVM_PLAN' ||
    message.type === 'GET_RHEA_SWAP_EVM_SIGNATURE_PLAN' ||
    message.type === 'PREPARE_RHEA_SWAP_EVM_SIGNATURE' ||
    message.type === 'CONFIRM_RHEA_SWAP_EVM_SIGNATURE' ||
    message.type === 'CANCEL_RHEA_SWAP_EVM_SIGNATURE' ||
    message.type === 'PREPARE_RHEA_SWAP_SOLANA' ||
    message.type === 'CONFIRM_RHEA_SWAP_SOLANA' ||
    message.type === 'CANCEL_RHEA_SWAP_SOLANA' ||
    message.type === 'PREPARE_RHEA_SWAP_NEAR' ||
    message.type === 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD' ||
    message.type === 'READ_RHEA_SWAP_NEAR_NETWORK_FEE' ||
    message.type === 'CONFIRM_RHEA_SWAP_NEAR' ||
    message.type === 'CANCEL_RHEA_SWAP_NEAR' ||
    message.type === 'RECORD_RHEA_SWAP_SUBMISSION' ||
    message.type === 'REPORT_RHEA_SWAP_SUBMISSION' ||
    message.type === 'GET_RHEA_SWAP_ORDER_STATUS' ||
    message.type === 'DISCARD_RHEA_SWAP'
  ) {
    if (!rheaSwapService || !rheaSwapEvmSignatureCoordinator) {
      sendResponse({ error: 'RHEA Swap is unavailable in this build or network' })
      return true
    }
    const solanaCoordinator = rheaSwapSolanaCoordinator
    const nearCoordinator = rheaSwapNearCoordinator
    if (
      (message.type === 'PREPARE_RHEA_SWAP_SOLANA' ||
        message.type === 'CONFIRM_RHEA_SWAP_SOLANA' ||
        message.type === 'CANCEL_RHEA_SWAP_SOLANA') &&
      !solanaCoordinator
    ) {
      sendResponse({ error: 'RHEA Swap Solana execution is unavailable in this build' })
      return true
    }
    if (
      (message.type === 'PREPARE_RHEA_SWAP_NEAR' ||
        message.type === 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD' ||
        message.type === 'READ_RHEA_SWAP_NEAR_NETWORK_FEE' ||
        message.type === 'CONFIRM_RHEA_SWAP_NEAR' ||
        message.type === 'CANCEL_RHEA_SWAP_NEAR') &&
      !nearCoordinator
    ) {
      sendResponse({ error: 'RHEA Swap NEAR execution is unavailable in this build' })
      return true
    }
    const runScopedSwap = <T>(
      quoteHandle: string,
      action: () => Promise<T>,
      executionMode?: 'main' | 'private',
      binding?: RheaSwapTransactionBinding
    ): Promise<T> =>
      accountContextTransition.runActiveOperation(async () => {
        await requireCurrentPrivateSwapQuote(quoteHandle, executionMode, binding)
        return action()
      })
    const operation =
      message.type === 'GET_RHEA_SWAP_TOKENS'
        ? readBackgroundRheaSwapCatalog({
            direction: message.direction as 'from' | 'cross-chain-to',
            tokenListChainIds: message.tokenListChainIds as readonly number[],
            refresh: message.refresh === true
          })
        : message.type === 'QUOTE_RHEA_SWAP'
          ? accountContextTransition.runActiveOperation(async () => {
              const request = parseRheaSwapQuoteRequest(message.request)
              const catalog = await accountNetworksCoordinator.readCatalog()
              if (!catalog && /^[1-9]\d*$/.test(request.fromChain)) {
                throw new Error('Wallet accounts are unavailable')
              }
              const account = catalog?.accounts.find(candidate => candidate.active)
              const privateSender =
                catalog &&
                resolveEvmAddressRole(
                  request.sender,
                  `eip155:${request.fromChain}`,
                  catalog.accounts
                ) === 'confidential'
              const nearPrivateSender = isNearIncognitoQuoteSender(request, account ?? null)
              const purpose = message.purpose as PrivateQuotePurpose | undefined
              const requestedZcashFundingSource = message.zcashFundingSource
              if (
                requestedZcashFundingSource !== undefined &&
                ((purpose !== 'wallet-swap' && purpose !== 'private-swap') ||
                  request.fromChain !== 'zcash' ||
                  (requestedZcashFundingSource !== 'transparent' &&
                    requestedZcashFundingSource !== 'shielded') ||
                  (purpose === 'private-swap' && requestedZcashFundingSource !== 'shielded'))
              ) {
                throw new Error('Swap funding source is invalid.')
              }
              if (
                purpose === 'wallet-swap' ||
                purpose === 'public-cross-chain-send' ||
                purpose === 'confidential-funding' ||
                purpose === 'public-private-move'
              ) {
                if (privateSender || nearPrivateSender) throw new Error('Swap source mode changed.')
                const scope = {
                  walletId: account?.walletId ?? '',
                  accountId: account?.accountId ?? '',
                  purpose,
                  ...(purpose === 'wallet-swap' && request.fromChain === 'zcash'
                    ? {
                        zcashFundingSource:
                          requestedZcashFundingSource === 'shielded'
                            ? ('shielded' as const)
                            : ('transparent' as const)
                      }
                    : {})
                }
                assertPrivateQuoteRoute(request, account ?? null, purpose, scope)
                return rheaSwapService.quote(request, undefined, scope)
              }
              if (purpose === 'public-private-send') {
                if (privateSender)
                  throw new Error('Public Confidential Send requires Public funds.')
                assertPrivateQuoteRoute(request, account ?? null, purpose)
                return rheaSwapService.quote(request, undefined, {
                  walletId: account!.walletId,
                  accountId: account!.accountId,
                  purpose
                })
              }
              if (!purpose) throw new Error('Swap quote requires a reviewed route.')
              const privateZcashSource = purpose === 'private-swap' && request.fromChain === 'zcash'
              if (!privateSender && !privateZcashSource && !nearPrivateSender) {
                throw new Error('Private quote needs a reviewed route.')
              }
              const scope = {
                walletId: account?.walletId ?? '',
                accountId: account?.accountId ?? '',
                purpose,
                ...(privateZcashSource ? { zcashFundingSource: 'shielded' as const } : {})
              }
              assertPrivateQuoteRoute(request, account ?? null, purpose, scope)
              return rheaSwapService.quote(request, undefined, scope)
            })
          : message.type === 'PREPARE_RHEA_SWAP'
            ? runScopedSwap(message.quoteHandle as string, () =>
                rheaSwapService.prepare(message.quoteHandle as string)
              )
            : message.type === 'GET_RHEA_SWAP_EVM_PLAN'
              ? runScopedSwap(message.quoteHandle as string, () =>
                  rheaSwapService.readEvmTransactionPlan(message.quoteHandle as string)
                )
              : message.type === 'GET_RHEA_SWAP_EVM_SIGNATURE_PLAN'
                ? runScopedSwap(message.quoteHandle as string, () =>
                    rheaSwapService.readEvmSignaturePlan(message.quoteHandle as string)
                  )
                : message.type === 'PREPARE_RHEA_SWAP_EVM_SIGNATURE'
                  ? runScopedSwap(
                      message.quoteHandle as string,
                      () =>
                        rheaSwapEvmSignatureCoordinator.prepare(
                          message.quoteHandle as string,
                          message.binding,
                          message.executionMode
                        ),
                      message.executionMode as 'main' | 'private' | undefined,
                      parseRheaSwapTransactionBinding(message.binding)
                    )
                  : message.type === 'CONFIRM_RHEA_SWAP_EVM_SIGNATURE'
                    ? runScopedSwap(message.quoteHandle as string, () =>
                        rheaSwapEvmSignatureCoordinator.confirm(
                          message.quoteHandle as string,
                          message.payloadFingerprint as string
                        )
                      )
                    : message.type === 'CANCEL_RHEA_SWAP_EVM_SIGNATURE'
                      ? accountContextTransition
                          .runActiveOperation(() =>
                            rheaSwapEvmSignatureCoordinator.cancel(message.quoteHandle as string)
                          )
                          .then(() => Object.freeze({ success: true }))
                      : message.type === 'PREPARE_RHEA_SWAP_SOLANA'
                        ? accountContextTransition.runActiveOperation(() =>
                            solanaCoordinator
                              ? solanaCoordinator.prepare(
                                  message.quoteHandle as string,
                                  message.binding
                                )
                              : Promise.reject(
                                  new Error('RHEA Swap Solana execution is unavailable')
                                )
                          )
                        : message.type === 'CONFIRM_RHEA_SWAP_SOLANA'
                          ? accountContextTransition.runActiveOperation(() =>
                              solanaCoordinator
                                ? solanaCoordinator.confirm(
                                    message.quoteHandle as string,
                                    message.payloadFingerprint as string
                                  )
                                : Promise.reject(
                                    new Error('RHEA Swap Solana execution is unavailable')
                                  )
                            )
                          : message.type === 'CANCEL_RHEA_SWAP_SOLANA'
                            ? accountContextTransition
                                .runActiveOperation(() =>
                                  solanaCoordinator
                                    ? solanaCoordinator.cancel(message.quoteHandle as string)
                                    : Promise.reject(
                                        new Error('RHEA Swap Solana execution is unavailable')
                                      )
                                )
                                .then(() => Object.freeze({ success: true }))
                            : message.type === 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD'
                              ? accountContextTransition.runActiveOperation(async () => {
                                  if (!nearCoordinator) {
                                    throw new Error('RHEA Swap NEAR execution is unavailable')
                                  }
                                  const holdRaw = await nearCoordinator.readNearDirectNativeHold(
                                    message.quoteHandle as string,
                                    message.sender as string
                                  )
                                  return Object.freeze({ holdRaw })
                                })
                              : message.type === 'READ_RHEA_SWAP_NEAR_NETWORK_FEE'
                                ? accountContextTransition.runActiveOperation(async () => {
                                    if (!nearCoordinator) {
                                      throw new Error('RHEA Swap NEAR execution is unavailable')
                                    }
                                    const networkFeeRaw =
                                      await nearCoordinator.readNearDirectNetworkFee(
                                        message.quoteHandle as string,
                                        message.sender as string
                                      )
                                    return Object.freeze({ networkFeeRaw })
                                  })
                                : message.type === 'PREPARE_RHEA_SWAP_NEAR'
                                  ? accountContextTransition.runActiveOperation(() =>
                                      nearCoordinator
                                        ? nearCoordinator.prepare(
                                            message.quoteHandle as string,
                                            message.binding
                                          )
                                        : Promise.reject(
                                            new Error('RHEA Swap NEAR execution is unavailable')
                                          )
                                    )
                                  : message.type === 'CONFIRM_RHEA_SWAP_NEAR'
                                    ? accountContextTransition.runActiveOperation(() =>
                                        nearCoordinator
                                          ? nearCoordinator.confirm(
                                              message.quoteHandle as string,
                                              message.payloadFingerprint as string
                                            )
                                          : Promise.reject(
                                              new Error('RHEA Swap NEAR execution is unavailable')
                                            )
                                      )
                                    : message.type === 'CANCEL_RHEA_SWAP_NEAR'
                                      ? accountContextTransition
                                          .runActiveOperation(() =>
                                            nearCoordinator
                                              ? nearCoordinator.cancel(
                                                  message.quoteHandle as string
                                                )
                                              : Promise.reject(
                                                  new Error(
                                                    'RHEA Swap NEAR execution is unavailable'
                                                  )
                                                )
                                          )
                                          .then(() => Object.freeze({ success: true }))
                                      : message.type === 'RECORD_RHEA_SWAP_SUBMISSION'
                                        ? rheaSwapService.recordTransactionSubmission(
                                            message.quoteHandle as string,
                                            message.sourceHash as string
                                          )
                                        : message.type === 'REPORT_RHEA_SWAP_SUBMISSION'
                                          ? rheaSwapService.reportSubmission(
                                              message.quoteHandle as string
                                            )
                                          : message.type === 'GET_RHEA_SWAP_ORDER_STATUS'
                                            ? rheaSwapService.getOrderStatus(
                                                message.quoteHandle as string
                                              )
                                            : message.type === 'SELECT_RHEA_SWAP_ROUTE'
                                              ? runScopedSwap(message.quoteHandle as string, () =>
                                                  rheaSwapService.selectRoute(
                                                    message.quoteHandle as string,
                                                    message.routeIndex as number
                                                  )
                                                )
                                              : rheaSwapService.discard(
                                                  message.quoteHandle as string
                                                )
    void operation
      .then(result => {
        sendResponse(
          message.type === 'DISCARD_RHEA_SWAP' ||
            message.type === 'CANCEL_RHEA_SWAP_EVM_SIGNATURE' ||
            message.type === 'CANCEL_RHEA_SWAP_SOLANA' ||
            message.type === 'CANCEL_RHEA_SWAP_NEAR'
            ? { success: true }
            : { result }
        )
      })
      .catch(error => {
        const safeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
        console.error('[RHEA Swap] Request failed', {
          operation: message.type,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage: safeMessage
        })
        sendResponse({ error: safeMessage })
      })
    return true
  }

  if (message.type === 'GET_ASSET_MARKET_HISTORY') {
    void assetPriceStore
      .then(store => store.getMarketHistory(message.assetId, message.range, message.action))
      .then(sendResponse)
      .catch(() => sendResponse({ error: 'Asset market history unavailable' }))
    return true
  }

  if (message.type === 'GET_ADDITIONAL_RECEIVE_TARGETS') {
    void additionalReceiveTargetsCoordinator
      .readActive({
        keyDomainId: parseKeyDomainId(message.walletId),
        accountId: parseAccountId(message.accountId)
      })
      .then(result => sendResponse({ result }))
      .catch(error => {
        console.warn(
          '[Background] Receive targets request failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
        sendResponse({ error: 'Receive targets unavailable' })
      })
    return true
  }

  if (message.type === 'GET_ACCOUNT_NETWORKS') {
    void accountNetworksCoordinator
      .readCatalog({ deriveMissingAddresses: message.deriveMissingAddresses })
      .then(result => sendResponse({ result }))
      .catch(error => {
        console.warn(
          '[Background] Account networks request failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
        sendResponse({ error: 'Account networks unavailable' })
      })
    return true
  }

  if (message.type === 'SET_ACTIVE_BITCOIN_ADDRESS_TYPE') {
    if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
      sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
      return true
    }
    void accountContextTransition
      .runActiveOperation(async () => {
        const result = await balanceStore.setBitcoinAddressType({
          walletId: message.walletId,
          accountId: message.accountId,
          addressType: message.addressType
        })
        await bitcoinDAppHandler.notifyAccountsChanged()
        await multichainSessionDAppHandler?.notifyAllSessionsChanged()
        await notifyBalanceChanged(
          { keyDomainId: message.walletId, accountId: message.accountId },
          'bitcoin'
        )
        return result
      })
      .then(result => sendResponse({ result }))
      .catch(error => {
        console.warn(
          '[Background] Bitcoin account selection failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
        sendResponse({ error: 'Bitcoin account selection failed' })
      })
    return true
  }

  if (
    routeConfidentialFundingMessage(message, sender, sendResponse, {
      getCoordinator: () => confidentialFundingCoordinator,
      refreshIntentsProtocolAssets
    })
  ) {
    return true
  }

  if (routeNearNamedAccountMessage(message, sender, sendResponse)) {
    return true
  }

  if (
    message.type === 'ESTIMATE_EVM_TRANSFER_FEE' ||
    message.type === 'ESTIMATE_EVM_CONTRACT_CALL_FEE' ||
    message.type === 'PREPARE_EVM_TRANSFER' ||
    message.type === 'PREPARE_EVM_CONTRACT_CALL' ||
    message.type === 'GET_EVM_TOKEN_ALLOWANCE' ||
    message.type === 'PREPARE_EVM_CANCEL' ||
    message.type === 'PREPARE_EVM_SPEED_UP' ||
    message.type === 'ESTIMATE_EVM_REPLACEMENT_FEE' ||
    message.type === 'ESTIMATE_EVM_NONCE_RECOVERY_FEE' ||
    message.type === 'GET_EVM_NONCE_RECOVERY' ||
    message.type === 'PREPARE_EVM_NONCE_RECOVERY' ||
    message.type === 'GET_PENDING_EVM_TRANSFER' ||
    message.type === 'APPROVE_EVM_TRANSFER' ||
    message.type === 'GET_KEYSTONE_EVM_SIGNING_REQUEST' ||
    message.type === 'SUBMIT_KEYSTONE_EVM_SIGNATURE' ||
    message.type === 'REJECT_EVM_TRANSFER' ||
    message.type === 'RESUME_EVM_TRANSFER'
  ) {
    if (!evmTransferRouter) {
      sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
      return true
    }
    if (
      (message.type === 'GET_KEYSTONE_EVM_SIGNING_REQUEST' ||
        message.type === 'SUBMIT_KEYSTONE_EVM_SIGNATURE') &&
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/evm-sign') &&
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign')
    ) {
      sendResponse({ error: createEvmWalletRuntimeError('invalid-request') })
      return true
    }
    const debugRequestId =
      (message.type === 'PREPARE_EVM_TRANSFER' || message.type === 'PREPARE_EVM_CONTRACT_CALL') &&
      typeof message.debugRequestId === 'string'
        ? message.debugRequestId
        : undefined
    const operationStartedAt = performance.now()
    const operation =
      message.type === 'ESTIMATE_EVM_TRANSFER_FEE'
        ? evmTransferRouter.estimateTransferFee(
            message.intent,
            message.feeSelection,
            message.executionMode
          )
        : message.type === 'ESTIMATE_EVM_CONTRACT_CALL_FEE'
          ? evmTransferRouter.estimateContractCallFee(
              message.intent,
              message.feeSelection,
              message.executionMode
            )
          : message.type === 'PREPARE_EVM_TRANSFER'
            ? (async () => {
                if (
                  message.executionMode === 'private' &&
                  !message.nearIntentsBinding &&
                  !message.rheaSwapBinding
                ) {
                  throw new Error('Use Withdraw to transfer from your Incognito account.')
                }
                if (
                  message.executionMode !== 'private' &&
                  !message.nearIntentsBinding &&
                  !message.rheaSwapBinding
                ) {
                  const intent = parseEvmTransferIntent(message.intent)
                  const catalog = await accountNetworksCoordinator.readCatalog()
                  if (!catalog) throw new Error('Wallet accounts are unavailable')
                  if (
                    resolveEvmAddressRole(
                      intent.recipient,
                      parseAssetId(intent.assetId).chainId,
                      catalog.accounts
                    ) === 'confidential'
                  ) {
                    throw new Error('Use Deposit to transfer to your Incognito account.')
                  }
                }
                return evmTransferRouter.prepare(
                  message.intent,
                  message.nearIntentsBinding,
                  message.feeSelection ?? message.feeTier,
                  message.executionMode,
                  message.rheaSwapBinding,
                  debugRequestId
                )
              })()
            : message.type === 'PREPARE_EVM_CONTRACT_CALL'
              ? evmTransferRouter.prepareContractCall(
                  message.intent,
                  message.feeSelection ?? message.feeTier,
                  message.rheaSwapBinding,
                  message.executionMode,
                  debugRequestId
                )
              : message.type === 'ESTIMATE_EVM_REPLACEMENT_FEE'
                ? evmTransferRouter.estimateReplacementFee(
                    message.action,
                    message.chainId,
                    message.originalTransactionId,
                    message.executionMode,
                    message.feeSelection
                  )
                : message.type === 'ESTIMATE_EVM_NONCE_RECOVERY_FEE'
                  ? evmTransferRouter.estimateNonceRecoveryFee(
                      message.chainId,
                      message.executionMode,
                      message.feeSelection
                    )
                  : message.type === 'PREPARE_EVM_CANCEL' || message.type === 'PREPARE_EVM_SPEED_UP'
                    ? evmTransferRouter[
                        message.type === 'PREPARE_EVM_CANCEL' ? 'prepareCancel' : 'prepareSpeedUp'
                      ](
                        message.chainId,
                        message.originalTransactionId,
                        message.executionMode,
                        message.feeSelection
                      )
                    : message.type === 'GET_EVM_TOKEN_ALLOWANCE'
                      ? evmTransferRouter.getTokenAllowance(
                          message.chainId,
                          message.token,
                          message.spender,
                          message.expectedOwner,
                          message.executionMode
                        )
                      : message.type === 'GET_EVM_NONCE_RECOVERY'
                        ? evmTransferRouter.getNonceRecovery(message.chainId, message.executionMode)
                        : message.type === 'PREPARE_EVM_NONCE_RECOVERY'
                          ? evmTransferRouter.prepareNonceRecovery(
                              message.chainId,
                              message.executionMode,
                              message.feeSelection
                            )
                          : message.type === 'GET_PENDING_EVM_TRANSFER'
                            ? evmTransferRouter.getPendingApproval(message.transactionId)
                            : message.type === 'APPROVE_EVM_TRANSFER'
                              ? evmTransferRouter.approve(
                                  message.transactionId,
                                  message.payloadFingerprint
                                )
                              : message.type === 'GET_KEYSTONE_EVM_SIGNING_REQUEST'
                                ? evmTransferRouter.getExternalSigningRequest(message.transactionId)
                                : message.type === 'SUBMIT_KEYSTONE_EVM_SIGNATURE'
                                  ? evmTransferRouter.submitExternalSignature(
                                      message.transactionId,
                                      message.payloadFingerprint,
                                      message.signatureCborBase64
                                    )
                                  : message.type === 'REJECT_EVM_TRANSFER'
                                    ? evmTransferRouter.reject(message.transactionId)
                                    : evmTransferRouter.resumeBroadcast(message.transactionId)
    void operation
      .then(result => {
        if (debugRequestId) {
          logDebugTiming(debugRequestId, 'background-evm-prepare', operationStartedAt)
        }
        if (
          ['APPROVE_EVM_TRANSFER', 'SUBMIT_KEYSTONE_EVM_SIGNATURE', 'RESUME_EVM_TRANSFER'].includes(
            message.type
          )
        ) {
          void chrome.alarms.create(EVM_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
        }
        sendResponse({ result })
      })
      .catch(error => {
        logger.warn(
          `[EVM Transfer] ${message.type} failed (${error instanceof Error ? error.name : 'UnknownError'})`
        )
        console.error('[EVM Transfer] Request failed', {
          operation: message.type,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage: error instanceof Error ? error.message : 'EVM transfer request failed',
          ...(error instanceof EvmRpcError
            ? { rpcErrorCode: error.code, rpcCode: error.rpcCode, rpcMethod: error.rpcMethod }
            : error instanceof EvmTransactionError && error.rpcFailure
              ? {
                  rpcErrorCode: error.code,
                  rpcCode: error.rpcFailure.code,
                  rpcMethod: error.rpcFailure.method
                }
              : {})
        })
        sendResponse({ error: mapEvmWalletRuntimeError(error, message.type) })
      })
    return true
  }

  if (message.type === 'GET_EVM_CONFIRMATION_ESTIMATE') {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 2_500)
    void (async () => {
      if (!evmFeatureRuntimePolicy.newOperationsEnabled) return null
      const chainId = parseChainId(message.chainId)
      if (chainId.namespace !== 'eip155') return null
      const network = resolveEvmNetworkCatalog(
        DEFAULT_NETWORK,
        getActiveChainEndpointSettings()
      ).find(candidate => candidate.chainId === chainId.id)
      if (!network || !hasBackgroundEvmTransferCapability(network)) return null
      const rpc = createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
      return estimateEvmFirstConfirmation(
        rpc,
        {
          chainId: chainId.id,
          maxFeePerGasWei: message.maxFeePerGasWei as string,
          maxPriorityFeePerGasWei: message.maxPriorityFeePerGasWei as string
        },
        controller.signal
      )
    })()
      .then(result => sendResponse({ result }))
      .catch(() => sendResponse({ result: null }))
      .finally(() => clearTimeout(timeout))
    return true
  }

  if (
    message.type === 'PREPARE_SOLANA_TRANSFER' ||
    message.type === 'GET_PENDING_SOLANA_TRANSFER' ||
    message.type === 'APPROVE_SOLANA_TRANSFER' ||
    message.type === 'REJECT_SOLANA_TRANSFER' ||
    message.type === 'RESUME_SOLANA_TRANSFER'
  ) {
    if (!solanaTransferController) {
      sendResponse({ error: createSolanaWalletRuntimeError('unavailable') })
      return true
    }
    const operation =
      message.type === 'PREPARE_SOLANA_TRANSFER'
        ? solanaTransferController.prepare(message.intent, message.nearIntentsBinding)
        : message.type === 'GET_PENDING_SOLANA_TRANSFER'
          ? solanaTransferController.getPendingApproval(message.transactionId)
          : message.type === 'APPROVE_SOLANA_TRANSFER'
            ? solanaTransferController.approve(message.transactionId, message.payloadFingerprint)
            : message.type === 'REJECT_SOLANA_TRANSFER'
              ? solanaTransferController.reject(message.transactionId)
              : solanaTransferController.resumeBroadcast(message.transactionId)
    void operation
      .then(result => {
        if (
          [
            'APPROVE_SOLANA_TRANSFER',
            'SUBMIT_KEYSTONE_SOLANA_SIGNATURE',
            'RESUME_SOLANA_TRANSFER'
          ].includes(message.type)
        ) {
          void chrome.alarms.create(SOLANA_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
        }
        sendResponse({ result })
      })
      .catch(error => sendResponse({ error: mapSolanaWalletRuntimeError(error) }))
    return true
  }

  if (
    message.type === 'PREPARE_NEAR_TRANSFER' ||
    message.type === 'GET_PENDING_NEAR_TRANSFER' ||
    message.type === 'APPROVE_NEAR_TRANSFER' ||
    message.type === 'REJECT_NEAR_TRANSFER' ||
    message.type === 'RESUME_NEAR_TRANSFER'
  ) {
    if (!nearTransferController) {
      sendResponse({ error: createNearWalletRuntimeError('unavailable') })
      return true
    }
    const operation =
      message.type === 'PREPARE_NEAR_TRANSFER'
        ? nearTransferController.prepare(message.intent, message.nearIntentsBinding)
        : message.type === 'GET_PENDING_NEAR_TRANSFER'
          ? nearTransferController.getPendingApproval(message.transactionId)
          : message.type === 'APPROVE_NEAR_TRANSFER'
            ? nearTransferController.approve(message.transactionId, message.payloadFingerprint)
            : message.type === 'REJECT_NEAR_TRANSFER'
              ? nearTransferController.reject(message.transactionId)
              : nearTransferController.resumeBroadcast(message.transactionId)
    void operation
      .then(result => {
        if (
          [
            'APPROVE_NEAR_TRANSFER',
            'SUBMIT_KEYSTONE_NEAR_SIGNATURE',
            'RESUME_NEAR_TRANSFER'
          ].includes(message.type)
        ) {
          void chrome.alarms.create(NEAR_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
        }
        sendResponse({ result })
      })
      .catch(error => sendResponse({ error: mapNearWalletRuntimeError(error) }))
    return true
  }

  if (
    message.type === 'PREPARE_BITCOIN_TRANSFER' ||
    message.type === 'GET_PENDING_BITCOIN_TRANSFER' ||
    message.type === 'APPROVE_BITCOIN_TRANSFER' ||
    message.type === 'GET_KEYSTONE_BITCOIN_SIGNING_REQUEST' ||
    message.type === 'SUBMIT_KEYSTONE_BITCOIN_SIGNATURE' ||
    message.type === 'REJECT_BITCOIN_TRANSFER' ||
    message.type === 'RESUME_BITCOIN_TRANSFER'
  ) {
    if (!bitcoinTransferController) {
      sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
      return true
    }
    if (
      (message.type === 'GET_KEYSTONE_BITCOIN_SIGNING_REQUEST' ||
        message.type === 'SUBMIT_KEYSTONE_BITCOIN_SIGNATURE') &&
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/bitcoin-sign') &&
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign')
    ) {
      sendResponse({ error: createBitcoinWalletRuntimeError('invalid-request') })
      return true
    }
    const operation =
      message.type === 'PREPARE_BITCOIN_TRANSFER'
        ? bitcoinTransferController.prepare(
            message.intent,
            message.nearIntentsBinding,
            message.feeTier,
            message.bitcoinAddressType,
            undefined,
            message.rheaSwapBinding
          )
        : message.type === 'GET_PENDING_BITCOIN_TRANSFER'
          ? bitcoinTransferController.getPendingApproval(message.transactionId)
          : message.type === 'APPROVE_BITCOIN_TRANSFER'
            ? bitcoinTransferController.approve(message.transactionId, message.payloadFingerprint)
            : message.type === 'GET_KEYSTONE_BITCOIN_SIGNING_REQUEST'
              ? bitcoinTransferController.getExternalSigningRequest(message.transactionId)
              : message.type === 'SUBMIT_KEYSTONE_BITCOIN_SIGNATURE'
                ? bitcoinTransferController.submitExternalSignature(
                    message.transactionId,
                    message.payloadFingerprint,
                    message.signedPsbtBase64
                  )
                : message.type === 'REJECT_BITCOIN_TRANSFER'
                  ? bitcoinTransferController.reject(message.transactionId)
                  : bitcoinTransferController.resumeBroadcast(message.transactionId)
    void operation
      .then(result => {
        if (
          [
            'APPROVE_BITCOIN_TRANSFER',
            'SUBMIT_KEYSTONE_BITCOIN_SIGNATURE',
            'RESUME_BITCOIN_TRANSFER'
          ].includes(message.type)
        ) {
          void chrome.alarms.create(BITCOIN_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
        }
        sendResponse({ result })
      })
      .catch(error => {
        sendResponse({ error: mapBitcoinWalletRuntimeError(error) })
      })
    return true
  }

  if (message.type === 'CHANGE_WALLET_PASSWORD') {
    let credentialsChanged = false
    accountContextTransition
      .runActiveOperation(async () => {
        await rehydrateWalletStore()
        await credentialLifecycle.changePassword(message.currentPassword, message.newPassword, () =>
          backgroundZcashWalletRuntime.changePasswordAuthoritatively(
            message.currentPassword,
            message.newPassword
          )
        )
        credentialsChanged = true
        await performKeyringRuntimesResetAfterCredentialChange()
      })
      .then(() => {
        sendResponse({ success: true })
      })
      .catch(async error => {
        const requiresLock =
          credentialsChanged ||
          (await credentialLifecycle.passwordChangeFailureRequiresLock().catch(() => true))
        if (requiresLock && !credentialsChanged) {
          await accountContextTransition
            .runActiveOperation(performKeyringRuntimesResetAfterCredentialChange)
            .catch(() => {})
        }
        sendResponse({
          error: error instanceof Error ? error.message : 'Password change failed',
          requiresLock
        })
      })
    return true
  }

  if (message.type === 'GET_CONNECTED_DAPPS') {
    dappHandler
      .getAllConnectedDApps()
      .then(dapps => sendResponse({ dapps }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'GET_CURRENT_TAB_DAPP') {
    walletDAppConnection
      .getCurrentTabDAppStatus()
      .then(status => sendResponse(status))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'GET_CURRENT_DAPP_EVM_NETWORKS') {
    void multichainRuntimeReady
      .then(() => currentDAppEvmNetworks.get())
      .then(state => sendResponse({ state }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Site networks are unavailable'
        })
      )
    return true
  }

  if (message.type === 'SET_CURRENT_DAPP_EVM_NETWORK') {
    void multichainRuntimeReady
      .then(() =>
        currentDAppEvmNetworks.set(
          message.chainId as string,
          message.selectionContext as unknown as CurrentDAppEvmNetworkSelectionContext
        )
      )
      .then(state => sendResponse({ success: true, state }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Site network could not be selected'
        })
      )
    return true
  }

  if (message.type === 'GET_DAPP_EXECUTION_MODE') {
    accountContextTransition
      .runActiveOperation(async () => {
        await rehydrateWalletStore()
        return dappExecutionModeCoordinator.read(await requireActiveDAppExecutionModeScope())
      })
      .then(state => sendResponse({ success: true, state }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to read dApp execution mode'
        })
      )
    return true
  }

  if (
    message.type === 'GET_ACCOUNT_INCOGNITO_SETUP' ||
    message.type === 'COMPLETE_ACCOUNT_INCOGNITO_SETUP'
  ) {
    const complete = message.type === 'COMPLETE_ACCOUNT_INCOGNITO_SETUP'
    void accountContextTransition
      .runActiveOperation(async () => {
        const scope = parseDAppExecutionModeScope(message.scope)
        if (scope.network !== DEFAULT_NETWORK) {
          throw new Error('Wallet network changed. Open Addresses again.')
        }
        if (walletLockCleanupPending || !(await credentialSession.hasUnlockSession())) {
          throw new Error('Unlock the wallet to manage Incognito addresses.')
        }
        if (!complete) {
          return readAccountIncognitoSetup(
            scope,
            resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
          )
        }

        const catalog = await accountNetworksCoordinator.readCatalog({
          deriveMissingAddresses: false
        })
        const account = catalog?.accounts.find(
          candidate =>
            candidate.walletId === scope.keyDomainId && candidate.accountId === scope.accountId
        )
        if (!accountCanCompleteIncognitoSetup(account)) {
          throw new Error('Incognito is unavailable for this account.')
        }
        if (walletLockCleanupPending || !(await credentialSession.hasUnlockSession())) {
          throw new Error('Unlock the wallet to manage Incognito addresses.')
        }
        await dappExecutionModeCoordinator.completePrivateSetup(scope)
        return true
      })
      .then(setupCompleted => sendResponse({ success: true, setupCompleted }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to open the Incognito address.'
        })
      )
    return true
  }

  if (message.type === 'SET_DAPP_EXECUTION_MODE') {
    accountContextTransition
      .runActiveOperation(async () => {
        await rehydrateWalletStore()
        const scope = await requireActiveDAppExecutionModeScope()
        return dappExecutionModeTransitionCoordinator.set(
          scope,
          message.mode as DAppExecutionMode,
          {
            ...(message.confirmPrivateSetup === true ? { confirmPrivateSetup: true } : {}),
            ...(message.confirmAffectedOperations === true
              ? { confirmAffectedOperations: true }
              : {})
          }
        )
      })
      .then(state => sendResponse({ success: true, state }))
      .catch(error => {
        if (error instanceof DAppExecutionModeConfirmationRequiredError) {
          sendResponse({ error: error.message, code: error.code, impact: error.impact })
          return
        }
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to change dApp execution mode'
        })
      })
    return true
  }

  if (message.type === 'CONNECT_CURRENT_ACCOUNT_TO_DAPP') {
    Promise.resolve()
      .then(() => walletDAppConnection.connectCurrentAccount(message.origin))
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'DISCONNECT_DAPP') {
    accountContextTransition
      .runActiveOperation(() => dappHandler.revokeAllPermissions(message.origin))
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'WALLET_CREATED') {
    handleWalletCreated(message.password)
      .then(credentials => sendResponse({ success: true, credentialStatus: credentials.status }))
      .catch(error => {
        console.warn('[Background] Wallet credential provisioning failed:', error)
        sendResponse({
          error: error instanceof Error ? error.message : 'Wallet credential provisioning failed'
        })
      })
    return true
  }

  if (message.type === 'GENERATE_ADD_WALLET_MNEMONIC') {
    enqueueWalletSessionTransition(() =>
      generateAddWalletMnemonic(message.wordCount as MnemonicWordCount)
    )
      .then(mnemonic => sendResponse({ success: true, mnemonic }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Recovery phrase generation failed'
        })
      )
    return true
  }

  if (message.type === 'GENERATE_PRIMARY_WALLET_MNEMONIC') {
    enqueueWalletSessionTransition(() =>
      generatePrimaryWalletMnemonic(
        message.wordCount as MnemonicWordCount,
        message.password as string
      )
    )
      .then(mnemonic => sendResponse({ success: true, mnemonic }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Recovery phrase generation failed'
        })
      )
    return true
  }

  if (message.type === 'PROVISION_PRIMARY_SOFTWARE_WALLET') {
    enqueueWalletSessionTransition(async () => {
      if (message.nearSelection !== undefined) {
        syncScheduler.pauseForTx()
        try {
          const imported = await accountContextTransition.runActiveOperation(() =>
            importSoftwareNearAccounts(
              {
                flow: 'primary',
                mode: message.mode as SoftwareWalletProvisioningMode,
                mnemonic: message.mnemonic as string,
                password: message.password as string,
                accountName: message.accountName as string,
                ...(message.birthdayHeight === undefined
                  ? {}
                  : { birthdayHeight: message.birthdayHeight as number }),
                ...(message.selectedNetworkFamilies === undefined
                  ? {}
                  : {
                      selectedNetworkFamilies: parseSelectedNetworkFamilies(
                        message.selectedNetworkFamilies
                      )
                    }),
                selection: nearSelectionFromMessage(message.nearSelection)
              },
              synchronizeCurrentSoftwareWalletNetworkMetadata
            )
          )
          if (imported.reimportedAccountId) {
            await finishReimportedAccountSwitch(
              imported.primaryWalletId,
              imported.reimportedAccountId
            )
          } else {
            await handleSwitchWalletAccount(imported.primaryWalletId, imported.primaryAccountId)
          }
          return {
            walletId: imported.primaryWalletId,
            ...(imported.credentialStatus === undefined
              ? {}
              : { credentialStatus: imported.credentialStatus }),
            ...(imported.reimportedAccountId === undefined
              ? {}
              : { reimportedAccountId: imported.reimportedAccountId })
          }
        } finally {
          syncScheduler.resumeAfterTx()
        }
      }
      const { reimportedAccountId, ...result } = await accountContextTransition.runActiveOperation(
        () =>
          provisionPrimarySoftwareWallet(
            {
              mode: message.mode as SoftwareWalletProvisioningMode,
              mnemonic: message.mnemonic as string,
              password: message.password as string,
              accountName: message.accountName as string,
              ...(message.birthdayHeight === undefined
                ? {}
                : { birthdayHeight: message.birthdayHeight as number }),
              ...(message.selectedNetworkFamilies === undefined
                ? {}
                : {
                    selectedNetworkFamilies: parseSelectedNetworkFamilies(
                      message.selectedNetworkFamilies
                    )
                  })
            },
            synchronizeCurrentSoftwareWalletNetworkMetadata
          )
      )
      if (reimportedAccountId) {
        await finishReimportedAccountSwitch(result.walletId, reimportedAccountId)
      }
      return result
    })
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error => {
        console.warn(
          '[Background] Primary software Wallet provisioning failed:',
          error instanceof Error ? error.message : 'UnknownError'
        )
        sendResponse({ error: error instanceof Error ? error.message : 'Wallet setup failed' })
      })
    return true
  }

  if (message.type === 'ADD_SOFTWARE_WALLET') {
    enqueueWalletSessionTransition(async () => {
      // Provisioning and activation share one pause: resuming between them can
      // start sync readiness work that the account switch then waits to stop.
      syncScheduler.pauseForTx()
      try {
        const { reimportedAccountId, ...result } =
          await accountContextTransition.runActiveOperation(() =>
            message.nearSelection === undefined
              ? addSoftwareWallet(
                  {
                    mode: message.mode as SoftwareWalletProvisioningMode,
                    mnemonic: message.mnemonic as string,
                    accountName: message.accountName as string,
                    ...(message.birthdayHeight === undefined
                      ? {}
                      : { birthdayHeight: message.birthdayHeight as number }),
                    ...(message.selectedNetworkFamilies === undefined
                      ? {}
                      : {
                          selectedNetworkFamilies: parseSelectedNetworkFamilies(
                            message.selectedNetworkFamilies
                          )
                        })
                  },
                  synchronizeCurrentSoftwareWalletNetworkMetadata
                )
              : importSoftwareNearAccounts(
                  {
                    flow: 'add',
                    mode: message.mode as SoftwareWalletProvisioningMode,
                    mnemonic: message.mnemonic as string,
                    accountName: message.accountName as string,
                    ...(message.birthdayHeight === undefined
                      ? {}
                      : { birthdayHeight: message.birthdayHeight as number }),
                    ...(message.selectedNetworkFamilies === undefined
                      ? {}
                      : {
                          selectedNetworkFamilies: parseSelectedNetworkFamilies(
                            message.selectedNetworkFamilies
                          )
                        }),
                    selection: nearSelectionFromMessage(message.nearSelection)
                  },
                  synchronizeCurrentSoftwareWalletNetworkMetadata
                ).then(imported => ({
                  walletId: imported.primaryWalletId,
                  ...(imported.credentialStatus === undefined
                    ? {}
                    : { credentialStatus: imported.credentialStatus }),
                  ...(imported.reimportedAccountId === undefined
                    ? {}
                    : { reimportedAccountId: imported.reimportedAccountId })
                }))
          )
        if (reimportedAccountId) {
          await finishReimportedAccountSwitch(result.walletId, reimportedAccountId)
          return result
        }
        const accountId = useWalletStore.getState().getWallet(result.walletId)?.accounts[0]?.id
        if (!accountId) throw new Error('Wallet setup produced no account')
        await handleSwitchWalletAccount(result.walletId, accountId)
        return result
      } finally {
        syncScheduler.resumeAfterTx()
      }
    })
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Wallet setup failed'
        })
      )
    return true
  }

  if (message.type === 'PREVIEW_SOFTWARE_WALLET_ADDRESSES') {
    previewSoftwareWalletAddresses({
      mnemonic: message.mnemonic as string,
      selectedNetworkFamilies: parseSelectedNetworkFamilies(message.selectedNetworkFamilies)
    })
      .then(addresses => sendResponse({ success: true, addresses }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Address preview failed'
        })
      )
    return true
  }

  if (message.type === 'PREVIEW_PRIVATE_KEY_WALLET') {
    let chainFamily: EnabledPrivateKeyChainFamily
    try {
      chainFamily = resolveEnabledPrivateKeyChainFamily(message.chainFamily)
    } catch (error) {
      sendResponse({
        error: error instanceof Error ? error.message : 'Private-key chain is disabled'
      })
      return true
    }
    previewPrivateKeyWallet({
      privateKey: message.privateKey as string,
      chainFamily
    })
      .then(result => sendResponse({ success: true, result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Private-key preview failed'
        })
      )
    return true
  }

  if (message.type === 'IMPORT_PRIVATE_KEY_WALLET') {
    let chainFamily: EnabledPrivateKeyChainFamily
    try {
      chainFamily = resolveEnabledPrivateKeyChainFamily(message.chainFamily)
    } catch (error) {
      sendResponse({
        error: error instanceof Error ? error.message : 'Private-key chain is disabled'
      })
      return true
    }
    enqueueWalletSessionTransition(() =>
      accountContextTransition.runActiveOperation(() =>
        handleImportPrivateKeyWallet({
          privateKey: message.privateKey as string,
          chainFamily,
          displayName: message.displayName as string,
          ...(message.nearSelection === undefined ? {} : { nearSelection: message.nearSelection })
        })
      )
    )
      .then(result => sendResponse({ success: true, result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Private-key Wallet import failed'
        })
      )
    return true
  }

  if (message.type === 'EXPORT_ZCASH_VIEWING_KEY') {
    const { walletId, accountId, password } = message as {
      walletId: string
      accountId: string
      password: string
    }
    void accountContextTransition
      .runActiveOperation(async () => {
        assertViewingKeyExportAvailable()
        await rehydrateWalletStore()
        const result = await backgroundZcashWalletRuntime.exportViewingKey(
          walletId,
          accountId,
          password
        )
        assertViewingKeyExportAvailable()
        return result
      })
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Viewing key export failed'
        })
      )
    return true
  }

  if (message.type === 'EXPORT_PRIVATE_KEY') {
    let chainId: string
    try {
      chainId = resolveEnabledPrivateKeyExportChainId(message.chainId)
    } catch (error) {
      sendResponse({
        error: error instanceof Error ? error.message : 'Private-key chain is disabled'
      })
      return true
    }
    exportPrivateKey({
      walletId: message.walletId as string,
      accountId: message.accountId as string,
      chainId,
      password: message.password as string,
      ...(message.bitcoinAddressType === undefined
        ? {}
        : {
            bitcoinAddressType: message.bitcoinAddressType as
              | 'p2pkh'
              | 'p2sh-p2wpkh'
              | 'p2wpkh'
              | 'p2tr'
          })
    })
      .then(result => sendResponse({ success: true, result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Private-key export failed'
        })
      )
    return true
  }

  if (message.type === 'RESYNC_ZCASH_WALLET') {
    const scope = createZcashRecoveryScope(message.walletId, message.accountId)
    scope
      .assertCurrent()
      .then(() =>
        syncScheduler.runRecoveryStep(scope.walletId, () =>
          handleResyncZcashWallet(scope, message.birthdayHeight)
        )
      )
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Zcash resync failed'
        })
      )
    return true
  }

  if (message.type === 'GET_ZCASH_SEED_PHRASE') {
    void rehydrateWalletStore()
      .then(() => backgroundZcashWalletRuntime.getSeedPhrase(message.password, message.walletId))
      .then(seedPhrase => sendResponse({ success: true, seedPhrase }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Failed to retrieve seed phrase'
        })
      )
    return true
  }

  if (message.type === 'GET_ZCASH_BLOCK_BY_TIME') {
    backgroundZcashWalletRuntime
      .getBlockByTime(message.timestamp)
      .then(height => sendResponse({ success: true, height }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to resolve Zcash block height'
        })
      )
    return true
  }

  if (message.type === 'GET_ZCASH_BLOCK_TIME') {
    backgroundZcashWalletRuntime
      .getBlockTime(message.height)
      .then(timestamp => sendResponse({ success: true, timestamp }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to resolve Zcash block time'
        })
      )
    return true
  }

  if (message.type === 'RESOLVE_ZCASH_BIRTHDAY_HEIGHT') {
    accountContextTransition
      .runActiveOperation(async () => {
        await rehydrateWalletStore()
        await backgroundZcashWalletRuntime.initialize()
        if (backgroundZcashWalletRuntime.isLocked())
          await restoreBackgroundZcashRuntimeFromSession()
        return backgroundZcashWalletRuntime.resolveBirthdayHeight(
          message.walletId,
          message.accountId
        )
      })
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to resolve wallet birthday height'
        })
      )
    return true
  }

  if (
    message.type === 'ESTIMATE_ZCASH_TRANSFER_FEE' ||
    message.type === 'ESTIMATE_ZCASH_MAX_TRANSFER' ||
    message.type === 'ESTIMATE_ZCASH_SHIELD_FEE'
  ) {
    const activeWalletId = useWalletStore.getState().currentWalletId || undefined
    const debugRequestId =
      typeof message.debugRequestId === 'string' ? message.debugRequestId : undefined
    const measure = <T>(stage: string, operation: () => Promise<T>): Promise<T> =>
      debugRequestId ? traceDebugStage(debugRequestId, stage, operation) : operation()
    measure('background-account-transition', () =>
      withSelectedZcashAccountOperation(activeWalletId, async (walletId, accountId) => {
        await measure('background-prepare-wallet-core', () =>
          prepareWalletCoreForTx(walletId, accountId)
        )
        if (message.type === 'ESTIMATE_ZCASH_SHIELD_FEE') {
          return measure('background-estimate-shield-fee', () =>
            backgroundZcashWalletRuntime.estimateShieldFee(
              message.marginalFeeZats,
              message.feeQuoteId
            )
          )
        }
        if (message.type === 'ESTIMATE_ZCASH_MAX_TRANSFER') {
          return measure('background-estimate-maximum', () =>
            backgroundZcashWalletRuntime.estimateMaxTransfer(
              message.to,
              message.memo,
              message.marginalFeeZats,
              message.fundingSource,
              debugRequestId,
              message.feeQuoteId
            )
          )
        }
        return measure('background-estimate-fee', () =>
          backgroundZcashWalletRuntime.estimateTransferFee(
            message.to,
            message.amount,
            message.memo,
            message.marginalFeeZats,
            message.fundingSource,
            debugRequestId,
            message.feeQuoteId
          )
        )
      })
    )
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to estimate Zcash transfer',
          ...(isZcashPreBroadcastError(error) ? { errorCode: error.code } : {})
        })
      )
    return true
  }

  if (message.type === 'GET_ZCASH_FEE_QUOTE') {
    withSelectedZcashAccountOperation(undefined, async (walletId, accountId) => {
      const core = await prepareWalletCoreForTx(walletId, accountId)
      return core.getFeeQuote()
    })
      .then(feeQuote => sendResponse({ success: true, feeQuote }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : String(error) })
      )
    return true
  }

  if (message.type === 'WAIT_FOR_ZCASH_ACCOUNT_READY') {
    withSelectedZcashAccountOperation(undefined, async () => {
      await assertCurrentZcashNetworkEnabled()
      await rehydrateWalletStore()
      await backgroundZcashWalletRuntime.initialize()
      if (
        backgroundZcashWalletRuntime.isLocked() &&
        !(await restoreBackgroundZcashRuntimeFromSession())
      ) {
        throw new Error('Wallet is locked. Please unlock and try again.')
      }
      await backgroundZcashWalletRuntime.waitForAccountReady(message.timeoutMs)
    })
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Zcash account initialization failed'
        })
      )
    return true
  }

  if (message.type === 'ROTATE_ZCASH_SHIELDED_ADDRESS') {
    withZcashAccountOperation(message.walletId, async () => {
      await assertActiveBackgroundAccountScope(message.walletId, message.accountId)
      await prepareWalletCoreForTx(message.walletId, message.accountId)
      const addresses = await backgroundZcashWalletRuntime.rotateShieldedReceiveAddress(
        message.walletId,
        message.accountId
      )
      await dappHandler.notifyAccountAddressesChanged({
        walletId: message.walletId,
        accountId: message.accountId,
        accounts: {
          transparent: addresses.transparent,
          shielded: addresses.shielded
        }
      })
      return addresses
    })
      .then(addresses => sendResponse({ success: true, addresses }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error ? error.message : 'Unable to rotate shielded receive address'
        })
      )
    return true
  }

  if (message.type === 'SET_ZCASH_SHIELDED_ADDRESS') {
    accountContextTransition
      .runActiveOperation(async () => {
        await assertActiveBackgroundAccountScope(message.walletId, message.accountId)
        if (!(await credentialSession.hasUnlockSession())) {
          throw new Error('Wallet is locked. Please unlock and try again.')
        }
        const addresses = await backgroundZcashWalletRuntime.setShieldedReceiveAddress(
          message.walletId,
          message.accountId,
          message.shielded
        )
        await dappHandler.notifyAccountAddressesChanged({
          walletId: message.walletId,
          accountId: message.accountId,
          accounts: { transparent: addresses.transparent, shielded: addresses.shielded }
        })
        return addresses
      })
      .then(addresses => sendResponse({ success: true, addresses }))
      .catch(error =>
        sendResponse({
          error:
            error instanceof Error ? error.message : 'Unable to select shielded receive address'
        })
      )
    return true
  }

  if (message.type === 'PROVISION_KEYSTONE_HARDWARE') {
    enqueueWalletSessionTransition(() =>
      accountContextTransition.runActiveOperation(() =>
        provisionKeystoneHardware({
          credential: message.credential,
          displayName: message.displayName,
          ...(message.password === undefined ? {} : { password: message.password }),
          ...(message.birthdayHeight === undefined
            ? {}
            : { birthdayHeight: message.birthdayHeight }),
          ...(message.nearAccountIds === undefined
            ? {}
            : { nearAccountIds: message.nearAccountIds as readonly string[] })
        })
      )
    )
      .then(result => sendResponse({ success: true, result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Hardware Wallet setup failed'
        })
      )
    return true
  }

  if (message.type === 'PROVISION_LEDGER_HARDWARE') {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-connect')) {
      sendResponse({ error: 'Unauthorized Ledger setup sender' })
      return true
    }
    enqueueWalletSessionTransition(() =>
      accountContextTransition.runActiveOperation(() =>
        provisionLedgerHardware({
          credential: message.credential,
          displayName: message.displayName,
          ...(message.password === undefined ? {} : { password: message.password }),
          ...(message.existingKeyDomainId === undefined
            ? {}
            : { existingKeyDomainId: message.existingKeyDomainId }),
          ...(message.anchorProof === undefined ? {} : { anchorProof: message.anchorProof }),
          ...(message.birthdayHeight === undefined
            ? {}
            : { birthdayHeight: message.birthdayHeight }),
          ...(message.nearAccountIds === undefined
            ? {}
            : { nearAccountIds: message.nearAccountIds as readonly string[] })
        })
      )
    )
      .then(result => sendResponse({ success: true, result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Ledger setup failed'
        })
      )
    return true
  }

  if (message.type === 'INSPECT_NEXT_ZCASH_ACCOUNT_HISTORY') {
    handleInspectNextZcashAccountHistory(message.walletId)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to inspect Zcash account history'
        })
      )
    return true
  }

  if (message.type === 'ADD_ACCOUNT') {
    accountContextTransition
      .runActiveOperation(() =>
        handleAddWalletAccount(message.walletId, message.accountName, {
          ...(message.birthdayHeight === undefined
            ? {}
            : { birthdayHeight: message.birthdayHeight }),
          ...(message.expectedDerivationIndex === undefined
            ? {}
            : { expectedDerivationIndex: message.expectedDerivationIndex })
        })
      )
      .then(result => {
        sendResponse({ success: true, ...result })
        // Inventory reconciliation advances the generation and invalidates active portfolio caches.
        void balanceStore.refreshActive().catch(error => {
          console.warn(
            '[Portfolio] Account inventory refresh failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
        })
      })
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Account setup failed'
        })
      )
    return true
  }

  if (message.type === 'SET_ACCOUNT_NETWORK_SELECTION') {
    const walletId = message.walletId as string
    const accountId = message.accountId as string
    accountContextTransition
      .runScopedMutation([{ walletId, accountId }], async () => {
        const families = parseSelectedNetworkFamilies(message.families)
        const selectedChainIds = parseSelectedChainIds(message.chainIds)
        const customEvmNetworks = resolveEvmNetworkCatalog(
          DEFAULT_NETWORK,
          await chainEndpointSettingsCoordinator.read()
        ).filter(network => network.source === 'custom')
        const availableChains = createBuildFeatureGatedChainRegistry(
          createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
        ).list()
        const selectedChains = selectedChainIds.map(chainId =>
          availableChains.find(chain => chain.id === chainId)
        )
        if (
          selectedChains.some(chain => !chain) ||
          selectedChains.some(chain => chain && !families.includes(chain.family)) ||
          families.some(family => !selectedChains.some(chain => chain?.family === family))
        ) {
          throw new Error('Selected chain is unavailable')
        }
        if (
          !families.every(family =>
            isNewWalletFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__)
          )
        ) {
          throw new Error('Selected network is unavailable')
        }
        await rehydrateWalletStore()
        const state = useWalletStore.getState()
        if (state.currentWalletId !== walletId || state.currentAccountId !== accountId) {
          throw new Error('Active account changed. Review this action again.')
        }
        const wallet = state.getWallet(walletId)
        const account = wallet?.accounts.find(candidate => candidate.id === accountId)
        if (!account || (wallet?.keySource !== undefined && wallet.keySource !== 'software')) {
          throw new Error('Software wallet account is unavailable')
        }
        if (!(await credentialSession.hasUnlockSession())) {
          throw new Error('Wallet is locked. Please unlock and try again.')
        }

        const zcashWasEnabled = isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')
        const enableZcash = !zcashWasEnabled && families.includes('zcash')
        const disableZcash = zcashWasEnabled && !families.includes('zcash')
        const existingBirthday = account.networkBirthdayHeights?.[DEFAULT_NETWORK] ?? 0
        const zcashHistoryConfigured =
          existingBirthday > 0 || account.networkZcashHistoryConfigured?.[DEFAULT_NETWORK] === true
        if (message.birthdayHeight !== undefined && (!enableZcash || zcashHistoryConfigured)) {
          throw new Error('Zcash birthday height is only used when first enabling Zcash')
        }

        pendingRequestsManager.cancelContext(walletId, accountId)
        cancelAllKeystoneEvmSigning('Account network changed. Review this action again.')
        await cancelAllLedgerSigning('Account network changed. Review this action again.')
        syncScheduler.pauseForTx()
        try {
          if (disableZcash || enableZcash) {
            if (!(await syncScheduler.quiesceWalletForMutation(walletId))) {
              throw new Error('Wallet sync did not stop before changing networks')
            }
          }
          const birthdayHeight = enableZcash
            ? zcashHistoryConfigured
              ? undefined
              : message.birthdayHeight === undefined
                ? await backgroundZcashWalletRuntime.resolveNewZcashBirthdayHeight()
                : (message.birthdayHeight as number)
            : undefined
          if (selectedChainIds.some(chainId => chainId.startsWith('eip155:'))) {
            await credentialLifecycle.synchronizeEvmNetworkMetadata(
              await chainEndpointSettingsCoordinator.read()
            )
          }
          await setAccountNetworkSelection(
            walletId,
            accountId,
            DEFAULT_NETWORK,
            families,
            birthdayHeight,
            selectedChainIds
          )
          await rehydrateWalletStore()
          if (disableZcash) syncScheduler.onZcashAccountUnavailable()
          if (enableZcash) syncScheduler.onRequestSync()
          void handleAccountSwitched({ refreshPortfolio: false }).catch(error => {
            console.warn('[Background] Account network notification failed:', error)
          })
          void balanceStore.refreshActive().catch(error => {
            console.warn('[Portfolio] Account network refresh failed:', error)
          })
          return { families }
        } finally {
          syncScheduler.resumeAfterTx()
        }
      })
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to update account networks'
        })
      )
    return true
  }

  if (message.type === 'SWITCH_ACCOUNT') {
    handleSwitchWalletAccount(message.walletId, message.accountId)
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Account switch failed'
        })
      )
    return true
  }

  if (message.type === 'REMOVE_ACCOUNT') {
    walletCleanupCoordinator
      .removeAccount(message.walletId, message.accountId, message.verification)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Account cleanup failed'
        })
      )
    return true
  }

  if (message.type === 'RENAME_ACCOUNT') {
    walletCleanupCoordinator
      .renameAccount(message.walletId, message.accountId, message.displayName)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Account rename failed'
        })
      )
    return true
  }

  if (message.type === 'SET_ACCOUNT_PINNED') {
    walletCleanupCoordinator
      .setAccountPinned(message.walletId, message.accountId, message.pinned)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Account preference update failed'
        })
      )
    return true
  }

  if (message.type === 'SET_ACCOUNT_HIDDEN') {
    walletCleanupCoordinator
      .setAccountHidden(message.walletId, message.accountId, message.hidden)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Account preference update failed'
        })
      )
    return true
  }

  if (message.type === 'RENAME_WALLET') {
    walletCleanupCoordinator
      .renameNativeWallet(message.walletId, message.displayName)
      .then(result => sendResponse({ success: true, result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Wallet rename failed'
        })
      )
    return true
  }

  if (message.type === 'REMOVE_WALLET') {
    walletCleanupCoordinator
      .removeWallet(message.walletId, message.verification)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Wallet cleanup failed'
        })
      )
    return true
  }

  if (message.type === 'GET_WALLET_BACKUP_WORD_INDICES') {
    void backgroundZcashWalletRuntime
      .getWalletBackupWordIndices(message.walletId)
      .then(wordIndices => sendResponse({ success: true, wordIndices }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Unable to verify backup' })
      )
    return true
  }

  if (message.type === 'CONFIRM_WALLET_BACKUP') {
    void backgroundZcashWalletRuntime
      .confirmWalletBackup(message.walletId, message.verification)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Unable to verify backup' })
      )
    return true
  }

  if (message.type === 'RESET_WALLET_DATA') {
    walletCleanupCoordinator
      .reset()
      .then(async () => {
        await scheduleMultichainRuntimeReload(undefined, true, false).catch(() => {
          console.warn('[Multichain Runtime] Reload after wallet reset failed')
        })
        sendResponse({ success: true })
      })
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Wallet reset failed'
        })
      )
    return true
  }

  if (message.type === 'WALLET_LOCKED') {
    handleWalletLock()
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'ACCOUNT_SWITCHED') {
    if (message.walletId && message.accountId) {
      pendingRequestsManager.cancelExceptContext(message.walletId, message.accountId)
    } else {
      pendingRequestsManager.cancelAll()
    }
    Promise.resolve()
      .then(async () => {
        if (!message.walletId || !message.accountId) return handleAccountSwitched()
        await accountContextTransition.invalidateExcept({
          walletId: message.walletId,
          accountId: message.accountId
        })
        await switchActiveAccountPersistently(message.walletId, message.accountId)
        const assertCurrent = captureAccountSwitchCompletion(message.walletId, message.accountId)
        if (!backgroundZcashWalletRuntime.isLocked()) {
          await backgroundZcashWalletRuntime.ensureWalletCoreAccount(
            message.walletId,
            message.accountId
          )
        }
        assertCurrent()
        syncScheduler.onAccountSwitched(message.walletId)
        await handleAccountSwitched()
        assertCurrent()
      })
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'RPC_ENDPOINT_CHANGED') {
    waitForHydration()
      .then(() =>
        accountContextTransition.runActiveOperation(() =>
          backgroundZcashWalletRuntime.applyRpcEndpointChange()
        )
      )
      .then(() => {
        syncScheduler.onRequestSync()
        sendResponse({ success: true })
      })
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'GET_PENDING_REQUEST') {
    getApprovalContext(message.requestId)
      .then(request => sendResponse({ request }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'ESTIMATE_APPROVAL_FEE') {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/approval')) {
      sendResponse({ error: 'Unauthorized approval fee request' })
      return true
    }
    estimateApprovalFee(message.requestId, {
      marginalFeeZats: message.marginalFeeZats,
      feeQuoteId: message.feeQuoteId,
      feeTier: message.feeTier
    })
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }

  if (message.type === 'GET_SYNC_STATE') {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    const wid = message.walletId || currentWalletId
    const aid = message.accountId || currentAccountId
    sendResponse(syncScheduler.getSyncState(wid, aid))
    return true
  }

  if (message.type === 'ABORT_SYNC') {
    syncScheduler.abortSync(message.walletId)
    sendResponse({ success: true })
    return true
  }

  if (message.type === 'BACKGROUND_SYNC') {
    rehydrateWalletStore()
      .catch(() => {})
      .then(() => syncScheduler.onRequestSync())
      .catch(console.warn)
    sendResponse({ success: true })
    return true
  }

  if (message.type === 'BACKGROUND_ZCASH_TX') {
    // Execute Zcash on-chain tx in background - survives popup close
    void handleBackgroundZcashTx(message).catch(console.warn)
    sendResponse({ success: true })
    return true
  }

  if (message.type === 'HW_PCZT_BUILD') {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/sign')) {
      sendResponse({ success: false, error: 'Unauthorized hardware signing sender' })
      return true
    }
    // Build the hardware PCZT in the background so sync is paused and the
    // account is restored before building (avoids "Account not initialized").
    const readMatchingRequest = async () => {
      const request = await readHardwareSignRequest(message.requestId)
      if (
        !request ||
        !isHardwareSignRequestFresh(request) ||
        request.kind !== message.kind ||
        request.walletId !== message.walletId ||
        request.accountId !== message.accountId ||
        request.to !== message.to ||
        request.amount !== message.amount ||
        request.maxTransfer !== message.maxTransfer ||
        request.memo !== message.memo ||
        request.fundingSource !== message.fundingSource ||
        request.marginalFeeZats !== message.marginalFeeZats ||
        request.feeQuoteId !== message.feeQuoteId
      ) {
        throw new Error('Hardware signing request expired or does not match this transaction.')
      }
      return request
    }
    void readMatchingRequest()
      .then(async request => {
        const validateReview = async () => {
          const current = await readMatchingRequest()
          if (JSON.stringify(current) !== JSON.stringify(request))
            throw new Error('Hardware signing request changed. Review again.')
        }
        if (
          request.quoteBinding?.provider === 'near-intents' &&
          request.quoteBinding.recipientType === 'CONFIDENTIAL_INTENTS'
        ) {
          const coordinator = confidentialFundingCoordinator
          if (!coordinator || request.kind !== 'swap' || request.dappRequestId)
            throw new Error('Native ZEC Confidential swap is unavailable')
          await coordinator.authorizeNativeZecHardwareSpend(
            {
              ...request,
              binding: request.quoteBinding,
              expiresAt: hardwareSignRequestDeadline(request)
            },
            validateReview
          )
        }
        return accountContextTransition.runActiveOperation(async () => {
          await validateReview()
          await clearPreparedHardwareSignRequest(message.requestId)
          if (request.dappRequestId) await assertHardwareDAppBinding(request)
          const built = await handleHardwarePcztBuild(message, Boolean(request.dappRequestId))
          if (!built.success) return built
          if (request.dappRequestId) await assertHardwareDAppBinding(request)
          await writePreparedHardwareSignRequest(message.requestId, {
            request,
            fullPcztBase64: built.full,
            vendor: built.vendor,
            ...(built.vendor === 'ledger' ? { redactedPcztBase64: built.redacted } : {})
          })
          return {
            success: true as const,
            redacted: built.redacted,
            feeZats: built.feeZats,
            amount: built.amount,
            vendor: built.vendor,
            ...(built.ledgerDisplayAddress === undefined
              ? {}
              : { ledgerDisplayAddress: built.ledgerDisplayAddress }),
            ...(built.vendor === 'ledger' ? { ledgerPayload: built.ledgerPayload } : {}),
            ...(built.ledgerDeviceModel === undefined
              ? {}
              : { ledgerDeviceModel: built.ledgerDeviceModel }),
            ...(built.ledgerSigningTransport === undefined
              ? {}
              : { ledgerSigningTransport: built.ledgerSigningTransport })
          }
        })
      })
      .then(sendResponse)
      .catch(err =>
        sendResponse({ success: false, error: err?.message || 'Failed to build transaction' })
      )
    return true
  }

  if (message.type === 'SUBMIT_HARDWARE_PCZT') {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/sign')) {
      sendResponse({ success: false, error: 'Unauthorized hardware signing sender' })
      return true
    }
    let consumed = false
    accountContextTransition
      .runActiveOperation(async () => {
        const prepared = await consumePreparedHardwareSignRequest(message.requestId)
        if (!prepared) {
          throw new Error('Hardware signing request expired or does not match this transaction.')
        }
        const { request } = prepared
        consumed = true
        if ((prepared.vendor ?? 'keystone') !== 'keystone') {
          throw new Error('This request requires Ledger signing')
        }
        if (!isHardwareSignRequestFresh(request)) {
          throw new Error('Hardware signing request expired.')
        }
        if (request.dappRequestId) await assertHardwareDAppBinding(request)
        else await assertActiveBackgroundAccountScope(request.walletId, request.accountId)
        return withTxSyncPause(request.walletId, async () => {
          await ensurePendingHardwareTransactionRecord(
            request.walletId,
            request.accountId,
            message.transactionId
          )
          const walletCore = await prepareWalletCoreForTx(
            request.walletId,
            request.accountId,
            Boolean(request.dappRequestId)
          )
          try {
            const deadline =
              request.quoteBinding?.provider === 'near-intents'
                ? await confidentialFundingCoordinator?.claimNativeZecIntentsSpend({
                    walletId: request.walletId,
                    accountId: request.accountId,
                    transactionId: message.transactionId,
                    binding: request.quoteBinding,
                    to: request.to ?? '',
                    amount: request.amount,
                    fundingSource: request.fundingSource ?? ''
                  })
                : await readRheaZcashTransferDeadline(
                    request.quoteBinding,
                    request.to,
                    request.amount,
                    request.fundingSource
                  )
            if (request.quoteBinding?.provider === 'near-intents' && !deadline) {
              throw new Error('Native ZEC Intents quote is unavailable')
            }
            if (request.quoteBinding?.provider === 'near-intents') {
              await transactionRecorder.updateTransaction(
                buildAccountKey(DEFAULT_NETWORK, request.walletId, request.accountId),
                message.transactionId,
                { depositAddress: request.quoteBinding.depositAddress }
              )
            }
            if (request.dappRequestId) await assertHardwareDAppBinding(request)
            if (walletLockCleanupPending) throw new Error('Wallet is locked')
            return await walletCore.pcztProveSend(
              prepared.fullPcztBase64,
              message.signedPcztBase64,
              deadline
            )
          } catch (error) {
            if (isTransactionSubmissionUnknown(error)) {
              await recordUncertainBroadcast(
                buildAccountKey(DEFAULT_NETWORK, request.walletId, request.accountId),
                message.transactionId as string,
                error.txId
              ).catch(() => logger.error('Uncertain hardware broadcast could not be recorded'))
            }
            throw error
          }
        })
      })
      .then(txHash => sendResponse({ success: true, txHash }))
      .catch(error => {
        logger.error(
          `[Hardware signing] Keystone submission failed: ${formatHardwareSigningError(toHardwarePcztError('prepare', error))}`
        )
        sendResponse({
          success: false,
          error:
            error instanceof TimeoutError || isTransactionSubmissionUnknown(error)
              ? TRANSACTION_PENDING_MESSAGE
              : error instanceof Error
                ? error.message
                : formatHardwareSigningError(error),
          completionPending: error instanceof TimeoutError || isTransactionSubmissionUnknown(error),
          retryable: !consumed
        })
      })
    return true
  }

  if (message.type === 'SUBMIT_LEDGER_SIGNATURES') {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/sign')) {
      sendResponse({ success: false, error: 'Unauthorized hardware signing sender' })
      return true
    }
    let consumed = false
    accountContextTransition
      .runActiveOperation(async () => {
        const prepared = await consumePreparedHardwareSignRequest(message.requestId)
        if (!prepared || prepared.vendor !== 'ledger' || !prepared.redactedPcztBase64) {
          throw new Error('Ledger signing request expired or does not match this transaction.')
        }
        consumed = true
        const { request, redactedPcztBase64 } = prepared
        if (!isHardwareSignRequestFresh(request)) throw new Error('Ledger signing request expired.')
        if (request.dappRequestId) await assertHardwareDAppBinding(request)
        else await assertActiveBackgroundAccountScope(request.walletId, request.accountId)
        const wallet = useWalletStore.getState().getWallet(request.walletId)
        const account = wallet?.accounts.find(item => item.id === request.accountId)
        if (wallet?.keySource !== 'ledger' || !account) {
          throw new Error('Ledger account is no longer active')
        }
        const signatures = parseLedgerPcztSignatures(message.signatures)
        return withTxSyncPause(request.walletId, async () => {
          await ensurePendingHardwareTransactionRecord(
            request.walletId,
            request.accountId,
            message.transactionId
          )
          const walletCore = await prepareWalletCoreForTx(
            request.walletId,
            request.accountId,
            Boolean(request.dappRequestId)
          )
          const signed = await walletCore.pcztApplyLedgerSignatures(
            redactedPcztBase64,
            account.derivationIndex,
            signatures
          )
          try {
            const deadline =
              request.quoteBinding?.provider === 'near-intents'
                ? await confidentialFundingCoordinator?.claimNativeZecIntentsSpend({
                    walletId: request.walletId,
                    accountId: request.accountId,
                    transactionId: message.transactionId,
                    binding: request.quoteBinding,
                    to: request.to ?? '',
                    amount: request.amount,
                    fundingSource: request.fundingSource ?? ''
                  })
                : await readRheaZcashTransferDeadline(
                    request.quoteBinding,
                    request.to,
                    request.amount,
                    request.fundingSource
                  )
            if (request.quoteBinding?.provider === 'near-intents' && !deadline) {
              throw new Error('Native ZEC Intents quote is unavailable')
            }
            if (request.quoteBinding?.provider === 'near-intents') {
              await transactionRecorder.updateTransaction(
                buildAccountKey(DEFAULT_NETWORK, request.walletId, request.accountId),
                message.transactionId,
                { depositAddress: request.quoteBinding.depositAddress }
              )
            }
            if (request.dappRequestId) await assertHardwareDAppBinding(request)
            if (walletLockCleanupPending) throw new Error('Wallet is locked')
            return await walletCore.pcztProveSend(prepared.fullPcztBase64, signed, deadline)
          } catch (error) {
            if (isTransactionSubmissionUnknown(error)) {
              await recordUncertainBroadcast(
                buildAccountKey(DEFAULT_NETWORK, request.walletId, request.accountId),
                message.transactionId as string,
                error.txId
              ).catch(() => logger.error('Uncertain hardware broadcast could not be recorded'))
            }
            throw error
          }
        })
      })
      .then(txHash => sendResponse({ success: true, txHash }))
      .catch(error => {
        logger.error(
          `[Hardware signing] Ledger submission failed: ${formatHardwareSigningError(toHardwarePcztError('prepare', error))}`
        )
        sendResponse({
          success: false,
          error:
            error instanceof TimeoutError || isTransactionSubmissionUnknown(error)
              ? TRANSACTION_PENDING_MESSAGE
              : error instanceof Error
                ? error.message
                : formatHardwareSigningError(error),
          completionPending: error instanceof TimeoutError || isTransactionSubmissionUnknown(error),
          retryable: !consumed
        })
      })
    return true
  }

  if (message.type === 'START_TRANSACTION_MONITOR') {
    transactionMonitor
      .addTransaction(message.swap)
      .then(() => sendResponse({ success: true }))
      .catch(err =>
        sendResponse({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to start transaction monitor'
        })
      )
    return true
  }

  if (message.type === 'START_RHEA_SWAP_MONITOR') {
    if (!rheaSwapTransactionMonitor) {
      sendResponse({ success: false, error: 'RHEA Swap monitor is unavailable' })
      return true
    }
    rheaSwapTransactionMonitor
      .add(message.transaction)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to start RHEA Swap monitor'
        })
      )
    return true
  }

  if (message.type === 'REGISTER_INTENTS_PROGRESS') {
    transactionMonitor
      .addTransaction(message.progress)
      .then(() => sendResponse({ success: true }))
      .catch(err =>
        sendResponse({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to save Intents progress'
        })
      )
    return true
  }

  if (message.type === 'GET_INTENTS_PROGRESS') {
    transactionMonitor
      .getProgress(message.accountKey)
      .then(progress => sendResponse({ success: true, progress }))
      .catch(err =>
        sendResponse({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to load Intents progress'
        })
      )
    return true
  }

  if (message.type === 'STOP_TRANSACTION_MONITOR' && message.depositAddress) {
    transactionMonitor
      .removeTransaction(message.depositAddress)
      .then(() => sendResponse({ success: true }))
      .catch(err =>
        sendResponse({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to stop transaction monitor'
        })
      )
    return true
  }

  if (message.type === 'START_ZCASH_TX_MONITOR' && message.tx) {
    zcashTxMonitor.addTransaction(message.tx).catch(console.warn)
    sendResponse({ success: true })
    return true
  }

  if (message.type === 'RECHECK_PENDING_TRANSACTIONS') {
    const { currentNetwork, currentWalletId, currentAccountId, wallets } = useWalletStore.getState()
    const currentWallet = wallets.find(wallet => wallet.id === currentWalletId)
    const currentAccountKey =
      currentWalletId && currentAccountId
        ? buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
        : null
    const accountScope: AccountScope | null =
      currentWalletId &&
      currentAccountId &&
      message.accountKey === currentAccountKey &&
      currentAccountKey &&
      currentWallet?.accounts.some(account => account.id === currentAccountId)
        ? { accountKey: currentAccountKey, walletId: currentWalletId, accountId: currentAccountId }
        : null
    void Promise.allSettled([
      accountScope && currentNetwork === 'mainnet'
        ? transactionMonitor
            .restorePendingWithdrawals([accountScope])
            .then(() => transactionMonitor.recheckNow())
        : transactionMonitor.recheckNow(),
      accountScope
        ? zcashTxMonitor
            .restoreStuckWithdrawals([accountScope])
            .then(() => zcashTxMonitor.recheckNow())
        : zcashTxMonitor.recheckNow(),
      Promise.all([
        rheaSwapEvmSignatureCoordinator?.recoverSigned() ?? Promise.resolve(0),
        rheaSwapSolanaCoordinator?.recoverSigned() ?? Promise.resolve(0),
        rheaSwapNearCoordinator?.recoverSigned() ?? Promise.resolve(0)
      ]).then(() => rheaSwapTransactionMonitor?.recheckNow() ?? false)
    ]).then(results => {
      for (const result of results) {
        if (result.status === 'rejected') {
          console.warn('[Transaction Monitor] Foreground recheck failed:', result.reason)
        }
      }
      const rheaResult = results[2]
      sendResponse({
        success: results.every(result => result.status === 'fulfilled'),
        rheaPending: rheaResult.status === 'fulfilled' ? rheaResult.value : true
      })
    })
    return true
  }

  if (message.type === 'RECHECK_FAST_PENDING_TRANSACTIONS') {
    const evmOnly = message.family === 'evm'
    const monitors = evmOnly
      ? [evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)]
      : [
          evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
          solanaTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
          nearTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
          nearIntentsTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)
        ]
    void Promise.allSettled(monitors).then(async results => {
      for (const result of results) {
        if (result.status === 'rejected') {
          console.warn('[Transaction Monitor] Fast foreground recheck failed:', result.reason)
        }
      }

      sendResponse({ success: results.every(result => result.status === 'fulfilled') })
    })
    return true
  }

  if (message.type === 'GET_TRANSACTION_HISTORY') {
    backgroundZcashWalletRuntime
      .getTransactionHistory(message.walletId, message.accountId)
      .then(history => sendResponse(history))
      .catch(() => sendResponse([]))
    return true
  }

  if (message.type === 'ADD_TRANSACTION') {
    const { accountKey, transaction } = message
    transactionRecorder
      .addTransaction({ accountKey, transaction })
      .then(tx => sendResponse({ success: true, transaction: tx }))
      .catch(err => sendResponse({ success: false, error: err.message }))
    return true
  }

  if (message.type === 'UPDATE_TRANSACTION') {
    const { accountKey, transactionId, updates } = message
    transactionRecorder
      .updateTransaction(accountKey, transactionId, updates, {
        onlyIfUnsubmitted: updates.status === 'failed'
      })
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }))
    return true
  }

  if (message.type === 'MARK_ZCASH_TRANSACTION_NOTIFIED') {
    const { accountKey, transactionId, status } = message
    void multichainStartupReady
      .then(() =>
        accountContextTransition.runActiveOperation(async () => {
          if (!getZcashAccountScopes().some(scope => scope.accountKey === accountKey)) {
            return { newlyNotified: false }
          }
          return transactionRecorder.markTerminalNotified(accountKey, transactionId, status)
        })
      )
      .then(result => sendResponse({ success: true, ...result }))
      .catch(() => sendResponse({ success: false }))
    return true
  }

  return false
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    isRuntimeRecord(message) &&
    (message.type === 'GET_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST' ||
      message.type === 'SUBMIT_KEYSTONE_EVM_DEVICE_SIGNING_RESPONSE' ||
      message.type === 'CANCEL_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST')
  ) {
    const { type, requestId, signatureCborBase64 } = message
    const tabId = sender.tab?.id
    const submitting = type === 'SUBMIT_KEYSTONE_EVM_DEVICE_SIGNING_RESPONSE'
    const expectedKeys = submitting
      ? ['type', 'requestId', 'signatureCborBase64']
      : ['type', 'requestId']
    if (
      sender.frameId !== 0 ||
      typeof tabId !== 'number' ||
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/evm-sign') ||
      typeof requestId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId) ||
      !hasExactRuntimeKeys(message, expectedKeys) ||
      (submitting && typeof signatureCborBase64 !== 'string')
    ) {
      sendResponse({ error: 'Invalid Keystone signing request' })
      return true
    }
    if (networkRestartRequired || walletLockCleanupPending) {
      sendResponse({ error: 'Keystone signing was interrupted. Review this action again.' })
      return true
    }
    const operation =
      type === 'GET_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST'
        ? getKeystoneEvmSigningRequest(requestId, tabId)
        : submitting && typeof signatureCborBase64 === 'string'
          ? submitKeystoneEvmSigningResponse(requestId, tabId, signatureCborBase64)
          : cancelKeystoneEvmSigning(requestId, tabId)
    void operation
      .then(result => sendResponse({ result: result ?? true }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Keystone signing failed' })
      )
    return true
  }
  if (isRuntimeRecord(message) && message.type === 'LEDGER_SWAP_APPROVAL_SIGNED') {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'service-worker') return false
    sendResponse({ error: 'Unauthorized Ledger continuation sender' })
    return true
  }
  if (isRuntimeRecord(message) && message.type === 'CONTINUE_LEDGER_SWAP_IN_PANEL') {
    const windowId = sender.tab?.windowId
    if (
      !hasExactRuntimeKeys(message, ['type', 'transactionId']) ||
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
      typeof windowId !== 'number' ||
      !Number.isInteger(windowId) ||
      typeof message.transactionId !== 'string' ||
      message.transactionId.length === 0 ||
      message.transactionId.length > 128 ||
      message.transactionId.trim() !== message.transactionId
    ) {
      sendResponse({ error: 'Unauthorized Ledger continuation sender' })
      return true
    }
    void chrome.runtime
      .sendMessage({
        type: 'LEDGER_SWAP_APPROVAL_SIGNED',
        transactionId: message.transactionId,
        windowId
      })
      .then(
        handled => sendResponse({ result: handled === true }),
        () => sendResponse({ result: false })
      )
    return true
  }
  if (isRuntimeRecord(message) && message.type === 'REFRESH_EXTENSION_UPDATE') {
    if (
      !__EXTENSION_UPDATES_ENABLED__ ||
      !hasExactRuntimeKeys(message, ['type']) ||
      getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page'
    ) {
      sendResponse({ success: false })
      return false
    }
    void refreshExtensionUpdateNotice().then(
      () => sendResponse({ success: true }),
      () => sendResponse({ success: false })
    )
    return true
  }

  // Selecting another wallet must not wait for Noir's wallet or WASM initialization.
  if (isRuntimeRecord(message) && handleEvmWalletChoiceMessage(message, sender, sendResponse)) {
    return true
  }
  if (isRuntimeRecord(message) && message.type === 'GET_WALLET_SESSION_STATE') {
    return handleRuntimeMessage(message, sender, sendResponse)
  }
  if (
    isRuntimeRecord(message) &&
    message.type === 'GET_BACKGROUND_INITIALIZATION_STATE' &&
    message.includeZcashRecovery === true
  ) {
    return handleRuntimeMessage(message, sender, sendResponse)
  }
  if (isRuntimeRecord(message) && message.type === 'GET_ACTIVE_WALLET_PRESENCE') {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      sendResponse({ error: 'Unauthorized runtime message sender' })
      return true
    }
    void credentialLifecycle.hasActiveWalletSet().then(
      hasWallet => sendResponse({ hasWallet }),
      () => sendResponse({ error: 'Wallet status unavailable' })
    )
    return true
  }
  if (isRuntimeNetworkInitialized() && multichainRuntimeKey !== '') {
    return handleRuntimeMessage(message, sender, sendResponse)
  }
  void Promise.all([backgroundNetworkServicesReady, multichainRuntimeReady])
    .then(() => {
      handleRuntimeMessage(message, sender, sendResponse)
    })
    .catch(error => {
      console.warn('[Background] Runtime message rejected during initialization:', error)
      sendResponse({
        error: 'Wallet network initialization failed',
        failure: 'network_initialization_failed'
      })
    })
  return true
})

/**
 * Ensures dappHandler is initialized and ready
 * Safe to call multiple times (idempotent)
 */
async function ensureDAppHandlerReady(): Promise<void> {
  // Initialize if not already done (idempotent)
  await dappHandler.initialize()

  // If wallet is locked, clear permission cache and don't restore
  if (backgroundZcashWalletRuntime.isLocked()) {
    dappHandler.clearPermissions()
    return
  }

  // Restore permissions if not already done
  if (!backgroundZcashWalletRuntime.isLocked()) {
    await dappHandler.restorePermissionsFromStorage()
  }
}

let backgroundSessionRestore: Promise<boolean> | null = null

function restoreBackgroundZcashRuntimeFromSession(): Promise<boolean> {
  if (!backgroundZcashWalletRuntime.isLocked()) return Promise.resolve(true)
  if (backgroundSessionRestore) return backgroundSessionRestore
  backgroundSessionRestore = (async () => {
    await rehydrateWalletStore()
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    if (!currentWalletId) return false
    const wallet = useWalletStore.getState().getWallet(currentWalletId)
    if (!wallet) return false
    if (
      !isZcashHardwareKeySource(wallet.keySource) &&
      !(await credentialSession.bindZcashCredential(currentWalletId))
    ) {
      return false
    }
    await backgroundZcashWalletRuntime.initialize()
    return backgroundZcashWalletRuntime.restoreFromCredentialSession(
      currentWalletId,
      currentAccountId || undefined
    )
  })().finally(() => {
    backgroundSessionRestore = null
  })
  return backgroundSessionRestore
}

async function handleDAppRequest(
  request: any,
  origin: string,
  tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string } = {}
): Promise<any> {
  try {
    await ensureDAppHandlerReady()

    if (request.method === 'zcash_getAccounts') {
      // This silent read needs only an attested unlock session and persisted
      // public addresses. Avoid restoring WASM here: an existing wallet sync
      // may legitimately hold the core lock while the service worker restarts.
      if (
        backgroundZcashWalletRuntime.isLocked() &&
        !(await credentialSession.hasUnlockSession())
      ) {
        return null
      }
      return dappHandler.getSilentAccounts(origin)
    }

    // Silent methods never trigger unlock
    const silentMethods = [
      'zcash_getAccounts',
      'zcash_getBalance',
      'zcash_getMaxTransfer',
      'zcash_getAddresses',
      'zcash_getPublicKey'
    ]
    const isSilentMethod = silentMethods.includes(request.method)

    if (request.method === 'zcash_requestAccounts') {
      const hasWallet = useWalletStore.getState().wallets.length > 0

      if (!hasWallet && !(await credentialLifecycle.hasActiveWalletSet())) {
        return await dappHandler.handleRequest({
          method: request.method,
          params: request.params,
          origin,
          tabInfo
        })
      }
    }

    // Non-silent methods require unlock
    if (!isSilentMethod) {
      const unlockRequired = await needsUnlock({
        hasUnlockSession: () => credentialSession.hasUnlockSession()
      })

      if (unlockRequired) {
        await promptUnlock({ restoreZcashRuntime: false })
        // After unlock, continue to process the request (don't throw error)
      }
    }

    if (
      request.method === 'zcash_requestAccounts' &&
      useWalletStore.getState().wallets.length === 0
    ) {
      return dappHandler.handleRequest({
        method: request.method,
        params: request.params,
        origin,
        tabInfo
      })
    }

    // Process request
    return await dappHandler.handleRequest({
      method: request.method,
      params: request.params,
      origin,
      tabInfo
    })
  } catch (error: any) {
    console.warn('[Background] DApp request error:', error)
    throw error
  }
}

/**
 * Open unlock window and wait for unlock completion
 */
async function promptUnlock(
  options: { readonly restoreZcashRuntime?: boolean } = {}
): Promise<void> {
  await closeAllPopupWindows()

  const lastWindow = await chrome.windows.getLastFocused()
  const windowWidth = UI_CONFIG.DAPP_WINDOW.WIDTH
  const windowHeight = UI_CONFIG.DAPP_WINDOW.HEIGHT

  const left =
    lastWindow?.left !== undefined && lastWindow?.width !== undefined
      ? lastWindow.left + lastWindow.width - windowWidth - 20
      : undefined
  const top = lastWindow?.top !== undefined ? lastWindow.top + 100 : undefined

  const unlockWindow = await chrome.windows.create({
    url: 'index.html#unlock?from=dapp',
    type: 'popup',
    width: windowWidth,
    height: windowHeight,
    left: left,
    top: top,
    focused: true
  })
  if (typeof unlockWindow.id !== 'number') {
    throw new Error('Unlock window was created without an ID')
  }
  const unlockWindowId = unlockWindow.id

  const unlockPromise = new Promise<void>((resolve, reject) => {
    let settled = false
    let unlockReceived = false
    let timeoutId: ReturnType<typeof setTimeout>
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      chrome.runtime.onMessage.removeListener(listener)
      chrome.windows.onRemoved.removeListener(onWindowRemoved)
      if (error) reject(error)
      else resolve()
    }

    const onWindowRemoved = (removedId: number) => {
      if (removedId === unlockWindowId && !unlockReceived) {
        finish(new Eip1193ProviderError(4001, 'User cancelled the unlock request.'))
      }
    }

    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (
        !isRuntimeRecord(message) ||
        message.type !== 'UNLOCK_SUCCESS' ||
        !hasExactRuntimeKeys(message, ['type']) ||
        !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/unlock', {
          windowId: unlockWindowId
        })
      ) {
        return
      }

      unlockReceived = true
      void (async () => {
        try {
          if (options.restoreZcashRuntime === false) {
            finish()
            return
          }
          if (!(await restoreBackgroundZcashRuntimeFromSession())) {
            console.warn('[Background] Failed to unlock the Zcash wallet runtime')
            finish(new Error('Background unlock failed'))
            return
          }
          finish()
        } catch (error) {
          console.warn('[Background] Error unlocking the Zcash wallet runtime:', error)
          finish(error)
        }
      })()
    }
    chrome.runtime.onMessage.addListener(listener)
    chrome.windows.onRemoved.addListener(onWindowRemoved)

    timeoutId = setTimeout(() => {
      finish(new Error('Unlock timeout'))
    }, 300000)
  })

  // Wait for unlock to complete
  await unlockPromise
}

let walletSessionTransition: Promise<void> = Promise.resolve()

function enqueueWalletSessionTransition<T>(operation: () => Promise<T>): Promise<T> {
  const result = walletSessionTransition.catch(() => {}).then(operation)
  walletSessionTransition = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

function handleWalletUnlock(password: string): Promise<any> {
  return enqueueWalletSessionTransition(async () => {
    const result = await withSyncPriority(async () => {
      syncScheduler.abortSync()
      if (!(await syncScheduler.waitForActiveSyncIdle(30_000))) {
        throw new Error('Wallet sync is still stopping. Please try unlocking again.')
      }
      return accountContextTransition.runActiveOperation(() => performWalletUnlock(password))
    })
    if (result?.success) {
      await walletCleanupCoordinator.resumePendingCleanup()
      void multichainStartupReady
        .then(() => activityNotifications.refreshReceipts())
        .catch(() => {})
    }
    return result
  })
}

function restoreZcashDAppPermissionsAfterUnlock(): void {
  void backgroundZcashWalletRuntime
    .waitForAccountReady(15000)
    .then(() =>
      accountContextTransition.runActiveOperation(async () => {
        if (
          backgroundZcashWalletRuntime.isLocked() ||
          !(await credentialSession.hasUnlockSession())
        )
          return

        await dappHandler.initialize()
        await dappHandler.restorePermissionsFromStorage()

        const account = await backgroundZcashWalletRuntime.getCurrentAccount()
        if (account) {
          await dappHandler.notifyAccountsChanged({
            transparent: account.addresses.transparent,
            shielded: account.addresses.shielded
          })
        }
        await notifyEvmAccountsChanged()
        await bitcoinDAppHandler.notifyAccountsChanged()
        await solanaDAppHandler?.notifyAccountsChanged()
        await nearDAppHandler?.notifyAccountsChanged()
        await multichainSessionDAppHandler?.notifyAllSessionsChanged()
      })
    )
    .catch(err => {
      console.warn('[Background] dApp permission restore deferred:', err)
    })
}

async function performWalletUnlock(password: string): Promise<any> {
  try {
    await rehydrateWalletStore()
    await backgroundZcashWalletRuntime.initialize()
    await backgroundZcashWalletRuntime.lock()

    const walletState = useWalletStore.getState()
    const hasRetainedV1Wallet = walletState.wallets.some(
      wallet => wallet.id === walletState.currentWalletId || wallet.accounts.length > 0
    )
    const storageV2SupportsZcash = await credentialLifecycle.activeAccountSupportsChain('zcash')
    const unlockPath = resolveWalletUnlockPath(
      await credentialLifecycle.getActiveWalletSetMode(),
      storageV2SupportsZcash,
      hasRetainedV1Wallet
    )
    if (unlockPath.kind === 'native-v2') {
      const attemptStatus = await SecureStorage.getLoginAttempts()
      if (attemptStatus.isLocked) {
        return {
          success: false,
          isLocked: true,
          remainingAttempts: 0,
          lockRemainingMs: attemptStatus.lockRemainingMs
        }
      }
      try {
        if (unlockPath.restoreZcashRuntime) {
          const restored = await backgroundZcashWalletRuntime.unlock(password, {
            allowMissingCredentialRecovery: true
          })
          if (!restored.success) return restored
        }
        const descriptor = await credentialSession.unlock(password, Date.now())
        if (!descriptor) throw new Error('No active Wallet credential was found')
        await Promise.all([
          SecureStorage.resetLoginAttempts(),
          SecureStorage.saveLastActivityTime()
        ])
        await Promise.allSettled([
          dappHandler.notifyAccountsChanged([]),
          notifyEvmAccountsChanged(),
          bitcoinDAppHandler.notifyAccountsChanged(),
          solanaDAppHandler?.notifyAccountsChanged(),
          nearDAppHandler?.notifyAccountsChanged(),
          multichainSessionDAppHandler?.notifyAllSessionsChanged()
        ])
        if (unlockPath.restoreZcashRuntime) restoreZcashDAppPermissionsAfterUnlock()
        void resumeNearNamedAccountClaims()
        return { success: true, credentialStatus: 'already-migrated', nativeV2Only: true }
      } catch (error) {
        console.warn(
          '[Background] Native V2 unlock failed:',
          error instanceof Error ? error.message : 'unknown error'
        )
        await performWalletLockState().catch(() => {})
        if (!(error instanceof CredentialAuthenticationError)) {
          return {
            success: false,
            failure: 'operation_failed',
            error: 'Unable to unlock wallet. Please try again.'
          }
        }
        const failed = await SecureStorage.recordFailedAttempt()
        return {
          success: false,
          failure: 'wrong_password',
          isLocked: failed.isLocked,
          remainingAttempts: failed.remainingAttempts,
          lockRemainingMs: failed.lockRemainingMs
        }
      }
    }

    let result = await backgroundZcashWalletRuntime.unlock(password, {
      allowMissingCredentialRecovery: true
    })
    const previousWalletId = useWalletStore.getState().currentWalletId
    const previousWallet = previousWalletId
      ? useWalletStore.getState().getWallet(previousWalletId)
      : undefined
    const canRecoverIncompatibleHardware =
      result.failure === 'credential_invalid' &&
      previousWallet !== undefined &&
      previousWallet !== null &&
      isZcashHardwareKeySource(previousWallet.keySource) &&
      !isNativeHardwareWalletId(previousWallet.id)
    if (!result.success && !canRecoverIncompatibleHardware) {
      return result
    }

    // Without an active V2 pointer, the verified retained credential must migrate first.
    const credentials =
      result.recoveredWalletId && storageV2SupportsZcash !== null
        ? await credentialLifecycle.resumeActiveRetainedWalletForRecovery(
            password,
            result.recoveredWalletId
          )
        : await credentialLifecycle.synchronizeRetainedV1(password)
    if (!result.success && !credentials.detachedHardwareWallet) return result
    if (credentials.detachedHardwareWallet) {
      await rehydrateWalletStore()
      if (credentials.status === 'no-compatible-wallets') {
        await performWalletLockState()
        return { success: false, needsWalletImport: true }
      }
      if (useWalletStore.getState().currentWalletId !== previousWalletId) {
        await backgroundZcashWalletRuntime.lock()
        if (useWalletStore.getState().currentWalletId) {
          result = await backgroundZcashWalletRuntime.unlock(password)
          if (!result.success) return result
        }
      }
    }
    if (result.recoveredWalletId && result.recoveredAccountId) {
      const selection = await credentialLifecycle.selectActiveAccount(
        result.recoveredWalletId,
        result.recoveredAccountId
      )
      if (selection.status === 'storage-v2-inactive') {
        throw new Error('Recovered wallet storage is unavailable')
      }
    }
    const lastUserActivityAt = Date.now()
    await credentialSession.unlock(password, lastUserActivityAt)
    const currentWalletId = useWalletStore.getState().currentWalletId
    const currentWallet = currentWalletId
      ? useWalletStore.getState().getWallet(currentWalletId)
      : null
    if (
      currentWalletId &&
      !isZcashHardwareKeySource(currentWallet?.keySource) &&
      !(await credentialSession.bindZcashCredential(currentWalletId))
    ) {
      await performWalletLockState()
      throw new Error('Unable to bind the Zcash credential session')
    }
    await synchronizeCurrentSoftwareWalletNetworkMetadata()

    restoreZcashDAppPermissionsAfterUnlock()

    await SecureStorage.saveLastActivityTime()

    void resumeNearNamedAccountClaims()
    return { success: true, credentialStatus: credentials.status }
  } catch (error) {
    console.warn('Unlock error:', error)
    await performWalletLockState().catch(() => {})
    throw error
  }
}

function handleWalletCreated(
  password: string
): Promise<Awaited<ReturnType<typeof credentialLifecycle.synchronizeRetainedV1>>> {
  return enqueueWalletSessionTransition(() =>
    accountContextTransition.runActiveOperation(async () => {
      syncScheduler.pauseForTx()
      syncScheduler.abortSync()
      try {
        await rehydrateWalletStore()
        await backgroundZcashWalletRuntime.initialize()
        await backgroundZcashWalletRuntime.lock()
        const credentials = await credentialLifecycle.synchronizeRetainedV1(password)
        await credentialSession.unlock(password)
        const unlocked = await backgroundZcashWalletRuntime.unlock(password, {
          skipFailCount: true
        })
        if (!unlocked.success) throw new Error('Wallet provisioning password is invalid')
        const currentWalletId = useWalletStore.getState().currentWalletId
        const currentWallet = currentWalletId
          ? useWalletStore.getState().getWallet(currentWalletId)
          : null
        if (
          currentWalletId &&
          !isZcashHardwareKeySource(currentWallet?.keySource) &&
          !(await credentialSession.bindZcashCredential(currentWalletId))
        ) {
          await performWalletLockState()
          throw new Error('Unable to bind the Zcash credential session')
        }
        await synchronizeCurrentSoftwareWalletNetworkMetadata()
        logger.log(
          'Zcash wallet runtime re-initialized after wallet creation',
          useWalletStore.getState().currentWalletId || undefined
        )
        syncScheduler.onRequestSync()
        return credentials
      } catch (error) {
        await performWalletLockState().catch(() => {})
        throw error
      } finally {
        syncScheduler.resumeAfterTx()
      }
    })
  )
}

/**
 * Handle wallet lock event
 * Preserves dApp connections (EIP-1193 standard: lock ≠ disconnect)
 */
function beginWalletLockQuiesce(): Promise<
  { readonly success: true } | { readonly success: false; readonly error: unknown }
> {
  zcashRecoveryScopeVersion++
  walletLockCleanupPending = true
  cancelAllKeystoneEvmSigning('Wallet was locked. Review this action again.')
  backgroundZcashWalletRuntime.beginLock()
  void credentialSession.lock().catch(() => {})
  syncScheduler.pauseForTx()
  syncScheduler.abortSync()
  const walletId = useWalletStore.getState().currentWalletId
  return (walletId ? getWorkerClient(walletId).reconcileWallet(true) : Promise.resolve(true)).then(
    () => ({ success: true as const }),
    (error: unknown) => ({ success: false as const, error })
  )
}

async function completeWalletLock(
  syncQuiesced: ReturnType<typeof beginWalletLockQuiesce>
): Promise<void> {
  try {
    const result = await syncQuiesced
    await accountContextTransition.runActiveOperation(performWalletLockState)
    walletLockCleanupPending = false
    if (!result.success) {
      console.warn('[Background] Wallet reconcile failed before lock; lock cleanup completed')
    }
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

function handleWalletLock(): Promise<void> {
  const syncQuiesced = beginWalletLockQuiesce()
  return enqueueWalletSessionTransition(async () => {
    backgroundZcashWalletRuntime.beginLock()
    await credentialSession.lock().catch(() => {})
    await completeWalletLock(syncQuiesced)
  }).catch(async error => {
    await chrome.alarms
      .create(WALLET_AUTO_LOCK_ALARM, { when: Date.now() + 60_000 })
      .catch(() => {})
    throw error
  })
}

async function performWalletLockState(): Promise<void> {
  syncScheduler.pauseForTx()
  try {
    cancelAllKeystoneEvmSigning('Wallet was locked. Review this action again.')
    await cancelAllLedgerSigning('Wallet was locked. Review this action again.')
    pendingRequestsManager.cancelAll()
    syncScheduler.abortSync()

    // Account restoration can still be in scheduler preflight after the scan
    // itself stops. Drain it before recreating workers, even if Zcash cleanup fails.
    const [zcashResult, syncIdleResult] = await Promise.allSettled([
      backgroundZcashWalletRuntime.lock(),
      syncScheduler.waitForActiveSyncIdle(30_000)
    ])

    const workerResults = await Promise.allSettled([
      credentialSession.lock(),
      confidentialFundingStore.clearAllSessions(),
      forwardKeyringRpcToOffscreen<boolean>('worker.recreate', { walletId: '__global_lock__' })
    ])
    const workerFailure = workerResults.find(result => result.status === 'rejected')
    if (workerFailure) {
      const offscreenAlive = await chrome.offscreen?.hasDocument?.().catch(() => true)
      if (offscreenAlive !== false) {
        throw new Error('Unable to confirm that all keyring Workers were locked')
      }
    }
    if (zcashResult.status === 'rejected') throw zcashResult.reason
    if (syncIdleResult.status === 'rejected') throw syncIdleResult.reason
    if (!syncIdleResult.value) throw new Error('Wallet sync did not stop before lock')

    dappHandler.clearPermissions()
    await dappHandler.notifyAccountsChanged([])
    await notifyEvmAccountsChanged()
    await bitcoinDAppHandler.notifyAccountsChanged()
    await solanaDAppHandler?.notifyAccountsChanged()
    await nearDAppHandler?.notifyAccountsChanged()
    await multichainSessionDAppHandler?.notifyAllSessionsChanged()
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

async function performKeyringRuntimesResetAfterCredentialChange(): Promise<void> {
  pendingRequestsManager.cancelAll()
  syncScheduler.abortSync()
  const [zcashResult, ...results] = await Promise.allSettled([
    backgroundZcashWalletRuntime.lock(),
    credentialSession.lock(),
    forwardKeyringRpcToOffscreen<boolean>('worker.recreate', {
      walletId: '__password_change__'
    })
  ])
  if (results.some(result => result.status === 'rejected')) {
    const offscreenAlive = await chrome.offscreen?.hasDocument?.().catch(() => true)
    if (offscreenAlive !== false) {
      throw new Error('Unable to confirm that all keyring Workers restarted after password change')
    }
  }
  if (zcashResult.status === 'rejected') throw zcashResult.reason
}

/**
 * Handle account switch event
 * Notifies all connected dApps about the account change
 */
async function handleAccountSwitched({
  refreshPortfolio = true
}: { refreshPortfolio?: boolean } = {}): Promise<void> {
  cancelAllKeystoneEvmSigning('Account changed. Review this action again.')
  await cancelAllLedgerSigning('Account changed. Review this action again.')
  try {
    const account = backgroundZcashWalletRuntime.getCurrentAccount()

    await Promise.allSettled([
      dappHandler.notifyAccountsChanged(
        account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')
          ? { transparent: account.addresses.transparent, shielded: account.addresses.shielded }
          : []
      ),
      notifyEvmAccountsChanged(),
      bitcoinDAppHandler.notifyAccountsChanged(),
      solanaDAppHandler?.notifyAccountsChanged(),
      nearDAppHandler?.notifyAccountsChanged(),
      multichainSessionDAppHandler?.notifyAllSessionsChanged()
    ])
    if (refreshPortfolio) {
      balanceStore.refreshActive(undefined, { automatic: true }).catch(error => {
        console.warn('[Portfolio] Account refresh failed:', error)
      })
    }
  } catch (error) {
    console.warn('[Background] Account switch notification error:', error)
    await dappHandler.notifyAccountsChanged([]).catch(() => {})
    await notifyEvmAccountsChanged().catch(() => {})
    await bitcoinDAppHandler.notifyAccountsChanged().catch(() => {})
    await solanaDAppHandler?.notifyAccountsChanged().catch(() => {})
    await nearDAppHandler?.notifyAccountsChanged().catch(() => {})
    await multichainSessionDAppHandler?.notifyAllSessionsChanged().catch(() => {})
  }
  await chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
  void multichainStartupReady.then(() => activityNotifications.refreshReceipts()).catch(() => {})
}

/**
 * Handle dApp disconnect request
 * Removes connection from storage and clears permissions
 */
async function handleDAppDisconnect(origin: string): Promise<boolean> {
  try {
    await cancelAllLedgerSigning('dApp authorization changed. Review this action again.')
    await accountContextTransition.runActiveOperation(() => dappHandler.revokePermission(origin))
    return true
  } catch (error: any) {
    console.warn('Disconnect error:', error)
    throw error
  }
}

function withZcashAccountOperation<T>(walletId: string, operation: () => Promise<T>): Promise<T> {
  return accountContextTransition.runActiveOperationWhenReady(
    whenReady => withTxSyncPause(walletId, whenReady),
    operation
  )
}

async function withSelectedZcashAccountOperation<T>(
  expectedWalletId: string | undefined,
  operation: (walletId: string, accountId: string) => Promise<T>
): Promise<T> {
  await rehydrateWalletStore()
  const { currentWalletId, currentAccountId, currentNetwork } = useWalletStore.getState()
  if (
    !currentWalletId ||
    !currentAccountId ||
    (expectedWalletId && expectedWalletId !== currentWalletId)
  ) {
    throw new Error('Active account changed. Review this action again.')
  }
  const accountKey = buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
  return withZcashAccountOperation(currentWalletId, async () => {
    await assertActiveBackgroundAccountScope(currentWalletId, currentAccountId, accountKey)
    return operation(currentWalletId, currentAccountId)
  })
}

async function ensureZcashAccountProvisioningSession(): Promise<void> {
  await rehydrateWalletStore()
  await backgroundZcashWalletRuntime.initialize()
  if (!(await credentialSession.hasUnlockSession())) {
    if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
    throw new Error('Wallet is locked. Please unlock and try again.')
  }
  if (
    backgroundZcashWalletRuntime.isLocked() &&
    !(await restoreBackgroundZcashRuntimeFromSession())
  ) {
    throw new Error('Wallet is locked. Please unlock and try again.')
  }
  if (backgroundZcashWalletRuntime.getSessionPassword() === null) {
    const password = await credentialSession.getProvisioningPassword()
    const unlocked = await backgroundZcashWalletRuntime.unlock(password, { skipFailCount: true })
    if (!unlocked.success) {
      throw new Error('Wallet credential session could not authorize account setup')
    }
  }
}

async function prepareNextZcashSoftwareAccount(walletId: string): Promise<{
  derivationIndex: number
  transparentAddress: string
}> {
  syncScheduler.pauseForTx()
  try {
    const idle = await syncScheduler.quiesceWalletForMutation(walletId)
    if (!idle) {
      throw new Error('Wallet sync did not stop before account inspection')
    }

    await ensureZcashAccountProvisioningSession()

    return backgroundZcashWalletRuntime.previewNextSoftwareAccount(walletId)
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

async function handleInspectNextZcashAccountHistory(walletId: string): Promise<{
  derivationIndex: number
  status: 'used' | 'unknown'
  birthdayHeight?: number
}> {
  const preview = await prepareNextZcashSoftwareAccount(walletId)
  const inspection = await inspectZcashTransparentAccountHistory({
    nodeRpcUrl: getNetworkConfig(DEFAULT_NETWORK).nodeRpcUrl,
    transparentAddress: preview.transparentAddress,
    network: DEFAULT_NETWORK
  })
  return {
    derivationIndex: preview.derivationIndex,
    status: inspection.status,
    ...(inspection.status === 'used' && inspection.birthdayHeight !== null
      ? { birthdayHeight: inspection.birthdayHeight }
      : {})
  }
}

async function handleAddWalletAccount(
  walletId: string,
  accountName?: string,
  options: {
    readonly birthdayHeight?: number
    readonly expectedDerivationIndex?: number
  } = {}
): Promise<{ accountId: string; credentialStatus: string }> {
  syncScheduler.pauseForTx()
  try {
    const idle = await syncScheduler.quiesceWalletForMutation(walletId)
    if (!idle) {
      throw new Error('Wallet sync did not stop before account setup')
    }

    await ensureZcashAccountProvisioningSession()

    const accountId = await backgroundZcashWalletRuntime.addNewAccountAuthoritatively(
      walletId,
      accountName,
      options
    )
    const password = backgroundZcashWalletRuntime.getSessionPassword()
    if (!password) throw new Error('Wallet provisioning requires an unlocked session')
    const credentials = await credentialLifecycle.synchronizeRetainedV1(password)
    await synchronizeCurrentSoftwareWalletNetworkMetadata()
    syncScheduler.onRequestSync()
    return { accountId, credentialStatus: credentials.status }
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

let zcashRecoveryScopeVersion = 0
useWalletStore.subscribe((state, previous) => {
  if (
    state.currentNetwork !== previous.currentNetwork ||
    state.currentWalletId !== previous.currentWalletId ||
    state.currentAccountId !== previous.currentAccountId
  )
    zcashRecoveryScopeVersion++
})

function createZcashRecoveryScope(walletId: string, accountId: string) {
  const network = backgroundZcashWalletRuntime.getNetwork()
  const scopeVersion = zcashRecoveryScopeVersion
  const accountKey = buildAccountKey(network, walletId, accountId)
  const isCurrent = () => {
    const state = useWalletStore.getState()
    return (
      !networkRestartRequired &&
      !walletLockCleanupPending &&
      zcashRecoveryScopeVersion === scopeVersion &&
      state.currentNetwork === network &&
      state.currentWalletId === walletId &&
      state.currentAccountId === accountId
    )
  }
  return {
    walletId,
    accountId,
    network,
    scopeVersion,
    isCurrent,
    assertCurrent: async () => {
      await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
      if (!(await credentialSession.hasUnlockSession()) || !isCurrent()) {
        throw new Error('Unlock this wallet to recover Zcash.')
      }
    }
  }
}

function captureAccountSwitchCompletion(walletId: string, accountId: string): () => void {
  const { isCurrent } = createZcashRecoveryScope(walletId, accountId)
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('Account switch was superseded. Please try again.')
  }
  assertCurrent()
  return assertCurrent
}

async function finishReimportedAccountSwitch(walletId: string, accountId: string): Promise<void> {
  const assertCurrent = captureAccountSwitchCompletion(walletId, accountId)
  await accountContextTransition.invalidateExcept({ walletId, accountId })
  assertCurrent()
  pendingRequestsManager.cancelExceptContext(walletId, accountId)
  syncScheduler.onAccountSwitched(walletId)
  await handleAccountSwitched()
  assertCurrent()
}

async function handleResyncZcashWallet(
  scope: ReturnType<typeof createZcashRecoveryScope>,
  birthdayHeight: number
): Promise<void> {
  await scope.assertCurrent()
  await ensureZcashAccountProvisioningSession()
  await scope.assertCurrent()
  await backgroundZcashWalletRuntime.resyncZcashWallet(
    scope.walletId,
    scope.accountId,
    birthdayHeight
  )
}

async function handleSwitchWalletAccount(walletId: string, accountId: string) {
  return withSyncPriority(async () => {
    await rehydrateWalletStore()
    const sameWallet = useWalletStore.getState().currentWalletId === walletId
    syncScheduler.abortSync(sameWallet ? walletId : undefined)
    const syncIdle = sameWallet
      ? await syncScheduler.waitForWalletSyncIdle(walletId, 30_000)
      : await syncScheduler.waitForActiveSyncIdle(30_000)
    if (!syncIdle) throw new Error('Wallet sync did not stop before account switch')

    await rehydrateWalletStore()
    await backgroundZcashWalletRuntime.initialize()
    if (!(await credentialSession.hasUnlockSession()) || walletLockCleanupPending) {
      if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
      throw new Error('Wallet is locked. Please unlock and try again.')
    }

    const wallet = useWalletStore.getState().getWallet(walletId)
    if (!wallet) {
      return accountContextTransition.runActiveOperation(async () => {
        const selection = await credentialLifecycle.selectActiveAccount(walletId, accountId)
        if (selection.status === 'storage-v2-inactive') throw new Error('Wallet not found')
        await synchronizeNativeActiveAccount(walletId, accountId)
        return { selectionStatus: selection.status, generationId: selection.generationId }
      })
    }
    const restoreFromSession = backgroundZcashWalletRuntime.getSessionPassword() === null
    // Restore the selected credential without requiring a Zcash binding for
    // the previous account. Hardware credentials have no software capsule.
    if (
      restoreFromSession &&
      !isZcashHardwareKeySource(wallet.keySource) &&
      !(await credentialSession.bindZcashCredential(walletId))
    ) {
      await backgroundZcashWalletRuntime.lock().catch(() => {})
      throw new Error('Wallet credential is not available in the active session')
    }
    const selection = await switchActiveAccountPersistently(walletId, accountId)
    const assertCurrent = captureAccountSwitchCompletion(walletId, accountId)
    pendingRequestsManager.cancelExceptContext(walletId, accountId)
    if (restoreFromSession) {
      if (!(await backgroundZcashWalletRuntime.restoreFromCredentialSession(walletId, accountId))) {
        throw new Error('Wallet credential session could not restore the selected account')
      }
    } else {
      await backgroundZcashWalletRuntime.ensureWalletCoreAccount(walletId, accountId)
    }
    assertCurrent()
    syncScheduler.onAccountSwitched(walletId)
    await handleAccountSwitched()
    assertCurrent()
    return { selectionStatus: selection.status, generationId: selection.generationId }
  })
}

async function synchronizeNativeActiveAccount(walletId: string, accountId: string): Promise<void> {
  useWalletStore.getState().clearCurrentAccount()
  backgroundZcashWalletRuntime.synchronizeActiveWalletFromStore()
  await flushWalletStore()
  syncScheduler.onZcashAccountUnavailable()
  pendingRequestsManager.cancelExceptContext(walletId, accountId)
  await Promise.allSettled([
    dappHandler.notifyAccountsChanged([]),
    notifyEvmAccountsChanged(),
    bitcoinDAppHandler.notifyAccountsChanged(),
    solanaDAppHandler?.notifyAccountsChanged(),
    nearDAppHandler?.notifyAccountsChanged(),
    multichainSessionDAppHandler?.notifyAllSessionsChanged(),
    balanceStore.refreshActive()
  ])
  await chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
}

async function handleImportPrivateKeyWallet(input: {
  readonly privateKey: string
  readonly chainFamily: 'eip155' | 'bip122' | 'solana' | 'near'
  readonly displayName: string
  readonly nearSelection?: unknown
}) {
  syncScheduler.pauseForTx()
  try {
    syncScheduler.abortSync()
    if (input.nearSelection !== undefined) {
      if (input.chainFamily !== 'near') {
        throw new Error('NEAR account selection requires a NEAR private key')
      }
      const imported = await importPrivateKeyNearAccounts({
        privateKey: input.privateKey,
        displayName: input.displayName,
        selection: nearSelectionFromMessage(input.nearSelection)
      })
      await synchronizeNativeActiveAccount(imported.primaryWalletId, imported.primaryAccountId)
      return { keyDomainId: imported.primaryWalletId, accountId: imported.primaryAccountId }
    }
    const result = await importPrivateKeyWallet(input)
    await synchronizeNativeActiveAccount(result.keyDomainId, result.accountId)
    return result
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

/**
 * Rehydrate state, unlock from the session if needed, restore the account into
 * the wallet core and return it ready for a transaction. Must run inside
 * withTxSyncPause so the account restore isn't blocked by an active sync.
 */
async function prepareWalletCoreForTx(walletId?: string, accountId?: string, siteBound = false) {
  await rehydrateWalletStore()
  const state = useWalletStore.getState()
  const targetWalletId = walletId || state.currentWalletId
  const targetAccountId = accountId || state.currentAccountId
  if (!targetWalletId) throw new Error('Wallet not initialized')
  if (!targetAccountId) throw new Error('Account not found')
  const selectedAccount = state.getAccount(targetWalletId, targetAccountId)
  if (
    !selectedAccount ||
    !isAccountNetworkEnabled(selectedAccount, state.currentNetwork, 'zcash')
  ) {
    throw new Error('Zcash is not enabled for this account')
  }
  if (siteBound) {
    await backgroundZcashWalletRuntime.prepareDAppAccount(targetWalletId, targetAccountId)
    return backgroundZcashWalletRuntime.getWalletCore(targetWalletId, targetAccountId)
  }
  await credentialLifecycle.assertActiveAccountSupportsChain(
    targetWalletId,
    targetAccountId,
    'zcash'
  )
  await backgroundZcashWalletRuntime.initialize()

  if (!(await credentialSession.hasUnlockSession())) {
    if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
    throw new Error('Wallet locked and no attested credential session is available')
  }
  const targetWallet = state.getWallet(targetWalletId)
  if (!targetWallet) throw new Error('Wallet not found')

  if (backgroundZcashWalletRuntime.getSessionPassword() === null) {
    if (
      !isZcashHardwareKeySource(targetWallet.keySource) &&
      !(await credentialSession.bindZcashCredential(targetWalletId))
    ) {
      await backgroundZcashWalletRuntime.lock().catch(() => {})
      throw new Error('Wallet locked and no attested credential session is available')
    }
    if (
      !(await backgroundZcashWalletRuntime.restoreFromCredentialSession(
        targetWalletId,
        targetAccountId || undefined
      ))
    ) {
      throw new Error('Wallet credential session could not restore the selected account')
    }
  } else if (
    backgroundZcashWalletRuntime.isLocked() &&
    !(await restoreBackgroundZcashRuntimeFromSession())
  ) {
    throw new Error('Wallet locked and no attested credential session is available')
  } else if (targetAccountId) {
    await backgroundZcashWalletRuntime.ensureWalletCoreAccount(targetWalletId, targetAccountId)
  }
  await backgroundZcashWalletRuntime.waitForAccountReady(30000)

  return backgroundZcashWalletRuntime.getWalletCore(targetWalletId, targetAccountId || undefined)
}

async function assertHardwareDAppBinding(
  request: NonNullable<Awaited<ReturnType<typeof readHardwareSignRequest>>>
): Promise<void> {
  if (walletLockCleanupPending) throw new Error('Wallet is locked')
  if (
    request.kind !== 'send' ||
    !request.origin ||
    !request.dappRequestId ||
    request.authorizationRevision === undefined
  ) {
    throw new Error('Invalid dApp hardware signing request.')
  }
  if (
    !(await dappHandler.isAuthorizedZcashAccountCurrent(
      request.origin,
      request.walletId,
      request.accountId,
      request.authorizationRevision
    ))
  ) {
    throw new Error('This site is no longer authorized. Review the request again.')
  }
}

async function assertCurrentZcashNetworkEnabled(): Promise<void> {
  await rehydrateWalletStore()
  const { currentWalletId, currentAccountId, currentNetwork } = useWalletStore.getState()
  const account =
    currentWalletId && currentAccountId
      ? useWalletStore.getState().getAccount(currentWalletId, currentAccountId)
      : null
  if (!account || !isAccountNetworkEnabled(account, currentNetwork, 'zcash')) {
    throw new Error('Zcash is not enabled for this account')
  }
  await credentialLifecycle.assertActiveAccountSupportsChain(
    currentWalletId!,
    currentAccountId!,
    'zcash'
  )
}

async function assertActiveBackgroundAccountScope(
  walletId: string,
  accountId: string,
  accountKey?: string
): Promise<void> {
  await credentialLifecycle.assertActiveAccountSupportsChain(walletId, accountId, 'zcash')
  await rehydrateWalletStore()
  const state = useWalletStore.getState()
  if (state.currentWalletId !== walletId || state.currentAccountId !== accountId) {
    throw new Error('Active account changed. Review this action again.')
  }
  if (
    accountKey !== undefined &&
    accountKey !== buildAccountKey(state.currentNetwork, walletId, accountId)
  ) {
    throw new Error('Transaction account scope does not match the active account')
  }
}

async function ensurePendingHardwareTransactionRecord(
  walletId: string,
  accountId: string,
  transactionId: unknown
): Promise<void> {
  if (typeof transactionId !== 'string' || !transactionId.trim()) {
    throw new Error('Missing transaction record')
  }
  const accountKey = buildAccountKey(useWalletStore.getState().currentNetwork, walletId, accountId)
  const transaction = (await loadTransactions(accountKey)).find(
    record => record.id === transactionId
  )
  if (!transaction || transaction.status !== 'pending' || transaction.txHash) {
    throw new Error('Transaction record is unavailable or already submitted')
  }
}

async function recordUncertainBroadcast(
  accountKey: string,
  transactionId: string,
  txHash: string,
  txHashes: string[] = [txHash]
): Promise<void> {
  await writeLocalActivity('legacy-zcash', accountKey, {
    kind: 'broadcast',
    id: transactionId,
    hash: txHash,
    hashes: txHashes
  })
}

/**
 * Build an unsigned PCZT for hardware signing in the background, using
 * the same sync-pause/account-restore coordination as software sends. The caller
 * persists the full PCZT in its trusted session binding and returns signer-only
 * data, so building during sync waits instead of failing with an uninitialized account.
 */
async function handleHardwarePcztBuild(
  params: {
    walletId: string
    accountId: string
    kind: HardwareSignKind
    to?: string
    amount?: string
    maxTransfer?: boolean
    memo?: string
    fundingSource?: 'shielded' | 'transparent'
    marginalFeeZats?: number
    feeQuoteId?: string
  },
  siteBound = false
): Promise<
  | {
      success: true
      full: string
      redacted: string
      feeZats: string
      amount?: string
      vendor: 'keystone' | 'ledger'
      ledgerPayload?: LedgerSigningPayload
      ledgerDisplayAddress?: string
      ledgerDeviceModel?: string
      ledgerSigningTransport?: 'usb' | 'bluetooth'
    }
  | { success: false; error: string }
> {
  const {
    walletId,
    accountId,
    kind,
    to,
    amount,
    maxTransfer,
    memo,
    fundingSource,
    marginalFeeZats,
    feeQuoteId
  } = params
  try {
    if (!siteBound) await assertActiveBackgroundAccountScope(walletId, accountId)
    const wallet = useWalletStore.getState().getWallet(walletId)
    const account = wallet?.accounts.find(item => item.id === accountId)
    if (!wallet || !account || !isZcashHardwareKeySource(wallet.keySource)) {
      throw new Error('Select an active hardware account')
    }
    const vendor = wallet.keySource
    const ledgerCredential =
      vendor === 'ledger' ? await readLedgerProvisioningCredential(walletId) : undefined
    if (vendor === 'keystone' && fundingSource === 'transparent') {
      throw new Error('Transparent funding is not supported by Keystone hardware wallets')
    }
    const built = await withTxSyncPause(walletId, async () => {
      const walletCore = await prepareWalletCoreForTx(walletId, accountId, siteBound)
      if (kind === 'shield' || fundingSource === 'transparent') {
        await prepareTransparentSpend(
          walletCore,
          kind === 'send' && !maxTransfer ? amount : undefined
        )
      }
      let effectiveAmount = amount
      if (maxTransfer) {
        if (kind !== 'send' || !to) throw new Error('Maximum transfer requires a recipient')
        const estimate = await walletCore.estimateMaxTransfer(
          to,
          memo,
          marginalFeeZats,
          fundingSource,
          undefined,
          feeQuoteId
        )
        effectiveAmount = formatBaseUnitDecimalAmount(estimate.maxAmountZats, ZEC_DECIMALS)
        if (!safeBig(effectiveAmount).gt(0)) {
          throw new Error('No spendable balance is available for this transaction')
        }
      }
      const pair =
        kind === 'shield'
          ? await walletCore.pcztShieldCreate(marginalFeeZats, feeQuoteId)
          : await walletCore.pcztCreate({
              to: to!,
              amount: effectiveAmount!,
              memo,
              fundingSource,
              marginalFeeZats,
              feeQuoteId,
              signer: vendor
            })
      const ledgerPayload =
        vendor === 'ledger'
          ? await walletCore.pcztLedgerPayload(pair.redacted, account.derivationIndex)
          : undefined
      // The signing review and transaction record require the quoted proposal fee.
      const feeEstimate = await (kind === 'shield'
        ? walletCore.estimateShieldFee(marginalFeeZats, feeQuoteId)
        : walletCore.estimateTransferFee(
            to!,
            effectiveAmount!,
            memo,
            marginalFeeZats,
            fundingSource,
            undefined,
            feeQuoteId
          ))
      if (!/^[1-9]\d*$/.test(feeEstimate.feeZats)) {
        throw new Error('Network fee estimate is unavailable. Review the transaction again.')
      }
      return { ...pair, feeZats: feeEstimate.feeZats, ledgerPayload, amount: effectiveAmount }
    })
    return {
      success: true,
      full: built.full,
      redacted: built.redacted,
      feeZats: built.feeZats,
      amount: built.amount,
      vendor,
      ...(ledgerCredential === undefined
        ? {}
        : {
            ledgerDeviceModel: ledgerCredential.deviceModel,
            ...(ledgerCredential.ledgerSigningTransport === undefined
              ? {}
              : { ledgerSigningTransport: ledgerCredential.ledgerSigningTransport })
          }),
      ...(built.ledgerDisplayAddress === undefined
        ? {}
        : { ledgerDisplayAddress: built.ledgerDisplayAddress }),
      ...(built.ledgerPayload === undefined ? {} : { ledgerPayload: built.ledgerPayload })
    }
  } catch (error: any) {
    const rawMessage = error?.message || 'Failed to build transaction'
    // Preserve SAPLING_UNSUPPORTED so the popup can show its dedicated guidance;
    // map other transient protocol errors to a friendly message.
    const userMessage = rawMessage.includes('SAPLING_UNSUPPORTED')
      ? rawMessage
      : getRetryableWalletRpcUserMessage(rawMessage)
    return { success: false, error: userMessage }
  }
}

const activeBackgroundZcashSends = new Set<string>()

/**
 * Handle Zcash on-chain transaction in background
 * Supports shield and shielded-pool sends, including Unshield transfers.
 * Executes WASM call and updates transaction status,
 * so the operation completes even if popup is closed.
 */
async function handleBackgroundZcashTx(params: {
  action: 'send' | 'shield'
  walletId: string
  accountId: string
  accountKey: string
  transactionId: string
  txType?: TransactionType
  sendParams?: SendTransactionParams
  marginalFeeZats?: number
  feeQuoteId?: string
  monitorParams?: {
    depositAddress: string
    tokenInSymbol: string
    tokenOutSymbol: string
    amountIn: string
    amountOut: string
    actionName: string
    originChain?: string
    destinationChain?: string
  }
  analytics?: ZcashOperationAnalyticsContext
}): Promise<void> {
  const {
    action,
    walletId,
    accountId,
    accountKey,
    transactionId,
    txType,
    sendParams,
    marginalFeeZats,
    feeQuoteId,
    monitorParams,
    analytics
  } = params
  const actionLabel = action === 'shield' ? 'Shield' : 'Send'
  const sendKey = action === 'send' ? JSON.stringify([accountKey, transactionId]) : undefined
  if (sendKey && activeBackgroundZcashSends.has(sendKey)) return
  if (sendKey) activeBackgroundZcashSends.add(sendKey)
  let onChainAmount = sendParams?.amount
  let broadcastTxHash: string | undefined
  let backgroundSendStarted = false
  let claimedNativeQuoteBinding: NativeZecIntentsSwapReview['quoteBinding'] | undefined
  let analyticsOperation: ZcashAnalyticsOperation | null = null
  logger.info(`Starting ${actionLabel} operation`, walletId, accountId)

  try {
    await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
    await withZcashAccountOperation(walletId, async () => {
      await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
      const approvedAccount = useWalletStore.getState().getAccount(walletId, accountId)
      if (!approvedAccount) throw new Error('Approved Zcash account is unavailable')
      const approvedAccountIndex = approvedAccount.derivationIndex
      const pendingRecord = (await loadTransactions(accountKey)).find(tx => tx.id === transactionId)
      if (!pendingRecord || pendingRecord.status !== 'pending' || pendingRecord.txHash) {
        throw new Error('Transaction record is unavailable or already submitted')
      }
      if (action === 'send') {
        const claim = await writeLocalActivity('legacy-zcash', accountKey, {
          kind: 'begin-background-send',
          id: transactionId
        })
        if (!claim.changed) return
        backgroundSendStarted = true
      }
      analyticsOperation = resolveZcashAnalyticsOperation(
        action === 'shield' ? 'shield' : pendingRecord.type === 'swap' ? 'swap' : 'send',
        pendingRecord.quoteBinding?.userAction
      )
      const walletCore = await prepareWalletCoreForTx(walletId, accountId)
      if (action === 'shield') {
        if (!walletId || !accountId) {
          throw new Error('No account available. Please select an account and try again.')
        }
        const transparentBalance = getShieldableTransparentBalance(
          await prepareTransparentSpend(walletCore)
        )
        if (!hasEnoughTransparentBalanceToShield(transparentBalance)) {
          throw new Error(MIN_SHIELDING_BALANCE_MESSAGE)
        }
        onChainAmount = transparentBalance
        await transactionRecorder.updateTransaction(accountKey, transactionId, {
          amount: transparentBalance
        })
      }

      const transparentSend = action === 'send' && sendParams?.fundingSource === 'transparent'
      const ordinaryTransparentSend =
        transparentSend && pendingRecord.type === 'send' && !pendingRecord.quoteBinding
      if (transparentSend && !ordinaryTransparentSend) {
        await prepareTransparentSpend(walletCore, sendParams.amount)
      }

      let nativeIntentsQuote: NativeZecIntentsSwapReview | null | undefined
      let txid: string
      let txHashes: string[]
      const transactionContext = { accountKey, transactionId }
      if (action === 'shield') {
        const shieldResult = await walletCore.shieldFunds(
          marginalFeeZats,
          approvedAccountIndex,
          transactionContext,
          feeQuoteId
        )
        txid = shieldResult.txid
        txHashes = [txid]
        broadcastTxHash = txid
        if (shieldResult.amount) {
          onChainAmount = shieldResult.amount
        }
      } else {
        nativeIntentsQuote =
          pendingRecord.quoteBinding?.provider === 'near-intents'
            ? await confidentialFundingCoordinator?.getNativeZecIntentsSwap(
                pendingRecord.quoteBinding.quoteHandle ?? ''
              )
            : null
        if (
          pendingRecord.quoteBinding?.provider === 'near-intents' &&
          (!nativeIntentsQuote || txType !== 'swap' || !confidentialFundingCoordinator)
        ) {
          throw new Error('Native ZEC Intents quote is unavailable')
        }
        const submissionDeadline = nativeIntentsQuote
          ? await confidentialFundingCoordinator!.claimNativeZecIntentsSpend({
              walletId,
              accountId,
              transactionId,
              binding: pendingRecord.quoteBinding!,
              to: sendParams!.to,
              amount: sendParams!.amount,
              fundingSource: sendParams!.fundingSource ?? 'shielded'
            })
          : await readRheaZcashTransferDeadline(
              pendingRecord.quoteBinding,
              sendParams!.to,
              sendParams!.amount,
              sendParams!.fundingSource
            )
        if (nativeIntentsQuote) {
          claimedNativeQuoteBinding = nativeIntentsQuote.quoteBinding
          await transactionRecorder.updateTransaction(accountKey, transactionId, {
            depositAddress: nativeIntentsQuote.depositAddress
          })
        }
        const transferResult = await walletCore.sendTransaction(
          { ...sendParams!, marginalFeeZats, feeQuoteId },
          submissionDeadline,
          approvedAccountIndex,
          transactionContext,
          ordinaryTransparentSend ? {} : undefined
        )
        const successfulTransfer = requireSuccessfulTransfer(transferResult)
        txid = successfulTransfer.txHash
        txHashes = successfulTransfer.txHashes
        broadcastTxHash = txid
      }
      logger.info(`${actionLabel} broadcast completed`, walletId, accountId)

      const expiryHeight = await computeExpiryHeight(() =>
        withTimeout(walletCore.getLatestBlock(), 3_000, 'Transaction expiry height')
      )
      const isCrossChain = isIntentsSettledTransaction(txType)
      const isOnChainTx = action === 'send' || action === 'shield' || txType === 'supply'

      // Once a txid exists the tx is broadcast and irreversible; no bookkeeping
      // error below may downgrade it to "failed". The tx stays pending and its
      // monitor (or a later sync) finalizes it.
      try {
        if (action === 'shield' && onChainAmount) {
          await transactionRecorder.updateTransaction(accountKey, transactionId, {
            amount: onChainAmount
          })
        }
        await writeLocalActivity('legacy-zcash', accountKey, {
          kind: 'broadcast',
          id: transactionId,
          hash: txid,
          hashes: txHashes,
          expiryHeight
        })
      } catch {
        logger.warn(`${actionLabel} post-broadcast record update deferred`, walletId, accountId)
      }

      try {
        if (isOnChainTx) {
          await zcashTxMonitor.addTransaction({
            txHash: txid,
            accountKey,
            walletId,
            accountId,
            transactionId,
            amount: onChainAmount,
            type: isCrossChain ? txType : (txType ?? action),
            expiryHeight
          })
        }
      } catch {
        logger.warn(`${actionLabel} post-broadcast monitoring deferred`, walletId, accountId)
      }

      try {
        const effectiveMonitorParams = nativeIntentsQuote
          ? {
              depositAddress: nativeIntentsQuote.depositAddress,
              tokenInSymbol: 'ZEC',
              tokenOutSymbol: formatSwapReceiveSymbol({
                symbol: nativeIntentsQuote.destinationSymbol,
                blockchain: nativeIntentsQuote.destinationBlockchain,
                assetId:
                  nativeIntentsQuote.destination.protocolAssetId ||
                  nativeIntentsQuote.destination.assetId
              }),
              amountIn: nativeIntentsQuote.amountZec,
              amountOut: safeBig(nativeIntentsQuote.expectedOutputRaw)
                .div(safeBig(10).pow(nativeIntentsQuote.destinationDecimals))
                .toString(),
              actionName: 'Swap',
              originChain: 'zcash',
              destinationChain: nativeIntentsQuote.destinationBlockchain
            }
          : monitorParams
        if (isCrossChain && effectiveMonitorParams) {
          await transactionMonitor.addTransaction({
            depositAddress: effectiveMonitorParams.depositAddress,
            tokenInSymbol: effectiveMonitorParams.tokenInSymbol,
            tokenOutSymbol: effectiveMonitorParams.tokenOutSymbol,
            amountIn: effectiveMonitorParams.amountIn,
            amountOut: effectiveMonitorParams.amountOut,
            actionName: effectiveMonitorParams.actionName,
            accountKey,
            walletId,
            accountId,
            transactionId,
            originChain: effectiveMonitorParams.originChain,
            destinationChain: effectiveMonitorParams.destinationChain
          })
        }
      } catch {
        logger.warn(`${actionLabel} post-broadcast relay monitoring deferred`, walletId, accountId)
      }

      if (
        txType === 'swap' &&
        rheaSwapTransactionMonitor &&
        pendingRecord.quoteBinding?.provider === 'rhea-cross-chain-dex'
      ) {
        void chrome.alarms
          .create(RHEA_SWAP_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
          .catch(() => {})
      }

      if (analytics && analyticsOperation) {
        const event = projectZcashOperationEvent(
          analyticsOperation,
          'broadcast',
          analytics,
          `zcash:${accountKey}:${transactionId}:broadcast`,
          zcashOperationCollector(
            analyticsOperation,
            sendParams?.fundingSource ?? analytics.fundingSource,
            onChainAmount,
            sendParams?.to
          )
        )
        trackEvent(event.name, event.options)
      }

      chrome.runtime
        .sendMessage({ type: 'ZCASH_TX_COMPLETED', accountKey, transactionId, txHash: txid })
        .catch(() => {})

      const statusMessage: TransactionStatusUpdatedMessage = {
        type: 'TRANSACTION_STATUS_UPDATED',
        accountKey,
        transactionId,
        status: 'pending'
      }
      chrome.runtime.sendMessage(statusMessage).catch(() => {})
    })

    if (walletId && accountId && (action === 'shield' || backgroundSendStarted)) {
      void refreshAfterOnChainBroadcast(walletId).catch(error => {
        logger.warn('Post-send balance refresh failed', walletId, accountId)
        console.error('[Background] refreshAfterOnChainBroadcast failed:', error)
      })
    }
  } catch (error: any) {
    if (isTransactionSubmissionUnknown(error)) {
      await recordUncertainBroadcast(accountKey, transactionId, error.txId, error.txIds).catch(() =>
        logger.error(
          `${actionLabel} uncertain broadcast could not be recorded`,
          walletId,
          accountId
        )
      )
      chrome.runtime
        .sendMessage({
          type: 'ZCASH_TX_COMPLETED',
          accountKey,
          transactionId,
          error: TRANSACTION_PENDING_MESSAGE,
          completionPending: true
        })
        .catch(() => {})
      return
    }
    if (!broadcastTxHash) {
      const recorded = await loadTransactions(accountKey)
        .then(records => records.find(record => record.id === transactionId))
        .catch(() => undefined)
      broadcastTxHash = recorded?.txHash || undefined
    }
    if (broadcastTxHash) {
      chrome.runtime
        .sendMessage({
          type: 'ZCASH_TX_COMPLETED',
          accountKey,
          transactionId,
          txHash: broadcastTxHash
        })
        .catch(() => {})
      return
    }
    const rejectedBeforeBroadcast = backgroundSendStarted && isZcashPreBroadcastError(error)
    if (rejectedBeforeBroadcast) {
      const discarded = await transactionRecorder
        .discardUnsubmittedSend(accountKey, transactionId)
        .catch(() => false)
      if (discarded) {
        if (claimedNativeQuoteBinding?.recipientType === 'CONFIDENTIAL_INTENTS') {
          await markNativeZecIntentsSwapTerminal(
            claimedNativeQuoteBinding,
            transactionId,
            'FAILED'
          ).catch(() => {
            logger.warn(
              'Failed to finalize unsubmitted native ZEC Intents quote',
              walletId,
              accountId
            )
          })
        }
        const completion: ZcashTxCompletedMessage = {
          type: 'ZCASH_TX_COMPLETED',
          accountKey,
          transactionId,
          error: error.message,
          errorCode: error.code
        }
        void chrome.runtime.sendMessage(completion).catch(() => {})
        return
      }
    }
    if (error instanceof TimeoutError || rejectedBeforeBroadcast) {
      chrome.runtime
        .sendMessage({
          type: 'ZCASH_TX_COMPLETED',
          accountKey,
          transactionId,
          error: TRANSACTION_PENDING_MESSAGE,
          completionPending: true
        })
        .catch(() => {})
      return
    }
    logger.error(`${actionLabel} failed:`, walletId, accountId)

    const rawMessage = error?.message || `${actionLabel} failed`
    const userMessage = getRetryableWalletRpcUserMessage(rawMessage)

    if (analytics && analyticsOperation) {
      const event = projectZcashOperationEvent(
        analyticsOperation,
        'failed',
        analytics,
        `zcash:${accountKey}:${transactionId}:failed`
      )
      trackEvent(event.name, event.options)
    }

    try {
      const txs = await loadTransactions(accountKey)
      const tx = txs.find(t => t.id === transactionId)
      if (tx) {
        await transactionRecorder.updateTransaction(
          accountKey,
          transactionId,
          { status: 'failed', notified: true },
          { onlyIfUnsubmitted: action === 'send' && !backgroundSendStarted }
        )
      }
    } catch (e) {
      logger.error(`Failed to update ${actionLabel} transaction status:`, walletId, accountId)
    }

    chrome.runtime
      .sendMessage({
        type: 'ZCASH_TX_COMPLETED',
        accountKey,
        transactionId,
        error: userMessage
      })
      .catch(() => {})
  } finally {
    if (sendKey) activeBackgroundZcashSends.delete(sendKey)
  }
}
