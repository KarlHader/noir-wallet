import { test } from 'node:test'
import { expect } from '@playwright/test'
import { AssetPriceStore, resolveAssetPriceSnapshot } from '../../../src/store/price/background.ts'
import {
  ASSET_PRICE_EXPIRES_MS,
  ASSET_PRICE_SOURCE,
  MAXIMUM_ASSET_PRICE_ITEMS,
  catalogPriceAssetId,
  findAssetPrice,
  isFreshWalletAssetPrice
} from '../../../src/core/prices/asset-price.ts'
import {
  ChromeAssetPriceCacheScope,
  getAssetPriceCacheStorageKey
} from '../../../src/store/price/chrome-asset-price-cache-scope.ts'
import { AssetPriceClient } from '../../../src/store/price/index.ts'
import { readDefiLlamaSwapPrice } from '../../../src/store/price/defi-llama-swap-price.ts'

globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash', 'chain.evm']

const NOW = Date.parse('2026-11-26T00:00:00Z')
const BASE_ETH = 'eip155:8453/slip44:60'
const ETH = 'eip155:1/slip44:60'
const TOWNS_ADDRESS = '0x00000000a22c618fd6b4d7e9a335c4b96b189a38'
const TOWNS = `eip155:8453/erc20:${TOWNS_ADDRESS}`
const TOWNS_KEY = `base:${TOWNS_ADDRESS}`

function market(priceUsd, sourceUpdatedAt = NOW) {
  return {
    source: ASSET_PRICE_SOURCE,
    status: 'ready',
    fetchedAt: sourceUpdatedAt,
    quotes: [
      {
        assetId: ETH,
        source: 'near-intents-1click',
        priceUsd,
        sourceUpdatedAt,
        fetchedAt: sourceUpdatedAt,
        freshness: 'fresh'
      }
    ],
    missingAssetIds: []
  }
}

test('resolves one valuation per asset without conflating catalog listings by symbol', () => {
  const catalog = (assetId, priceUsd, ageMs = 0) => ({
    assetId,
    priceUsd,
    updatedAt: new Date(NOW - ageMs).toISOString()
  })
  const protocolOnly = catalogPriceAssetId('confidential', 'foreign-eth')
  const observations = [
    catalog(ETH, '200'),
    catalog(BASE_ETH, '158'),
    catalog(BASE_ETH, '160', 1000),
    catalog(protocolOnly, '20'),
    catalog(BASE_ETH, '5', ASSET_PRICE_EXPIRES_MS + 1)
  ]
  const current = resolveAssetPriceSnapshot(market('190'), observations, NOW)
  expect(findAssetPrice(current, ETH)?.priceUsd).toBe('190')
  expect(findAssetPrice(current, BASE_ETH)?.priceUsd).toBe('158')
  expect(findAssetPrice(current, protocolOnly)?.priceUsd).toBe('20')
  const outdated = resolveAssetPriceSnapshot(market('190', NOW - 360_000), observations, NOW)
  expect(findAssetPrice(outdated, ETH)?.priceUsd).toBe('200')
  expect(isFreshWalletAssetPrice(findAssetPrice(outdated, ETH), NOW)).toBe(false)
  expect(
    findAssetPrice(
      resolveAssetPriceSnapshot(market('190'), [], NOW + ASSET_PRICE_EXPIRES_MS + 1),
      ETH
    )
  ).toBeNull()
})

test('bounds catalog quotes by newest observation and marks expired or omitted prices missing', () => {
  const catalog = (tokenId, timestamp) => ({
    assetId: catalogPriceAssetId('confidential', tokenId),
    priceUsd: '20',
    updatedAt: new Date(timestamp).toISOString()
  })
  const expired = catalog('expired', NOW - ASSET_PRICE_EXPIRES_MS - 1)
  const stale = catalog('stale', NOW - ASSET_PRICE_EXPIRES_MS)
  const current = Array.from({ length: MAXIMUM_ASSET_PRICE_ITEMS - 1 }, (_, index) =>
    catalog(`current-${index}`, NOW)
  )
  const snapshot = resolveAssetPriceSnapshot(market('190'), [expired, stale, ...current], NOW)
  expect(snapshot.status).toBe('partial')
  expect(snapshot.quotes).toHaveLength(MAXIMUM_ASSET_PRICE_ITEMS)
  expect(findAssetPrice(snapshot, ETH)?.priceUsd).toBe('190')
  expect(findAssetPrice(snapshot, current.at(-1).assetId)?.priceUsd).toBe('20')
  expect(snapshot.missingAssetIds).toEqual([expired.assetId, stale.assetId])
})

