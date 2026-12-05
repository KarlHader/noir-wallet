import type { ChromeSwapTokenCatalogCacheRepository } from '@/infrastructure/persistence/chrome-swap-token-catalog-cache'

// Written by the production v2.1.3 RHEA Swap catalog repository.
const RETIRED_RHEA_CATALOG_CACHE_NAME = 'noir-public-rhea-token-catalog-v1'
const RETIRED_DIAGNOSTIC_DATABASE_NAME = 'noir-diagnostic-logs'

/**
 * Store persistence for prices, balances, and Swap catalogs.
 * - Price quotes, market history, and DEX pool mappings persist in chrome.storage.local.
 * - Chain balance snapshots use the IndexedDB portfolio cache. NEAR Confidential
 *   keeps its scoped balance snapshot in chrome.storage.local.
 * - R2 catalogs and icons live in background memory. Their response bytes use
 *   the browser HTTP cache. OneClick and CoinGecko data persist in chrome.storage.local.
 *
 * Startup cleanup only targets retired production cache entries. Account
 * removal and wallet reset use their existing scoped cleanup paths.
 */
export async function cleanRetiredStoreCaches(swapCache: ChromeSwapTokenCatalogCacheRepository) {
  try {
    const request = globalThis.indexedDB?.deleteDatabase(RETIRED_DIAGNOSTIC_DATABASE_NAME)
    if (request) request.onerror = event => event.preventDefault()
  } catch {}
  const [snapshot] = await Promise.all([
    swapCache.readAndCompactRetiredRheaIcons(),
    globalThis.caches?.delete(RETIRED_RHEA_CATALOG_CACHE_NAME).catch(() => {})
  ])
  return snapshot
}
