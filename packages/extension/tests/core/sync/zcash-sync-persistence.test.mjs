import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { WALLET_CONFIG } from '../../../src/config/wallet.ts'
import { withTimeout, waitForDelayOrAbort } from '../../../src/lib/async-utils.ts'
import { shouldMarkSyncJobInterrupted } from '../../../src/lib/sync-job-store.ts'
import { isAccountNetworkEnabled } from '../../../src/core/wallet/account-network-selection.ts'
import { isRecoverableSyncJournal } from '../../../src/lib/indexed-db-quarantine.ts'

const require = createRequire(import.meta.url)
const typescript = require('typescript')
const { outputText } = typescript.transpileModule(
  readFileSync(new URL('../../../src/background/zcash-wallet-runtime.ts', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022
    }
  }
)

function createSync({
  snapshot = false,
  pendingJournal = 0,
  failPersistAt = 0,
  chainTip = 3000,
  completeWithPendingBalance = false,
  abortAfterFirstBatch = true,
  abortAtHeight,
  beforeCommit,
  afterCommit,
  rewindOnBatch,
  journalReplayError,
  initialJobHeight,
  checkpointReadable = true,
  previouslyQuarantined = false
} = {}) {
  const events = []
  const batchSizes = []
  const progressUpdates = []
  const state = {
    snapshot,
    pendingJournal,
    aborted: false,
    scannedHeight: completeWithPendingBalance ? 2999 : 99,
    persistedHeight: snapshot ? (completeWithPendingBalance ? 2999 : 99) : null,
    pendingBalance: false,
    quarantine: previouslyQuarantined
      ? {
          key: 'mainnet_wallet',
          network: 'mainnet',
          walletId: 'wallet',
          snapshotQuarantined: false,
          journalQuarantined: true,
          reasons: ['journal-replay-failed'],
          detectedAt: 1
        }
      : null,
    job:
      initialJobHeight === undefined
        ? null
        : { status: 'completed', lastPersistedHeight: initialJobHeight },
    sync: { isSyncing: false, syncProgress: 0, currentHeight: 0, latestHeight: 0 },
    persistCalls: 0
  }
  const wallet = {
    id: 'wallet',
    accounts: [
      { id: 'account', birthdayHeight: 100, derivationIndex: 0 },
      { id: 'other-account', birthdayHeight: 100, derivationIndex: 1 }
    ]
  }
  const walletState = {
    wallets: [wallet],
    currentWalletId: wallet.id,
    currentAccountId: 'account',
    getWallet: () => wallet,
    getAccount: (_walletId, accountId) => wallet.accounts.find(account => account.id === accountId)
  }
  const jobs = {
    async get() {
      return state.job
    },
    async markRunning(_walletId, _accountId, _network, _targetHeight, lastPersistedHeight) {
      state.job = { status: 'running', lastPersistedHeight }
    },
    async checkpoint(_walletId, _network, lastPersistedHeight, batchCount) {
      state.job = { ...state.job, lastPersistedHeight, batchCount }
    },
    async upsert(_walletId, _network, patch) {
      state.job = { ...state.job, ...patch }
    },
    async markFailed() {
      state.job = { status: 'failed' }
    },
    async markInterrupted(_walletId, _network, lastPersistedHeight) {
      state.job = { ...state.job, status: 'interrupted', lastPersistedHeight }
    },
    async markCompleted(_walletId, _network, lastPersistedHeight) {
      state.job = { ...state.job, status: 'completed', lastPersistedHeight }
    }
  }
  const dependencies = {
    '@/store/wallet-store': { useWalletStore: { getState: () => walletState } },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getWalletSyncState: () => state.sync,
          setWalletSyncStateFor(_network, _walletId, patch) {
            Object.assign(state.sync, patch)
          }
        })
      }
    },
    '@/lib/runtime-network': { DEFAULT_NETWORK: 'mainnet' },
    '@/lib/indexed-db-quarantine': { isRecoverableSyncJournal },
    '@/core/zcash/wallet-core': { isRetryableWalletRpcError: () => false },
    '@/lib/sync-abort': { clearSyncAbort: async () => {} },
    '@/core/wallet/account-network-selection': { isAccountNetworkEnabled },
    '@/lib/logger': {
      logger: {
        log() {},
        info() {},
        warn() {},
        error() {},
        refreshCache() {},
        getSyncPrefix: () => '[test wallet]'
      }
    },
    '@/lib/indexed-db': {
      async getWalletPersistenceQuarantine() {
        return state.quarantine
      },
      async hasWalletDb() {
        return state.snapshot
      },
      async getJournalManifest() {
        return state.pendingJournal ? { nextSeq: state.pendingJournal, baseSnapshotSeq: 0 } : null
      },
      async clearJournalEntries() {
        events.push('clear-journal')
        state.pendingJournal = 0
      },
      async quarantineWalletPersistence(input) {
        state.quarantine = {
          ...input,
          snapshotQuarantined: input.snapshot,
          journalQuarantined: input.journal,
          reasons: [input.reason],
          detectedAt: 1
        }
        return state.quarantine
      },
      async finishSyncJournalRecovery(_record, _manifest, mode) {
        if (mode === 'rescan') {
          state.retainedJournal = state.pendingJournal
          state.pendingJournal = 0
        }
        state.quarantine = null
      }
    },
    '@/lib/sync-job-store': { syncJobStore: jobs, shouldMarkSyncJobInterrupted },
    '@/lib/sync-abort': { clearSyncAbort: async () => {} },
    '@/core/worker/client': {
      getWorkerClient: () => ({ abortPendingInit() {}, clearUnhealthy() {} })
    },
    '@/core/wallet/pending-zcash-tx': { hasPendingZcashTxForWallet: async () => false },
    '@/config/wallet': { WALLET_CONFIG },
    '@/lib/async-utils': { withTimeout, waitForDelayOrAbort },
    '@/lib/errors': { isRpcEndpointError: () => false },
    './transaction-recipient-recovery': { TransactionRecipientRecovery: class {} }
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(
    specifier => dependencies[specifier] ?? {},
    module,
    module.exports
  )
  const runtime = new module.exports.BackgroundZcashWalletRuntime()
  const summary = () => ({
    fully_scanned_height: state.scannedHeight,
    chain_tip_height: chainTip,
    account_balances: state.pendingBalance ? [[1, { pending_balance: 10 }]] : []
  })
  let activeDerivationIndex = previouslyQuarantined ? null : 0
  const core = {
    hasAccount: () => activeDerivationIndex !== null,
    hasAccountForDerivation: async derivationIndex => activeDerivationIndex === derivationIndex,
    async restoreFromDB(derivationIndex) {
      if (!checkpointReadable) return false
      activeDerivationIndex = derivationIndex
      return true
    },
    async reloadRuntime(
      _key,
      _recreateWorker,
      _resetWallet,
      _endpoint,
      _syncRecovery,
      requireSnapshot
    ) {
      assert.equal(requireSnapshot, true)
      activeDerivationIndex = null
      state.scannedHeight = state.persistedHeight
    },
    getWalletSummary: async () => summary(),
    async beginSyncSession() {
      assert.equal(activeDerivationIndex, 0)
      events.push('begin-session')
    },
    async syncSessionSetup() {},
    async endSyncSession() {
      events.push('end-session')
      if (completeWithPendingBalance) state.pendingBalance = true
    },
    async prepareSyncBatchWithJournal(batchSize, _network, _walletId, _refresh, signal) {
      events.push('prepare-batch')
      batchSizes.push(batchSize)
      if (batchSizes.length === rewindOnBatch) {
        state.scannedHeight -= 10
        state.aborted = true
        if (failPersistAt) {
          events.push('mark-dirty')
          return 'checkpoint-failed'
        }
        state.persistedHeight = state.scannedHeight
        state.pendingJournal = 0
        return 'rewound'
      }
      beforeCommit?.(signal)
      if (signal?.aborted) return 'interrupted'
      if (completeWithPendingBalance) {
        state.scannedHeight = 3000
        return null
      }
      if (state.scannedHeight >= chainTip) return null
      state.pendingJournal += 1
      const rangeStart = state.scannedHeight + 1
      const rangeEnd = Math.min(rangeStart + batchSize, chainTip + 1)
      state.scannedHeight = rangeEnd - 1
      state.aborted = abortAfterFirstBatch || state.scannedHeight >= (abortAtHeight ?? Infinity)
      afterCommit?.(signal)
      return { rangeStart, rangeEnd, journalSize: 32 }
    },
    async replayJournalEntries(_network, _walletId, options) {
      if (state.aborted && options?.allowAfterAbort !== true) throw new Error('Sync aborted')
      if (journalReplayError && state.pendingJournal && !state.retainedJournal) {
        state.scannedHeight = 101
        throw journalReplayError
      }
      events.push('replay-journal')
      return state.pendingJournal
    },
    async persistDb() {
      events.push('persist')
      if (++state.persistCalls === failPersistAt) throw new Error('Storage write failed')
      state.snapshot = true
      state.persistedHeight = state.scannedHeight
    },
    async markDirty() {
      events.push('mark-dirty')
    }
  }
  runtime.currentWalletId = wallet.id
  runtime.walletCores.set(wallet.id, core)
  runtime.broadcastPortfolioUpdate = () => {}
  runtime.broadcastSyncProgress = patch => progressUpdates.push(patch)
  runtime.readSyncProgressFromWasm = async () => ({
    fullyScanned: state.scannedHeight,
    chainTip,
    dirty: false,
    summary: summary()
  })
  runtime.getCachedWalletSummary = async () => ({ summary: summary(), latestHeight: chainTip })
  return {
    runtime,
    state,
    events,
    batchSizes,
    progressUpdates,
    run: options => runtime.syncBlocks(() => state.aborted, wallet.id, 'account', options)
  }
}

