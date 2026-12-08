/**
 * Pure checks for a Noir NEAR named account.
 * A named id is one prefix plus `.near` (mainnet) or `.testnet` (testnet).
 * Malformed ids are invalid. A well-formed id for the other network is a mismatch.
 * Reserved prefixes are rejected only after the id is valid on the requested network.
 */

export const NEAR_NAMED_ACCOUNT_MIN_PREFIX_LENGTH = 6
export const NEAR_NAMED_ACCOUNT_MAX_LENGTH = 64

export const RESERVED_PREFIXES = Object.freeze([
  'noir',
  'zknoir',
  'near',
  'admin',
  'support',
  'official',
  'wallet'
] as const)

/** Account that receives the named-account creation proof. It is not part of the signed JSON. */
export const NAMED_ACCOUNT_PROOF_RECIPIENT = 'noir-near-account-relayer'

const NAMED_ACCOUNT_PROOF_ACTION = 'near-named-account-create'
const NAMED_ACCOUNT_PREFIX_PATTERN = /^[a-z0-9]+([-_][a-z0-9]+)*$/
const ETHEREUM_ADDRESS_PREFIX_PATTERN = /^0x[0-9a-f]{40}$/

/**
 * Lowercase words joined without a separator. Two of these plus three digits
 * stay inside the prefix charset and under the 64-character account limit.
 */
const NAMED_ACCOUNT_PREFIX_WORDS = Object.freeze([
  'amber',
  'anchor',
  'autumn',
  'basin',
  'birch',
  'breeze',
  'cedar',
  'cinder',
  'cloud',
  'coral',
  'creek',
  'crystal',
  'dawn',
  'delta',
  'ember',
  'falcon',
  'field',
  'flint',
  'frost',
  'garden',
  'glade',
  'harbor',
  'hazel',
  'hollow',
  'ivory',
  'juniper',
  'lagoon',
  'late',
  'lichen',
  'maple',
  'meadow',
  'mist',
  'moss',
  'north',
  'ocean',
  'orbit',
  'pebble',
  'pine',
  'quartz',
  'raven',
  'ridge',
  'river',
  'sierra',
  'silver',
  'spring',
  'stone',
  'summit',
  'timber',
  'tower',
  'valley',
  'willow',
  'winter'
])

export type NearNamedAccountNetwork = 'mainnet' | 'testnet'

export type NamedAccountIdValidation =
  | 'ok'
  | 'invalid_account_id'
  | 'reserved_account_id'
  | 'network_mismatch'

export interface NamedAccountProofMessageInput {
  readonly network: NearNamedAccountNetwork
  readonly accountId: string
  readonly publicKey: string
  /** Unix time in whole seconds. Serialized JSON must keep this as a number. */
  readonly issuedAt: number
}

function namedAccountSuffix(network: NearNamedAccountNetwork): 'near' | 'testnet' {
  return network === 'mainnet' ? 'near' : 'testnet'
}

function isReservedPrefix(prefix: string): boolean {
  return RESERVED_PREFIXES.some(
    reserved =>
      prefix === reserved || prefix.startsWith(`${reserved}-`) || prefix.startsWith(`${reserved}_`)
  )
}

/** Returns ok, or why this named account cannot be used on the requested network. */
export function validateNamedAccountId(
  accountId: string,
  network: NearNamedAccountNetwork
): NamedAccountIdValidation {
  if ((network !== 'mainnet' && network !== 'testnet') || typeof accountId !== 'string') {
    return 'invalid_account_id'
  }
  if (
    accountId.length < 2 ||
    accountId.length > NEAR_NAMED_ACCOUNT_MAX_LENGTH ||
    accountId !== accountId.toLowerCase()
  ) {
    return 'invalid_account_id'
  }

  const separator = accountId.indexOf('.')
  // A second dot is a subaccount. Named accounts created here are a single label.
  if (separator <= 0 || separator !== accountId.lastIndexOf('.')) return 'invalid_account_id'

  const prefix = accountId.slice(0, separator)
  const suffix = accountId.slice(separator + 1)
  if (suffix !== 'near' && suffix !== 'testnet') return 'invalid_account_id'
  if (prefix.length < NEAR_NAMED_ACCOUNT_MIN_PREFIX_LENGTH) return 'invalid_account_id'
  if (!NAMED_ACCOUNT_PREFIX_PATTERN.test(prefix)) return 'invalid_account_id'
  if (ETHEREUM_ADDRESS_PREFIX_PATTERN.test(prefix)) return 'invalid_account_id'
  if (suffix !== namedAccountSuffix(network)) return 'network_mismatch'
  if (isReservedPrefix(prefix)) return 'reserved_account_id'
  return 'ok'
}

function randomBelow(limit: number): number {
  if (!Number.isInteger(limit) || limit <= 0 || limit > 0x1_0000_0000) {
    throw new Error('NEAR named account prefix range is invalid')
  }
  const values = new Uint32Array(1)
  const range = 0x1_0000_0000
  const threshold = range - (range % limit)
  let sample = threshold
  do {
    crypto.getRandomValues(values)
    sample = values[0]
  } while (sample >= threshold)
  return sample % limit
}

/**
 * Builds a prefix such as latetower433 from two word-list entries and three digits.
 * The result passes named-account validation on both mainnet and testnet.
 */
export function generateNamedAccountPrefix(): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const prefix = `${NAMED_ACCOUNT_PREFIX_WORDS[randomBelow(NAMED_ACCOUNT_PREFIX_WORDS.length)]}${
      NAMED_ACCOUNT_PREFIX_WORDS[randomBelow(NAMED_ACCOUNT_PREFIX_WORDS.length)]
    }${randomBelow(1_000).toString().padStart(3, '0')}`
    if (
      validateNamedAccountId(`${prefix}.near`, 'mainnet') === 'ok' &&
      validateNamedAccountId(`${prefix}.testnet`, 'testnet') === 'ok'
    ) {
      return prefix
    }
  }
  throw new Error('Unable to generate a NEAR named account prefix')
}

/**
 * Compact JSON the account key signs. Callers validate the account id first.
 * Key order is action, network, accountId, publicKey, issuedAt.
 * issuedAt is Unix seconds and must serialize as a JSON number. This helper does not read the clock.
 */
export function buildNamedAccountProofMessage(input: NamedAccountProofMessageInput): string {
  if (input.network !== 'mainnet' && input.network !== 'testnet') {
    throw new Error('NEAR named account proof network is invalid')
  }
  if (typeof input.accountId !== 'string' || typeof input.publicKey !== 'string') {
    throw new Error('NEAR named account proof fields must be strings')
  }
  if (!Number.isSafeInteger(input.issuedAt)) {
    throw new Error('NEAR named account proof issuedAt must be a safe integer')
  }
  return JSON.stringify({
    action: NAMED_ACCOUNT_PROOF_ACTION,
    network: input.network,
    accountId: input.accountId,
    publicKey: input.publicKey,
    issuedAt: input.issuedAt
  })
}
