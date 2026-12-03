import { DedupPromise } from '@/lib/async-utils'
import {
  readFourMemeConfig,
  readFourMemeToken,
  type FourMemeToken
} from '@/services/market/four-meme'

const BSC_ASSET = /^eip155:56\/erc20:(0x[0-9a-fA-F]{40})$/
const CACHE_TTL_MS = 60_000
const MAXIMUM_CACHE_ENTRIES = 512

export class FourMemeMarketClient {
  private readonly fetcher: typeof fetch | undefined
  private readonly now: () => number
  private readonly cache = new Map<string, { value: FourMemeToken | null; expiresAt: number }>()
  private readonly pending = new Map<string, DedupPromise<FourMemeToken | null>>()
  private configCache: { value: readonly unknown[]; expiresAt: number } | null = null
  private readonly configGate = new DedupPromise<readonly unknown[] | null>()

  constructor(options: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.fetcher = options.fetch
    this.now = options.now ?? Date.now
  }

  async getToken(assetId: string): Promise<FourMemeToken | null> {
    const match = BSC_ASSET.exec(assetId)
    if (!match) return null
    const address = match[1].toLowerCase()
    const canonicalId = `eip155:56/erc20:${address}`
    const now = this.now()
    if (!Number.isSafeInteger(now) || now < 0) return null
    const cached = this.cache.get(canonicalId)
    if (cached && cached.expiresAt > now) return cached.value
    let gate = this.pending.get(canonicalId)
    if (!gate) {
      gate = new DedupPromise<FourMemeToken | null>()
      this.pending.set(canonicalId, gate)
    }
    try {
      return await gate.run(async () => {
        try {
          const { value, cacheable } = await readFourMemeToken(
            canonicalId,
            address,
            now,
            () => this.readConfig(),
            this.fetcher
          )
          if (cacheable) {
            this.cache.delete(canonicalId)
            this.cache.set(canonicalId, { value, expiresAt: now + CACHE_TTL_MS })
            if (this.cache.size > MAXIMUM_CACHE_ENTRIES) {
              const oldest = this.cache.keys().next().value
              if (oldest !== undefined) this.cache.delete(oldest)
            }
          }
          return value
        } catch {
          return null
        }
      })
    } finally {
      if (!gate.isPending && this.pending.get(canonicalId) === gate) {
        this.pending.delete(canonicalId)
      }
    }
  }

  private async readConfig(): Promise<readonly unknown[] | null> {
    if (this.configCache && this.configCache.expiresAt > this.now()) return this.configCache.value
    return this.configGate.run(async () => {
      const value = await readFourMemeConfig(this.fetcher)
      if (value !== null) this.configCache = { value, expiresAt: this.now() + CACHE_TTL_MS }
      return value
    })
  }
}
