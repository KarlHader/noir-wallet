import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import { getEvmNetworkConfig, type EvmNetworkConfig } from '@/config/networks'
import { readWalletMetadata } from '@/lib/wallet-metadata-storage'
import { decodePersistedWalletSettings, SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import {
  DAPP_EXECUTION_MODE_STORAGE_KEY,
  DAppExecutionModeCoordinator,
  DAppExecutionModeRequestGate,
  type DAppExecutionModeRepository,
  type DAppExecutionModeScope,
  type PersistedDAppExecutionModes
} from '@/core/dapp/dapp-execution-mode'
import { loadActiveEvmPortfolioContext } from '@/infrastructure/chains/evm'
import {
  IndexedDbPortfolioCacheRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'

export class ChromeDAppExecutionModeRepository implements DAppExecutionModeRepository {
  async read(): Promise<unknown> {
    const stored = await chrome.storage.local.get(DAPP_EXECUTION_MODE_STORAGE_KEY)
    return stored[DAPP_EXECUTION_MODE_STORAGE_KEY]
  }

  async write(value: PersistedDAppExecutionModes): Promise<void> {
    await chrome.storage.local.set({ [DAPP_EXECUTION_MODE_STORAGE_KEY]: value })
  }

  async clear(): Promise<void> {
    await chrome.storage.local.remove(DAPP_EXECUTION_MODE_STORAGE_KEY)
  }
}

const storageRepository = new IndexedDbStorageV2Repository()
const portfolioCache = new IndexedDbPortfolioCacheRepository()

export const dappExecutionModeCoordinator = new DAppExecutionModeCoordinator(
  new ChromeDAppExecutionModeRepository(),
  {
    isAvailable: async scope => {
      if (scope.network !== DEFAULT_NETWORK) return false
      const context = await loadActiveEvmPortfolioContext(
        storageRepository,
        getEvmNetworkConfig(DEFAULT_NETWORK).chainId
      )
      return (
        context !== null &&
        supportsEvmPrivateExecution(context.keyDomainSource) &&
        context.chainAccount.scope.keyDomainId === scope.keyDomainId &&
        context.chainAccount.scope.accountId === scope.accountId
      )
    }
  }
)

export const dappExecutionModeRequestGate = new DAppExecutionModeRequestGate()

export async function readAccountIncognitoSetup(
  scope: DAppExecutionModeScope,
  networks: readonly EvmNetworkConfig[]
): Promise<boolean> {
  if (scope.network !== DEFAULT_NETWORK) return false
  if (await dappExecutionModeCoordinator.readPrivateSetup(scope)) return true

  const metadata = await readWalletMetadata()
  const account = metadata?.state.wallets
    .find(wallet => wallet.id === scope.keyDomainId)
    ?.accounts.find(account => account.id === scope.accountId)
  if (account?.requiresExplicitIncognitoSetup === true) return false

  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  const remembered = decodePersistedWalletSettings(
    stored[SETTINGS_STORAGE_KEY]
  )?.incognitoCardScopes
  const key = JSON.stringify([scope.network, scope.keyDomainId, scope.accountId])
  if (
    remembered &&
    typeof remembered === 'object' &&
    Object.getOwnPropertyDescriptor(remembered, key)?.value === true
  ) {
    return true
  }

  const pointer = await storageRepository.getActivePointer()
  if (!pointer) return false
  const snapshot = await storageRepository.getSnapshot(pointer.generationId)
  if (
    snapshot?.manifest.status !== 'verified' ||
    snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
  ) {
    return false
  }

  const keyDomain = snapshot.keyDomains.find(item => item.id === scope.keyDomainId)
  if (!keyDomain || !supportsEvmPrivateExecution(keyDomain.source)) return false

  const chainIds = new Set<string>(networks.map(network => network.chainId))
  const accounts = snapshot.chainAccounts.filter(
    account =>
      account.scope.keyDomainId === scope.keyDomainId &&
      account.scope.accountId === scope.accountId &&
      chainIds.has(account.scope.chainId)
  )
  const records = await Promise.all(
    accounts.map(account => portfolioCache.getForActiveChainAccount(pointer.generationId, account))
  )
  return records.some(record =>
    record?.source.balances.some(
      balance => BigInt(balance.privateOnchainRaw ?? balance.privateRaw ?? '0') > 0n
    )
  )
}
