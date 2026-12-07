import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  assertNearTransferSigningMatchesPrepared,
  computeNearTransactionFingerprint,
  parsePreparedNearTransfer,
  parsePreparedNearLendingSupply,
  prepareNearNativeTransfer,
  prepareNearTokenTransfer,
  parsePreparedNearTokenTransfer
} from '../../../../src/infrastructure/chains/near/index.ts'
import { createNearLendingSupplyMessage } from '../../../../src/core/chains/near/near-burrow-supply-binding.ts'

const signerId = '00'.repeat(32)
const publicKey = `ed25519:${'1'.repeat(32)}`
const receiverId = 'alice.testnet'
const blockHash = '11111111111111111111111111111111'

function account(accountId, amountRaw = '5000000000000000000000000') {
  return {
    accountId,
    amountRaw,
    lockedRaw: '0',
    storageUsage: 100,
    codeHash: blockHash,
    blockHash,
    blockHeight: 10
  }
}

function smallImplicitCosts() {
  return {
    chainId: 'near:testnet',
    minGasPurchasePriceRaw: '1000000000',
    accountCreationChargeRaw: '7000000000000000000000',
    storageAmountPerByteRaw: '10000000000000000000',
    actionReceiptCreation: { executionGas: '2', sendNotSirGas: '3', sendSirGas: '4' },
    transfer: { executionGas: '5', sendNotSirGas: '6', sendSirGas: '7' },
    createAccount: { executionGas: '8', sendNotSirGas: '9', sendSirGas: '10' },
    addFullAccessKey: { executionGas: '11', sendNotSirGas: '12', sendSirGas: '13' },
    functionCall: { executionGas: '0', sendNotSirGas: '0', sendSirGas: '0' },
    functionCallPerByte: { executionGas: '0', sendNotSirGas: '0', sendSirGas: '0' }
  }
}

function harness(overrides = {}) {
  const calls = []
  const rpc = {
    assertExpectedChain: async () => calls.push('attest'),
    getAccount: async accountId => {
      calls.push(`account:${accountId}`)
      return account(accountId)
    },
    getTransferRecipientAccount: async accountId => {
      calls.push(`recipient:${accountId}`)
      return account(accountId)
    },
    getAccessKey: async (accountId, publicKey) => {
      calls.push(`key:${accountId}:${publicKey}`)
      return {
        accountId,
        publicKey,
        nonce: '41',
        permission: { kind: 'full-access' },
        blockHash,
        blockHeight: 10
      }
    },
    getGasPrice: async () => (calls.push('gas-price'), '100000000'),
    getNativeTransferCostConfig: async () => {
      calls.push('costs')
      return {
        chainId: 'near:testnet',
        minGasPurchasePriceRaw: '1000000000',
        accountCreationChargeRaw: '0',
        storageAmountPerByteRaw: '10000000000000000000',
        actionReceiptCreation: {
          executionGas: '108059500000',
          sendNotSirGas: '108059500000',
          sendSirGas: '108059500000'
        },
        transfer: {
          executionGas: '115123062500',
          sendNotSirGas: '115123062500',
          sendSirGas: '115123062500'
        },
        createAccount: {
          executionGas: '1000',
          sendNotSirGas: '2000',
          sendSirGas: '3000'
        },
        addFullAccessKey: {
          executionGas: '4000',
          sendNotSirGas: '5000',
          sendSirGas: '6000'
        },
        functionCall: {
          executionGas: '0',
          sendNotSirGas: '0',
          sendSirGas: '0'
        },
        functionCallPerByte: {
          executionGas: '0',
          sendNotSirGas: '0',
          sendSirGas: '0'
        }
      }
    },
    ...overrides
  }
  return { rpc, calls }
}

