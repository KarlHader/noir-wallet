import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  ChromeConfidentialFundingStore,
  CONFIDENTIAL_BALANCE_CACHE_TTL_MS
} from '../../../src/background/confidential-funding-store.ts'

function storageArea() {
  const values = new Map()
  return {
    values,
    get: async key =>
      key === null
        ? Object.fromEntries(values)
        : Array.isArray(key)
          ? Object.fromEntries(
              key
                .filter(item => values.has(item))
                .map(item => [item, structuredClone(values.get(item))])
            )
          : values.has(key)
            ? { [key]: structuredClone(values.get(key)) }
            : {},
    set: async entries => {
      for (const [key, value] of Object.entries(entries)) values.set(key, structuredClone(value))
    },
    remove: async key => {
      for (const item of Array.isArray(key) ? key : [key]) values.delete(item)
    }
  }
}

function installWebLocksStub() {
  const previousLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  let lockTail = Promise.resolve()
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_name, operation) => {
        const previous = lockTail
        let release
        lockTail = new Promise(resolve => {
          release = resolve
        })
        await previous
        try {
          return await operation()
        } finally {
          release()
        }
      }
    }
  })
  return () => {
    if (previousLocks === undefined) delete globalThis.navigator.locks
    else Object.defineProperty(globalThis.navigator, 'locks', previousLocks)
  }
}

test('expires Confidential balance caches and treats legacy arrays as stale', async () => {
  let now = 10_000
  const local = storageArea()
  const session = storageArea()
  const previousChrome = globalThis.chrome
  globalThis.chrome = { storage: { local, session } }
  const restoreLocks = installWebLocksStub()
  try {
    const store = new ChromeConfidentialFundingStore(() => now)
    const balances = [{ tokenId: 'nep141:usdc.omft.near', available: '42', source: 'intents' }]
    await store.putBalances('mainnet', 'wallet:one', 'account:one', balances)
    await expect(store.getBalances('mainnet', 'wallet:one', 'account:one')).resolves.toEqual(
      balances
    )
    expect(await store.getBalanceSnapshot('mainnet', 'wallet:one', 'account:one')).toMatchObject({
      known: true,
      fresh: true,
      updatedAt: now
    })

    now += CONFIDENTIAL_BALANCE_CACHE_TTL_MS + 1
    await expect(store.getBalances('mainnet', 'wallet:one', 'account:one')).resolves.toEqual([])
    expect(await store.getBalanceSnapshot('mainnet', 'wallet:one', 'account:one')).toMatchObject({
      known: true,
      fresh: false,
      balances
    })

    await store.putBalances('mainnet', 'wallet:one', 'account:one', [], now)
    await store.putBalances('mainnet', 'wallet:one', 'account:one', balances, now - 1)
    expect(await store.getBalanceSnapshot('mainnet', 'wallet:one', 'account:one')).toMatchObject({
      balances: [],
      updatedAt: now
    })

    const [key] = [...local.values.keys()]
    local.values.set(key, structuredClone(balances))
    await expect(store.getBalances('mainnet', 'wallet:one', 'account:one')).resolves.toEqual([])
    await store.putBalances('mainnet', 'wallet:one', 'account:one', balances)
    await store.putBalances('testnet', 'wallet:one', 'account:one', balances)
    await store.putBalances('mainnet', 'wallet:one', 'account:two', balances)
    await store.deleteBalancesByAccountScope('wallet:one', 'account:one')
    expect(await store.getBalances('mainnet', 'wallet:one', 'account:one')).toEqual([])
    expect(await store.getBalances('testnet', 'wallet:one', 'account:one')).toEqual([])
    expect(await store.getBalances('mainnet', 'wallet:one', 'account:two')).toEqual(balances)
  } finally {
    globalThis.chrome = previousChrome
    restoreLocks()
  }
})

