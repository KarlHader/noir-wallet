import { test } from 'node:test'
import { expect } from '@playwright/test'
import { isRpcEndpointError } from '../../../../src/lib/errors'
import {
  ensureRpcEndpointPreferencesLoaded,
  getPreferredRpcEndpointOption,
  getRpcEndpointOptions,
  getZcashRpcUrlsForNetwork,
  refreshRpcEndpointRegistry,
  syncActiveRpcEndpointPreferencesFromStorage
} from '../../../../src/infrastructure/chains/rpc-endpoints'
import {
  fetchStandardMarginalFee,
  getManagedRpcEndpointOptions,
  parseRpcRegistryDocument,
  probeRpcEndpoint,
  setActiveRpcRegistryDocument
} from '../../../../src/infrastructure/chains/rpc-registry-client'
import {
  getEvmRpcEndpointOptions,
  resolveBitcoinRpcEndpointOptions,
  resolveNearRpcEndpointOptions,
  resolveSolanaRpcEndpointOptions
} from '../../../../src/infrastructure/chains/managed-rpc-endpoints'
import { getBitcoinChainId } from '../../../../src/core/chains/registry'
import { SOLANA_NETWORKS } from '../../../../src/config/networks'

test('bundles the primary Zcash endpoint and a fallback before the registry is loaded', () => {
  expect(getRpcEndpointOptions('zcash').map(option => option.id)).toEqual([
    'zec-rocks',
    'deltarpc-web'
  ])
})

test('validates the versioned multi-chain RPC registry at the extension boundary', () => {
  const registry = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-07T00:00:00.000Z',
    chains: [
      {
        id: 'zcash-mainnet',
        chain: 'zcash',
        network: 'mainnet',
        label: 'Zcash',
        iconChain: 'zec',
        probe: 'zcash-lightwalletd-grpc-web',
        endpoints: [{ id: 'primary', label: 'Primary', url: 'https://rpc.example.com/' }]
      },
      {
        id: 'bip122:000000000019d6689c085ae165831e93',
        chain: 'bitcoin',
        network: 'mainnet',
        label: 'Bitcoin',
        iconChain: 'btc',
        probe: 'bitcoin-esplora',
        endpoints: [
          { id: 'btc-primary', label: 'BTC Primary', url: 'https://btc.example.com/api/' }
        ]
      }
    ]
  })

  expect(registry?.chains).toHaveLength(2)
  expect(registry?.chains[0].endpoints[0].url).toBe('https://rpc.example.com')
  expect(registry?.chains[1].endpoints[0].url).toBe('https://btc.example.com/api/')
  expect(
    parseRpcRegistryDocument({
      version: 1,
      updatedAt: '2026-09-07T00:00:00.000Z',
      chains: [
        {
          id: 'zcash-mainnet',
          chain: 'zcash',
          network: 'mainnet',
          label: 'Zcash',
          iconChain: 'zec',
          probe: 'zcash-lightwalletd-grpc-web',
          endpoints: [{ id: 'unsafe', label: 'Unsafe', url: 'http://rpc.example.com' }]
        }
      ]
    })
  ).toBeNull()
})

test('scopes remote RPC endpoints by chain, network, and protocol', () => {
  const document = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-30T00:00:00.000Z',
    chains: [
      {
        id: 'eip155:1',
        chain: 'eip155',
        network: 'mainnet',
        label: 'Ethereum',
        iconChain: 'eth',
        probe: 'evm-json-rpc',
        endpoints: [
          { id: 'primary', label: 'Primary', url: 'https://rpc.example.com/eth' },
          { id: 'secondary', label: 'Secondary', url: 'https://backup.example.com/eth' }
        ]
      }
    ]
  })
  expect(document).not.toBeNull()
  if (!document) return
  setActiveRpcRegistryDocument(document)

  try {
    expect(getManagedRpcEndpointOptions('eip155:1', 'mainnet', 'evm-json-rpc')[0].url).toBe(
      'https://rpc.example.com/eth'
    )
    expect(getEvmRpcEndpointOptions('mainnet', 'eip155:1').map(endpoint => endpoint.id)).toEqual([
      'primary',
      'secondary'
    ])
    expect(getManagedRpcEndpointOptions('eip155:1', 'testnet', 'evm-json-rpc')).toEqual([])
    expect(getManagedRpcEndpointOptions('eip155:42161', 'mainnet', 'evm-json-rpc')).toEqual([])
    expect(getManagedRpcEndpointOptions('eip155:1', 'mainnet', 'near-json-rpc')).toEqual([])
  } finally {
    setActiveRpcRegistryDocument(null)
  }
})

