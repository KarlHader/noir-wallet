import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_MARGINAL_FEE_ZATS } from '../../../../src/config/fee.ts'
import { FeeQuoteRegistry } from '../../../../src/core/zcash/fee-quotes.ts'
import {
  ZCASH_FEE_QUOTE_EXPIRED,
  ZcashFeeQuoteExpiredError
} from '../../../../src/core/zcash/transfer-result.ts'

const context = {
  walletId: 'wallet',
  accountId: 2,
  network: 'mainnet',
  rpcUrl: 'https://rpc.example'
}

test('binds a quoted fee to wallet, account, network, RPC and expiry', async () => {
  let now = 100
  let nextId = 0
  const registry = new FeeQuoteRegistry(
    () => now,
    () => `quote-${++nextId}`
  )
  const quote = await registry.get(context, async () => 7_000)
  assert.equal(quote.standardMarginalFeeZats, 7_000)
  assert.equal(registry.validate(context, quote.id, 28_000).id, quote.id)
  const cannotRefresh = error => !('code' in error)
  assert.throws(
    () => registry.validate({ ...context, accountId: 3 }, quote.id, 7_000),
    cannotRefresh
  )
  assert.throws(
    () => registry.validate({ ...context, rpcUrl: 'https://other.example' }, quote.id, 7_000),
    cannotRefresh
  )
  assert.throws(() => registry.validate(context, quote.id, 20_000), cannotRefresh)
  assert.throws(() => registry.validate(context, undefined, 7_000), cannotRefresh)
  now = quote.expiresAt
  assert.throws(() => registry.validate(context, quote.id, 7_000), {
    code: ZCASH_FEE_QUOTE_EXPIRED
  })
  const refreshed = await registry.get(context, async () => 7_000)
  assert.notEqual(refreshed.id, quote.id)
  assert.throws(() => registry.validate(context, quote.id, 7_000), ZcashFeeQuoteExpiredError)
  assert.throws(() => registry.validate(context, quote.id, undefined), cannotRefresh)
})

test('invalidates an existing quote when the wallet runtime changes', async () => {
  const registry = new FeeQuoteRegistry(
    () => 100,
    () => 'quote-2'
  )
  const quote = await registry.get(context, async () => MAX_MARGINAL_FEE_ZATS)
  const fastRate = 4 * MAX_MARGINAL_FEE_ZATS
  assert.deepEqual(registry.validate(context, quote.id, fastRate), quote)
  registry.invalidateWallet(context.walletId)
  assert.throws(() => registry.validate(context, quote.id, fastRate), ZcashFeeQuoteExpiredError)
  assert.throws(
    () => registry.validate(context, quote.id, fastRate + 1),
    error => !('code' in error)
  )
})

test('keeps the fixed fee reviewable when the RPC recommendation fails or is invalid', async () => {
  const recommendations = [
    async () => {
      throw new Error('GetStandardFee unavailable')
    },
    async () => 0,
    async () => Number.MAX_SAFE_INTEGER
  ]

  for (const recommend of recommendations) {
    const registry = new FeeQuoteRegistry(
      () => 100,
      () => 'fallback-quote'
    )
    const quote = await registry.get(context, recommend)
    assert.equal(quote.standardMarginalFeeZats, 5_000)
    assert.equal(registry.validate(context, quote.id, 5_000).id, quote.id)
    assert.equal(registry.validate(context, quote.id, 20_000).id, quote.id)
    assert.throws(() => registry.validate(context, quote.id, 7_000))
  }
})