test('starts an incremental scan from the saved checkpoint after journal replay fails twice', async () => {
  const { state, run, progressUpdates } = createSync({
    snapshot: true,
    pendingJournal: 2,
    chainTip: 104,
    abortAfterFirstBatch: false,
    journalReplayError: new Error('Invalid sync journal data at sequence 1')
  })
  const result = await run()
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(state.retainedJournal, 2)
  assert.equal(state.persistedHeight, 104)
  assert.equal(state.quarantine, null)
  assert.equal(
    progressUpdates.some(update => update.syncReason === 'wallet_state_error'),
    false
  )
})

test('retries an already quarantined journal before starting a new scan', async () => {
  const { state, run, events } = createSync({
    snapshot: true,
    pendingJournal: 2,
    previouslyQuarantined: true,
    chainTip: 104,
    abortAfterFirstBatch: false
  })
  const result = await run()
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(state.quarantine, null)
  assert.equal(state.retainedJournal, undefined)
  assert.ok(events.indexOf('replay-journal') < events.indexOf('prepare-batch'))
})

test('keeps the recovery data and asks for Restore when the checkpoint cannot be reopened', async () => {
  const { state, run } = createSync({
    snapshot: true,
    pendingJournal: 2,
    checkpointReadable: false,
    journalReplayError: new Error('Invalid sync journal data at sequence 1')
  })
  const result = await run()
  assert.equal(result.reason, 'wallet_state_error')
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.pendingJournal, 2)
  assert.deepEqual(state.quarantine.reasons, ['journal-replay-failed'])
})

