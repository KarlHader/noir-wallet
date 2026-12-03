import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  calculateSwapPriceImpact,
  estimateSwapOutputFromPrices,
  getSwapAmountValues,
  resolveSwapMarketPrice
} from '../../../src/popup/services/swap-estimate.ts'

test.describe('Swap provisional price estimate', () => {
  test('estimates the output from market prices', () => {
    expect(
      estimateSwapOutputFromPrices({
        amountIn: '2.5',
        tokenInPrice: 40,
        tokenOutPrice: 1
      })
    ).toBe('100')

    expect(
      estimateSwapOutputFromPrices({
        amountIn: '1',
        tokenInPrice: 1,
        tokenOutPrice: 2_000
      })
    ).toBe('0.0005')
  })

  test('does not estimate without a positive amount and both usable prices', () => {
    for (const input of [
      { amountIn: '', tokenInPrice: 40, tokenOutPrice: 1 },
      { amountIn: '0', tokenInPrice: 40, tokenOutPrice: 1 },
      { amountIn: '-1', tokenInPrice: 40, tokenOutPrice: 1 },
      { amountIn: '1', tokenInPrice: 0, tokenOutPrice: 1 },
      { amountIn: '1', tokenInPrice: 40, tokenOutPrice: 0 },
      { amountIn: '1', tokenInPrice: Number.NaN, tokenOutPrice: 1 }
    ]) {
      expect(estimateSwapOutputFromPrices(input)).toBe('')
    }
  })

  test('preserves the quoted exchange rate when the price store has no quote', () => {
    const assetId = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
    const token = { assetId, price: 10 }
    const quote = { assetId, priceUsd: '1', sourceUpdatedAt: Date.now() }
    expect(resolveSwapMarketPrice(token, { quotes: [quote] }, 'mainnet')).toBe(1)
    expect(resolveSwapMarketPrice(token, { quotes: [] }, 'mainnet')).toBeUndefined()
    const amounts = { amountIn: '2', amountOut: '1', tokenInPrice: undefined, tokenOutPrice: 1 }
    expect(getSwapAmountValues(amounts)).toEqual({ rate: '0.5', fromFiat: '', toFiat: '1' })
    expect(calculateSwapPriceImpact(amounts)).toBeUndefined()
  })
})
