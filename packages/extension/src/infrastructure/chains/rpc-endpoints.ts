import {
  SETTINGS_STORAGE_KEY,
  decodePersistedWalletSettings,
  resolvePersistedNetworkChainEndpointSettings,
  resolvePersistedNetworkMode
} from '@/lib/wallet-settings-storage'
import type { Network } from '@/types'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  fetchRpcRegistry,
  parseRpcRegistryDocument,
  setActiveRpcRegistryDocument
} from './rpc-registry-client'
import { setActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  RPC_DEFAULT_ENDPOINTS,
  RPC_ENDPOINT_GROUPS,
  type RpcEndpointChain,
  type RpcEndpointGroup,
  type RpcEndpointId,
  type RpcEndpointOption
} from '@/config/rpc-endpoints'

export type RpcEndpointPreferences = Record<RpcEndpointChain, RpcEndpointId>

export const DEFAULT_RPC_ENDPOINT_PREFERENCES: RpcEndpointPreferences = {
  zcash: RPC_DEFAULT_ENDPOINTS.zcash.mainnet.id
}

let activeRpcNetwork: Network = 'mainnet'

function getBundledZcashRpcOptions(network: Network): RpcEndpointOption[] {
  return network === 'mainnet'
    ? RPC_ENDPOINT_GROUPS[0].options
    : [RPC_DEFAULT_ENDPOINTS.zcash[network]]
}

function ensureRuntimeRpcGroups(): void {
  if (activeRpcNetwork === DEFAULT_NETWORK) return
  activeRpcNetwork = DEFAULT_NETWORK
  setRpcEndpointGroups([
    {
      chain: 'zcash',
      label: DEFAULT_NETWORK === 'testnet' ? 'Zcash Testnet' : 'Zcash',
      iconChain: 'zec',
      options: getBundledZcashRpcOptions(DEFAULT_NETWORK)
    }
  ])
}

let activeRpcEndpointGroups = cloneRpcEndpointGroups(RPC_ENDPOINT_GROUPS)
let rpcEndpointOptionsByChain = buildOptionsByChain(activeRpcEndpointGroups)
const RETIRED_ZCASH_RPC_URLS = new Set([
  'https://zcash-wallet-grpc-self.deltarpc.com',
  'https://zcash-mainnet.chainsafe.dev'
])

function buildOptionsByChain(groups: RpcEndpointGroup[]) {
  return groups.reduce(
    (acc, group) => {
      acc[group.chain] = group.options
      return acc
    },
    {} as Record<RpcEndpointChain, RpcEndpointOption[]>
  )
}

function cloneRpcEndpointGroups(groups: RpcEndpointGroup[]): RpcEndpointGroup[] {
  return groups.map(group => ({ ...group, options: group.options.map(option => ({ ...option })) }))
}

function setRpcEndpointGroups(groups: RpcEndpointGroup[]): void {
  activeRpcEndpointGroups = cloneRpcEndpointGroups(groups)
  rpcEndpointOptionsByChain = buildOptionsByChain(activeRpcEndpointGroups)
}

export function getRpcEndpointGroups(): RpcEndpointGroup[] {
  ensureRuntimeRpcGroups()
  return cloneRpcEndpointGroups(activeRpcEndpointGroups)
}

function getRpcEndpointPreferences(): RpcEndpointPreferences {
  return { zcash: getPreferredRpcEndpointOption('zcash').id }
}

export function getRpcEndpointOptions(chain: RpcEndpointChain): RpcEndpointOption[] {
  ensureRuntimeRpcGroups()
  return [...(rpcEndpointOptionsByChain[chain] || [])]
}

export function getPreferredRpcEndpointOption(chain: RpcEndpointChain): RpcEndpointOption {
  const [resolved] = getRpcEndpointOptions(chain)
  if (!resolved) throw new Error(`No RPC endpoints configured for ${chain}`)
  return resolved
}

export function getZcashRpcUrlsForNetwork(network: Network, bundledUrl: string): string[] {
  if (network !== DEFAULT_NETWORK) return [bundledUrl]
  return [...new Set(getRpcEndpointOptions('zcash').map(option => option.url))]
}

export const RPC_REGISTRY_CACHE_KEY = 'rpc_registry_cache_v1'
const RPC_REGISTRY_TIMING_KEY = 'rpc_registry_refresh_v1'

function syncChainSettings(raw: unknown): void {
  const network = resolvePersistedNetworkMode(
    raw,
    typeof __NETWORK_MODE__ === 'string' && __NETWORK_MODE__ === 'testnet' ? 'testnet' : 'mainnet'
  )
  setActiveChainEndpointSettings(resolvePersistedNetworkChainEndpointSettings(raw, network))
}

async function loadStoredChainSettings(): Promise<void> {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  syncChainSettings(stored[SETTINGS_STORAGE_KEY])
}

