import type { NymRouteCategory, NymRouting } from '@/core/nym/private-broadcast-protocol'
import {
  readNymRouting,
  writeNymPrivateBroadcastEnabled,
  writeNymRouteCategory
} from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { SerialTaskQueue } from '@/lib/async-utils'

/** The categories whose requests share the ZeroIndexer send timeout held by the Worker. */
const SEND_TIMEOUT_CATEGORIES: ReadonlySet<NymRouteCategory> = new Set([
  'broadcast',
  'transactionLookup'
])

interface NymRoutingSettingsOptions {
  /**
   * Brings the Worker's ZeroIndexer send timeout in line with the saved choice. It waits for
   * the wallet's running operation, which may be a sync batch, so no reply waits for it.
   */
  applySendTimeout(): Promise<unknown>
  closeTunnel(): Promise<unknown>
}

/**
 * Saves the user's Nym routing choices for the settings page. A saved choice already applies
 * to the next request, since every request reads it again; the Worker's send timeout follows
 * in the background.
 */
export function createNymRoutingSettings(options: NymRoutingSettingsOptions) {
  // Serializes the category list's read-modify-write without waiting for the Worker.
  const writes = new SerialTaskQueue()
  let applying = false
  let savedSinceApplyStarted = false

  // One update runs at a time; a save that lands while it runs is covered by one more run.
  function scheduleSendTimeout(): void {
    if (applying) {
      savedSinceApplyStarted = true
      return
    }
    applying = true
    void (async () => {
      do {
        savedSinceApplyStarted = false
        await options.applySendTimeout().catch(() => undefined)
      } while (savedSinceApplyStarted)
      applying = false
    })()
  }

  return {
    setEnabled(enabled: boolean): Promise<NymRouting> {
      return writes.run(async () => {
        await writeNymPrivateBroadcastEnabled(enabled)
        scheduleSendTimeout()
        if (!enabled) void options.closeTunnel().catch(() => undefined)
        return readNymRouting()
      })
    },
    setCategory(category: NymRouteCategory, routed: boolean): Promise<NymRouting> {
      return writes.run(async () => {
        const routing = await writeNymRouteCategory(category, routed)
        if (SEND_TIMEOUT_CATEGORIES.has(category)) scheduleSendTimeout()
        return routing
      })
    }
  }
}
