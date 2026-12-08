import type { NearAccountKind } from '@/core/chains/near/near-account-selection'
import { useTranslation } from '@/popup/i18n'
import { nearAccountMessages } from '@/popup/i18n/near-account-messages'
import { cn } from '@/lib/utils'

const KINDS = ['named', 'implicit'] as const satisfies readonly NearAccountKind[]

export interface NearAccountKindSelectorProps {
  readonly value: NearAccountKind
  readonly onChange: (kind: NearAccountKind) => void
  readonly disabled?: boolean
}

/** Segmented named/implicit choice for creating a wallet. */
export function NearAccountKindSelector({
  value,
  onChange,
  disabled = false
}: NearAccountKindSelectorProps) {
  const { t } = useTranslation(nearAccountMessages)

  return (
    <div
      role="radiogroup"
      aria-label={t('accountKind')}
      aria-disabled={disabled || undefined}
      className={cn('grid grid-cols-2 gap-3', disabled && 'opacity-50')}
    >
      {KINDS.map(kind => {
        const selected = value === kind
        return (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => {
              if (!disabled) onChange(kind)
            }}
            className={cn(
              'h-12 rounded-lg border flex items-center gap-3 px-4 text-left transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              selected
                ? 'border-primary bg-primary/10 text-foreground'
                : 'border-white/10 bg-card text-muted hover:bg-accent'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'size-4 rounded-full border-2 flex items-center justify-center shrink-0',
                selected ? 'border-primary' : 'border-muted'
              )}
            >
              {selected && <span className="size-2 rounded-full bg-primary" />}
            </span>
            <span className={cn('text-sm', selected ? 'font-medium' : 'font-normal')}>
              {t(kind)}
            </span>
          </button>
        )
      })}
    </div>
  )
}
