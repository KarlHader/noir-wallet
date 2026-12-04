export interface HardwareSignSurface {
  readonly id: number
  readonly url: string
}

export interface PendingHardwareSignSurface extends HardwareSignSurface {
  readonly expiresAt: number
}

type HardwareSignEnd = 'closed' | 'navigated' | 'expired' | 'aborted'

/** Keep panel-origin signing alive without replacing the tab that owns the panel. */
export async function launchHardwareSignSurface(
  url: string,
  fromSidePanel = false
): Promise<chrome.tabs.Tab & { id: number }> {
  const [origin] = fromSidePanel
    ? await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
    : []
  const tab = await chrome.tabs.create({
    url,
    active: true,
    ...(origin?.id !== undefined && { windowId: origin.windowId, openerTabId: origin.id })
  })
  if (typeof tab.id === 'number') return { ...tab, id: tab.id }
  throw new Error('Hardware signing tab opened without an ID')
}

export function waitForHardwareSignSurfaceEnd(
  surface: PendingHardwareSignSurface,
  signal: AbortSignal
): Promise<HardwareSignEnd> {
  if (signal.aborted) return Promise.resolve('aborted')
  if (surface.expiresAt <= Date.now()) return Promise.resolve('expired')

  return new Promise(resolve => {
    let finished = false
    let loaded = false
    const finish = (reason: HardwareSignEnd) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      chrome.tabs.onRemoved.removeListener(onRemoved)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      signal.removeEventListener('abort', onAbort)
      resolve(reason)
    }
    const onAbort = () => finish('aborted')
    const onRemoved = (tabId: number) => {
      if (tabId === surface.id) finish('closed')
    }
    const checkTab = (tab: chrome.tabs.Tab, change?: chrome.tabs.TabChangeInfo) => {
      const url = change?.url ?? tab.pendingUrl ?? tab.url
      if ((url !== undefined && url !== surface.url) || (loaded && change?.status === 'loading')) {
        finish('navigated')
      }
      if (tab.status === 'complete') loaded = true
    }
    const onUpdated = (tabId: number, change: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
      if (tabId === surface.id) checkTab(tab, change)
    }
    const timer = setTimeout(() => finish('expired'), Math.max(0, surface.expiresAt - Date.now()))
    chrome.tabs.onRemoved.addListener(onRemoved)
    chrome.tabs.onUpdated.addListener(onUpdated)
    signal.addEventListener('abort', onAbort, { once: true })
    void chrome.tabs.get(surface.id).then(checkTab, () => finish('closed'))
  })
}

export async function closeHardwareSignSurface(): Promise<void> {
  try {
    const signer = await chrome.tabs.getCurrent()
    if (signer?.active && signer.openerTabId !== undefined) {
      const origin = await chrome.tabs.get(signer.openerTabId)
      if (origin.windowId === signer.windowId) {
        await chrome.tabs.update(signer.openerTabId, { active: true })
      }
    }
  } catch {
  } finally {
    window.close()
  }
}
