import { useState, type FormEvent } from 'react'
import {
  NEAR_NAMED_ACCOUNT_MAX_LENGTH,
  validateNamedAccountId
} from '@/core/chains/near/named-account'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useTranslation } from '@/popup/i18n'
import { nearAccountMessages } from '@/popup/i18n/near-account-messages'
import { Button } from '@/popup/components/ui/button'

export function NearManualAccountEntry({
  disabled = false,
  onAdd
}: {
  readonly disabled?: boolean
  readonly onAdd: (accountId: string) => void
}) {
  const { t } = useTranslation(nearAccountMessages)
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState(false)

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const accountId = value.trim().toLowerCase()
    if (validateNamedAccountId(accountId, DEFAULT_NETWORK) !== 'ok') {
      setInvalid(true)
      return
    }
    setInvalid(false)
    setValue('')
    onAdd(accountId)
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <input
          value={value}
          onChange={event => {
            setValue(event.target.value)
            setInvalid(false)
          }}
          aria-label={t('accountId')}
          aria-invalid={invalid || undefined}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          disabled={disabled}
          maxLength={NEAR_NAMED_ACCOUNT_MAX_LENGTH}
          className="h-12 min-w-0 flex-1 rounded-lg border border-white/15 bg-card px-3 font-mono text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        />
        <Button
          type="submit"
          size="wallet"
          className="shrink-0 px-4"
          disabled={disabled || value.trim().length === 0}
        >
          {t('addAccount')}
        </Button>
      </div>
      {invalid ? (
        <p className="text-sm text-danger" role="status">
          {t('invalid')}
        </p>
      ) : null}
    </form>
  )
}
