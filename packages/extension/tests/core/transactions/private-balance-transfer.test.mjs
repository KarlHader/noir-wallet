import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  buildCrossChainPrivateWithdrawReviewPath,
  buildNearPrivateDepositReviewPath,
  buildNearPrivateWithdrawReviewPath,
  buildPrivateDepositReviewPath,
  incognitoAddressFamilyLabel,
  normalizePrivateBalanceTransferInput,
  resolveCrossChainPrivateWithdrawRoute,
  resolvePrivateBalanceTransferAmount,
  selectDefaultTransferAssetId
} from '../../../src/popup/services/private-balance-transfer.ts'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import { ZCASH_CHAIN_IDS } from '../../../src/core/chains/registry/chain-ids.ts'
import { getEvmNetworkConfigs } from '../../../src/config/networks.ts'
import { resolveManagedIntentsAssets } from '../../../src/core/services/intents-managed-assets.ts'
import {
  buildExternalShieldWithdrawRequest,
  buildShieldTransferRequest,
  createShieldSendRoutes,
  listNearShieldPickerAssets,
  listShieldFundingAssets,
  listShieldMoveDestinations,
  listShieldSendDestinations,
  selectDefaultShieldWithdrawSource,
  selectShieldWithdrawDestinationForNetwork,
  shieldFundingAvailableRaw,
  shieldFundingSources,
  shieldPortfolioBalances
} from '../../../src/popup/services/shield-transfer.ts'
import {
  buildFixedShieldFundsRequest,
  matchesFixedShieldFundsRecipient
} from '../../../src/popup/services/shield-funds-route.ts'
import {
  buildShieldSwapRequest,
  buildShieldSwapPreviewRequest,
  matchesShieldSwapReview
} from '../../../src/popup/services/shield-swap-form.ts'
import { initialBalanceTransferDraft } from '../../../src/popup/services/balance-transfer-draft.ts'
import { estimateDirectTransfer } from '../../../src/popup/services/balance-transfer-estimate.ts'
import { listPrivateTransferDestinationAssets } from '../../../src/popup/services/balance-transfer-asset-picker.ts'
import {
  readShieldTransferPreference,
  selectShieldTransferAssetId,
  shieldTransferPreferenceKey
} from '../../../src/popup/services/shield-transfer-preference.ts'

test('keeps Incognito address family labels in lowercase chain family form', () => {
  expect(incognitoAddressFamilyLabel('near')).toBe('near')
  expect(incognitoAddressFamilyLabel('evm')).toBe('evm')
  expect(incognitoAddressFamilyLabel('zcash')).toBe('zcash')
  expect(incognitoAddressFamilyLabel('EVM')).toBeUndefined()
  expect(incognitoAddressFamilyLabel('NEAR')).toBeUndefined()
  expect(incognitoAddressFamilyLabel('Zcash')).toBeUndefined()
  expect(incognitoAddressFamilyLabel('eip155')).toBeUndefined()
  expect(incognitoAddressFamilyLabel('bitcoin')).toBeUndefined()
  expect(incognitoAddressFamilyLabel(undefined)).toBeUndefined()
})

test('caps a NEAR Shield Send amount at the unreserved confidential balance', () => {
  const asset = {
    chain: { chain: { family: 'near' } },
    asset: { balance: { confidentialRaw: '153000000000000000000000' } },
    managed: { protocolAssetId: 'nep141:wrap.near' }
  }
  const portfolioRaw = '153000000000000000000000'
  const reservedRaw = '110000000000000000000000'
  expect(shieldFundingAvailableRaw(asset, null)).toBe(portfolioRaw)
  expect(shieldFundingAvailableRaw(asset, [{ tokenId: 'nep141:other.near', available: '1' }])).toBe(
    portfolioRaw
  )
  expect(
    shieldFundingAvailableRaw(asset, [{ tokenId: 'nep141:wrap.near', available: reservedRaw }])
  ).toBe(reservedRaw)
  expect(
    shieldFundingAvailableRaw(asset, [
      { tokenId: 'nep141:wrap.near', available: '200000000000000000000000' }
    ])
  ).toBe(portfolioRaw)
})

test('restores a balance transfer draft only for its wallet account and network', () => {
  const scope = 'mainnet:wallet-1:account-1:rpc-1'
  const draft = {
    scope,
    assetId: 'eip155:8453/slip44:60',
    from: 'private',
    to: 'public',
    amount: '0.00001',
    method: 'directly',
    maxSelected: false
  }
  const input = {
    state: { moveDraft: draft },
    mode: 'private',
    routeFrom: null,
    routeTo: null,
    routeAssetId: null
  }

  expect(initialBalanceTransferDraft({ ...input, scope })).toEqual(draft)
  for (const otherScope of [
    'mainnet:wallet-1:account-2:rpc-1',
    'testnet:wallet-1:account-1:rpc-1'
  ]) {
    expect(initialBalanceTransferDraft({ ...input, scope: otherScope })).toMatchObject({
      assetId: null,
      amount: '',
      maxSelected: false
    })
  }
  expect(
    initialBalanceTransferDraft({
      ...input,
      scope,
      routeFrom: 'public',
      routeTo: 'private',
      intent: 'deposit'
    })
  ).toMatchObject({ from: 'public', to: 'private', assetId: null, amount: '' })
  expect(
    initialBalanceTransferDraft({
      ...input,
      scope,
      routeFrom: 'private',
      routeTo: 'shield',
      intent: 'withdraw'
    })
  ).toEqual(draft)
})

test('defaults Shield transfers and keeps preferences scoped to a supported account asset', () => {
  const scope = 'mainnet:wallet-1:account-1:rpc-1'
  expect(
    initialBalanceTransferDraft({
      state: null,
      scope,
      mode: 'private',
      routeFrom: null,
      routeTo: null,
      routeAssetId: null
    })
  ).toMatchObject({ from: 'private', to: 'shield', assetId: null, amount: '' })
  expect(
    initialBalanceTransferDraft({
      state: null,
      scope,
      mode: 'public',
      routeFrom: null,
      routeTo: null,
      routeAssetId: null
    })
  ).toMatchObject({ from: 'public', to: 'shield', assetId: null, amount: '' })
  expect(
    initialBalanceTransferDraft({
      state: null,
      scope,
      mode: 'private',
      routeFrom: 'shield',
      routeTo: 'public',
      routeAssetId: 'eip155:1/slip44:60'
    })
  ).toMatchObject({ from: 'shield', to: 'public', assetId: 'eip155:1/slip44:60' })
  expect(shieldTransferPreferenceKey('mainnet', 'wallet-1', 'account-1')).not.toBe(
    shieldTransferPreferenceKey('testnet', 'wallet-1', 'account-1')
  )
  expect(shieldTransferPreferenceKey('mainnet', 'wallet-1', 'account-1')).not.toBe(
    shieldTransferPreferenceKey('mainnet', 'wallet-1', 'account-2')
  )
  expect(
    readShieldTransferPreference({
      provider: 'near-confidential',
      assetId: 'eip155:1/slip44:60',
      destinationAssetId: null,
      from: 'public',
      to: 'public'
    })
  ).toBeNull()
})

test('validates a bidirectional transfer amount against the selected source balance', () => {
  expect(
    resolvePrivateBalanceTransferAmount({
      amount: '1.25',
      decimals: 6,
      availableRaw: '2500000',
      symbol: 'USDC'
    })
  ).toEqual({ amountRaw: '1250000', error: null })
  expect(
    resolvePrivateBalanceTransferAmount({
      amount: '3',
      decimals: 6,
      availableRaw: '2500000',
      symbol: 'USDC'
    })
  ).toEqual({ amountRaw: null, error: 'Insufficient USDC balance' })
})

test('keeps empty and incomplete amounts non-submittable without an error', () => {
  for (const amount of ['', '.', '0', '0.', '0.00']) {
    expect(
      resolvePrivateBalanceTransferAmount({
        amount,
        decimals: 6,
        availableRaw: '2500000',
        symbol: 'USDC'
      })
    ).toEqual({ amountRaw: null, error: null })
  }
})

test('rejects excess precision, exponent notation, and oversized input', () => {
  expect(
    resolvePrivateBalanceTransferAmount({
      amount: '0.0000001',
      decimals: 6,
      availableRaw: '2500000',
      symbol: 'USDC'
    }).error
  ).toBe('Enter a valid amount')
  expect(normalizePrivateBalanceTransferInput('1e3')).toBeNull()
  expect(normalizePrivateBalanceTransferInput('1'.repeat(129))).toBeNull()
})