test('coalesces selected-token lookups, preserves primary prices, and expires the fallback', async () => {
  let now = NOW
  let requests = 0
  const store = new AssetPriceStore('mainnet', {
    now: () => now,
    createSources: () => ({
      readCached: async () => market('200'),
      refresh: async () => market('200')
    }),
    readSwapPrice: (assetId, decimals, clock) =>
      readDefiLlamaSwapPrice(assetId, decimals, clock, async () => {
        requests++
        return Response.json({
          coins: {
            [TOWNS_KEY]: { decimals: 18, price: 0.0009, confidence: 0.99, timestamp: NOW / 1000 }
          }
        })
      })
  })
  await store.readCached()
  await store.refreshSwapPrice(ETH, 18)
  expect(requests).toBe(0)

  const results = await Promise.all([
    store.refreshSwapPrice(TOWNS, 18),
    store.refreshSwapPrice(TOWNS, 18)
  ])
  for (const model of results) {
    const quote = findAssetPrice(model, TOWNS)
    expect(quote?.priceUsd).toBe('0.0009')
    expect(isFreshWalletAssetPrice(quote, now)).toBe(false)
  }
  await store.refreshSwapPrice(TOWNS, 18)
  expect(requests).toBe(1)
  expect(findAssetPrice(await store.refresh(), TOWNS)?.priceUsd).toBe('0.0009')
  now += ASSET_PRICE_EXPIRES_MS + 1
  expect(findAssetPrice(await store.readCached(), TOWNS)).toBeNull()
})

test('rejects selected-token prices with the wrong identity, decimals, confidence, or timestamp', async () => {
  const row = { decimals: 18, price: 0.0009, confidence: 0.99, timestamp: NOW / 1000 }
  for (const coins of [
    { [`ethereum:${TOWNS_ADDRESS}`]: row },
    { [TOWNS_KEY]: { ...row, decimals: 6 } },
    { [TOWNS_KEY]: { ...row, confidence: 0.3 } },
    { [TOWNS_KEY]: { ...row, timestamp: (NOW - ASSET_PRICE_EXPIRES_MS) / 1000 - 1 } }
  ]) {
    const quote = await readDefiLlamaSwapPrice(
      TOWNS,
      18,
      () => NOW,
      async (url, options) => {
        expect(new URL(url).pathname).toBe(`/prices/current/${TOWNS_KEY}`)
        expect(options.credentials).toBe('omit')
        return Response.json({ coins })
      }
    )
    expect(quote).toBeNull()
  }
})

test('hydrates a new generation while an obsolete refresh is still pending', async () => {
  let resolveOld
  let oldGeneration
  let refreshStarts = 0
  const store = new AssetPriceStore('mainnet', {
    createSources: ({ protocolAssets }, isCurrent) => {
      if (protocolAssets) {
        return { readCached: async () => market('220'), refresh: async () => market('220') }
      }
      oldGeneration = isCurrent
      return {
        readCached: async () => market('180'),
        refresh: () => {
          refreshStarts += 1
          return new Promise(resolve => {
            resolveOld = resolve
          })
        }
      }
    },
    now: () => NOW
  })
  await store.readCached()
  const full = store.refresh()
  const targeted = store.refresh(ETH)
  await Promise.resolve()
  expect(refreshStarts).toBe(1)
  store.configure({ protocolAssets: [] })
  expect(oldGeneration()).toBe(false)
  expect(findAssetPrice(await store.readCached(), ETH)?.priceUsd).toBe('220')
  resolveOld(market('190'))
  expect(await full).toBeNull()
  expect(await targeted).toBeNull()
  expect(findAssetPrice(await store.readCached(), ETH)?.priceUsd).toBe('220')
})

