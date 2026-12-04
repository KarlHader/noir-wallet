import { test } from 'node:test'
import { expect } from '@playwright/test'

import { swapTokenBalanceKey } from '../../../src/popup/services/swap-page-model.ts'
import { sortTokensByBalanceValue } from '../../../src/popup/services/token-balance-order.ts'

function token(assetId, symbol, price, blockchain = 'eth') {
  return { assetId, symbol, price, blockchain, decimals: 18, priceUpdatedAt: '' }
}

test('ranks held tokens using shared prices even when catalog prices disagree', () => {
  const tokens = [
    token('missing', 'MISSING', 100),
    token('zero', 'ZERO', 100),
    token('unpriced', 'UNPRICED', 200),
    token('second', 'SECOND', 100),
    token('first', 'FIRST', 1)
  ]
  const balances = new Map([
    [swapTokenBalanceKey(tokens[1]), '0'],
    [swapTokenBalanceKey(tokens[2]), '500'],
    [swapTokenBalanceKey(tokens[3]), '10'],
    [swapTokenBalanceKey(tokens[4]), '100']
  ])

  const prices = new Map([
    ['first', '2'],
    ['second', '10']
  ])

  expect(
    sortTokensByBalanceValue(tokens, {
      balances,
      priceForToken: item => prices.get(item.assetId)
    }).map(item => item.assetId)
  ).toEqual(['first', 'second', 'unpriced', 'zero', 'missing'])
})

test('does not mutate provider order when balances are unavailable', () => {
  const tokens = [token('b', 'B', 1), token('a', 'A', 1)]
  expect(sortTokensByBalanceValue(tokens)).toBe(tokens)
})
