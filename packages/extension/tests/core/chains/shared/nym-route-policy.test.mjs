import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NETWORKS } from '../../../../src/config/networks.ts'
import {
  NYM_CATEGORY_GROUPS,
  NYM_ROUTE_GROUPS,
  nymRouteCategory,
  nymRouteSwitches
} from '../../../../src/core/nym/private-broadcast-protocol.ts'
import { NYM_KIND_GROUPS, classifyNymRequest } from '../../../../src/core/nym/route-policy.ts'

const SERVICE = 'cash.z.wallet.sdk.rpc.CompactTxStreamer'
const NODE = 'https://node.example'
const RHEA = 'https://api.rhea.finance'
const ONE_CLICK = `${RHEA}/proxy/1click/v0`
const FASTNEAR = 'https://transfers.main.fastnear.com'
const ALL_ROUTES = nymRouteSwitches(() => true)

const rpcCall = (method, params = []) => ({ jsonrpc: '2.0', id: 1, method, params })
const rpc = (...methods) =>
  JSON.stringify(methods.length === 1 ? rpcCall(methods[0]) : methods.map(m => rpcCall(m)))
const ethCall = blockTag =>
  JSON.stringify(rpcCall('eth_call', [{ to: `0x${'11'.repeat(20)}`, data: '0x' }, blockTag]))
const nearQuery = params => JSON.stringify(rpcCall('query', params))
const nearAccount = finality =>
  nearQuery({ request_type: 'view_account', finality, account_id: 'bob.near' })
const nearView = (methodName, finality) =>
  nearQuery({
    request_type: 'call_function',
    finality,
    account_id: 'token.near',
    method_name: methodName,
    args_base64: 'e30='
  })
const grpc = (method, origin = NODE) => ({ url: `${origin}/${SERVICE}/${method}`, method: 'POST' })
const post = (url, bodyText) => ({ url, method: 'POST', bodyText })
const get = url => ({ url, method: 'GET' })
const describe = request => `${request.method} ${request.url} ${request.bodyText ?? ''}`

/** A routed decision carries its kind and that kind's group, and nothing else. */
function routed(request) {
  const decision = classifyNymRequest(request)
  assert.equal(decision.route, 'nym', describe(request))
  assert.deepEqual(Object.keys(decision).sort(), ['group', 'kind', 'route'], describe(request))
  assert.equal(decision.group, NYM_KIND_GROUPS[decision.kind], describe(request))
  return decision
}