test('cancellation ends the chain-tip polling delay without waiting for the next poll', async () => {
  const { state, run } = createSync({ snapshot: true, chainTip: 99 })
  state.job = { status: 'completed', lastPersistedHeight: 99 }
  Object.assign(state.sync, { currentHeight: 99, latestHeight: 99, syncProgress: 100 })
  const controller = new AbortController()
  const operation = run({ signal: controller.signal, waitForTipAdvance: true })
  const timer = setTimeout(() => controller.abort(), 0)
  try {
    assert.deepEqual(await withTimeout(operation, 1000), { status: 'aborted' })
    assert.equal(state.snapshot, true)
    assert.equal(state.persistCalls, 0)
    assert.equal(state.sync.isSyncing, false)
    assert.equal(state.sync.syncProgress, 100)
    assert.deepEqual(state.job, { status: 'paused', lastPersistedHeight: 99 })
  } finally {
    clearTimeout(timer)
  }
})

test('cancelled initial chain reads leave the snapshot and journal intact without marking failure', async () => {
  const { runtime, state, events, run } = createSync({ snapshot: true, pendingJournal: 2 })
  const controller = new AbortController()
  runtime.readSyncProgressFromWasm = async (_walletId, _core, options) => {
    assert.strictEqual(options.signal, controller.signal)
    controller.abort()
    throw new DOMException('Aborted', 'AbortError')
  }
  assert.deepEqual(await run({ signal: controller.signal }), { status: 'aborted' })
  assert.equal(state.snapshot, true)
  assert.equal(state.pendingJournal, 2)
  assert.equal(state.job, null)
  assert.equal(state.sync.isSyncing, false)
  assert.deepEqual(events, [])
})

test('a one-batch scan reports active sync while it runs', async () => {
  for (const initialJobHeight of [99, 150, undefined]) {
    const { run, progressUpdates, state } = createSync({
      snapshot: true,
      initialJobHeight,
      chainTip: 300
    })
    await run({ priority: 'background' })
    const activeProgress = progressUpdates.find(
      update => update.isSyncing && update.currentHeight === 100
    )
    assert.ok(activeProgress)
    assert.equal(activeProgress.lastPersistedHeight, initialJobHeight === 99 ? 99 : null)
    assert.equal(progressUpdates.at(-1).lastPersistedHeight, state.persistedHeight)
  }
})