test('uses managed Bitcoin, Solana, and NEAR endpoints only for their matching networks', () => {
  const document = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-30T00:00:00.000Z',
    chains: [
      {
        id: getBitcoinChainId('mainnet'),
        chain: 'bitcoin',
        network: 'mainnet',
        label: 'Bitcoin',
        iconChain: 'btc',
        probe: 'bitcoin-esplora',
        endpoints: [{ id: 'managed-btc', label: 'Managed BTC', url: 'https://btc.example.com' }]
      },
      {
        id: SOLANA_NETWORKS.mainnet.chainId,
        chain: 'solana',
        network: 'mainnet',
        label: 'Solana',
        iconChain: 'sol',
        probe: 'solana-json-rpc',
        endpoints: [{ id: 'managed-sol', label: 'Managed SOL', url: 'https://sol.example.com' }]
      },
      {
        id: 'near:mainnet',
        chain: 'near',
        network: 'mainnet',
        label: 'NEAR',
        iconChain: 'near',
        probe: 'near-json-rpc',
        endpoints: [{ id: 'managed-near', label: 'Managed NEAR', url: 'https://near.example.com' }]
      }
    ]
  })
  expect(document).not.toBeNull()
  if (!document) return
  setActiveRpcRegistryDocument(document)

  try {
    expect(resolveBitcoinRpcEndpointOptions('mainnet')[0]).toEqual({
      id: 'managed-btc',
      baseUrl: 'https://btc.example.com/'
    })
    expect(resolveSolanaRpcEndpointOptions('mainnet')[0].id).toBe('managed-sol')
    expect(resolveNearRpcEndpointOptions('mainnet')[0].id).toBe('managed-near')
    expect(resolveBitcoinRpcEndpointOptions('testnet')[0].id).not.toBe('managed-btc')
    expect(resolveSolanaRpcEndpointOptions('devnet')[0].id).not.toBe('managed-sol')
    expect(resolveNearRpcEndpointOptions('testnet')[0].id).not.toBe('managed-near')
  } finally {
    setActiveRpcRegistryDocument(null)
  }
})

test('measures only a functional gRPC-Web endpoint', async () => {
  const endpoint = { id: 'primary', label: 'Primary', url: 'https://rpc.example.com' }
  const data = Uint8Array.from([0, 0, 0, 0, 1, 1])
  const trailers = new TextEncoder().encode('grpc-status: 0\r\n')
  const body = new Uint8Array(data.length + 5 + trailers.length)
  body.set(data)
  body[data.length] = 0x80
  new DataView(body.buffer).setUint32(data.length + 1, trailers.length)
  body.set(trailers, data.length + 5)

  await expect(
    probeRpcEndpoint(
      endpoint,
      async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'application/grpc-web+proto' }
        })
    )
  ).resolves.toBeGreaterThanOrEqual(0)

  await expect(
    probeRpcEndpoint(
      endpoint,
      async () =>
        new Response('<html>proxy error</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        })
    )
  ).rejects.toThrow('RPC probe returned text/html')
})

test('reads a bounded standard marginal fee from the selected gRPC-Web endpoint', async () => {
  const trailers = new TextEncoder().encode('grpc-status: 0\r\n')
  const data = Uint8Array.from([0, 0, 0, 0, 3, 0x08, 0xd8, 0x36])
  const body = new Uint8Array(data.length + 5 + trailers.length)
  body.set(data)
  body[data.length] = 0x80
  new DataView(body.buffer).setUint32(data.length + 1, trailers.length)
  body.set(trailers, data.length + 5)
  const requests: string[] = []
  const fetchResponse = async (url: string | URL | Request) => {
    requests.push(String(url))
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/grpc-web+proto' }
    })
  }

  await expect(fetchStandardMarginalFee('https://rpc.example.com', fetchResponse)).resolves.toBe(
    7_000
  )
  expect(requests).toEqual([
    'https://rpc.example.com/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetStandardFee'
  ])
})

test('counts endpoint connectivity errors but ignores local worker timeouts', () => {
  expect(isRpcEndpointError('gRPC transport error: UNAVAILABLE')).toBe(true)
  expect(isRpcEndpointError('NetworkError when attempting to fetch resource.')).toBe(true)
  expect(isRpcEndpointError('Failed to resolve chain height from network and wallet summary')).toBe(
    true
  )
  expect(isRpcEndpointError('Offscreen RPC timeout: wallet.getWalletSummary')).toBe(false)
  expect(isRpcEndpointError('WALLET_DIRTY')).toBe(false)
})

