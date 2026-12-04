import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  MemoryRheaSwapQuoteSessionStore,
  RheaSwapService
} from '../../../src/background/rhea-swap-service.ts'
import { toRheaSwapToken } from '../../../src/core/services/rhea-swap/index.ts'
import { RheaSwapCatalogClient } from '../../../src/background/rhea-swap-catalog-client.ts'
import { normalizeFromTokenList } from '../../../src/services/swap/rhea-swap-token-catalog.ts'
import { RheaSwapApi } from '../../../src/services/swap/rhea-swap-api.ts'
import {
  findSwapTokenInCatalog,
  mergeSelectedSwapSourceCatalog
} from '../../../src/popup/services/swap-catalog-loading.ts'
import { filterSwapDestinationTokens } from '../../../src/popup/services/swap-page-model.ts'
import { getSwapDestinationTokens } from '../../../src/popup/services/swap-token-selection.ts'

function token(blockchain, chainId, symbol) {
  return {
    assetId: `${blockchain}:${symbol}`,
    blockchain,
    rheaChainId: String(chainId),
    tokenListChainId: chainId,
    rheaAddress: symbol,
    symbol
  }
}

const ZEC = token('zec', 900010, 'ZEC')
const ETH = token('eth', 1, 'ETH')
const USDC = token('eth', 1, 'USDC')
const USDT = token('eth', 1, 'USDT')
const POL = token('pol', 137, 'POL')

it('accepts a large source catalog while keeping transaction responses bounded', async () => {
  const payload = {
    code: 0,
    data: {
      native: {
        address: '0x0000000000000000000000000000000000000000',
        symbol: 'ETH',
        decimals: 18,
        isNative: true,
        platform: 'nearIntents',
        metadata: 'x'.repeat(2 * 1024 * 1024)
      }
    }
  }
  const api = new RheaSwapApi({
    baseUrl: 'https://catalog.example',
    retry: { maxRetries: 0 },
    fetch: async () => Response.json(payload)
  })
  assert.equal((await api.fromTokens(1)).native.symbol, 'ETH')
  await assert.rejects(api.quote({ fromChain: '1' }), /response is too large/)
})

it('keeps same-chain destinations after selecting Ethereum USDC from a progressively loaded source selector', () => {
  const current = [ZEC]
  const selectorCatalog = [ZEC, ETH, USDC, USDT, POL]
  const sources = mergeSelectedSwapSourceCatalog(current, selectorCatalog, USDC)
  const destinations = getSwapDestinationTokens(USDC, sources, [ZEC]).filter(
    candidate => candidate.assetId !== USDC.assetId
  )

  assert.deepEqual(destinations, [ETH, USDT, ZEC])
  assert.deepEqual(sources, [ZEC, ETH, USDC, USDT])
  assert.deepEqual(current, [ZEC])
})

it('keeps native NEAR and wNEAR destinations that share the wrap.near asset id', () => {
  const nativeNear = {
    ...token('near', 900001, 'NEAR'),
    assetId: 'nep141:wrap.near',
    rheaAddress: 'wrap.near',
    contractAddress: null,
    isNative: true
  }
  const wrappedNear = {
    ...nativeNear,
    symbol: 'wNEAR',
    contractAddress: 'wrap.near',
    isNative: false
  }

  assert.deepEqual(getSwapDestinationTokens(nativeNear, [nativeNear, wrappedNear], []), [
    nativeNear,
    wrappedNear
  ])
  assert.deepEqual(getSwapDestinationTokens(wrappedNear, [wrappedNear, nativeNear], []), [
    wrappedNear,
    nativeNear
  ])
})

it('retains a same-chain destination found only in the destination catalog', () => {
  const custom = { ...USDC, assetId: 'eip155:1/erc20:0x3333333333333333333333333333333333333333' }
  const destinations = getSwapDestinationTokens(custom, [custom], [ETH])

  assert.equal(findSwapTokenInCatalog(destinations, { ...ETH }), ETH)
})

it('completes a partially retained source chain even when the selected token is already present', () => {
  const staleUsdc = { ...USDC, price: 0.99 }
  const sources = mergeSelectedSwapSourceCatalog([ZEC, staleUsdc], [ETH, USDC, USDT], USDC)

  assert.deepEqual(sources, [ZEC, USDC, ETH, USDT])
  assert.equal(
    sources.find(candidate => candidate.assetId === USDC.assetId),
    USDC
  )
  assert.deepEqual(mergeSelectedSwapSourceCatalog([ZEC], [], USDC), [ZEC, USDC])
})

function arbitrumNativeCatalog() {
  return normalizeFromTokenList(
    {
      lifi: {
        address: '0x0000000000000000000000000000000000000000',
        symbol: 'ETH',
        decimals: 18,
        isNative: true,
        platform: 'lifi'
      },
      okx: {
        address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
        symbol: 'ETH',
        decimals: 18,
        isNative: true,
        platform: 'okx'
      },
      nearIntents: {
        address: 'nep141:arb.omft.near',
        assetId: 'nep141:arb.omft.near',
        contractAddress: null,
        symbol: 'ETH',
        decimals: 18,
        platform: 'nearIntents'
      }
    },
    42161
  )
}

it('recognizes Arbitrum native ETH by its chain-specific protocol ID when the API omits isNative', () => {
  const item = arbitrumNativeCatalog().find(item => item.sources.includes('nearIntents'))
  const eth = toRheaSwapToken(item)

  assert.equal(eth.isNative, true)
  assert.equal(eth.assetId, 'nep141:arb.omft.near')
  assert.equal(eth.rheaAddress, 'nep141:arb.omft.near')
  assert.equal(eth.contractAddress, null)
})

