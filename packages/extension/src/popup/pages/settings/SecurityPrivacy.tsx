import { Icon } from '@iconify/react'
import { getResponseErrorMessage } from '@/lib/errors'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PageHeader } from '../../components/common/PageHeader'
import { InlineError } from '../../components/common/InlineError'
import { useNavigate } from '../../provider/Router'
import { useNymRoutingPreference } from '../../hooks/useNymRoutingPreference'
import {
  DEFAULT_GOOGLE_ANALYTICS_ENABLED,
  isGoogleAnalyticsEnabled,
  setGoogleAnalyticsEnabled
} from '@/lib/analytics/preferences'
import { Switch } from '@/popup/components/ui/switch'
import { NymBroadcastHelp } from '@/popup/components/zcash/NymBroadcastHelp'
import { NymRouteGroups } from '@/popup/components/zcash/NymRouteGroups'
import { ZcashBroadcastHelp } from '@/popup/components/zcash/ZcashBroadcastHelp'
import { toast } from '@/store/toast-store'
import { SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import { sendZeroIndexerNodeMessage } from '@/popup/services/zero-indexer-node-client'
import { selectedZeroIndexerNodeLabel } from '@/popup/services/zero-indexer-node-model'
import {
  parseZeroIndexerEnabled,
  ZERO_INDEXER_NODES_STORAGE_KEY,
  ZERO_INDEXER_RUNTIME_STORAGE_KEY
} from '@/infrastructure/chains/zero-indexer-preferences'

export function SecurityPrivacy() {
  const { navigate } = useNavigate()
  const [analyticsEnabled, setAnalyticsEnabled] = useState(DEFAULT_GOOGLE_ANALYTICS_ENABLED)
  const [isLoaded, setIsLoaded] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [zeroIndexerEnabled, setZeroIndexerEnabled] = useState(false)
  const [zeroIndexerLoaded, setZeroIndexerLoaded] = useState(false)
  const [zeroIndexerLoading, setZeroIndexerLoading] = useState(false)
  const [zeroIndexerLoadError, setZeroIndexerLoadError] = useState(false)
  const [zeroIndexerSaving, setZeroIndexerSaving] = useState(false)
  const [broadcastNode, setBroadcastNode] = useState('Auto')
  const nymRouting = useNymRoutingPreference()
  // Set when the user turns Nym routing on during this visit, not for a switch found on.
  const [nymJustEnabled, setNymJustEnabled] = useState(false)
  const enabledRevision = useRef(0)
  const enabledLoadRevision = useRef(0)

  const loadZeroIndexerEnabled = useCallback(async () => {
    const requestRevision = ++enabledLoadRevision.current
    const initialRevision = enabledRevision.current
    setZeroIndexerLoading(true)
    setZeroIndexerLoadError(false)
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_ZERO_INDEXER_ENABLED' })
      if (requestRevision !== enabledLoadRevision.current) return
      if (!response?.success || typeof response.enabled !== 'boolean') {
        throw new Error('Could not load private broadcast preference')
      }
      if (enabledRevision.current === initialRevision) setZeroIndexerEnabled(response.enabled)
      setZeroIndexerLoaded(true)
    } catch {
      if (requestRevision === enabledLoadRevision.current) setZeroIndexerLoadError(true)
    } finally {
      if (requestRevision === enabledLoadRevision.current) setZeroIndexerLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void isGoogleAnalyticsEnabled().then(enabled => {
      if (active) {
        setAnalyticsEnabled(enabled)
        setIsLoaded(true)
      }
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    let nodeRevision = 0
    const loadNode = async () => {
      const revision = ++nodeRevision
      try {
        const { status } = await sendZeroIndexerNodeMessage({
          type: 'GET_ZERO_INDEXER_NODE_STATUS'
        })
        if (active && revision === nodeRevision)
          setBroadcastNode(selectedZeroIndexerNodeLabel(status))
      } catch {
        // The node page provides retry and error feedback.
      }
    }
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[SETTINGS_STORAGE_KEY]) {
        enabledRevision.current += 1
        enabledLoadRevision.current += 1
        setZeroIndexerEnabled(parseZeroIndexerEnabled(changes[SETTINGS_STORAGE_KEY].newValue))
        setZeroIndexerLoaded(true)
        setZeroIndexerLoading(false)
        setZeroIndexerLoadError(false)
      }
      if (
        (area === 'local' &&
          (changes[ZERO_INDEXER_NODES_STORAGE_KEY] || changes[ZERO_INDEXER_RUNTIME_STORAGE_KEY])) ||
        (area === 'session' && changes[ZERO_INDEXER_RUNTIME_STORAGE_KEY])
      )
        void loadNode()
    }
    chrome.storage.onChanged.addListener(onChanged)
    void loadZeroIndexerEnabled()
    void loadNode()
    return () => {
      active = false
      enabledLoadRevision.current += 1
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [loadZeroIndexerEnabled])

  const handleZeroIndexerToggle = async () => {
    if (!zeroIndexerLoaded || zeroIndexerSaving) return
    const revision = enabledRevision.current
    setZeroIndexerSaving(true)
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'SET_ZERO_INDEXER_ENABLED',
        enabled: !zeroIndexerEnabled
      })
      if (!response?.success || typeof response.enabled !== 'boolean') {
        throw new Error(
          getResponseErrorMessage(response) || 'Could not update private broadcast preference'
        )
      }
      if (enabledRevision.current === revision) setZeroIndexerEnabled(response.enabled)
      if (response.warning) toast.error(response.warning)
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not update private broadcast preference'
      )
    } finally {
      setZeroIndexerSaving(false)
    }
  }

  const handleNymToggle = async () => {
    const enabled = await nymRouting.toggle()
    if (enabled !== null) setNymJustEnabled(enabled)
  }

  const handleAnalyticsToggle = async () => {
    if (!isLoaded || isSaving) return
    const nextEnabled = !analyticsEnabled
    setAnalyticsEnabled(nextEnabled)
    setIsSaving(true)
    try {
      await setGoogleAnalyticsEnabled(nextEnabled)
    } catch {
      setAnalyticsEnabled(!nextEnabled)
      toast.error('Could not update analytics preference')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader title="Security & Privacy" showBack />

      <div className="page-content space-y-5">
        <div>
          <p className="text-xs text-muted mb-2 px-1">Security</p>
          <button
            onClick={() => navigate('/change-password')}
            className="w-full p-4 bg-card rounded-xl hover:bg-white/5 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="text-sm">Change Password</span>
              <Icon icon="lucide:chevron-right" width={16} height={16} className="text-muted" />
            </div>
          </button>
        </div>

        <div>
          <p className="text-xs text-muted mb-2 px-1">Privacy</p>
          <section
            aria-label="Zcash private broadcast settings"
            className="mb-3 overflow-hidden rounded-lg border border-white/10 bg-card"
          >
            <div className="flex items-center gap-2 p-4">
              <label htmlFor="zcash-private-broadcast" className="min-w-0 cursor-pointer text-sm">
                Zcash Private Broadcast
              </label>
              <ZcashBroadcastHelp />
              <button
                id="zcash-private-broadcast"
                type="button"
                role="switch"
                aria-checked={zeroIndexerEnabled}
                aria-label="Zcash Private Broadcast"
                disabled={!zeroIndexerLoaded || zeroIndexerLoading || zeroIndexerSaving}
                onClick={() => void handleZeroIndexerToggle()}
                className="ml-auto shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
              >
                <Switch checked={zeroIndexerEnabled} />
              </button>
            </div>
            <div className="border-t border-white/10">
              <button
                type="button"
                onClick={() => navigate('/zero-indexer-nodes')}
                className="flex w-full min-w-0 items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-white/5"
              >
                <span className="text-sm">ZeroIndexer nodes</span>
                <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
                  <span className="max-w-28 truncate">{broadcastNode}</span>
                  <Icon icon="lucide:chevron-right" className="size-4 shrink-0" />
                </span>
              </button>
            </div>
            {nymRouting.available && (
              <div className="border-t border-white/10">
                <div className="flex items-center gap-2 p-4">
                  <span className="min-w-0 text-sm">Broadcast over Nym</span>
                  <NymBroadcastHelp />
                  <button
                    type="button"
                    role="switch"
                    aria-checked={nymRouting.enabled}
                    aria-label="Broadcast over Nym"
                    disabled={!nymRouting.loaded || nymRouting.loading || nymRouting.saving}
                    onClick={() => void handleNymToggle()}
                    className="ml-auto shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                  >
                    <Switch checked={nymRouting.enabled} />
                  </button>
                </div>
                {nymJustEnabled && nymRouting.enabled && (
                  <p
                    role="status"
                    className="mx-4 mb-4 flex gap-2 rounded-lg bg-white/5 px-3 py-2 text-xs leading-relaxed text-muted"
                  >
                    <Icon icon="lucide:info" className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      Nym hides your IP address, but requests through it are slower. Turn on the
                      request types to route below.
                    </span>
                  </p>
                )}
              </div>
            )}
            {nymRouting.available && nymRouting.enabled && nymRouting.groups && (
              <NymRouteGroups
                groups={nymRouting.groups}
                disabled={!nymRouting.loaded || nymRouting.loading || nymRouting.saving}
                onToggle={group => void nymRouting.toggleGroup(group)}
              />
            )}
          </section>
          {zeroIndexerLoadError && (
            <InlineError
              message="Could not load private broadcast preference"
              onRetry={() => void loadZeroIndexerEnabled()}
              retrying={zeroIndexerLoading}
              className="mb-3"
            />
          )}
          {nymRouting.loadError && (
            <InlineError
              message="Could not load Nym broadcast preference"
              onRetry={() => void nymRouting.load()}
              retrying={nymRouting.loading}
              className="mb-3"
            />
          )}
          <button
            type="button"
            role="switch"
            aria-checked={analyticsEnabled}
            aria-label="Share Google Analytics"
            disabled={!isLoaded || isSaving}
            onClick={handleAnalyticsToggle}
            className="w-full p-4 bg-card rounded-xl border border-white/10 hover:bg-white/5 cursor-pointer transition-colors disabled:cursor-wait disabled:opacity-70"
          >
            <div className="flex items-start justify-between gap-4 text-left">
              <div>
                <div className="text-sm">Share Google Analytics</div>
                <div className="text-xs text-muted mt-1 leading-relaxed">
                  Wallet addresses are never included in analytics.
                </div>
              </div>
              <div className="pt-0.5">
                <Switch checked={analyticsEnabled} />
              </div>
            </div>
          </button>
        </div>
      </div>
    </div>
  )
}