test('uses the full ordered registry pool for Zcash Auto', async () => {
  const originalEndpoints = getRpcEndpointOptions('zcash')
  const additionalEndpoints = Array.from({ length: 7 }, (_, index) => ({
    id: `backup-${index + 2}`,
    label: `Backup ${index + 2}`,
    url: `https://backup-${index + 2}.example.com`
  }))
  const cachedRegistry = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-30T00:00:00.000Z',
    chains: [
      {
        id: 'zcash-mainnet',
        chain: 'zcash',
        network: 'mainnet',
        label: 'Zcash',
        iconChain: 'zec',
        probe: 'zcash-lightwalletd-grpc-web',
        endpoints: [
          { id: 'preferred', label: 'Preferred', url: 'https://preferred.example.com' },
          { id: 'fallback', label: 'Fallback', url: 'https://fallback.example.com' },
          { id: 'duplicate', label: 'Duplicate', url: 'https://fallback.example.com/' },
          ...additionalEndpoints,
          { id: 'retired', label: 'Retired', url: 'https://zcash-mainnet.chainsafe.dev' }
        ]
      }
    ]
  })
  expect(cachedRegistry).not.toBeNull()
  if (!cachedRegistry) return
  const storedSettings = {
    state: { rpcEndpointPreferences: { zcash: 'fallback' } },
    version: 0
  }
  const writes: unknown[] = []
  let cachedValue: unknown = cachedRegistry
  let refreshedValue: typeof cachedRegistry | undefined
  const registryRequests: string[] = []
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key: string) =>
          key === 'wallet_settings'
            ? { wallet_settings: storedSettings }
            : { rpc_registry_cache_v1: cachedValue },
        set: async (value: unknown) => {
          writes.push(value)
        }
      }
    }
  } as typeof chrome
  globalThis.fetch = async input => {
    registryRequests.push(String(input))
    if (refreshedValue) return Response.json(refreshedValue)
    throw new Error('Registry offline')
  }

  try {
    cachedValue = parseRpcRegistryDocument({
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({
        ...chain,
        endpoints: chain.endpoints.filter(endpoint => endpoint.id === 'fallback')
      }))
    })
    await expect(syncActiveRpcEndpointPreferencesFromStorage()).resolves.toEqual({
      zcash: 'fallback'
    })
    expect(getPreferredRpcEndpointOption('zcash').id).toBe('fallback')
    expect(getRpcEndpointOptions('zcash').map(option => option.id)).toEqual(['fallback'])
    expect(writes).toEqual([])

    cachedValue = cachedRegistry
    await expect(syncActiveRpcEndpointPreferencesFromStorage()).resolves.toEqual({
      zcash: 'preferred'
    })
    expect(getPreferredRpcEndpointOption('zcash').id).toBe('preferred')
    await expect(ensureRpcEndpointPreferencesLoaded()).resolves.toEqual({ zcash: 'preferred' })
    expect(getZcashRpcUrlsForNetwork('mainnet', 'unused')).toEqual([
      'https://preferred.example.com',
      'https://fallback.example.com',
      ...additionalEndpoints.map(endpoint => endpoint.url)
    ])
    await expect(refreshRpcEndpointRegistry()).resolves.toEqual({ zcash: 'preferred' })
    expect(writes).toEqual([{ rpc_registry_refresh_v1: { attemptAt: expect.any(Number) } }])
    expect(registryRequests).toHaveLength(1)
    expect(registryRequests[0]).toContain('/v1/rpc-endpoints')

    refreshedValue = {
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({
        ...chain,
        endpoints: chain.endpoints.toReversed()
      }))
    }
    await expect(refreshRpcEndpointRegistry()).resolves.toEqual({ zcash: 'backup-8' })
    expect(getZcashRpcUrlsForNetwork('mainnet', 'unused')).toEqual([
      ...additionalEndpoints.toReversed().map(endpoint => endpoint.url),
      'https://fallback.example.com',
      'https://preferred.example.com'
    ])
    expect(registryRequests).toHaveLength(2)
    expect(writes).not.toContainEqual(
      expect.objectContaining({ wallet_settings: expect.anything() })
    )

    cachedValue = parseRpcRegistryDocument({
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({
        ...chain,
        endpoints: chain.endpoints.filter(endpoint => endpoint.id === 'preferred')
      }))
    })
    await syncActiveRpcEndpointPreferencesFromStorage()
    expect(getRpcEndpointOptions('zcash').map(option => option.id)).toEqual(['preferred'])
  } finally {
    // The Zcash runtime pool is separate from the shared managed registry.
    cachedValue = {
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({ ...chain, endpoints: originalEndpoints }))
    }
    await syncActiveRpcEndpointPreferencesFromStorage()
    setActiveRpcRegistryDocument(null)
    globalThis.fetch = originalFetch
    if (originalChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = originalChrome
  }
})
