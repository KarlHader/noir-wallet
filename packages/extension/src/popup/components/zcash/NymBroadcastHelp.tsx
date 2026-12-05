import { Icon } from '@iconify/react'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

export function NymBroadcastHelp() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="About Broadcast over Nym"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Icon icon="lucide:circle-help" className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        collisionPadding={16}
        className="max-h-[min(28rem,70vh)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto space-y-3 text-xs leading-5"
      >
        <p>
          Sends transaction requests through the Nym mixnet, so the services that receive them do
          not see your IP address.
        </p>
        <p>
          You choose which request types go through Nym. Every type starts on: one you turn off is
          sent directly, which is faster but shows your IP address.
        </p>
        <p>
          A request Nym cannot carry fails instead of being sent directly. Wallet sync, balances and
          prices always connect directly.
        </p>
      </PopoverContent>
    </Popover>
  )
}
