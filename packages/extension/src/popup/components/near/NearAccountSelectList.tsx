import { formatBaseUnitDecimalAmount, formatTokenQuantity } from '@/lib/number-format'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  sortNearAccountCandidates,
  type NearAccountCandidate
} from '@/core/chains/near/near-account-selection'
import { InlineError } from '@/popup/components/common/InlineError'
import { useTranslation } from '@/popup/i18n'
import { nearAccountMessages } from '@/popup/i18n/near-account-messages'
import { Button } from '@/popup/components/ui/button'
import { Checkbox } from '@/popup/components/ui/checkbox'

const NEAR_YOCTO_DECIMALS = 24
const UNKNOWN_AMOUNT = '—'

export interface NearAccountSelectListProps {
  readonly candidates: readonly NearAccountCandidate[]
  readonly selectedIds: readonly string[]
  readonly createNamed: boolean
  readonly showCreateNamed: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly onToggleAccount: (accountId: string, selected: boolean) => void
  readonly onCreateNamedChange: (createNamed: boolean) => void
  readonly onImport: () => void
  readonly onManualImport: () => void
  readonly onRetry?: () => void
}

function formatNearAmount(balanceRaw: string): { amount: string; exact: string } | null {
  try {
    const exact = formatBaseUnitDecimalAmount(balanceRaw, NEAR_YOCTO_DECIMALS)
    const amount = formatTokenQuantity(exact)
    if (amount === UNKNOWN_AMOUNT) return null
    return { amount, exact }
  } catch {
    return null
  }
}

function accountIdText(candidate: NearAccountCandidate): { display: string; title: string } {
  if (candidate.kind === 'named') {
    return { display: candidate.accountId, title: candidate.accountId }
  }
  return { display: formatSortAddress(candidate.accountId), title: candidate.accountId }
}

/**
 * Presentational NEAR account picker. It does not fetch or submit.
 * Place it in the page column under the header. It keeps the footer visible and pads the content by 16px.
 * `error` is already the message to show.
 */
export function NearAccountSelectList({
  candidates,
  selectedIds,
  createNamed,
  showCreateNamed,
  loading,
  error,
  onToggleAccount,
  onCreateNamedChange,
  onImport,
  onManualImport,
  onRetry
}: NearAccountSelectListProps) {
  const { t } = useTranslation(nearAccountMessages)
  const ordered = sortNearAccountCandidates(candidates)
  const selected = new Set(selectedIds)
  const selectedCount =
    ordered.filter(candidate => selected.has(candidate.accountId)).length +
    (showCreateNamed && createNamed ? 1 : 0)
  const showLoadingPlaceholder = loading && ordered.length === 0 && !showCreateNamed

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" aria-busy={loading || undefined}>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">
        {showLoadingPlaceholder ? (
          <p className="py-6 text-center text-sm text-muted" role="status">
            {t('loading')}
          </p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={t('accountList')}>
            {ordered.map((candidate, index) => {
              const checked = selected.has(candidate.accountId)
              const identity = accountIdText(candidate)
              const parsedBalance = formatNearAmount(candidate.balanceRaw)
              const balance = parsedBalance
                ? t('nearBalance', { amount: parsedBalance.amount })
                : UNKNOWN_AMOUNT
              const balanceTitle = parsedBalance
                ? t('nearBalance', { amount: parsedBalance.exact })
                : UNKNOWN_AMOUNT
              const label = t('accountLabel', { number: index + 1 })
              return (
                <li key={candidate.accountId}>
                  <label
                    className={cn(
                      'flex min-h-[66px] cursor-pointer items-center gap-3 rounded-lg border px-4 py-3',
                      checked ? 'border-primary bg-primary/10' : 'border-white/10 bg-card',
                      loading && 'cursor-not-allowed opacity-50'
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-foreground">{label}</span>
                      <span
                        className="mt-0.5 block break-all font-mono text-xs text-muted"
                        title={identity.title}
                      >
                        {identity.display}
                      </span>
                    </span>
                    <span
                      className="max-w-[40%] shrink-0 break-words text-right text-sm tabular-nums text-foreground"
                      title={balanceTitle}
                    >
                      {balance}
                    </span>
                    <Checkbox
                      checked={checked}
                      disabled={loading}
                      aria-label={`${label} ${identity.title}`}
                      onCheckedChange={next => onToggleAccount(candidate.accountId, next === true)}
                      className="size-5 rounded-md data-[state=checked]:border-foreground data-[state=checked]:bg-foreground data-[state=checked]:text-background"
                    />
                  </label>
                </li>
              )
            })}
            {showCreateNamed && (
              <li>
                <label
                  className={cn(
                    'flex min-h-[66px] cursor-pointer items-center gap-3 rounded-lg border px-4 py-3',
                    createNamed ? 'border-primary bg-primary/10' : 'border-white/10 bg-card',
                    loading && 'cursor-not-allowed opacity-50'
                  )}
                >
                  <span className="min-w-0 flex-1 text-sm font-medium text-foreground">
                    {t('createNamed')}
                  </span>
                  <Checkbox
                    checked={createNamed}
                    disabled={loading}
                    aria-label={t('createNamed')}
                    onCheckedChange={next => onCreateNamedChange(next === true)}
                    className="size-5 rounded-md data-[state=checked]:border-foreground data-[state=checked]:bg-foreground data-[state=checked]:text-background"
                  />
                </label>
              </li>
            )}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-3 px-4 pb-5">
        {error ? (
          <InlineError
            message={error}
            onRetry={onRetry}
            retrying={loading}
            retryLabel={t('retry')}
          />
        ) : null}
        <Button
          type="button"
          variant="link"
          className="h-auto self-center px-0"
          disabled={loading}
          onClick={onManualImport}
        >
          {t('importManually')}
        </Button>
        <Button
          type="button"
          size="wallet"
          className="w-full"
          disabled={loading || selectedCount === 0}
          onClick={onImport}
        >
          {t('importSelected', { count: selectedCount })}
        </Button>
      </div>
    </div>
  )
}
