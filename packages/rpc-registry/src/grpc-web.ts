import type { SubtreePool } from './types'

const DATA_FRAME = 0x00
const TRAILER_FRAME = 0x80
const COMPRESSED_FLAG = 0x01

export interface ParsedGrpcWebResponse {
  dataFrames: Uint8Array[]
  trailers: Record<string, string>
}

interface VarintResult {
  value: bigint
  nextOffset: number
}

export function encodeGrpcWebRequest(payload: Uint8Array): Uint8Array {
  const framed = new Uint8Array(5 + payload.length)
  new DataView(framed.buffer).setUint32(1, payload.length)
  framed.set(payload, 5)
  return framed
}

export function encodeBlockRequest(height: number): Uint8Array {
  assertPositiveSafeInteger(height, 'Block height')
  return Uint8Array.from([0x08, ...encodeVarint(height)])
}

export function encodeBlockRangeRequest(height: number): Uint8Array {
  const blockId = encodeBlockRequest(height)
  return Uint8Array.from([...byteField(1, blockId), ...byteField(2, blockId)])
}

export function encodeTransactionRequest(txid: Uint8Array): Uint8Array {
  return Uint8Array.from(byteField(3, txid))
}

export function encodeTransparentRequest(
  method: 'GetTaddressTxids' | 'GetAddressUtxosStream',
  network: string,
  height: number
): Uint8Array {
  const address = new TextEncoder().encode(
    network === 'testnet'
      ? 'tm9iMLAuYMzJ6jtFLcA7rzUmfreGuKvr7Ma'
      : 't1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs'
  )
  const addressField = byteField(1, address)
  return method === 'GetTaddressTxids'
    ? Uint8Array.from([...addressField, ...byteField(2, encodeBlockRangeRequest(height))])
    : Uint8Array.from([...addressField, 0x10, ...encodeVarint(height), 0x18, 1])
}

function byteField(field: number, value: Uint8Array): number[] {
  return [field * 8 + 2, ...encodeVarint(value.length), ...value]
}

export function validateCompactBlock(message: Uint8Array, height: number): Uint8Array | undefined {
  const fields = decodeFields(message)
  if (fields.get(2)?.[0] !== BigInt(height)) {
    throw new Error(`Compact block does not match requested height ${height}`)
  }
  const transactions = fields.get(7)
  if (!transactions?.length) return
  const first = transactions[0]
  const hash = first instanceof Uint8Array ? decodeFields(first).get(2)?.[0] : undefined
  if (!(hash instanceof Uint8Array) || hash.length !== 32) {
    throw new Error('Compact block contains an invalid transaction ID')
  }
  return hash
}

export function validateTreeState(message: Uint8Array, height: number, network: string): void {
  const fields = decodeFields(message)
  const expectedNetwork = network === 'testnet' ? 'test' : 'main'
  if (fields.get(2)?.[0] !== BigInt(height) || textField(fields, 1) !== expectedNetwork) {
    throw new Error(`Tree state does not match requested network and height ${height}`)
  }
  if (!/^[0-9a-f]{64}$/i.test(textField(fields, 3)) || !isHexBytes(textField(fields, 5))) {
    throw new Error('Tree state contains an invalid block hash or Sapling tree')
  }
  for (const field of [6, 7]) {
    if (fields.has(field) && !isHexBytes(textField(fields, field))) {
      throw new Error('Tree state contains an invalid shielded tree')
    }
  }
}

export function validateRawTransaction(message: Uint8Array, height: number): void {
  const fields = decodeFields(message)
  const data = fields.get(1)?.[0]
  if (!(data instanceof Uint8Array) || data.length === 0 || fields.get(2)?.[0] !== BigInt(height)) {
    throw new Error(`Missing transaction data or incorrect mined height ${height}`)
  }
}

export function validateAddressUtxo(message: Uint8Array): void {
  const txid = decodeFields(message).get(1)?.[0]
  if (!(txid instanceof Uint8Array) || txid.length !== 32) {
    throw new Error('UTXO contains an invalid transaction ID')
  }
}

