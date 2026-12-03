import { expect, test } from '@playwright/test'
import { handleRegistryRequest } from '../src/api'
import { advanceMonitorState, createEmptySnapshot } from '../src/alert-state'
import { updateEndpointQuarantine, type EndpointQuarantine } from '../src/endpoint-availability'
import { getMonitorTargets, RPC_REGISTRY, ZCASH_RPC_REGISTRY } from '../src/registry'
import type { ProbeResult } from '../src/types'
import { ZERO_INDEXER_REGISTRY } from '../src/zero-indexer-registry'

const loadEmptyQuarantine = async () => ({})

test('serves broadcast nodes separately from sync RPC monitoring', async () => {
  const response = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/zero-indexer-endpoints'),
    loadEmptyQuarantine
  )
  expect(response.status).toBe(200)
  await expect(response.json()).resolves.toEqual(ZERO_INDEXER_REGISTRY)
  expect(ZERO_INDEXER_REGISTRY.networks.mainnet).toHaveLength(1)
  expect(ZERO_INDEXER_REGISTRY.networks.testnet).toHaveLength(1)
  const monitoredUrls = new Set(getMonitorTargets(RPC_REGISTRY).map(endpoint => endpoint.url))
  for (const endpoint of [
    ...ZERO_INDEXER_REGISTRY.networks.mainnet,
    ...ZERO_INDEXER_REGISTRY.networks.testnet
  ]) {
    expect(monitoredUrls.has(endpoint.url)).toBe(false)
  }
})

test('preserves the V1 response and publishes the multi-chain registry on request', async () => {
  const legacy = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints'),
    loadEmptyQuarantine
  )
  const response = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain'),
    loadEmptyQuarantine
  )

  expect(legacy.status).toBe(200)
  await expect(legacy.json()).resolves.toEqual(ZCASH_RPC_REGISTRY)
  expect(response.status).toBe(200)
  expect(response.headers.get('access-control-allow-origin')).toBe('*')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('cloudflare-cdn-cache-control')).toBe('no-store')
  await expect(response.json()).resolves.toEqual(RPC_REGISTRY)

  const zcash = RPC_REGISTRY.chains.find(chain => chain.id === 'zcash-mainnet')
  expect(zcash?.endpoints.map(endpoint => endpoint.id)).toEqual([
    'zec-rocks',
    'deltarpc-web',
    'deltarpc-web-1',
    'deltarpc-web-2',
    'deltarpc-web-sg',
    'deltarpc-web-us',
    'deltarpc-web-eu',
    'deltarpc-web-eu-2',
    'deltarpc-web-eu-3'
  ])
  expect(
    RPC_REGISTRY.chains.find(chain => chain.id === 'eip155:1')?.endpoints.length
  ).toBeGreaterThan(1)
  expect(
    RPC_REGISTRY.chains.find(chain => chain.id === 'eip155:9745')?.endpoints.length
  ).toBeGreaterThan(1)
  expect(
    RPC_REGISTRY.chains.find(chain => chain.id === 'near:testnet')?.endpoints.length
  ).toBeGreaterThan(1)
})

