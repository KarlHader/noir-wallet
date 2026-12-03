import { getZcashAddressMemoSupport } from '../core/zcash/address'
import type { AddressType } from '../types/wallet'

/** Returns whether the recipient is a mainnet or testnet transparent address. */
export function isTransparentZcashAddress(recipient: string): boolean {
  return getZcashAddressMemoSupport(recipient) === false
}

/** Classifies recognized mainnet and testnet Zcash address prefixes for display. */
export function detectZcashAddressType(address: string): AddressType {
  return supportsZcashMemo(address) ? 'shielded' : 'transparent'
}

/** Memo-capable formats supported by this wallet; submission still validates the full address. */
export function supportsZcashMemo(recipient: string): boolean {
  return getZcashAddressMemoSupport(recipient) === true
}

/**
 * Returns a memo only when the recipient can carry one under ZIP-321.
 * Transparent Zcash outputs cannot contain memos.
 */
export function sanitizeMemoForRecipient(recipient: string, memo?: string): string | undefined {
  if (!memo) return undefined
  return isTransparentZcashAddress(recipient) ? undefined : memo
}
