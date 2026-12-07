import { expect, test } from '@playwright/test'
import { handleRegistryRequest } from '../src/api'
import { advanceMonitorState, createEmptySnapshot } from '../src/alert-state'
import {
  reconcileStoredAvailability,
  updateEndpointQuarantine,
  type EndpointQuarantine
} from '../src/endpoint-availability'
import { getMonitorTargets, RPC_REGISTRY, ZCASH_RPC_REGISTRY } from '../src/registry'
import { serveStatusPage } from '../src/status-page'
import { resultKey, type ProbeResult } from '../src/types'
import { ZERO_INDEXER_REGISTRY } from '../src/zero-indexer-registry'

const loadEmptyStatus = async () => ({ snapshot: createEmptySnapshot(), quarantine: {} })

test('serves broadcast nodes separately from sync RPC monitoring', async () => {
  const response = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/zero-indexer-endpoints'),
    loadEmptyStatus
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
    loadEmptyStatus
  )
  const response = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain'),
    loadEmptyStatus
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
    'deltarpc-web-2',
    'zec-rocks',
    'deltarpc-web',
    'deltarpc-web-1',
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
  const endpoint = ZCASH_RPC_REGISTRY.chains[0].endpoints.find(
    endpoint => endpoint.id === 'deltarpc-web'
  )!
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
      async () => ({ snapshot, quarantine })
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

test('keeps the default endpoints listed, moves unavailable defaults last, and restores priority on success', async () => {
  const mainnet = ZCASH_RPC_REGISTRY.chains[0]
  const defaults = mainnet.endpoints.slice(0, 2)
  const results = defaults.map(
    (endpoint): ProbeResult => ({
      chainId: mainnet.id,
      chain: mainnet.chain,
      network: mainnet.network,
      targetId: endpoint.id,
      targetLabel: endpoint.label,
      check: 'GetLatestBlock',
      outcome: 'failure',
      attempts: 3,
      elapsedMs: 100,
      error: 'gRPC status 14'
    })
  )
  let snapshot = advanceMonitorState(createEmptySnapshot(), results, 1).snapshot
  const delta = defaults[0]
  const oldQuarantine = {
    [`${mainnet.id}:${delta.id}`]: { url: delta.url, blockedChecks: [], cleanRounds: 0 }
  }
  const request = new Request('https://rpc.zknoir.com/v1/rpc-endpoints')
  const loadStatus = async () => ({ snapshot, quarantine: oldQuarantine })
  const published = async () => {
    const response = await handleRegistryRequest(request, loadStatus)
    const registry = (await response.json()) as typeof RPC_REGISTRY
    return registry.chains[0].endpoints.map(endpoint => endpoint.id)
  }

  expect(await published()).toEqual([
    ...mainnet.endpoints.slice(2).map(endpoint => endpoint.id),
    'deltarpc-web-2',
    'zec-rocks'
  ])
  const statusPage = await serveStatusPage(loadStatus)
  expect(statusPage.status).toBe(200)
  const html = await statusPage.text()
  const listedUrls = Array.from(
    html.matchAll(
      /<th scope="row" class="endpoint">([^<]+)<span class="subtle">mainnet<\/span><\/th>\s*<td><span class="badge \w+">\w+<\/span><span class="subtle">Listed<\/span>/g
    ),
    match => match[1]
  )
  expect(listedUrls).toEqual([
    ...mainnet.endpoints.slice(2).map(endpoint => endpoint.url),
    ...defaults.map(endpoint => endpoint.url)
  ])

  snapshot = advanceMonitorState(snapshot, results, 2).snapshot
  snapshot = advanceMonitorState(snapshot, results, 3).snapshot
  expect(updateEndpointQuarantine(RPC_REGISTRY, oldQuarantine, snapshot, results)).toEqual({
    quarantine: {},
    changes: []
  })

  snapshot = advanceMonitorState(
    snapshot,
    [
      {
        ...results[0],
        outcome: 'success',
        attempts: 1,
        error: undefined,
        observedHeight: 1_358_644
      }
    ],
    4
  ).snapshot
  expect(await published()).toEqual([
    'deltarpc-web-2',
    ...mainnet.endpoints.slice(2).map(endpoint => endpoint.id),
    'zec-rocks'
  ])
})

test('keeps default endpoints on every network even if stored state blocks every endpoint', async () => {
  const quarantine = Object.fromEntries(
    getMonitorTargets().map(target => [
      `${target.chainId}:${target.id}`,
      { url: target.url, blockedChecks: [], cleanRounds: 0 }
    ])
  )
  const request = new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain')
  const filtered = await handleRegistryRequest(request, async () => ({
    snapshot: createEmptySnapshot(),
    quarantine
  }))
  const registry = (await filtered.json()) as typeof RPC_REGISTRY
  for (const chain of RPC_REGISTRY.chains) {
    const published = registry.chains.find(entry => entry.id === chain.id)
    expect(published?.endpoints).toEqual(
      chain.id === 'zcash-mainnet' ? chain.endpoints.slice(0, 2) : chain.endpoints
    )
  }
})

test('clears saved height-only failures and preserves independent RPC outages', async () => {
  const results = [
    { targetId: 'deltarpc-web', targetLabel: 'DeltaRPC Singapore Proxy' },
    { targetId: 'deltarpc-web-1', targetLabel: 'DeltaRPC Singapore Proxy 1' }
  ].map(
    (target): ProbeResult => ({
      ...target,
      chainId: 'zcash-mainnet',
      chain: 'zcash',
      network: 'mainnet',
      check: 'GetLatestBlock',
      outcome: 'failure',
      error: 'Chain tip 1358644 is 2289595 blocks behind peer RPCs',
      observedHeight: 1_358_644,
      attempts: 1,
      elapsedMs: 250
    })
  )
  const subtreeFailure: ProbeResult = {
    ...results[1],
    check: 'GetSubtreeRoots',
    pool: 'sapling',
    fullHistory: true,
    error: 'Timed out after 20000ms'
  }
  const observations = [...results, subtreeFailure]
  let snapshot = createEmptySnapshot()
  let quarantine: EndpointQuarantine = {}
  for (const checkedAt of [1, 2, 3]) {
    snapshot = advanceMonitorState(snapshot, observations, checkedAt).snapshot
    quarantine = updateEndpointQuarantine(
      RPC_REGISTRY,
      quarantine,
      snapshot,
      observations
    ).quarantine
  }

  const status = reconcileStoredAvailability({ snapshot, quarantine })
  expect(status.snapshot.checks[resultKey(results[0])]).toMatchObject({
    lastHeight: 1_358_644,
    lastSuccessAt: 3,
    lastFailureAt: undefined,
    incidentOpen: false
  })
  expect(status.quarantine).not.toHaveProperty('zcash-mainnet:deltarpc-web')
  expect(status.quarantine['zcash-mainnet:deltarpc-web-1'].blockedChecks).toEqual([
    resultKey(subtreeFailure)
  ])
  const request = new Request('https://rpc.zknoir.com/v1/rpc-endpoints?scope=multichain')
  const response = await handleRegistryRequest(request, async () => status)
  const registry = (await response.json()) as typeof RPC_REGISTRY
  const managedIds = registry.chains[0].endpoints.map(endpoint => endpoint.id)
  expect(managedIds).toContain('deltarpc-web')
  expect(managedIds).not.toContain('deltarpc-web-1')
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
    loadEmptyStatus
  )
  const preflight = await handleRegistryRequest(
    new Request('https://rpc.zknoir.com/v1/rpc-endpoints', { method: 'OPTIONS' }),
    loadEmptyStatus
  )

  expect(notFound.status).toBe(404)
  expect(preflight.status).toBe(204)
  expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS')
})
