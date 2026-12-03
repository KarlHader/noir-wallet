import { ONE_CLICK_TOKEN_CATALOG_URL } from '@/config/intents'
import { fetchArrayBufferWithTimeout } from '@/lib/fetch-utils'

const MAXIMUM_CATALOG_BYTES = 8 * 1024 * 1024
export const ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS = 60_000

export interface OneClickCatalogRequestOptions {
  readonly fetcher?: typeof fetch
  readonly timeoutMs?: number
  readonly maxBytes?: number
}

export interface OneClickCatalogResponse {
  readonly value: unknown
  readonly byteLength: number
}

export async function fetchOneClickTokenCatalog(
  options: OneClickCatalogRequestOptions = {}
): Promise<OneClickCatalogResponse> {
  const bytes = await fetchArrayBufferWithTimeout(ONE_CLICK_TOKEN_CATALOG_URL, {
    method: 'GET',
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes ?? MAXIMUM_CATALOG_BYTES,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  })
  return { value: JSON.parse(new TextDecoder().decode(bytes)), byteLength: bytes.byteLength }
}
