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
  estimate: {
    label: 'Estimates and quotes',
    description: 'Fee estimates and simulations before a transaction, and swap quotes.'
  },
  broadcast: {
    label: 'Broadcast and status',
    description: 'Sending transactions and swap orders, and checking their status.'
  },
  zcashHistory: {
    label: 'Zcash activity',
    description: 'Loading the activity of your Zcash transparent address.'
  },
  evmHistory: {
    label: 'EVM activity',
    description: 'Loading your activity on Ethereum-compatible networks.'
  },
  bitcoinHistory: {
    label: 'Bitcoin activity',
    description: 'Loading the transactions of your Bitcoin addresses.'
  },
  solanaHistory: {
    label: 'Solana activity',
    description: 'Loading your Solana transactions.'
  },
  nearHistory: {
    label: 'NEAR activity',
    description: 'Loading your NEAR transfers.'
  }
}

interface NymRouteGroupsProps {
  groups: NymRouteGroupSwitches
  disabled: boolean
  onToggle: (group: NymRouteGroup) => void
}

/** Lets the user choose which groups of requests go through Nym while Nym routing is on. */
export function NymRouteGroups({ groups, disabled, onToggle }: NymRouteGroupsProps) {
  const routedCount = NYM_ROUTE_GROUPS.filter(group => groups[group]).length
  // Every group starts off, so the choice opens with the switch that has nothing to route yet.
  const [open, setOpen] = useState(routedCount === 0)
  const panelId = useId()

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
            Choose which transaction requests go through Nym. Every request type starts off, so turn
            on the ones you want to hide: a type left off is sent directly, which is faster but
            shows your IP address. Wallet sync, balances and prices always connect directly.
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
