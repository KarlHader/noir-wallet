import type { Network } from '@/types'

let resetGeneration = 0
let resetInProgress = false
const pendingMutations = new Set<Promise<void>>()

export function getAssetPriceCacheStorageKey(network: Network, key: string): string {
  return `asset-prices:${network}:${key}`
}

export async function resetAssetPriceCacheStorage(keys: string[]): Promise<void> {
  resetInProgress = true
  resetGeneration += 1
  try {
    await Promise.allSettled(pendingMutations)
    await chrome.storage.local.remove(keys)
  } finally {
    resetInProgress = false
  }
}

export class ChromeAssetPriceCacheScope {
  private readonly generation = resetGeneration
  private readonly createdDuringReset = resetInProgress

  constructor(
    private readonly network: Network,
    private readonly isCurrent: () => boolean = () => true
  ) {}

  async read(key: string): Promise<unknown> {
    const scopedKey = getAssetPriceCacheStorageKey(this.network, key)
    return (await chrome.storage.local.get(scopedKey))[scopedKey]
  }

  async write(key: string, value: unknown): Promise<void> {
    await this.mutate(() =>
      chrome.storage.local.set({ [getAssetPriceCacheStorageKey(this.network, key)]: value })
    )
  }

  async remove(key: string): Promise<void> {
    await this.mutate(() =>
      chrome.storage.local.remove(getAssetPriceCacheStorageKey(this.network, key))
    )
  }

  repository<Snapshot>(key: string, parse: (value: unknown) => Snapshot | null) {
    return {
      get: async () => parse((await this.read(key)) ?? null),
      put: (snapshot: Snapshot) => this.write(key, snapshot)
    }
  }

  private async mutate(mutation: () => Promise<void>): Promise<void> {
    if (
      resetInProgress ||
      this.createdDuringReset ||
      this.generation !== resetGeneration ||
      !this.isCurrent()
    ) {
      return
    }
    const pending = mutation()
    pendingMutations.add(pending)
    try {
      await pending
    } finally {
      pendingMutations.delete(pending)
    }
  }
}
