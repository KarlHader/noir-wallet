import { useState } from 'react'
import { cn } from '@/lib/utils'
import { getRheaSwapProviderPresentation } from '@/popup/services/rhea-swap-client'

const iconSizes = { 20: 'size-5', 24: 'size-6', 28: 'size-7' }

export function RouteProviderLabel({
  router,
  routerName,
  size = 20,
  className
}: {
  readonly router: string
  readonly routerName?: string
  readonly size?: keyof typeof iconSizes
  readonly className?: string
}) {
  const { name, iconUrls } = getRheaSwapProviderPresentation(router, routerName)
  const [failedIcons, setFailedIcons] = useState<readonly string[]>([])
  const iconUrl = iconUrls.find(url => !failedIcons.includes(url))

  return (
    <span
      className={cn('inline-flex min-w-0 max-w-full items-center gap-2 align-middle', className)}
    >
      {iconUrl ? (
        <img
          key={iconUrl}
          src={iconUrl}
          crossOrigin="anonymous"
          referrerPolicy="no-referrer"
          alt=""
          width={size}
          height={size}
          className={cn('shrink-0 rounded object-contain', iconSizes[size])}
          onError={() =>
            setFailedIcons(current => (current.includes(iconUrl) ? current : [...current, iconUrl]))
          }
        />
      ) : (
        <span
          className={cn(
            'flex shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-bold',
            iconSizes[size]
          )}
          aria-hidden="true"
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
    </span>
  )
}
