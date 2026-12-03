import test from 'node:test'
import assert from 'node:assert/strict'

import {
  computeNetReceivedZatoshis,
  fetchTransparentReceiveTransactions,
  mapVerboseTransactionToReceive,
  mergeTransactionsWithWasmHistory,
  mergeTransactionsWithTransparentReceives
} from '../../../src/core/wallet/transparent-history.ts'

const account = {
  id: 'account-1',
  name: 'Account 1',
  addresses: {
    shielded: 'u1shielded',
    transparent: 't1wallet'
  },
  derivationIndex: 0,
  birthdayHeight: 0,
  isPinned: false,
  isHidden: false
}

function vout(address, valueZat, n = 0) {
  return { valueZat, n, scriptPubKey: { addresses: [address] } }
}

test('announces indexed transactions and publishes a receipt while another transaction is unresolved', async context => {
  const receiveTxid = 'a'.repeat(64)
  const slowTxid = 'b'.repeat(64)
  const releaseSlow = Promise.withResolvers()
  const announced = Promise.withResolvers()
  const published = Promise.withResolvers()
  let indexCalls = 0
  context.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { method, params } = JSON.parse(init.body)
    if (method === 'getaddresstxids') {
      indexCalls += 1
      return Response.json({ result: [slowTxid, receiveTxid] })
    }
    const [txid] = params
    if (txid === slowTxid) await releaseSlow.promise
    return Response.json({
      result: {
        txid,
        confirmations: 1,
        vin: [],
        vout: [vout(txid === receiveTxid ? 't1wallet' : 't1elsewhere', 100_000)]
      }
    })
  })
  const options = { baseUrl: 'https://progress.example' }
  const first = fetchTransparentReceiveTransactions(account, 'mainnet', {
    ...options,
    onProgress: event => {
      if (event.kind === 'discovered') announced.resolve(event.txids)
    }
  })
  try {
    assert.deepEqual(await announced.promise, [receiveTxid, slowTxid])
    const observed = []
    const second = fetchTransparentReceiveTransactions(account, 'mainnet', {
      ...options,
      onProgress: event => {
        observed.push(event)
        if (event.kind === 'resolved' && event.txid === receiveTxid)
          published.resolve(event.receipt)
      }
    })
    const receipt = await published.promise
    assert.equal(receipt?.amount, '0.001')
    assert.equal(receipt?.status, 'confirming')
    assert.deepEqual(
      observed.map(event => event.kind),
      ['discovered', 'resolved']
    )
    releaseSlow.resolve()
    assert.deepEqual(await second, [receipt])
    assert.equal(observed.at(-1)?.receipt, null)
    assert.equal(indexCalls, 1)
  } finally {
    releaseSlow.resolve()
    await first
  }
})

test('retries an unresolved transaction without treating its partial scan as a fresh cache', async context => {
  const txid = 'c'.repeat(64)
  let indexCalls = 0
  let detailCalls = 0
  context.mock.method(globalThis, 'fetch', async (_url, init) => {
    const request = JSON.parse(init.body)
    if (request.method === 'getaddresstxids') {
      indexCalls += 1
      return Response.json({ result: [txid] })
    }
    detailCalls += 1
    if (detailCalls <= 2) return new Response(null, { status: 503 })
    return Response.json({
      result: { txid, vin: [], vout: [vout('t1wallet', 200_000)], confirmations: 1 }
    })
  })
  const options = { baseUrl: 'https://retry-progress.example' }
  const progress = []
  assert.deepEqual(
    await fetchTransparentReceiveTransactions(account, 'mainnet', {
      ...options,
      onProgress: event => progress.push(event)
    }),
    []
  )
  assert.equal(detailCalls, 2)
  assert.deepEqual(progress.at(-1), { kind: 'resolved', txid, receipt: null })
  const receipts = await fetchTransparentReceiveTransactions(account, 'mainnet', options)
  assert.equal(indexCalls, 2)
  assert.equal(detailCalls, 3)
  assert.equal(receipts[0]?.amount, '0.002')
})

test('maps a confirmed receive into a transaction', () => {
  const tx = {
    txid: 'receive-tx',
    blocktime: 1_700_000_000,
    confirmations: 12,
    vin: [{ txid: 'external-funding', vout: 0 }],
    vout: [vout('t1wallet', 25_000_000)]
  }

  const transaction = mapVerboseTransactionToReceive(tx, new Map(), account, 'mainnet')

  assert.deepEqual(transaction, {
    id: 'rpc_treceive_receive-tx',
    txHash: 'receive-tx',
    status: 'success',
    confirmations: 12,
    requiredConfirmations: 10,
    type: 'receive',
    amount: '0.25',
    to: 't1wallet',
    from: '',
    fromType: 'transparent',
    fee: '0',
    timestamp: 1_700_000_000_000,
    network: 'mainnet'
  })
})

