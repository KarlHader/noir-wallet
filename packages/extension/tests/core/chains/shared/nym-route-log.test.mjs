import assert from 'node:assert/strict'
import { test } from 'node:test'

// Evaluated at import time, as the isolated Nym build defines them.
globalThis.__NYM_PRIVATE_BROADCAST__ = true
globalThis.__DEBUG_LOGS__ = true

const { createNymRouteLog, describeNymRouting } =
  await import('../../../../src/core/nym/route-log.ts')
const { createNymRoutedFetch } = await import('../../../../src/core/nym/fetch-router.ts')
const { classifyNymRequest } = await import('../../../../src/core/nym/route-policy.ts')
const { nymTunnelRequestLabel } = await import('../../../../src/offscreen/nym-tunnel-host.ts')
const { NYM_ROUTE_GROUPS, nymRouteGroupSwitches } =
  await import('../../../../src/core/nym/private-broadcast-protocol.ts')
const { readNymRouting } =
  await import('../../../../src/infrastructure/chains/nym-private-broadcast-preferences.ts')

const NODE = 'https://node.example'
const SERVICE = 'cash.z.wallet.sdk.rpc.CompactTxStreamer'
const BROADCAST = 'evmBroadcast POST node.example rpc eth_sendRawTransaction'
const rpc = method => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] })
const broadcast = { method: 'POST', body: rpc('eth_sendRawTransaction') }

/**
 * Stores the user's Nym choice; `null` makes the settings unreadable. `direct` lists the groups
 * the user left off, so the rest are saved as the groups they turned on.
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

/**
 * The router of a debug build: a log whose clock advances 25 ms per reading, a direct fetch and
 * a tunnel that record what they were given.
 */
function routedFetch({ tunnel } = {}) {
  const lines = []
  const direct = []
  const tunnelled = []
  let clock = 0
  const answer = () => new Response('{}', { status: 200 })
  const fetch = createNymRoutedFetch(
    async input => {
      direct.push(String(input))
      return answer()
    },
    {
      classify: classifyNymRequest,
      readRouting: readNymRouting,
      tunnelFetch: async (input, _init, label) => {
        tunnelled.push({ url: String(input), label })
        return tunnel ? tunnel() : answer()
      },
      trace: createNymRouteLog({
        context: 'bg',
        now: () => (clock += 25),
        write: (level, line) => lines.push(`${level} ${line}`)
      })
    }
  )
  return { lines, direct, tunnelled, fetch }
}

test('the log holds the Nym requests and nothing of the direct traffic', async t => {
  stubNymPreference(t, true)
  const { lines, direct, tunnelled, fetch } = routedFetch()

  // Requests the policy never routes leave no trace, so one send is not lost among them.
  for (const request of [
    ['https://api.coingecko.com/api/v3/coins/markets'],
    [NODE, { method: 'POST', body: rpc('eth_getBalance') }],
    [`${NODE}/${SERVICE}/GetBlockRange`, { method: 'POST' }]
  ]) {
    await fetch(...request)
  }
  assert.deepEqual(lines, [])
  assert.equal(direct.length, 3)

  await fetch(NODE, broadcast)
  assert.deepEqual(lines, [
    `info bg#1 [nym-broadcast] ${BROADCAST}: handed to the tunnel`,
    `info bg#1 [nym-broadcast] ${BROADCAST}: answered HTTP 200 after 25 ms`
  ])
  // The tunnel's log repeats the caller's number and the kind it routed the request as.
  assert.deepEqual(tunnelled, [{ url: NODE, label: { tag: 'bg#1', kind: 'evmBroadcast' } }])
})

test('a request its own switch released names the group that let it go', async t => {
  stubNymPreference(t, true, ['broadcast'])
  const { lines, direct, tunnelled, fetch } = routedFetch()

  await fetch(NODE, broadcast)
  // Without `nym-`: the request went directly. The line names the kind, the reason the switch.
  assert.deepEqual(lines, [
    `info bg#1 [broadcast] ${BROADCAST}: direct (the Broadcast and status group is off)`
  ])
  assert.deepEqual(direct, [NODE])
  assert.deepEqual(tunnelled, [])
})

test('a broadcast and the status lookups after it read apart under their one switch', async t => {
  stubNymPreference(t, true)
  const { lines, tunnelled, fetch } = routedFetch()

  await fetch(NODE, broadcast)
  await fetch(NODE, { method: 'POST', body: rpc('eth_getTransactionReceipt') })
  await fetch('https://api.rhea.finance/api/swap/order-submit', { method: 'POST', body: '{}' })
  await fetch('https://api.rhea.finance/api/swap/order-status')
  assert.deepEqual(
    lines.filter(line => line.includes('handed to the tunnel')),
    [
      `info bg#1 [nym-broadcast] ${BROADCAST}: handed to the tunnel`,
      'info bg#2 [nym-transaction status] evmTransactionLookup POST node.example rpc eth_getTransactionReceipt: handed to the tunnel',
      'info bg#3 [nym-broadcast] swapOrder POST api.rhea.finance/api/swap/order-submit: handed to the tunnel',
      'info bg#4 [nym-swap order status] swapStatus GET api.rhea.finance/api/swap/order-status: handed to the tunnel'
    ]
  )
  // All four followed the one switch the settings offer.
  assert.deepEqual(
    tunnelled.map(({ label }) => label.kind),
    ['evmBroadcast', 'evmTransactionLookup', 'swapOrder', 'swapStatus']
  )
})

