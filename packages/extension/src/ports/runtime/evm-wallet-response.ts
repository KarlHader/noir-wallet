import {
  EVM_WALLET_RUNTIME_ERROR_CODES,
  createEvmWalletRuntimeError,
  type EvmWalletRuntimeErrorCode
} from '@/core/chains/evm/runtime-contract'

export type RuntimeMessenger = (message: Readonly<Record<string, unknown>>) => Promise<unknown>

export type EvmWalletClientErrorCode = EvmWalletRuntimeErrorCode | 'invalid-response'

export class EvmWalletClientError extends Error {
  readonly code: EvmWalletClientErrorCode
  readonly shortfallRaw?: string

  constructor(code: EvmWalletClientErrorCode, message: string, shortfallRaw?: string) {
    super(message)
    this.name = 'EvmWalletClientError'
    this.code = code
    this.shortfallRaw = shortfallRaw
  }
}

export function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new EvmWalletClientError('invalid-response', `${label} must be an object`)
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new EvmWalletClientError('invalid-response', `${label} must be a plain object`)
  }
  return value as Record<string, unknown>
}

export function assertExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  label: string
): void {
  if (
    Object.keys(value).length !== required.length ||
    required.some(key => !Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new EvmWalletClientError('invalid-response', `${label} has invalid fields`)
  }
}

const runtimeErrorCodes = new Set<EvmWalletRuntimeErrorCode>(EVM_WALLET_RUNTIME_ERROR_CODES)

export function parseRuntimeError(value: unknown): EvmWalletClientError {
  const error = readRecord(value, 'EVM runtime error')
  const hasShortfall = Object.prototype.hasOwnProperty.call(error, 'shortfallRaw')
  assertExactKeys(
    error,
    hasShortfall ? ['code', 'message', 'shortfallRaw'] : ['code', 'message'],
    'EVM runtime error'
  )
  if (
    typeof error.code !== 'string' ||
    !runtimeErrorCodes.has(error.code as EvmWalletRuntimeErrorCode) ||
    typeof error.message !== 'string' ||
    error.message.length === 0 ||
    error.message.length > 256
  ) {
    throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime error')
  }
  const canonical = createEvmWalletRuntimeError(error.code as EvmWalletRuntimeErrorCode)
  if (error.message !== canonical.message) {
    throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime error')
  }
  if (
    hasShortfall &&
    (canonical.code !== 'insufficient-funds' ||
      typeof error.shortfallRaw !== 'string' ||
      !/^[1-9][0-9]{0,77}$/.test(error.shortfallRaw))
  ) {
    throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime error')
  }
  return new EvmWalletClientError(
    canonical.code,
    canonical.message,
    hasShortfall ? (error.shortfallRaw as string) : undefined
  )
}

export function parseRuntimeResult<T>(value: unknown, parseResult: (result: unknown) => T): T {
  const response = readRecord(value, 'EVM runtime response')
  if (Object.prototype.hasOwnProperty.call(response, 'error')) {
    assertExactKeys(response, ['error'], 'EVM runtime error response')
    throw parseRuntimeError(response.error)
  }
  assertExactKeys(response, ['result'], 'EVM runtime result response')
  try {
    return parseResult(response.result)
  } catch (error) {
    if (error instanceof EvmWalletClientError) throw error
    throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime result')
  }
}

export function parseClientInput<T>(parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    if (error instanceof EvmWalletClientError) throw error
    throw new EvmWalletClientError('invalid-request', 'The EVM wallet request is invalid')
  }
}