function nativeDepositAsset(chainId, status = 'available') {
  return {
    chain: {
      chain: {
        id: chainId,
        family: 'evm',
        capabilities: { transaction: { status } }
      }
    },
    asset: {
      asset: {
        id: `${chainId}/slip44:60`,
        chainId,
        namespace: 'slip44',
        reference: '60',
        kind: 'native'
      },
      metadata: { symbol: 'ETH', decimals: 18 },
      balance: { totalRaw: '0', mainRaw: '0', privateRaw: '0' }
    }
  }
}

test('binds a cross-chain Deposit to the selected source and eligible destination assets', () => {
  const ethereum = nativeDepositAsset('eip155:1')
  const arbitrum = nativeDepositAsset('eip155:42161')
  const unavailable = nativeDepositAsset('eip155:8453', 'unavailable')
  const unrecognized = nativeDepositAsset('eip155:999999')
  const choices = listPrivateTransferDestinationAssets({
    source: ethereum,
    assets: [ethereum, arbitrum, unavailable, unrecognized],
    eligibleChainIds: ['eip155:1', 'eip155:42161', 'eip155:8453', 'eip155:999999']
  })
  expect(choices.map(item => item.chain.chain.id)).toEqual(['eip155:1', 'eip155:42161'])
  expect(
    listPrivateTransferDestinationAssets({
      source: ethereum,
      assets: [ethereum, arbitrum],
      eligibleChainIds: ['eip155:1']
    }).map(item => item.chain.chain.id)
  ).toEqual(['eip155:1'])
  const reviewPath = buildPrivateDepositReviewPath({
    sourceAssetId: ethereum.asset.asset.id,
    destinationAssetId: choices[1].asset.asset.id,
    amount: '0.01',
    maximum: true
  })
  const reviewRoute = new URL(reviewPath, 'https://wallet.test')
  expect(reviewRoute.pathname).toBe('/swap')
  expect(Object.fromEntries(reviewRoute.searchParams)).toEqual({
    source: ethereum.asset.asset.id,
    destinationAsset: arbitrum.asset.asset.id,
    destinationChain: '42161',
    privateDestination: '1',
    balanceTransfer: '1',
    amount: '0.01',
    review: '1',
    maximum: '1'
  })
})

test('builds a NEAR Incognito deposit review on the same swap confirmation route', () => {
  const sourceAssetId = 'near:mainnet/slip44:397'
  const destinationAssetId = 'near:mainnet/nep141:token.near'
  const reviewPath = buildNearPrivateDepositReviewPath({
    sourceAssetId,
    destinationAssetId,
    amount: '0.03',
    maximum: false
  })
  const reviewRoute = new URL(reviewPath, 'https://wallet.test')
  expect(reviewRoute.pathname).toBe('/swap')
  expect(Object.fromEntries(reviewRoute.searchParams)).toEqual({
    source: sourceAssetId,
    destinationAsset: destinationAssetId,
    destinationChain: 'near',
    privateDestination: '1',
    balanceTransfer: '1',
    amount: '0.03',
    review: '1'
  })
  expect(() =>
    buildNearPrivateDepositReviewPath({
      sourceAssetId: 'eip155:1/slip44:60',
      destinationAssetId: sourceAssetId,
      amount: '1',
      maximum: false
    })
  ).toThrow('Invalid NEAR source asset route')
})

test('builds a wNEAR Incognito deposit review when both assets are the wrapped wallet id', () => {
  const assetId = 'near:mainnet/nep141:wrap.near'
  const reviewPath = buildNearPrivateDepositReviewPath({
    sourceAssetId: assetId,
    destinationAssetId: assetId,
    amount: '0.5',
    maximum: false
  })
  const reviewRoute = new URL(reviewPath, 'https://wallet.test')
  expect(reviewRoute.pathname).toBe('/swap')
  expect(Object.fromEntries(reviewRoute.searchParams)).toEqual({
    source: assetId,
    destinationAsset: assetId,
    destinationChain: 'near',
    privateDestination: '1',
    balanceTransfer: '1',
    amount: '0.5',
    review: '1'
  })
})

test('builds a NEAR Incognito withdraw review on the private transfer route', () => {
  const assetId = 'near:mainnet/slip44:397'
  const recipient = 'alice.near'
  const peaAccountId = 'a'.repeat(64)
  const reviewPath = buildNearPrivateWithdrawReviewPath({
    sourceAssetId: assetId,
    destinationAssetId: assetId,
    recipient,
    peaAccountId,
    amount: '0.03',
    maximum: true
  })
  const reviewRoute = new URL(reviewPath, 'https://wallet.test')
  expect(reviewRoute.pathname).toBe('/swap')
  expect(Object.fromEntries(reviewRoute.searchParams)).toEqual({
    privateTransfer: '1',
    balanceTransfer: '1',
    destinationChain: 'near',
    destinationAsset: assetId,
    source: assetId,
    recipient,
    amount: '0.03',
    review: '1',
    maximum: '1'
  })
  expect(reviewRoute.searchParams.has('privateDestination')).toBe(false)
})

test('builds a wNEAR Incognito withdraw review for the wrapped wallet id', () => {
  const assetId = 'near:mainnet/nep141:wrap.near'
  const recipient = 'b'.repeat(64)
  const reviewPath = buildNearPrivateWithdrawReviewPath({
    sourceAssetId: assetId,
    destinationAssetId: assetId,
    recipient,
    peaAccountId: 'c'.repeat(64),
    amount: '0.5',
    maximum: false
  })
  const reviewRoute = new URL(reviewPath, 'https://wallet.test')
  expect(Object.fromEntries(reviewRoute.searchParams)).toEqual({
    privateTransfer: '1',
    balanceTransfer: '1',
    destinationChain: 'near',
    destinationAsset: assetId,
    source: assetId,
    recipient,
    amount: '0.5',
    review: '1'
  })
})

test('rejects a NEAR Incognito withdraw route that is not one direct quote asset', () => {
  const nativeAssetId = 'near:mainnet/slip44:397'
  const wrappedAssetId = 'near:mainnet/nep141:wrap.near'
  const recipient = 'alice.near'
  const peaAccountId = 'a'.repeat(64)
  const route = {
    sourceAssetId: nativeAssetId,
    destinationAssetId: nativeAssetId,
    recipient,
    peaAccountId,
    amount: '1',
    maximum: false
  }
  expect(() =>
    buildNearPrivateWithdrawReviewPath({
      ...route,
      sourceAssetId: 'eip155:1/slip44:60',
      destinationAssetId: 'eip155:1/slip44:60'
    })
  ).toThrow('Invalid NEAR source asset route')
  expect(() =>
    buildNearPrivateWithdrawReviewPath({
      ...route,
      sourceAssetId: 'near:mainnet/nep141:eth.omft.near',
      destinationAssetId: 'near:mainnet/nep141:eth.omft.near'
    })
  ).toThrow('Invalid NEAR source asset route')
  expect(() =>
    buildNearPrivateWithdrawReviewPath({
      ...route,
      destinationAssetId: wrappedAssetId
    })
  ).toThrow('Invalid NEAR source asset route')
  expect(() => buildNearPrivateWithdrawReviewPath({ ...route, amount: '1e3' })).toThrow(
    'Invalid NEAR transfer amount route'
  )
})

test('rejects a NEAR Incognito withdraw recipient that is not the main account', () => {
  const assetId = 'near:mainnet/slip44:397'
  const peaAccountId = 'a'.repeat(64)
  const route = {
    sourceAssetId: assetId,
    destinationAssetId: assetId,
    peaAccountId,
    amount: '1',
    maximum: false
  }
  expect(() => buildNearPrivateWithdrawReviewPath({ ...route, recipient: 'not valid' })).toThrow(
    'Invalid NEAR recipient route'
  )
  expect(() => buildNearPrivateWithdrawReviewPath({ ...route, recipient: 'Alice.near' })).toThrow(
    'Invalid NEAR recipient route'
  )
  expect(() => buildNearPrivateWithdrawReviewPath({ ...route, recipient: peaAccountId })).toThrow(
    'Invalid NEAR recipient route'
  )
  expect(() =>
    buildNearPrivateWithdrawReviewPath({
      ...route,
      recipient: 'alice.near',
      peaAccountId: 'alice.near'
    })
  ).toThrow('Invalid NEAR recipient route')
})

