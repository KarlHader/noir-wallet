import { Icon } from '@iconify/react'
import { useId, useState } from 'react'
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
  sendAndSwap: {
    label: 'Sending and swaps',
    description: 'Sending transactions, fee quotes, and swap quotes and orders.'
  },
  balancesAndHistory: {
    label: 'Balances and history',
    description: 'Reading your balances, activity and transaction status.'
  },
  marketAndOther: {
    label: 'Prices and other data',
    description: 'Token prices and lists, and the wallet’s own services.'
  }
}

interface NymRouteGroupsProps {
  groups: NymRouteGroupSwitches
  disabled: boolean
  onToggle: (group: NymRouteGroup) => void
}

/** Lets the user send whole groups of requests directly while Nym routing is on. */
export function NymRouteGroups({ groups, disabled, onToggle }: NymRouteGroupsProps) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const routedCount = NYM_ROUTE_GROUPS.filter(group => groups[group]).length

  return (
    <div className="border-t border-white/10">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(value => !value)}
        className="flex w-full min-w-0 items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-white/5"
      >
        <span className="min-w-0 text-sm">Nym routing by request type</span>
        <span className="ml-auto shrink-0 text-xs text-muted">
          {routedCount} of {NYM_ROUTE_GROUPS.length} on
        </span>
        <Icon
          icon={open ? 'lucide:chevron-up' : 'lucide:chevron-down'}
          className="size-4 shrink-0 text-muted"
        />
      </button>
      {open && (
        <div id={panelId} className="border-t border-white/10 px-4 pb-4 pt-3">
          <p className="text-xs leading-relaxed text-muted">
            Choose which requests go through Nym. A request type you turn off is sent directly, so
            it is faster but shows your IP address. Wallet sync always connects directly.
          </p>
          <ul className="mt-1 divide-y divide-white/10">
            {NYM_ROUTE_GROUPS.map(group => {
              const copy = GROUP_COPY[group]
              const routed = groups[group]
              return (
                <li key={group} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">{copy.label}</div>
                    <div className="mt-0.5 text-xs leading-relaxed text-muted">
                      {copy.description}
                    </div>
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
        </div>
      )}
    </div>
  )
}