test('marks mempool receive as pending', () => {
  const tx = {
    txid: 'mempool-tx',
    time: 1_700_000_100,
    confirmations: 0,
    vout: [vout('t1wallet', 1000)]
  }

  const transaction = mapVerboseTransactionToReceive(tx, new Map(), account, 'mainnet')

  assert.equal(transaction?.status, 'pending')
  assert.equal(transaction?.amount, '0.00001')
})

test('keeps an externally received transparent output confirming until 10 blocks', () => {
  const tx = {
    txid: 'immature-receive',
    blocktime: 1_700_000_150,
    confirmations: 3,
    vin: [{ txid: 'external-funding', vout: 0 }],
    vout: [vout('t1wallet', 20_000_000)]
  }

  const transaction = mapVerboseTransactionToReceive(tx, new Map(), account, 'mainnet')

  assert.equal(transaction?.status, 'confirming')
  assert.equal(transaction?.confirmations, 3)
  assert.equal(transaction?.requiredConfirmations, 10)
})

test('excludes send-with-change via prevout resolution', () => {
  const fundingTx = {
    txid: 'funding-tx',
    vout: [vout('t1wallet', 63_863_000)]
  }
  const sendTx = {
    txid: 'send-tx',
    blocktime: 1_700_000_200,
    confirmations: 3,
    vin: [{ txid: 'funding-tx', vout: 0 }],
    vout: [vout('t1external', 63_000_000), vout('t1wallet', 828_000, 1)]
  }
  const prevouts = new Map([['funding-tx', fundingTx]])

  assert.equal(computeNetReceivedZatoshis(sendTx, prevouts, 't1wallet'), -63_035_000n)
  assert.equal(mapVerboseTransactionToReceive(sendTx, prevouts, account, 'mainnet'), null)
})

test('treats unknown prevouts as external funding', () => {
  const tx = {
    txid: 'mixed-tx',
    blocktime: 1_700_000_300,
    confirmations: 1,
    vin: [{ txid: 'unknown-external', vout: 2 }],
    vout: [vout('t1wallet', 35_000_000)]
  }

  const transaction = mapVerboseTransactionToReceive(tx, new Map(), account, 'mainnet')

  assert.equal(transaction?.amount, '0.35')
})

test('reconciles two observations of a transparent credit and keeps other credits on that hash', () => {
  const existing = [
    {
      id: 'tx_local',
      txHash: 'local-send',
      status: 'pending',
      type: 'send',
      amount: '0.1',
      to: 'external',
      from: 't1wallet',
      fromType: 'transparent',
      fee: '0',
      timestamp: 1,
      network: 'mainnet'
    },
    {
      id: 'wasm_receive-tx',
      txHash: 'receive-tx',
      status: 'success',
      type: 'receive',
      amount: '0.25',
      to: 't1wallet',
      from: '',
      fromType: 'transparent',
      fee: '0',
      timestamp: 2,
      network: 'mainnet'
    }
  ]

  const separateReceipt = { ...existing[1], id: 'wasm_receive-tx:output:1', amount: '0.01' }
  const merged = mergeTransactionsWithTransparentReceives(
    [...existing, separateReceipt],
    [
      {
        id: 'rpc_treceive_receive-tx',
        txHash: 'receive-tx',
        status: 'success',
        type: 'receive',
        amount: '0.25',
        to: 't1wallet',
        from: '',
        fromType: 'transparent',
        fee: '0',
        timestamp: 3,
        network: 'mainnet'
      },
      {
        id: 'rpc_treceive_new-tx',
        txHash: 'new-tx',
        status: 'success',
        type: 'receive',
        amount: '0.5',
        to: 't1wallet',
        from: '',
        fromType: 'transparent',
        fee: '0',
        timestamp: 4,
        network: 'mainnet'
      }
    ]
  )

  assert.deepEqual(
    merged.map(tx => tx.id),
    ['rpc_treceive_new-tx', 'rpc_treceive_receive-tx', separateReceipt.id, 'tx_local']
  )
  const shieldedReceipt = { ...separateReceipt, id: 'wasm_receive-tx:shield', fromType: 'shielded' }
  const { transactions } = mergeTransactionsWithWasmHistory(
    [...merged, shieldedReceipt],
    [existing[1]],
    []
  )
  assert.ok(transactions.some(tx => tx.id === separateReceipt.id))
  assert.ok(transactions.some(tx => tx.id === shieldedReceipt.id))
  const differentCredit = { ...existing[1], id: 'rpc_treceive_receive-tx', amount: '0.125' }
  assert.equal(mergeTransactionsWithTransparentReceives([existing[1]], [differentCredit]).length, 2)
})
