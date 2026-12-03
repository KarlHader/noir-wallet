import type { ChainId } from '@/core/chains/domain'
import { parseSigningSummary } from './signing-summary-validation'
import type { SigningSummary } from './signing-summary'

const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function readableMessage(bytes: Uint8Array): string | undefined {
  try {
    const decoded = textDecoder.decode(bytes)
    return /\p{C}/u.test(decoded.replace(/\r\n|[\t\n]/g, '')) ? undefined : decoded
  } catch {
    return undefined
  }
}

export function createEvmPersonalMessageSummary(
  chainId: ChainId,
  signer: string,
  bytes: Uint8Array,
  sha256: string
): SigningSummary {
  const readable = readableMessage(bytes)
  const message = {
    encoding: readable === undefined ? 'hex' : 'utf8',
    value: readable ?? `0x${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`,
    byteLength: bytes.byteLength,
    sha256
  }
  return parseSigningSummary(
    {
      schema: 'evm.personal-message.v1',
      chainId,
      operation: 'message',
      review:
        message.encoding === 'utf8'
          ? { level: 'standard', issues: [] }
          : { level: 'caution', issues: [{ code: 'opaque-message' }] },
      fields: { signer, message }
    },
    { family: 'evm', chainId, operation: 'message' }
  )
}
