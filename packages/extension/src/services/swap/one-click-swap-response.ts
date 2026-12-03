import { formatUnits } from 'viem'
import type { QuoteResult, SwapStatus, SwapStatusType } from '@/core/services/intents-api'
import { parseOneClickDepositMemo } from '@/core/services/near-intents/one-click-order'

const SWAP_STATUS_TYPES = Object.freeze([
  'KNOWN_DEPOSIT_TX',
  'PENDING_DEPOSIT',
  'INCOMPLETE_DEPOSIT',
  'PROCESSING',
  'SUCCESS',
  'REFUNDED',
  'FAILED'
] as const satisfies readonly SwapStatusType[])

const QUOTE_RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,77})$/
const QUOTE_STRING_LIMIT = 512

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readQuoteString(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > QUOTE_STRING_LIMIT ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value)
  ) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return value
}

function readQuoteRawAmount(value: unknown, label: string): string {
  if (typeof value !== 'string' || !QUOTE_RAW_AMOUNT_PATTERN.test(value)) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return value
}

export function parseQuoteSuccessResponse(value: unknown): QuoteResult {
  if (!isRecord(value) || !isRecord(value.quote)) {
    throw new Error('Invalid Near Intents quote response')
  }
  const quote = value.quote
  const deadline = readQuoteString(quote.deadline, 'deadline')
  const depositMemo =
    quote.depositMemo == null || quote.depositMemo === ''
      ? undefined
      : parseOneClickDepositMemo(quote.depositMemo, 'Near Intents deposit memo')
  if (!Number.isSafeInteger(Date.parse(deadline))) {
    throw new Error('Invalid Near Intents deadline')
  }
  const parsed = Object.freeze({
    amountIn: readQuoteRawAmount(quote.amountIn, 'input amount'),
    amountOut: readQuoteRawAmount(quote.amountOut, 'output amount'),
    minAmountOut: readQuoteRawAmount(quote.minAmountOut, 'minimum output amount'),
    amountInFormatted: readQuoteString(quote.amountInFormatted, 'formatted input amount'),
    amountOutFormatted: readQuoteString(quote.amountOutFormatted, 'formatted output amount'),
    ...(quote.amountInUsd === undefined
      ? {}
      : { amountInUsd: readQuoteString(quote.amountInUsd, 'input USD amount') }),
    ...(quote.amountOutUsd === undefined
      ? {}
      : { amountOutUsd: readQuoteString(quote.amountOutUsd, 'output USD amount') }),
    depositAddress: readQuoteString(quote.depositAddress, 'deposit address'),
    ...(depositMemo ? { depositMemo } : {}),
    deadline
  })
  if (BigInt(parsed.minAmountOut) > BigInt(parsed.amountOut)) {
    throw new Error('Near Intents minimum output exceeds its expected output')
  }
  return Object.freeze({
    quoteStatus: 'success' as const,
    quoteSuccessResult: Object.freeze({ quote: parsed })
  })
}

function readOptionalQuoteString(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : readQuoteString(value, label)
}

function readOptionalStatusAmount(value: unknown): string | undefined {
  return value === undefined || value === null || value === ''
    ? undefined
    : readQuoteString(value, 'formatted status output amount')
}

function readOptionalExplorerUrl(value: unknown, label: string): string | undefined {
  return value === undefined || value === '' ? undefined : readQuoteString(value, label)
}

function readStatusTransactionHashes(
  value: unknown,
  label: string
): Array<{ hash: string; explorerUrl?: string }> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 32) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  const hashes = value.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`Invalid Near Intents ${label}`)
    const hash = readQuoteString(entry.hash, `${label}[${index}].hash`)
    const explorerUrl = readOptionalExplorerUrl(entry.explorerUrl, `${label}[${index}].explorerUrl`)
    return Object.freeze({ hash, ...(explorerUrl === undefined ? {} : { explorerUrl }) })
  })
  if (new Set(hashes.map(entry => entry.hash)).size !== hashes.length) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return hashes
}

export function parseSwapStatusResponse(value: unknown, outputDecimals?: number): SwapStatus {
  if (!isRecord(value)) throw new Error('Invalid Near Intents status response')
  const rheaStatusCandidate = value.status_response
  if (
    rheaStatusCandidate !== undefined &&
    rheaStatusCandidate !== null &&
    !isRecord(rheaStatusCandidate)
  ) {
    throw new Error('Invalid Near Intents RHEA status response')
  }
  const rheaStatus = isRecord(rheaStatusCandidate) ? rheaStatusCandidate : undefined
  const returnedStatus = value.status ?? rheaStatus?.status ?? 'PENDING_DEPOSIT'
  const rawStatus = returnedStatus === 'COMPLETED' ? 'SUCCESS' : returnedStatus
  if (typeof rawStatus !== 'string' || !SWAP_STATUS_TYPES.includes(rawStatus as SwapStatusType)) {
    throw new Error('Invalid Near Intents status')
  }
  const detailsCandidate = value.swapDetails ?? rheaStatus?.swapDetails
  const details = detailsCandidate === undefined ? undefined : detailsCandidate
  if (details !== undefined && !isRecord(details)) {
    throw new Error('Invalid Near Intents swap details')
  }
  const originChainTxHashes = readStatusTransactionHashes(
    details?.originChainTxHashes,
    'origin transaction hashes'
  )
  const destinationChainTxHashes = readStatusTransactionHashes(
    details?.destinationChainTxHashes,
    'destination transaction hashes'
  )
  const amountOutFormatted =
    readOptionalStatusAmount(details?.amountOutFormatted) ??
    (outputDecimals !== undefined && details?.amountOut != null && details.amountOut !== ''
      ? formatUnits(
          BigInt(readQuoteRawAmount(details.amountOut, 'settled output amount')),
          outputDecimals
        )
      : undefined)
  const quoteResponseCandidate =
    value.quoteResponse ?? rheaStatus?.quoteResponse ?? value.quote_response
  if (quoteResponseCandidate !== undefined && !isRecord(quoteResponseCandidate)) {
    throw new Error('Invalid Near Intents status quote response')
  }
  const quoteRequestCandidate = quoteResponseCandidate?.quoteRequest
  if (quoteRequestCandidate !== undefined && !isRecord(quoteRequestCandidate)) {
    throw new Error('Invalid Near Intents status quote request')
  }
  const originAsset = readOptionalQuoteString(
    quoteRequestCandidate?.originAsset,
    'status origin asset'
  )
  const destinationAsset = readOptionalQuoteString(
    quoteRequestCandidate?.destinationAsset,
    'status destination asset'
  )
  const swapDetails =
    amountOutFormatted === undefined &&
    originChainTxHashes === undefined &&
    destinationChainTxHashes === undefined
      ? undefined
      : Object.freeze({
          ...(amountOutFormatted === undefined ? {} : { amountOutFormatted }),
          ...(originChainTxHashes === undefined ? {} : { originChainTxHashes }),
          ...(destinationChainTxHashes === undefined ? {} : { destinationChainTxHashes })
        })
  return Object.freeze({
    status: rawStatus as SwapStatusType,
    ...(swapDetails === undefined ? {} : { swapDetails }),
    ...(originAsset === undefined ? {} : { originAsset }),
    ...(destinationAsset === undefined ? {} : { destinationAsset })
  })
}
