import { bech32, bech32m } from '@scure/base'
import bs58check from 'bs58check'
import type { FundingSource, Network } from '../../types/wallet'

export const TEX_TRANSPARENT_ONLY_MESSAGE = 'This TEX address only accepts transparent ZEC.'

const BASE58_RECEIVER = /^[a-km-zA-HJ-NP-Z1-9]{33}$/
const UNIFIED_RECEIVER = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/
const ZNS_SUFFIX = /\.(?:zcash|zec)$/i
const BARE_ZNS_NAME = /^[a-z0-9]{1,62}$/i

type AddressFormat = Readonly<{
  prefix: string
  network: Network
  scheme: string
  receiver?: RegExp
  /** Bech32 payload length; the decoded HRP must equal `prefix` exactly. */
  bech32Bytes?: number
  texVersion?: readonly [number, number]
  supportsMemo?: boolean
}>

const ADDRESS_FORMATS: readonly AddressFormat[] = [
  {
    prefix: 't1',
    network: 'mainnet',
    scheme: 'zcash-transparent-p2pkh',
    receiver: BASE58_RECEIVER
  },
  { prefix: 't3', network: 'mainnet', scheme: 'zcash-transparent-p2sh', receiver: BASE58_RECEIVER },
  {
    prefix: 'tm',
    network: 'testnet',
    scheme: 'zcash-transparent-p2pkh',
    receiver: BASE58_RECEIVER
  },
  { prefix: 't2', network: 'testnet', scheme: 'zcash-transparent-p2sh', receiver: BASE58_RECEIVER },
  { prefix: 'tex1', network: 'mainnet', scheme: 'zcash-tex', texVersion: [0x1c, 0xb8] },
  { prefix: 'textest1', network: 'testnet', scheme: 'zcash-tex', texVersion: [0x1d, 0x25] },
  {
    prefix: 'u1',
    network: 'mainnet',
    scheme: 'zcash-full-unified',
    receiver: UNIFIED_RECEIVER,
    supportsMemo: true
  },
  {
    prefix: 'utest1',
    network: 'testnet',
    scheme: 'zcash-full-unified',
    receiver: UNIFIED_RECEIVER,
    supportsMemo: true
  },
  // Sapling payment addresses are Bech32 (ZIP 173) over a 43-byte payload, so
  // their data part can contain `0` and `l`, which Base58 excludes.
  {
    prefix: 'zs',
    network: 'mainnet',
    scheme: 'zcash-sapling',
    bech32Bytes: 43,
    supportsMemo: true
  },
  {
    prefix: 'ztestsapling',
    network: 'testnet',
    scheme: 'zcash-sapling',
    bech32Bytes: 43,
    supportsMemo: true
  }
]

function matchesAddressFormat(format: AddressFormat, value: string, receiver: string): boolean {
  if (!value.startsWith(format.prefix)) return false
  if (format.bech32Bytes === undefined) return Boolean(format.receiver?.test(receiver))
  try {
    const { prefix, bytes } = bech32.decodeToBytes(value)
    return prefix === format.prefix && bytes.length === format.bech32Bytes
  } catch {
    return false
  }
}

function getAddressFormat(value: string): AddressFormat | undefined {
  const lower = value.toLowerCase()
  return ADDRESS_FORMATS.find(format => lower.startsWith(format.prefix))
}

export function getZcashAddressMemoSupport(value: string): boolean | undefined {
  const format = getAddressFormat(value)
  return format ? Boolean(format.supportsMemo) : undefined
}

export type ZcashRecipientAddress = Readonly<{
  kind: 'address'
  address: string
  scheme: string
  outputAddress: string
  supportsMemo: boolean
  requiredFundingSource?: FundingSource
}>

