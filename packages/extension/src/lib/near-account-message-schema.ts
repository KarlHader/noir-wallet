import { parseNearAccountId, parseNearPublicKey } from '@/core/chains/near'

const WALLET_TOKEN_MAX_LENGTH = 4_096
const ACCOUNT_ID_MAX_LENGTH = 64
const PUBLIC_KEY_MAX_LENGTH = 128

function singleToken(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= maxLength && !/\s/u.test(value)
  )
}

function isNearAccountId(value: unknown): boolean {
  if (!singleToken(value, ACCOUNT_ID_MAX_LENGTH)) return false
  try {
    return parseNearAccountId(value) === value
  } catch {
    return false
  }
}

function isNearPublicKey(value: unknown): boolean {
  if (!singleToken(value, PUBLIC_KEY_MAX_LENGTH)) return false
  try {
    return parseNearPublicKey(value) === value
  } catch {
    return false
  }
}

function isWalletToken(value: unknown): boolean {
  return singleToken(value, WALLET_TOKEN_MAX_LENGTH)
}

/**
 * Extension-page messages for NEAR named accounts.
 * Exact keys reject mnemonic and private-key fields. The manual check carries
 * only a public account id and the current public key.
 */
export const NEAR_NAMED_ACCOUNT_MESSAGE_SCHEMAS = Object.freeze({
  NEAR_NAMED_ACCOUNT_CHECK: Object.freeze({
    required: Object.freeze({ accountId: isNearAccountId })
  }),
  NEAR_NAMED_ACCOUNT_CREATE: Object.freeze({
    required: Object.freeze({
      walletId: isWalletToken,
      accountId: isWalletToken,
      name: isNearAccountId
    })
  }),
  NEAR_NAMED_ACCOUNT_CLAIM_STATUS: Object.freeze({
    required: Object.freeze({
      walletId: isWalletToken,
      accountId: isWalletToken
    })
  }),
  NEAR_NAMED_ACCOUNT_MANUAL_CHECK: Object.freeze({
    required: Object.freeze({
      accountId: isNearAccountId,
      publicKey: isNearPublicKey
    })
  })
})

export const NEAR_NAMED_ACCOUNT_MESSAGE_CONTEXTS = Object.freeze({
  NEAR_NAMED_ACCOUNT_CHECK: Object.freeze(['extension-page'] as const),
  NEAR_NAMED_ACCOUNT_CREATE: Object.freeze(['extension-page'] as const),
  NEAR_NAMED_ACCOUNT_CLAIM_STATUS: Object.freeze(['extension-page'] as const),
  NEAR_NAMED_ACCOUNT_MANUAL_CHECK: Object.freeze(['extension-page'] as const)
})
