import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import {
  NYM_ROUTE_CATEGORIES,
  isNymRouteCategory,
  nymPrewarmOrigins,
  nymRouteSwitches,
  parseNymRouteSwitches,
  type NymRouteCategory,
  type NymRouting
} from '@/core/nym/private-broadcast-protocol'
import {
  decodePersistedWalletSettings,
  patchStoredWalletSettings,
  SETTINGS_STORAGE_KEY
} from '@/lib/wallet-settings-storage'

const NYM_PRIVATE_BROADCAST_SETTING = 'nymPrivateBroadcastEnabled'
/** Experimental: the request categories the user sends directly while Nym routing is on. */
const NYM_DIRECT_CATEGORIES_SETTING = 'nymDirectCategories'

/** Settings the background commits; page snapshots of the wallet settings do not carry them. */
export const NYM_BACKGROUND_SETTINGS = Object.freeze([
  NYM_PRIVATE_BROADCAST_SETTING,
  NYM_DIRECT_CATEGORIES_SETTING
])

const NO_ROUTES = nymRouteSwitches(() => false)

/**
 * The user's choice to route Zcash broadcasts through Nym; off until they turn it on.
 * Unreadable settings or a malformed value throw, so callers block the request instead of
 * sending it directly.
 */
export function parseNymPrivateBroadcastEnabled(raw: unknown): boolean {
  const state = decodePersistedWalletSettings(raw)
  if (raw !== undefined && raw !== null && state === null) {
    throw new Error('Persisted wallet settings are corrupted')
  }
  const value = state?.[NYM_PRIVATE_BROADCAST_SETTING]
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw new Error('Persisted Nym broadcast preference is invalid')
  return value
}

/**
 * The categories the user sends directly; none until they turn one off. A malformed value
 * throws like the main switch does, so callers block the request instead of sending it directly.
 */
function parseNymDirectCategories(raw: unknown): NymRouteCategory[] {
  const state = decodePersistedWalletSettings(raw)
  if (raw !== undefined && raw !== null && state === null) {
    throw new Error('Persisted wallet settings are corrupted')
  }
  const value = state?.[NYM_DIRECT_CATEGORIES_SETTING]
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(isNymRouteCategory)) {
    throw new Error('Persisted Nym route categories are invalid')
  }
  return value
}

/** The user's whole Nym choice. A category the build leaves direct stays direct. */
export function parseNymRouting(raw: unknown): NymRouting {
  const direct = parseNymDirectCategories(raw)
  return {
    enabled: parseNymPrivateBroadcastEnabled(raw),
    routes: nymRouteSwitches(
      category => NYM_PRIVATE_BROADCAST.routes[category] && !direct.includes(category)
    )
  }
}

/** Nothing is routed in a build without the tunnel. */
export async function readNymRouting(): Promise<NymRouting> {
  if (!NYM_PRIVATE_BROADCAST.available) return { enabled: false, routes: NO_ROUTES }
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return parseNymRouting(stored[SETTINGS_STORAGE_KEY])
}

/** Callers serialize this with their other settings writes; it rewrites the stored list. */
export async function writeNymRouteCategory(
  category: NymRouteCategory,
  routed: boolean
): Promise<NymRouting> {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  const direct = parseNymDirectCategories(stored[SETTINGS_STORAGE_KEY]).filter(
    name => name !== category
  )
  if (!routed) direct.push(category)
  await patchStoredWalletSettings({
    [NYM_DIRECT_CATEGORIES_SETTING]: NYM_ROUTE_CATEGORIES.filter(name => direct.includes(name))
  })
  return readNymRouting()
}

/** Whether requests are routed through Nym: the tunnel is packaged and the user turned it on. */
export async function readNymPrivateBroadcastEnabled(): Promise<boolean> {
  if (!NYM_PRIVATE_BROADCAST.available) return false
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return parseNymPrivateBroadcastEnabled(stored[SETTINGS_STORAGE_KEY])
}

export async function writeNymPrivateBroadcastEnabled(enabled: boolean): Promise<void> {
  await patchStoredWalletSettings({ [NYM_PRIVATE_BROADCAST_SETTING]: enabled })
}

/** The offscreen document has no storage access and asks the background before each request. */
export async function readNymRoutingFromBackground(): Promise<NymRouting> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GET_NYM_PRIVATE_BROADCAST_ENABLED'
  })
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('Private broadcast preference is unavailable')
  }
  const result = response as Record<string, unknown>
  const routes = parseNymRouteSwitches(result.routes)
  if (result.success !== true || typeof result.enabled !== 'boolean' || !routes) {
    throw new Error('Private broadcast preference is unavailable')
  }
  return { enabled: result.enabled, routes }
}

/** Destinations to prove before a broadcast, as the background resolves them; empty while off. */
export async function readNymPrewarmOriginsFromBackground(): Promise<string[]> {
  const response: unknown = await chrome.runtime.sendMessage({ type: 'GET_NYM_PREWARM_ORIGINS' })
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('Private broadcast destinations are unavailable')
  }
  const result = response as Record<string, unknown>
  if (result.success !== true || !Array.isArray(result.origins)) {
    throw new Error('Private broadcast destinations are unavailable')
  }
  return nymPrewarmOrigins(result.origins)
}