test.describe('NEAR native transfer preparation', () => {
  test('binds the final full-access key nonce and protocol-derived fee to the transaction', async () => {
    const state = harness()
    const prepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId,
      depositYocto: '2000000000000000000000000',
      rpc: state.rpc
    })

    expect(prepared).toEqual({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId,
      depositYocto: '2000000000000000000000000',
      estimatedFeeYocto: '44636512500000000000',
      expectedFeeYocto: '44636512500000000000',
      maximumFeeYocto: '446365125000000000000',
      storageReserveYocto: '1000000000000000000000',
      totalRequiredYocto: '2001446365125000000000000',
      transaction: {
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        receiverId,
        nonce: '42',
        blockHash,
        actions: [{ type: 'transfer', depositYocto: '2000000000000000000000000' }]
      }
    })
    expect(state.calls[0]).toBe('attest')
    expect(state.calls).toContain(`key:${signerId}:${publicKey}`)
    // The recipient is asked about only in the way the Nym policy routes.
    expect(state.calls).toContain(`recipient:${receiverId}`)
    expect(state.calls).not.toContain(`account:${receiverId}`)
    expect(state.calls).not.toContain(`recipient:${signerId}`)

    const fingerprint = await computeNearTransactionFingerprint(prepared.transaction)
    const signing = {
      chainId: prepared.chainId,
      operation: 'transaction',
      execution: { kind: 'internal' },
      summary: {
        schema: 'near.transaction.v1',
        review: { level: 'standard', issues: [] },
        fields: {
          signerId,
          publicKey: prepared.publicKey,
          nonce: '42',
          receiverId,
          blockHash,
          actions: [{ kind: 'transfer', depositYocto: prepared.depositYocto }]
        }
      },
      payloadFingerprint: { digestHex: fingerprint }
    }
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, signing)
    ).resolves.toBeUndefined()
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, {
        ...signing,
        summary: {
          ...signing.summary,
          fields: { ...signing.summary.fields, receiverId: 'mallory.testnet' }
        }
      })
    ).rejects.toThrow(/does not match/)
  })

  test('fails closed for missing accounts, missing or restricted keys, and reserved balance', async () => {
    const cases = [
      {
        code: 'recipient-not-found',
        overrides: { getTransferRecipientAccount: async () => null }
      },
      { code: 'access-key-not-found', overrides: { getAccessKey: async () => null } },
      {
        code: 'access-key-not-full-access',
        overrides: {
          getAccessKey: async (accountId, publicKey) => ({
            accountId,
            publicKey,
            nonce: '1',
            permission: {
              kind: 'function-call',
              allowanceRaw: null,
              receiverId,
              methodNames: []
            },
            blockHash,
            blockHeight: 1
          })
        }
      },
      {
        code: 'insufficient-funds',
        overrides: {
          getAccount: async accountId => account(accountId, '2000000000000000000000000')
        }
      }
    ]
    for (const entry of cases) {
      const state = harness(entry.overrides)
      await expect(
        prepareNearNativeTransfer({
          chainId: 'near:testnet',
          accountIndex: 0,
          signerId,
          publicKey,
          receiverId,
          depositYocto: '2000000000000000000000000',
          rpc: state.rpc
        })
      ).rejects.toMatchObject({ code: entry.code })
    }
  })

  test('prepares a transfer that creates a missing implicit account', async () => {
    const implicitReceiver = 'ab'.repeat(32)
    const state = harness({
      getTransferRecipientAccount: async () => null,
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    const prepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId: implicitReceiver,
      depositYocto: '1',
      rpc: state.rpc
    })

    expect(prepared.transaction.actions).toEqual([{ type: 'transfer', depositYocto: '1' }])
    expect(prepared).toMatchObject({
      receiverId: implicitReceiver,
      depositYocto: '1',
      estimatedFeeYocto: '5600000000',
      expectedFeeYocto: '29000000000',
      maximumFeeYocto: '56000000000',
      storageReserveYocto: '1000000000000000000000',
      totalRequiredYocto: '1000000000056000000001'
    })
  })

  test('charges implicit-account gas when the 64-hex receiver already exists', async () => {
    const implicitReceiver = 'ab'.repeat(32)
    const state = harness({
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    const prepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId: implicitReceiver,
      depositYocto: '1',
      rpc: state.rpc
    })
    expect(prepared).toMatchObject({
      receiverId: implicitReceiver,
      depositYocto: '1',
      estimatedFeeYocto: '5600000000',
      expectedFeeYocto: '5600000000',
      maximumFeeYocto: '56000000000',
      transaction: {
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    })

    const self = harness({
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    const selfPrepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId: signerId,
      depositYocto: '1',
      rpc: self.rpc
    })
    expect(selfPrepared).toMatchObject({
      estimatedFeeYocto: '6000000000',
      expectedFeeYocto: '6000000000',
      maximumFeeYocto: '60000000000',
      transaction: {
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    })
  })

  test('rejects a missing named account and an implicit fee the sender cannot cover', async () => {
    const missingNamed = harness({
      getTransferRecipientAccount: async () => null,
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: missingNamed.rpc
      })
    ).rejects.toMatchObject({ code: 'recipient-not-found' })

    const implicitReceiver = 'ab'.repeat(32)
    const short = harness({
      getAccount: async accountId => account(accountId, '1000000000016000000001'),
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId: implicitReceiver,
        depositYocto: '1',
        rpc: short.rpc
      })
    ).rejects.toMatchObject({ code: 'insufficient-funds' })
  })

  test('supports a verified named signer, rejects an implicit key mismatch and nonce overflow', async () => {
    const state = harness()
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId: 'alice.testnet',
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: state.rpc
      })
    ).resolves.toMatchObject({ signerId: 'alice.testnet', publicKey })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey: 'ed25519:11111111111111111111111111111112',
        receiverId,
        depositYocto: '1',
        rpc: state.rpc
      })
    ).rejects.toThrow(/does not match its public key/)

    const overflow = harness({
      getAccessKey: async (accountId, publicKey) => ({
        accountId,
        publicKey,
        nonce: '18446744073709551615',
        permission: { kind: 'full-access' },
        blockHash,
        blockHeight: 1
      })
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: overflow.rpc
      })
    ).rejects.toThrow(/nonce is exhausted/)
  })

  test('prepares an exact NEP-141 ft_transfer only for a registered recipient', async () => {
    const contractId = 'token.testnet'
    const registrationReads = []
    const state = harness({
      getFungibleTokenBalance: async (requestedContract, accountId) => ({
        contractId: requestedContract,
        accountId,
        amountRaw: '2500000',
        blockHash,
        blockHeight: 10
      }),
      isTransferRecipientRegistered: async (requestedContract, accountId) => {
        registrationReads.push(`${requestedContract}:${accountId}`)
        return true
      }
    })
    const prepared = await prepareNearTokenTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      assetId: 'near:testnet/nep141:token.testnet',
      signerId,
      publicKey,
      recipientId: receiverId,
      contractId,
      amountRaw: '1500000',
      rpc: state.rpc
    })

    expect(registrationReads).toEqual([`${contractId}:${receiverId}`])
    expect(prepared).toMatchObject({
      kind: 'token',
      contractId,
      recipientId: receiverId,
      amountRaw: '1500000',
      transaction: {
        receiverId: contractId,
        actions: [
          {
            type: 'functionCall',
            methodName: 'ft_transfer',
            gas: '30000000000000',
            depositYocto: '1'
          }
        ]
      }
    })
    expect(parsePreparedNearTokenTransfer(structuredClone(prepared))).toEqual(prepared)

    await expect(
      prepareNearTokenTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        assetId: 'near:testnet/nep141:token.testnet',
        signerId,
        publicKey,
        recipientId: receiverId,
        contractId,
        amountRaw: '1',
        rpc: { ...state.rpc, isTransferRecipientRegistered: async () => false }
      })
    ).rejects.toMatchObject({ code: 'recipient-token-account-not-registered' })
  })
})

