import {
  decodeBlockHeight,
  encodeBlockRequest,
  encodeBlockRangeRequest,
  encodeGrpcWebRequest,
  encodeSubtreeRootsRequest,
  encodeTransactionRequest,
  encodeTransparentRequest,
  parseGrpcWebResponse,
  validateAddressUtxo,
  validateCompactBlock,
  validateRawTransaction,
  validateSubtreeRoot,
  validateTreeState
} from './grpc-web'
import {
  CHECK_NAMES,
  SUBTREE_POOLS,
  type CheckName,
  type ProbeAttempt,
  type ProbeResult,
  type RpcTarget,
  type SubtreePool
} from './types'
import { getMonitorTargets } from './registry'

const SERVICE_PATH = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/'
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const FAILURE_RETRY_COUNT = 2
const TARGET_CONCURRENCY = 4
const SUBTREE_SAMPLE_SIZE = 4
const MAINNET_HISTORY_FLOOR = { sapling: 1_000, orchard: 700 }
const RPC_REQUEST_BUDGET = 45
const MAX_TIP_LAG = 20
const MAX_REFERENCE_SPREAD = 5

const CHECK_TIMEOUTS: Record<CheckName, number> = {
  GetLatestBlock: 8_000,
  GetBlockRange: 12_000,
  GetBlock: 8_000,
  GetTreeState: 12_000,
  GetTransaction: 12_000,
  GetTaddressTxids: 12_000,
  GetAddressUtxosStream: 12_000,
  GetSubtreeRoots: 20_000
}

export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

interface RpcResponse {
  dataFrames: Uint8Array[]
}

export type ProbeTimeouts = Record<CheckName, number>

export function getRpcTargets(): RpcTarget[] {
  return getMonitorTargets().map(target => ({
    ...target,
    url: validateRpcUrl(target.url, `${target.chainId}:${target.id}`)
  }))
}

export async function probeAllTargets(
  targets: RpcTarget[],
  fetchFunction: FetchFunction = fetch,
  timeouts: ProbeTimeouts = CHECK_TIMEOUTS,
  fullHistory = false
): Promise<ProbeResult[]> {
  const results: ProbeResult[][] = []
  let nextIndex = 0
  let retrySlots =
    RPC_REQUEST_BUDGET - targets.length * (CHECK_NAMES.length + SUBTREE_POOLS.length - 1)
  const reserveRetry = () => {
    if (retrySlots <= 0) return false
    retrySlots -= 1
    return true
  }
  await Promise.all(
    Array.from({ length: Math.min(TARGET_CONCURRENCY, targets.length) }, async () => {
      while (nextIndex < targets.length) {
        const index = nextIndex++
        results[index] = await probeTarget(targets[index], fetchFunction, timeouts, {
          reserveRetry,
          fullHistory
        })
      }
    })
  )
  return flagStaleTips(results.flat())
}

function flagStaleTips(results: ProbeResult[]): ProbeResult[] {
  const heightsByChain = new Map<string, number[]>()
  for (const result of results) {
    if (
      result.check !== 'GetLatestBlock' ||
      result.outcome !== 'success' ||
      result.observedHeight === undefined
    ) {
      continue
    }
    const heights = heightsByChain.get(result.chainId) ?? []
    heights.push(result.observedHeight)
    heightsByChain.set(result.chainId, heights)
  }
  for (const heights of heightsByChain.values()) heights.sort((left, right) => right - left)
  return results.map(result => {
    if (
      result.check !== 'GetLatestBlock' ||
      result.outcome !== 'success' ||
      result.observedHeight === undefined
    ) {
      return result
    }
    const heights = heightsByChain.get(result.chainId)
    if (!heights || heights.length < 3) return result
    const [highest, reference] = heights
    if (
      highest - reference > MAX_REFERENCE_SPREAD ||
      reference - result.observedHeight <= MAX_TIP_LAG
    ) {
      return result
    }
    return {
      ...result,
      outcome: 'failure',
      error: `Chain tip ${result.observedHeight} is ${reference - result.observedHeight} blocks behind peer RPCs`
    }
  })
}