test('persists external Shield deposit quote bindings across a restart', async () => {
  const local = storageArea()
  const session = storageArea()
  const previousChrome = globalThis.chrome
  globalThis.chrome = { storage: { local, session } }
  const restoreLocks = installWebLocksStub()
  try {
    const store = new ChromeConfidentialFundingStore()
    const signerId = '0x1111111111111111111111111111111111111111'
    const refundAddress = '0x2222222222222222222222222222222222222222'
    const depositAddress = '0x3333333333333333333333333333333333333333'
    const source = {
      chainId: 'eip155:1',
      chainName: 'eth',
      assetId: 'eip155:1/slip44:60',
      protocolAssetId: 'nep141:eth.omft.near',
      amountRaw: '1000'
    }
    const record = {
      schemaVersion: 1,
      depositId: 'one',
      transactionId: 'tx:confidential-external:one',
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      source,
      destinationAssetId: source.assetId,
      sourceSymbol: 'ETH',
      sourceDecimals: 18,
      signerId,
      depositAddress,
      depositMemo: ' memo-1 ',
      refundAddress,
      amountRaw: '1000',
      expectedOutputRaw: '990',
      minimumOutputRaw: '980',
      slippageBps: 50,
      expiresAt: 60_000,
      phase: 'awaiting-payment',
      quote: {
        correlationId: 'quote-one',
        quoteRequest: {
          swapType: 'EXACT_INPUT',
          confidentiality: 'basic',
          slippageTolerance: 50,
          originAsset: source.protocolAssetId,
          destinationAsset: source.protocolAssetId,
          amount: '1000',
          refundTo: refundAddress,
          recipient: signerId,
          depositType: 'ORIGIN_CHAIN',
          refundType: 'ORIGIN_CHAIN',
          recipientType: 'CONFIDENTIAL_INTENTS'
        },
        quote: {
          amountIn: '1000',
          amountOut: '990',
          minAmountOut: '980',
          depositAddress,
          depositMemo: ' memo-1 ',
          deadline: new Date(60_000).toISOString()
        }
      },
      createdAt: 1000,
      updatedAt: 1000
    }
    await store.putExternalDeposit(record)
    expect(await new ChromeConfidentialFundingStore().getExternalDeposit('one')).toEqual(record)
    const minimumRecord = {
      ...record,
      amountMode: 'minimum',
      slippageBps: 0,
      quote: {
        ...record.quote,
        quoteRequest: {
          ...record.quote.quoteRequest,
          dry: false,
          swapType: 'FLEX_INPUT',
          slippageTolerance: 0
        },
        quote: { ...record.quote.quote, minAmountIn: '1000' }
      }
    }
    await store.putExternalDeposit(minimumRecord)
    expect(await new ChromeConfidentialFundingStore().getExternalDeposit('one')).toEqual(
      minimumRecord
    )
    await expect(
      store.putExternalDeposit({
        ...minimumRecord,
        quote: {
          ...minimumRecord.quote,
          quote: { ...minimumRecord.quote.quote, minAmountIn: '1001' }
        }
      })
    ).rejects.toThrow('Stored external Shield deposit is invalid')
    await store.putExternalDeposit(record)
    const partial = { ...record, fundingObservedAt: 2_000, providerStatus: 'EXPIRED' }
    const originalSet = local.set
    let releaseWrite
    let writeStarted
    const writeStartedPromise = new Promise(resolve => {
      writeStarted = resolve
    })
    const writeGate = new Promise(resolve => {
      releaseWrite = resolve
    })
    local.set = async entries => {
      if (
        Object.keys(entries).some(storageKey =>
          storageKey.startsWith('confidential_external_deposit:')
        )
      ) {
        writeStarted()
        await writeGate
      }
      return originalSet(entries)
    }
    const pendingWrite = store.putExternalDeposit(partial)
    await writeStartedPromise
    const pendingClear = store.clearAllWalletData()
    releaseWrite()
    await Promise.all([pendingWrite, pendingClear])
    expect(await store.listExternalDeposits()).toEqual([])
    local.set = originalSet
    await store.putExternalDeposit(partial)
    expect(await new ChromeConfidentialFundingStore().getExternalDeposit('one')).toEqual(partial)
    const key = [...local.values.keys()].find(value =>
      value.startsWith('confidential_external_deposit:')
    )
    for (const changed of [
      {
        quote: {
          ...record.quote,
          quoteRequest: { ...record.quote.quoteRequest, refundTo: signerId }
        }
      },
      { slippageBps: 100 },
      { expiresAt: 90_000 },
      { fundingObservedAt: -1 },
      { destinationAssetId: 'eip155:1/slip44:1' }
    ]) {
      local.values.set(key, { ...record, ...changed })
      await expect(store.getExternalDeposit('one')).rejects.toThrow(
        'Stored external Shield deposit is invalid'
      )
      expect(await store.listExternalDeposits()).toEqual([])
    }
    await store.putExternalDeposit(record)
    await store.deleteExternalDepositsByAccountScope('wallet:one', 'account:one')
    expect(await store.listExternalDeposits()).toEqual([])
    await store.putExternalDeposit(record)
    const auth = {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 60_000,
      refreshExpiresAt: 120_000
    }
    await store.putSession('mainnet', 'wallet:one', 'account:one', auth)
    await store.putSession('testnet', 'wallet:one', 'account:one', auth)
    await store.putSession('mainnet', 'wallet:one', 'account:two', auth)
    await store.deleteSessionsByAccountScope('wallet:one', 'account:one')
    expect(await store.getSession('mainnet', 'wallet:one', 'account:one')).toBeNull()
    expect(await store.getSession('testnet', 'wallet:one', 'account:one')).toBeNull()
    expect(await store.getSession('mainnet', 'wallet:one', 'account:two')).toEqual(auth)
    await store.putSession('mainnet', 'wallet:one', 'account:one', auth)
    await store.putBalances('mainnet', 'wallet:one', 'account:one', [
      { tokenId: 'nep141:usdc.omft.near', available: '42', source: 'intents' }
    ])
    const plan = {
      schemaVersion: 1,
      planId: 'plan-one',
      transactionId: 'tx:confidential:plan-one',
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      phase: 'prepared',
      operation: 'withdraw',
      sourceDomain: 'shield',
      destinationDomain: 'private',
      source: { ...source, address: signerId },
      destination: { ...source, address: signerId },
      signerId,
      addressIndex: 0,
      slippageBps: 50,
      requiresDeposit: false,
      confidentialBaselineRaw: '1000',
      expectedOutputRaw: '990',
      minimumOutputRaw: '980',
      approvalFingerprint: 'a'.repeat(64),
      approvalExpiresAt: 60_000,
      splitSourceAmounts: ['1000'],
      withdraws: [
        {
          sequence: 0,
          sourceAmountRaw: '1000',
          amountRaw: '990',
          depositAddress: 'deposit.near',
          destinationAddress: signerId,
          destinationChain: 'eth',
          token: source.protocolAssetId,
          deadline: 60_000,
          status: 'PENDING'
        }
      ],
      createdAt: 1000,
      updatedAt: 1000
    }
    await store.putPlan(plan)
    expect(await store.listPlans()).toEqual([plan])
    await local.set({ wallet_deleted_ids: ['wallet:one'] })
    await expect(store.putExternalDeposit(record)).rejects.toThrow(
      'Wallet Account metadata is unavailable'
    )
    await expect(store.putBalances('mainnet', 'wallet:one', 'account:one', [])).rejects.toThrow(
      'Wallet Account metadata is unavailable'
    )
    await expect(store.putPlan(plan)).rejects.toThrow('Wallet Account metadata is unavailable')
    await expect(store.putSession('mainnet', 'wallet:one', 'account:one', auth)).rejects.toThrow(
      'Wallet Account metadata is unavailable'
    )
    let lateWriteRan = false
    await expect(
      store.withExternalDepositScope(record, async () => {
        lateWriteRan = true
      })
    ).rejects.toThrow('Wallet Account metadata is unavailable')
    expect(lateWriteRan).toBe(false)
    await local.set({
      wallet_deleted_ids: [],
      wallet_deleted_account_keys: ['mainnet_wallet:one_account:one']
    })
    await expect(store.putExternalDeposit(record)).rejects.toThrow(
      'Wallet Account metadata is unavailable'
    )
    await store.clearAllWalletData()
    expect(await store.listExternalDeposits()).toEqual([])
    expect(await store.listPlans()).toEqual([])
    expect(await store.getBalances('mainnet', 'wallet:one', 'account:one')).toEqual([])
    expect(await store.getSession('mainnet', 'wallet:one', 'account:one')).toBeNull()
  } finally {
    globalThis.chrome = previousChrome
    restoreLocks()
  }
})