test('runs one explicit custom asset refresh if a pending full refresh leaves the price missing', async () => {
  const customAssetId = 'eip155:1/erc20:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const full = { ...market('190'), status: 'partial', missingAssetIds: [customAssetId] }
  const targeted = {
    ...market('190'),
    quotes: [...full.quotes, { ...full.quotes[0], assetId: customAssetId, priceUsd: '25' }]
  }
  const calls = []
  const store = new AssetPriceStore('mainnet', {
    createSources: () => ({
      readCached: async () => full,
      refresh: async assetId => {
        calls.push(assetId)
        return assetId ? targeted : full
      }
    }),
    now: () => NOW
  })
  const all = store.refresh()
  const bundled = store.refresh(ETH)
  const custom = store.refresh(customAssetId)
  expect(store.refresh(customAssetId)).toBe(custom)
  expect(findAssetPrice(await all, customAssetId)).toBeNull()
  expect(findAssetPrice(await bundled, ETH)?.priceUsd).toBe('190')
  expect(findAssetPrice(await custom, customAssetId)?.priceUsd).toBe('25')
  expect(calls).toEqual([undefined, customAssetId])
})

test('keeps history availability scoped to the store network', async t => {
  const savedChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = savedChrome
  })
  globalThis.chrome = { storage: { local: { get: async () => ({}) } } }
  const mainnet = new AssetPriceStore('mainnet')
  const testnet = new AssetPriceStore('testnet')
  expect(await mainnet.getMarketHistory(ETH, '1d', 'read')).toEqual({
    result: null,
    availableRanges: ['1d', '1w', '1m', '3m', '1y', 'all']
  })
  expect(await testnet.getMarketHistory(ETH, '1d', 'read')).toEqual({ status: 'unsupported' })
  expect(await testnet.getMarketHistory('bad-id', '1d', 'read')).toEqual({
    error: 'Invalid asset market history request'
  })
})

test('isolates cached data by runtime network and rejects writes after invalidation', async () => {
  const savedChrome = globalThis.chrome
  const values = { legacy: 'unscoped' }
  globalThis.chrome = {
    storage: {
      local: {
        get: async key => ({ [key]: values[key] }),
        set: async value => {
          Object.assign(values, value)
        }
      }
    }
  }
  try {
    let valid = true
    const main = new ChromeAssetPriceCacheScope('mainnet', () => valid)
    const testnet = new ChromeAssetPriceCacheScope('testnet', () => true)
    expect(await main.read('legacy')).toBeUndefined()
    await main.write('quotes', 'main')
    expect(await testnet.read('quotes')).toBeUndefined()
    await testnet.write('quotes', 'test')
    valid = false
    await main.write('quotes', 'obsolete')
    expect(await main.read('quotes')).toBe('main')
    expect(await testnet.read('quotes')).toBe('test')
  } finally {
    globalThis.chrome = savedChrome
  }
})

test('clears legacy and both network user caches without letting old scopes restore them', async t => {
  const userKeys = [
    'user_asset_dex_pool_cache_v1',
    'user_asset_market_cache_v1',
    'user_asset_one_click_price_cache_v1',
    'four_meme_price_cache_v1',
    'four_meme_quote_price_cache_v1',
    'defi_llama_market_change_cache_v1'
  ]
  const keys = [
    'coin_gecko_market_change_cache_v1',
    ...userKeys.flatMap(key => [
      key,
      getAssetPriceCacheStorageKey('mainnet', key),
      getAssetPriceCacheStorageKey('testnet', key)
    ])
  ]
  const publicKey = getAssetPriceCacheStorageKey('mainnet', 'asset_price_cache_v1')
  const values = Object.fromEntries([...keys, publicKey].map(key => [key, 'cached']))
  const delayed = Promise.withResolvers()
  const savedChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = savedChrome
  })
  globalThis.chrome = {
    storage: {
      local: {
        set: async update => {
          if (Object.values(update).includes('pending')) await delayed.promise
          Object.assign(values, update)
        },
        remove: async keys => {
          for (const key of keys) delete values[key]
        }
      }
    }
  }
  const oldScope = new ChromeAssetPriceCacheScope('mainnet')
  const oldWrite = oldScope.write(userKeys[0], 'pending')
  const reset = AssetPriceStore.clearUserAssetCaches()
  const interimScope = new ChromeAssetPriceCacheScope('testnet')
  delayed.resolve()
  await oldWrite
  await reset
  await oldScope.write(userKeys[0], 'obsolete')
  await interimScope.write(userKeys[0], 'obsolete')
  expect(values).toEqual({ [publicKey]: 'cached' })

  const newScope = new ChromeAssetPriceCacheScope('testnet')
  await newScope.write(userKeys[0], 'current')
  expect(values[getAssetPriceCacheStorageKey('testnet', userKeys[0])]).toBe('current')
})

