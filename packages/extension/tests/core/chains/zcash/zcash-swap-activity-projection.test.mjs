import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapZcashV1TransactionToActivityItem } from '../../../../src/infrastructure/activity/zcash-v1-activity-source.ts'
import { filterActivityItems } from '../../../../src/popup/services/activity-list-model.ts'
import { getZcashChainId } from '../../../../src/core/chains/registry/index.ts'
import {
  getActivityProgressSteps,
  getActivitySwapPresentation,
  getActivityAccountRouteLabel,
  getActivityRouteTitle,
  getActivityDetailTitle
} from '../../../../src/popup/services/multichain-activity-presentation.ts'

const destinationAsset = 'eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831'
const transaction = {
  id: 'zcash-swap-pending',
  txHash: 'ab'.repeat(32),
  status: 'confirming',
  type: 'swap',
  amount: '3.83',
  to: 'u1source-deposit',
  from: 'u1sender',
  fromType: 'shielded',
  fee: '0.0001',
  timestamp: 1000,
  network: 'mainnet',
  quoteBinding: {
    destinationAsset,
    destinationChain: 'Arbitrum',
    expectedAmountOut: '4483300000',
    recipient: '0x1234567890123456789012345678901234567890',
    depositAddress: 'u1source-deposit'
  }
}
const scope = { keyDomainId: 'wallet:activity', accountId: 'account:activity' }

test('pending ZEC swap Activity projects the quote-time final recipient and destination progress', () => {
  const item = mapZcashV1TransactionToActivityItem(transaction, scope)
  assert.deepEqual(item.snapshot.recipient, {
    chainId: 'eip155:42161',
    address: transaction.quoteBinding.recipient
  })
  assert.notEqual(item.snapshot.recipient.address, transaction.to)
  assert.deepEqual(item.snapshot.counterAmount, {
    assetId: destinationAsset,
    amountRaw: '4483300000'
  })
  const destination = item.segments.find(segment => segment.role === 'destination')
  assert.deepEqual(destination.target, { kind: 'onchain', chainId: 'eip155:42161' })
  assert.equal(destination.status, 'created')
  assert.equal(destination.evidence, undefined)

  const assetMetadata = new Map([
    [destinationAsset, { metadata: { symbol: 'USDC', decimals: 6 } }],
    ['zcash:mainnet/slip44:133', { metadata: { symbol: 'ZEC', decimals: 8 } }]
  ])
  const chainMetadata = new Map([
    ['eip155:42161', { displayName: 'Arbitrum', iconAlias: 'arbitrum' }],
    ['zcash:mainnet', { displayName: 'Zcash', iconAlias: 'zcash' }]
  ])
  const presentation = getActivitySwapPresentation(item, assetMetadata, chainMetadata)
  assert.equal(presentation.recipientAddress, transaction.quoteBinding.recipient)
  assert.equal(presentation.destination?.formatted, '4,483.3')
  assert.equal(presentation.destinationNetwork, 'Arbitrum')
  assert.equal(
    getActivityProgressSteps(item, id => chainMetadata.get(id)?.displayName ?? id).length,
    3
  )
})

test('a Shield ZEC swap stays at its source and its destination requires separately credited activity', () => {
  const destinationChainId = 'eip155:42161'
  const sourceChainId = getZcashChainId('mainnet')
  const completed = { ...transaction, status: 'success' }
  const item = mapZcashV1TransactionToActivityItem(
    {
      ...completed,
      chainHashes: [{ hash: `0x${'cd'.repeat(32)}`, chain: 'Arbitrum' }]
    },
    scope
  )
  const executionAddressModes = new Map([
    [`${destinationChainId}:${transaction.quoteBinding.recipient}`, 'Public']
  ])
  const publicActivity = {
    items: [item],
    selectedChainIds: [destinationChainId],
    domain: 'public',
    executionAddressModes
  }
  assert.deepEqual(filterActivityItems({ ...publicActivity, assetId: destinationAsset }), [])
  const privateModes = new Map([
    [`${destinationChainId}:${transaction.quoteBinding.recipient}`, 'Confidential']
  ])
  const privateActivity = {
    ...publicActivity,
    domain: 'private',
    executionAddressModes: privateModes
  }
  assert.deepEqual(filterActivityItems({ ...privateActivity, assetId: destinationAsset }), [])
  assert.deepEqual(filterActivityItems({ ...privateActivity, domain: 'public' }), [])
  assert.deepEqual(filterActivityItems({ ...privateActivity, selectedChainIds: ['eip155:1'] }), [])
  assert.deepEqual(
    filterActivityItems({ ...privateActivity, items: [{ ...item, reconfirming: true }] }),
    []
  )
  const privateRoute = getActivitySwapPresentation(item, new Map(), new Map(), privateModes)
  assert.equal(privateRoute.destinationAccountMode, 'Confidential')
  assert.equal(getActivityRouteTitle(item, privateRoute, { viewedDomain: 'private' }), 'Receive')
  assert.equal(getActivityRouteTitle(item, privateRoute, { viewedDomain: 'shield' }), 'Swap')
  assert.deepEqual(
    filterActivityItems({ ...publicActivity, selectedChainIds: [sourceChainId] }),
    []
  )
  assert.deepEqual(filterActivityItems({ ...publicActivity, executionAddressModes: new Map() }), [])
  assert.deepEqual(
    filterActivityItems({
      ...publicActivity,
      items: [mapZcashV1TransactionToActivityItem(completed, scope)]
    }),
    []
  )
  assert.deepEqual(
    filterActivityItems({
      ...publicActivity,
      domain: 'shield',
      selectedChainIds: [sourceChainId]
    }),
    [item]
  )
})

