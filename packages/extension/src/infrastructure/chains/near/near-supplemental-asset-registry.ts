import {
  createAssetRegistry,
  type AssetDefinitionInput,
  type AssetRegistry,
  type AssetRegistryEntry,
  type ChainRegistry
} from '@/core/chains/registry'
import type { ChainId } from '@/core/chains/domain'
import { encodeNearContractReference } from '@/core/chains/near/near-portfolio-assets'

export interface NearSupplementalAssetRegistry extends AssetRegistry {
  includeDiscovered(definitions: readonly AssetDefinitionInput[]): void
}

function definitionAssetId(definition: AssetDefinitionInput): string {
  return `${definition.chainId}/${definition.namespace}:${encodeNearContractReference(definition.reference)}`
}

function withIconOverride(
  entry: AssetRegistryEntry | undefined,
  iconOverrides: ReadonlyMap<string, string>
): AssetRegistryEntry | undefined {
  if (!entry || entry.metadata.iconUrl) return entry
  const iconUrl = iconOverrides.get(entry.asset.id)
  if (!iconUrl) return entry
  return Object.freeze({
    ...entry,
    metadata: Object.freeze({ ...entry.metadata, iconUrl })
  })
}

export function createNearSupplementalAssetRegistry(
  base: AssetRegistry,
  chains: ChainRegistry
): NearSupplementalAssetRegistry {
  let discoveredDefinitions: AssetDefinitionInput[] = []
  let discovered = createAssetRegistry(chains, [])
  const iconOverrides = new Map<string, string>()
  const present = (entry: AssetRegistryEntry | undefined) => withIconOverride(entry, iconOverrides)
  const presentAll = (entries: readonly AssetRegistryEntry[]) =>
    Object.freeze(
      entries.flatMap(entry => {
        const presented = present(entry)
        return presented ? [presented] : []
      })
    )
  return {
    list: chainId => presentAll(base.list(chainId)),
    listQuarantined: (chainId?: ChainId) =>
      presentAll([...base.listQuarantined(chainId), ...discovered.listQuarantined(chainId)]),
    get: assetId => present(base.get(assetId) ?? discovered.get(assetId)),
    resolve: assetId => {
      const entry = present(base.get(assetId) ?? discovered.get(assetId))
      return entry ?? base.resolve(assetId)
    },
    inspect: assetId => present(base.inspect(assetId) ?? discovered.inspect(assetId)),
    includeDiscovered(definitions) {
      const seen = new Set<string>()
      const additions = definitions.filter(definition => {
        const assetId = definitionAssetId(definition)
        const existing = base.inspect(assetId) ?? discovered.inspect(assetId)
        const iconUrl = definition.metadata.iconUrl
        if (existing) {
          if (iconUrl && !existing.metadata.iconUrl) iconOverrides.set(existing.asset.id, iconUrl)
          return false
        }
        if (seen.has(assetId)) return false
        seen.add(assetId)
        return true
      })
      if (additions.length === 0) return
      discoveredDefinitions = [...discoveredDefinitions, ...additions]
      discovered = createAssetRegistry(chains, discoveredDefinitions)
    }
  }
}
