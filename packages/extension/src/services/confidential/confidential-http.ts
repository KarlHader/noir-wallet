import { logDevelopmentError } from '@/lib/development-console'
import { fetchWithTimeout, jsonRequestInit } from '@/lib/fetch-utils'

const REQUEST_TIMEOUT_MS = 30_000

export class ConfidentialFundingApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly ambiguous: boolean,
    readonly businessCode: number | null = null
  ) {
    super(message)
    this.name = 'ConfidentialFundingApiError'
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch (error) {
    logDevelopmentError('[Confidential Funding] Invalid JSON response', error)
    throw new ConfidentialFundingApiError(
      response.ok
        ? 'Confidential service returned invalid data'
        : `Confidential request failed (${response.status})`,
      response.status,
      false
    )
  }
  if (!response.ok) {
    const message = isRecord(body)
      ? (optionalString(body, 'message') ??
        optionalString(body, 'msg') ??
        optionalString(body, 'error'))
      : undefined
    throw new ConfidentialFundingApiError(
      message ?? `Confidential request failed (${response.status})`,
      response.status,
      false
    )
  }
  if (isRecord(body) && typeof body.code === 'number') {
    if (body.code !== 0) {
      throw new ConfidentialFundingApiError(
        optionalString(body, 'msg') ??
          optionalString(body, 'message') ??
          'Confidential request failed',
        response.status,
        false,
        body.code
      )
    }
    return body.data
  }
  return body
}

export async function requestJson(
  url: string,
  { json, ...init }: RequestInit & { json?: unknown } = {},
  accessToken?: string
): Promise<unknown> {
  try {
    const response = await fetchWithTimeout(url, {
      ...jsonRequestInit(
        init,
        json,
        accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
      ),
      timeoutMs: REQUEST_TIMEOUT_MS,
      acceptHttpErrors: true
    })
    return await readJson(response)
  } catch (error) {
    if (error instanceof ConfidentialFundingApiError) throw error
    logDevelopmentError('[Confidential Funding] HTTP request error', error)
    throw new ConfidentialFundingApiError(
      'Confidential service is temporarily unavailable',
      null,
      true
    )
  }
}
