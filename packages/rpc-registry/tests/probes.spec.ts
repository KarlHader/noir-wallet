import { expect, test } from '@playwright/test'
import { encodeVarint } from '../src/grpc-web'
import { probeAllTargets, probeTarget, type FetchFunction } from '../src/probes'
import { CHECK_NAMES, type RpcTarget } from '../src/types'

const TARGET: RpcTarget = {
  chainId: 'zcash-mainnet',
  chain: 'zcash',
  network: 'mainnet',
  probe: 'zcash-lightwalletd-grpc-web',
  id: 'test',
  label: 'Test RPC',
  url: 'https://rpc.example.com'
}

test('checks all wallet reads and only accepts an empty subtree stream for Ironwood', async () => {
  const requests: Array<{ url: string; body: Uint8Array }> = []
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    requests.push({ url, body: Uint8Array.from(init?.body as Uint8Array) })

    return standardReadResponse(url) ?? subtreeResponse(init?.body)
  }

  const results = await probeTarget(TARGET, fetchFunction)

  expect(results.map(result => [result.check, result.outcome])).toEqual([
    ['GetLatestBlock', 'success'],
    ['GetBlockRange', 'success'],
    ['GetBlock', 'success'],
    ['GetTreeState', 'success'],
    ['GetTransaction', 'success'],
    ['GetTaddressTxids', 'success'],
    ['GetAddressUtxosStream', 'success'],
    ['GetSubtreeRoots', 'success'],
    ['GetSubtreeRoots', 'success'],
    ['GetSubtreeRoots', 'success']
  ])
  expect(
    results.filter(result => result.pool).map(result => [result.pool, result.rootCount])
  ).toEqual([
    ['sapling', 4],
    ['orchard', 4],
    ['ironwood', 0]
  ])
  expect(results.every(result => result.observedHeight === 300)).toBe(true)
  expect(requests).toHaveLength(10)
  expect([
    ...requests.find(request => request.url.endsWith('/GetTransaction'))!.body.slice(5)
  ]).toEqual([0x1a, 32, ...Array(32).fill(0x01)])
  expect(
    requests
      .filter(request => request.url.endsWith('/GetSubtreeRoots'))
      .map(request => [...request.body])
  ).toEqual([
    [0, 0, 0, 0, 4, 0x10, 0x00, 0x18, 4],
    [0, 0, 0, 0, 4, 0x10, 0x01, 0x18, 4],
    [0, 0, 0, 0, 4, 0x10, 0x02, 0x18, 4]
  ])
  expect([...requests.find(request => request.url.endsWith('/GetBlockRange'))!.body]).toEqual([
    0, 0, 0, 0, 10, 0x0a, 0x03, 0x08, 0xa2, 0x02, 0x12, 0x03, 0x08, 0xa2, 0x02
  ])
})

test('classifies aborts as timeout and skips the dependent range probe', async () => {
  const fetchFunction: FetchFunction = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('Aborted', 'AbortError')),
        { once: true }
      )
    })

  const results = await probeTarget(
    TARGET,
    fetchFunction,
    Object.fromEntries(CHECK_NAMES.map(check => [check, 5])) as Record<
      (typeof CHECK_NAMES)[number],
      number
    >
  )

  expect(results[0]).toMatchObject({
    check: 'GetLatestBlock',
    outcome: 'failure',
    error: 'Timed out after 5ms'
  })
  expect(results[1]).toMatchObject({
    check: 'GetBlockRange',
    outcome: 'skipped'
  })
  expect(results.find(result => result.check === 'GetSubtreeRoots')).toMatchObject({
    check: 'GetSubtreeRoots',
    outcome: 'failure',
    error: 'Timed out after 5ms'
  })
})

test('rejects an HTTP success that carries a non-zero gRPC status', async () => {
  const fetchFunction: FetchFunction = async input => {
    if (String(input).endsWith('/GetLatestBlock')) {
      return grpcResponse(trailer('grpc-status: 14\r\ngrpc-message: unavailable\r\n'))
    }
    return grpcResponse(trailersOnly())
  }

  const results = await probeTarget(TARGET, fetchFunction)
  expect(results[0]).toMatchObject({
    check: 'GetLatestBlock',
    outcome: 'failure',
    error: 'gRPC status 14: unavailable'
  })
  expect(results[1].outcome).toBe('skipped')
})

