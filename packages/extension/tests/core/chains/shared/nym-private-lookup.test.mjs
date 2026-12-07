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
const { fetchQuote } = await import('../../../../src/services/swap/one-click-swap-quote.ts')
const { NYM_BROADCAST_UNAVAILABLE_MESSAGE } =
  await import('../../../../src/core/zcash/wallet-rpc-errors.ts')
const { createNymRoutedFetch } = await import('../../../../src/core/nym/fetch-router.ts')
const { createNymRouteLog, setNymRouteLog } = await import('../../../../src/core/nym/route-log.ts')
const { classifyNymRequest } = await import('../../../../src/core/nym/route-policy.ts')
const { NYM_ROUTE_GROUPS } = await import('../../../../src/core/nym/private-broadcast-protocol.ts')
const { readNymRouting } =
  await import('../../../../src/infrastructure/chains/nym-private-broadcast-preferences.ts')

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
/**
 * Puts the wallet's fetch router in front of a direct fetch that records its calls, as an
 * extension context installs it.
 */
function stubRoutedSwapFetch(t) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = createNymRoutedFetch(
    async input => {
      calls.push(String(input))
      return Response.json({ message: 'No route' })
    },
    { classify: classifyNymRequest, readRouting: readNymRouting, tunnelFetch: nymPrivateFetch }
  )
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
 * the request groups the user left off, so the rest are saved as the groups they turned on.
 */
function stubNymPreference(t, enabled, direct = []) {
  const routed = NYM_ROUTE_GROUPS.filter(group => !direct.includes(group))
  const original = globalThis.chrome
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (enabled === null) throw new Error('storage unavailable')
          return {
            [key]: JSON.stringify({
              state: { nymPrivateBroadcastEnabled: enabled, nymRoutedGroups: routed },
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

test('a swap quote goes through the Nym relay only, whatever asset it spends', async t => {
  stubNymPreference(t, true)
  const directCalls = stubRoutedSwapFetch(t)
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(request)
    return reply(200, { message: 'No route' })
  })

  assert.deepEqual(await fetchQuote(ZEC_QUOTE), { quoteStatus: 'error', message: 'No route' })
  await fetchQuote({
    ...ZEC_QUOTE,
    originAsset: 'nep141:wrap.near',
    destinationAsset: 'nep141:zec.omft.near'
  })
  assert.deepEqual(
    relayed.map(({ method, url }) => [method, url]),
    [
      ['POST', QUOTE_URL],
      ['POST', QUOTE_URL]
    ]
  )
  assert.equal(JSON.parse(relayed[0].bodyText).refundTo, ZEC_QUOTE.refundTo)
  assert.deepEqual(directCalls, [])
})

test('a Nym failure fails a swap quote without a direct fallback', async t => {
  stubNymPreference(t, true)
  const directCalls = stubRoutedSwapFetch(t)
  setNymPrivateFetchRelay(async () => {
    throw new Error('Private broadcast network unavailable: no gateway')
  })

  assert.deepEqual(await fetchQuote(ZEC_QUOTE), {
    quoteStatus: 'error',
    message: NYM_BROADCAST_UNAVAILABLE_MESSAGE
  })
  assert.deepEqual(directCalls, [])
})

test('an unreadable Nym preference blocks a swap quote without any request', async t => {
  stubNymPreference(t, null)
  const directCalls = stubRoutedSwapFetch(t)
  let relayCalls = 0
  setNymPrivateFetchRelay(async () => {
    relayCalls += 1
    return reply(200, { message: 'No route' })
  })

  assert.equal((await fetchQuote(ZEC_QUOTE)).quoteStatus, 'error')
  assert.deepEqual(directCalls, [])
  assert.equal(relayCalls, 0)
})

test('requests of a group the user turned off are sent directly while the others stay on Nym', async t => {
  stubNymPreference(t, true, ['estimate'])
  const directCalls = stubRoutedSwapFetch(t)
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(JSON.parse(request.bodyText).method)
    return reply(200, { result: [] })
  })

  await fetchQuote(ZEC_QUOTE)
  assert.deepEqual(directCalls, [QUOTE_URL])
  assert.deepEqual(relayed, [])

  // Transaction lookups and address history belong to groups that are still on, so they
  // never reach the direct fetch.
  await zcashNodeRpc(NODE, 'getrawtransaction', [TXID, 1])
  await getAddressTxids(NODE, 't1address')
  assert.deepEqual(relayed, ['getrawtransaction', 'getaddresstxids'])
  assert.equal(directCalls.length, 1)
})