export function parseZcashRecipient(value: unknown, network: Network): ZcashRecipientAddress
export function parseZcashRecipient(
  value: unknown,
  network: Network,
  allowZns: true
): ZcashRecipientAddress | Readonly<{ kind: 'zns'; name: string }>
export function parseZcashRecipient(
  value: unknown,
  network: Network,
  allowZns = false
): ZcashRecipientAddress | Readonly<{ kind: 'zns'; name: string }> {
  if (typeof value !== 'string' || !value || value.trim() !== value) {
    throw new Error('Invalid Zcash recipient.')
  }

  const format = getAddressFormat(value)
  const receiver = format ? value.slice(format.prefix.length) : ''
  if (format?.texVersion) {
    if (format.network !== network || receiver.length !== 38) {
      throw new Error('Invalid Zcash TEX address.')
    }
    const { bytes } = bech32m.decodeToBytes(value)
    if (bytes.length !== 20) throw new Error('Invalid Zcash TEX address.')
    return {
      kind: 'address',
      address: value,
      scheme: format.scheme,
      outputAddress: bs58check.encode(Uint8Array.from([...format.texVersion, ...bytes])),
      supportsMemo: false,
      requiredFundingSource: 'transparent'
    }
  }

  if (format && matchesAddressFormat(format, value, receiver)) {
    if (format.network !== network) throw new Error('Zcash address belongs to a different network.')
    return {
      kind: 'address',
      address: value,
      scheme: format.scheme,
      outputAddress: value,
      supportsMemo: Boolean(format.supportsMemo)
    }
  }

  if (allowZns && ZNS_SUFFIX.test(value) && value.replace(ZNS_SUFFIX, '')) {
    return { kind: 'zns', name: value.replace(ZNS_SUFFIX, '').toLowerCase() }
  }
  if (
    allowZns &&
    BARE_ZNS_NAME.test(value) &&
    !/^0x[0-9a-f]+$/i.test(value) &&
    !(format?.receiver === BASE58_RECEIVER && receiver.length === 33) &&
    format?.receiver !== UNIFIED_RECEIVER &&
    !(value.includes('1') && (bech32m.decodeUnsafe(value) || bech32.decodeUnsafe(value)))
  ) {
    return { kind: 'zns', name: value.toLowerCase() }
  }
  throw new Error('Invalid or unsupported Zcash recipient.')
}

export function normalizeZcashTransparentRecipient(value: string, network: Network): string | null {
  try {
    const recipient = parseZcashRecipient(value, network)
    if (recipient.scheme === 'zcash-tex') return recipient.address.toLowerCase()
    return recipient.scheme.startsWith('zcash-transparent-') ? recipient.address : null
  } catch {
    return null
  }
}

export function parseZcashAddress(
  value: unknown,
  network: Network
): Readonly<{ address: string; scheme: string }> {
  const { address, scheme, requiredFundingSource } = parseZcashRecipient(value, network)
  if (requiredFundingSource) throw new Error('Unsupported Zcash address for this operation.')
  return { address, scheme }
}

export function resolveZcashTransferFundingSource(
  recipient: ZcashRecipientAddress,
  requested: unknown
): FundingSource {
  if (requested !== undefined && requested !== 'shielded' && requested !== 'transparent') {
    throw new Error('Invalid params: "fundingSource" must be "shielded" or "transparent"')
  }
  const source = requested ?? recipient.requiredFundingSource ?? 'shielded'
  if (recipient.requiredFundingSource && source !== recipient.requiredFundingSource) {
    throw new Error(TEX_TRANSPARENT_ONLY_MESSAGE)
  }
  return source
}

export function zcashTransferOutputAddress(
  address: string,
  network: Network,
  fundingSource: FundingSource | undefined,
  memo?: string
): string {
  const recipient = parseZcashRecipient(address, network)
  resolveZcashTransferFundingSource(recipient, fundingSource ?? 'shielded')
  if (memo && !recipient.supportsMemo) throw new Error('This Zcash address cannot receive a memo.')
  return recipient.outputAddress
}