test('preserves HTTP and incomplete-stream failures when a healthy retry succeeds', async () => {
  let subtreeCalls = 0
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    const response = standardReadResponse(url)
    if (response) return response
    if ((init?.body as Uint8Array)[6] !== 0) return subtreeResponse(init?.body)
    subtreeCalls += 1
    if (subtreeCalls === 1) return new Response('unavailable', { status: 503 })
    if (subtreeCalls === 2) return subtreeResponse(init?.body, 3)
    return subtreeResponse(init?.body)
  }

  const results = await probeAllTargets([TARGET], fetchFunction)
  const subtree = results.find(result => result.check === 'GetSubtreeRoots')

  expect(subtree).toMatchObject({
    outcome: 'success',
    attempts: 3,
    attemptDetails: [
      { outcome: 'failure', error: 'HTTP 503' },
      { outcome: 'failure', error: 'Expected 4 sapling subtree roots, received 3' },
      { outcome: 'success' }
    ]
  })
  expect(subtreeCalls).toBe(3)
})

test('reports a failure only after all three attempts fail', async () => {
  let subtreeCalls = 0
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    const response = standardReadResponse(url)
    if (response) return response
    if ((init?.body as Uint8Array)[6] !== 0) return subtreeResponse(init?.body)
    subtreeCalls += 1
    return new Response('unavailable', { status: 503 })
  }

  const results = await probeAllTargets([TARGET], fetchFunction)
  const subtree = results.find(result => result.check === 'GetSubtreeRoots')

  expect(subtree).toMatchObject({ outcome: 'failure', attempts: 3, error: 'HTTP 503' })
  expect(subtreeCalls).toBe(3)
})

test('bounds concurrent requests while serializing work within each endpoint', async () => {
  let subtreeInFlight = 0
  let maxSubtreeInFlight = 0
  const inFlightByEndpoint = new Set<string>()
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    const response = standardReadResponse(url)
    if (response) return response

    subtreeInFlight += 1
    const origin = new URL(url).origin
    expect(inFlightByEndpoint.has(origin)).toBe(false)
    inFlightByEndpoint.add(origin)
    maxSubtreeInFlight = Math.max(maxSubtreeInFlight, subtreeInFlight)
    await new Promise(resolve => setTimeout(resolve, 5))
    subtreeInFlight -= 1
    inFlightByEndpoint.delete(origin)
    return subtreeResponse(init?.body)
  }

  await probeAllTargets(
    Array.from({ length: 4 }, (_, index) => ({
      ...TARGET,
      id: `test-${index}`,
      url: `https://rpc-${index}.example.com`
    })),
    fetchFunction
  )

  expect(maxSubtreeInFlight).toBe(4)
})

test('keeps retries scoped when chains reuse the same endpoint id', async () => {
  const secondChainTarget = {
    ...TARGET,
    chainId: 'zcash-testnet',
    network: 'testnet',
    url: 'https://testnet.example.com'
  }
  const subtreeCalls = new Map<string, number>()
  const fetchFunction: FetchFunction = async (input, init) => {
    const url = String(input)
    const response = standardReadResponse(url)
    if (response) return response

    if ((init?.body as Uint8Array)[6] !== 0) return subtreeResponse(init?.body)
    const origin = new URL(url).origin
    subtreeCalls.set(origin, (subtreeCalls.get(origin) ?? 0) + 1)
    return origin === TARGET.url
      ? new Response('unavailable', { status: 503 })
      : subtreeResponse(init?.body)
  }

  const results = await probeAllTargets([TARGET, secondChainTarget], fetchFunction)

  expect(
    results.find(result => result.chainId === TARGET.chainId && result.check === 'GetSubtreeRoots')
  ).toMatchObject({ outcome: 'failure', attempts: 3 })
  expect(
    results.find(
      result => result.chainId === secondChainTarget.chainId && result.check === 'GetSubtreeRoots'
    )
  ).toMatchObject({ outcome: 'success', attempts: 1 })
  expect(subtreeCalls.get(TARGET.url)).toBe(3)
  expect(subtreeCalls.get(secondChainTarget.url)).toBe(1)
})

test('distinguishes a partial mainnet history from the shorter expected testnet history', async () => {
  const fetchFunction: FetchFunction = async (input, init) => {
    const response = standardReadResponse(String(input))
    if (response) return response
    const body = init?.body as Uint8Array
    return subtreeResponse(body, body[8] === 0 ? (body[6] === 1 ? 3 : 6) : undefined)
  }
  const mainnet = await probeTarget(TARGET, fetchFunction, undefined, { fullHistory: true })
  const testnet = await probeTarget(
    { ...TARGET, network: 'testnet', url: 'https://testnet.example.com' },
    fetchFunction,
    undefined,
    {
      fullHistory: true
    }
  )
  expect(mainnet.find(result => result.pool === 'orchard')).toMatchObject({
    outcome: 'failure',
    rootCount: 3,
    fullHistory: true
  })
  expect(testnet.find(result => result.pool === 'orchard')).toMatchObject({
    outcome: 'success',
    rootCount: 3,
    fullHistory: true
  })
})