// The same node method serves a status lookup and an activity history read.
for (const [directGroup, historyRoute, statusRoute] of [
  ['history', 'direct', 'relay'],
  ['broadcast', 'relay', 'direct']
]) {
  test(`with the ${directGroup} group off a history lookup goes ${historyRoute} and a status lookup ${statusRoute}`, async t => {
    stubNymPreference(t, true, [directGroup])
    const directCalls = stubDirectFetch(t)
    let relayCalls = 0
    setNymPrivateFetchRelay(async () => {
      relayCalls += 1
      return reply(200, { result: { txid: TXID, confirmations: 2 } })
    })
    const routes = () => ({ direct: directCalls.length, relay: relayCalls })

    await lookupTransaction(NODE, TXID, undefined, 'transparentHistory')
    assert.deepEqual(routes(), { direct: 0, relay: 0, [historyRoute]: 1 })
    await lookupTransaction(NODE, TXID)
    assert.deepEqual(routes(), { direct: 1, relay: 1 })
  })
}

test('a node call is logged, and named to the tunnel, by the kind it was asked as', async t => {
  stubNymPreference(t, true)
  stubDirectFetch(t)
  const lines = []
  let clock = 0
  setNymRouteLog(
    createNymRouteLog({
      context: 'bg',
      now: () => (clock += 25),
      write: (level, line) => lines.push(`${level} ${line}`)
    })
  )
  t.after(() => setNymRouteLog(null))
  const relayed = []
  setNymPrivateFetchRelay(async request => {
    relayed.push(request)
    return reply(200, { result: { txid: TXID, confirmations: 2 } })
  })
  const lookup = 'POST node.example rpc getrawtransaction'

  // The same method serves the activity history and a sent transaction's status; the caller
  // says which, so the log and the tunnel do not have to guess from the method.
  await getVerboseTransaction(NODE, TXID, undefined, 'transparentHistory')
  assert.deepEqual(
    { tag: relayed[0].tag, kind: relayed[0].kind },
    { tag: 'bg#1', kind: 'transparentHistory' }
  )
  assert.deepEqual(lines, [
    `info bg#1 [nym-Zcash history] transparentHistory ${lookup}: handed to the tunnel`,
    `info bg#1 [nym-Zcash history] transparentHistory ${lookup}: answered HTTP 200 after 25 ms`
  ])

  // The status of a sent transaction reads apart from its broadcast, though one switch covers both.
  await getVerboseTransaction(NODE, TXID)
  assert.deepEqual(
    { tag: relayed[1].tag, kind: relayed[1].kind },
    { tag: 'bg#2', kind: 'transactionLookup' }
  )
  assert.deepEqual(lines.slice(2), [
    `info bg#2 [nym-transaction status] transactionLookup ${lookup}: handed to the tunnel`,
    `info bg#2 [nym-transaction status] transactionLookup ${lookup}: answered HTTP 200 after 25 ms`
  ])
})

test('a node call the user sends directly is logged once, naming the switch that released it', async t => {
  stubNymPreference(t, true, ['history', 'broadcast'])
  const directCalls = stubDirectFetch(t)
  const lines = []
  let clock = 0
  setNymRouteLog(
    createNymRouteLog({
      context: 'bg',
      now: () => (clock += 25),
      write: (level, line) => lines.push(`${level} ${line}`)
    })
  )
  t.after(() => setNymRouteLog(null))

  await getAddressTxids(NODE, `t1${'R'.repeat(33)}`)
  assert.equal(directCalls.length, 1)
  assert.deepEqual(lines, [
    'info bg#1 [Zcash history] transparentHistory POST node.example rpc getaddresstxids: direct (the Activity history group is off)'
  ])

  // A call that was never about a transaction leaves the log alone.
  await getBlockCount(NODE)
  await zcashNodeRpc(NODE, 'getblockchaininfo')
  assert.equal(directCalls.length, 3)
  assert.equal(lines.length, 2)
  assert.ok(lines[1].includes('bg#2 [transaction status] transactionLookup'))
  assert.ok(lines[1].endsWith('direct (the Broadcast and status group is off)'))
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
  // The caller's own name for the request, which only the debug log reads.
  const named = { ...valid, tag: 'bg#12', kind: 'transparentHistory' }
  assert.deepEqual(parseNymRelayRequest(named), named)
  assert.throws(() => parseNymRelayRequest({ ...valid, url: 'http://node.example' }))
  assert.throws(() => parseNymRelayRequest({ ...valid, method: 'CONNECT' }))
  assert.throws(() => parseNymRelayRequest({ ...valid, headers: [['a']] }))
  assert.throws(() => parseNymRelayRequest({ ...valid, bodyText: 'x'.repeat(4 * 1024 * 1024 + 1) }))
  assert.throws(() => parseNymRelayRequest({ ...valid, bodyBase64: 'AAECAw==' }))
  assert.throws(() => parseNymRelayRequest({ ...valid, tag: 'background page #1' }))
  // A group name is not a kind, and no inherited property of the kind table is one either.
  assert.throws(() => parseNymRelayRequest({ ...valid, kind: 'history' }))
  assert.throws(() => parseNymRelayRequest({ ...valid, kind: 'constructor' }))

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