function isHexBytes(value: string): boolean {
  return value.length > 0 && value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value)
}

type ProtobufFields = Map<number, (bigint | Uint8Array)[]>

function textField(fields: ProtobufFields, field: number): string {
  const value = fields.get(field)?.[0]
  return value instanceof Uint8Array ? new TextDecoder().decode(value) : ''
}

function decodeFields(message: Uint8Array): ProtobufFields {
  const fields: ProtobufFields = new Map()
  let offset = 0
  while (offset < message.length) {
    const key = readVarint(message, offset)
    const field = Number(key.value >> 3n)
    const wireType = Number(key.value & 0x07n)
    if (!field) throw new Error('Invalid protobuf field number')
    offset = key.nextOffset
    let value: bigint | Uint8Array
    if (wireType === 0) {
      const decoded = readVarint(message, offset)
      value = decoded.value
      offset = decoded.nextOffset
    } else if (wireType === 2) {
      const length = readVarint(message, offset)
      offset = skipField(message, offset, wireType)
      value = message.subarray(length.nextOffset, offset)
    } else {
      offset = skipField(message, offset, wireType)
      continue
    }
    const values = fields.get(field)
    if (values) values.push(value)
    else fields.set(field, [value])
  }
  return fields
}

const SHIELDED_PROTOCOL: Record<SubtreePool, number> = { sapling: 0, orchard: 1, ironwood: 2 }

export function encodeSubtreeRootsRequest(pool: SubtreePool, maxEntries: number): Uint8Array {
  return Uint8Array.from([0x10, SHIELDED_PROTOCOL[pool], 0x18, ...encodeVarint(maxEntries)])
}

export function validateSubtreeRoot(message: Uint8Array): void {
  let offset = 0
  let hasRootHash = false
  let hasBlockHash = false
  let hasBlockHeight = false

  while (offset < message.length) {
    const key = readVarint(message, offset)
    offset = key.nextOffset
    const field = Number(key.value >> 3n)
    const wireType = Number(key.value & 0x07n)
    if ((field === 2 || field === 3) && wireType === 2) {
      const size = readVarint(message, offset)
      if (size.value !== 32n) throw new Error('Invalid subtree root hash length')
      offset = checkedOffset(message, size.nextOffset, 32)
      if (field === 2) hasRootHash = true
      else hasBlockHash = true
    } else if (field === 4 && wireType === 0) {
      const height = readVarint(message, offset)
      offset = height.nextOffset
      hasBlockHeight = height.value > 0n
    } else {
      offset = skipField(message, offset, wireType)
    }
  }

  if (!hasRootHash || !hasBlockHash || !hasBlockHeight) {
    throw new Error('Incomplete subtree root data frame')
  }
}

export function parseGrpcWebResponse(body: Uint8Array, headers?: Headers): ParsedGrpcWebResponse {
  const dataFrames: Uint8Array[] = []
  const trailers: Record<string, string> = {}
  let offset = 0
  let foundTrailers = false

  if (body.length === 0) {
    const status = headers?.get('grpc-status')
    if (status !== undefined && status !== null) {
      trailers['grpc-status'] = status
      const message = headers?.get('grpc-message')
      if (message) trailers['grpc-message'] = message
      foundTrailers = true
    }
  }

  while (offset < body.length) {
    if (body.length - offset < 5) {
      throw new Error('Truncated gRPC-Web frame header')
    }

    const flags = body[offset]
    const length = new DataView(body.buffer, body.byteOffset + offset + 1, 4).getUint32(0)
    offset += 5

    if (offset + length > body.length) {
      throw new Error('Truncated gRPC-Web frame payload')
    }
    if ((flags & COMPRESSED_FLAG) !== 0) {
      throw new Error('Compressed gRPC-Web frames are not supported by the monitor')
    }

    const frameType = flags & ~COMPRESSED_FLAG
    const payload = body.subarray(offset, offset + length)
    offset += length

    if (frameType === TRAILER_FRAME) {
      if (foundTrailers) {
        throw new Error('Multiple gRPC-Web trailer frames')
      }
      Object.assign(trailers, parseTrailers(payload))
      foundTrailers = true
      continue
    }

    if (frameType !== DATA_FRAME) {
      throw new Error(`Unsupported gRPC-Web frame flags: 0x${flags.toString(16)}`)
    }
    if (foundTrailers) {
      throw new Error('gRPC-Web data frame received after trailers')
    }
    dataFrames.push(payload)
  }

  if (!foundTrailers) {
    throw new Error('Missing gRPC-Web trailer frame')
  }

  const status = trailers['grpc-status']
  if (status === undefined) {
    throw new Error('Missing grpc-status trailer')
  }
  if (status !== '0') {
    const message = decodeGrpcMessage(trailers['grpc-message'])
    throw new Error(`gRPC status ${status}${message ? `: ${message}` : ''}`)
  }

  return { dataFrames, trailers }
}

