import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  applyTransactionBroadcast,
  canSpeedUp,
  getTransactionRecoveryAction,
  resolveSpeedUpAmount
} from '../../../src/lib/transaction-replacement.ts'
import { isTransactionStatusUpdatedMessage } from '../../../src/types/transaction-messages.ts'
import { applyLocalZcashActivityWrite } from '../../../src/core/wallet/local-zcash-activity.ts'

function transaction(overrides = {}) {
  return {
    id: 'tx_original',
    txHash: 'expired-hash',
    status: 'failed',
    type: 'send',
    amount: '0.05',
    to: 'tmRecipient',
    from: 'utestSender',
    fromType: 'shielded',
    fee: '0.0001',
    timestamp: 1,
    network: 'testnet',
    notified: true,
    failureReason: 'expired',
    ...overrides
  }
}

test.describe('Speed Up replacement lifecycle', () => {
  test('keeps the stored broadcast and independent receive when stale writers report another outcome', () => {
    const hash = 'a'.repeat(64)
    const intermediateHash = 'b'.repeat(64)
    const conflictingHash = 'c'.repeat(64)
    const send = transaction({ status: 'pending', txHash: '', expiryHeight: 50, notified: false })
    const receipt = transaction({
      id: `wasm_${hash}`,
      txHash: hash,
      type: 'receive',
      fromType: 'transparent',
      status: 'confirming',
      confirmations: 1
    })
    const broadcast = applyLocalZcashActivityWrite([send, receipt], {
      kind: 'worker-broadcast',
      context: { accountKey: 'testnet_wallet_account', transactionId: send.id },
      walletId: 'wallet',
      result: { txHash: hash, txHashes: [intermediateHash, hash] }
    }).transactions
    expect(broadcast[0]).toMatchObject({ txHash: hash, expiryHeight: 50 })
    expect(broadcast[0].chainHashes).toEqual([
      { chain: 'Zcash', hash: intermediateHash },
      { chain: 'Zcash', hash }
    ])
    expect(broadcast[1]).toBe(receipt)

    const conflictingBroadcast = applyLocalZcashActivityWrite(broadcast, {
      kind: 'broadcast',
      id: send.id,
      hash: conflictingHash,
      hashes: [intermediateHash, conflictingHash]
    })
    expect(conflictingBroadcast.transactions).toBe(broadcast)
    const staleFailure = applyLocalZcashActivityWrite(broadcast, {
      kind: 'update',
      id: send.id,
      onlyIfUnsubmitted: true,
      updates: { status: 'failed' }
    })
    expect(staleFailure.transactions).toBe(broadcast)
  })

  test('marks the expired transaction as replaced after the retry broadcasts', () => {
    const original = transaction()
    const replacement = transaction({
      id: 'tx_replacement',
      txHash: '',
      status: 'pending',
      failureReason: undefined,
      replacesTransactionId: original.id
    })

    expect(canSpeedUp(original)).toBe(true)

    const updated = applyTransactionBroadcast(
      [original, replacement],
      replacement.id,
      'replacement-hash',
      3_771_800
    )

    expect(updated.find(tx => tx.id === replacement.id)).toMatchObject({
      txHash: 'replacement-hash',
      status: 'pending',
      notified: false,
      expiryHeight: 3_771_800,
      replacesTransactionId: original.id
    })
    expect(updated.find(tx => tx.id === original.id)).toMatchObject({
      status: 'failed',
      failureReason: 'expired',
      replacedByTransactionId: replacement.id,
      replacedByTxHash: 'replacement-hash'
    })
    expect(canSpeedUp(updated.find(tx => tx.id === original.id))).toBe(false)
  })

  test('discards only a claimed send with no broadcast evidence', () => {
    const original = transaction()
    const replacement = transaction({
      id: 'tx_replacement',
      txHash: '',
      status: 'pending',
      failureReason: undefined,
      replacesTransactionId: original.id
    })
    const begin = { kind: 'begin-background-send', id: replacement.id }
    const discard = { kind: 'discard-unsubmitted-send', id: replacement.id }
    const initial = [original, replacement]
    expect(applyLocalZcashActivityWrite(initial, discard).transactions).toBe(initial)

    const claimed = applyLocalZcashActivityWrite(initial, begin).transactions
    expect(claimed).not.toBe(initial)
    expect(applyLocalZcashActivityWrite(claimed, begin).transactions).toBe(claimed)
    const staleFailure = applyLocalZcashActivityWrite(claimed, {
      kind: 'update',
      id: replacement.id,
      updates: { status: 'failed' },
      onlyIfUnsubmitted: true
    })
    expect(staleFailure.transactions).toBe(claimed)
    const discarded = applyLocalZcashActivityWrite(claimed, discard).transactions
    expect(discarded).toEqual([original])
    expect(applyLocalZcashActivityWrite(discarded, begin).transactions).toBe(discarded)

    const hash = 'd'.repeat(64)
    const broadcast = applyLocalZcashActivityWrite(claimed, {
      kind: 'broadcast',
      id: replacement.id,
      hash,
      hashes: [hash]
    }).transactions
    expect(applyLocalZcashActivityWrite(broadcast, discard).transactions).toBe(broadcast)
  })

  test('discards a claimed native swap placeholder only without settlement evidence', () => {
    const swap = transaction({
      id: 'tx_native_swap',
      type: 'swap',
      txHash: '',
      status: 'pending',
      failureReason: undefined,
      depositAddress: 'synthetic-deposit',
      quoteBinding: { provider: 'near-intents', quoteHandle: 'synthetic-quote' }
    })
    const claim = { kind: 'begin-background-send', id: swap.id }
    const discard = { kind: 'discard-unsubmitted-send', id: swap.id }
    const claimed = applyLocalZcashActivityWrite([swap], claim).transactions
    expect(applyLocalZcashActivityWrite(claimed, discard).transactions).toEqual([])

    const hash = 'e'.repeat(64)
    for (const evidence of [
      { txHash: hash },
      { chainHashes: [{ chain: 'Zcash', hash }] },
      { destinationTxHash: hash }
    ]) {
      const referenced = [{ ...claimed[0], ...evidence }]
      expect(applyLocalZcashActivityWrite(referenced, discard).transactions).toBe(referenced)
    }
  })

  test('keeps Speed Up available when the replacement never broadcasts', () => {
    const original = transaction()
    const replacement = transaction({
      id: 'tx_replacement',
      txHash: '',
      status: 'failed',
      failureReason: undefined,
      replacesTransactionId: original.id
    })

    expect(canSpeedUp(original)).toBe(true)
    expect(canSpeedUp(replacement)).toBe(false)
  })

  test('reduces a Max retry when the higher fee lowers its spendable amount', () => {
    expect(resolveSpeedUpAmount('0.9897', '0.9888')).toBe('0.9888')
    expect(resolveSpeedUpAmount('0.5', '0.9888')).toBe('0.5')
    expect(resolveSpeedUpAmount('0.5', null)).toBe('0.5')
  })

  test('derives one recovery action for every transaction surface', () => {
    expect(getTransactionRecoveryAction(transaction())).toBe('speed_up')
    expect(getTransactionRecoveryAction(transaction({ failureReason: 'timeout' }))).toBe('retry')
    expect(getTransactionRecoveryAction(transaction({ status: 'pending' }))).toBe('none')
  })

  test('validates transaction status update messages at runtime', () => {
    expect(
      isTransactionStatusUpdatedMessage({
        type: 'TRANSACTION_STATUS_UPDATED',
        accountKey: 'testnet_wallet_account',
        transactionId: 'tx_original',
        status: 'failed',
        failureReason: 'expired'
      })
    ).toBe(true)
    expect(
      isTransactionStatusUpdatedMessage({
        type: 'TRANSACTION_STATUS_UPDATED',
        accountKey: 'testnet_wallet_account',
        transactionId: 'tx_original',
        status: 'failed',
        failureReason: 'unknown'
      })
    ).toBe(false)
    expect(
      isTransactionStatusUpdatedMessage({
        type: 'TRANSACTION_STATUS_UPDATED',
        accountKey: 'testnet_wallet_account',
        transactionId: 'tx_original',
        status: 'success',
        failureReason: 'expired'
      })
    ).toBe(false)
  })
})
