import test from 'node:test'
import assert from 'node:assert/strict'
import { useTransactionResultStore } from '../../../src/store/transaction-result-store.ts'
import {
  getRheaSwapProgressStatus,
  getZcashRheaSwapProgress,
  mergeSwapProgressStatus
} from '../../../src/lib/swap-progress.ts'
import {
  getOnchainResultAction,
  getOnchainResultExitOutcome
} from '../../../src/popup/services/onchain-transaction-result.ts'

const hash = (role, value, status = 'broadcast') => ({
  role,
  status,
  evidence: { transactionHash: value }
})

test('recovers Zcash RHEA transfer and swap settlement only from the bound order', () => {
  const transfer = {
    type: 'swap',
    fromType: 'transparent',
    confirmations: 15,
    status: 'confirming',
    quoteBinding: {
      provider: 'rhea-cross-chain-dex',
      userAction: 'transfer',
      quoteHandle: 'reviewed'
    }
  }
  assert.equal(getZcashRheaSwapProgress(transfer, 'reviewed', null).status, 'PENDING_DEPOSIT')
  const settled = { ...transfer, status: 'success', destinationTxHash: 'destination' }
  assert.deepEqual(getZcashRheaSwapProgress(settled, 'reviewed', null), {
    status: 'SUCCESS',
    swapDetails: { destinationChainTxHashes: [{ hash: 'destination' }] }
  })
  assert.equal(getZcashRheaSwapProgress(settled, 'other', null), null)
  const swap = {
    ...settled,
    fromType: 'shielded',
    quoteBinding: { ...settled.quoteBinding, userAction: 'swap' }
  }
  const processing = { status: 'PROCESSING', destinationAsset: 'eip155:56/slip44:714' }
  const progress = getZcashRheaSwapProgress(swap, 'reviewed', processing)
  assert.equal(progress.status, 'SUCCESS')
  assert.equal(progress.destinationAsset, processing.destinationAsset)
  assert.deepEqual(progress.swapDetails.destinationChainTxHashes, [{ hash: 'destination' }])
})

test('binds a Zcash Swap activity before broadcast and ignores callbacks for a different quote', () => {
  const store = useTransactionResultStore.getState()
  const result = {
    type: 'swap',
    activityDomain: 'shield',
    depositAddress: 'deposit',
    status: null,
    tokenInSymbol: 'ZEC',
    tokenOutSymbol: 'USDC',
    amountIn: '1',
    amountOut: '10',
    rheaQuoteHandle: 'reviewed-quote'
  }
  store.setResult(result)
  store.updateSwapOriginTransaction(
    'zcash',
    undefined,
    {
      accountKey: 'account',
      transactionId: 'local-transaction'
    },
    'reviewed-quote'
  )
  assert.equal(useTransactionResultStore.getState().data.zcashTransactionId, 'local-transaction')
  store.updateSwapOriginTransaction(
    'zcash',
    'broadcast-hash',
    {
      accountKey: 'account',
      transactionId: 'local-transaction'
    },
    'reviewed-quote'
  )
  assert.equal(useTransactionResultStore.getState().data.originTxHash, 'broadcast-hash')
  store.setResult({ ...result, rheaQuoteHandle: 'new-quote' })
  const newer = useTransactionResultStore.getState().data
  store.updateSwapOriginTransaction(
    'zcash',
    'stale-hash',
    {
      accountKey: 'account',
      transactionId: 'old-transaction'
    },
    'reviewed-quote'
  )
  assert.strictEqual(useTransactionResultStore.getState().data, newer)
  store.clear()
  store.updateSwapOriginTransaction(
    'zcash',
    undefined,
    {
      accountKey: 'account',
      transactionId: 'old-transaction'
    },
    'reviewed-quote'
  )
  assert.equal(useTransactionResultStore.getState().data, null)
})

