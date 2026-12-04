import { test } from 'node:test'
import { expect } from '@playwright/test'

import { swapTokenCatalogClient } from '../../../src/popup/services/swap-token-catalog-client.ts'
import {
  ChromeSwapTokenCatalogCacheRepository,
  parseSwapTokenCatalogSnapshot
} from '../../../src/infrastructure/persistence/chrome-swap-token-catalog-cache.ts'
import { cleanRetiredStoreCaches } from '../../../src/store/cache-storage.ts'

const NOW = Date.parse('2026-08-23T00:00:00.000Z')

function swapToken(assetId = 'nep141:eth.bridge.near') {
  return {
    assetId,
    blockchain: 'eth',
    contractAddress: null,
    coingeckoId: null,
    decimals: 18,
    price: 2500,
    priceUpdatedAt: '2026-08-22T23:59:00.000Z',
    symbol: 'ETH',
    icon: 'https://img.rhea.finance/images/eth.svg'
  }
}

function installChromeStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  const originalChrome = globalThis.chrome
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          const requested = Array.isArray(keys) ? keys : [keys]
          return Object.fromEntries(
            requested.filter(key => values.has(key)).map(key => [key, values.get(key)])
          )
        },
        async set(entries) {
          for (const [key, value] of Object.entries(entries)) values.set(key, value)
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key)
        }
      }
    }
  }
  return {
    values,
    restore() {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  }
}

test('validates and freezes the persisted Swap token catalog', () => {
  const parsed = parseSwapTokenCatalogSnapshot(
    { version: 1, fetchedAt: NOW, tokens: [swapToken()] },
    NOW
  )

  expect(parsed?.tokens[0]).toMatchObject({ symbol: 'ETH', price: 2500 })
  expect(parsed?.tokens[0]).toMatchObject({ contractAddress: null, coingeckoId: null })
  expect(Object.isFrozen(parsed?.tokens)).toBe(true)
  expect(() =>
    parseSwapTokenCatalogSnapshot(
      { version: 1, fetchedAt: NOW, tokens: [swapToken(), swapToken()] },
      NOW
    )
  ).toThrow('Duplicate Swap token asset ID')
  expect(() =>
    parseSwapTokenCatalogSnapshot(
      {
        version: 1,
        fetchedAt: NOW,
        tokens: [{ ...swapToken(), icon: 'http://untrusted.example/token.svg' }]
      },
      NOW
    )
  ).toThrow('Invalid Swap token icon URL')

  const withoutIcon = parseSwapTokenCatalogSnapshot(
    {
      version: 1,
      fetchedAt: NOW,
      tokens: [{ ...swapToken(), icon: '' }]
    },
    NOW
  )
  expect(withoutIcon?.tokens[0]).toMatchObject({ icon: null })
})

test('hydrates the persisted Swap catalog before a network refresh', async () => {
  const now = Date.now()
  const storage = installChromeStorage({
    swap_token_catalog_cache_v1: {
      version: 1,
      fetchedAt: now,
      tokens: [
        { ...swapToken(), priceUpdatedAt: new Date(now).toISOString() },
        {
          ...swapToken('nep141:foo_bar.near'),
          symbol: 'FOO',
          price: 1,
          icon: 'https://cdn.example/foo.png',
          priceUpdatedAt: new Date(now).toISOString()
        }
      ]
    }
  })
  try {
    await expect(swapTokenCatalogClient.readCached()).resolves.toMatchObject([
      { assetId: 'nep141:eth.bridge.near', symbol: 'ETH', price: 2500 },
      { assetId: 'nep141:foo_bar.near', symbol: 'FOO', price: 1 }
    ])
    expect(swapTokenCatalogClient.getIcon('near:mainnet/nep141:eth.bridge.near')).toBe(
      'https://img.rhea.finance/images/eth.svg'
    )
    expect(swapTokenCatalogClient.getIcon('near:mainnet/nep141:foo%5Fbar.near')).toBe(
      'https://cdn.example/foo.png'
    )
    expect(swapTokenCatalogClient.getIcon('nep141:eth.bridge.near')).toBe(
      'https://img.rhea.finance/images/eth.svg'
    )
    expect(swapTokenCatalogClient.getIcon('near:mainnet/nep141:usdc.omft.near')).toBeUndefined()
  } finally {
    storage.restore()
  }
})

test('reclaims the retired production RHEA catalog cache and preserves active snapshots', async () => {
  const now = Date.now()
  const attempt = { nextAttemptAt: now + 1_000, failures: 0 }
  const cacheKey = 'swap_token_catalog_cache_v1'
  const coinIcon = 'https://coin-images.coingecko.com/coins/images/1/large/token.png'
  const oneClickIcon = 'https://example.test/sol.png'
  const originalCaches = globalThis.caches
  const names = new Set(['noir-public-rhea-token-catalog-v1', 'unrelated-cache'])
  globalThis.caches = { delete: async name => names.delete(name) }
  const storage = installChromeStorage({
    'asset-prices:mainnet:active': { quote: 1 },
    [cacheKey]: {
      version: 1,
      fetchedAt: now,
      tokens: [
        {
          ...swapToken(),
          priceUpdatedAt: new Date(now).toISOString(),
          icon: 'https://assets.zknoir.com/icons/token.svg',
          coingeckoId: 'ethereum',
          coingeckoIcon: coinIcon
        },
        {
          ...swapToken('nep141:sol.omft.near'),
          blockchain: 'sol',
          priceUpdatedAt: new Date(now).toISOString(),
          icon: oneClickIcon
        }
      ],
      iconRefreshState: { 'rhea:eth': attempt, 'coingecko:ethereum': attempt }
    }
  })
  try {
    const cache = new ChromeSwapTokenCatalogCacheRepository()
    const snapshot = await cleanRetiredStoreCaches(cache)
    expect(snapshot?.tokens[0]).toMatchObject({
      symbol: 'ETH',
      price: 2500,
      icon: null,
      coingeckoIcon: coinIcon
    })
    expect(snapshot?.iconRefreshState).toEqual({ 'coingecko:ethereum': attempt })
    expect(snapshot?.tokens[1].icon).toBe(oneClickIcon)
    expect(storage.values.get(cacheKey)).toEqual(snapshot)
    expect(storage.values.get('asset-prices:mainnet:active')).toEqual({ quote: 1 })
    expect([...names]).toEqual(['unrelated-cache'])
    expect(await cleanRetiredStoreCaches(cache)).toEqual(snapshot)
  } finally {
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
    storage.restore()
  }
})
