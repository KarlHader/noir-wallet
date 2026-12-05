import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import {
  NYM_CATEGORY_GROUPS,
  NYM_ROUTE_GROUPS,
  isNymRouteGroup,
  nymPrewarmOrigins,
  nymRouteGroupSwitches,
  nymRouteSwitches,
  parseNymRouteGroupSwitches,
  parseNymRouteSwitches,
  type NymRouteGroup,
  type NymRouting
} from '@/core/nym/private-broadcast-protocol'
import {
  decodePersistedWalletSettings,
  patchStoredWalletSettings,
  SETTINGS_STORAGE_KEY
} from '@/lib/wallet-settings-storage'

const NYM_PRIVATE_BROADCAST_SETTING = 'nymPrivateBroadcastEnabled'
/** The request groups the user routes through Nym once the main switch is on. */
const NYM_ROUTED_GROUPS_SETTING = 'nymRoutedGroups'

/** Settings the background commits; page snapshots of the wallet settings do not carry them. */
export const NYM_BACKGROUND_SETTINGS = Object.freeze([
  NYM_PRIVATE_BROADCAST_SETTING,
  NYM_ROUTED_GROUPS_SETTING
])

const NOTHING_ROUTED: NymRouting = Object.freeze({
  enabled: false,
  routes: nymRouteSwitches(() => false),
  groups: nymRouteGroupSwitches(() => false)
})

/**
 * The user's choice to route requests through Nym; off until they turn it on. Unreadable
 * settings or a malformed value throw, so callers block the request instead of sending it
 * directly.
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
 * The per-chain activity groups an earlier build saved. Any of them turns the one activity
 * group on, so a history the user chose to hide never starts going out directly.
 */
const EARLIER_HISTORY_GROUPS: ReadonlySet<string> = new Set([
  'zcashHistory',
  'evmHistory',
  'bitcoinHistory',
  'solanaHistory',
  'nearHistory'
])

/**
 * The groups the user routes through Nym. Turning the main switch on saves every group, and
 * the user turns off the ones to send directly. A malformed value throws like the main switch, so
 * callers block the request instead of sending it directly. A name that is not a group routes
 * nothing, so it is dropped.
 */
function parseNymRoutedGroups(raw: unknown): NymRouteGroup[] {
  const state = decodePersistedWalletSettings(raw)
  if (raw !== undefined && raw !== null && state === null) {
    throw new Error('Persisted wallet settings are corrupted')
  }
  const value = state?.[NYM_ROUTED_GROUPS_SETTING]
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(name => typeof name === 'string')) {
    throw new Error('Persisted Nym route groups are invalid')
  }
  return value
    .map(name => (EARLIER_HISTORY_GROUPS.has(name) ? 'history' : name))
    .filter(isNymRouteGroup)
}

/**
 * The user's whole Nym choice. Each Zcash category follows its group, and a category the
 * build leaves direct stays direct.
 */
export function parseNymRouting(raw: unknown): NymRouting {
  const routed = parseNymRoutedGroups(raw)
  const groups = nymRouteGroupSwitches(group => routed.includes(group))
  return {
    enabled: parseNymPrivateBroadcastEnabled(raw),
    routes: nymRouteSwitches(
      category => NYM_PRIVATE_BROADCAST.routes[category] && groups[NYM_CATEGORY_GROUPS[category]]
    ),
    groups
  }
}

/** Nothing is routed in a build without the tunnel. */
export async function readNymRouting(): Promise<NymRouting> {
  if (!NYM_PRIVATE_BROADCAST.available) return NOTHING_ROUTED
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return parseNymRouting(stored[SETTINGS_STORAGE_KEY])
}

/** Callers serialize this with their other settings writes; it rewrites the stored list. */
export async function writeNymRouteGroup(
  group: NymRouteGroup,
  routed: boolean
): Promise<NymRouting> {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  const chosen = parseNymRoutedGroups(stored[SETTINGS_STORAGE_KEY]).filter(name => name !== group)
  if (routed) chosen.push(group)
  await patchStoredWalletSettings({
    [NYM_ROUTED_GROUPS_SETTING]: NYM_ROUTE_GROUPS.filter(name => chosen.includes(name))
  })
  return readNymRouting()
}

/** Whether requests are routed through Nym: the tunnel is packaged and the user turned it on. */
export async function readNymPrivateBroadcastEnabled(): Promise<boolean> {
  if (!NYM_PRIVATE_BROADCAST.available) return false
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return parseNymPrivateBroadcastEnabled(stored[SETTINGS_STORAGE_KEY])
}

/**
 * Turning Nym on routes every group, in the same write, so the switch never leaves the user
 * with nothing routed. Turning it off leaves the saved groups as they are.
 */
export async function writeNymPrivateBroadcastEnabled(enabled: boolean): Promise<void> {
  await patchStoredWalletSettings({
    [NYM_PRIVATE_BROADCAST_SETTING]: enabled,
    ...(enabled ? { [NYM_ROUTED_GROUPS_SETTING]: [...NYM_ROUTE_GROUPS] } : {})
  })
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
  const groups = parseNymRouteGroupSwitches(result.groups)
  if (result.success !== true || typeof result.enabled !== 'boolean' || !routes || !groups) {
    throw new Error('Private broadcast preference is unavailable')
  }
  return { enabled: result.enabled, routes, groups }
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
