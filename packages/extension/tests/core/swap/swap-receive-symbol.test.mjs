import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  collapseNearWrapReceiveTokens,
  formatSwapReceiveSymbol,
  swapReceiveTokenSearchFields
} from '../../../src/lib/swap-receive-symbol.ts'
import {
  getSwapDestinationTokens,
  rankTokenSearchFields
} from '../../../src/popup/services/swap-token-selection.ts'

const wrappedNear = {
  blockchain: 'near',
  rheaChainId: 'near',
  assetId: 'nep141:wrap.near',
  rheaAddress: 'wrap.near',
  contractAddress: 'wrap.near',
  symbol: 'wNEAR',
  isNative: false
}
const nativeNear = {
  ...wrappedNear,
  symbol: 'NEAR',
  contractAddress: null,
  isNative: true
}
const usdc = {
  blockchain: 'eth',
  rheaChainId: '1',
  assetId: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
  rheaAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  symbol: 'USDC (deprecated)',
  isNative: false
}

it('shows a NEAR-chain wrap.near receipt as NEAR and leaves the quote token unchanged', () => {
  assert.equal(formatSwapReceiveSymbol(wrappedNear), 'NEAR')
  assert.equal(formatSwapReceiveSymbol(nativeNear), 'NEAR')
  assert.equal(
    formatSwapReceiveSymbol({ ...wrappedNear, blockchain: 'eth', rheaChainId: '1' }),
    'wNEAR'
  )
  assert.equal(formatSwapReceiveSymbol({ symbol: 'wNEAR', assetId: 'nep141:wrap.near' }), 'NEAR')
  assert.equal(formatSwapReceiveSymbol(usdc), 'USDC')
  assert.equal(
    formatSwapReceiveSymbol({
      symbol: 'wNEAR',
      blockchain: 'near',
      assetId: 'nep141:other.near',
      rheaAddress: 'other.near'
    }),
    'wNEAR'
  )
  assert.equal(wrappedNear.symbol, 'wNEAR')
  assert.equal(wrappedNear.isNative, false)
  assert.equal(wrappedNear.rheaAddress, 'wrap.near')
})

it('finds the receive row by NEAR or the catalog symbol wNEAR', () => {
  for (const token of [wrappedNear, nativeNear]) {
    const fields = swapReceiveTokenSearchFields(token)
    assert.ok(rankTokenSearchFields(fields, 'NEAR') < 99)
    assert.ok(rankTokenSearchFields(fields, 'wNEAR') < 99)
  }
  assert.equal(rankTokenSearchFields(swapReceiveTokenSearchFields(usdc), 'wNEAR'), 99)
})

it('keeps one NEAR receive row and leaves the From catalog pair intact', () => {
  assert.deepEqual(collapseNearWrapReceiveTokens([nativeNear, wrappedNear, usdc]), [
    wrappedNear,
    usdc
  ])
  assert.deepEqual(collapseNearWrapReceiveTokens([wrappedNear, nativeNear], nativeNear), [
    nativeNear
  ])
  const single = [usdc, wrappedNear]
  assert.equal(collapseNearWrapReceiveTokens(single), single)
  const nearSource = { ...usdc, blockchain: 'near', rheaChainId: 'near', symbol: 'USDC' }
  const destinations = getSwapDestinationTokens(
    nearSource,
    [nearSource, nativeNear, wrappedNear],
    []
  )
  assert.deepEqual(
    destinations.filter(token => token.assetId === 'nep141:wrap.near').map(token => token.isNative),
    [true, false]
  )
})
