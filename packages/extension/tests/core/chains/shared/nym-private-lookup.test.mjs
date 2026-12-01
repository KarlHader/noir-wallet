import assert from 'node:assert/strict'
import { test } from 'node:test'

// Evaluated by the config module at import time, as the isolated Nym build defines it.
globalThis.__NYM_PRIVATE_BROADCAST__ = true
// Read when a quote is requested; empty selects the default 1Click proxy.
globalThis.__CONFIDENTIAL_ONE_CLICK_API_URL__ = ''

const { lookupTransaction, getAddressTxids, getVerboseTransaction, getBlockCount, zcashNodeRpc } =
  await import('../../../../src/lib/zcash-node-rpc.ts')
const {
  decodeNymRelayBody,
  encodeNymRelayBody,
  nymPrivateFetch,
  parseNymRelayReply,
  parseNymRelayRequest,
  setNymPrivateFetchRelay
} = await import('../../../../src/core/nym/private-fetch-relay.ts')
const { fetchQuote } = await import('../../../../src/core/services/intents-api.ts')
const { NYM_BROADCAST_UNAVAILABLE_MESSAGE } =
  await import('../../../../src/core/zcash/wallet-rpc-errors.ts')
const { OneClickStatusClient } =
  await import('../../../../src/core/services/near-intents/one-click-status-client.ts')
const { zecSwapJsonRequest } = await import('../../../../src/core/nym/zec-swap-route.ts')
const { nymRequestLabel } = await import('../../../../src/core/nym/private-broadcast-protocol.ts')

const NODE = 'https://node.example'
const TXID = 'ab'.repeat(32)
const ZEC_QUOTE = {
  originAsset: 'nep141:zec.omft.near',
  destinationAsset: 'nep141:wrap.near',
  amount: '100000000',
  refundTo: `t1${'R'.repeat(33)}`,
  recipient: 'recipient.near',
  viewer: null
}
const QUOTE_URL = 'https://api.rhea.finance/proxy/1click/v0/quote'
const STATUS_ENDPOINT = 'https://api.rhea.finance/proxy/1click/v0'
const STATUS_ORDER = { depositAddress: `t1${'Z'.repeat(33)}` }
const STATUS_SCOPE = {
  endpoint: STATUS_ENDPOINT,
  network: 'mainnet',
  walletId: 'wallet-1',
  accountId: 'account-1',
  viewer: { chainFamily: 'zcash', walletAddress: ZEC_QUOTE.refundTo, signingMode: 'transparent' }
}
/** A status read signs in first: challenge, proof, then the owner's order status. */
const STATUS_REQUESTS = [
  ['POST', 'https://api.rhea.finance/api/1click/status/auth/challenge'],
  ['POST', 'https://api.rhea.finance/api/1click/status/auth/verify'],
  ['GET', `${STATUS_ENDPOINT}/status/owner?depositAddress=${STATUS_ORDER.depositAddress}`]
]

function statusAnswer(url) {
  if (url.endsWith('/challenge')) {
    return {
      data: {
        challengeId: 'challenge-id',
        signingMethod: 'signmessage',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        signingInput: {
          message: 'Rhea 1Click Order Status Read Authorization v1\nNonce: 0123456789abcdef'
        }
      }
    }
  }
  if (url.endsWith('/verify')) return { data: { token: 'status-token' } }
  return { status: 'SUCCESS' }
}

/** The status client as the background builds it for swaps that spend ZEC outside Confidential. */
function zecSwapStatusClient() {
  let token = null
  return new OneClickStatusClient({
    tokens: {
      read: async () => token,
      write: async (_scope, next) => {
        token = next
      },
      invalidate: async () => {
        token = null
      }
    },
    resolveSigner: async () => async () => ({ signature: 'test-signature' }),
    request: zecSwapJsonRequest
  })
}

function stubDirectSwapFetch(t, answer = () => ({ message: 'No route' })) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async input => {
    calls.push(String(input))
    return Response.json(answer(String(input)))
  }
  t.after(() => {
    globalThis.fetch = original
  })
  return calls
}

