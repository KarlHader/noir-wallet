import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { parseAssetId } from '@/core/chains/registry'
import {
  applyTokenDisplayPolicy,
  PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS,
  type PortfolioReadModel,
  type TokenDisplayPolicy
} from '@/core/portfolio'
import {
  BitcoinDiscoveryReadError,
  BitcoinPortfolioCoordinatorError
} from '@/infrastructure/chains/bitcoin'
import {
  deleteIndexedDbPortfolioCache,
  IndexedDbPortfolioCacheRepository
} from '@/infrastructure/persistence/repositories'
import { subscribeTransactionPortfolioInvalidations } from '@/infrastructure/persistence/repositories/transaction-portfolio-invalidation'
import { PortfolioCoordinatorError } from '@/infrastructure/portfolio'
import type { BackgroundPortfolioService } from '@/infrastructure/portfolio/background-portfolio-service'
import { DedupPromise, withTimeout } from '@/lib/async-utils'
import { logger } from '@/lib/logger'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import { BitcoinAddressBalancesCoordinator } from '@/background/bitcoin-address-balances'
import { VisibleRecovery } from '@/store/visible-recovery'
import { needsPortfolioBalanceRecovery } from '@/core/portfolio/recovery'
import { refreshConfidentialBalanceSource } from '@/store/balance/confidential-source'
import type { ConfidentialFundingCoordinator } from '@/background/confidential-funding-coordinator'
import { mapEvmWalletRuntimeError } from '@/background/evm-wallet-runtime-error'
import { createBackgroundPortfolioCoordinator } from '@/background/portfolio'

const BALANCE_PORT = 'noir:balances'
const BALANCE_ALARM = 'noir:balances:refresh'
const CONFIDENTIAL_RECOVERY_DELAY_MS = 30_000

type ConfidentialDemand = Readonly<{ walletId: string; accountId: string; authorize: boolean }>
type BalanceDemand = Readonly<{ visible: boolean; confidential: ConfidentialDemand | null }>

function parseBalanceDemand(value: unknown): BalanceDemand | null {
  if (typeof value === 'boolean') return { visible: value, confidential: null }
  if (
    !value ||
    typeof value !== 'object' ||
    !('visible' in value) ||
    typeof value.visible !== 'boolean'
  )
    return null
  const confidential = 'confidential' in value ? value.confidential : null
  if (
    confidential &&
    typeof confidential === 'object' &&
    'walletId' in confidential &&
    typeof confidential.walletId === 'string' &&
    'accountId' in confidential &&
    typeof confidential.accountId === 'string' &&
    'authorize' in confidential &&
    typeof confidential.authorize === 'boolean'
  ) {
    return {
      visible: value.visible,
      confidential: {
        walletId: confidential.walletId,
        accountId: confidential.accountId,
        authorize: confidential.authorize
      }
    }
  }
  return { visible: value.visible, confidential: null }
}

type BalanceScope = PortfolioReadModel['scope']
type PortfolioConfiguration = Parameters<typeof createBackgroundPortfolioCoordinator>

interface BalanceStoreOptions {
  readonly bitcoinAddressBalancesEnabled: boolean
  readonly ready: () => Promise<unknown>
  readonly hasUnlockSession: () => Promise<boolean>
  readonly readConfidentialSource: () => ConfidentialFundingCoordinator | null
  readonly readTokenDisplayPolicy: () => Promise<TokenDisplayPolicy>
  readonly readAssetInventory: (model: PortfolioReadModel | null) => {
    readonly userAssets: readonly unknown[]
    readonly detectedAssets: readonly unknown[]
    readonly protocolAssets: readonly unknown[]
  }
  readonly discoverTokens: (scope: BalanceScope, force: boolean) => Promise<void>
  readonly observe: (model: PortfolioReadModel) => void
}

export class BalanceStore {
  private coordinator: BackgroundPortfolioService | null = null
  private readonly bitcoin = new BitcoinAddressBalancesCoordinator()
  private readonly bitcoinReads = new Map<string, ReturnType<typeof this.bitcoin.readActive>>()
  private readonly ports = new Map<chrome.runtime.Port, BalanceDemand>()
  private readonly visibleRefresh = new DedupPromise<boolean>()
  private readonly portfolioRecovery = new VisibleRecovery(() => this.refreshVisiblePortfolio())
  private readonly confidentialRecovery = new VisibleRecovery(
    () => this.refreshVisibleConfidential(),
    () => CONFIDENTIAL_RECOVERY_DELAY_MS
  )
  private alarmQueue: Promise<unknown> = Promise.resolve()

