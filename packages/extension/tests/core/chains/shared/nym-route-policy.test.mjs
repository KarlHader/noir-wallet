import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NETWORKS } from '../../../../src/config/networks.ts'
import {
  nymRouteCategory,
  nymRouteSwitches,
  requiresZcashNodeRpcNymRoute
} from '../../../../src/core/nym/private-broadcast-protocol.ts'
import { NYM_KIND_GROUPS, classifyNymRequest } from '../../../../src/core/nym/route-policy.ts'

const SERVICE = 'cash.z.wallet.sdk.rpc.CompactTxStreamer'
const NODE = 'https://node.example'
const GROUPS = ['sendAndSwap', 'balancesAndHistory', 'marketAndOther']
const ALL_ROUTES = nymRouteSwitches(() => true)

const rpcCall = method => ({ jsonrpc: '2.0', id: 1, method, params: [] })
const rpc = (...methods) =>
  JSON.stringify(methods.length === 1 ? rpcCall(methods[0]) : methods.map(rpcCall))
const grpc = (method, origin = NODE) => ({ url: `${origin}/${SERVICE}/${method}`, method: 'POST' })
const post = (url, bodyText) => ({ url, method: 'POST', bodyText })
const get = url => ({ url, method: 'GET' })

/** A routed decision carries its kind, that kind's group and a category, and nothing else. */
function routed(request, label = request.url) {
  const decision = classifyNymRequest(request)
  assert.equal(decision.route, 'nym', label)
  assert.deepEqual(Object.keys(decision).sort(), ['group', 'kind', 'legacyCategory', 'route'])
  assert.equal(decision.group, NYM_KIND_GROUPS[decision.kind], label)
  assert.ok(GROUPS.includes(decision.group), label)
  assert.notEqual(decision.legacyCategory, 'zecSwap', label)
  return decision
}

test('only non-HTTPS, local and Zcash sync requests leave directly', () => {
  const cdn = NETWORKS.mainnet.compactBlockCdn.baseUrl
  for (const [request, reason] of [
    [get('chrome-extension://extension-id/assets/wallet.wasm'), 'not-https'],
    [post('http://node.example/', rpc('eth_sendRawTransaction')), 'not-https'],
    [get('data:text/plain,x'), 'not-https'],
    [get('blob:chrome-extension://extension-id/1'), 'not-https'],
    ...[
      'localhost:8545',
      'dev.localhost',
      '127.0.0.1',
      '127.8.9.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.1',
      '192.168.1.1',
      '169.254.10.10',
      '2130706433',
      '[::1]',
      '[fd00::1]',
      '[fe80::1]'
    ].map(host => [post(`https://${host}/`, rpc('eth_sendRawTransaction')), 'local-host']),
    ...[
      'GetBlockRange',
      'GetTreeState',
      'GetSubtreeRoots',
      'GetLatestBlock',
      'GetBlock',
      'GetLightdInfo',
      'FutureMethod'
    ].flatMap(method => [
      [grpc(method), 'zcash-sync'],
      [grpc(method, `${NODE}/prefix`), 'zcash-sync']
    ]),
    [get(`${cdn}/manifest.json`), 'zcash-sync'],
    [get(cdn), 'zcash-sync']
  ]) {
    assert.deepEqual(
      classifyNymRequest(request),
      { route: 'direct', reason },
      `${request.method} ${request.url}`
    )
  }
})