it('retains Arbitrum ETH as a Private destination after merging native provider aliases', async () => {
  const service = new RheaSwapService(
    { getFromTokens: async () => arbitrumNativeCatalog() },
    new MemoryRheaSwapQuoteSessionStore()
  )
  const catalog = await service.listTokens({ direction: 'from', tokenListChainIds: [42161] })
  const arbUsdc = {
    ...token('arb', 42161, 'USDC'),
    assetId: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near',
    rheaAddress: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    sources: ['nearIntents']
  }
  const sources = mergeSelectedSwapSourceCatalog([ZEC], [...catalog.tokens, arbUsdc], arbUsdc)
  const destinations = filterSwapDestinationTokens(
    getSwapDestinationTokens(arbUsdc, sources, []),
    'basic'
  ).filter(candidate => candidate.assetId !== arbUsdc.assetId)

  assert.equal(catalog.tokens.length, 1)
  assert.deepEqual(catalog.failedChainIds, [])
  assert.deepEqual(catalog.tokens[0].sources, ['lifi', 'okx', 'nearIntents'])
  assert.equal(catalog.tokens[0].rheaAddress, '0x0000000000000000000000000000000000000000')
  assert.equal(destinations.length, 1)
  assert.equal(destinations[0].assetId, 'nep141:arb.omft.near')
  assert.equal(destinations[0].symbol, 'ETH')
})

it('selects the current BNB USDC protocol route when legacy and current rows share a contract', async () => {
  const contract = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
  const legacyId = 'nep245:v2_1.omni.hot.tg:56_2w93GqMcEmQFDru84j3HZZWt557r'
  const currentId = `nep141:bnb-${contract}.omdep.near`
  const legacy = {
    assetId: legacyId,
    address: contract,
    contractAddress: contract,
    symbol: 'USDC(DEPRECATED)',
    decimals: 18,
    sources: ['nearintents']
  }
  const current = { ...legacy, assetId: currentId, symbol: 'USDC' }

  for (const entries of [
    [legacy, current],
    [current, legacy]
  ]) {
    const normalized = normalizeFromTokenList(
      Object.fromEntries(entries.map((row, index) => [`${row.assetId}:${index}`, row])),
      56
    )
    assert.equal(normalized.length, 2)
    const service = new RheaSwapService(
      { getFromTokens: async () => normalized },
      new MemoryRheaSwapQuoteSessionStore()
    )
    const catalog = await service.listTokens({ direction: 'from', tokenListChainIds: [56] })
    assert.deepEqual(catalog.failedChainIds, [])
    assert.equal(catalog.tokens.length, 1)
    assert.equal(catalog.tokens[0].assetId, currentId)
    assert.equal(catalog.tokens[0].symbol, 'USDC')
  }

  const normalized = normalizeFromTokenList({ legacy, current }, 56)
  const service = new RheaSwapService(
    { getFromTokens: async () => [normalized[0], { ...normalized[1], sources: [] }] },
    new MemoryRheaSwapQuoteSessionStore()
  )
  const catalog = await service.listTokens({ direction: 'from', tokenListChainIds: [56] })
  assert.deepEqual(catalog.tokens[0].sources, [])
  const legacyOnlyService = new RheaSwapService(
    { getFromTokens: async () => normalizeFromTokenList({ legacy }, 56) },
    new MemoryRheaSwapQuoteSessionStore()
  )
  assert.deepEqual(
    (await legacyOnlyService.listTokens({ direction: 'from', tokenListChainIds: [56] })).tokens,
    []
  )
})

it('does not treat a protocol native asset ID from another EVM chain as Arbitrum ETH', () => {
  const item = arbitrumNativeCatalog().find(item => item.sources.includes('nearIntents'))

  assert.throws(
    () =>
      toRheaSwapToken({
        ...item,
        address: 'nep141:eth.omft.near',
        assetId: 'nep141:eth.omft.near',
        raw: { address: 'nep141:eth.omft.near' }
      }),
    /quote token address is invalid/
  )
})

it('shares a repaired destination snapshot and retains it after a failed explicit refresh', async () => {
  const first = {
    address: '0x1111111111111111111111111111111111111111',
    symbol: 'ONE',
    decimals: 18,
    price: 1,
    sources: ['nearIntents']
  }
  const second = {
    ...first,
    address: '0x2222222222222222222222222222222222222222',
    symbol: 'TWO'
  }
  let calls = 0
  const client = new RheaSwapCatalogClient({
    baseUrl: 'https://catalog.example',
    retry: { maxRetries: 0 },
    fetch: async (url, init) => {
      assert.equal(new Request(url, init).cache, 'default')
      calls++
      return new Response(
        JSON.stringify({
          code: 0,
          msg: 'success',
          data: { tokens: [first, calls === 2 ? second : { ...second, address: 'invalid' }] }
        })
      )
    }
  })
  const service = new RheaSwapService(client, new MemoryRheaSwapQuoteSessionStore())
  const request = { direction: 'cross-chain-to', tokenListChainIds: [1] }

  const partial = await service.listTokens(request)
  assert.equal(partial.tokens.length, 1)
  assert.deepEqual(partial.failedChainIds, [1])

  const [repaired, shared] = await Promise.all([
    service.listTokens(request),
    service.listTokens(request)
  ])
  assert.equal(repaired.tokens.length, 2)
  assert.deepEqual(shared, repaired)
  assert.deepEqual(repaired.failedChainIds, [])
  assert.deepEqual(
    repaired.tokens.map(token => token.price),
    [0, 0]
  )
  assert.deepEqual(await service.listTokens(request), repaired)
  assert.equal(calls, 2)
  assert.deepEqual((await service.listTokens({ ...request, refresh: true })).failedChainIds, [1])
  assert.equal(calls, 3)
  assert.deepEqual(await service.listTokens(request), repaired)
  assert.equal(calls, 3)
})
