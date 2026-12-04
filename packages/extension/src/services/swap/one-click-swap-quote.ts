import {
  NOIR_SWAP_APP_FEES,
  NOIR_SWAP_REFERRAL,
  getConfidentialFundingNetworkConfig
} from '@/config/intents'
import {
  FetchHttpError,
  FetchTimeoutError,
  FetchResponseTooLargeError,
  fetchWithTimeout
} from '@/lib/fetch-utils'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import { isNymTunnelError } from '@/core/nym/private-fetch-relay'
import { NYM_BROADCAST_UNAVAILABLE_MESSAGE } from '@/core/zcash/wallet-rpc-errors'
import type { QuoteParams, QuoteResult } from '@/core/services/intents-api'
import {
  createOneClickQuoteRequest,
  matchesOneClickQuoteViewer,
  requestOneClickQuote
} from './one-click-quote'
import { parseQuoteSuccessResponse } from './one-click-swap-response'

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function getSwapQuoteErrorMessage(error: unknown): string {
  if (isNymTunnelError(error)) return NYM_BROADCAST_UNAVAILABLE_MESSAGE
  if (error instanceof FetchTimeoutError) return 'Swap quote request timed out. Please try again.'
  if (error instanceof FetchResponseTooLargeError)
    return 'Swap quotes are temporarily unavailable. Please try again.'
  if (error instanceof FetchHttpError) {
    if (error.status === 429) return 'Swap service is busy. Please try again shortly.'
    if (error.status >= 500) return 'Swap quotes are temporarily unavailable. Please try again.'
    return error.detail || 'Unable to get a swap quote. Please try again.'
  }
  if (error instanceof TypeError) return 'Unable to connect to the swap service. Please try again.'
  return error instanceof Error ? error.message : 'Unable to get a swap quote. Please try again.'
}

/**
 * Fetches cross-chain swap quote from the API
 */
export async function fetchQuote(params: QuoteParams): Promise<QuoteResult> {
  assertMainnetProtocolFeature('Swap')
  try {
    const oneClickApiUrl = getConfidentialFundingNetworkConfig('mainnet')?.oneClickApiUrl
    if (!oneClickApiUrl) throw new Error('Near Intents quote is unavailable')
    const requestBody = createOneClickQuoteRequest({
      originAsset: params.originAsset,
      destinationAsset: params.destinationAsset,
      amount: params.amount,
      refundTo: params.refundTo,
      recipient: params.recipient,
      dry: false,
      swapType: 'EXACT_INPUT',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'DESTINATION_CHAIN',
      depositType: 'ORIGIN_CHAIN',
      referral: NOIR_SWAP_REFERRAL,
      slippageTolerance: params.slippageTolerance ?? 50,
      appFees: NOIR_SWAP_APP_FEES
    })

    const response = await requestOneClickQuote(
      oneClickApiUrl,
      requestBody,
      (url, init) => fetchWithTimeout(url, { ...init, timeoutMs: 20000, maxBytes: 1024 * 1024 }),
      { viewer: params.viewer, signal: params.signal }
    )

    const data = await response.json()

    if (data?.quote) {
      if (params.validateQuoteRequest) {
        const echoed = data.quoteRequest
        const sameAddress = (left: unknown, right: string) =>
          typeof left === 'string' &&
          (/^0x[0-9a-fA-F]{40}$/.test(right)
            ? left.toLowerCase() === right.toLowerCase()
            : left === right)
        if (
          !isRecord(echoed) ||
          [
            'originAsset',
            'destinationAsset',
            'amount',
            'swapType',
            'refundType',
            'recipientType',
            'depositType'
          ].some(key => echoed[key] !== requestBody[key as keyof typeof requestBody]) ||
          !sameAddress(echoed.refundTo, requestBody.refundTo) ||
          !sameAddress(echoed.recipient, requestBody.recipient) ||
          !matchesOneClickQuoteViewer(echoed, params.viewer) ||
          Number(echoed.slippageTolerance) !== requestBody.slippageTolerance
        ) {
          throw new Error('Near Intents quote changed its request')
        }
      }
      return parseQuoteSuccessResponse(data)
    } else {
      return {
        quoteStatus: 'error',
        message: data?.message || 'Failed to get quote'
      }
    }
  } catch (error) {
    return {
      quoteStatus: 'error',
      message: getSwapQuoteErrorMessage(error)
    }
  }
}
