import {
  parseSwapTokenCatalogResponse,
  type SwapIconRefreshState,
  type SwapToken
} from '@/core/services/intents-api'
import { ChromeSwapTokenCatalogCacheRepository } from '@/infrastructure/persistence/chrome-swap-token-catalog-cache'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { FetchResponseTooLargeError } from '@/lib/fetch-utils'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import { cleanRetiredStoreCaches } from '@/store/cache-storage'
import {
  fetchOneClickTokenCatalog,
  ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS,
  type OneClickCatalogRequestOptions,
  type OneClickCatalogResponse
} from '@/services/swap/one-click-token-catalog'
import {
  fetchCoinGeckoTokenIcons,
  fetchRheaTokenIcons,
  MAX_COINGECKO_ICON_COUNT
} from '@/services/swap/swap-token-icons'

export const SWAP_CATALOG_REFRESH_ALARM = 'swap-token-catalog-refresh'
const CATALOG_TTL_MS = 60 * 60 * 1000
const ICON_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const ICON_RETRY_DELAY_MS = 5 * 60 * 1000
const EMPTY_CATALOG: readonly SwapToken[] = Object.freeze([])

export class BackgroundSwapTokenCatalog {
  private readonly cache = new ChromeSwapTokenCatalogCacheRepository()
  private readonly requests = new DedupPromise<readonly SwapToken[]>()
  private readonly icons = new DedupPromise<void>()
  private readonly writes = new SerialTaskQueue()
  private readonly rheaIcons = new Map<string, ReadonlyMap<string, string>>()
  private readonly coinGeckoIcons = new Map<string, string>()
  private readonly iconAttempts = new Map<string, SwapIconRefreshState[string]>()
  private sourceRequest?: { response: Promise<OneClickCatalogResponse>; nextRequestAt: number }
  private baseTokens = EMPTY_CATALOG
  private tokens = EMPTY_CATALOG
  private cacheStartup: ReturnType<typeof cleanRetiredStoreCaches> | undefined
  private hydration: Promise<void> | undefined
  private fetchedAt = 0
  private retryAt = 0
  private onPriceTokensChanged: (() => void) | undefined

  setPriceListener(listener: () => void): void {
    this.onPriceTokensChanged = listener
  }

  getCachedTokens(): readonly SwapToken[] {
    return this.tokens
  }

  prepareCacheStorage(): ReturnType<typeof cleanRetiredStoreCaches> {
    return (this.cacheStartup ??= cleanRetiredStoreCaches(this.cache))
  }

  async readOneClickCatalog(options: OneClickCatalogRequestOptions = {}): Promise<unknown> {
    const response =
      options.fetcher || options.timeoutMs !== undefined
        ? await fetchOneClickTokenCatalog(options)
        : await this.readSharedOneClickResponse()
    if (options.maxBytes !== undefined && response.byteLength > options.maxBytes) {
      throw new FetchResponseTooLargeError(options.maxBytes)
    }
    return response.value
  }

  private readSharedOneClickResponse(): Promise<OneClickCatalogResponse> {
    const now = Date.now()
    const cached = this.sourceRequest
    if (cached && now < cached.nextRequestAt) return cached.response

    const response = fetchOneClickTokenCatalog()
    const pending = { response, nextRequestAt: Infinity }
    this.sourceRequest = pending
    const complete = () => {
      pending.nextRequestAt = now + ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS
    }
    void response.then(complete, complete)
    return response
  }

  private hydrate(): Promise<void> {
    return (this.hydration ??= this.prepareCacheStorage().then(snapshot => {
      this.cacheStartup = undefined
      if (!snapshot) return
      this.baseTokens = snapshot.tokens
      this.tokens = this.baseTokens
      this.fetchedAt = snapshot.fetchedAt
      for (const [key, state] of Object.entries(snapshot.iconRefreshState ?? {})) {
        this.iconAttempts.set(key, state)
      }
      for (const token of snapshot.tokens) {
        if (token.coingeckoId && token.coingeckoIcon) {
          this.coinGeckoIcons.set(token.coingeckoId, token.coingeckoIcon)
        }
      }
      this.onPriceTokensChanged?.()
    }))
  }

  private persist(): Promise<void> {
    return this.writes.run(() =>
      this.cache.put(this.baseTokens, this.fetchedAt, Object.fromEntries(this.iconAttempts))
    )
  }

  async read(): Promise<readonly SwapToken[]> {
    assertMainnetProtocolFeature('Swap')
    await this.hydrate()
    if (this.tokens.length > 0) return this.tokens
    return this.refresh()
  }