export async function probeTarget(
  target: RpcTarget,
  fetchFunction: FetchFunction = fetch,
  timeouts: ProbeTimeouts = CHECK_TIMEOUTS,
  {
    reserveRetry = () => false,
    fullHistory = false
  }: {
    reserveRetry?: () => boolean
    fullHistory?: boolean
  } = {}
): Promise<ProbeResult[]> {
  const request = (method: CheckName, payload: Uint8Array) =>
    requestRpc(target, method, payload, timeouts[method], fetchFunction)
  const check = (method: CheckName, operation: () => Promise<number | void>) =>
    runWithRetries(() => runCheck(target, method, operation), reserveRetry)
  const latest = await check('GetLatestBlock', async () =>
    decodeBlockHeight(await expectUnary(request('GetLatestBlock', new Uint8Array())))
  )
  const tip = latest.observedHeight
  const height = tip === undefined ? undefined : Math.max(1, tip - 10)
  let txid: Uint8Array | undefined
  const skipped = (method: CheckName, reason: string): ProbeResult => ({
    chainId: target.chainId,
    chain: target.chain,
    network: target.network,
    targetId: target.id,
    targetLabel: target.label,
    check: method,
    outcome: 'skipped',
    attempts: 0,
    elapsedMs: 0,
    error: reason
  })
  const atHeight = async (
    method: CheckName,
    operation: (height: number) => Promise<void>
  ): Promise<ProbeResult> =>
    height === undefined
      ? skipped(method, 'Skipped because GetLatestBlock failed')
      : { ...(await check(method, () => operation(height))), observedHeight: tip }

  const results = [latest]
  results.push(
    await atHeight('GetBlockRange', async height => {
      validateCompactBlock(
        await expectUnary(request('GetBlockRange', encodeBlockRangeRequest(height))),
        height
      )
    })
  )
  results.push(
    await atHeight('GetBlock', async height => {
      txid = validateCompactBlock(
        await expectUnary(request('GetBlock', encodeBlockRequest(height))),
        height
      )
    })
  )
  results.push(
    await atHeight('GetTreeState', async height => {
      validateTreeState(
        await expectUnary(request('GetTreeState', encodeBlockRequest(height))),
        height,
        target.network
      )
    })
  )
  const minedTxid = txid
  results.push(
    minedTxid === undefined
      ? skipped('GetTransaction', 'Skipped because GetBlock did not provide a transaction ID')
      : await atHeight('GetTransaction', async height => {
          const transaction = await expectUnary(
            request('GetTransaction', encodeTransactionRequest(minedTxid))
          )
          validateRawTransaction(transaction, height)
        })
  )
  results.push(
    await atHeight('GetTaddressTxids', async height => {
      const { dataFrames } = await request(
        'GetTaddressTxids',
        encodeTransparentRequest('GetTaddressTxids', target.network, height)
      )
      dataFrames.forEach(transaction => validateRawTransaction(transaction, height))
    })
  )
  results.push(
    await atHeight('GetAddressUtxosStream', async height => {
      const { dataFrames } = await request(
        'GetAddressUtxosStream',
        encodeTransparentRequest('GetAddressUtxosStream', target.network, height)
      )
      if (dataFrames.length > 1) throw new Error('UTXO stream exceeded requested entry limit')
      dataFrames.forEach(validateAddressUtxo)
    })
  )
  for (const pool of SUBTREE_POOLS) {
    results.push(
      await runWithRetries(
        () => probeSubtree(target, tip, request, pool, fullHistory),
        reserveRetry
      )
    )
  }
  return results
}

async function expectUnary(response: Promise<RpcResponse>): Promise<Uint8Array> {
  const { dataFrames } = await response
  if (dataFrames.length !== 1) {
    throw new Error(`Expected one gRPC data frame, received ${dataFrames.length}`)
  }
  return dataFrames[0]
}