test('native ZEC Confidential settlement projects an internal destination without a public recipient', () => {
  const confidential = {
    ...transaction,
    fromType: 'transparent',
    quoteBinding: {
      ...transaction.quoteBinding,
      recipientType: 'CONFIDENTIAL_INTENTS',
      fundingSource: 'transparent'
    },
    chainHashes: [{ hash: 'cd'.repeat(32), chain: 'Zcash' }]
  }
  const item = mapZcashV1TransactionToActivityItem(confidential, scope)
  const destination = item.segments.find(segment => segment.role === 'destination')
  assert.equal(destination.target.kind, 'protocol')
  assert.equal(destination.target.provider, 'NEAR Confidential')
  assert.equal(item.snapshot.recipient, undefined)

  const presentation = getActivitySwapPresentation(item, new Map(), new Map())
  assert.equal(presentation.destinationNetwork, 'NEAR Confidential')
  assert.equal(presentation.destinationAccountMode, 'Confidential')
  assert.equal(presentation.sourceAccountMode, 'Public')
  assert.equal(presentation.sourceFundingSource, 'transparent')
  assert.equal(getActivityRouteTitle(item, presentation, { viewedDomain: 'public' }), 'Swap')
  assert.equal(
    getActivityRouteTitle(item, presentation, {
      viewedDomain: 'shield',
      shieldProvider: 'near-confidential'
    }),
    'Deposit'
  )
  assert.equal(getActivityAccountRouteLabel(presentation), 'Transparent → NEAR Confidential')
  assert.equal(presentation.destinationChainIconAlias, 'near')
  assert.equal(presentation.recipientAddress, undefined)
  const nativeZecAssetId = `${getZcashChainId('mainnet')}/slip44:133`
  const deposit = mapZcashV1TransactionToActivityItem(
    {
      ...confidential,
      quoteBinding: { ...confidential.quoteBinding, destinationAsset: nativeZecAssetId }
    },
    scope
  )
  const depositRoute = getActivitySwapPresentation(deposit, new Map(), new Map())
  assert.equal(deposit.kind, 'transfer')
  assert.equal(getActivityRouteTitle(deposit, depositRoute, { viewedDomain: 'public' }), 'Send')
  const explicitSwap = mapZcashV1TransactionToActivityItem(
    {
      ...confidential,
      quoteBinding: {
        ...confidential.quoteBinding,
        destinationAsset: nativeZecAssetId,
        userAction: 'swap'
      }
    },
    scope
  )
  const swapRoute = getActivitySwapPresentation(explicitSwap, new Map(), new Map())
  assert.equal(explicitSwap.kind, 'swap')
  assert.equal(getActivityRouteTitle(explicitSwap, swapRoute, { viewedDomain: 'public' }), 'Swap')
  assert.equal(
    getActivityDetailTitle(explicitSwap, undefined, { viewedDomain: 'public' }, swapRoute),
    'Swap'
  )
  assert.equal(swapRoute.recipientAddress, undefined)
  const shieldedItem = mapZcashV1TransactionToActivityItem(
    {
      ...confidential,
      fromType: 'shielded',
      quoteBinding: { ...confidential.quoteBinding, fundingSource: 'shielded' }
    },
    scope
  )
  const shieldedPresentation = getActivitySwapPresentation(shieldedItem, new Map(), new Map())
  assert.equal(shieldedPresentation.sourceFundingSource, 'shielded')
  assert.equal(
    getActivityRouteTitle(shieldedItem, shieldedPresentation, { viewedDomain: 'shield' }),
    'Swap'
  )
  assert.equal(
    getActivityRouteTitle(shieldedItem, shieldedPresentation, {
      viewedDomain: 'shield',
      shieldProvider: 'zcash-shield'
    }),
    'Withdraw'
  )
  assert.equal(
    getActivityRouteTitle(shieldedItem, shieldedPresentation, {
      viewedDomain: 'shield',
      shieldProvider: 'near-confidential'
    }),
    'Deposit'
  )
  assert.equal(
    getActivityAccountRouteLabel(shieldedPresentation),
    'Zcash Shield → NEAR Confidential'
  )
})