function stubDirectFetch(t, result = { txid: TXID, confirmations: 1 }) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async input => {
    calls.push(String(input))
    return new Response(JSON.stringify({ result }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }
  t.after(() => {
    globalThis.fetch = original
  })
  return calls
}

/**
 * Stores the user's Nym routing choice; `null` makes the settings unreadable. `direct` lists
 * the request groups the user turned off.
 */
function stubNymPreference(t, enabled, direct = []) {
  const original = globalThis.chrome
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (enabled === null) throw new Error('storage unavailable')
          return {
            [key]: JSON.stringify({
              state: { nymPrivateBroadcastEnabled: enabled, nymDirectGroups: direct },
              version: 0
            })
          }
        }
      }
    }
  }
  t.after(() => {
    globalThis.chrome = original
  })
}

const reply = (status, body) => ({
  status,
  statusText: '',
  headers: [],
  bodyText: JSON.stringify(body)
})

test('transaction status lookups use the Nym relay and never the direct fetch', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectFetch(t)
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(request)
    return reply(200, { result: { txid: TXID, confirmations: 3 } })
  })

  assert.deepEqual(await lookupTransaction(NODE, TXID), { status: 'confirmed', confirmations: 3 })
  assert.equal(relayed.length, 1)
  assert.equal(relayed[0].url, NODE)
  assert.equal(relayed[0].method, 'POST')
  assert.deepEqual(JSON.parse(relayed[0].bodyText).params, [TXID, 1])
  assert.deepEqual(directCalls, [])
})

test('a Nym failure reports a transient lookup error without a direct fallback', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectFetch(t)
  setNymPrivateFetchRelay(async () => {
    throw new Error('Private broadcast network unavailable')
  })
  assert.deepEqual(await lookupTransaction(NODE, TXID), { status: 'error' })

  setNymPrivateFetchRelay(async () => reply(502, { error: 'bad gateway' }))
  assert.deepEqual(await lookupTransaction(NODE, TXID), { status: 'error' })
  assert.deepEqual(directCalls, [])
})

test('node answers keep their meaning through the relay', async t => {
  stubNymPreference(t, true)
  stubDirectFetch(t)
  setNymPrivateFetchRelay(async () =>
    reply(200, { error: { code: -5, message: 'No information available about transaction' } })
  )
  assert.deepEqual(await lookupTransaction(NODE, TXID), { status: 'notfound' })

  setNymPrivateFetchRelay(async () => reply(200, { result: { txid: TXID } }))
  assert.deepEqual(await lookupTransaction(NODE, TXID), { status: 'mempool' })
})

test('with Nym routing turned off status lookups use the direct path', async t => {
  stubNymPreference(t, false)
  const directCalls = stubDirectFetch(t)
  setNymPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })
  assert.deepEqual(await lookupTransaction(NODE, TXID), { status: 'confirmed', confirmations: 1 })
  assert.deepEqual(directCalls, [NODE])
})

test('an unreadable Nym preference reports a transient lookup error without any request', async t => {
  stubNymPreference(t, null)
  const directCalls = stubDirectFetch(t)
  let relayed = 0
  setNymPrivateFetchRelay(async () => {
    relayed += 1
    return reply(200, { result: { txid: TXID, confirmations: 3 } })
  })
  assert.deepEqual(await lookupTransaction(NODE, TXID), { status: 'error' })
  assert.deepEqual(directCalls, [])
  assert.equal(relayed, 0)
})

test('the chain tip read that follows a status lookup uses the Nym relay and never the direct fetch', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectFetch(t, 2_400_000)
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(request)
    return reply(200, { result: 2_500_000 })
  })

  assert.equal(await getBlockCount(NODE), 2_500_000)
  assert.equal(relayed.length, 1)
  assert.equal(relayed[0].url, NODE)
  assert.equal(JSON.parse(relayed[0].bodyText).method, 'getblockcount')
  assert.deepEqual(directCalls, [])
})

test('a Nym failure leaves the chain tip unknown without a direct fallback', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectFetch(t, 2_400_000)
  setNymPrivateFetchRelay(async () => {
    throw new Error('Private broadcast network unavailable')
  })

  assert.equal(await getBlockCount(NODE), null)
  assert.deepEqual(directCalls, [])
})

