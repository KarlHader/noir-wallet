import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { isAccountNetworkEnabled } from '../../../src/core/wallet/account-network-selection.ts'
import { waitForSharedPromise } from '../../../src/lib/async-utils.ts'
import { isRecoverableSyncJournal } from '../../../src/lib/indexed-db-quarantine.ts'

const require = createRequire(import.meta.url)
const typescript = require('typescript')

const { outputText } = typescript.transpileModule(
  readFileSync(new URL('../../../src/background/sync-scheduler.ts', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022
    }
  }
)

function loadScheduler(dependencies) {
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(
    specifier =>
      specifier === '@/lib/async-utils'
        ? { waitForSharedPromise }
        : (dependencies[specifier] ?? {}),
    module,
    module.exports
  )
  return new module.exports.SyncScheduler()
}

function createSchedulerHarness({ storedSyncState } = {}) {
  let quarantine = null
  let hasSession = true
  let initializationCount = 0
  const syncStates = []
  const messages = []
  const runtime = {
    getNetwork: () => 'mainnet',
    getWalletScannedHeight: () => 20,
    canRecoverSyncJournal: isRecoverableSyncJournal,
    hasTransactionHistoryRefreshFailure: () => false,
    isWalletSyncing: () => false,
    finishSyncPreflight: () => {},
    initialize: async () => {
      initializationCount++
    },
    isLocked: () => true
  }
  const wallet = { id: 'wallet-a', accounts: [{ id: 'account-a' }] }
  const dependencies = {
    './zcash-wallet-runtime': { backgroundZcashWalletRuntime: runtime },
    '@/lib/logger': { logger: { warn: () => {} } },
    '@/lib/indexed-db': {
      getWalletPersistenceQuarantine: async () => quarantine,
      hasWalletDb: async () => false
    },
    '@/store/wallet-store': {
      prepareWalletStoreForUse: async () => {},
      useWalletStore: {
        getState: () => ({
          currentWalletId: 'wallet-a',
          currentAccountId: 'account-a',
          currentNetwork: 'mainnet',
          getWallet: id => (id === wallet.id ? wallet : null)
        })
      }
    },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => storedSyncState ?? { syncReason: null },
          getBalance: () => null,
          setWalletSyncStateFor: (_network, _walletId, state) => syncStates.push(state)
        })
      }
    },
    './credential-session': { credentialSession: { hasUnlockSession: async () => hasSession } }
  }
  globalThis.chrome = {
    alarms: { create: () => {}, clear: () => {} },
    runtime: { sendMessage: async message => messages.push(message) }
  }
  return {
    scheduler: loadScheduler(dependencies),
    wallet,
    setQuarantine: value => {
      quarantine = value
    },
    setSessionActive: value => {
      hasSession = value
    },
    getInitializationCount: () => initializationCount,
    syncStates,
    messages
  }
}

test('returns the persisted checkpoint before the first sync event in a new background session', () => {
  const storedSyncState = {
    isSyncing: false,
    syncProgress: 11,
    currentHeight: 199,
    lastPersistedHeight: 180,
    latestHeight: 1000,
    etaMs: null,
    syncReason: null
  }
  const { scheduler } = createSchedulerHarness({ storedSyncState })
  assert.deepEqual(scheduler.getSyncState(), {
    ...storedSyncState,
    network: 'mainnet',
    walletId: 'wallet-a',
    accountId: 'account-a',
    balance: null,
    transactionHistoryRefreshFailed: false
  })

  scheduler.applySyncProgressMessage({
    network: 'mainnet',
    walletId: 'wallet-a',
    isSyncing: false,
    syncProgress: 100,
    currentHeight: 1000,
    lastPersistedHeight: 999,
    latestHeight: 1000
  })
  assert.equal(scheduler.getSyncState().currentHeight, 1000)
  assert.equal(scheduler.getSyncState().lastPersistedHeight, 180)
  assert.equal(scheduler.getSyncState().syncProgress, 100)
})