export function decodeBlockHeight(message: Uint8Array): number {
  let offset = 0
  let height: bigint | undefined

  while (offset < message.length) {
    const key = readVarint(message, offset)
    offset = key.nextOffset
    const fieldNumber = Number(key.value >> 3n)
    const wireType = Number(key.value & 0x07n)

    if (fieldNumber === 1) {
      if (wireType !== 0) {
        throw new Error('Invalid BlockID height wire type')
      }
      const decoded = readVarint(message, offset)
      height = decoded.value
      offset = decoded.nextOffset
      continue
    }

    offset = skipField(message, offset, wireType)
  }

  if (height === undefined || height === 0n) {
    throw new Error('BlockID response does not contain a positive height')
  }
  if (height > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('BlockID height exceeds the JavaScript safe integer range')
  }
  return Number(height)
}

export function encodeVarint(value: number): number[] {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Varint value must be a non-negative safe integer')
  }

  const bytes: number[] = []
  let remaining = BigInt(value)
  do {
    let byte = Number(remaining & 0x7fn)
    remaining >>= 7n
    if (remaining > 0n) byte |= 0x80
    bytes.push(byte)
  } while (remaining > 0n)

  return bytes
}

function parseTrailers(payload: Uint8Array): Record<string, string> {
  const text = new TextDecoder().decode(payload)
  const trailers: Record<string, string> = {}

  for (const line of text.split('\r\n')) {
    if (!line) continue
    const separator = line.indexOf(':')
    if (separator <= 0) {
      throw new Error('Malformed gRPC-Web trailer line')
    }
    const name = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (name in trailers && trailers[name] !== value) {
      throw new Error(`Conflicting gRPC-Web trailer: ${name}`)
    }
    trailers[name] = value
  }

  return trailers
}

function decodeGrpcMessage(value?: string): string {
  if (!value) return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function readVarint(bytes: Uint8Array, offset: number): VarintResult {
  let value = 0n
  let shift = 0n

  for (let index = offset; index < bytes.length && index < offset + 10; index += 1) {
    const byte = bytes[index]
    value |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value, nextOffset: index + 1 }
    }
    shift += 7n
  }

  throw new Error('Invalid or truncated protobuf varint')
}

function skipField(bytes: Uint8Array, offset: number, wireType: number): number {
  switch (wireType) {
    case 0:
      return readVarint(bytes, offset).nextOffset
    case 1:
      return checkedOffset(bytes, offset, 8)
    case 2: {
      const length = readVarint(bytes, offset)
      if (length.value > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('Protobuf field length exceeds the safe integer range')
      }
      return checkedOffset(bytes, length.nextOffset, Number(length.value))
    }
    case 5:
      return checkedOffset(bytes, offset, 4)
    default:
      throw new Error(`Unsupported protobuf wire type: ${wireType}`)
  }
}

function checkedOffset(bytes: Uint8Array, offset: number, length: number): number {
  const nextOffset = offset + length
  if (nextOffset > bytes.length) {
    throw new Error('Truncated protobuf field')
  }
  return nextOffset
}

function assertPositiveSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer`)
  }
}