test('an unreadable Nym preference leaves the chain tip unknown without any request', async t => {
  stubNymPreference(t, null)
  const directCalls = stubDirectFetch(t, 2_400_000)
  let relayed = 0
  setNymPrivateFetchRelay(async () => {
    relayed += 1
    return reply(200, { result: 2_500_000 })
  })

  assert.equal(await getBlockCount(NODE), null)
  assert.deepEqual(directCalls, [])
  assert.equal(relayed, 0)
})

test('with Nym routing turned off the chain tip read uses the direct path', async t => {
  stubNymPreference(t, false)
  const directCalls = stubDirectFetch(t, 2_400_000)
  setNymPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })

  assert.equal(await getBlockCount(NODE), 2_400_000)
  assert.deepEqual(directCalls, [NODE])
})

test('address history and generic transaction reads use Nym when enabled', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectFetch(t)
  const requests = []
  setNymPrivateFetchRelay(async request => {
    const { method } = JSON.parse(request.bodyText)
    requests.push(JSON.parse(request.bodyText))
    return reply(200, {
      result: method === 'getaddresstxids' ? [TXID] : { txid: TXID, confirmations: 2 }
    })
  })

  assert.deepEqual(await getAddressTxids(NODE, 't-address', 123), [TXID])
  assert.equal((await getVerboseTransaction(NODE, TXID)).confirmations, 2)
  assert.deepEqual(
    requests.map(({ method, params }) => [method, params]),
    [
      ['getaddresstxids', [{ addresses: ['t-address'], start: 123 }]],
      ['getrawtransaction', [TXID, 1]]
    ]
  )
  assert.deepEqual(directCalls, [])
})

test('address history and generic transaction reads use direct fetch when Nym is off', async t => {
  stubNymPreference(t, false)
  const directCalls = stubDirectFetch(t, [TXID])
  setNymPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })

  assert.deepEqual(await getAddressTxids(NODE, 't-address'), [TXID])
  await getVerboseTransaction(NODE, TXID)
  assert.deepEqual(directCalls, [NODE, NODE])
})

test('unreadable Nym choice blocks address history and generic transaction reads', async t => {
  stubNymPreference(t, null)
  const directCalls = stubDirectFetch(t)
  let relayCalls = 0
  setNymPrivateFetchRelay(async () => {
    relayCalls += 1
    return reply(200, { result: [] })
  })

  await assert.rejects(getAddressTxids(NODE, 't-address'))
  await assert.rejects(getVerboseTransaction(NODE, TXID))
  assert.deepEqual(directCalls, [])
  assert.equal(relayCalls, 0)
})

test('Nym failures never retry sensitive JSON-RPC requests directly', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectFetch(t)
  setNymPrivateFetchRelay(async () => {
    throw new Error('Private network unavailable')
  })

  await assert.rejects(getAddressTxids(NODE, 't-address'))
  await assert.rejects(getVerboseTransaction(NODE, TXID))
  assert.deepEqual(directCalls, [])
})

test('unclassified zcashd JSON-RPC requests still use direct fetch', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectFetch(t, 'blockhash')
  setNymPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })

  assert.equal(await zcashNodeRpc(NODE, 'getblockhash', [123]), 'blockhash')
  assert.deepEqual(directCalls, [NODE])
})

test('an already aborted sensitive JSON-RPC request stops before reading settings', async t => {
  stubNymPreference(t, null)
  const directCalls = stubDirectFetch(t)
  let relayCalls = 0
  setNymPrivateFetchRelay(async () => {
    relayCalls += 1
    return reply(200, { result: { txid: TXID } })
  })
  const controller = new AbortController()
  const reason = new DOMException('Request cancelled', 'AbortError')
  controller.abort(reason)

  await assert.rejects(
    zcashNodeRpc(NODE, 'getrawtransaction', [TXID, 1], controller.signal),
    error => error === reason
  )
  assert.deepEqual(directCalls, [])
  assert.equal(relayCalls, 0)
})

test('quotes for swaps that spend ZEC go through the Nym relay only', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectSwapFetch(t)
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(request)
    return reply(200, { message: 'No route' })
  })

  assert.deepEqual(await fetchQuote(ZEC_QUOTE), { quoteStatus: 'error', message: 'No route' })
  assert.deepEqual(
    relayed.map(({ method, url }) => [method, url]),
    [['POST', QUOTE_URL]]
  )
  assert.equal(JSON.parse(relayed[0].bodyText).refundTo, ZEC_QUOTE.refundTo)
  assert.deepEqual(directCalls, [])
})