test('sync snapshots keep transaction history refresh failures scoped to the requested account', () => {
  const failures = new Set()
  const scheduler = loadScheduler({
    './zcash-wallet-runtime': {
      backgroundZcashWalletRuntime: {
        getNetwork: () => 'mainnet',
        hasTransactionHistoryRefreshFailure: (walletId, accountId) =>
          failures.has(`${walletId}:${accountId}`)
      }
    },
    '@/store/wallet-store': {
      useWalletStore: {
        getState: () => ({
          currentWalletId: 'wallet-a',
          currentAccountId: 'account-a',
          currentNetwork: 'mainnet',
          getWallet: () => ({
            accounts: [
              { id: 'account-a', enabledNetworks: {} },
              { id: 'account-b', enabledNetworks: {} }
            ]
          })
        })
      }
    },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled: () => true },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => ({ syncReason: null }),
          getBalance: () => null
        })
      }
    }
  })
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-a').transactionHistoryRefreshFailed,
    false
  )
  failures.add('wallet-a:account-a')
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-a').transactionHistoryRefreshFailed,
    true
  )
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-b').transactionHistoryRefreshFailed,
    false
  )
  failures.delete('wallet-a:account-a')
  assert.equal(
    scheduler.getSyncState('wallet-a', 'account-a').transactionHistoryRefreshFailed,
    false
  )
})

test('a wallet with Zcash disabled cannot start foreground or transaction catch-up sync', async () => {
  const { scheduler, wallet } = createSchedulerHarness()
  wallet.accounts[0].networkSelections = { mainnet: ['evm'] }
  let scheduled = 0
  scheduler.scheduleRun = () => scheduled++

  scheduler.onRequestSync()
  assert.equal(scheduled, 0)
  assert.equal(await scheduler.runTransactionCatchUp('mainnet', 'wallet-a', 'account-a'), 'skipped')
})

test('quarantined wallet stays idle until explicit recovery removes its marker', async () => {
  const harness = createSchedulerHarness()
  harness.setQuarantine({
    snapshotQuarantined: false,
    journalQuarantined: true,
    reasons: ['journal-without-snapshot']
  })

  await harness.scheduler.run()
  await harness.scheduler.run()
  harness.setQuarantine({ snapshotQuarantined: true, journalQuarantined: false })
  await harness.scheduler.run()
  assert.equal(harness.getInitializationCount(), 0)
  assert.equal(harness.scheduler.getSyncState('wallet-a').isSyncing, false)
  assert.equal(harness.syncStates.at(-1).syncReason, 'wallet_state_error')
  assert.equal(harness.syncStates.at(-1).isSyncing, false)
  assert.equal(harness.messages.at(-1).syncReason, 'wallet_state_error')

  harness.setQuarantine(null)
  harness.setSessionActive(false)
  await harness.scheduler.run()
  assert.equal(harness.getInitializationCount(), 1)
})

test('a replay-only quarantine reaches normal sync initialization without requesting Restore', async () => {
  const harness = createSchedulerHarness()
  harness.setSessionActive(false)
  harness.setQuarantine({
    snapshotQuarantined: false,
    journalQuarantined: true,
    reasons: ['journal-replay-failed']
  })

  await harness.scheduler.run()

  assert.equal(harness.getInitializationCount(), 1)
  assert.equal(
    harness.syncStates.some(state => state.syncReason === 'wallet_state_error'),
    false
  )
})

test('settlement waits for broadcast catch-up and account operations', async () => {
  const { scheduler } = createSchedulerHarness()
  let startFirstScan
  let finishFirstScan
  const firstStarted = new Promise(resolve => {
    startFirstScan = resolve
  })
  const firstFinished = new Promise(resolve => {
    finishFirstScan = resolve
  })
  const scannedTargets = []
  scheduler.runSyncForWallet = async (
    _walletId,
    _accountId,
    _passive,
    _transaction,
    _routine,
    requiredHeight
  ) => {
    scannedTargets.push(requiredHeight)
    if (scannedTargets.length === 1) {
      startFirstScan()
      await firstFinished
    }
    return 'completed'
  }

  const first = scheduler.runTransactionCatchUp('mainnet', 'wallet-a', 'account-a')
  await firstStarted
  const duplicate = scheduler.runTransactionCatchUp('mainnet', 'wallet-a', 'account-a')
  const second = scheduler.runTransactionSettlement('mainnet', 'wallet-a', 'account-a', 21)
  scheduler.pauseForTx()
  finishFirstScan()
  assert.deepEqual(await Promise.all([first, duplicate]), ['completed', 'completed'])
  assert.deepEqual(scannedTargets, [undefined])
  scheduler.resumeAfterTx()
  assert.equal(await second, 'partial')
  assert.deepEqual(scannedTargets, [undefined, 21])
  assert.equal(await scheduler.runTransactionCatchUp('testnet', 'wallet-a', 'account-a'), 'skipped')
})

