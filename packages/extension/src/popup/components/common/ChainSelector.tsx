import { useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog'
import { SearchInput } from '../ui/input'
import { sortTokenSelectorNetworks } from '@/popup/services/token-selector-chain-order'
import { ChainIcon } from './ChainIcon'
import { PageHeader } from './PageHeader'

export interface ChainSelectorOption {
  readonly id: string
  readonly name: string
  readonly icon?: string
  readonly disabled?: boolean
  readonly note?: string
  readonly priority?: number
}

interface ChainSelectorProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onCloseAutoFocus?: (event: Event) => void
  readonly options: readonly ChainSelectorOption[]
  readonly selectedId?: string | null
  readonly onSelect: (id: string) => void | Promise<void>
  readonly title?: string
  readonly label?: string
  readonly loading?: boolean
  readonly allowSelectionWhileLoading?: boolean
  readonly error?: string
  readonly onRetry?: () => void
  readonly enabledFirst?: boolean
}

export function ChainSelector({
  open,
  onOpenChange,
  onCloseAutoFocus,
  options,
  selectedId,
  onSelect,
  title = 'Select Network',
  label,
  loading = false,
  allowSelectionWhileLoading = false,
  error,
  onRetry,
  enabledFirst = false
}: ChainSelectorProps) {
  const [search, setSearch] = useState('')
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [selectionError, setSelectionError] = useState('')
  useEffect(() => {
    if (!open) {
      setSearch('')
      setSelectionError('')
    }
  }, [open])
  const filtered = sortTokenSelectorNetworks(
    options.filter(option => option.name.toLowerCase().includes(search.trim().toLowerCase())),
    option => option
  )
  filtered.sort((left, right) => {
    const priority = (left.priority ?? 0) - (right.priority ?? 0)
    return (
      priority ||
      (enabledFirst ? Number(Boolean(left.disabled)) - Number(Boolean(right.disabled)) : 0)
    )
  })
  const busy = (loading && !allowSelectionWhileLoading) || pendingId !== null
  const select = async (id: string) => {
    if (busy) return
    setPendingId(id)
    setSelectionError('')
    try {
      await onSelect(id)
      onOpenChange(false)
    } catch (cause) {
      setSelectionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPendingId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => pendingId === null && onOpenChange(next)}>
      <DialogContent
        position="bottom"
        showCloseButton={false}
        scroll="body"
        className="gap-0 p-0"
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">Choose a network</DialogDescription>
        <PageHeader
          title={title}
          showBack
          backDisabled={pendingId !== null}
          onBack={() => onOpenChange(false)}
        />
        <div className="shrink-0 px-4 pt-1 pb-2">
          <SearchInput
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search network"
            aria-label="Search networks"
            className="h-[45px] rounded-xl border-white/5 bg-card"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4">
          {label && <p className="px-4 pt-2 pb-1 text-xs text-muted">{label}</p>}
          <div role="radiogroup" aria-label={title}>
            {filtered.map(option => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-label={option.name}
                aria-description={option.note}
                aria-checked={selectedId === option.id}
                disabled={busy || option.disabled}
                onClick={() => void select(option.id)}
                className={cn(
                  'wallet-interactive flex min-h-[72px] w-full items-center gap-3 px-4 py-4 text-left text-sm hover:bg-wallet-selected active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45',
                  selectedId === option.id && 'bg-wallet-selected'
                )}
              >
                {option.icon ? (
                  <ChainIcon
                    chain={option.icon}
                    width={32}
                    height={32}
                    showTooltip={false}
                    aria-hidden="true"
                    className="shrink-0"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-card text-muted">
                    <Icon icon="lucide:network" width={22} height={22} aria-hidden="true" />
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{option.name}</span>
                {option.note && <span className="text-xs text-muted">{option.note}</span>}
                {pendingId === option.id && (
                  <Icon
                    icon="lucide:loader-circle"
                    className="size-4 animate-spin"
                    aria-label="Switching network"
                  />
                )}
              </button>
            ))}
          </div>
          {loading && (
            <div role="status" aria-label="Loading networks" className="flex justify-center py-4">
              <Icon
                icon="lucide:loader-circle"
                className="size-4 animate-spin text-muted"
                aria-hidden
              />
            </div>
          )}
          {!loading && filtered.length === 0 && (
            <p className="px-4 py-6 text-sm text-muted">No networks found</p>
          )}
          {(error || selectionError) && (
            <div className="px-4 py-3 text-sm">
              <p role="alert" className="text-destructive">
                {error || selectionError}
              </p>
              {onRetry && (
                <button type="button" onClick={onRetry} className="mt-2 text-primary">
                  Retry
                </button>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