test('a routine background scan advances the persisted height without showing progress', async () => {
  const { run, state, progressUpdates } = createSync({
    snapshot: true,
    chainTip: 104,
    abortAfterFirstBatch: false
  })
  const result = await run({ priority: 'background' })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(state.persistedHeight, 104)
  assert.equal(progressUpdates.at(-1).lastPersistedHeight, 104)
  assert.equal(progressUpdates[0].syncProgress, 100)
  assert.equal(
    progressUpdates.some(update => update.isSyncing === true),
    false
  )
})

test('routine catch-up persists one batch per run and resumes from the same progress base', async () => {
  const { run, state, batchSizes, progressUpdates } = createSync({
    snapshot: true,
    abortAfterFirstBatch: false
  })
  const routine = { priority: 'background', routine: true }
  assert.deepEqual(await run(routine), { status: 'partial', reason: undefined })
  assert.deepEqual(batchSizes, [100])
  assert.equal(state.persistedHeight, 199)
  assert.equal(state.pendingJournal, 0)
  assert.equal(state.job.resumeOnStartup, false)
  const progress = state.sync.syncProgress
  assert.ok(progress > 0)
  const updateCount = progressUpdates.length

  assert.equal((await run(routine)).status, 'partial')
  assert.deepEqual(batchSizes, [100, 100])
  assert.equal(state.persistedHeight, 299)
  assert.ok(progressUpdates.slice(updateCount).every(update => update.syncProgress >= progress))
  assert.ok(state.sync.syncProgress > progress)
})

test('foreground catch-up switches to small batches near the tip', async () => {
  const { run, state, batchSizes } = createSync({
    snapshot: true,
    chainTip: 5174,
    abortAfterFirstBatch: false
  })

  assert.equal((await run({ priority: 'foreground' })).status, 'completed')
  assert.deepEqual(batchSizes, [5000, 100, 100])
  assert.equal(state.persistedHeight, 5174)
})

test('routine catch-up keeps the journal when a user action interrupts its batch', async () => {
  const { run, state, batchSizes } = createSync({ snapshot: true })
  assert.equal((await run({ priority: 'background', routine: true })).status, 'partial')
  assert.deepEqual(batchSizes, [100])
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.pendingJournal, 1)
  assert.equal(state.job.resumeOnStartup, false)
})

for (const { label, chainTip, previousProgress, silentProgress } of [
  {
    label: 'retains visible backlog progress',
    chainTip: 104,
    previousProgress: 99,
    silentProgress: 99
  },
  { label: 'ignores stale zero progress', chainTip: 100, previousProgress: 0, silentProgress: 100 }
]) {
  test(`a silent near-tip batch ${label} until the scan completes`, async () => {
    const { run, state, progressUpdates } = createSync({
      snapshot: true,
      chainTip,
      abortAfterFirstBatch: false
    })
    Object.assign(state.sync, {
      syncProgress: previousProgress,
      currentHeight: 99,
      latestHeight: chainTip
    })

    assert.equal((await run({ priority: 'background' })).status, 'completed')
    assert.equal(progressUpdates[0].isSyncing, false)
    assert.equal(progressUpdates[0].syncProgress, silentProgress)
    assert.equal(progressUpdates.at(-1).currentHeight, chainTip)
    assert.equal(progressUpdates.at(-1).syncProgress, 100)
  })
}

test('cancels an in-flight historical batch without advancing the durable checkpoint', async () => {
  const controller = new AbortController()
  const { state, events, batchSizes, run } = createSync({
    snapshot: true,
    beforeCommit(signal) {
      assert.equal(signal, controller.signal)
      controller.abort()
    }
  })

  assert.deepEqual(await run({ signal: controller.signal }), { status: 'aborted' })
  assert.deepEqual(batchSizes, [5000])
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.scannedHeight, 99)
  assert.equal(state.pendingJournal, 0)
  assert.equal(state.job.batchCount, 0)
  assert.equal(state.job.status, 'paused')
  assert.equal(events.includes('mark-dirty'), false)
})