test('sync snapshot reads the current background balance for the requested account and network', () => {
  const wallets = [
    { id: 'wallet-a', accounts: [{ id: 'account-a' }, { id: 'account-b' }] },
    { id: 'wallet-b', accounts: [{ id: 'account-a' }] }
  ]
  const selected = {
    currentWalletId: 'wallet-a',
    currentAccountId: 'account-a',
    currentNetwork: 'mainnet',
    getWallet: id => wallets.find(wallet => wallet.id === id) ?? null
  }
  const balances = new Map([
    ['mainnet_wallet-a_account-a', { total: '0' }],
    ['mainnet_wallet-a_account-b', { total: '9' }],
    ['mainnet_wallet-b_account-a', { total: '6' }],
    ['testnet_wallet-a_account-a', { total: '5' }]
  ])
  const scheduler = loadScheduler({
    './zcash-wallet-runtime': {
      backgroundZcashWalletRuntime: {
        getNetwork: () => 'mainnet',
        hasTransactionHistoryRefreshFailure: () => false
      }
    },
    '@/store/wallet-store': { useWalletStore: { getState: () => selected } },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => ({ syncReason: null }),
          getBalance: (network, walletId, accountId) =>
            balances.get(`${network}_${walletId}_${accountId}`) ?? null
        })
      }
    }
  })
  scheduler.applySyncProgressMessage({
    walletId: 'wallet-a',
    isSyncing: true,
    balance: { total: '9' }
  })

  assert.equal(scheduler.getSyncState('wallet-a', 'account-a').balance.total, '0')
  assert.equal(scheduler.getSyncState('wallet-a', 'account-b').balance.total, '9')
  assert.equal(scheduler.getSyncState('wallet-b', 'account-a').balance.total, '6')
  assert.equal('balance' in scheduler.getSyncState('wallet-a', 'missing'), false)
  assert.equal(scheduler.getSyncState().balance.total, '0')

  wallets[0].accounts[0].networkSelections = { mainnet: ['evm'] }
  assert.equal('balance' in scheduler.getSyncState('wallet-a', 'account-a'), false)
  assert.equal(scheduler.getSyncState('wallet-a', 'account-a').isSyncing, false)

  selected.currentAccountId = null
  assert.equal('balance' in scheduler.getSyncState(), false)
})

function deferred() {
  let resolve
  const promise = new Promise(done => {
    resolve = done
  })
  return { promise, resolve }
}

function createPauseScheduler(overrides = {}) {
  const runtime = {
    finishSyncPreflight: () => {},
    ensureWalletReadyForSync: async () => true,
    waitForWalletReady: async () => true,
    syncBlocks: async () => ({ status: 'completed' }),
    refreshBalances: async () => {},
    refreshWalletTransactionHistoriesFromWasm: async () => {},
    initialize: async () => {},
    isLocked: () => false,
    getNetwork: () => 'testnet',
    isWalletSyncing: () => false,
    ...overrides.runtime
  }
  const noop = () => {}
  const wallets = [
    { id: 'wallet', accounts: [{ id: 'account' }] },
    { id: 'wallet-other', accounts: [{ id: 'other-account' }] }
  ]
  return loadScheduler({
    './zcash-wallet-runtime': { backgroundZcashWalletRuntime: runtime },
    '@/lib/logger': {
      logger: { log: noop, warn: noop, error: noop, getWalletLabel: id => id }
    },
    '@/lib/indexed-db': { getWalletPersistenceQuarantine: async () => null },
    '@/lib/sync-abort': {
      clearSyncAbort: overrides.clearSyncAbort ?? (async () => {}),
      signalSyncAbort: overrides.signalSyncAbort ?? (async () => {})
    },
    '@/config/wallet': { WALLET_CONFIG: { SYNC: { INIT_READY_TIMEOUT_MS: 1000 } } },
    '@/store/wallet-store': {
      prepareWalletStoreForUse: async () => {},
      useWalletStore: {
        getState: () => ({
          currentWalletId: 'wallet',
          currentAccountId: 'account',
          currentNetwork: 'testnet',
          wallets,
          getWallet: id => wallets.find(wallet => wallet.id === id) ?? null
        })
      }
    },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    './credential-session': {
      credentialSession: { hasUnlockSession: overrides.hasUnlockSession ?? (async () => true) }
    },
    '../core/wallet/pending-zcash-tx': {
      hasPendingZcashTxForWallet: overrides.hasPendingZcashTxForWallet ?? (async () => false)
    },
    '@/core/zcash/wallet-core': { isRetryableWalletRpcError: () => false },
    '@/lib/errors': { isRpcEndpointError: overrides.isRpcEndpointError ?? (() => false) }
  })
}