test('a transaction request is routed with its kind and group', () => {
  for (const [request, kind, group] of [
    [grpc('GetStandardFee'), 'feeQuote', 'estimate'],
    [grpc('SendTransaction'), 'broadcast', 'broadcast'],
    [grpc('SendTransaction', `${NODE}/prefix`), 'broadcast', 'broadcast'],
    [grpc('GetTransaction'), 'transactionLookup', 'broadcast'],
    [grpc('GetTaddressTxids'), 'transparentHistory', 'history'],
    [grpc('GetTaddressTransactions'), 'transparentHistory', 'history'],
    [post(NODE, rpc('getrawtransaction')), 'transactionLookup', 'broadcast'],
    [post(NODE, rpc('getblockcount')), 'transactionLookup', 'broadcast'],
    [post(NODE, rpc('getaddresstxids')), 'transparentHistory', 'history'],
    [post(NODE, rpc('eth_estimateGas')), 'evmEstimate', 'estimate'],
    [post(NODE, rpc('eth_getCode')), 'evmEstimate', 'estimate'],
    [post(NODE, ethCall('pending')), 'evmEstimate', 'estimate'],
    [post(NODE, rpc('eth_sendRawTransaction')), 'evmBroadcast', 'broadcast'],
    [post(NODE, rpc('eth_getTransactionReceipt')), 'evmTransactionLookup', 'broadcast'],
    [post(NODE, rpc('eth_getTransactionByHash')), 'evmTransactionLookup', 'broadcast'],
    [post(NODE, rpc('ankr_getTransactionsByAddress')), 'evmHistory', 'history'],
    [post(NODE, rpc('ankr_getTokenTransfers')), 'evmHistory', 'history'],
    [get(`${NODE}/api/?module=account&action=txlist&address=0x1`), 'evmHistory', 'history'],
    [get(`${NODE}/api/?module=account&action=tokentx&address=0x1`), 'evmHistory', 'history'],
    [post(NODE, rpc('simulateTransaction')), 'solanaEstimate', 'estimate'],
    [post(NODE, rpc('getFeeForMessage')), 'solanaEstimate', 'estimate'],
    [post(NODE, rpc('sendTransaction')), 'solanaBroadcast', 'broadcast'],
    [post(NODE, rpc('getSignatureStatuses')), 'solanaTransactionLookup', 'broadcast'],
    // The recipient of a NEAR transfer being prepared is asked about at optimistic finality.
    [post(NODE, nearAccount('optimistic')), 'nearEstimate', 'estimate'],
    [post(NODE, nearView('storage_balance_of', 'optimistic')), 'nearEstimate', 'estimate'],
    [post(NODE, rpc('broadcast_tx_async')), 'nearBroadcast', 'broadcast'],
    [post(NODE, rpc('broadcast_tx_commit')), 'nearBroadcast', 'broadcast'],
    [post(NODE, rpc('tx')), 'nearTransactionLookup', 'broadcast'],
    [post(`${NODE}/api/tx`, '0200000001'), 'bitcoinBroadcast', 'broadcast'],
    [post(`${NODE}/tx`, '02000000AB'), 'bitcoinBroadcast', 'broadcast'],
    [get(`${NODE}/api/tx/${'ab'.repeat(32)}/status`), 'bitcoinTransactionLookup', 'broadcast'],
    [get(`${NODE}/api/tx/${'ab'.repeat(32)}/outspend/3`), 'bitcoinTransactionLookup', 'broadcast'],
    [post(NODE, rpc('getSignaturesForAddress')), 'solanaHistory', 'history'],
    [post(NODE, rpc('getTransaction')), 'solanaHistory', 'history'],
    [get(`${NODE}/api/address/bc1qexample/txs`), 'bitcoinHistory', 'history'],
    [get(`${NODE}/address/bc1qexample/txs/mempool`), 'bitcoinHistory', 'history'],
    [
      get(`${NODE}/api/address/bc1qexample/txs/chain/${'ab'.repeat(32)}`),
      'bitcoinHistory',
      'history'
    ],
    [post(`${FASTNEAR}/v0/transfers`, '{"account_id":"a.near"}'), 'nearHistory', 'history'],
    [post(`${RHEA}/crosschain/swap/quote`, '{}'), 'swapQuote', 'estimate'],
    [post(`${ONE_CLICK}/quote`, '{"dry":false}'), 'swapQuote', 'estimate'],
    [post(`${RHEA}/crosschain/swap/swap`, '{}'), 'swapOrder', 'broadcast'],
    [post(`${RHEA}/crosschain/swap/report`, '{}'), 'swapOrder', 'broadcast'],
    [post(`${RHEA}/api/swap/order-submit`, '{}'), 'swapOrder', 'broadcast'],
    // A Confidential account's swap is an intent the wallet prepares, signs and submits.
    [post(`${ONE_CLICK}/generate-intent`, '{}'), 'swapOrder', 'broadcast'],
    [post(`${ONE_CLICK}/submit-intent`, '{}'), 'swapOrder', 'broadcast'],
    [get(`${RHEA}/api/swap/order-status?recordId=1`), 'swapStatus', 'broadcast'],
    [get(`${ONE_CLICK}/status/owner?depositAddress=example`), 'swapStatus', 'broadcast'],
    [post(`${RHEA}/api/1click/status/auth/challenge`, '{}'), 'swapStatus', 'broadcast'],
    [post(`${RHEA}/api/1click/status/auth/verify`, '{}'), 'swapStatus', 'broadcast'],
    // A batch is as sensitive as its most sensitive member.
    [
      post(NODE, rpc('eth_chainId', 'eth_sendRawTransaction', 'eth_getBalance')),
      'evmBroadcast',
      'broadcast'
    ],
    [post(NODE, rpc('getrawtransaction', 'eth_sendRawTransaction')), 'evmBroadcast', 'broadcast'],
    // A chain endpoint URL that imitates the lightwalletd path keeps its JSON-RPC routed.
    [
      post(`${NODE}/${SERVICE}/GetLatestBlock`, rpc('eth_sendRawTransaction')),
      'evmBroadcast',
      'broadcast'
    ]
  ]) {
    const decision = routed(request)
    assert.equal(decision.kind, kind, describe(request))
    assert.equal(decision.group, group, describe(request))
  }
})