test('offers an unfunded registered USDC destination without trusting matching token symbols', () => {
  const usdc = (chainId, reference, decimals) => {
    const row = nativeDepositAsset(chainId)
    return {
      ...row,
      asset: {
        ...row.asset,
        asset: {
          id: `${chainId}/erc20:${reference}`,
          chainId,
          namespace: 'erc20',
          reference,
          kind: 'token'
        },
        metadata: { symbol: 'USDC', decimals }
      }
    }
  }
  const bnb = usdc('eip155:56', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', 18)
  const base = usdc('eip155:8453', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6)
  const unrecognized = usdc('eip155:56', `0x${'1'.repeat(40)}`, 18)
  const eligibleChainIds = ['eip155:56', 'eip155:8453']
  expect(
    listPrivateTransferDestinationAssets({ source: bnb, assets: [bnb, base], eligibleChainIds })
  ).toEqual([bnb, base])
  expect(
    listPrivateTransferDestinationAssets({
      source: base,
      assets: [base, unrecognized],
      catalogAssets: [bnb],
      eligibleChainIds
    })
  ).toEqual([base, bnb])
})

test('resolves a cross-chain Withdraw draft to the destination chain Public address of its account', () => {
  const ethereum = nativeDepositAsset('eip155:1')
  const arbitrum = nativeDepositAsset('eip155:42161')
  const publicDestination = `0x${'3'.repeat(40)}`
  const account = {
    walletId: 'wallet-1',
    accountId: 'account-1',
    walletSource: { kind: 'software' },
    networks: [
      { chain: ethereum.chain.chain, privateExecutionAddress: `0x${'1'.repeat(40)}` },
      {
        chain: arbitrum.chain.chain,
        privateExecutionAddress: `0x${'2'.repeat(40)}`,
        addresses: [{ value: publicDestination, preferredForReceive: true }]
      }
    ]
  }
  const path = buildCrossChainPrivateWithdrawReviewPath({
    walletId: account.walletId,
    accountId: account.accountId,
    sourceAssetId: ethereum.asset.asset.id,
    destinationAssetId: arbitrum.asset.asset.id,
    amount: '0.01',
    maximum: true
  })
  const route = new URL(path, 'https://wallet.test').searchParams
  expect(route.get('maximum')).toBe('1')
  expect(resolveCrossChainPrivateWithdrawRoute(route, account, true)).toEqual({
    destinationApiChainId: '42161',
    destinationAssetId: arbitrum.asset.asset.id,
    recipient: publicDestination
  })
  expect(
    resolveCrossChainPrivateWithdrawRoute(route, { ...account, accountId: 'account-2' }, true)
  ).toBeNull()
  expect(resolveCrossChainPrivateWithdrawRoute(route, account, false)).toBeNull()
  route.set('recipient', `0x${'4'.repeat(40)}`)
  expect(resolveCrossChainPrivateWithdrawRoute(route, account, true)).toBeNull()
})

test('quotes both cross-chain transfer directions and rejects a same-chain build', async () => {
  const ethereum = nativeDepositAsset('eip155:1')
  const arbitrum = nativeDepositAsset('eip155:42161')
  const sender = '0x' + '1'.repeat(40)
  const recipient = '0x' + '2'.repeat(40)
  const amountIn = '10000000000000000'
  const quoteHandle = 'cross-chain-deposit-quote'
  const approval = {
    quoteHandle,
    recipient,
    estimatedOut: '9900000000000000',
    minAmountOut: '9800000000000000',
    router: 'nearintents',
    receivedAt: 1,
    expiresAt: null
  }
  let request
  let purpose = 'public-private-move'
  let isCrossChain = true
  let transactionChain = 1
  const discarded = []
  const originalChrome = globalThis.chrome
  globalThis.chrome = {
    runtime: {
      sendMessage: async message => {
        switch (message.type) {
          case 'GET_RHEA_SWAP_TOKENS':
            return { result: { tokens: [], failedChainIds: [] } }
          case 'QUOTE_RHEA_SWAP':
            expect(message.purpose).toBe(purpose)
            request = message.request
            return { result: approval }
          case 'PREPARE_RHEA_SWAP':
            return {
              result: {
                ...approval,
                executionId: 'cross-chain-deposit-execution',
                isCrossChain,
                fromChain: '1',
                toChain: '42161',
                tokenIn: request.tokenIn,
                tokenOut: request.tokenOut,
                amountIn,
                execution: {
                  kind: 'evm-transaction',
                  chain: '1',
                  approvalRequired: false,
                  target: null,
                  amountRaw: amountIn
                }
              }
            }
          case 'DISCARD_RHEA_SWAP':
            discarded.push(message.quoteHandle)
            return { success: true }
          case 'GET_RHEA_SWAP_EVM_PLAN':
            return {
              result: {
                quoteHandle,
                executionId: 'cross-chain-deposit-execution',
                transaction: {
                  chainId: transactionChain,
                  from: sender,
                  to: recipient,
                  value: amountIn,
                  data: '0x1234'
                },
                approval: null
              }
            }
          default:
            throw new Error(`Unexpected runtime message ${message.type}`)
        }
      }
    }
  }
  try {
    const input = {
      ...ethereum,
      destinationAsset: arbitrum.asset,
      nativeFeeAsset: null,
      amountRaw: amountIn,
      sender,
      recipient,
      executionMode: 'main',
      slippageBps: 125,
      quoteMode: 'fast',
      signal: new AbortController().signal
    }
    await expect(estimateDirectTransfer(input)).resolves.toMatchObject({ routeFeeRaw: null })
    expect(request).toMatchObject({
      fromChain: '1',
      toChain: '42161',
      tokenIn: { chain: '1', isNative: true },
      tokenOut: { chain: '42161', isNative: true },
      amountIn,
      sender,
      recipient,
      slippageBps: 125,
      quoteMode: 'fast',
      confidentiality: 'basic'
    })
    purpose = 'private-cross-chain-withdraw'
    const withdraw = { ...input, executionMode: 'private' }
    await expect(estimateDirectTransfer(withdraw)).resolves.toMatchObject({ routeFeeRaw: null })
    transactionChain = 42161
    await expect(estimateDirectTransfer(withdraw)).rejects.toThrow('Cross-chain transfer execution')
    isCrossChain = false
    await expect(estimateDirectTransfer(withdraw)).rejects.toThrow('Cross-chain transfer execution')
    expect(discarded).toEqual([quoteHandle, quoteHandle, quoteHandle, quoteHandle])
  } finally {
    globalThis.chrome = originalChrome
  }
})

test('estimates a same-chain native value transfer and keeps token calldata on the contract estimator', async () => {
  const ethereum = nativeDepositAsset('eip155:1')
  const sender = `0x${'1'.repeat(40)}`
  const recipient = `0x${'2'.repeat(40)}`
  const amountIn = '10000000000000000'
  const quoteHandle = 'same-chain-deposit-quote'
  const token = {
    asset: {
      asset: {
        id: `eip155:1/erc20:0x${'a'.repeat(40)}`,
        chainId: 'eip155:1',
        namespace: 'erc20',
        reference: `0x${'a'.repeat(40)}`,
        kind: 'token'
      },
      metadata: { symbol: 'USDC', decimals: 6 },
      balance: { totalRaw: '0', mainRaw: '0', privateRaw: '0' }
    }
  }
  const fee = {
    chainId: 'eip155:1',
    maximumFeeWei: '21000',
    maxFeePerGasWei: '1',
    maxPriorityFeePerGasWei: '0',
    gasLimit: '21000'
  }
  let calldata = '0x'
  let executionKind = 'evm-transaction'
  let failEstimate = false
  const feeTypes = []
  const originalChrome = globalThis.chrome
  globalThis.chrome = {
    runtime: {
      sendMessage: async message => {
        if (message.type === 'GET_RHEA_SWAP_TOKENS') {
          return { result: { tokens: [], failedChainIds: [] } }
        }
        if (message.type === 'QUOTE_RHEA_SWAP') {
          return {
            result: {
              quoteHandle,
              recipient,
              estimatedOut: '9900000000000000',
              minAmountOut: '9800000000000000',
              router: 'nearintents',
              receivedAt: 1,
              expiresAt: null
            }
          }
        }
        if (message.type === 'PREPARE_RHEA_SWAP') {
          return {
            result: {
              quoteHandle,
              recipient,
              estimatedOut: '9900000000000000',
              minAmountOut: '9800000000000000',
              router: 'nearintents',
              receivedAt: 1,
              expiresAt: null,
              executionId: 'same-chain-deposit-execution',
              isCrossChain: false,
              fromChain: '1',
              toChain: '1',
              tokenIn: message.request?.tokenIn ?? {
                chain: '1',
                address: '0x0000000000000000000000000000000000000000'
              },
              tokenOut: message.request?.tokenOut ?? {
                chain: '1',
                address: '0x0000000000000000000000000000000000000000'
              },
              amountIn,
              execution: {
                kind: executionKind,
                chain: '1',
                approvalRequired: false,
                target: null,
                amountRaw: amountIn
              }
            }
          }
        }
        if (message.type === 'GET_RHEA_SWAP_EVM_PLAN') {
          return {
            result: {
              quoteHandle,
              executionId: 'same-chain-deposit-execution',
              transaction: {
                chainId: 1,
                from: sender,
                to: recipient,
                value: amountIn,
                data: calldata
              },
              approval: null
            }
          }
        }
        if (
          message.type === 'ESTIMATE_EVM_TRANSFER_FEE' ||
          message.type === 'ESTIMATE_EVM_CONTRACT_CALL_FEE'
        ) {
          feeTypes.push(message.type)
          if (failEstimate) return { error: 'fee unavailable' }
          return { result: fee }
        }
        if (message.type === 'DISCARD_RHEA_SWAP') return { success: true }
        throw new Error(`Unexpected runtime message ${message.type}`)
      }
    }
  }
  const input = {
    ...ethereum,
    nativeFeeAsset: ethereum.asset,
    amountRaw: amountIn,
    sender,
    recipient,
    executionMode: 'main',
    slippageBps: 100,
    quoteMode: 'fast',
    signal: new AbortController().signal
  }
  try {
    await expect(estimateDirectTransfer(input)).resolves.toMatchObject({
      routeFeeRaw: '100000000000000',
      sourceNetworkFee: { raw: '21000', symbol: 'ETH', decimals: 18 }
    })
    expect(feeTypes).toEqual(['ESTIMATE_EVM_TRANSFER_FEE'])

    calldata = '0x1234'
    feeTypes.length = 0
    await expect(estimateDirectTransfer({ ...input, asset: token.asset })).resolves.toMatchObject({
      sourceNetworkFee: { raw: '21000', symbol: 'ETH', decimals: 18 }
    })
    expect(feeTypes).toEqual(['ESTIMATE_EVM_CONTRACT_CALL_FEE'])

    executionKind = 'evm-signature'
    calldata = '0x'
    feeTypes.length = 0
    const signed = await estimateDirectTransfer(input)
    expect(signed.routeFeeRaw).toBe('100000000000000')
    expect(signed.sourceNetworkFee).toBeUndefined()
    expect(feeTypes).toEqual([])

    executionKind = 'evm-transaction'
    failEstimate = true
    const quoted = await estimateDirectTransfer(input)
    expect(quoted.routeFeeRaw).toBe('100000000000000')
    expect(quoted.sourceNetworkFee).toBeUndefined()
  } finally {
    globalThis.chrome = originalChrome
  }
})

test('shows NEAR prepaid gas on direct transfers without using the native hold as the fee', async () => {
  const sender = 'alice.near'
  const recipient = 'bob.near'
  const amountIn = '1000'
  const quoteHandle = 'near-direct-quote'
  const chain = {
    chain: {
      id: 'near:mainnet',
      family: 'near',
      capabilities: { transaction: { status: 'available' } }
    }
  }
  const near = {
    chain,
    asset: {
      asset: {
        id: 'near:mainnet/slip44:397',
        chainId: 'near:mainnet',
        namespace: 'slip44',
        reference: '397',
        kind: 'native'
      },
      metadata: { symbol: 'NEAR', decimals: 24 },
      balance: { totalRaw: '0', mainRaw: '0', privateRaw: '0' }
    }
  }
  const usdt = {
    chain,
    asset: {
      asset: {
        id: 'near:mainnet/nep141:usdt.tether-token.near',
        chainId: 'near:mainnet',
        namespace: 'nep141',
        reference: 'usdt.tether-token.near',
        kind: 'token'
      },
      metadata: { symbol: 'USDT', decimals: 6 },
      balance: { totalRaw: '0', mainRaw: '0', privateRaw: '0' }
    }
  }
  const catalogToken = (assetId, address, symbol, decimals) => ({
    assetId,
    blockchain: 'near',
    contractAddress: address,
    decimals,
    icon: null,
    price: 1,
    priceUpdatedAt: '2026-09-02T00:00:00.000Z',
    symbol,
    rheaChainId: 'near',
    tokenListChainId: 900001,
    rheaAddress: address,
    isNative: false,
    sources: ['nearintents']
  })
  const messages = []
  let quoted = null
  const originalChrome = globalThis.chrome
  globalThis.chrome = {
    runtime: {
      sendMessage: async message => {
        messages.push(message.type)
        if (message.type === 'GET_RHEA_SWAP_TOKENS') {
          return {
            result: {
              tokens: [
                catalogToken('nep141:wrap.near', 'wrap.near', 'wNEAR', 24),
                catalogToken('nep141:usdt.tether-token.near', 'usdt.tether-token.near', 'USDT', 6)
              ],
              failedChainIds: []
            }
          }
        }
        if (message.type === 'QUOTE_RHEA_SWAP') {
          quoted = message.request
          return {
            result: {
              quoteHandle,
              recipient,
              estimatedOut: '900',
              minAmountOut: '850',
              router: 'nearintents',
              receivedAt: 1,
              expiresAt: null
            }
          }
        }
        if (message.type === 'PREPARE_RHEA_SWAP') {
          return {
            result: {
              quoteHandle,
              recipient,
              estimatedOut: '900',
              minAmountOut: '850',
              router: 'nearintents',
              receivedAt: 1,
              expiresAt: null,
              executionId: 'near-direct-execution',
              isCrossChain: false,
              fromChain: 'near',
              toChain: 'near',
              tokenIn: quoted.tokenIn,
              tokenOut: quoted.tokenOut,
              amountIn,
              execution: {
                kind: 'near-transaction-batch',
                chain: 'near',
                approvalRequired: false,
                target: null,
                amountRaw: amountIn
              }
            }
          }
        }
        if (message.type === 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD') {
          return { result: { holdRaw: '2500' } }
        }
        if (message.type === 'READ_RHEA_SWAP_NEAR_NETWORK_FEE') {
          return { result: { networkFeeRaw: '3100' } }
        }
        if (message.type === 'DISCARD_RHEA_SWAP') return { success: true }
        throw new Error(`Unexpected runtime message ${message.type}`)
      }
    }
  }
  const input = {
    nativeFeeAsset: null,
    amountRaw: amountIn,
    sender,
    recipient,
    executionMode: 'main',
    slippageBps: 100,
    quoteMode: 'fast',
    signal: new AbortController().signal
  }
  try {
    const native = await estimateDirectTransfer({ ...input, ...near })
    expect(native).toMatchObject({
      routeFeeRaw: '100',
      nativeHoldRaw: '2500',
      sourceNetworkFee: { raw: '3100', symbol: 'NEAR', decimals: 24 }
    })
    expect(native.nativeHoldRaw).not.toBe(native.sourceNetworkFee.raw)
    expect(messages).toEqual([
      'GET_RHEA_SWAP_TOKENS',
      'QUOTE_RHEA_SWAP',
      'PREPARE_RHEA_SWAP',
      'READ_RHEA_SWAP_NEAR_NATIVE_HOLD',
      'READ_RHEA_SWAP_NEAR_NETWORK_FEE',
      'DISCARD_RHEA_SWAP'
    ])

    messages.length = 0
    const token = await estimateDirectTransfer({ ...input, ...usdt })
    expect(token.nativeHoldRaw).toBeUndefined()
    expect(token.sourceNetworkFee).toEqual({ raw: '3100', symbol: 'NEAR', decimals: 24 })
    expect(messages).toEqual([
      'QUOTE_RHEA_SWAP',
      'PREPARE_RHEA_SWAP',
      'READ_RHEA_SWAP_NEAR_NETWORK_FEE',
      'DISCARD_RHEA_SWAP'
    ])
  } finally {
    globalThis.chrome = originalChrome
  }
})

test('keeps the selected Shield withdrawal token when choosing its network', () => {
  const option = (chainId, symbol) => ({
    chain: { chain: { id: chainId } },
    asset: {
      asset: { id: `${chainId}/${symbol}` },
      metadata: { symbol, name: symbol }
    }
  })
  const baseUsdc = option('eip155:8453', 'USDC')
  const baseEth = option('eip155:8453', 'ETH')
  const arbitrumUsdc = option('eip155:42161', 'USDC')
  const polygonEth = option('eip155:137', 'ETH')
  const options = [baseUsdc, baseEth, arbitrumUsdc, polygonEth]

  expect(selectShieldWithdrawDestinationForNetwork(options, baseUsdc, 'eip155:8453')).toBe(baseUsdc)
  expect(selectShieldWithdrawDestinationForNetwork(options, baseUsdc, 'eip155:42161')).toBe(
    arbitrumUsdc
  )
  expect(selectShieldWithdrawDestinationForNetwork(options, baseUsdc, 'eip155:137')).toBeNull()
})

test('defaults Shield withdrawal to the highest USD balance or Ethereum USDC when empty', () => {
  const usdcContract = getEvmNetworkConfigs('mainnet')
    .find(config => config.chainId === 'eip155:1')
    .usdcContract.toLowerCase()
  const option = (chainId, reference, protocolAssetId, decimals) => ({
    chain: { chain: { id: chainId } },
    asset: {
      asset: { id: `${chainId}/erc20:${reference}`, chainId, namespace: 'erc20', reference },
      metadata: { decimals }
    },
    managed: { protocolAssetId }
  })
  const baseUsdc = option('eip155:8453', `0x${'1'.repeat(40)}`, 'base-usdc', 6)
  const ethereumUsdc = option('eip155:1', usdcContract, 'ethereum-usdc', 6)
  const ethereumOther = option('eip155:1', `0x${'2'.repeat(40)}`, 'other', 18)
  const options = [baseUsdc, ethereumOther, ethereumUsdc]
  const balances = [
    { tokenId: 'base-usdc', available: '10000000' },
    { tokenId: 'other', available: '1000000000000000000' },
    { tokenId: 'ethereum-usdc', available: '2000000' }
  ]
  const quotes = [
    { assetId: baseUsdc.asset.asset.id, priceUsd: '1' },
    { assetId: ethereumOther.asset.asset.id, priceUsd: '20' }
  ]

  expect(selectDefaultShieldWithdrawSource(options, balances, { quotes }, 'mainnet')).toBe(
    ethereumOther
  )
  expect(
    selectDefaultShieldWithdrawSource(
      options,
      balances,
      {
        quotes: [...quotes, { assetId: ethereumUsdc.asset.asset.id, priceUsd: '15' }]
      },
      'mainnet'
    )
  ).toBe(ethereumUsdc)
  expect(selectDefaultShieldWithdrawSource(options, balances, null, 'mainnet')).toBe(baseUsdc)
  expect(
    selectDefaultShieldWithdrawSource(
      options,
      balances.map(balance => ({ ...balance, available: '0' })),
      null,
      'mainnet'
    )
  ).toBe(ethereumUsdc)
})

test('uses independently held Shield tokens without adding them to Public assets', () => {
  const chain = createInitialProductChainRegistry('mainnet').resolve('eip155:1')
  const sourceId = `eip155:1/erc20:0x${'1'.repeat(40)}`
  const destinationId = `eip155:1/erc20:0x${'2'.repeat(40)}`
  const sourceProtocolId = 'nep141:trial.omft.near'
  const destinationProtocolId = 'nep141:other.omft.near'
  const managed = [
    {
      assetId: sourceId,
      chainId: 'eip155:1',
      protocolAssetId: sourceProtocolId,
      namespace: 'erc20',
      reference: `0x${'1'.repeat(40)}`,
      blockchain: 'eth',
      symbol: 'TRIAL',
      decimals: 6,
      management: 'evm'
    },
    {
      assetId: destinationId,
      chainId: 'eip155:1',
      protocolAssetId: destinationProtocolId,
      namespace: 'erc20',
      reference: `0x${'2'.repeat(40)}`,
      blockchain: 'eth',
      symbol: 'OTHER',
      decimals: 18,
      management: 'evm'
    }
  ]
  const tokens = managed.map(asset => ({
    assetId: asset.protocolAssetId,
    blockchain: asset.blockchain,
    symbol: asset.symbol,
    decimals: asset.decimals
  }))
  const model = {
    scope: { keyDomainId: 'wallet', accountId: 'account' },
    status: 'ready',
    chains: [{ chain, status: 'ready', assets: [], errorCodes: [] }],
    assets: [],
    ignoredAssetCount: 0,
    confidential: {
      status: 'ready',
      assets: [
        {
          tokenId: sourceProtocolId,
          protocolAssetId: sourceProtocolId,
          availableRaw: '1500000',
          assetId: sourceId,
          chainId: 'eip155:1',
          decimals: 6
        }
      ]
    }
  }
  const options = listShieldFundingAssets(model, managed, tokens, 'mainnet')
  const balances = shieldPortfolioBalances(model)
  const sources = shieldFundingSources(options, balances)
  expect(model.assets).toHaveLength(0)
  expect(sources.map(item => item.asset.asset.id)).toEqual([sourceId])
  const publicProjection = {
    ...sources[0],
    asset: {
      ...sources[0].asset,
      balance: { ...sources[0].asset.balance, confidentialRaw: undefined }
    }
  }
  expect(
    selectShieldTransferAssetId({
      assets: [publicProjection],
      eligibleChainIds: ['eip155:1'],
      managedAssets: managed,
      catalogTokens: tokens,
      network: 'mainnet',
      from: 'shield',
      shieldBalances: balances,
      preferredAssetId: sourceId
    })
  ).toBe(sourceId)
  const zcash = {
    chain: { chain: { id: ZCASH_CHAIN_IDS.mainnet, family: 'zcash' } },
    asset: {
      asset: { id: `${ZCASH_CHAIN_IDS.mainnet}/slip44:133`, chainId: ZCASH_CHAIN_IDS.mainnet },
      balance: { totalRaw: '100000000', transparentRaw: '0', shieldedRaw: '100000000' }
    }
  }
  const move = { from: 'shield', to: 'private', eligibleChainIds: ['eip155:1'] }
  expect(selectDefaultTransferAssetId({ ...move, assets: [zcash, ...sources] })).toBe(sourceId)
  expect(selectDefaultTransferAssetId({ ...move, assets: [zcash] })).toBeNull()
  expect(
    selectDefaultTransferAssetId({ ...move, assets: sources, eligibleChainIds: [] })
  ).toBeNull()
  expect(options.map(item => item.asset.asset.id)).toContain(destinationId)
  expect(
    buildShieldSwapRequest({
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      from: sources[0],
      to: options.find(item => item.asset.asset.id === destinationId),
      amount: '1.25',
      balances,
      slippageBps: 50
    })
  ).toMatchObject({
    source: { assetId: sourceId, protocolAssetId: sourceProtocolId, amountRaw: '1250000' },
    destination: { assetId: destinationId, protocolAssetId: destinationProtocolId }
  })
  const unfundedSwap = {
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    from: sources[0],
    to: options.find(item => item.asset.asset.id === destinationId),
    amount: '1.25',
    balances: [],
    slippageBps: 50
  }
  expect(buildShieldSwapPreviewRequest(unfundedSwap).source.amountRaw).toBe('1250000')
  expect(() => buildShieldSwapRequest(unfundedSwap)).toThrow('Shield swap is unavailable')
  expect(
    listShieldFundingAssets(
      {
        ...model,
        confidential: {
          ...model.confidential,
          assets: [{ ...model.confidential.assets[0], decimals: 18 }]
        }
      },
      managed,
      tokens,
      'mainnet'
    ).map(item => item.asset.asset.id)
  ).not.toContain(sourceId)

  const zcashAssetId = `${ZCASH_CHAIN_IDS.mainnet}/slip44:133`
  const zcashProtocolId = 'nep141:zec.omft.near'
  const withZcash = {
    ...model,
    confidential: {
      status: 'ready',
      assets: [
        ...model.confidential.assets,
        { tokenId: zcashProtocolId, protocolAssetId: zcashProtocolId, availableRaw: '140000' }
      ]
    }
  }
  const withZcashOptions = listShieldFundingAssets(
    withZcash,
    managed,
    [...tokens, { assetId: zcashProtocolId, blockchain: 'zec', symbol: 'ZEC', decimals: 8 }],
    'mainnet'
  )
  const zcashSource = shieldFundingSources(
    withZcashOptions,
    shieldPortfolioBalances(withZcash)
  ).find(item => item.asset.asset.id === zcashAssetId)
  expect(zcashSource?.asset.balance.confidentialRaw).toBe('140000')
  const sendRoutes = createShieldSendRoutes(withZcashOptions, 'mainnet')
  expect(sendRoutes.networks.map(chain => chain.id)).toContain(ZCASH_CHAIN_IDS.mainnet)
  expect(sendRoutes.getDestination(sources[0], ZCASH_CHAIN_IDS.mainnet)).toBeNull()
  expect(sendRoutes.getDestination(zcashSource, 'eip155:8453')).toBeNull()
  expect(
    selectDefaultShieldWithdrawSource(
      sendRoutes.getSources(ZCASH_CHAIN_IDS.mainnet),
      balances,
      null,
      'mainnet'
    )
  ).toBe(zcashSource)
  const zcashRecipient = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
  const unshieldZec = buildFixedShieldFundsRequest({
    ...zcashSource,
    direction: 'unshield',
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    amountRaw: '120000',
    slippageBps: 50,
    ownTransparentAddress: zcashRecipient
  })
  expect(unshieldZec).toMatchObject({
    purpose: 'move',
    externalRecipient: zcashRecipient,
    source: { assetId: zcashAssetId },
    destination: { assetId: zcashAssetId }
  })
  const reviewedRecipient = {
    purpose: 'move',
    destinationAddress: zcashRecipient,
    externalRecipient: zcashRecipient
  }
  expect(matchesFixedShieldFundsRecipient(reviewedRecipient, unshieldZec, zcashRecipient)).toBe(
    true
  )
  expect(
    matchesFixedShieldFundsRecipient(
      { ...reviewedRecipient, destinationAddress: zcashRecipient.toLowerCase() },
      unshieldZec,
      zcashRecipient
    )
  ).toBe(false)
  const nativeZecSwap = buildShieldSwapRequest({
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    from: sources[0],
    to: withZcashOptions.find(item => item.asset.asset.id === zcashAssetId),
    amount: '1.25',
    balances,
    slippageBps: 50,
    nativeZecRecipient: zcashRecipient
  })
  expect(nativeZecSwap).toMatchObject({
    purpose: 'native-zec-swap',
    operation: 'withdraw',
    sourceDomain: 'shield',
    destinationDomain: 'public',
    externalRecipient: zcashRecipient,
    destination: { assetId: zcashAssetId, protocolAssetId: zcashProtocolId }
  })
  const nativeZecReview = {
    operation: 'withdraw',
    purpose: 'native-zec-swap',
    sourceDomain: 'shield',
    destinationDomain: 'public',
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    sourceAmountRaw: nativeZecSwap.source.amountRaw,
    slippageBps: 50,
    withdrawCount: 1,
    requiresDeposit: false,
    sourceAddress: `0x${'1'.repeat(40)}`,
    externalRecipient: zcashRecipient,
    destinationAddress: zcashRecipient
  }
  expect(matchesShieldSwapReview(nativeZecReview, nativeZecSwap)).toBe(true)
  expect(
    matchesShieldSwapReview(
      { ...nativeZecReview, destinationAddress: zcashRecipient.toLowerCase() },
      nativeZecSwap
    )
  ).toBe(false)
  expect(
    listShieldSendDestinations(zcashSource, withZcashOptions, 'mainnet').map(
      item => item.asset.asset.id
    )
  ).toContain(zcashAssetId)
  expect(
    buildExternalShieldWithdrawRequest({
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      amountRaw: '100000',
      recipient: zcashRecipient,
      source: zcashSource,
      destination: zcashSource,
      slippageBps: 50
    })
  ).toMatchObject({
    destination: { chainId: ZCASH_CHAIN_IDS.mainnet, protocolAssetId: zcashProtocolId },
    externalRecipient: zcashRecipient
  })
  expect(() =>
    buildExternalShieldWithdrawRequest({
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      amountRaw: '100000',
      recipient: `0x${'3'.repeat(40)}`,
      source: zcashSource,
      destination: zcashSource,
      slippageBps: 50
    })
  ).toThrow('Shield withdrawal is unavailable')
  expect(() =>
    buildExternalShieldWithdrawRequest({
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      amountRaw: '100000',
      recipient: `0x${'3'.repeat(40)}`,
      source: zcashSource,
      destination: withZcashOptions.find(item => item.asset.asset.id === destinationId),
      slippageBps: 50
    })
  ).toThrow('Shield withdrawal is unavailable')
})

test('binds a Shield ETH Move to the selected EVM destination asset', () => {
  const chains = createInitialProductChainRegistry('mainnet')
  const ethereum = chains.resolve('eip155:1')
  const base = chains.resolve('eip155:8453')
  const fakeAssetId = `eip155:8453/erc20:0x${'a'.repeat(40)}`
  const fakeProtocolId = 'nep141:fake-eth.omft.near'
  const model = {
    chains: [ethereum, base].map(chain => ({ chain, status: 'ready', assets: [], errorCodes: [] })),
    assets: [],
    confidential: {
      status: 'ready',
      assets: [
        {
          tokenId: 'nep141:eth.omft.near',
          protocolAssetId: 'nep141:eth.omft.near',
          availableRaw: '1000000000000000000'
        }
      ]
    }
  }
  const managed = [
    {
      assetId: fakeAssetId,
      chainId: 'eip155:8453',
      protocolAssetId: fakeProtocolId,
      blockchain: 'base',
      symbol: 'ETH',
      decimals: 18,
      management: 'evm'
    }
  ]
  const tokens = [
    { assetId: 'nep141:eth.omft.near', blockchain: 'eth', symbol: 'ETH', decimals: 18 },
    { assetId: 'nep141:base.omft.near', blockchain: 'base', symbol: 'ETH', decimals: 18 },
    { assetId: fakeProtocolId, blockchain: 'base', symbol: 'ETH', decimals: 18 }
  ]
  const options = listShieldFundingAssets(model, managed, tokens, 'mainnet')
  const source = options.find(item => item.asset.asset.id === 'eip155:1/slip44:60')
  const destination = options.find(item => item.asset.asset.id === 'eip155:8453/slip44:60')
  expect(source).toBeDefined()
  expect(destination).toBeDefined()
  expect(
    listShieldMoveDestinations(source, options, 'mainnet').map(item => item.asset.asset.id)
  ).toEqual([source.asset.asset.id, destination.asset.asset.id])
  expect(destination.asset.metadata.decimals).toBe(18)

  const input = {
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    from: 'shield',
    to: 'private',
    method: 'directly',
    amountRaw: '1000000000000000000',
    asset: source.asset,
    chain: source.chain,
    managed: source.managed,
    slippageBps: 125
  }
  expect(
    buildShieldTransferRequest({ ...input, destination, dedupKey: 'move:attempt-1' })
  ).toMatchObject({
    operation: 'withdraw',
    dedupKey: 'move:attempt-1',
    slippageBps: 125,
    sourceDomain: 'shield',
    destinationDomain: 'private',
    source: {
      chainId: 'eip155:1',
      assetId: 'eip155:1/slip44:60',
      protocolAssetId: 'nep141:eth.omft.near',
      amountRaw: '1000000000000000000'
    },
    destination: {
      chainId: 'eip155:8453',
      assetId: 'eip155:8453/slip44:60',
      protocolAssetId: 'nep141:base.omft.near'
    }
  })
  expect(buildShieldTransferRequest(input).destination).toEqual({
    chainId: 'eip155:1',
    chainName: 'eth',
    assetId: 'eip155:1/slip44:60',
    protocolAssetId: 'nep141:eth.omft.near'
  })
  const fixedUnshield = buildFixedShieldFundsRequest({
    ...input,
    direction: 'unshield',
    destination
  })
  expect(fixedUnshield).toMatchObject({
    sourceDomain: 'shield',
    destinationDomain: 'public',
    destination: {
      chainId: source.chain.chain.id,
      assetId: source.asset.asset.id,
      protocolAssetId: source.managed.protocolAssetId
    }
  })
  const incognitoAddress = `0x${'2'.repeat(40)}`
  const publicAddress = `0x${'3'.repeat(40)}`
  const incognitoUnshield = buildFixedShieldFundsRequest({
    ...input,
    direction: 'unshield',
    accountDomain: 'private'
  })
  expect(incognitoUnshield).toMatchObject({
    sourceDomain: 'shield',
    destinationDomain: 'private',
    destination: fixedUnshield.destination
  })
  expect(
    matchesFixedShieldFundsRecipient(
      { destinationAddress: incognitoAddress },
      incognitoUnshield,
      incognitoAddress
    )
  ).toBe(true)
  expect(
    matchesFixedShieldFundsRecipient(
      { destinationAddress: publicAddress },
      incognitoUnshield,
      incognitoAddress
    )
  ).toBe(false)
  const incognitoShield = buildFixedShieldFundsRequest({
    ...input,
    direction: 'shield',
    accountDomain: 'private',
    slippageBps: 1
  })
  expect(incognitoShield).toMatchObject({
    sourceDomain: 'private',
    destinationDomain: 'shield',
    slippageBps: 1
  })
  expect(
    matchesFixedShieldFundsRecipient(
      { sourceAddress: publicAddress },
      incognitoShield,
      incognitoAddress
    )
  ).toBe(false)
  const fake = options.find(item => item.asset.asset.id === fakeAssetId)
  expect(fake).toBeDefined()
  const sendInput = {
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    amountRaw: input.amountRaw,
    recipient: `0x${'3'.repeat(40)}`,
    source,
    destination,
    slippageBps: 50
  }
  expect(buildExternalShieldWithdrawRequest(sendInput)).toMatchObject({
    operation: 'withdraw',
    externalRecipient: sendInput.recipient,
    source: { assetId: source.asset.asset.id, amountRaw: input.amountRaw },
    destination: { assetId: destination.asset.asset.id }
  })
  expect(buildExternalShieldWithdrawRequest({ ...sendInput, destination: source })).toMatchObject({
    destination: { assetId: source.asset.asset.id }
  })
  expect(() => buildExternalShieldWithdrawRequest({ ...sendInput, destination: fake })).toThrow(
    'Shield withdrawal is unavailable'
  )
  expect(() => buildShieldTransferRequest({ ...input, destination: fake })).toThrow(
    'Shield transfer is unavailable'
  )
  expect(() => buildShieldTransferRequest({ ...input, method: 'cluster', destination })).toThrow(
    'Shield transfer is unavailable'
  )
  expect(() => buildShieldTransferRequest({ ...input, method: 'cluster' })).toThrow(
    'Shield transfer is unavailable'
  )
})

test('lists official cross-network USDC destinations from the managed catalog', () => {
  const chains = createInitialProductChainRegistry('mainnet')
  const sourceProtocolId = 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near'
  const destinationProtocolId = 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near'
  const sourceAssetId = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
  const destinationAssetId = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
  const tokens = [
    {
      assetId: sourceProtocolId,
      blockchain: 'eth',
      contractAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      symbol: 'USDC',
      decimals: 6
    },
    {
      assetId: destinationProtocolId,
      blockchain: 'base',
      contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      symbol: 'USDC',
      decimals: 6
    }
  ]
  const managed = resolveManagedIntentsAssets(tokens, 'mainnet', getEvmNetworkConfigs('mainnet'))
  const model = {
    chains: ['eip155:1', 'eip155:8453'].map(id => ({
      chain: chains.resolve(id),
      status: 'ready',
      assets: [],
      errorCodes: []
    })),
    assets: [],
    confidential: {
      status: 'ready',
      assets: [
        { tokenId: sourceProtocolId, protocolAssetId: sourceProtocolId, availableRaw: '20000' }
      ]
    }
  }
  const options = listShieldFundingAssets(model, managed, tokens, 'mainnet')
  const moveAssets = options.map(({ asset, chain }) => ({ asset, chain }))
  const selectMoveAsset = (eligibleChainIds, preferredAssetId = null, catalog = managed) =>
    selectShieldTransferAssetId({
      assets: moveAssets,
      eligibleChainIds,
      managedAssets: catalog,
      catalogTokens: tokens,
      network: 'mainnet',
      from: 'public',
      preferredAssetId
    })
  expect(selectMoveAsset(['eip155:1', 'eip155:8453'])).toBe(sourceAssetId)
  expect(selectMoveAsset(['eip155:1', 'eip155:8453'], destinationAssetId)).toBe(destinationAssetId)
  expect(selectMoveAsset(['eip155:1', 'eip155:8453'], 'eip155:10/slip44:60')).toBe(sourceAssetId)
  expect(selectMoveAsset(['eip155:8453'])).toBe(destinationAssetId)
  expect(selectMoveAsset(['eip155:1', 'eip155:8453'], null, [])).toBeNull()
  const fundedBase = moveAssets.map(item =>
    item.asset.asset.id === destinationAssetId
      ? {
          ...item,
          asset: {
            ...item.asset,
            balance: {
              ...item.asset.balance,
              totalRaw: '25000',
              mainRaw: '25000',
              privateRaw: '0'
            }
          }
        }
      : item
  )
  expect(
    selectShieldTransferAssetId({
      assets: fundedBase,
      eligibleChainIds: ['eip155:1', 'eip155:8453'],
      managedAssets: managed,
      catalogTokens: tokens,
      network: 'mainnet',
      from: 'public',
      preferredAssetId: sourceAssetId
    })
  ).toBe(destinationAssetId)
  const source = options.find(item => item.asset.asset.id === sourceAssetId)
  expect(source).toBeDefined()
  expect(
    listShieldMoveDestinations(source, options, 'mainnet').map(item => item.asset.asset.id)
  ).toEqual([sourceAssetId, destinationAssetId])
  const destination = options.find(item => item.asset.asset.id === destinationAssetId)
  expect(destination.asset.metadata.decimals).toBe(6)
  const currentBridge = {
    ...destination,
    managed: { ...destination.managed, protocolAssetId: 'nep245:current-bridge:base-usdc' }
  }
  expect(listShieldSendDestinations(source, [currentBridge], 'mainnet')).toEqual([currentBridge])
  expect(
    buildExternalShieldWithdrawRequest({
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      source,
      destination: currentBridge,
      amountRaw: '10000',
      recipient: `0x${'3'.repeat(40)}`,
      slippageBps: 50
    }).destination.protocolAssetId
  ).toBe(currentBridge.managed.protocolAssetId)
  const bnbTokens = [
    ...tokens.map(token => ({ ...token, coingeckoId: 'usd-coin' })),
    {
      assetId: 'nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near',
      blockchain: 'bsc',
      contractAddress: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
      symbol: 'USDC',
      decimals: 18,
      coingeckoId: 'usd-coin'
    },
    {
      assetId: 'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near',
      blockchain: 'bsc',
      contractAddress: '0x55d398326f99059ff775485246999027b3197955',
      symbol: 'USDT',
      decimals: 18,
      coingeckoId: 'tether'
    }
  ]
  const sendOptions = listShieldFundingAssets(
    {
      ...model,
      chains: [
        ...model.chains,
        { chain: chains.resolve('eip155:56'), status: 'ready', assets: [], errorCodes: [] }
      ]
    },
    resolveManagedIntentsAssets(bnbTokens, 'mainnet', getEvmNetworkConfigs('mainnet')),
    bnbTokens,
    'mainnet'
  )
  const sendSource = sendOptions.find(item => item.asset.asset.id === sourceAssetId)
  const sendRoutes = createShieldSendRoutes(sendOptions, 'mainnet')
  expect(sendRoutes.getDestination(sendSource, 'eip155:8453')?.asset.asset.id).toBe(
    destinationAssetId
  )
  expect(
    listShieldSendDestinations(sendSource, sendOptions, 'mainnet').map(item => item.asset.asset.id)
  ).toEqual([
    sourceAssetId,
    destinationAssetId,
    'eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
  ])
  expect(
    buildShieldTransferRequest({
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      from: 'shield',
      to: 'public',
      method: 'directly',
      amountRaw: '10000',
      asset: source.asset,
      chain: source.chain,
      managed: source.managed,
      slippageBps: 50,
      destination
    })
  ).toMatchObject({
    source: { protocolAssetId: sourceProtocolId, amountRaw: '10000' },
    destination: { chainId: 'eip155:8453', protocolAssetId: destinationProtocolId }
  })
})

test('includes funded public NEAR in the Shield picker without changing EVM selection', () => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  try {
    const nearAssetId = 'near:mainnet/slip44:397'
    const chains = createInitialProductChainRegistry('mainnet')
    const nearChain = {
      chain: chains.resolve('near:mainnet'),
      status: 'ready',
      assets: [],
      errorCodes: []
    }
    const tokens = [
      {
        assetId: 'nep141:wrap.near',
        blockchain: 'near',
        symbol: 'NEAR',
        decimals: 24
      }
    ]
    const nearAsset = mainRaw => ({
      asset: {
        asset: {
          id: nearAssetId,
          chainId: 'near:mainnet',
          namespace: 'slip44',
          reference: '397',
          kind: 'native'
        },
        metadata: { name: 'NEAR', symbol: 'NEAR', decimals: 24 },
        balance: { mainRaw, availableRaw: mainRaw, totalRaw: mainRaw }
      },
      chain: nearChain
    })
    const funded = nearAsset('1000000000000000000000000')
    const pickerInput = {
      managedAssets: [],
      catalogTokens: tokens,
      network: 'mainnet',
      from: 'public'
    }
    expect(
      listNearShieldPickerAssets({ ...pickerInput, assets: [funded] }).map(
        item => item.asset.asset.id
      )
    ).toEqual([nearAssetId])
    expect(
      listNearShieldPickerAssets({ ...pickerInput, assets: [nearAsset('0')] }).map(
        item => item.asset.asset.id
      )
    ).toEqual([nearAssetId])
    expect(
      listNearShieldPickerAssets({
        assets: [nearAsset('0')],
        managedAssets: [],
        catalogTokens: tokens,
        network: 'mainnet',
        from: 'shield',
        shieldBalances: [{ tokenId: 'nep141:wrap.near', available: '0' }]
      })
    ).toEqual([])
    expect(
      listNearShieldPickerAssets({
        ...pickerInput,
        assets: [funded],
        catalogTokens: []
      })
    ).toEqual([])
    expect(
      listNearShieldPickerAssets({
        assets: [nearAsset('0')],
        managedAssets: [],
        catalogTokens: tokens,
        network: 'mainnet',
        from: 'shield',
        shieldBalances: [{ tokenId: 'nep141:wrap.near', available: '5' }]
      }).map(item => item.asset.asset.id)
    ).toEqual([nearAssetId])
    expect(
      selectShieldTransferAssetId({
        assets: [funded],
        eligibleChainIds: [],
        managedAssets: [],
        catalogTokens: tokens,
        network: 'mainnet',
        from: 'public'
      })
    ).toBe(nearAssetId)

    const ethereumId = 'eip155:1'
    const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const usdcAssetId = `${ethereumId}/erc20:${usdc}`
    const usdcProtocolId = `nep141:eth-${usdc}.omft.near`
    const evmTokens = [
      {
        assetId: usdcProtocolId,
        blockchain: 'eth',
        contractAddress: usdc,
        symbol: 'USDC',
        decimals: 6
      }
    ]
    const managed = resolveManagedIntentsAssets(
      evmTokens,
      'mainnet',
      getEvmNetworkConfigs('mainnet')
    )
    const evmChain = {
      chain: chains.resolve(ethereumId),
      status: 'ready',
      assets: [],
      errorCodes: []
    }
    const model = {
      chains: [evmChain],
      assets: [],
      confidential: { status: 'ready', assets: [] }
    }
    const [usdcOption] = listShieldFundingAssets(model, managed, evmTokens, 'mainnet')
    expect(
      selectShieldTransferAssetId({
        assets: [{ ...usdcOption, chain: evmChain }, funded],
        eligibleChainIds: [ethereumId],
        managedAssets: managed,
        catalogTokens: [...evmTokens, ...tokens],
        network: 'mainnet',
        from: 'public'
      })
    ).toBe(usdcAssetId)
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('builds a direct NEAR USDT Shield request and keeps wNEAR on cluster', () => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  try {
    const chains = createInitialProductChainRegistry('mainnet')
    const chain = {
      chain: chains.resolve('near:mainnet'),
      status: 'ready',
      assets: [],
      errorCodes: []
    }
    const holding = (assetId, reference, kind, protocolAssetId, symbol, decimals) => ({
      asset: {
        asset: {
          id: assetId,
          chainId: 'near:mainnet',
          namespace: kind === 'native' ? 'slip44' : 'nep141',
          reference,
          kind
        },
        metadata: { name: symbol, symbol, decimals }
      },
      chain,
      managed: {
        assetId,
        chainId: 'near:mainnet',
        protocolAssetId,
        blockchain: 'near'
      }
    })
    const usdt = holding(
      'near:mainnet/nep141:usdt.tether-token.near',
      'usdt.tether-token.near',
      'token',
      'nep141:usdt.tether-token.near',
      'USDT',
      6
    )
    const near = holding('near:mainnet/slip44:397', '397', 'native', 'nep141:wrap.near', 'NEAR', 24)
    const wrapped = holding(
      'near:mainnet/nep141:wrap.near',
      'wrap.near',
      'token',
      'nep141:wrap.near',
      'wNEAR',
      24
    )
    const bridged = holding(
      'near:mainnet/nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
      'eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
      'token',
      'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
      'USDC',
      6
    )
    const request = {
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      amountRaw: '10000',
      slippageBps: 100
    }
    expect(
      buildFixedShieldFundsRequest({
        ...request,
        direction: 'shield',
        asset: usdt.asset,
        chain: usdt.chain,
        managed: usdt.managed
      })
    ).toMatchObject({
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      source: {
        assetId: usdt.managed.assetId,
        protocolAssetId: 'nep141:usdt.tether-token.near',
        amountRaw: '10000'
      },
      destination: { protocolAssetId: 'nep141:usdt.tether-token.near' }
    })
    expect(
      buildShieldTransferRequest({
        ...request,
        from: 'shield',
        to: 'public',
        method: 'directly',
        asset: usdt.asset,
        chain: usdt.chain,
        managed: usdt.managed,
        destination: usdt
      }).operation
    ).toBe('withdraw')
    expect(listShieldMoveDestinations(usdt, [usdt, near], 'mainnet')).toEqual([usdt])
    expect(
      buildShieldTransferRequest({
        ...request,
        from: 'public',
        to: 'shield',
        method: 'directly',
        asset: near.asset,
        chain: near.chain,
        managed: near.managed
      }).source.protocolAssetId
    ).toBe('nep141:wrap.near')
    for (const rejected of [wrapped, bridged]) {
      expect(() =>
        buildShieldTransferRequest({
          ...request,
          from: 'public',
          to: 'shield',
          method: 'directly',
          asset: rejected.asset,
          chain: rejected.chain,
          managed: rejected.managed
        })
      ).toThrow('Shield transfer is unavailable')
    }
    const sendRoutes = createShieldSendRoutes([usdt, near, wrapped, bridged], 'mainnet')
    expect(sendRoutes.networks.map(chain => chain.id)).toEqual(['near:mainnet'])
    expect(sendRoutes.getDestination(usdt, 'near:mainnet')).toBe(usdt)
    expect(sendRoutes.getDestination(near, 'near:mainnet')).toBe(near)
    expect(sendRoutes.getDestination(wrapped, 'near:mainnet')).toBeNull()
    expect(sendRoutes.getDestination(bridged, 'near:mainnet')).toBeNull()
    expect(sendRoutes.getDestination(usdt, 'eip155:1')).toBeNull()
    expect(
      buildExternalShieldWithdrawRequest({
        ...request,
        recipient: 'alice.near',
        source: usdt,
        destination: usdt
      })
    ).toMatchObject({
      operation: 'withdraw',
      externalRecipient: 'alice.near',
      source: {
        chainId: 'near:mainnet',
        protocolAssetId: 'nep141:usdt.tether-token.near'
      },
      destination: {
        chainId: 'near:mainnet',
        protocolAssetId: 'nep141:usdt.tether-token.near'
      }
    })
    expect(() =>
      buildExternalShieldWithdrawRequest({
        ...request,
        recipient: 'alice.near',
        source: wrapped,
        destination: wrapped
      })
    ).toThrow('Shield withdrawal is unavailable')
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})