test('persists a NEAR external Shield deposit signed by an implicit account', async () => {
  const local = storageArea()
  const session = storageArea()
  const previousChrome = globalThis.chrome
  globalThis.chrome = { storage: { local, session } }
  const restoreLocks = installWebLocksStub()
  try {
    const store = new ChromeConfidentialFundingStore()
    const signerId = '90b10ce55cb9e2661d50ffcaf6345473401155f9fb5bda4394dd00f712084f9b'
    const refundAddress = '0xa1bf5fd8413d771e62f325d22a49a930c92fdb9b'
    const depositAddress = '55d86651d6da008ae2b8f52507fb9aa045eea5819068df402455fd8da0a3b891'
    const deadline = '2026-12-10T11:34:22.905Z'
    const source = {
      chainId: 'near:mainnet',
      chainName: 'NEAR',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near',
      amountRaw: '1100000000000000000000000'
    }
    const record = {
      schemaVersion: 1,
      depositId: 'near-one',
      transactionId: 'tx:confidential-external:near-one',
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      source,
      destinationAssetId: source.assetId,
      sourceSymbol: 'wNEAR',
      sourceDecimals: 24,
      signerId,
      depositAddress,
      refundAddress,
      amountRaw: source.amountRaw,
      amountMode: 'minimum',
      expectedOutputRaw: '1099780000000000000000000',
      minimumOutputRaw: '1088782200000000000000000',
      slippageBps: 100,
      expiresAt: Date.parse(deadline),
      phase: 'awaiting-payment',
      quote: {
        correlationId: 'near-quote',
        quoteRequest: {
          swapType: 'FLEX_INPUT',
          dry: false,
          confidentiality: 'basic',
          slippageTolerance: 100,
          originAsset: source.protocolAssetId,
          destinationAsset: source.protocolAssetId,
          amount: source.amountRaw,
          refundTo: refundAddress,
          recipient: signerId,
          depositType: 'ORIGIN_CHAIN',
          refundType: 'ORIGIN_CHAIN',
          recipientType: 'CONFIDENTIAL_INTENTS'
        },
        quote: {
          amountIn: source.amountRaw,
          minAmountIn: '1089000000000000000000000',
          amountOut: '1099780000000000000000000',
          minAmountOut: '1088782200000000000000000',
          depositAddress,
          deadline
        }
      },
      createdAt: 1_000,
      updatedAt: 1_000
    }
    await store.putExternalDeposit(record)
    expect(await new ChromeConfidentialFundingStore().getExternalDeposit('near-one')).toEqual(
      record
    )
    const checksumSigner = '0xA1BF5FD8413D771E62F325D22A49A930C92FDB9B'
    const checksumRecord = {
      ...record,
      depositId: 'checksum-one',
      transactionId: 'tx:confidential-external:checksum-one',
      signerId: checksumSigner,
      quote: {
        ...record.quote,
        quoteRequest: { ...record.quote.quoteRequest, recipient: checksumSigner }
      }
    }
    await store.putExternalDeposit(checksumRecord)
    expect(await store.getExternalDeposit('checksum-one')).toEqual(checksumRecord)
    await expect(
      store.putExternalDeposit({
        ...record,
        signerId: 'Not-A-Signer',
        quote: {
          ...record.quote,
          quoteRequest: { ...record.quote.quoteRequest, recipient: 'Not-A-Signer' }
        }
      })
    ).rejects.toThrow('Stored external Shield deposit is invalid')
  } finally {
    globalThis.chrome = previousChrome
    restoreLocks()
  }
})