  static clearCache(): Promise<void> {
    return deleteIndexedDbPortfolioCache()
  }

  static async clearAccountCache(scope: BalanceScope): Promise<void> {
    await new IndexedDbPortfolioCacheRepository().deleteByAccountScope(scope)
  }

  constructor(private readonly options: BalanceStoreOptions) {
    subscribeTransactionPortfolioInvalidations(async ({ scope, chainIds }) => {
      const coordinator = this.coordinator
      if (!coordinator) return
      try {
        await coordinator.invalidate(scope, chainIds, { refresh: false })
        if (scope.network !== DEFAULT_NETWORK || !(await coordinator.isActiveAccount(scope))) return
        void coordinator.refreshActive(chainIds, { automatic: true }).catch(error => {
          logger.warn('Portfolio transaction refresh failed', undefined, undefined, error)
        })
      } catch (error) {
        logger.warn('Portfolio transaction invalidation failed', undefined, undefined, error)
      }
    })
  }

  configure(
    networks: PortfolioConfiguration[0],
    customNetworks: PortfolioConfiguration[1],
    userAssets: PortfolioConfiguration[2],
    protocolAssets: PortfolioConfiguration[3],
    settings: PortfolioConfiguration[4],
    nearPortfolioOptions?: PortfolioConfiguration[5]
  ): void {
    this.portfolioRecovery.reset()
    this.confidentialRecovery.reset()
    this.coordinator?.dispose()
    this.coordinator = createBackgroundPortfolioCoordinator(
      networks,
      customNetworks,
      userAssets,
      protocolAssets,
      settings,
      nearPortfolioOptions,
      async (model, refresh) => {
        try {
          return (
            (await this.options.readConfidentialSource()?.enrichPortfolio(model, refresh)) ?? model
          )
        } catch (error) {
          logger.warn('Confidential balance projection failed', undefined, undefined, error)
          return model
        }
      }
    )
    if (this.hasVisibleConsumer()) {
      this.portfolioRecovery.schedule()
      this.updateConfidentialRecovery()
    }
  }

  readCachedActive(): Promise<PortfolioReadModel | null> {
    return this.coordinator?.readCachedActive() ?? Promise.resolve(null)
  }

  refreshActive(...args: Parameters<BackgroundPortfolioService['refreshActive']>) {
    return this.coordinator?.refreshActive(...args) ?? Promise.resolve(null)
  }

  invalidate(...args: Parameters<BackgroundPortfolioService['invalidate']>) {
    return this.coordinator?.invalidate(...args) ?? Promise.resolve()
  }

  isActiveAccount(
    scope: Parameters<BackgroundPortfolioService['isActiveAccount']>[0]
  ): Promise<boolean> {
    return this.coordinator?.isActiveAccount(scope) ?? Promise.resolve(false)
  }

  async setBitcoinAddressType(input: Parameters<typeof this.bitcoin.setActive>[0]) {
    const result = await this.bitcoin.setActive(input)
    this.bitcoinReads.delete(JSON.stringify([input.walletId, input.accountId]))
    return result
  }

  readBitcoinAddressBalances() {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    const key = JSON.stringify([currentWalletId, currentAccountId])
    const pending = this.bitcoinReads.get(key)
    if (pending) return pending
    const read = this.bitcoin.readActive().finally(() => {
      if (this.bitcoinReads.get(key) === read) this.bitcoinReads.delete(key)
    })
    this.bitcoinReads.set(key, read)
    return read
  }

  attach(port: chrome.runtime.Port): boolean {
    if (port.name !== BALANCE_PORT) return false
    if (
      !port.sender ||
      getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
    ) {
      port.disconnect()
      return true
    }
    this.ports.set(port, { visible: false, confidential: null })
    port.onDisconnect.addListener(() => {
      const wasVisible = this.ports.get(port)
      this.ports.delete(port)
      if (wasVisible?.visible) this.onVisibilityChanged()
    })
    port.onMessage.addListener((message: unknown) => {
      const demand = parseBalanceDemand(message)
      if (!demand || !this.ports.has(port)) return
      const wasVisible = this.hasVisibleConsumer()
      this.ports.set(port, demand)
      if (demand.visible && !wasVisible) this.refreshVisible()
      this.onVisibilityChanged()
    })
    return true
  }

  onAlarm(name: string): boolean {
    if (name !== BALANCE_ALARM) return false
    if (this.hasVisibleConsumer()) {
      this.refreshVisible()
      this.updateConfidentialRecovery()
    }
    this.updateAlarm()
    return true
  }

