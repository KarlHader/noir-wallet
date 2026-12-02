import { Icon } from '@iconify/react'
import { useNymTunnelNotice } from '../../hooks/useNymTunnelNotice'
import { useLocation, useNavigate } from '../../provider/Router'

const SETTINGS_PATH = '/security-privacy'
/** Pages a pending request depends on, or that already show the Nym switch. */
const PAGES_WITHOUT_SETTINGS_LINK: ReadonlySet<string> = new Set(['/approval', SETTINGS_PATH])

/**
 * Tells the user what the Nym tunnel is doing for the request they are waiting on: that it is
 * still connecting, or that it could not carry the request and what they can do about it.
 */
export function NymTunnelNotice() {
  const { kind, dismiss } = useNymTunnelNotice()
  const { navigate } = useNavigate()
  const { pathname } = useLocation()

  if (kind === 'connecting') {
    return (
      <div
        role="status"
        className="flex shrink-0 items-center justify-center gap-2 bg-wallet-surface px-3 py-1.5 text-xs leading-4 text-wallet-secondary"
      >
        <Icon icon="lucide:loader-2" width={14} height={14} className="shrink-0 animate-spin" />
        Connecting through Nym. This can take a minute.
      </div>
    )
  }
  if (kind !== 'failed') return null

  return (
    <aside
      role="alert"
      aria-label="Nym network notice"
      className="flex shrink-0 items-center gap-3 border-b border-warning/25 bg-warning-surface px-3 py-2"
    >
      <Icon icon="lucide:triangle-alert" width={18} height={18} className="shrink-0 text-warning" />
      <p className="min-w-0 flex-1 break-words text-xs leading-4 text-warning">
        The Nym network is unstable right now. Try again, or turn off Broadcast over Nym in
        Settings.
      </p>
      {!PAGES_WITHOUT_SETTINGS_LINK.has(pathname) && (
        <button
          type="button"
          className="shrink-0 rounded bg-warning px-2 py-1.5 text-xs font-medium text-warning-foreground"
          onClick={() => {
            dismiss()
            navigate(SETTINGS_PATH)
          }}
        >
          Settings
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss Nym network notice"
        className="shrink-0 rounded p-1 text-warning hover:bg-warning/10"
        onClick={dismiss}
      >
        <Icon icon="lucide:x" width={14} height={14} />
      </button>
    </aside>
  )
}
