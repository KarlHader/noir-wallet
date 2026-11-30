import { Icon } from '@iconify/react'
import { useId, useState } from 'react'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import {
  NYM_ROUTE_CATEGORIES,
  type NymRouteCategory,
  type NymRouteSwitches
} from '@/core/nym/private-broadcast-protocol'
import { Switch } from '@/popup/components/ui/switch'

interface RouteCopy {
  readonly label: string
  /** What the user is doing when the wallet makes these requests. */
  readonly description: string
}

const ROUTE_COPY: Readonly<Record<NymRouteCategory, RouteCopy>> = {
  broadcast: {
    label: 'Transaction broadcast',
    description: 'Sending your transaction to the Zcash network.'
  },
  feeQuote: {
    label: 'Fee quote',
    description: 'The fee lookup made while you prepare a send.'
  },
  transactionLookup: {
    label: 'Transaction status',
    description: 'Checking whether a transaction you sent has confirmed.'
  },
  transparentHistory: {
    label: 'Transparent address history',
    description: 'Loading the activity of your transparent address.'
  },
  transparentUtxos: {
    label: 'Transparent balance and funds',
    description: 'Reading the balance and spendable funds of your transparent address.'
  },
  zecSwap: {
    label: 'ZEC swap quotes and status',
    description: 'Quotes and progress for swaps that sell ZEC. Confidential swaps are not included.'
  }
}

/** Categories this build can route; one it leaves direct is not offered. */
const OFFERED_CATEGORIES = NYM_ROUTE_CATEGORIES.filter(
  category => NYM_PRIVATE_BROADCAST.routes[category]
)

interface NymRouteExperimentsProps {
  routes: NymRouteSwitches
  disabled: boolean
  onToggle: (category: NymRouteCategory) => void
}

/** Experimental: lets the user send single request categories directly while Nym routing is on. */
export function NymRouteExperiments({ routes, disabled, onToggle }: NymRouteExperimentsProps) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const routedCount = OFFERED_CATEGORIES.filter(category => routes[category]).length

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
        <span className="shrink-0 rounded-full border border-white/15 px-1.5 py-0.5 text-[10px] leading-none text-muted">
          Experimental
        </span>
        <span className="ml-auto shrink-0 text-xs text-muted">
          {routedCount} of {OFFERED_CATEGORIES.length} on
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
            {OFFERED_CATEGORIES.map(category => {
              const copy = ROUTE_COPY[category]
              const routed = routes[category]
              return (
                <li key={category} className="flex items-start gap-3 py-3">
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
                    onClick={() => onToggle(category)}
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
