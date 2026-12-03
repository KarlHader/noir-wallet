import { TimeoutError } from '../../lib/async-utils'
import {
  isTransactionSubmissionUnknown,
  TransactionSubmissionUnknownError,
  ZcashFeeQuoteExpiredError,
  ZcashSyncRequiredError
} from '@/core/zcash/transfer-result'

export interface WorkerRpcErrorResponse {
  error: string
  errorType?: 'timeout' | 'submission_unknown' | 'zcash_sync_required' | 'zcash_fee_quote_expired'
  txId?: string
  txIds?: string[]
}

const isBoundedTransactionId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\x21-\x7e]{1,256}$/.test(value)

function boundedTransactionIds(txId: string, value: unknown): string[] {
  return Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 256 &&
    value.every(isBoundedTransactionId) &&
    value.includes(txId)
    ? [...value]
    : [txId]
}

export function encodeWorkerRpcError(error: unknown): WorkerRpcErrorResponse {
  if (error instanceof ZcashFeeQuoteExpiredError) {
    return { error: error.message, errorType: 'zcash_fee_quote_expired' }
  }
  if (error instanceof ZcashSyncRequiredError) {
    return { error: error.message, errorType: 'zcash_sync_required' }
  }
  return {
    error: error instanceof Error ? error.message : 'Worker RPC routing failed',
    ...(error instanceof TimeoutError ? { errorType: 'timeout' as const } : {}),
    ...(isTransactionSubmissionUnknown(error) && isBoundedTransactionId(error.txId)
      ? {
          errorType: 'submission_unknown' as const,
          txId: error.txId,
          txIds: boundedTransactionIds(error.txId, error.txIds)
        }
      : {})
  }
}

export function decodeWorkerRpcError(response: WorkerRpcErrorResponse): Error {
  if (response.errorType === 'zcash_fee_quote_expired') return new ZcashFeeQuoteExpiredError()
  if (response.errorType === 'zcash_sync_required') return new ZcashSyncRequiredError()
  if (response.errorType === 'submission_unknown' && isBoundedTransactionId(response.txId)) {
    return new TransactionSubmissionUnknownError(
      response.txId,
      response.error,
      boundedTransactionIds(response.txId, response.txIds)
    )
  }
  return response.errorType === 'timeout'
    ? new TimeoutError(response.error)
    : new Error(response.error)
}
