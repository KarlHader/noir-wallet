import { parseZcashRecipient } from '@/core/zcash/address'
import { WALLET_CONFIG } from '@/config/wallet'
import {
  getFundingAmountError,
  getFundingAmountErrorCopy,
  getFundingBalance,
  type FundingBalance
} from '@/core/wallet/funding-balance'
import {
  getShieldableTransparentBalance,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import { safeBig } from '@/lib/big'
import type { AccountAddresses, Network, ZcashBalance } from '@/types/wallet'

export function resolveZcashSendRecipientInput(input: string, network: Network) {
  const trimmed = input.trim()
  if (!trimmed) {
    return { recipient: null, formatError: null }
  }
  try {
    return { recipient: parseZcashRecipient(trimmed, network, true), formatError: null }
  } catch {
    return { recipient: null, formatError: 'Enter a valid Zcash address.' }
  }
}

/** Drop recipient when switching funding source if it is own or not a valid Zcash address. */
export function shouldRetainZcashSendRecipient(
  recipient: string,
  accountAddresses: AccountAddresses | undefined
): boolean {
  const trimmed = recipient.trim()
  if (!trimmed) return true
  const ownAddresses = accountAddresses
    ? (Object.values(accountAddresses).filter(
        (value): value is string => typeof value === 'string' && value.length > 0
      ) as string[])
    : []
  if (ownAddresses.includes(trimmed)) return false
  return true
}

export function isZcashSendRecipientReady(
  resolvedAddress: string,
  formatError: string | null,
  znsLoading: boolean
): boolean {
  return Boolean(resolvedAddress) && formatError === null && !znsLoading
}

/** Cap transparent sends at shieldable confirmed funds when locked UTXOs are present. */
export function resolveZcashTransparentShieldFundingBalance(
  balance: ZcashBalance | null | undefined
): FundingBalance {
  const funding = getFundingBalance(balance, 'transparent')
  const shieldable = getShieldableTransparentBalance(balance)
  return safeBig(funding.available).gt(shieldable)
    ? { available: shieldable, pending: funding.pending }
    : funding
}

export function resolveZcashTransparentShieldMaximum(
  balance: ZcashBalance | null | undefined,
  amount: string | null,
  fee: string | null
): string | null {
  if (amount === null || fee === null) return null
  const { available } = resolveZcashTransparentShieldFundingBalance(balance)
  return safeBig(amount).plus(fee).lte(available) ? amount : null
}

export function getZcashTransparentToShieldMoveAmountError(
  amount: string,
  balance: ZcashBalance | null | undefined,
  maximumAmount?: string | null
): string | undefined {
  const fundingError = getFundingAmountError(
    amount,
    resolveZcashTransparentShieldFundingBalance(balance),
    maximumAmount
  )
  if (fundingError) return getFundingAmountErrorCopy(fundingError)
  const value = safeBig(amount || '0')
  if (value.gt(0) && value.lt(WALLET_CONFIG.SHIELDING_THRESHOLD)) {
    return MIN_SHIELDING_BALANCE_MESSAGE
  }
  return undefined
}
