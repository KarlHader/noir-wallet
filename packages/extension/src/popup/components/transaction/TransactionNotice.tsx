import { useSendCopy } from '@/popup/i18n/send-scope'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

const styles = {
  error: { text: 'text-danger', background: 'bg-danger/10' },
  warning: { text: 'text-warning', background: 'bg-warning-surface' },
  muted: { text: 'text-wallet-secondary', background: 'bg-wallet-surface' }
} as const

export interface TransactionNoticeContent {
  readonly message: ReactNode
  readonly tone?: keyof typeof styles
  readonly onRetry?: () => void
  readonly retryLabel?: string
  readonly retrying?: boolean
  readonly role?: 'alert' | 'status'
}

interface TransactionNoticeProps extends TransactionNoticeContent {
  readonly id?: string
  readonly className?: string
  readonly presentation?: 'banner' | 'field'
}

export function TransactionNotice({
  message,
  onRetry,
  tone = onRetry ? 'warning' : 'error',
  retryLabel = 'Try again',
  retrying = false,
  role = tone === 'error' ? 'alert' : 'status',
  id,
  className,
  presentation = 'banner'
}: TransactionNoticeProps) {
  const { copy } = useSendCopy()
  if (!message) return null

  return (
    <div
      id={id}
      role={role}
      data-transaction-notice={tone}
      className={cn(
        'min-w-0 text-left text-xs leading-4 [overflow-wrap:anywhere]',
        presentation === 'field'
          ? 'px-1'
          : cn('min-h-8 rounded-lg px-3 py-2', styles[tone].background),
        className,
        styles[tone].text
      )}
    >
      {typeof message === 'string' ? copy(message) : message}
      {onRetry && (
        <>
          {' '}
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            aria-busy={retrying || undefined}
            className="inline cursor-pointer whitespace-nowrap rounded-sm text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50"
          >
            {copy(retryLabel)}
          </button>
        </>
      )}
    </div>
  )
}