function applyRegistryGroups(registry: ReturnType<typeof parseRpcRegistryDocument>): void {
  ensureRuntimeRpcGroups()
  if (!registry) return
  setActiveRpcRegistryDocument(registry)
  const zcash = registry.chains.find(
    chain =>
      chain.chain === 'zcash' &&
      chain.network === DEFAULT_NETWORK &&
      chain.probe === 'zcash-lightwalletd-grpc-web'
  )
  const endpoints = zcash?.endpoints.filter(endpoint => !RETIRED_ZCASH_RPC_URLS.has(endpoint.url))

  setRpcEndpointGroups([
    {
      chain: 'zcash',
      label: zcash?.label ?? (DEFAULT_NETWORK === 'testnet' ? 'Zcash Testnet' : 'Zcash'),
      iconChain: zcash?.iconChain ?? 'zec',
      options: endpoints?.length ? endpoints : getBundledZcashRpcOptions(DEFAULT_NETWORK)
    }
  ])
}

async function loadCachedRegistryGroups(): Promise<void> {
  const cached: Record<string, unknown> = await chrome.storage.local
    .get(RPC_REGISTRY_CACHE_KEY)
    .catch(() => ({}))
  applyRegistryGroups(parseRpcRegistryDocument(cached[RPC_REGISTRY_CACHE_KEY]))
}

async function refreshRegistryGroups(): Promise<void> {
  const stored = await chrome.storage.local
    .get([RPC_REGISTRY_CACHE_KEY, RPC_REGISTRY_TIMING_KEY])
    .catch(() => ({}) as Record<string, unknown>)
  const cached = parseRpcRegistryDocument(stored[RPC_REGISTRY_CACHE_KEY])
  const timing = stored[RPC_REGISTRY_TIMING_KEY] as
    | { successAt?: unknown; attemptAt?: unknown }
    | undefined
  const recent = (value: unknown, ttl: number) =>
    typeof value === 'number' && Date.now() >= value && Date.now() - value < ttl
  if (cached && recent(timing?.successAt, 5 * 60_000)) {
    applyRegistryGroups(cached)
    return
  }
  if (recent(timing?.attemptAt, 60_000)) {
    applyRegistryGroups(cached)
    return
  }
  await chrome.storage.local
    .set({ [RPC_REGISTRY_TIMING_KEY]: { attemptAt: Date.now() } })
    .catch(() => {})
  try {
    const registry = await fetchRpcRegistry()
    await chrome.storage.local
      .set({
        [RPC_REGISTRY_CACHE_KEY]: registry,
        [RPC_REGISTRY_TIMING_KEY]: { successAt: Date.now(), attemptAt: Date.now() }
      })
      .catch(() => {})
    applyRegistryGroups(registry)
  } catch {
    applyRegistryGroups(cached)
  }
}

export async function syncActiveRpcEndpointPreferencesFromStorage(): Promise<RpcEndpointPreferences> {
  await Promise.all([loadStoredChainSettings().catch(() => {}), loadCachedRegistryGroups()])
  return getRpcEndpointPreferences()
}

let loadPromise: Promise<RpcEndpointPreferences> | null = null

/**
 * Loads manual overrides and the cached registry before creating wallet cores.
 */
export function ensureRpcEndpointPreferencesLoaded(): Promise<RpcEndpointPreferences> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return Promise.resolve(getRpcEndpointPreferences())
  }
  if (!loadPromise) {
    loadPromise = syncActiveRpcEndpointPreferencesFromStorage()
  }
  return loadPromise.then(getRpcEndpointPreferences)
}

let registryRefreshPromise: Promise<RpcEndpointPreferences> | null = null

/** Refreshes the ordered endpoint pool without delaying wallet startup. */
export function refreshRpcEndpointRegistry(): Promise<RpcEndpointPreferences> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return Promise.resolve(getRpcEndpointPreferences())
  }
  if (!registryRefreshPromise) {
    const refresh = (async () => {
      await ensureRpcEndpointPreferencesLoaded()
      await refreshRegistryGroups()
      return getRpcEndpointPreferences()
    })().catch(() => syncActiveRpcEndpointPreferencesFromStorage())
    registryRefreshPromise = refresh
    const clear = () => {
      if (registryRefreshPromise === refresh) registryRefreshPromise = null
    }
    void refresh.then(clear, clear)
  }
  return registryRefreshPromise
}

// Kick off the initial read in any chrome context (popup/background/offscreen).
// Guarded because this module is also reachable from the Web Worker bundle
// where chrome APIs are unavailable.
if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  syncActiveRpcEndpointPreferencesFromStorage().catch(() => {})

  // Keep every extension context in sync when the preference changes elsewhere
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return
    const change = changes[SETTINGS_STORAGE_KEY]
    if (!change) return
    const settings = decodePersistedWalletSettings(change.newValue)
    if (!settings) return
    try {
      syncChainSettings(change.newValue)
    } catch {
      return
    }
  })
}
