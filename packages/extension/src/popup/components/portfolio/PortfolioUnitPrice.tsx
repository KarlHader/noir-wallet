import Big from '@/lib/big'
import { formatPercentage, formatTokenPrice } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/popup/components/ui/skeleton'

export function PortfolioUnitPrice({
  price,
  percent24h,
  changeFreshness,
  loading = false
}: {
  readonly price: string | null
  readonly percent24h?: string | null
  readonly changeFreshness?: 'fresh' | 'stale' | null
  readonly loading?: boolean
}) {
  if (price === null && loading) return <Skeleton className="mt-1 h-3 w-20" />

  const change = percent24h == null ? null : new Big(percent24h)
  const formattedChange =
    percent24h == null ? null : formatPercentage(percent24h, { maxDigits: 2, showPlus: true })
  return (
    <p
      data-testid="asset-unit-price"
      className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-xs text-muted"
    >
      <span className="truncate">
        {price === null ? '—' : formatTokenPrice(price, { showSign: true })}
      </span>
      {change && formattedChange && (
        <span
          aria-label={`${formattedChange} over 24 hours${changeFreshness === 'stale' ? ', last available data' : ''}`}
          title={changeFreshness === 'stale' ? 'Last available 24h change' : '24h change'}
          className={cn(
            'shrink-0',
            change.gt(0) ? 'text-success' : change.lt(0) ? 'text-danger' : 'text-muted'
          )}
        >
          {formattedChange}
        </span>
      )}
    </p>
  )
}