test('a recovery checkpoint blocks transactions only for its own wallet', async () => {
  const { scheduler } = createSchedulerHarness()
  const checkpoint = deferred()
  const recovery = scheduler.runRecoveryStep('wallet-a', () => checkpoint.promise)
  scheduler.pauseForTx()
  try {
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet-other', 500), true)
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet-a', 10), false)
  } finally {
    checkpoint.resolve()
    await recovery
    scheduler.resumeAfterTx()
  }
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet-a', 500), true)
})

test('a transaction pause signals the recovery step and holds its retry until the send ends', async () => {
  const { scheduler } = createSchedulerHarness()
  const started = deferred()
  const finish = deferred()
  const first = scheduler.runRecoveryStep('wallet-a', async signal => {
    started.resolve(signal)
    await finish.promise
  })
  const signal = await started.promise
  let retryStarted = false
  scheduler.pauseForTx()
  const retry = scheduler.runRecoveryStep('wallet-a', async retrySignal => {
    assert.equal(retrySignal.aborted, false)
    retryStarted = true
  })
  assert.equal(signal.aborted, true)
  finish.resolve()
  await first
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet-a', 500), true)
  assert.equal(retryStarted, false)
  scheduler.resumeAfterTx()
  await retry
  assert.equal(retryStarted, true)
})

test('automatic settlement waits for foreground sync, yields to new foreground work, and coalesces wallet scans', async () => {
  const firstForeground = deferred()
  const finishForeground = deferred()
  const firstSettlement = deferred()
  const scans = []
  const scheduler = createPauseScheduler({
    runtime: {
      getWalletScannedHeight: () => 20,
      syncBlocks: async (_isAborted, walletId, _accountId, { signal, priority, maxDurationMs }) => {
        scans.push(walletId)
        if (scans.length === 1) {
          firstForeground.resolve(signal)
          await finishForeground.promise
        } else if (scans.length === 2) {
          assert.equal(priority, 'background')
          assert.ok(maxDurationMs > 0)
          firstSettlement.resolve(signal)
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
          return { status: 'completed' }
        }
        return { status: 'completed' }
      }
    }
  })

  scheduler.onRequestSync()
  const foregroundSignal = await firstForeground.promise
  const settle = height =>
    scheduler.runTransactionSettlement('testnet', 'wallet-other', 'other-account', height)
  const first = settle(19)
  const duplicate = settle(21)
  assert.equal(foregroundSignal.aborted, false)
  assert.deepEqual(scans, ['wallet'])

  finishForeground.resolve()
  const settlementSignal = await firstSettlement.promise
  scheduler.onRequestSync()
  assert.equal(settlementSignal.aborted, true)
  assert.deepEqual(await Promise.all([first, duplicate]), ['aborted', 'aborted'])
  assert.deepEqual(await Promise.all([settle(19), settle(21)]), ['completed', 'partial'])
  assert.deepEqual(scans, ['wallet', 'wallet-other', 'wallet', 'wallet-other'])
})