test('keeps Zcash retry input separate from Done and clears it for another result', () => {
  const store = useTransactionResultStore.getState()
  const result = { type: 'zcash', operation: 'send', step: 'failed', amount: '1' }
  const retry = {
    path: '/send?provider=zcash-shield&from=shielded',
    draft: {
      network: 'mainnet',
      walletId: 'wallet',
      accountId: 'account',
      fundingSource: 'shielded',
      toAddress: 'recipient',
      amount: '1',
      memo: 'draft memo',
      maxSelected: false
    }
  }
  store.setResult(result, '/shield-funds', retry)
  assert.equal(useTransactionResultStore.getState().returnPath, '/shield-funds')
  assert.deepEqual(useTransactionResultStore.getState().retry, retry)

  store.setResult({ ...result, amount: '2' }, '/')
  assert.equal(useTransactionResultStore.getState().retry, null)
  store.setResult(result, '/shield-funds', retry)
  store.clear()
  assert.equal(useTransactionResultStore.getState().retry, null)
})

test('RHEA completion recovers both explorer hashes before origin confirmation', () => {
  const result = getRheaSwapProgressStatus(
    [
      hash('origin', 'source'),
      hash('origin', 'source'),
      hash('origin', 'source-2'),
      { role: 'relay', status: 'final' },
      hash('destination', 'destination', 'final')
    ],
    { status: 'PROCESSING', destinationAsset: 'eip155:1/slip44:60' }
  )
  assert.equal(result.status, 'SUCCESS')
  assert.deepEqual(result.swapDetails.originChainTxHashes, [
    { hash: 'source' },
    { hash: 'source-2' }
  ])
  assert.deepEqual(result.swapDetails.destinationChainTxHashes, [{ hash: 'destination' }])
  assert.equal(result.destinationAsset, 'eip155:1/slip44:60')
})

test('partial and stale notifications retain hashes and terminal progress', () => {
  const current = {
    status: 'SUCCESS',
    swapDetails: {
      amountOutFormatted: '1',
      originChainTxHashes: [{ hash: 'source' }],
      destinationChainTxHashes: [{ hash: 'destination' }]
    }
  }
  assert.strictEqual(mergeSwapProgressStatus(current, { status: 'PROCESSING' }), current)
  const updated = mergeSwapProgressStatus(current, {
    status: 'PROCESSING',
    swapDetails: {
      originChainTxHashes: [],
      destinationChainTxHashes: [{ hash: 'destination-2' }]
    }
  })
  assert.equal(updated.status, 'SUCCESS')
  assert.equal(updated.swapDetails.amountOutFormatted, '1')
  assert.deepEqual(updated.swapDetails.originChainTxHashes, [{ hash: 'source' }])
  assert.deepEqual(updated.swapDetails.destinationChainTxHashes, [
    { hash: 'destination' },
    { hash: 'destination-2' }
  ])
  assert.strictEqual(mergeSwapProgressStatus(updated, updated), updated)
})

test('persisted processing, failure and refund evidence recover result progress', () => {
  const base = { status: 'PENDING_DEPOSIT' }
  assert.equal(
    getRheaSwapProgressStatus([{ role: 'relay', status: 'confirming' }], base).status,
    'PROCESSING'
  )
  assert.equal(
    getRheaSwapProgressStatus([{ role: 'relay', status: 'failed' }], base).status,
    'FAILED'
  )
  assert.equal(
    getRheaSwapProgressStatus(
      [
        { role: 'relay', status: 'failed' },
        { role: 'refund', status: 'final' }
      ],
      base
    ).status,
    'REFUNDED'
  )
  assert.equal(
    getRheaSwapProgressStatus([hash('destination', 'destination')], base).status,
    'PENDING_DEPOSIT'
  )
})

test('pending public transfer opens explorer while interruption and completion retain their actions', () => {
  for (const status of ['broadcast', 'confirming']) {
    assert.equal(getOnchainResultAction(status, 'https://etherscan.io/tx/hash'), 'explorer')
    assert.equal(getOnchainResultAction(status, null), 'activity')
    assert.equal(getOnchainResultExitOutcome(status), 'pending')
  }
  assert.equal(getOnchainResultAction('signed', 'https://etherscan.io/tx/hash'), 'retry')
  assert.equal(getOnchainResultExitOutcome('signed'), 'pending')
  assert.equal(getOnchainResultAction('final', 'https://etherscan.io/tx/hash'), 'done')
  assert.equal(getOnchainResultExitOutcome('final'), 'final')
  assert.equal(getOnchainResultAction('failed', 'https://etherscan.io/tx/hash'), 'done')
  assert.equal(getOnchainResultExitOutcome('failed'), 'failed')
})