test('delists repeated full-stream failures and relists after that same check recovers', async () => {
  const endpoint = ZCASH_RPC_REGISTRY.chains[0].endpoints[1]
  const healthy: ProbeResult = {
    chainId: 'zcash-mainnet',
    chain: 'zcash',
    network: 'mainnet',
    targetId: endpoint.id,
    targetLabel: endpoint.label,
    check: 'GetSubtreeRoots',
    pool: 'sapling',
    outcome: 'success',
    attempts: 1,
    elapsedMs: 100
  }
  const history = { ...healthy, fullHistory: true }
  const failed = { ...history, outcome: 'failure', attempts: 3 } as const
  let snapshot = createEmptySnapshot()
  let quarantine: EndpointQuarantine = {}
  let time = 0
  const record = (result: ProbeResult) => {
    snapshot = advanceMonitorState(snapshot, [result], ++time).snapshot
    const transition = updateEndpointQuarantine(RPC_REGISTRY, quarantine, snapshot, [result])
    quarantine = transition.quarantine
    return transition.changes.map(change => change.action)
  }
  const publishedIds = async (query = '') => {
    const response = await handleRegistryRequest(
      new Request(`https://rpc.zknoir.com/v1/rpc-endpoints${query}`),
      async () => quarantine
    )
    const registry = (await response.json()) as typeof RPC_REGISTRY
    return registry.chains
      .find(chain => chain.id === healthy.chainId)
      ?.endpoints.map(endpoint => endpoint.id)
  }

  expect(record({ ...history, attempts: 2 })).toEqual([])
  expect(record(failed)).toEqual([])
  expect(record(failed)).toEqual([])
  expect(record(failed)).toEqual(['delisted'])
  expect(await publishedIds()).not.toContain(endpoint.id)
  expect(await publishedIds('?scope=multichain')).not.toContain(endpoint.id)
  expect(getMonitorTargets().some(target => target.id === endpoint.id)).toBe(true)

  expect(record(healthy)).toEqual([])
  expect(record(healthy)).toEqual([])
  expect(record(history)).toEqual([])
  expect(await publishedIds()).not.toContain(endpoint.id)
  expect(record(history)).toEqual(['relisted'])
  expect(await publishedIds()).toEqual(
    ZCASH_RPC_REGISTRY.chains[0].endpoints.map(endpoint => endpoint.id)
  )
})

test('keeps the first endpoint on every network even if stored state marks every endpoint down', async () => {
  const quarantine = Object.fromEntries(
    getMonitorTargets().map(target => [
      `${target.chainId}:${target.id}`,
      { url: target.url, blockedChecks: [], cleanRounds: 0 }
    ])
  )
  const request = new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain')
  const filtered = await handleRegistryRequest(request, async () => quarantine)
  const registry = (await filtered.json()) as typeof RPC_REGISTRY
  for (const chain of RPC_REGISTRY.chains) {
    const published = registry.chains.find(entry => entry.id === chain.id)
    expect(published?.endpoints).toEqual(
      chain.chain === 'zcash' ? chain.endpoints.slice(0, 1) : chain.endpoints
    )
  }
})

test('serves the configured lists without caching when quarantine state is unavailable', async () => {
  for (const [query, registry] of [
    ['', ZCASH_RPC_REGISTRY],
    ['?scope=multichain', RPC_REGISTRY]
  ] as const) {
    const response = await handleRegistryRequest(
      new Request(`https://rpc.zknoir.com/v1/rpc-endpoints${query}`),
      async () => {
        throw new Error('Storage unavailable')
      }
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('cloudflare-cdn-cache-control')).toBe('no-store')
    await expect(response.json()).resolves.toEqual(registry)
  }
})

test('derives monitor targets from the same registry across chain namespaces', () => {
  const registry = {
    ...RPC_REGISTRY,
    chains: [
      ...RPC_REGISTRY.chains,
      {
        ...RPC_REGISTRY.chains[0],
        id: 'zcash-testnet',
        network: 'testnet',
        endpoints: [
          {
            id: 'testnet-primary',
            label: 'Testnet Primary',
            url: 'https://testnet.example.com'
          }
        ]
      }
    ]
  }

  const targets = getMonitorTargets(registry)
  expect(targets).toHaveLength(11)
  expect(targets).toContainEqual(
    expect.objectContaining({
      chainId: 'zcash-mainnet',
      id: 'deltarpc-web',
      url: 'https://zcashwebrpc.deltarpc.com'
    })
  )
  expect(targets.at(-1)).toMatchObject({
    chainId: 'zcash-testnet',
    chain: 'zcash',
    network: 'testnet',
    id: 'testnet-primary'
  })
})

test('rejects unknown routes and supports CORS preflight', async () => {
  const notFound = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/'),
    loadEmptyQuarantine
  )
  const preflight = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints', { method: 'OPTIONS' }),
    loadEmptyQuarantine
  )

  expect(notFound.status).toBe(404)
  expect(preflight.status).toBe(204)
  expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS')
})