test('a source deposit alone is never presented as the final recipient', () => {
  const item = mapZcashV1TransactionToActivityItem(
    { ...transaction, quoteBinding: { ...transaction.quoteBinding, recipient: undefined } },
    scope
  )
  assert.equal(item.snapshot.recipient, undefined)
  assert.equal(getActivitySwapPresentation(item, new Map(), new Map()).recipientAddress, undefined)
})

test('a bound ZEC private send remains a monitored route but appears as a transfer', () => {
  const privateSend = {
    ...transaction,
    quoteBinding: {
      ...transaction.quoteBinding,
      provider: 'rhea-cross-chain-dex',
      userAction: 'transfer',
      destinationAsset: 'nep141:zec.omft.near',
      destinationChain: 'Zcash',
      recipient: 't1recipient'
    }
  }
  const item = mapZcashV1TransactionToActivityItem(privateSend, scope)
  const assets = new Map([
    ['zcash:mainnet/slip44:133', { metadata: { symbol: 'ZEC', decimals: 8 } }]
  ])
  const chains = new Map([['zcash:mainnet', { displayName: 'Zcash' }]])
  const route = getActivitySwapPresentation(item, assets, chains)

  assert.equal(item.kind, 'transfer')
  assert.deepEqual(
    item.segments.map(segment => segment.role),
    ['origin', 'relay', 'destination']
  )
  assert.equal(item.snapshot.recipient.address, 't1recipient')
  assert.equal(getActivityRouteTitle(item, route), 'Send')
  assert.equal(getActivityDetailTitle(item), 'Send')

  const unmarked = mapZcashV1TransactionToActivityItem(
    { ...privateSend, quoteBinding: { ...privateSend.quoteBinding, userAction: undefined } },
    scope
  )
  assert.equal(unmarked.kind, 'swap')
  assert.equal(
    getActivityRouteTitle(unmarked, getActivitySwapPresentation(unmarked, assets, chains)),
    'Swap'
  )
})

test('a ZEC swap to wrap.near projects native NEAR, and a supply keeps wNEAR', () => {
  const nativeNear = 'near:mainnet/slip44:397'
  const wrappedNear = 'near:mainnet/nep141:wrap.near'
  const quote = {
    ...transaction,
    quoteBinding: {
      ...transaction.quoteBinding,
      destinationAsset: 'nep141:wrap.near',
      destinationChain: 'NEAR',
      expectedAmountOut: '572000000000000000000000',
      recipient: 'example.near'
    }
  }
  const item = mapZcashV1TransactionToActivityItem(quote, scope)
  assert.equal(item.kind, 'swap')
  assert.deepEqual(item.snapshot.counterAmount, {
    assetId: nativeNear,
    amountRaw: '572000000000000000000000'
  })
  assert.equal(item.snapshot.recipient.chainId, 'near:mainnet')
  const destination = item.segments.find(segment => segment.role === 'destination')
  assert.equal(destination.target.kind, 'onchain')
  assert.equal(destination.target.chainId, 'near:mainnet')

  const zecAssetId = `${getZcashChainId('mainnet')}/slip44:133`
  const assetMetadata = new Map([
    [zecAssetId, { metadata: { symbol: 'ZEC', decimals: 8 } }],
    [nativeNear, { metadata: { symbol: 'NEAR', decimals: 24 } }],
    [
      wrappedNear,
      {
        metadata: {
          symbol: 'wNEAR',
          decimals: 24,
          iconUrl: 'https://assets.example/wnear.png'
        }
      }
    ]
  ])
  const chainMetadata = new Map([
    ['zcash:mainnet', { displayName: 'Zcash', iconAlias: 'zcash' }],
    ['near:mainnet', { displayName: 'NEAR', iconAlias: 'near' }]
  ])
  const presentation = getActivitySwapPresentation(item, assetMetadata, chainMetadata)
  assert.equal(presentation.destination.assetId, nativeNear)
  assert.equal(presentation.destination.symbol, 'NEAR')
  assert.equal(presentation.destination.iconUrl, undefined)
  assert.equal(presentation.destinationNetwork, 'NEAR')
  assert.equal(presentation.source.symbol, 'ZEC')

  const supply = mapZcashV1TransactionToActivityItem({ ...quote, type: 'supply' }, scope)
  assert.equal(supply.snapshot.counterAmount.assetId, wrappedNear)
})