test.describe('persisted NEAR Lending Supply transfers', () => {
  const encodeArgs = args => Buffer.from(JSON.stringify(args)).toString('base64')
  const legacyPrepared = sourceKind => {
    const native = sourceKind === 'native'
    const recipientId = native ? 'multica.testnet' : 'rhea00000x.multica.testnet'
    const tokenContractId = native ? 'wrap.testnet' : 'token.testnet'
    const amountRaw = native ? '1000000000000000000000000' : '1500000'
    const customRecipientMsg = createNearLendingSupplyMessage({
      accountId: signerId,
      reason: native ? 'BurrowRegisterAndCollateral' : 'BurrowCollateral',
      createsMca: native
    })
    const functionCall = (methodName, args, gas, depositYocto) => ({
      type: 'functionCall',
      methodName,
      args: encodeArgs(args),
      gas,
      depositYocto
    })
    const actions = native
      ? [
          functionCall(
            'storage_deposit',
            { account_id: signerId, registration_only: true },
            '50000000000000',
            '1250000000000000000000'
          ),
          functionCall('near_deposit', {}, '50000000000000', amountRaw),
          functionCall(
            'storage_deposit',
            { account_id: recipientId, registration_only: true },
            '50000000000000',
            '1250000000000000000000'
          )
        ]
      : []
    actions.push(
      functionCall(
        'ft_transfer_call',
        { receiver_id: recipientId, amount: amountRaw, msg: customRecipientMsg },
        '250000000000000',
        '1'
      )
    )
    return {
      kind: 'lending-supply',
      chainId: 'near:testnet',
      accountIndex: 0,
      assetId: native ? 'near:testnet/slip44:397' : 'near:testnet/nep141:token.testnet',
      sourceKind,
      signerId,
      publicKey,
      recipientId,
      tokenContractId,
      amountRaw,
      customRecipientMsg,
      estimatedFeeYocto: native ? '40000000000000000000000' : '25000000000000000000000',
      maximumFeeYocto: native ? '400000000000000000000000' : '250000000000000000000000',
      storageReserveYocto: '1000000000000000000000',
      protocolDepositYocto: native ? '1002500000000000000000001' : '1',
      totalRequiredYocto: native ? '1403500000000000000000001' : '251000000000000000000001',
      transaction: {
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        receiverId: tokenContractId,
        nonce: '42',
        blockHash,
        actions
      }
    }
  }

  test('parses and validates a persisted token Supply transfer for recovery', async () => {
    const prepared = legacyPrepared('token')
    expect(parsePreparedNearTransfer(structuredClone(prepared))).toEqual(prepared)
    const signing = {
      chainId: prepared.chainId,
      operation: 'transaction',
      execution: { kind: 'internal' },
      summary: {
        schema: 'near.transaction.v1',
        review: { level: 'standard', issues: [] },
        fields: {
          signerId,
          publicKey,
          nonce: prepared.transaction.nonce,
          receiverId: prepared.tokenContractId,
          blockHash,
          actions: prepared.transaction.actions.map(action => ({
            kind: 'function-call',
            methodName: action.methodName,
            args: { encoding: 'base64', value: action.args },
            gas: action.gas,
            depositYocto: action.depositYocto
          }))
        }
      },
      payloadFingerprint: {
        digestHex: await computeNearTransactionFingerprint(prepared.transaction)
      }
    }
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, signing)
    ).resolves.toBeUndefined()
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, {
        ...signing,
        summary: {
          ...signing.summary,
          fields: { ...signing.summary.fields, receiverId: 'mallory.testnet' }
        }
      })
    ).rejects.toThrow(/does not match/)
  })

  test('parses a persisted native Supply transfer and rejects tampering', () => {
    const prepared = legacyPrepared('native')
    expect(parsePreparedNearTransfer(structuredClone(prepared))).toEqual(prepared)
    expect(() =>
      parsePreparedNearLendingSupply({
        ...structuredClone(prepared),
        chainId: 'eip155:1',
        transaction: { ...structuredClone(prepared.transaction), chainId: 'eip155:1' }
      })
    ).toThrow(/requires a NEAR chain/)
    expect(() =>
      parsePreparedNearLendingSupply({
        ...structuredClone(prepared),
        transaction: { ...structuredClone(prepared.transaction), nonce: '0' }
      })
    ).toThrow(/nonce must be greater than zero/)
  })
})