test('persists a confidential account transfer and rejects a same-chain transfer to the connected account', async () => {
  const local = storageArea()
  const session = storageArea()
  const previousChrome = globalThis.chrome
  globalThis.chrome = { storage: { local, session } }
  const restoreLocks = installWebLocksStub()
  try {
    const store = new ChromeConfidentialFundingStore()
    const signerId = '0x1111111111111111111111111111111111111111'
    const recipient = '0x2222222222222222222222222222222222222222'
    const source = {
      chainId: 'eip155:1',
      chainName: 'eth',
      assetId: 'eip155:1/slip44:60',
      protocolAssetId: 'nep141:eth.omft.near',
      amountRaw: '1000',
      address: signerId
    }
    const deadline = new Date(60_000).toISOString()
    const plan = {
      schemaVersion: 1,
      planId: 'plan-transfer',
      transactionId: 'tx:confidential:plan-transfer',
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      phase: 'prepared',
      operation: 'confidential-transfer',
      sourceDomain: 'shield',
      destinationDomain: 'shield',
      source,
      destination: {
        chainId: 'eip155:56',
        chainName: 'bsc',
        assetId: 'eip155:56/slip44:714',
        protocolAssetId: 'nep141:bnb.omft.near',
        amountRaw: '1000',
        address: recipient
      },
      signerId,
      addressIndex: 0,
      slippageBps: 50,
      requiresDeposit: false,
      confidentialBaselineRaw: '1000',
      expectedOutputRaw: '990',
      minimumOutputRaw: '980',
      approvalFingerprint: 'b'.repeat(64),
      approvalExpiresAt: 60_000,
      splitSourceAmounts: ['1000'],
      swapQuote: {
        correlationId: 'quote-transfer',
        quoteRequest: {
          dry: false,
          swapType: 'EXACT_INPUT',
          confidentiality: 'basic',
          originAsset: source.protocolAssetId,
          destinationAsset: 'nep141:bnb.omft.near',
          amount: '1000',
          refundTo: signerId,
          recipient,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'CONFIDENTIAL_INTENTS',
          slippageTolerance: 50
        },
        quote: {
          amountIn: '1000',
          amountOut: '990',
          minAmountOut: '980',
          depositAddress: 'deposit.near',
          deadline
        }
      },
      withdraws: [
        {
          sequence: 0,
          sourceAmountRaw: '1000',
          amountRaw: '990',
          depositAddress: 'deposit.near',
          destinationAddress: recipient,
          destinationChain: 'eth',
          token: source.protocolAssetId,
          deadline: 60_000,
          status: 'PREPARED'
        }
      ],
      createdAt: 1000,
      updatedAt: 1000
    }
    await store.putPlan(plan)
    expect(await store.listPlans()).toEqual([plan])
    const crossChainSelf = {
      ...plan,
      planId: 'plan-self-cross-chain',
      transactionId: 'tx:confidential:plan-self-cross-chain',
      destination: { ...plan.destination, address: signerId },
      swapQuote: {
        ...plan.swapQuote,
        quoteRequest: { ...plan.swapQuote.quoteRequest, recipient: signerId }
      },
      withdraws: [{ ...plan.withdraws[0], destinationAddress: signerId }]
    }
    await store.putPlan(crossChainSelf)
    expect(await store.getPlan(crossChainSelf.planId)).toEqual(crossChainSelf)
    await expect(
      store.putPlan({
        ...plan,
        planId: 'plan-self',
        transactionId: 'tx:confidential:plan-self',
        destination: { ...source, address: signerId },
        swapQuote: {
          ...plan.swapQuote,
          quoteRequest: {
            ...plan.swapQuote.quoteRequest,
            recipient: signerId,
            destinationAsset: source.protocolAssetId
          }
        },
        withdraws: [
          {
            ...plan.withdraws[0],
            destinationAddress: signerId,
            token: source.protocolAssetId
          }
        ]
      })
    ).rejects.toThrow('Stored confidential funding plan bindings are invalid')
  } finally {
    globalThis.chrome = previousChrome
    restoreLocks()
  }
})