test('a Nym failure fails ZEC swap quotes without a direct fallback', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectSwapFetch(t)
  setNymPrivateFetchRelay(async () => {
    throw new Error('Private broadcast network unavailable: no gateway')
  })

  assert.deepEqual(await fetchQuote(ZEC_QUOTE), {
    quoteStatus: 'error',
    message: NYM_BROADCAST_UNAVAILABLE_MESSAGE
  })
  assert.deepEqual(directCalls, [])
})

test('an unreadable Nym preference blocks ZEC swap quotes without any request', async t => {
  stubNymPreference(t, null)
  const directCalls = stubDirectSwapFetch(t)
  let relayCalls = 0
  setNymPrivateFetchRelay(async () => {
    relayCalls += 1
    return reply(200, { message: 'No route' })
  })

  assert.equal((await fetchQuote(ZEC_QUOTE)).quoteStatus, 'error')
  assert.deepEqual(directCalls, [])
  assert.equal(relayCalls, 0)
})

test('quotes for swaps that do not spend ZEC stay on the direct path while Nym is on', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectSwapFetch(t)
  setNymPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })

  await fetchQuote({
    ...ZEC_QUOTE,
    originAsset: 'nep141:wrap.near',
    destinationAsset: 'nep141:zec.omft.near'
  })
  assert.deepEqual(directCalls, [QUOTE_URL])
})

test('with Nym routing turned off ZEC swap quotes use the direct path', async t => {
  stubNymPreference(t, false)
  const directCalls = stubDirectSwapFetch(t)
  setNymPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })

  await fetchQuote(ZEC_QUOTE)
  assert.deepEqual(directCalls, [QUOTE_URL])
})

test('status reads for swaps that spend ZEC sign in and read through the Nym relay only', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectSwapFetch(t, statusAnswer)
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(request)
    return reply(200, statusAnswer(request.url))
  })

  assert.deepEqual(await zecSwapStatusClient().query(STATUS_SCOPE, STATUS_ORDER), {
    status: 'SUCCESS'
  })
  assert.deepEqual(
    relayed.map(({ method, url }) => [method, url]),
    STATUS_REQUESTS
  )
  assert.equal(JSON.parse(relayed[0].bodyText).walletAddress, STATUS_SCOPE.viewer.walletAddress)
  assert.deepEqual(
    relayed[2].headers.find(([name]) => name === 'authorization'),
    ['authorization', 'Bearer status-token']
  )
  assert.deepEqual(directCalls, [])
})

test('a Nym failure fails ZEC swap status reads without a direct fallback', async t => {
  stubNymPreference(t, true)
  const directCalls = stubDirectSwapFetch(t, statusAnswer)
  setNymPrivateFetchRelay(async () => {
    throw new Error('Private broadcast network unavailable: no gateway')
  })

  await assert.rejects(
    zecSwapStatusClient().query(STATUS_SCOPE, STATUS_ORDER),
    error => error.name === 'NymPrivateFetchError'
  )
  assert.deepEqual(directCalls, [])
})

test('an unreadable Nym preference blocks ZEC swap status reads without any request', async t => {
  stubNymPreference(t, null)
  const directCalls = stubDirectSwapFetch(t, statusAnswer)
  let relayCalls = 0
  setNymPrivateFetchRelay(async request => {
    relayCalls += 1
    return reply(200, statusAnswer(request.url))
  })

  await assert.rejects(zecSwapStatusClient().query(STATUS_SCOPE, STATUS_ORDER))
  assert.deepEqual(directCalls, [])
  assert.equal(relayCalls, 0)
})

test('with Nym routing turned off ZEC swap status reads use the direct path', async t => {
  stubNymPreference(t, false)
  const directCalls = stubDirectSwapFetch(t, statusAnswer)
  setNymPrivateFetchRelay(async () => {
    throw new Error('relay must not be used')
  })

  assert.deepEqual(await zecSwapStatusClient().query(STATUS_SCOPE, STATUS_ORDER), {
    status: 'SUCCESS'
  })
  assert.deepEqual(
    directCalls,
    STATUS_REQUESTS.map(([, url]) => url)
  )
})