test('distinguishes a broken wallet read from valid empty address streams', async () => {
  const results = await probeTarget(TARGET, async (input, init) => {
    const url = String(input)
    if (url.endsWith('/GetTransaction')) return grpcResponse(trailersOnly())
    if (url.endsWith('/GetTreeState')) return standardReadResponse(url, 301)!
    if (url.endsWith('/GetAddressUtxosStream')) {
      return new Response(null, {
        headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '14' }
      })
    }
    return standardReadResponse(url) ?? subtreeResponse(init?.body)
  })

  expect(results.find(result => result.check === 'GetLatestBlock')?.outcome).toBe('success')
  expect(results.find(result => result.check === 'GetTransaction')?.outcome).toBe('failure')
  expect(results.find(result => result.check === 'GetTreeState')?.outcome).toBe('failure')
  expect(results.find(result => result.check === 'GetTaddressTxids')?.outcome).toBe('success')
  expect(results.find(result => result.check === 'GetAddressUtxosStream')).toMatchObject({
    outcome: 'failure',
    error: 'gRPC status 14'
  })
})

test('requires two agreeing tips on the same network before reporting a stale node', async () => {
  const targets = [
    TARGET,
    { ...TARGET, id: 'peer1', url: 'https://peer1.example.com' },
    { ...TARGET, id: 'peer2', url: 'https://peer2.example.com' },
    {
      ...TARGET,
      id: 'testnet',
      chainId: 'zcash-testnet',
      network: 'testnet',
      url: 'https://testnet.example.com'
    }
  ]
  let peerTwoHeight = 1001
  const checkTips = async () =>
    (
      await probeAllTargets(targets, async (input, init) => {
        const url = new URL(String(input))
        const heights: Record<string, number> = {
          'rpc.example.com': 300,
          'peer1.example.com': 1000,
          'peer2.example.com': peerTwoHeight,
          'testnet.example.com': 2000
        }
        return standardReadResponse(url.href, heights[url.hostname]) ?? subtreeResponse(init?.body)
      })
    ).filter(result => result.check === 'GetLatestBlock')

  const results = await checkTips()
  expect(results.map(result => result.outcome)).toEqual([
    'failure',
    'success',
    'success',
    'success'
  ])
  expect(results[0].error).toContain('700 blocks behind')
  peerTwoHeight = 200
  expect((await checkTips()).every(result => result.outcome === 'success')).toBe(true)
})

function standardReadResponse(url: string, tip = 300): Response | undefined {
  const blockHeight = encodeVarint(tip - 10)
  const txid = Array(32).fill(0x01)
  const network = new TextEncoder().encode(url.includes('testnet') ? 'test' : 'main')
  const method = url.split('/').at(-1)
  switch (method) {
    case 'GetLatestBlock':
      return grpcResponse(dataAndTrailers([0x08, ...encodeVarint(tip)]))
    case 'GetBlockRange':
    case 'GetBlock':
      return grpcResponse(dataAndTrailers([0x10, ...blockHeight, 0x3a, 34, 0x12, 32, ...txid]))
    case 'GetTreeState':
      return grpcResponse(
        dataAndTrailers([
          0x0a,
          4,
          ...network,
          0x10,
          ...blockHeight,
          0x1a,
          64,
          ...Array(64).fill(0x61),
          0x2a,
          2,
          0x30,
          0x30
        ])
      )
    case 'GetTransaction':
      return grpcResponse(dataAndTrailers([0x0a, 1, 0x05, 0x10, ...blockHeight]))
    case 'GetTaddressTxids':
      return new Response(null, {
        headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '0' }
      })
    case 'GetAddressUtxosStream':
      return grpcResponse(trailersOnly())
  }
}

function subtreeResponse(body: RequestInit['body'], rootCount?: number): Response {
  const request = body as Uint8Array
  const count = rootCount ?? (request[6] === 2 ? 0 : request[8])
  const root = frame(
    0,
    Uint8Array.from([0x12, 32, ...Array(32).fill(1), 0x1a, 32, ...Array(32).fill(2), 0x20, 0x64])
  )
  return grpcResponse(concat(...Array(count).fill(root), trailersOnly()))
}

function grpcResponse(body: Uint8Array): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' }
  })
}

function dataAndTrailers(payload: number[]): Uint8Array {
  return concat(frame(0x00, Uint8Array.from(payload)), trailersOnly())
}

function trailersOnly(): Uint8Array {
  return trailer('grpc-status: 0\r\n')
}

function trailer(value: string): Uint8Array {
  return frame(0x80, new TextEncoder().encode(value))
}

function frame(flags: number, payload: Uint8Array): Uint8Array {
  const result = new Uint8Array(5 + payload.length)
  result[0] = flags
  new DataView(result.buffer).setUint32(1, payload.length)
  result.set(payload, 5)
  return result
}

function concat(...values: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(values.reduce((total, value) => total + value.length, 0))
  let offset = 0
  for (const value of values) {
    result.set(value, offset)
    offset += value.length
  }
  return result
}
