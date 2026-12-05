import { NYM_INTRO_IMAGE_URL } from '@/lib/nym-intro-notice'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { Switch } from '../ui/switch'

interface NymIntroSheetProps {
  open: boolean
  onDismiss: () => void
  /** Closes the introduction and opens the Nym settings. */
  onSetNow: () => void
}

export function NymIntroSheet({ open, onDismiss, onSetNow }: NymIntroSheetProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen) onDismiss()
      }}
    >
      <DialogContent
        position="bottom"
        onOpenAutoFocus={event => event.preventDefault()}
        className="gap-4 bg-card p-5"
      >
        <DialogHeader className="gap-3 text-left">
          <DialogTitle className="pr-10 text-lg font-medium leading-7">
            Want more privacy?
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-5 text-foreground/90">
            Noir now runs on Nym&apos;s mixnet.
            <br />
            Your IP and traffic patterns are mixed with everyone else&apos;s before requests reach
            an RPC provider.
          </DialogDescription>
        </DialogHeader>

        {/* A picture of the setting, not a control: the switch is changed in Settings. */}
        <div
          aria-hidden="true"
          className="pointer-events-none select-none overflow-hidden rounded-xl border border-white/10 bg-white/5"
        >
          <img
            src={NYM_INTRO_IMAGE_URL}
            alt=""
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            className="block aspect-[335/144] w-full bg-black/40 object-cover"
          />
          <div className="flex justify-center px-4 py-4">
            <div className="flex items-center gap-8 rounded-lg border border-white/10 bg-white/10 py-2 pl-3 pr-2.5 text-sm">
              Broadcast over Nym
              <Switch checked size="md" />
            </div>
          </div>
        </div>

        <DialogFooter className="gap-3">
          <Button
            variant="secondary"
            className="border border-white/10 bg-white/5 hover:bg-white/10"
            onClick={onDismiss}
          >
            Later
          </Button>
          <Button onClick={onSetNow}>Set now</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