test('commits the durable checkpoint when cancellation arrives after the historical batch commits', async () => {
  const controller = new AbortController()
  const { state, events, batchSizes, run } = createSync({
    chainTip: 10099,
    abortAfterFirstBatch: false,
    afterCommit: () => controller.abort()
  })
  const result = await run({ signal: controller.signal })

  assert.equal(result.status, 'partial')
  assert.ok(events.indexOf('persist') < events.indexOf('begin-session'))
  assert.ok(events.indexOf('begin-session') < events.indexOf('prepare-batch'))
  assert.ok(events.indexOf('replay-journal') > events.indexOf('end-session'))
  assert.ok(events.lastIndexOf('persist') > events.indexOf('replay-journal'))
  assert.ok(events.indexOf('clear-journal') > events.lastIndexOf('persist'))
  assert.deepEqual(batchSizes, [5000])
  assert.equal(state.persistedHeight, 5099)
  assert.equal(state.pendingJournal, 0)
  assert.equal(state.job.batchCount, 1)
  assert.equal(state.quarantine, null)
  assert.equal(state.job.status, 'paused')
  assert.equal(state.sync.isSyncing, false)
  assert.equal(state.sync.syncProgress, 50)
  assert.equal(state.sync.currentHeight, state.persistedHeight)
  assert.equal(state.sync.latestHeight, 10099)
  assert.equal(state.sync.etaMs, null)
  assert.equal(events.includes('mark-dirty'), false)
})

test('an interrupted rewind cannot replay an obsolete journal over the rewound database', async () => {
  for (const failPersistAt of [0, 1]) {
    const { state, events, run } = createSync({
      snapshot: true,
      initialJobHeight: 99,
      chainTip: 10099,
      abortAfterFirstBatch: false,
      rewindOnBatch: 2,
      failPersistAt
    })
    assert.deepEqual(await run(), { status: 'aborted' })
    assert.equal(events.includes('replay-journal'), false)
    assert.equal(state.pendingJournal, failPersistAt ? 1 : 0)
    assert.equal(state.persistedHeight, failPersistAt ? 99 : 5089)
    assert.equal(state.job.lastPersistedHeight, state.persistedHeight)
    assert.equal(state.sync.lastPersistedHeight, state.persistedHeight)
    assert.equal(state.job.status, failPersistAt ? 'interrupted' : 'paused')
  }
})

test('does not scan or discard recovery data if the initial snapshot cannot be saved', async () => {
  const { state, events, run } = createSync({ failPersistAt: 1 })
  const result = await run()

  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'wallet_state_error')
  assert.equal(events.includes('begin-session'), false)
  assert.equal(events.includes('prepare-batch'), false)
  assert.equal(events.includes('clear-journal'), false)
  assert.equal(state.snapshot, false)
  assert.equal(state.quarantine, null)
})

test('preserves the base snapshot and journal if the interrupted checkpoint write fails', async () => {
  const { state, events, run } = createSync({
    snapshot: true,
    initialJobHeight: 99,
    failPersistAt: 1
  })
  const result = await run()

  assert.equal(result.status, 'partial')
  assert.equal(state.persistedHeight, 99)
  assert.equal(state.pendingJournal, 1)
  assert.equal(state.sync.currentHeight, state.persistedHeight)
  assert.equal(state.sync.lastPersistedHeight, state.persistedHeight)
  assert.equal(state.snapshot, true)
  assert.equal(events.includes('clear-journal'), false)
  assert.equal(events.includes('mark-dirty'), true)
  assert.equal(state.job.status, 'interrupted')
  assert.equal(state.job.lastPersistedHeight, state.persistedHeight)
  assert.equal(state.quarantine, null)
})

test('resumes from the latest periodic snapshot if saving on pause fails', async () => {
  const { state, run } = createSync({
    snapshot: true,
    failPersistAt: 2,
    abortAfterFirstBatch: false,
    abortAtHeight: 1199
  })

  assert.equal((await run({ priority: 'background' })).status, 'partial')
  assert.equal(state.persistedHeight, 1099)
  assert.equal(state.pendingJournal, 1)
  assert.equal(state.job.status, 'interrupted')
  assert.equal(state.job.lastPersistedHeight, state.persistedHeight)
  assert.equal(state.sync.currentHeight, state.persistedHeight)
  assert.equal(state.sync.lastPersistedHeight, state.persistedHeight)
})

test('does not manufacture a base snapshot for an existing unanchored journal', async () => {
  const { state, events, run } = createSync({ pendingJournal: 3 })
  const result = await run()

  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'wallet_state_error')
  assert.equal(state.quarantine.reason, 'journal-without-snapshot')
  assert.equal(state.pendingJournal, 3)
  assert.equal(state.snapshot, false)
  assert.deepEqual(events, [])
})

test('returns partial for pending settlement after durable scan completion', async () => {
  const { state, run } = createSync({ snapshot: true, completeWithPendingBalance: true })
  const result = await run()

  assert.equal(result.status, 'partial')
  assert.equal(state.job.status, 'completed')
})
