import {
  NYM_ROUTE_GROUPS,
  type NymRouteGroup,
  type NymRouteGroupSwitches
} from '@/core/nym/private-broadcast-protocol'
import { Switch } from '@/popup/components/ui/switch'

interface GroupCopy {
  readonly label: string
  /** What the user is doing when the wallet makes these requests. */
  readonly description: string
}

const GROUP_COPY: Readonly<Record<NymRouteGroup, GroupCopy>> = {
  estimate: {
    label: 'Estimates and quotes',
    description: 'Fee estimates and simulations before a transaction, and swap quotes.'
  },
  broadcast: {
    label: 'Broadcast and status',
    description: 'Sending transactions and swap orders, and checking their status.'
  },
  history: {
    label: 'Activity history',
    description:
      'Loading your past transactions on Zcash transparent, EVM, Bitcoin, Solana and NEAR addresses.'
  }
}

interface NymRouteGroupsProps {
  groups: NymRouteGroupSwitches
  disabled: boolean
  onToggle: (group: NymRouteGroup) => void
}

/** The request groups the user can send through Nym while Nym routing is on. */
export function NymRouteGroups({ groups, disabled, onToggle }: NymRouteGroupsProps) {
  return (
    <ul className="divide-y divide-white/10 border-t border-white/10 px-4">
      {NYM_ROUTE_GROUPS.map(group => {
        const copy = GROUP_COPY[group]
        const routed = groups[group]
        return (
          <li key={group} className="flex items-start gap-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm">{copy.label}</div>
              <div className="mt-0.5 text-xs leading-relaxed text-muted">{copy.description}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={routed}
              aria-label={`${copy.label} over Nym`}
              disabled={disabled}
              onClick={() => onToggle(group)}
              className="mt-0.5 shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
            >
              <Switch checked={routed} size="sm" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