test('an unrecognized or lookalike HTTPS request is routed, never sent directly', () => {
  const cdn = new URL(NETWORKS.mainnet.compactBlockCdn.baseUrl)
  for (const request of [
    get('https://unknown.example/anything'),
    post('https://unknown.example/', rpc('unknown_method')),
    post('https://unknown.example/', rpc('constructor')),
    post('https://unknown.example/', '{"method":'),
    post('https://unknown.example/', '[]'),
    post('https://unknown.example/', null),
    get('not a url'),
    get('/relative/path'),
    get('https://localhost.example/'),
    get('https://10.example.com/'),
    get('https://172.32.0.1/'),
    get('https://192.169.1.1/'),
    get('https://[2001:db8::1]/'),
    get(`${cdn.origin}/other${cdn.pathname}/manifest.json`),
    get(`${cdn.origin}${cdn.pathname}0/manifest.json`),
    get(`https://${cdn.hostname}.example${cdn.pathname}/manifest.json`),
    // The sync exemption belongs to gRPC-web calls of the lightwalletd service alone.
    { url: `${NODE}/GetBlockRange`, method: 'POST' },
    { url: `${NODE}/${SERVICE}/GetBlockRange/extra`, method: 'POST' },
    get(`${NODE}/${SERVICE}/GetLatestBlock`)
  ]) {
    assert.equal(routed(request).kind, 'other', `${request.method} ${request.url}`)
  }
  // A chain endpoint URL that imitates the lightwalletd path keeps its requests routed.
  for (const [request, kind] of [
    [post(`${NODE}/${SERVICE}/GetLatestBlock`, rpc('eth_sendRawTransaction')), 'chainBroadcast'],
    [post(`${NODE}/${SERVICE}/tx`, '0200000001'), 'chainBroadcast'],
    [get(`${NODE}/${SERVICE}/address/bc1qexample/txs`), 'chainHistory']
  ]) {
    assert.equal(routed(request).kind, kind, `${request.method} ${request.url}`)
  }
})

test('a broadcast of every chain family is classified as a broadcast', () => {
  for (const request of [
    grpc('SendTransaction'),
    post(NODE, rpc('eth_sendRawTransaction')),
    post(NODE, rpc('sendTransaction')),
    post(NODE, rpc('broadcast_tx_async')),
    post(NODE, rpc('broadcast_tx_commit')),
    post(`${NODE}/api/tx`, '0200000001'),
    post(`${NODE}/testnet/api/tx`, '0200000001'),
    // A batch is as sensitive as its most sensitive member.
    post(NODE, rpc('eth_chainId', 'eth_sendRawTransaction', 'eth_getBalance')),
    post(NODE, rpc('getrawtransaction', 'eth_sendRawTransaction'))
  ]) {
    const decision = routed(request)
    assert.equal(decision.kind, 'chainBroadcast', `${request.url} ${request.bodyText}`)
    assert.equal(decision.group, 'sendAndSwap')
  }
})

test('Zcash requests keep the category of their existing switch', () => {
  for (const method of [
    'SendTransaction',
    'GetStandardFee',
    'GetTransaction',
    'GetTaddressTxids',
    'GetTaddressTransactions',
    'GetAddressUtxos',
    'GetAddressUtxosStream',
    'GetTaddressBalance',
    'GetTaddressBalanceStream'
  ]) {
    for (const origin of [NODE, `${NODE}/prefix`]) {
      const request = grpc(method, origin)
      const category = nymRouteCategory(new URL(request.url), ALL_ROUTES)
      assert.notEqual(category, null, method)
      assert.equal(routed(request).legacyCategory, category, method)
    }
  }
  for (const method of ['getrawtransaction', 'getblockcount', 'getaddresstxids']) {
    const { legacyCategory } = routed(post(NODE, rpc(method)))
    assert.notEqual(legacyCategory, null, method)
    assert.equal(
      requiresZcashNodeRpcNymRoute(
        method,
        nymRouteSwitches(category => category === legacyCategory)
      ),
      true,
      method
    )
  }
  // A category's switch can send its requests directly, so nothing else may carry one.
  for (const request of [
    post(NODE, rpc('getrawtransaction', 'getblockcount', 'eth_getBalance')),
    post(NODE, rpc('getrawtransaction', 'unknown_method')),
    post(NODE, rpc('getrawtransaction', 'getaddresstxids')),
    post(NODE, rpc('eth_getTransactionByHash')),
    post('https://api.rhea.finance/proxy/1click/v0/quote', '{"dry":false}'),
    get('https://api.rhea.finance/proxy/1click/v0/status/owner?depositAddress=example'),
    post('https://api.rhea.finance/api/1click/status/auth/challenge', '{}')
  ]) {
    assert.equal(routed(request).legacyCategory, null, `${request.url} ${request.bodyText}`)
  }
  assert.equal(
    routed(post(NODE, rpc('getrawtransaction', 'getblockcount'))).legacyCategory,
    'transactionLookup'
  )
})

test('every kind belongs to a group', () => {
  for (const [kind, group] of Object.entries(NYM_KIND_GROUPS)) {
    assert.ok(GROUPS.includes(group), kind)
  }
  assert.ok('other' in NYM_KIND_GROUPS)
})