test('Shield site grants stay bound to one origin, network, and account', async () => {
  const local = storageArea()
  const session = storageArea()
  const previousChrome = globalThis.chrome
  globalThis.chrome = { storage: { local, session } }
  const restoreLocks = installWebLocksStub()
  try {
    const store = new ChromeConfidentialFundingStore()
    const auth = {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 60_000,
      refreshExpiresAt: 120_000
    }
    const shop = {
      origin: 'https://shop.example',
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one'
    }
    const other = { ...shop, origin: 'https://other.example' }
    await store.putSession('mainnet', 'wallet:one', 'account:one', auth)
    await store.putShieldSiteGrant(shop)
    await store.putShieldSiteGrant(other)
    expect(
      await store.hasShieldSiteGrant(shop.origin, 'mainnet', 'wallet:one', 'account:one')
    ).toBe(true)
    await store.deleteShieldSiteGrant(shop.origin, 'mainnet', 'wallet:one', 'account:one')
    expect(
      await store.hasShieldSiteGrant(shop.origin, 'mainnet', 'wallet:one', 'account:one')
    ).toBe(false)
    expect(
      await store.hasShieldSiteGrant(other.origin, 'mainnet', 'wallet:one', 'account:one')
    ).toBe(true)
    expect(await store.getSession('mainnet', 'wallet:one', 'account:one')).toEqual(auth)
    await store.deleteShieldSiteGrantsByAccountScope('wallet:one', 'account:one')
    expect(
      await store.hasShieldSiteGrant(other.origin, 'mainnet', 'wallet:one', 'account:one')
    ).toBe(false)
    expect(await store.getSession('mainnet', 'wallet:one', 'account:one')).toEqual(auth)

    const secondAccount = { ...shop, accountId: 'account:two' }
    await store.putShieldSiteGrant(shop)
    await store.putShieldSiteGrant(secondAccount)
    await store.putShieldSiteGrant(other)
    await store.deleteShieldSiteGrantsByOrigin(shop.origin)
    expect(
      await store.hasShieldSiteGrant(shop.origin, 'mainnet', 'wallet:one', 'account:one')
    ).toBe(false)
    expect(
      await store.hasShieldSiteGrant(shop.origin, 'mainnet', 'wallet:one', 'account:two')
    ).toBe(false)
    expect(
      await store.hasShieldSiteGrant(other.origin, 'mainnet', 'wallet:one', 'account:one')
    ).toBe(true)
  } finally {
    globalThis.chrome = previousChrome
    restoreLocks()
  }
})