test('pausing a settlement releases readiness wait without starting a scan on a late reply', async () => {
  const entered = deferred()
  const ready = deferred()
  let scans = 0
  const scheduler = createPauseScheduler({
    runtime: {
      waitForWalletReady: () => {
        entered.resolve()
        return ready.promise
      },
      syncBlocks: async () => {
        scans++
        return { status: 'completed' }
      }
    }
  })
  const task = scheduler.runTransactionSettlement('testnet', 'wallet-other', 'other-account', 20)
  await entered.promise
  scheduler.pauseForTx()
  try {
    assert.ok(await scheduler.waitForActiveSyncIdle(500))
    assert.equal(await task, 'skipped')
    ready.resolve(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(scans, 0)
  } finally {
    ready.resolve(true)
    scheduler.resumeAfterTx()
  }
})

test('a paused partial scan releases its wallet without waiting for history I/O', async () => {
  const started = deferred()
  const done = deferred()
  let balanceRefreshes = 0
  let historyRefreshes = 0
  const scheduler = createPauseScheduler({
    runtime: {
      syncBlocks: async () => {
        started.resolve()
        return done.promise
      },
      refreshBalances: async () => balanceRefreshes++,
      refreshWalletTransactionHistoriesFromWasm: async () => {
        historyRefreshes++
        return new Promise(() => {})
      }
    }
  })
  const task = scheduler.runSyncForWallet('wallet', 'account')
  await started.promise
  scheduler.pauseForTx()
  done.resolve({ status: 'partial' })
  assert.equal(
    await Promise.race([task, new Promise(resolve => setImmediate(() => resolve('blocked')))]),
    'partial'
  )
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
  assert.equal(balanceRefreshes, 0)
  assert.equal(historyRefreshes, 0)
  let retriggers = 0
  scheduler.scheduleRun = () => retriggers++
  scheduler.resumeAfterTx()
  assert.equal(retriggers, 1)
})

test('transactions that start during async preflight prevent the scan', async () => {
  for (const stage of ['initialize', 'hasUnlockSession', 'waitForWalletReady']) {
    const started = deferred()
    const release = deferred()
    let scans = 0
    const pauseAtStage = async () => {
      started.resolve()
      await release.promise
      return true
    }
    const scheduler = createPauseScheduler({
      hasUnlockSession: stage === 'hasUnlockSession' ? pauseAtStage : undefined,
      runtime: {
        ...(stage === 'initialize' ? { initialize: pauseAtStage } : {}),
        ...(stage === 'waitForWalletReady' ? { waitForWalletReady: pauseAtStage } : {})
      }
    })
    scheduler.runSyncForWallet = async () => {
      scans++
      return 'completed'
    }
    scheduler.foregroundWalletId = 'wallet'
    const run = scheduler.run()
    await started.promise
    scheduler.pauseForTx()
    release.resolve()
    await run
    assert.equal(scans, 0, stage)
  }
})

test('a routine scan yields cooperatively and is reconsidered after the transaction', async () => {
  const started = deferred()
  const checkpoint = deferred()
  let reconsidered = 0
  let hardAborts = 0
  let scheduled = 0
  const scheduler = createPauseScheduler({
    signalSyncAbort: async () => hardAborts++,
    runtime: {
      syncBlocks: async (isAborted, _walletId, _accountId, options) => {
        assert.equal(options.routine, true)
        started.resolve(isAborted)
        await checkpoint.promise
        return { status: 'partial' }
      }
    }
  })
  scheduler.onRoutineYielded = () => reconsidered++
  scheduler.scheduleRun = () => scheduled++
  const task = scheduler.runSyncForWallet('wallet', 'account', true, false, true)
  const isAborted = await started.promise
  assert.equal(isAborted(), false)
  scheduler.pauseForTx()
  assert.equal(isAborted(), true)
  assert.equal(hardAborts, 0)
  assert.equal(reconsidered, 0)
  checkpoint.resolve()
  assert.equal(await task, 'partial')
  scheduler.resumeAfterTx()
  assert.equal(reconsidered, 1)
  assert.equal(scheduled, 0)
})

test('a pause during balance refresh prevents later history I/O', async () => {
  const started = deferred()
  const done = deferred()
  let historyRefreshes = 0
  const scheduler = createPauseScheduler({
    runtime: {
      refreshBalances: async () => {
        started.resolve()
        await done.promise
      },
      refreshWalletTransactionHistoriesFromWasm: async () => historyRefreshes++
    }
  })
  const task = scheduler.runSyncForWallet('wallet', 'account')
  await started.promise
  scheduler.pauseForTx()
  done.resolve()
  assert.equal(await task, 'completed')
  assert.equal(historyRefreshes, 0)
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
})

test('wallet abort signals are scoped and idle waits for the unfinished scan', async () => {
  const started = deferred()
  const scans = new Map([
    ['wallet', deferred()],
    ['wallet-other', deferred()]
  ])
  const signals = new Map()
  const scheduler = createPauseScheduler({
    runtime: {
      syncBlocks: async (_isAborted, walletId, _accountId, options) => {
        signals.set(walletId, options.signal)
        if (signals.size === 2) started.resolve()
        return scans.get(walletId).promise
      }
    }
  })

  const first = scheduler.runSyncForWallet('wallet', 'account')
  const second = scheduler.runSyncForWallet('wallet-other', 'other-account')
  await started.promise

  scheduler.abortSync('wallet')
  assert.equal(signals.get('wallet').aborted, true)
  assert.equal(signals.get('wallet-other').aborted, false)
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 20), false)

  scheduler.abortNonCurrentSyncs('wallet')
  assert.equal(signals.get('wallet-other').aborted, true)
  scans.get('wallet').resolve({ status: 'aborted' })
  scans.get('wallet-other').resolve({ status: 'aborted' })
  assert.deepEqual(await Promise.all([first, second]), ['aborted', 'aborted'])
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
  assert.equal(await scheduler.waitForWalletSyncIdle('wallet-other', 100), true)

  const previousSignal = signals.get('wallet')
  assert.equal(await scheduler.runSyncForWallet('wallet', 'account'), 'aborted')
  assert.notEqual(signals.get('wallet'), previousSignal)
  assert.equal(signals.get('wallet').aborted, false)
})