test('sends targeted refresh intent with the active runtime network', async () => {
  const messages = []
  const client = new AssetPriceClient(async message => {
    messages.push(message)
    return { result: null }
  })
  await client.refresh('mainnet', ETH)
  expect(messages).toEqual([{ type: 'REFRESH_ASSET_PRICES', network: 'mainnet', assetId: ETH }])
})

test('shares visible refresh across multiple extension windows and stops when all are hidden', async t => {
  const previousChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = previousChrome
  })
  const alarms = new Map()
  globalThis.chrome = {
    alarms: {
      get: async name => alarms.get(name),
      create: async (name, properties) => {
        alarms.set(name, properties)
      },
      clear: async name => alarms.delete(name)
    }
  }
  const refresh = t.mock.fn(async () => market('190'))
  const store = new AssetPriceStore('mainnet', {
    createSources: () => ({ readCached: async () => market('190'), refresh }),
    now: () => NOW
  })
  function connect() {
    const onMessage = new EventTarget()
    const onDisconnect = new EventTarget()
    store.attach({
      postMessage() {},
      onMessage: {
        addListener: listener =>
          onMessage.addEventListener('visibility', event => listener(event.detail))
      },
      onDisconnect: {
        addListener: listener => onDisconnect.addEventListener('disconnect', listener)
      }
    })
    return {
      visible: visible =>
        onMessage.dispatchEvent(new CustomEvent('visibility', { detail: visible })),
      close: () => onDisconnect.dispatchEvent(new Event('disconnect'))
    }
  }
  const first = connect()
  const second = connect()
  first.visible(true)
  second.visible(true)
  await new Promise(resolve => setImmediate(resolve))
  expect(refresh.mock.callCount()).toBe(1)
  expect(alarms.size).toBe(1)
  first.close()
  alarms.clear()
  store.onAlarm()
  await new Promise(resolve => setImmediate(resolve))
  expect(refresh.mock.callCount()).toBe(2)
  expect(alarms.size).toBe(1)
  second.visible(false)
  store.onAlarm()
  await new Promise(resolve => setImmediate(resolve))
  expect(refresh.mock.callCount()).toBe(2)
  expect(alarms.size).toBe(0)
})

test('disconnects the price port and cancels reconnection when the last listener unsubscribes', t => {
  const savedDocument = globalThis.document
  const savedChrome = globalThis.chrome
  t.after(() => {
    globalThis.document = savedDocument
    globalThis.chrome = savedChrome
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const document = new EventTarget()
  document.visibilityState = 'visible'
  globalThis.document = document
  const ports = []
  globalThis.chrome = {
    runtime: {
      connect: () => {
        const port = {
          onDisconnect: {
            addListener: callback => {
              port.onDrop = callback
            }
          },
          onMessage: {
            addListener: callback => {
              port.onSnapshot = callback
            }
          },
          postMessage: t.mock.fn(),
          disconnect: t.mock.fn()
        }
        ports.push(port)
        return port
      }
    }
  }
  const client = new AssetPriceClient(async () => ({ result: null }))
  const first = client.subscribe(() => {})
  const second = client.subscribe(() => {})
  const port = ports[0]
  expect(ports).toHaveLength(1)
  port.onSnapshot({ network: 'mainnet', revision: 0, prices: market('190') })
  expect(port.postMessage.mock.calls.map(call => call.arguments)).toEqual([[true]])
  first()
  expect(port.disconnect.mock.callCount()).toBe(0)
  second()
  expect(port.disconnect.mock.callCount()).toBe(1)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(port.postMessage.mock.callCount()).toBe(1)

  const last = client.subscribe(() => {})
  expect(ports).toHaveLength(2)
  document.visibilityState = 'hidden'
  ports[1].onDrop()
  t.mock.timers.tick(1_000)
  last()
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(ports).toHaveLength(2)
})