test('the main switch and an unreadable setting are told apart', async t => {
  stubNymPreference(t, false)
  const off = routedFetch()
  await off.fetch(NODE, broadcast)
  assert.deepEqual(off.lines, [`info bg#1 [broadcast] ${BROADCAST}: direct (Nym is off)`])
  assert.deepEqual(off.direct, [NODE])

  stubNymPreference(t, null)
  const unreadable = routedFetch()
  await assert.rejects(unreadable.fetch(NODE, broadcast))
  assert.deepEqual(unreadable.lines, [
    `warn bg#1 [nym-broadcast] ${BROADCAST}: NOT SENT: the Nym setting could not be read`
  ])
  // Fail-closed: nothing reached the destination.
  assert.deepEqual(unreadable.direct, [])
})

test('an answer the destination refused and a failure the tunnel reported are warnings', async t => {
  stubNymPreference(t, true)
  const refused = routedFetch({ tunnel: () => new Response('', { status: 503 }) })
  await refused.fetch(NODE, broadcast)
  assert.deepEqual(refused.lines, [
    `info bg#1 [nym-broadcast] ${BROADCAST}: handed to the tunnel`,
    `warn bg#1 [nym-broadcast] ${BROADCAST}: answered HTTP 503 after 25 ms`
  ])

  const failed = routedFetch({
    tunnel: () => Promise.reject(new TypeError('Private broadcast network unavailable'))
  })
  await assert.rejects(failed.fetch(NODE, broadcast))
  assert.deepEqual(failed.lines, [
    `info bg#1 [nym-broadcast] ${BROADCAST}: handed to the tunnel`,
    `warn bg#1 [nym-broadcast] ${BROADCAST}: FAILED after 25 ms: TypeError: Private broadcast network unavailable`
  ])
})

test('a request the caller gave up on is marked as still in the tunnel', async t => {
  stubNymPreference(t, true)
  const stop = new AbortController()
  const { lines, fetch } = routedFetch({
    tunnel: () => {
      stop.abort()
      return Promise.reject(new DOMException('Aborted', 'AbortError'))
    }
  })
  await assert.rejects(fetch(NODE, { ...broadcast, signal: stop.signal }))
  assert.deepEqual(lines, [
    `info bg#1 [nym-broadcast] ${BROADCAST}: handed to the tunnel`,
    `warn bg#1 [nym-broadcast] ${BROADCAST}: the caller stopped waiting after 25 ms (AbortError: Aborted); the tunnel may still deliver the request`
  ])
})

test('each request of a context is numbered in turn', async t => {
  stubNymPreference(t, true)
  const { lines, fetch } = routedFetch()
  await fetch(NODE, broadcast)
  await fetch(NODE, { method: 'POST', body: rpc('eth_estimateGas') })
  assert.deepEqual(
    lines.map(line => line.split(' ')[1]),
    ['bg#1', 'bg#1', 'bg#2', 'bg#2']
  )
})

test('the tunnel names a request by the kind its caller routed it as', () => {
  const lookup = {
    url: NODE,
    method: 'POST',
    headers: [],
    body: new TextEncoder().encode(rpc('getrawtransaction'))
  }
  // The method alone reads as a status lookup; the caller knows it serves the history.
  assert.equal(
    nymTunnelRequestLabel(lookup),
    '[nym-transaction status] transactionLookup POST node.example rpc getrawtransaction'
  )
  assert.equal(
    nymTunnelRequestLabel(lookup, { tag: 'bg#7', kind: 'transparentHistory' }),
    'bg#7 [nym-Zcash history] transparentHistory POST node.example rpc getrawtransaction'
  )
  // A Zcash Worker request carries its number and is named by its own gRPC-web call.
  assert.equal(
    nymTunnelRequestLabel(
      { url: `${NODE}/${SERVICE}/GetTaddressTxids`, method: 'POST', headers: [], body: null },
      { tag: 'zec#3' }
    ),
    'zec#3 [nym-Zcash history] transparentHistory POST node.example grpc GetTaddressTxids'
  )
  // The tunnel's own errands are about no kind at all.
  assert.equal(
    nymTunnelRequestLabel({
      url: 'https://api.ipify.org/',
      method: 'GET',
      headers: [],
      body: null
    }),
    'request @ api.ipify.org'
  )
})

test('the saved choice is logged in the words of its switches', () => {
  const groups = direct => nymRouteGroupSwitches(group => !direct.includes(group))
  assert.equal(
    describeNymRouting({
      enabled: true,
      routes: {},
      groups: groups(['history'])
    }),
    'Nym is ON: through Nym: Estimates and quotes, Broadcast and status; direct: Activity history'
  )
  assert.equal(
    describeNymRouting({ enabled: true, routes: {}, groups: groups([]) }),
    'Nym is ON: through Nym: Estimates and quotes, Broadcast and status, Activity history; direct: none'
  )
  assert.equal(
    describeNymRouting({ enabled: false, routes: {}, groups: groups([]) }),
    'Nym is OFF: every request is sent directly'
  )
  assert.equal(
    describeNymRouting(null),
    'the Nym setting could not be read: routed requests are blocked'
  )
})