for (const failure of ['outcome', 'throw']) {
  test(`a paused scan releases its lane after a network failure (${failure})`, async () => {
    const started = deferred()
    const done = deferred()
    const scheduler = createPauseScheduler({
      runtime: {
        getNetwork: () => 'mainnet',
        syncBlocks: async () => {
          started.resolve()
          await done.promise
          if (failure === 'throw') throw new Error('gRPC transport error')
          return { status: 'failed', reason: 'network_error' }
        }
      },
      isRpcEndpointError: error => String(error).includes('gRPC')
    })
    const task = scheduler.runSyncForWallet('wallet', 'account')
    await started.promise
    scheduler.pauseForTx()
    scheduler.abortSync('wallet')
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 20), false)
    done.resolve()
    assert.equal(await task, 'failed')
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
    scheduler.scheduleRun = () => {}
    scheduler.resumeAfterTx()
  })
}

test('an already paused scan preserves its abort marker and never starts recovery', async () => {
  let abortClears = 0
  let recoveries = 0
  const scheduler = createPauseScheduler({
    clearSyncAbort: async () => abortClears++,
    runtime: { ensureWalletReadyForSync: async () => recoveries++ }
  })
  scheduler.pauseForTx()
  assert.equal(await scheduler.runSyncForWallet('wallet', 'account'), 'skipped')
  assert.equal(abortClears, 0)
  assert.equal(recoveries, 0)
})

for (const stage of [
  'clearSyncAbort',
  'ensureWalletReadyForSync',
  'waitForWalletReady',
  'hasPendingZcashTxForWallet'
]) {
  test(`a pause while awaiting ${stage} prevents a later scan`, async () => {
    const started = deferred()
    const done = deferred()
    let scans = 0
    const blockedStage = async () => {
      started.resolve()
      await done.promise
      return true
    }
    const scheduler = createPauseScheduler({
      ...(stage === 'clearSyncAbort' ? { clearSyncAbort: blockedStage } : {}),
      ...(stage === 'hasPendingZcashTxForWallet'
        ? { hasPendingZcashTxForWallet: blockedStage }
        : {}),
      runtime: {
        ...(['ensureWalletReadyForSync', 'waitForWalletReady'].includes(stage)
          ? { [stage]: blockedStage }
          : {}),
        syncBlocks: async () => {
          scans++
          return { status: 'completed' }
        }
      }
    })
    const task = scheduler.runSyncForWallet('wallet', 'account')
    await started.promise
    scheduler.pauseForTx()
    done.resolve()
    assert.equal(await task, 'skipped')
    assert.equal(scans, 0)
    assert.equal(await scheduler.waitForWalletSyncIdle('wallet', 100), true)
  })
}