  route(
    message: Readonly<Record<string, unknown>>,
    sendResponse: (response: unknown) => void
  ): boolean {
    if (message.type === 'GET_BITCOIN_ADDRESS_BALANCES') {
      if (!this.options.bitcoinAddressBalancesEnabled) {
        sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
        return true
      }
      void this.readBitcoinAddressBalances()
        .then(result => sendResponse({ result }))
        .catch(error => {
          logger.warn(
            `Bitcoin address balances unavailable: ${error instanceof Error ? error.name : 'UnknownError'}`
          )
          sendResponse({ error: 'Bitcoin address balances unavailable' })
        })
      return true
    }
    if (message.type !== 'GET_PORTFOLIO') return false
    const coordinator = this.coordinator
    if (!coordinator) {
      sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
      return true
    }
    void this.readRequest(coordinator, message)
      .then(sendResponse)
      .catch(error => sendResponse(this.mapRequestError(error)))
    return true
  }

  private hasVisibleConsumer(): boolean {
    return [...this.ports.values()].some(demand => demand.visible)
  }

  private onVisibilityChanged(): void {
    if (!this.hasVisibleConsumer()) this.portfolioRecovery.reset()
    this.updateConfidentialRecovery()
    this.updateAlarm()
  }

  private getConfidentialDemand() {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    const demands = [...this.ports.values()].flatMap(({ visible, confidential }) =>
      visible &&
      confidential &&
      confidential.walletId === currentWalletId &&
      confidential.accountId === currentAccountId
        ? [confidential]
        : []
    )
    return demands.find(demand => demand.authorize) ?? demands[0]
  }

  private updateConfidentialRecovery(): void {
    if (this.getConfidentialDemand()) this.confidentialRecovery.schedule()
    else this.confidentialRecovery.reset()
  }

  private updateAlarm(): void {
    this.alarmQueue = this.alarmQueue
      .then(async () => {
        if (!this.hasVisibleConsumer()) await chrome.alarms.clear(BALANCE_ALARM)
        else if (!(await chrome.alarms.get(BALANCE_ALARM)))
          await chrome.alarms.create(BALANCE_ALARM, {
            when: Date.now() + PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS
          })
      })
      .catch(() => {})
  }

  private refreshVisible(): void {
    void this.refreshVisiblePortfolio()
      .then(needsRecovery => {
        if (needsRecovery && this.hasVisibleConsumer()) this.portfolioRecovery.schedule()
      })
      .catch(() => {})
  }

  private refreshVisiblePortfolio(): Promise<boolean> {
    return this.visibleRefresh.run(async () => {
      await this.options.ready()
      const coordinator = this.coordinator
      if (
        !coordinator ||
        !this.hasVisibleConsumer() ||
        !(await this.options.hasUnlockSession()) ||
        coordinator !== this.coordinator
      )
        return false
      try {
        const model = await coordinator.refreshActive(undefined, { automatic: true })
        return (
          coordinator === this.coordinator &&
          this.hasVisibleConsumer() &&
          needsPortfolioBalanceRecovery(model, 'ready')
        )
      } catch {
        return coordinator === this.coordinator && this.hasVisibleConsumer()
      }
    })
  }

  private async refreshVisibleConfidential(): Promise<boolean> {
    const demand = this.getConfidentialDemand()
    if (!demand || !this.coordinator) return false
    const coordinator = this.coordinator
    const scope = {
      network: DEFAULT_NETWORK,
      keyDomainId: demand.walletId,
      accountId: demand.accountId
    }
    const isCurrent = async () => {
      const current = this.getConfidentialDemand()
      return (
        coordinator === this.coordinator &&
        current?.walletId === demand.walletId &&
        current.accountId === demand.accountId &&
        current.authorize === demand.authorize &&
        (await coordinator.isActiveAccount(scope)) &&
        (await this.options.hasUnlockSession())
      )
    }
    if (!(await isCurrent())) return false
    const model = await coordinator.readCachedActive().catch(() => null)
    if (model?.confidential?.status === 'ready' && model.confidential.freshness === 'fresh')
      return false
    const source = this.options.readConfidentialSource()
    if (!source || !(await isCurrent())) return false
    try {
      await refreshConfidentialBalanceSource(
        { coordinator: source, isCurrentBalanceScope: isCurrent },
        {
          scope,
          authorize: demand.authorize,
          automatic: true
        }
      )
      return false
    } catch (error) {
      return (
        (await isCurrent()) &&
        error instanceof Error &&
        'balanceErrorCode' in error &&
        error.balanceErrorCode === 'balance_unavailable'
      )
    }
  }

