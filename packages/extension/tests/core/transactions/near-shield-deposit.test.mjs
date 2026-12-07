import { test } from 'node:test'
import { expect } from '@playwright/test'
import { ConfidentialFundingApi } from '../../../src/services/confidential/confidential-funding-api.ts'
import { ConfidentialFundingApiError } from '../../../src/services/confidential/confidential-funding-api.ts'
import { ConfidentialFundingCoordinator } from '../../../src/background/confidential-funding-coordinator.ts'
import {
  createNearShieldDeposit,
  createNearShieldDepositSigning
} from '../../../src/background/confidential-funding.ts'
import { NearConfidentialDepositAdapter } from '../../../src/background/confidential-funding-adapters.ts'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '../../../src/core/chains/registry/index.ts'
import { getEvmNetworkConfig, getEvmNetworkConfigs } from '../../../src/config/networks.ts'
import { confidentialPrivateTokenId } from '../../../src/core/services/confidential-funding/confidential-funding-portfolio.ts'
import { InMemoryTransactionRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts'

const apiConfig = {
  oneClickApiUrl: 'https://example.test/1click',
  oneClickDirectApiUrl: 'https://direct.example.test/v0',
  rheaSwapApiUrl: 'https://example.test'
}
const checksummedRecipient = '0x52908400098527886E0F7030069857D2E4169EE7'
const lowercaseRecipient = checksummedRecipient.toLowerCase()
const nearAccount = 'a'.repeat(64)
const scope = { keyDomainId: 'wallet:one', accountId: 'account:one' }

function quoteBody(request) {
  return {
    correlationId: 'near-quote',
    quoteRequest: request,
    quote: {
      amountIn: request.amount,
      amountOut: request.amount,
      minAmountOut: request.amount,
      depositAddress: nearAccount,
      deadline: request.deadline
    }
  }
}

test('NEAR Shield quotes lowercase a confidential EVM recipient and omit order chain id', async () => {
  const originalFetch = globalThis.fetch
  const bodies = []
  const statusUrls = []
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    if (href.includes('/api/swap/confidential-app-fee')) {
      return new Response(
        JSON.stringify({
          appId: 'test-app',
          confidentialAppFeeBps: 0,
          confidentialPlatformFeeBps: 0
        }),
        { status: 200 }
      )
    }
    if (href.includes('/api/swap/order-status')) {
      statusUrls.push(href)
      return new Response(JSON.stringify({ status: 'PENDING_DEPOSIT' }), { status: 200 })
    }
    const request = JSON.parse(init.body)
    bodies.push(request)
    return new Response(JSON.stringify(quoteBody(request)), { status: 200 })
  }
  try {
    const api = new ConfidentialFundingApi(apiConfig, 'https://near.example.test', 'test-token')
    await api.quote({
      referral: 'noir_receive',
      originAsset: 'nep141:wrap.near',
      destinationAsset: 'nep141:wrap.near',
      amountRaw: '1000',
      signerId: lowercaseRecipient,
      refundTo: checksummedRecipient,
      recipient: checksummedRecipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: 50,
      dry: false
    })
    expect(bodies).toHaveLength(2)
    for (const body of bodies) {
      expect(body.recipient).toBe(lowercaseRecipient)
      expect(body.refundTo).toBe(lowercaseRecipient)
      expect(body.recipient).not.toBe(checksummedRecipient)
      expect(body.originAsset).toBe('nep141:wrap.near')
      expect(body.destinationAsset).toBe('nep141:wrap.near')
      expect(body.depositType).toBe('ORIGIN_CHAIN')
      expect(body.refundType).toBe('ORIGIN_CHAIN')
      expect(body.recipientType).toBe('CONFIDENTIAL_INTENTS')
      expect(body.depositMode).toBe('SIMPLE')
      expect(body.confidentiality).toBe('basic')
      expect(body.memo).toBeUndefined()
      expect(JSON.stringify(body)).not.toContain(checksummedRecipient)
    }

    const evmStart = bodies.length
    await api.quote({
      referral: 'noir_receive',
      originAsset: 'nep141:eth.omft.near',
      destinationAsset: 'nep141:eth.omft.near',
      amountRaw: '1000',
      signerId: checksummedRecipient,
      refundTo: checksummedRecipient,
      recipient: checksummedRecipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: 50,
      dry: false
    })
    expect(bodies[evmStart].recipient).toBe(checksummedRecipient)
    expect(bodies[evmStart].depositMode).toBeUndefined()

    const withdrawStart = bodies.length
    await api.quote({
      referral: 'noir_send',
      originAsset: 'nep141:wrap.near',
      destinationAsset: 'nep141:wrap.near',
      amountRaw: '1000',
      signerId: lowercaseRecipient,
      recipient: nearAccount,
      depositType: 'CONFIDENTIAL_INTENTS',
      refundType: 'CONFIDENTIAL_INTENTS',
      recipientType: 'DESTINATION_CHAIN',
      slippageBps: 50,
      dry: false
    })
    const withdraw = bodies[withdrawStart]
    expect(withdraw.refundTo).toBe(nearAccount)
    expect(withdraw.recipient).toBe(nearAccount)
    expect(withdraw.memo).toBeUndefined()
    expect(withdraw.depositMode).toBe('SIMPLE')

    for (const chainId of ['1', '900001', 'near', 'near:mainnet']) {
      await api.getStatus(nearAccount, chainId)
    }
    expect(statusUrls).toHaveLength(4)
    for (const href of statusUrls) {
      const query = new URL(href).searchParams
      expect(query.get('router')).toBe('nearintents')
      expect(query.get('orderId')).toBe(nearAccount)
    }
    expect(new URL(statusUrls[0]).searchParams.get('chainId')).toBe('1')
    for (const href of statusUrls.slice(1)) {
      expect(new URL(href).searchParams.has('chainId')).toBe(false)
      expect(href).not.toContain('chainId')
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a NEAR Shield quote with a memo is rejected before use', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body)
    return new Response(
      JSON.stringify({
        ...quoteBody(request),
        quote: { ...quoteBody(request).quote, ...(request.dry ? {} : { depositMemo: 'memo' }) }
      }),
      { status: 200 }
    )
  }
  try {
    const api = new ConfidentialFundingApi(apiConfig, 'https://near.example.test', 'test-token')
    await expect(
      api.quote({
        referral: 'noir_receive',
        originAsset: 'nep141:wrap.near',
        destinationAsset: 'nep141:wrap.near',
        amountRaw: '1000',
        signerId: lowercaseRecipient,
        refundTo: nearAccount,
        recipient: lowercaseRecipient,
        depositType: 'ORIGIN_CHAIN',
        refundType: 'ORIGIN_CHAIN',
        recipientType: 'CONFIDENTIAL_INTENTS',
        slippageBps: 50,
        dry: false
      })
    ).rejects.toThrow('NEAR Shield quote must not include a memo')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('NEAR Shield deposit preparation requires a 64-hex deposit address', async () => {
  const prepared = []
  const account = {
    accountIndex: 0,
    mainAccountId: nearAccount,
    publicKey: 'ed25519:11111111111111111111111111111111',
    peaAccountId: 'b'.repeat(64)
  }
  const adapter = new NearConfidentialDepositAdapter(
    { resolve: async () => account },
    {
      prepare: async () => ({
        commandId: 'command-one',
        payloadFingerprint: 'c'.repeat(64),
        expiresAt: 10_000
      }),
      confirm: async () => {
        throw new Error('confirm was not expected')
      },
      cancel: async () => {}
    },
    {},
    async input => {
      prepared.push(input)
      return {
        kind: 'intents-deposit',
        recipientId: input.depositAddress,
        signerId: input.signerId,
        amountRaw: input.amountRaw,
        tokenContractId: 'wrap.near',
        memo: input.memo
      }
    }
  )
  const identity = { address: lowercaseRecipient }
  const base = {
    identity,
    chainId: 'near:mainnet',
    assetId: 'near:mainnet/slip44:397',
    amountRaw: '1',
    sourceDomain: 'public'
  }
  for (const recipient of [
    'deposit.near',
    'A'.repeat(64),
    `0x${'ab'.repeat(20)}`,
    'a'.repeat(63)
  ]) {
    await expect(adapter.prepareDeposit({ ...base, recipient })).rejects.toThrow(
      'NEAR Shield deposit address is invalid'
    )
  }
  expect(prepared).toEqual([])
  await adapter.prepareDeposit({ ...base, recipient: nearAccount })
  expect(prepared).toHaveLength(1)
  expect(prepared[0].depositAddress).toBe(nearAccount)
  expect(prepared[0].signerId).toBe(nearAccount)
  expect(prepared[0].chainId).toBe('near:mainnet')
  expect(prepared[0].wrapShortfall).toBe(true)
  expect(Object.hasOwn(prepared[0], 'memo')).toBe(false)
  await expect(
    adapter.prepareDeposit({ ...base, chainId: 'near:testnet', recipient: nearAccount })
  ).rejects.toThrow('NEAR mainnet')
  expect(prepared).toHaveLength(1)
  await adapter.prepareDeposit({
    ...base,
    assetId: 'near:mainnet/nep141:wrap.near',
    recipient: nearAccount
  })
  expect(prepared).toHaveLength(2)
  expect(prepared[1].amountRaw).toBe('1')
  expect(prepared[1].wrapShortfall).toBe(false)
})

test('NEAR Shield USDT deposit transfers the token contract instead of wrap.near', async () => {
  const intents = []
  const fungible = []
  const usdtAssetId = 'near:mainnet/nep141:usdt.tether-token.near'
  const account = {
    accountIndex: 0,
    mainAccountId: nearAccount,
    publicKey: 'ed25519:11111111111111111111111111111111',
    peaAccountId: 'b'.repeat(64)
  }
  const signing = {
    prepare: async () => ({
      commandId: 'command-one',
      payloadFingerprint: 'c'.repeat(64),
      expiresAt: 10_000
    }),
    confirm: async () => {
      throw new Error('confirm was not expected')
    },
    cancel: async () => {}
  }
  const adapter = new NearConfidentialDepositAdapter(
    { resolve: async () => account },
    signing,
    {},
    async input => {
      intents.push(input)
      throw new Error('USDT deposit must not wrap NEAR')
    },
    async input => {
      fungible.push(input)
      return {
        kind: 'confidential-ft-deposit',
        recipientId: input.depositAddress,
        amountRaw: input.amountRaw,
        assetId: input.assetId,
        tokenContractId: 'usdt.tether-token.near',
        transaction: {
          receiverId: 'usdt.tether-token.near',
          actions: [{ type: 'functionCall', methodName: 'ft_transfer' }]
        }
      }
    }
  )
  const identity = { address: lowercaseRecipient }
  await adapter.prepareDeposit({
    identity,
    chainId: 'near:mainnet',
    assetId: usdtAssetId,
    amountRaw: '100000',
    recipient: nearAccount,
    sourceDomain: 'public'
  })
  expect(intents).toEqual([])
  expect(fungible).toHaveLength(1)
  expect(fungible[0]).toMatchObject({
    assetId: usdtAssetId,
    depositAddress: nearAccount,
    amountRaw: '100000',
    signerId: nearAccount
  })
  const rejected = new NearConfidentialDepositAdapter(
    { resolve: async () => account },
    signing,
    {},
    async () => {
      throw new Error('USDT deposit must not wrap NEAR')
    },
    async input => ({
      kind: 'confidential-ft-deposit',
      recipientId: input.depositAddress,
      amountRaw: input.amountRaw,
      assetId: input.assetId,
      tokenContractId: 'usdt.tether-token.near',
      transaction: {
        receiverId: 'usdt.tether-token.near',
        actions: [
          { type: 'functionCall', methodName: 'near_deposit' },
          { type: 'functionCall', methodName: 'ft_transfer' }
        ]
      }
    })
  )
  await expect(
    rejected.prepareDeposit({
      identity,
      chainId: 'near:mainnet',
      assetId: usdtAssetId,
      amountRaw: '100000',
      recipient: nearAccount,
      sourceDomain: 'public'
    })
  ).rejects.toThrow('NEAR Shield deposit does not match its quote')
})

test('a failed NEAR Shield quote does not prepare a transfer', async () => {
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const state = { prepared: 0, broadcasts: 0, quotes: [] }
  const now = 1_000_000
  const serviceError = new ConfidentialFundingApiError('recipient is not valid', 400, false)
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async getBalances() {
        return []
      },
      async quote(input) {
        state.quotes.push(input)
        throw serviceError
      }
    },
    store: {
      async listPlans() {
        return []
      },
      async getSession() {
        return {
          accessToken: 'session-token',
          refreshToken: 'refresh-token',
          expiresAt: now + 1_000_000,
          refreshExpiresAt: now + 2_000_000
        }
      },
      async putBalances() {}
    },
    signer: {
      async resolveIdentity() {
        return {
          address: checksummedRecipient,
          peaAddress: '0x2222222222222222222222222222222222222222',
          addressIndex: 0,
          context: { chainAccount: { scope: { ...scope, chainId: 'eip155:1' } } }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: null
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          state.prepared += 1
          throw new Error('public NEAR transfer')
        },
        async confirmDeposit() {
          throw new Error('public NEAR transfer')
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction() {
        state.broadcasts += 1
        throw new Error('public NEAR transfer')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  await expect(
    coordinator.prepare({
      network: 'mainnet',
      ...scope,
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      source: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near',
        amountRaw: '1000'
      },
      destination: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near'
      },
      slippageBps: 50
    })
  ).rejects.toThrow('recipient is not valid')
  expect(state.prepared).toBe(0)
  expect(state.broadcasts).toBe(0)
  expect(state.quotes).toHaveLength(1)
  expect(state.quotes[0].recipient).toBe(lowercaseRecipient)
  expect(state.quotes[0].recipient).not.toBe(checksummedRecipient)
  expect(state.quotes[0].refundTo).toBe(nearAccount)
  expect(state.quotes[0].originAsset).toBe('nep141:wrap.near')
  expect(state.quotes[0].destinationAsset).toBe('nep141:wrap.near')
  expect(JSON.stringify(state.quotes[0])).not.toContain(`"recipient":"${checksummedRecipient}"`)
})

test('NEAR Incognito cluster preview uses the Shield confidential principal', async () => {
  const peaAccount = 'b'.repeat(64)
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const state = {
    quotes: [],
    plans: 0,
    identityChains: [],
    walletSource: { kind: 'software' },
    prepared: 0,
    feeCalls: []
  }
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async quote(input) {
        state.quotes.push(input)
        const deadline = new Date(now + 60_000).toISOString()
        return {
          correlationId: 'near-cluster',
          quoteRequest: {
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: input.originAsset,
            destinationAsset: input.destinationAsset,
            amount: input.amountRaw,
            refundTo: input.refundTo ?? input.signerId,
            depositType: input.depositType,
            refundType: input.refundType,
            recipient: input.recipient,
            recipientType: input.recipientType,
            slippageTolerance: input.slippageBps,
            deadline,
            dry: input.dry
          },
          quote: {
            amountIn: input.amountRaw,
            amountOut: input.amountRaw,
            minAmountOut: input.amountRaw,
            depositAddress: nearAccount,
            deadline
          }
        }
      }
    },
    store: {
      async getSession() {
        return null
      },
      async putPlan() {
        state.plans += 1
      },
      async listPlans() {
        return []
      }
    },
    signer: {
      async resolveIdentity(chainId) {
        state.identityChains.push(chainId)
        const evm = String(chainId).startsWith('eip155:')
        return {
          kind: evm ? 'evm' : 'near',
          address: evm ? lowercaseRecipient : nearAccount,
          peaAddress: evm ? lowercaseRecipient : peaAccount,
          addressIndex: 0,
          context: { chainAccount: { scope: { ...scope, chainId } } }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: peaAccount,
          walletSource: state.walletSource
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          state.prepared += 1
          throw new Error('cluster preview must not prepare a deposit')
        },
        async estimateNetworkFee(input) {
          state.feeCalls.push(input)
          return '2100000000000000000000'
        },
        async confirmDeposit() {
          throw new Error('cluster preview must not confirm a deposit')
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction() {
        throw new Error('cluster preview must not broadcast')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  const route = {
    network: 'mainnet',
    ...scope,
    operation: 'cluster',
    sourceDomain: 'public',
    destinationDomain: 'private',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near',
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near'
    },
    slippageBps: 50
  }
  try {
    await expect(
      coordinator.preview({
        ...route,
        destination: {
          ...route.destination,
          chainId: 'eip155:1',
          assetId: 'eip155:1/slip44:60'
        }
      })
    ).rejects.toThrow('Confidential funding requires an EVM signing chain')
    expect(state.quotes).toEqual([])

    const preview = await coordinator.preview(route)
    expect(preview).toEqual({
      amountOutRaw: '1000',
      minimumOutputRaw: '1000',
      expiresAt: now + 60_000
    })
    expect(state.quotes).toHaveLength(4)
    expect(state.quotes.every(quote => quote.dry === true)).toBe(true)
    expect(state.quotes.slice(1)).toHaveLength(3)
    expect(state.quotes.slice(1).reduce((sum, quote) => sum + BigInt(quote.amountRaw), 0n)).toBe(
      1000n
    )
    expect(state.quotes[0]).toMatchObject({
      originAsset: 'nep141:wrap.near',
      destinationAsset: 'nep141:wrap.near',
      amountRaw: '1000',
      signerId: lowercaseRecipient,
      refundTo: nearAccount,
      recipient: lowercaseRecipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS'
    })
    expect(state.quotes.slice(1).every(quote => quote.signerId === lowercaseRecipient)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.recipient === peaAccount)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.depositType === 'CONFIDENTIAL_INTENTS')).toBe(
      true
    )
    expect(state.identityChains).toContain('near:mainnet')
    expect(state.identityChains).toContain('eip155:1')
    expect(state.plans).toBe(0)

    state.walletSource = { kind: 'private-key', chainFamily: 'near', accountIndex: 0 }
    state.quotes.length = 0
    state.identityChains.length = 0
    await coordinator.preview({
      ...route,
      source: { ...route.source, amountRaw: '1001' }
    })
    expect(state.identityChains.every(chainId => chainId === 'near:mainnet')).toBe(true)
    expect(state.identityChains).not.toContain('eip155:1')
    expect(state.quotes[0]).toMatchObject({
      signerId: nearAccount,
      refundTo: nearAccount,
      recipient: nearAccount,
      recipientType: 'CONFIDENTIAL_INTENTS'
    })
    expect(state.quotes.slice(1).every(quote => quote.signerId === nearAccount)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.recipient === peaAccount)).toBe(true)

    state.quotes.length = 0
    await expect(coordinator.preview(route, true)).resolves.toEqual({
      raw: '2100000000000000000000',
      symbol: 'NEAR',
      decimals: 24
    })
    expect(state.prepared).toBe(0)
    expect(state.plans).toBe(0)
    expect(state.feeCalls).toEqual([
      expect.objectContaining({
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        recipient: nearAccount,
        amountRaw: '1000',
        sourceDomain: 'public'
      })
    ])
    expect(state.quotes.some(quote => quote.dry === false)).toBe(true)
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('NEAR Incognito cluster preview accepts wNEAR and rejects a wNEAR shield deposit', async () => {
  const wrappedAssetId = 'near:mainnet/nep141:wrap.near'
  const protocolAssetId = 'nep141:wrap.near'
  const peaAccount = 'b'.repeat(64)
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const state = { quotes: [] }
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async quote(input) {
        state.quotes.push(input)
        const deadline = new Date(now + 60_000).toISOString()
        return {
          correlationId: 'wnear-cluster',
          quoteRequest: {
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: input.originAsset,
            destinationAsset: input.destinationAsset,
            amount: input.amountRaw,
            refundTo: input.refundTo ?? input.signerId,
            depositType: input.depositType,
            refundType: input.refundType,
            recipient: input.recipient,
            recipientType: input.recipientType,
            slippageTolerance: input.slippageBps,
            deadline,
            dry: input.dry
          },
          quote: {
            amountIn: input.amountRaw,
            amountOut: input.amountRaw,
            minAmountOut: input.amountRaw,
            depositAddress: nearAccount,
            deadline
          }
        }
      }
    },
    store: {
      async getSession() {
        return null
      },
      async putPlan() {},
      async listPlans() {
        return []
      }
    },
    signer: {
      async resolveIdentity(chainId) {
        const evm = String(chainId).startsWith('eip155:')
        return {
          kind: evm ? 'evm' : 'near',
          address: evm ? lowercaseRecipient : nearAccount,
          peaAddress: evm ? lowercaseRecipient : peaAccount,
          addressIndex: 0,
          context: { chainAccount: { scope: { ...scope, chainId } } }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: peaAccount,
          walletSource: { kind: 'software' }
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          throw new Error('cluster preview must not prepare a deposit')
        },
        async confirmDeposit() {
          throw new Error('cluster preview must not confirm a deposit')
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction() {
        throw new Error('cluster preview must not broadcast')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  const route = {
    network: 'mainnet',
    ...scope,
    operation: 'cluster',
    sourceDomain: 'public',
    destinationDomain: 'private',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: wrappedAssetId,
      protocolAssetId,
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: wrappedAssetId,
      protocolAssetId
    },
    slippageBps: 50
  }
  try {
    await expect(
      coordinator.preview({
        ...route,
        operation: 'deposit',
        destinationDomain: 'shield'
      })
    ).rejects.toThrow('Confidential funding request is invalid')
    expect(state.quotes).toEqual([])

    const preview = await coordinator.preview(route)
    expect(preview).toEqual({
      amountOutRaw: '1000',
      minimumOutputRaw: '1000',
      expiresAt: now + 60_000
    })
    expect(state.quotes.length).toBeGreaterThan(0)
    expect(state.quotes.every(quote => quote.originAsset === protocolAssetId)).toBe(true)
    expect(state.quotes[0].originAsset).toBe('nep141:wrap.near')
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('a direct NEAR Shield deposit uses the EVM confidential principal', async () => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions('mainnet'),
    {
      chainId: 'near:mainnet',
      namespace: 'nep141',
      reference: 'usdt.tether-token.near',
      kind: 'token',
      metadata: { name: 'USDT', symbol: 'USDT', decimals: 6 },
      source: 'protocol',
      verification: 'trusted'
    }
  ])
  const now = 1_000_000
  const evmSession = {
    accessToken: 'evm-access',
    refreshToken: 'evm-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: lowercaseRecipient
  }
  const nearSession = {
    accessToken: 'near-access',
    refreshToken: 'near-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: nearAccount
  }
  const createCoordinator = walletSource => {
    const state = {
      quotes: [],
      sessionSigners: [],
      depositIdentities: [],
      confirmIdentities: [],
      plans: new Map()
    }
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      api: {
        async getBalances() {
          return []
        },
        async quote(input) {
          state.quotes.push(input)
          const deadline = new Date(now + 60_000).toISOString()
          return {
            correlationId: 'near-direct',
            quoteRequest: {
              swapType: 'EXACT_INPUT',
              confidentiality: 'basic',
              originAsset: input.originAsset,
              destinationAsset: input.destinationAsset,
              amount: input.amountRaw,
              refundTo: input.refundTo ?? input.signerId,
              depositType: input.depositType,
              refundType: input.refundType,
              recipient: input.recipient,
              recipientType: input.recipientType,
              slippageTolerance: input.slippageBps,
              deadline,
              dry: input.dry
            },
            quote: {
              amountIn: input.amountRaw,
              amountOut: input.amountRaw,
              minAmountOut: input.amountRaw,
              depositAddress: nearAccount,
              deadline
            }
          }
        }
      },
      store: {
        async getSession(_network, _keyDomainId, _accountId, signerId) {
          state.sessionSigners.push(signerId ?? null)
          if (walletSource.kind === 'software' && signerId === lowercaseRecipient) return evmSession
          if (walletSource.kind === 'private-key' && signerId === nearAccount) return nearSession
          return null
        },
        async putBalances() {},
        async putPlan(plan) {
          state.plans.set(plan.planId, plan)
        },
        async getPlan(planId) {
          return state.plans.get(planId) ?? null
        },
        async listPlans() {
          return [...state.plans.values()]
        },
        async deletePlan(planId) {
          state.plans.delete(planId)
        }
      },
      signer: {
        async resolveIdentity(chainId) {
          const evm = String(chainId).startsWith('eip155:')
          return {
            kind: evm ? 'evm' : 'near',
            address: evm ? lowercaseRecipient : nearAccount,
            peaAddress: evm ? lowercaseRecipient : 'b'.repeat(64),
            addressIndex: 0,
            context: { chainAccount: { scope: { ...scope, chainId } } }
          }
        }
      },
      repository: new InMemoryTransactionRepository(),
      assets,
      evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
      assetMappings: Object.freeze([
        { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' },
        {
          assetId: 'near:mainnet/nep141:usdt.tether-token.near',
          protocolAssetId: 'nep141:usdt.tether-token.near'
        }
      ]),
      now: () => now,
      nearDeposit: {
        async resolveAccount() {
          return {
            accountIndex: 0,
            mainAccountId: nearAccount,
            publicKey: 'ed25519:11111111111111111111111111111111',
            peaAccountId: 'b'.repeat(64),
            walletSource
          }
        },
        adapter: {
          kind: 'near',
          async prepareDeposit(input) {
            state.depositIdentities.push(input.identity)
            return {
              commandId: 'command-one',
              payloadFingerprint: 'c'.repeat(64),
              expiresAt: now + 60_000,
              preparedTransfer: { kind: 'intents-deposit' }
            }
          },
          async confirmDeposit(input) {
            state.confirmIdentities.push(input.identity)
            throw new Error('confirm-reached')
          },
          async cancelDeposit() {}
        },
        async broadcastSignedTransaction() {
          throw new Error('broadcast was not expected')
        },
        async getTransactionStatus() {
          return { status: 'unknown' }
        }
      }
    })
    return { coordinator, state }
  }
  const deposit = (assetId, protocolAssetId) => ({
    network: 'mainnet',
    ...scope,
    operation: 'deposit',
    sourceDomain: 'public',
    destinationDomain: 'shield',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId,
      protocolAssetId,
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId,
      protocolAssetId
    },
    slippageBps: 50
  })
  try {
    const evm = createCoordinator({ kind: 'software' })
    for (const asset of [
      ['near:mainnet/slip44:397', 'nep141:wrap.near'],
      ['near:mainnet/nep141:usdt.tether-token.near', 'nep141:usdt.tether-token.near']
    ]) {
      const review = await evm.coordinator.prepare(deposit(asset[0], asset[1]))
      expect(review.sourceAddress).toBe(nearAccount)
      expect(review.requiresDeposit).toBe(true)
    }
    expect(evm.state.quotes).toHaveLength(2)
    for (const quote of evm.state.quotes) {
      expect(quote.recipient).toBe(lowercaseRecipient)
      expect(quote.signerId).toBe(lowercaseRecipient)
      expect(quote.refundTo).toBe(nearAccount)
    }
    expect(evm.state.quotes.map(quote => quote.originAsset)).toEqual([
      'nep141:wrap.near',
      'nep141:usdt.tether-token.near'
    ])
    expect(evm.state.sessionSigners.every(signer => signer === lowercaseRecipient)).toBe(true)
    expect(evm.state.depositIdentities.every(identity => identity.kind === 'near')).toBe(true)
    expect(evm.state.depositIdentities.every(identity => identity.address === nearAccount)).toBe(
      true
    )
    const prepared = [...evm.state.plans.values()][0]
    await expect(
      evm.coordinator.confirm(prepared.planId, prepared.approvalFingerprint)
    ).rejects.toThrow('confirm-reached')
    expect(evm.state.confirmIdentities).toHaveLength(1)
    expect(evm.state.confirmIdentities[0].kind).toBe('near')
    expect(evm.state.confirmIdentities[0].address).toBe(nearAccount)

    const nearOnly = createCoordinator({
      kind: 'private-key',
      chainFamily: 'near',
      accountIndex: 0
    })
    const nearReview = await nearOnly.coordinator.prepare(
      deposit('near:mainnet/slip44:397', 'nep141:wrap.near')
    )
    expect(nearReview.sourceAddress).toBe(nearAccount)
    expect(nearOnly.state.quotes[0].recipient).toBe(nearAccount)
    expect(nearOnly.state.quotes[0].signerId).toBe(nearAccount)
    expect(nearOnly.state.quotes[0].refundTo).toBe(nearAccount)
    expect(nearOnly.state.sessionSigners.every(signer => signer === nearAccount)).toBe(true)

    const ledger = createCoordinator({ kind: 'hardware' })
    const ledgerReview = await ledger.coordinator.prepare(
      deposit('near:mainnet/slip44:397', 'nep141:wrap.near')
    )
    expect(ledgerReview.sourceAddress).toBe(nearAccount)
    expect(ledger.state.quotes[0].signerId).toBe(nearAccount)
    expect(ledger.state.quotes[0].recipient).toBe(nearAccount)
    expect(ledger.state.quotes[0].refundTo).toBe(nearAccount)
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('a direct NEAR Unshield spends the EVM confidential principal', async () => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const evmSession = {
    accessToken: 'evm-access',
    refreshToken: 'evm-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: lowercaseRecipient
  }
  const nearSession = {
    accessToken: 'near-access',
    refreshToken: 'near-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: nearAccount
  }
  const createCoordinator = walletSource => {
    const state = {
      quotes: [],
      sessionSigners: [],
      signatures: [],
      intentStandards: [],
      plans: new Map(),
      lastQuote: null
    }
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      api: {
        async getBalances() {
          return [{ tokenId: 'nep141:wrap.near', available: '1000', source: 'confidential' }]
        },
        async quote(input) {
          state.quotes.push(input)
          const deadline = new Date(now + 60_000).toISOString()
          const quote = {
            correlationId: 'near-unshield',
            ...(input.viewer
              ? {
                  oneClickOrder: {
                    depositAddress: nearAccount,
                    viewer: input.viewer
                  }
                }
              : {}),
            quoteRequest: {
              swapType: 'EXACT_INPUT',
              confidentiality: 'basic',
              originAsset: input.originAsset,
              destinationAsset: input.destinationAsset,
              amount: input.amountRaw,
              refundTo: input.refundTo ?? input.signerId,
              depositType: input.depositType,
              refundType: input.refundType,
              recipient: input.recipient,
              recipientType: input.recipientType,
              slippageTolerance: input.slippageBps,
              deadline,
              dry: input.dry
            },
            quote: {
              amountIn: input.amountRaw,
              amountOut: input.amountRaw,
              minAmountOut: input.amountRaw,
              depositAddress: nearAccount,
              deadline
            }
          }
          state.lastQuote = quote
          return quote
        },
        async generateIntent(input) {
          state.intentStandards.push(input.standard ?? 'erc191')
          const quoted = state.quotes.at(-1)
          const payload = {
            verifying_contract: 'intents.far',
            signer_id: input.signerId,
            deadline: state.lastQuote.quote.deadline,
            nonce: btoa(String.fromCharCode(...new Uint8Array(32))),
            intents: [
              {
                intent: 'transfer',
                receiver_id: state.lastQuote.quote.depositAddress,
                tokens: {
                  [confidentialPrivateTokenId(quoted.originAsset)]: quoted.amountRaw
                }
              }
            ]
          }
          return {
            correlationId: 'near-unshield-intent',
            intent: { standard: 'erc191', payload: JSON.stringify(payload) }
          }
        }
      },
      store: {
        async getSession(_network, _keyDomainId, _accountId, signerId) {
          state.sessionSigners.push(signerId ?? null)
          if (walletSource.kind === 'software' && signerId === lowercaseRecipient) return evmSession
          if (walletSource.kind === 'private-key' && signerId === nearAccount) return nearSession
          return null
        },
        async putBalances() {},
        async putPlan(plan) {
          state.plans.set(plan.planId, plan)
        },
        async getPlan(planId) {
          return state.plans.get(planId) ?? null
        },
        async listPlans() {
          return [...state.plans.values()]
        },
        async deletePlan(planId) {
          state.plans.delete(planId)
        }
      },
      signer: {
        async resolveIdentity(chainId) {
          const evm = String(chainId).startsWith('eip155:')
          return {
            kind: evm ? 'evm' : 'near',
            address: evm ? lowercaseRecipient : nearAccount,
            peaAddress: evm ? lowercaseRecipient : 'b'.repeat(64),
            addressIndex: 0,
            context: {
              chainAccount: { scope: { ...scope, chainId } },
              keyDomainSource: walletSource
            }
          }
        },
        async signMessage(input) {
          state.signatures.push({
            kind: input.identity.kind,
            address: input.identity.address,
            chainId: String(input.chainId)
          })
          throw new Error('sign-reached')
        }
      },
      repository: new InMemoryTransactionRepository(),
      assets,
      evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
      assetMappings: Object.freeze([
        { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
      ]),
      now: () => now,
      nearDeposit: {
        async resolveAccount() {
          return {
            accountIndex: 0,
            mainAccountId: nearAccount,
            publicKey: 'ed25519:11111111111111111111111111111111',
            peaAccountId: 'b'.repeat(64),
            walletSource
          }
        }
      }
    })
    return { coordinator, state }
  }
  const unshield = {
    network: 'mainnet',
    ...scope,
    operation: 'withdraw',
    sourceDomain: 'shield',
    destinationDomain: 'public',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near',
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near'
    },
    slippageBps: 50
  }
  try {
    const evm = createCoordinator({ kind: 'software' })
    await evm.coordinator.preview(unshield)
    expect(evm.state.quotes[0].signerId).toBe(lowercaseRecipient)
    expect(evm.state.quotes[0].recipient).toBe(nearAccount)
    const review = await evm.coordinator.prepare(unshield)
    const plan = evm.state.plans.get(review.planId)
    expect(review.sourceAddress).toBe(nearAccount)
    expect(review.destinationAddress).toBe(nearAccount)
    expect(review.requiresDeposit).toBe(false)
    expect(plan.signerId).toBe(lowercaseRecipient)
    expect(plan.source.address).toBe(nearAccount)
    expect(evm.state.quotes.every(quote => quote.signerId === lowercaseRecipient)).toBe(true)
    expect(evm.state.quotes.every(quote => quote.recipient === nearAccount)).toBe(true)
    expect(
      evm.state.quotes.filter(quote => quote.dry === false).map(quote => quote.viewer)
    ).toEqual([
      {
        chainFamily: 'evm',
        walletAddress: lowercaseRecipient,
        signingMode: 'public'
      }
    ])
    expect(evm.state.sessionSigners.every(signer => signer === lowercaseRecipient)).toBe(true)
    await expect(evm.coordinator.confirm(review.planId, review.payloadFingerprint)).rejects.toThrow(
      'sign-reached'
    )
    expect(evm.state.intentStandards).toEqual(['erc191'])
    expect(evm.state.signatures).toEqual([
      {
        kind: 'evm',
        address: lowercaseRecipient,
        chainId: getEvmNetworkConfig('mainnet').chainId
      }
    ])

    const nearOnly = createCoordinator({
      kind: 'private-key',
      chainFamily: 'near',
      accountIndex: 0
    })
    const nearReview = await nearOnly.coordinator.prepare(unshield)
    const nearPlan = nearOnly.state.plans.get(nearReview.planId)
    expect(nearReview.sourceAddress).toBe(nearAccount)
    expect(nearReview.destinationAddress).toBe(nearAccount)
    expect(nearPlan.signerId).toBe(nearAccount)
    expect(nearOnly.state.quotes.every(quote => quote.signerId === nearAccount)).toBe(true)
    expect(nearOnly.state.quotes.every(quote => quote.recipient === nearAccount)).toBe(true)
    expect(
      nearOnly.state.quotes.filter(quote => quote.dry === false).map(quote => quote.viewer)
    ).toEqual([{ chainFamily: 'near', walletAddress: nearAccount }])
    expect(nearOnly.state.sessionSigners.every(signer => signer === nearAccount)).toBe(true)
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

function activeNearStorage(source, accountIndex = 0) {
  const generationId = 'generation:near'
  const sourceFingerprint = 'fingerprint:near'
  const keyDomainId = scope.keyDomainId
  const accountId = scope.accountId
  const chainAccountId = 'chain:near'
  return {
    async getActivePointer() {
      return { generationId, sourceFingerprint }
    },
    async getSnapshot() {
      return {
        manifest: {
          status: 'verified',
          generationId,
          sourceFingerprint,
          activeAccount: { keyDomainId, accountId }
        },
        keyDomains: [{ id: keyDomainId, source }],
        accounts: [{ id: accountId, keyDomainId, accountIndex }],
        chainAccounts: [
          {
            id: chainAccountId,
            scope: { keyDomainId, accountId, chainId: 'near:mainnet' },
            identity: { kind: 'account-identifier', value: nearAccount }
          }
        ],
        addresses: [{ chainAccountId, scheme: 'near', value: nearAccount }]
      }
    }
  }
}

function nearDepositIdentity(source) {
  return {
    kind: 'near',
    address: nearAccount,
    addressIndex: 0,
    context: {
      keyDomainSource: source,
      chainAccount: {
        scope: { ...scope, chainId: 'near:mainnet' },
        identity: { kind: 'account-identifier', value: nearAccount }
      }
    }
  }
}

function depositPrepared() {
  return {
    chainId: 'near:mainnet',
    accountIndex: 0,
    transaction: {
      chainId: 'near:mainnet',
      accountIndex: 0,
      signerId: nearAccount,
      receiverId: 'wrap.near',
      nonce: '1',
      blockHash: 'block-hash',
      actions: []
    }
  }
}

test('Shield login keeps a NEAR principal off the legacy EVM session', async () => {
  let loginKind = 'near-ledger'
  const chains = []
  const sessionReads = []
  const evmChainId = getEvmNetworkConfig('mainnet').chainId
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    now: () => 1_000_000,
    store: {
      async getSession(_network, _keyDomainId, _accountId, signerId) {
        sessionReads.push(signerId ?? null)
        if (!signerId || signerId === lowercaseRecipient) {
          return {
            accessToken: 'evm-access',
            refreshToken: 'evm-refresh',
            expiresAt: 2_000_000,
            refreshExpiresAt: 3_000_000,
            signerId: lowercaseRecipient
          }
        }
        return null
      },
      async putBalances() {},
      async listPlans() {
        return []
      }
    },
    api: {
      async getBalances() {
        return []
      }
    },
    signer: {
      async nearShieldLoginKind(chainId) {
        expect(String(chainId)).toBe('near:mainnet')
        return loginKind
      },
      async resolveIdentity(chainId) {
        const id = String(chainId)
        chains.push(id)
        if (!id.startsWith('near:') && (loginKind === 'near' || loginKind === 'near-ledger')) {
          throw new Error('EVM identity was requested for a NEAR principal')
        }
        const near = id.startsWith('near:')
        return {
          kind: near ? 'near' : 'evm',
          address: near ? nearAccount : lowercaseRecipient,
          addressIndex: 0,
          context: {
            keyDomainSource: near
              ? { kind: 'hardware', vendor: 'ledger', capabilities: ['evm', 'near'] }
              : { kind: 'software' },
            chainAccount: { scope: { ...scope, chainId: id } }
          }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets: { get: () => undefined, list: () => [] },
    assetMappings: []
  })

  await expect(coordinator.resolveShieldAccountAddress(scope)).resolves.toBe(nearAccount)
  expect(chains).toEqual(['near:mainnet'])
  await expect(
    coordinator.refreshBalances({ network: 'mainnet', ...scope }, false)
  ).rejects.toThrow('Confidential authorization is required')
  expect(sessionReads).toEqual([nearAccount])

  loginKind = 'near'
  chains.length = 0
  await expect(coordinator.resolveShieldAccountAddress(scope)).resolves.toBe(nearAccount)
  expect(chains).toEqual(['near:mainnet'])

  loginKind = 'evm'
  chains.length = 0
  await expect(coordinator.resolveShieldAccountAddress(scope)).resolves.toBe(lowercaseRecipient)
  expect(chains).toEqual([evmChainId])

  loginKind = null
  chains.length = 0
  await expect(coordinator.resolveShieldAccountAddress(scope)).resolves.toBe(lowercaseRecipient)
  expect(chains).toEqual([evmChainId])
})

test('Ledger NEAR deposits use the public account and reject private execution', async () => {
  const ledgerSource = {
    kind: 'hardware',
    vendor: 'ledger',
    firmwareProfile: 'generic',
    capabilities: ['evm', 'near']
  }
  const importedSource = { kind: 'private-key', chainFamily: 'near' }
  const calls = { derive: 0, prepare: [], cancel: 0 }
  const signer = {
    async deriveNearPea() {
      calls.derive += 1
      return { address: 'b'.repeat(64) }
    },
    async prepare(_keyDomainId, payload) {
      calls.prepare.push(payload)
      return {
        commandId: 'command-ledger',
        operation: 'transaction',
        payloadFingerprint: { digestHex: 'd'.repeat(64) },
        execution: { kind: payload.kind === 'near-transaction' ? 'external' : 'internal' },
        expiresAt: Date.now() + 60_000
      }
    },
    async confirm() {
      throw new Error('confirm was not expected')
    },
    async cancel() {
      calls.cancel += 1
    }
  }
  const deposit = createNearShieldDeposit(
    activeNearStorage(importedSource),
    'https://near.example',
    signer
  )
  const imported = await deposit.resolveAccount(nearDepositIdentity(importedSource))
  expect(imported.mainAccountId).toBe(nearAccount)
  expect(imported.peaAccountId).toBe('b'.repeat(64))
  expect(imported.walletSource).toEqual({
    kind: 'private-key',
    chainFamily: 'near',
    accountIndex: 0
  })
  expect(calls.derive).toBe(1)

  calls.derive = 0
  const ledgerDeposit = createNearShieldDeposit(
    activeNearStorage(ledgerSource),
    'https://near.example',
    signer
  )
  const ledger = await ledgerDeposit.resolveAccount(nearDepositIdentity(ledgerSource))
  expect(ledger.mainAccountId).toBe(nearAccount)
  expect(ledger.peaAccountId).toBeNull()
  expect(ledger.walletSource).toEqual({ kind: 'hardware' })
  expect(ledger.publicKey.startsWith('ed25519:')).toBe(true)
  expect(calls.derive).toBe(0)

  await expect(
    createNearShieldDeposit(
      activeNearStorage({
        kind: 'hardware',
        vendor: 'ledger',
        firmwareProfile: 'generic',
        capabilities: ['evm']
      }),
      'https://near.example',
      signer
    ).resolveAccount(
      nearDepositIdentity({
        kind: 'hardware',
        vendor: 'ledger',
        capabilities: ['evm']
      })
    )
  ).rejects.toThrow('NEAR Shield deposit requires the active NEAR account')
  await expect(
    createNearShieldDeposit(
      activeNearStorage({
        kind: 'hardware',
        vendor: 'keystone',
        firmwareProfile: 'multi-coin',
        capabilities: ['evm', 'near']
      }),
      'https://near.example',
      signer
    ).resolveAccount(nearDepositIdentity({ kind: 'hardware', vendor: 'keystone' }))
  ).rejects.toThrow('NEAR Shield deposit requires the active NEAR account')
  await expect(
    createNearShieldDeposit(
      activeNearStorage(importedSource, 1),
      'https://near.example',
      signer
    ).resolveAccount(nearDepositIdentity(importedSource))
  ).rejects.toThrow('NEAR Shield deposit requires the active NEAR account')
  expect(calls.derive).toBe(0)

  const hardwareIdentity = nearDepositIdentity(ledgerSource)
  const signing = createNearShieldDepositSigning(signer)
  await expect(
    signing.prepare({
      identity: hardwareIdentity,
      kind: 'pea-near-transaction',
      prepared: depositPrepared()
    })
  ).rejects.toThrow('Private execution cannot use a hardware signer')
  expect(calls.prepare).toEqual([])
  expect(calls.cancel).toBe(0)

  const approved = await signing.prepare({
    identity: hardwareIdentity,
    kind: 'near-transaction',
    prepared: depositPrepared()
  })
  expect(approved).toMatchObject({
    commandId: 'command-ledger',
    payloadFingerprint: 'd'.repeat(64)
  })
  expect(calls.prepare.map(payload => payload.kind)).toEqual(['near-transaction'])
  expect(calls.cancel).toBe(0)

  const software = createNearShieldDepositSigning({
    ...signer,
    async prepare(_keyDomainId, payload) {
      calls.prepare.push(payload)
      return {
        commandId: 'command-software',
        operation: 'transaction',
        payloadFingerprint: { digestHex: 'e'.repeat(64) },
        execution: { kind: 'internal' },
        expiresAt: Date.now() + 60_000
      }
    }
  })
  await expect(
    software.prepare({
      identity: nearDepositIdentity(importedSource),
      kind: 'pea-near-transaction',
      prepared: depositPrepared()
    })
  ).resolves.toMatchObject({ commandId: 'command-software' })
  expect(calls.cancel).toBe(0)

  const expired = createNearShieldDepositSigning({
    ...signer,
    async prepare() {
      return {
        commandId: 'command-expired',
        operation: 'transaction',
        payloadFingerprint: { digestHex: 'f'.repeat(64) },
        execution: { kind: 'external' },
        expiresAt: Date.now() - 1
      }
    }
  })
  await expect(
    expired.prepare({
      identity: hardwareIdentity,
      kind: 'near-transaction',
      prepared: depositPrepared()
    })
  ).rejects.toThrow('NEAR Shield signing request cannot be approved')
  expect(calls.cancel).toBe(1)
})

test('a rejected hardware NEAR status proof leaves the broadcast deposit confirming', async () => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const events = []
  const plans = new Map()
  const hardware = {
    kind: 'hardware',
    vendor: 'ledger',
    firmwareProfile: 'generic',
    capabilities: ['evm', 'near']
  }
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async getBalances() {
        return [{ tokenId: 'nep141:wrap.near', available: '5000', source: 'confidential' }]
      },
      async quote(input) {
        const deadline = new Date(now + 60_000).toISOString()
        return {
          correlationId: 'near-hardware',
          oneClickOrder: {
            depositAddress: nearAccount,
            viewer: { chainFamily: 'near', walletAddress: input.refundTo }
          },
          quoteRequest: {
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: input.originAsset,
            destinationAsset: input.destinationAsset,
            amount: input.amountRaw,
            refundTo: input.refundTo ?? input.signerId,
            depositType: input.depositType,
            refundType: input.refundType,
            recipient: input.recipient,
            recipientType: input.recipientType,
            slippageTolerance: input.slippageBps,
            deadline,
            dry: input.dry
          },
          quote: {
            amountIn: input.amountRaw,
            amountOut: input.amountRaw,
            minAmountOut: input.amountRaw,
            depositAddress: nearAccount,
            deadline
          }
        }
      }
    },
    queryOneClickOrderStatus: async () => {
      events.push('status')
      return null
    },
    authorizeOneClickOrderOwner: async (_scope, sign) => {
      events.push('authorize')
      await sign({
        id: 'challenge-id',
        message: 'Rhea 1Click Order Status Read Authorization v1',
        expiresAt: now + 60_000,
        near: { recipient: 'rhea.near', nonce: Uint8Array.from(Buffer.alloc(32, 3)) }
      })
    },
    store: {
      async getSession() {
        return {
          accessToken: 'near-access',
          refreshToken: 'near-refresh',
          expiresAt: now + 1_000_000,
          refreshExpiresAt: now + 2_000_000,
          signerId: nearAccount
        }
      },
      async putBalances() {},
      async putPlan(plan) {
        plans.set(plan.planId, plan)
      },
      async getPlan(planId) {
        return plans.get(planId) ?? null
      },
      async listPlans() {
        return [...plans.values()]
      },
      async deletePlan(planId) {
        plans.delete(planId)
      }
    },
    signer: {
      async resolveIdentity() {
        return {
          kind: 'near',
          address: nearAccount,
          addressIndex: 0,
          context: {
            chainAccount: { scope: { ...scope, chainId: 'near:mainnet' } },
            keyDomainSource: hardware
          }
        }
      },
      async signNearOrderStatus() {
        events.push('sign')
        throw new Error('User rejected')
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    scheduleMonitoring: async () => {},
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: null,
          walletSource: { kind: 'hardware' }
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          return {
            commandId: 'command-one',
            payloadFingerprint: 'c'.repeat(64),
            expiresAt: now + 60_000,
            preparedTransfer: { kind: 'intents-deposit' }
          }
        },
        async confirmDeposit() {
          return { rawTransaction: 'AQ==', transactionHash: 'near-broadcast-hash' }
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction(rawTransaction) {
        expect(rawTransaction).toBe('AQ==')
        return 'near-broadcast-hash'
      },
      async getTransactionStatus() {
        return { status: 'pending' }
      }
    }
  })
  try {
    const review = await coordinator.prepare({
      network: 'mainnet',
      ...scope,
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      source: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near',
        amountRaw: '1000'
      },
      destination: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near'
      },
      slippageBps: 50
    })
    const confirmed = await coordinator.confirm(review.planId, review.payloadFingerprint)
    expect(confirmed.phase).toBe('deposit-confirming')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(plans.get(review.planId).phase).toBe('deposit-confirming')
    expect(plans.get(review.planId).errorStatus).toBeUndefined()
    expect(events.indexOf('sign')).toBeGreaterThanOrEqual(0)
    expect(events.indexOf('authorize')).toBeLessThan(events.indexOf('sign'))
    const statusAt = events.indexOf('status')
    if (statusAt >= 0) expect(statusAt).toBeGreaterThan(events.indexOf('sign'))
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})