  async refresh(force = false): Promise<readonly SwapToken[]> {
    assertMainnetProtocolFeature('Swap')
    await this.hydrate()
    void chrome.alarms?.create(SWAP_CATALOG_REFRESH_ALARM, { periodInMinutes: 5 }).catch(() => {})
    if (!force && this.tokens.length > 0 && Date.now() - this.fetchedAt < CATALOG_TTL_MS) {
      void this.refreshIcons().catch(() => {})
      return this.tokens
    }
    if (Date.now() < this.retryAt) {
      if (!force && this.tokens.length > 0) return this.tokens
      throw new Error('Token list is temporarily unavailable. Please try again shortly.')
    }

    try {
      return await this.requests.run(async () => {
        try {
          const tokens = parseSwapTokenCatalogResponse(await this.readOneClickCatalog())
          this.baseTokens = this.enrichCoinGeckoIcons(tokens)
          this.applyRheaIcons()
          this.fetchedAt = Date.now()
          this.retryAt = 0
          this.onPriceTokensChanged?.()
          await this.persist().catch(() => {})
          void this.refreshIcons().catch(() => {})
          return this.tokens
        } catch (error) {
          this.retryAt = Date.now() + ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS
          throw error
        }
      })
    } catch (error) {
      if (!force && this.tokens.length > 0) return this.tokens
      throw error
    }
  }

  refreshIcons(): Promise<void> {
    return this.icons.run(async () => {
      await this.hydrate()
      const now = Date.now()
      const chains = [...new Set(this.baseTokens.map(token => token.blockchain))].filter(
        chain => !this.rheaIcons.has(chain)
      )
      const ids = [...new Set(this.tokens.map(token => token.coingeckoId))]
        .filter((id): id is string =>
          Boolean(id && !id.startsWith('custom:') && this.iconDue(`coingecko:${id}`, now))
        )
        .slice(0, MAX_COINGECKO_ICON_COUNT)
      if (chains.length === 0 && ids.length === 0) return

      await Promise.all([this.refreshRheaIcons(chains), this.refreshCoinGeckoIcons(ids)])
      if (ids.length > 0) this.baseTokens = this.enrichCoinGeckoIcons(this.baseTokens)
      const previous = this.tokens
      this.applyRheaIcons()
      if (
        this.tokens.some(
          (token, index) =>
            token.icon !== previous[index]?.icon ||
            token.coingeckoIcon !== previous[index]?.coingeckoIcon
        )
      ) {
        void chrome.runtime
          ?.sendMessage({ type: 'SWAP_TOKEN_CATALOG_ICONS_UPDATED' })
          .catch(() => {})
      }
      if (ids.length > 0) await this.persist()
    })
  }

  private iconDue(key: string, now: number): boolean {
    return (this.iconAttempts.get(key)?.nextAttemptAt ?? 0) <= now
  }

  private recordIconAttempt(key: string, succeeded: boolean): void {
    const failures = succeeded ? 0 : Math.min((this.iconAttempts.get(key)?.failures ?? 0) + 1, 5)
    this.iconAttempts.set(key, {
      failures,
      nextAttemptAt:
        Date.now() +
        (succeeded
          ? ICON_CACHE_TTL_MS
          : Math.min(ICON_RETRY_DELAY_MS * 2 ** (failures - 1), 60 * 60_000))
    })
  }

  private async refreshRheaIcons(chains: readonly string[]): Promise<void> {
    const queue = chains.values()
    await Promise.all(
      Array.from({ length: Math.min(3, chains.length) }, async () => {
        for (const chain of queue) {
          try {
            this.rheaIcons.set(chain, await fetchRheaTokenIcons(chain))
          } catch {}
        }
      })
    )
  }

  private async refreshCoinGeckoIcons(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return
    try {
      const icons = await fetchCoinGeckoTokenIcons(ids)
      for (const [id, image] of icons) this.coinGeckoIcons.set(id, image)
      for (const id of ids) this.recordIconAttempt(`coingecko:${id}`, true)
    } catch {
      for (const id of ids) this.recordIconAttempt(`coingecko:${id}`, false)
    }
  }

  private applyRheaIcons(): void {
    this.tokens = Object.freeze(
      this.baseTokens.map(token => {
        const icon = this.rheaIcons.get(token.blockchain)?.get(token.assetId)
        return icon && icon !== token.icon ? { ...token, icon } : token
      })
    )
  }

  private enrichCoinGeckoIcons(tokens: readonly SwapToken[]): readonly SwapToken[] {
    const previous = new Map(this.baseTokens.map(token => [token.assetId, token]))
    return Object.freeze(
      tokens.map(token => ({
        ...token,
        icon: token.icon ?? previous.get(token.assetId)?.icon ?? null,
        coingeckoIcon: token.coingeckoId
          ? (this.coinGeckoIcons.get(token.coingeckoId) ??
            token.coingeckoIcon ??
            previous.get(token.assetId)?.coingeckoIcon ??
            null)
          : null
      }))
    )
  }
}

export const backgroundSwapTokenCatalog = new BackgroundSwapTokenCatalog()