test('requests of a group the user turned off are sent directly while the others stay on Nym', async t => {
  stubNymPreference(t, true, ['sendAndSwap'])
  const originalFetch = globalThis.fetch
  const directCalls = []
  globalThis.fetch = async (input, init) => {
    directCalls.push(String(input))
    if (String(input) === NODE) return Response.json({ result: { confirmations: 1 } })
    return Response.json(
      String(input) === QUOTE_URL ? { message: 'No route' } : statusAnswer(String(input))
    )
  }
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(JSON.parse(request.bodyText).method)
    return reply(200, { result: [] })
  })

  await fetchQuote(ZEC_QUOTE)
  await zecSwapStatusClient().query(STATUS_SCOPE, STATUS_ORDER)
  assert.deepEqual(directCalls, [QUOTE_URL, ...STATUS_REQUESTS.map(([, url]) => url)])
  assert.deepEqual(relayed, [])

  // Transaction lookups and address history belong to a group that is still on, so they
  // never reach the direct fetch.
  await zcashNodeRpc(NODE, 'getrawtransaction', [TXID, 1])
  await getAddressTxids(NODE, 't1address')
  assert.deepEqual(relayed, ['getrawtransaction', 'getaddresstxids'])
  assert.equal(directCalls.length, 4)
})

test('tunnel logs label ZEC swap quote, sign-in and status requests', () => {
  const label = (method, url) => nymRequestLabel({ url, method, headers: [], body: null })
  assert.equal(label('POST', QUOTE_URL), '【nym-ZEC兑换】 quote @ api.rhea.finance')
  for (const [method, url] of STATUS_REQUESTS) {
    assert.equal(label(method, url), '【nym-ZEC兑换】 status @ api.rhea.finance')
  }
})

test('relay messages accept only bounded HTTPS requests and well-formed replies', () => {
  const valid = {
    url: NODE,
    method: 'POST',
    headers: [['content-type', 'application/json']],
    bodyText: '{}'
  }
  assert.deepEqual(parseNymRelayRequest(valid), valid)
  const binary = { ...valid, bodyText: '', bodyBase64: 'AAECAw==' }
  assert.deepEqual(parseNymRelayRequest(binary), binary)
  assert.throws(() => parseNymRelayRequest({ ...valid, url: 'http://node.example' }))
  assert.throws(() => parseNymRelayRequest({ ...valid, method: 'CONNECT' }))
  assert.throws(() => parseNymRelayRequest({ ...valid, headers: [['a']] }))
  assert.throws(() => parseNymRelayRequest({ ...valid, bodyText: 'x'.repeat(4 * 1024 * 1024 + 1) }))
  assert.throws(() => parseNymRelayRequest({ ...valid, bodyBase64: 'AAECAw==' }))

  assert.throws(
    () => parseNymRelayReply({ ok: false, error: 'exit unreachable' }),
    /exit unreachable/
  )
  assert.throws(() => parseNymRelayReply(undefined), /Private network unavailable/)
  assert.throws(() => parseNymRelayReply({ ok: true, response: { status: 200 } }))
})

test('a relayed request and its answer keep their exact bytes, text or binary', async () => {
  // A gRPC-web frame: not valid UTF-8, so it must not travel as text.
  const frame = Uint8Array.from([0, 0, 0, 0, 3, 0xff, 0xfe, 0x80])
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(request)
    return {
      status: 200,
      statusText: 'OK',
      headers: [['content-type', 'application/grpc-web+proto']],
      ...encodeNymRelayBody(decodeNymRelayBody(request))
    }
  })

  const binary = await nymPrivateFetch(`${NODE}/service/Method`, { method: 'POST', body: frame })
  assert.equal(relayed[0].bodyText, '')
  assert.equal(typeof relayed[0].bodyBase64, 'string')
  assert.deepEqual(new Uint8Array(await binary.arrayBuffer()), frame)

  const text = await nymPrivateFetch(NODE, { method: 'POST', body: '{"ünï":"cödé"}' })
  assert.equal(relayed[1].bodyText, '{"ünï":"cödé"}')
  assert.equal(relayed[1].bodyBase64, undefined)
  assert.equal(await text.text(), '{"ünï":"cödé"}')
})