test('a request that is not about a transaction is sent directly', () => {
  const cdn = NETWORKS.mainnet.compactBlockCdn.baseUrl
  for (const request of [
    // Wallet sync and balances.
    ...[
      'GetBlockRange',
      'GetTreeState',
      'GetSubtreeRoots',
      'GetLatestBlock',
      'GetLightdInfo',
      'GetAddressUtxos',
      'GetTaddressBalance',
      'FutureMethod'
    ].map(method => grpc(method)),
    get(`${cdn}/manifest.json`),
    ...[
      'eth_chainId',
      'eth_blockNumber',
      'eth_getBalance',
      'eth_getTransactionCount',
      'eth_gasPrice',
      'eth_maxPriorityFeePerGas',
      'eth_feeHistory',
      'eth_getBlockByNumber',
      'eth_getLogs',
      'getblockchaininfo',
      'constructor',
      // Solana and NEAR balances, token holdings and chain reads.
      'getGenesisHash',
      'getLatestBlockhash',
      'getBalance',
      'getTokenAccountsByOwner',
      'getMultipleAccounts',
      'query',
      'block',
      'gas_price',
      'status'
    ].map(method => post(NODE, rpc(method))),
    // NEAR reads of the wallet's own accounts, of a swap's token registrations, and other views.
    post(NODE, nearAccount('final')),
    post(NODE, nearView('storage_balance_of', 'final')),
    post(NODE, nearView('ft_balance_of', 'final')),
    post(NODE, nearView('get_mca_by_wallet', 'optimistic')),
    post(
      NODE,
      nearQuery({
        request_type: 'view_access_key',
        finality: 'optimistic',
        account_id: 'alice.near',
        public_key: 'ed25519:1'
      })
    ),
    post(NODE, nearQuery(['account/bob.near', ''])),
    // A contract read, as opposed to the simulation of a transaction.
    post(NODE, ethCall('latest')),
    post(NODE, JSON.stringify(rpcCall('eth_call', { to: '0x1' }))),
    // Bitcoin address summaries, UTXOs, fees and parent transactions.
    get(`${NODE}/api/address/bc1qexample`),
    get(`${NODE}/api/address/bc1qexample/utxo`),
    post(`${NODE}/api/address/bc1qexample/txs`, '{}'),
    get(`${NODE}/api/fee-estimates`),
    get(`${NODE}/api/blocks/tip/height`),
    get(`${NODE}/api/tx/${'ab'.repeat(32)}/hex`),
    // Only a hex body posted to `/tx` is a Bitcoin broadcast.
    post(`${NODE}/api/tx`, '{"hex":"02"}'),
    post(`${NODE}/api/tx`, 'not hex'),
    get(`${NODE}/api/tx`),
    // NEAR token holdings, and the transfer index read any other way.
    get('https://api.fastnear.com/v1/account/a.near/ft'),
    get(`${FASTNEAR}/v0/transfers`),
    get(`${NODE}/api/?module=account&action=balance&address=0x1`),
    get(`${NODE}/api/?module=contract&action=txlist`),
    // The Confidential account's sign-in and reads, and the services' other reads.
    post(`${ONE_CLICK}/auth/authenticate`, '{}'),
    post(`${ONE_CLICK}/auth/refresh`, '{}'),
    get('https://1click.chaindefuser.com/v0/account/balances'),
    get(`${RHEA}/v3/private/orders?signer_id=0x1`),
    post(`${RHEA}/api/swap/history/auth/challenge`, '{}'),
    get(`${RHEA}/api/swap/confidential-app-fee`),
    get(`${RHEA}/get_chain_prices?chain=near`),
    get(`${RHEA}/api/swap/supported_to_tokens?chain=near`),
    get(`${RHEA}/quote/latest`),
    get('https://api.coingecko.com/api/v3/coins/markets'),
    get('https://rpc.zknoir.com/v1/rpc-endpoints'),
    get('https://unknown.example/anything'),
    post('https://unknown.example/', '{"method":'),
    post('https://unknown.example/', '[]'),
    post('https://unknown.example/', null),
    get('not a url'),
    // Only a gRPC-web call of the lightwalletd service is read as one.
    { url: `${NODE}/SendTransaction`, method: 'POST' },
    { url: `${NODE}/${SERVICE}/SendTransaction/extra`, method: 'POST' },
    get(`${NODE}/${SERVICE}/SendTransaction`),
    post(`${NODE}/${SERVICE}/SendTransaction`, rpc('eth_getBalance'))
  ]) {
    assert.deepEqual(
      classifyNymRequest(request),
      { route: 'direct', reason: 'out-of-scope' },
      describe(request)
    )
  }
})

test('a transaction request the tunnel cannot carry is sent directly', () => {
  for (const [request, reason] of [
    [post('http://node.example/', rpc('eth_sendRawTransaction')), 'not-https'],
    [{ url: `http://node.example/${SERVICE}/SendTransaction`, method: 'POST' }, 'not-https'],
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
    ].map(host => [post(`https://${host}/`, rpc('eth_sendRawTransaction')), 'local-host'])
  ]) {
    assert.deepEqual(classifyNymRequest(request), { route: 'direct', reason }, describe(request))
  }
  for (const host of [
    'localhost.example',
    '10.example.com',
    '172.32.0.1',
    '192.169.1.1',
    '[2001:db8::1]'
  ]) {
    const request = post(`https://${host}/`, rpc('eth_sendRawTransaction'))
    assert.equal(routed(request).kind, 'evmBroadcast', host)
  }
})

test('the router and the Zcash Worker switch a Zcash request by the same group', () => {
  for (const method of [
    'SendTransaction',
    'GetStandardFee',
    'GetTransaction',
    'GetTaddressTxids',
    'GetTaddressTransactions'
  ]) {
    const request = grpc(method)
    const category = nymRouteCategory(new URL(request.url), ALL_ROUTES)
    assert.notEqual(category, null, method)
    const decision = routed(request)
    assert.equal(decision.kind, category, method)
    assert.equal(decision.group, NYM_CATEGORY_GROUPS[category], method)
  }
})

test('every kind belongs to a group the user can switch', () => {
  for (const [kind, group] of Object.entries(NYM_KIND_GROUPS)) {
    assert.ok(NYM_ROUTE_GROUPS.includes(group), kind)
  }
  assert.deepEqual(
    [...new Set(Object.values(NYM_KIND_GROUPS))].sort(),
    [...NYM_ROUTE_GROUPS].sort()
  )
})
