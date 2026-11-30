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
  /** What sending these requests directly gives away, shown while the category is off. */
  readonly directWarning: string
}

const ROUTE_COPY: Readonly<Record<NymRouteCategory, RouteCopy>> = {
  broadcast: {
    label: 'Transaction broadcast',
    description: 'Sending your transaction to the Zcash network.',
    directWarning: 'The node that receives your transaction sees your IP address.'
  },
  feeQuote: {
    label: 'Fee quote',
    description: 'The fee lookup made while you prepare a send.',
    directWarning: 'The node sees your IP address seconds before your transaction is broadcast.'
  },
  transactionLookup: {
    label: 'Transaction status',
    description: 'Checking whether a transaction you sent has confirmed.',
    directWarning:
      'The node can link your IP address to the transaction you just sent, even if it was broadcast over Nym.'
  },
  transparentHistory: {
    label: 'Transparent address history',
    description: 'Loading the activity of your transparent address.',
    directWarning: 'The node can link your IP address to your transparent address.'
  },
  transparentUtxos: {
    label: 'Transparent balance and funds',
    description: 'Reading the balance and spendable funds of your transparent address.',
    directWarning: 'The node can link your IP address to your transparent address and its balance.'
  },
  zecSwap: {
    label: 'ZEC swap quotes and status',
    description:
      'Quotes and progress for swaps that sell ZEC. Confidential swaps are not included.',
    directWarning:
      'The swap service sees your IP address together with your refund and deposit addresses.'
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

/**
 * Experimental: lets the user send single request categories directly while Nym routing is on.
 * The categories protect each other, so every one that is off says what it gives away.
 */
export function NymRouteExperiments({ routes, disabled, onToggle }: NymRouteExperimentsProps) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const directCount = OFFERED_CATEGORIES.filter(category => !routes[category]).length
  const routedCount = OFFERED_CATEGORIES.length - directCount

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
        <span
          className={`ml-auto shrink-0 text-xs ${directCount > 0 ? 'text-warning' : 'text-muted'}`}
        >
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
          {directCount > 0 && (
            <p
              role="status"
              className="mt-3 rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs leading-relaxed text-warning"
            >
              {directCount} of {OFFERED_CATEGORIES.length} request types are sent directly. They can
              reveal your IP address and undo the protection of the ones still on Nym.
            </p>
          )}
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
                    {!routed && (
                      <div className="mt-1 text-xs leading-relaxed text-warning">
                        {copy.directWarning}
                      </div>
                    )}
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