async function runWithRetries(
  operation: () => Promise<ProbeResult>,
  reserveRetry: () => boolean
): Promise<ProbeResult> {
  const attemptDetails: ProbeAttempt[] = []
  let result = await operation()
  while (result.outcome !== 'skipped') {
    const { outcome, elapsedMs, error } = result
    attemptDetails.push({ outcome, elapsedMs, ...(error === undefined ? {} : { error }) })
    if (outcome === 'success' || attemptDetails.length > FAILURE_RETRY_COUNT || !reserveRetry())
      break
    result = await operation()
  }
  return { ...result, attempts: attemptDetails.length, attemptDetails }
}

async function probeSubtree(
  target: RpcTarget,
  observedHeight: number | undefined,
  request: (method: CheckName, payload: Uint8Array) => Promise<RpcResponse>,
  pool: SubtreePool,
  fullHistory: boolean
): Promise<ProbeResult> {
  const check = 'GetSubtreeRoots'
  const checkFullHistory = fullHistory && pool !== 'ironwood'
  const sampleSize = target.network === 'testnet' && pool === 'orchard' ? 3 : SUBTREE_SAMPLE_SIZE
  const minRoots =
    pool === 'ironwood'
      ? 0
      : checkFullHistory && target.network === 'mainnet'
        ? MAINNET_HISTORY_FLOOR[pool]
        : sampleSize
  const maxEntries = checkFullHistory ? 0 : sampleSize
  let rootCount: number | undefined
  const result = await runCheck(target, check, async () => {
    const { dataFrames } = await request(check, encodeSubtreeRootsRequest(pool, maxEntries))
    rootCount = dataFrames.length
    if (rootCount < minRoots || (maxEntries > 0 && rootCount > maxEntries)) {
      const expected = checkFullHistory
        ? `at least ${minRoots}`
        : minRoots === 0
          ? `at most ${maxEntries}`
          : `${minRoots}`
      throw new Error(`Expected ${expected} ${pool} subtree roots, received ${rootCount}`)
    }
    dataFrames.forEach(validateSubtreeRoot)
  })
  if (observedHeight !== undefined) result.observedHeight = observedHeight
  return { ...result, pool, rootCount, ...(checkFullHistory ? { fullHistory: true } : {}) }
}

async function requestRpc(
  target: RpcTarget,
  method: CheckName,
  payload: Uint8Array,
  timeoutMs: number,
  fetchFunction: FetchFunction
): Promise<RpcResponse> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchFunction(`${target.url}${SERVICE_PATH}${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/grpc-web+proto',
        'x-grpc-web': '1'
      },
      body: encodeGrpcWebRequest(payload),
      redirect: 'manual',
      signal: controller.signal
    })

    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`HTTP ${response.status}`)
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (!/^application\/grpc-web(?:\+proto)?(?:;|$)/.test(contentType)) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`Unexpected content type: ${contentType || 'missing'}`)
    }

    const body = await readResponseBody(response, MAX_RESPONSE_BYTES)
    const parsed = parseGrpcWebResponse(body, response.headers)
    return { dataFrames: parsed.dataFrames }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Timed out after ${timeoutMs}ms`)
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

async function runCheck(
  target: RpcTarget,
  check: CheckName,
  operation: () => Promise<number | void>
): Promise<ProbeResult> {
  const startedAt = Date.now()
  try {
    const observedHeight = await operation()
    return {
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check,
      outcome: 'success',
      attempts: 1,
      elapsedMs: Date.now() - startedAt,
      ...(observedHeight === undefined ? {} : { observedHeight })
    }
  } catch (error) {
    return {
      chainId: target.chainId,
      chain: target.chain,
      network: target.network,
      targetId: target.id,
      targetLabel: target.label,
      check,
      outcome: 'failure',
      attempts: 1,
      elapsedMs: Date.now() - startedAt,
      error: safeErrorMessage(error)
    }
  }
}

async function readResponseBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array()
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.length
      if (totalBytes > maxBytes) {
        throw new Error(`Response exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  return body
}

function validateRpcUrl(value: string, variableName: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${variableName} must be a valid URL`)
  }

  if (url.protocol !== 'https:') {
    throw new Error(`${variableName} must use HTTPS`)
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${variableName} must not contain credentials, a query, or a fragment`)
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error(`${variableName} must not contain a path`)
  }
  return url.origin
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 500)
}