  private async readRequest(
    coordinator: BackgroundPortfolioService,
    message: Readonly<Record<string, unknown>>
  ) {
    let current = coordinator
    const scope =
      typeof message.expectedWalletId === 'string' && typeof message.expectedAccountId === 'string'
        ? { keyDomainId: message.expectedWalletId, accountId: message.expectedAccountId }
        : null
    const matches = async () =>
      current === this.coordinator &&
      (scope
        ? current.isActiveAccount(scope)
        : message.expectedWalletId === undefined && message.expectedAccountId === undefined)
    if (!(await matches())) throw new Error('Portfolio Account changed')

    const channel = message.channel
    const refresh = message.action === 'refresh'
    const chainIds = Array.isArray(message.chainIds)
      ? (message.chainIds as readonly string[])
      : undefined
    const refreshAll = refresh && channel === undefined && !chainIds
    const waitForDiscovery = refreshAll && message.waitForTokenDiscovery === true && scope !== null
    let model: PortfolioReadModel | null
    if (channel === 'confidential') {
      const source = this.options.readConfidentialSource()
      if (
        !refresh ||
        !scope ||
        !source ||
        !(await this.options.hasUnlockSession()) ||
        !(await matches())
      ) {
        throw Object.assign(new Error('Shield balance unavailable'), {
          balanceErrorCode: 'account_unavailable'
        })
      }
      await refreshConfidentialBalanceSource(
        {
          coordinator: source,
          isCurrentBalanceScope: async () =>
            source === this.options.readConfidentialSource() &&
            (await this.options.hasUnlockSession()) &&
            (await matches())
        },
        {
          scope: { network: DEFAULT_NETWORK, ...scope },
          authorize: message.authorize === true,
          automatic: message.automatic === true
        }
      )
      model = await coordinator.readCachedActive()
    } else {
      model = refresh
        ? await coordinator.refreshActive(chainIds, {
            automatic: message.automatic === true,
            refreshConfidential: message.refreshConfidential !== false
          })
        : await coordinator.readCachedActive()
    }
    if (!(await matches())) throw new Error('Portfolio Account changed')

    if (waitForDiscovery && model?.chains.some(chain => chain.chain.family === 'evm')) {
      await withTimeout(
        this.options.discoverTokens(model.scope, message.forceDiscovery === true),
        DEFAULT_REQUEST_TIMEOUT_MS,
        'Initial token discovery'
      ).catch(() => {})
      const next = this.coordinator
      if (!next || !(await next.isActiveAccount(model.scope)))
        throw new Error('Portfolio Account changed')
      const discovered = await next.readCachedActive().catch(() => null)
      if (next !== current && !discovered) throw new Error('Portfolio runtime changed')
      current = next
      model = discovered ?? model
    }

    const policy = await this.options.readTokenDisplayPolicy()
    const detailAssetId =
      scope && typeof message.detailAssetId === 'string'
        ? parseAssetId(message.detailAssetId).id
        : undefined
    if (
      !(await matches()) ||
      (scope &&
        model &&
        (model.scope.keyDomainId !== scope.keyDomainId ||
          model.scope.accountId !== scope.accountId))
    ) {
      throw new Error('Portfolio Account changed')
    }
    if (refresh && model && channel === undefined) this.options.observe(model)
    if (refreshAll && model && !waitForDiscovery)
      void this.options.discoverTokens(model.scope, message.forceDiscovery === true).catch(() => {})
    return {
      result: {
        model: model ? applyTokenDisplayPolicy(model, policy, detailAssetId) : null,
        ...this.options.readAssetInventory(model)
      }
    }
  }

  private mapRequestError(error: unknown) {
    if (error instanceof Error && 'balanceErrorCode' in error) {
      return { error: error.message, balanceErrorCode: error.balanceErrorCode }
    }
    const bitcoin =
      error instanceof PortfolioCoordinatorError &&
      error.cause instanceof BitcoinPortfolioCoordinatorError
        ? error.cause
        : null
    console.warn(
      '[Portfolio] Request failed at stage:',
      error instanceof PortfolioCoordinatorError ? error.stage : 'unknown',
      'Bitcoin stage:',
      bitcoin?.stage ?? 'unknown',
      'Discovery stage:',
      bitcoin?.cause instanceof BitcoinDiscoveryReadError ? bitcoin.cause.stage : 'unknown'
    )
    return { error: mapEvmWalletRuntimeError(error) }
  }
}
