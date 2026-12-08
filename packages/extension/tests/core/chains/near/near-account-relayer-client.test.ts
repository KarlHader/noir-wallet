import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  NearAccountRelayerResponseError,
  parseNearAccountRelayerResponse,
  submitNearNamedAccount
} from '../../../../src/infrastructure/chains/near/near-account-relayer-client.ts'

const ACCOUNT_ID = 'alice.near'
const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const TRANSACTION_HASH = '6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'

const proof = Object.freeze({
  message: '{"action":"near-named-account-create"}',
  nonce: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  recipient: 'noir-near-account-relayer',
  signature: `${'A'.repeat(86)}==`
})

test('parses only the documented relayer success bodies', () => {
  expect(
    parseNearAccountRelayerResponse(
      201,
      {
        status: 'created',
        accountId: ACCOUNT_ID,
        transactionHash: TRANSACTION_HASH
      },
      ACCOUNT_ID
    )
  ).toEqual({
    status: 'created',
    httpStatus: 201,
    accountId: ACCOUNT_ID,
    transactionHash: TRANSACTION_HASH
  })
  expect(
    parseNearAccountRelayerResponse(
      200,
      {
        status: 'already_created',
        accountId: ACCOUNT_ID
      },
      ACCOUNT_ID
    )
  ).toEqual({
    status: 'already_created',
    httpStatus: 200,
    accountId: ACCOUNT_ID
  })
  expect(
    parseNearAccountRelayerResponse(
      202,
      {
        status: 'pending',
        accountId: ACCOUNT_ID,
        transactionHash: TRANSACTION_HASH
      },
      ACCOUNT_ID
    )
  ).toEqual({
    status: 'pending',
    httpStatus: 202,
    accountId: ACCOUNT_ID,
    transactionHash: TRANSACTION_HASH
  })
})

test('rejects extra, missing, and mismatched relayer fields', () => {
  expect(() =>
    parseNearAccountRelayerResponse(
      201,
      {
        status: 'created',
        accountId: ACCOUNT_ID,
        transactionHash: TRANSACTION_HASH,
        publicKey: PUBLIC_KEY
      },
      ACCOUNT_ID
    )
  ).toThrow('NEAR account relayer response is invalid')
  expect(() =>
    parseNearAccountRelayerResponse(
      200,
      {
        status: 'already_created',
        accountId: ACCOUNT_ID,
        transactionHash: TRANSACTION_HASH
      },
      ACCOUNT_ID
    )
  ).toThrow('NEAR account relayer response is invalid')
  expect(() =>
    parseNearAccountRelayerResponse(
      201,
      {
        status: 'created',
        accountId: 'other.near',
        transactionHash: TRANSACTION_HASH
      },
      ACCOUNT_ID
    )
  ).toThrow('NEAR account relayer response is invalid')
  expect(() =>
    parseNearAccountRelayerResponse(400, { error: 'not_a_relayer_code' }, ACCOUNT_ID)
  ).toThrow('NEAR account relayer response is invalid')
  expect(() => parseNearAccountRelayerResponse(400, { error: 'rate_limited' }, ACCOUNT_ID)).toThrow(
    'NEAR account relayer response is invalid'
  )
  expect(() => parseNearAccountRelayerResponse(201, ['created'], ACCOUNT_ID)).toThrow(
    'NEAR account relayer response is invalid'
  )
})

test('maps documented relayer errors without copying the body into the message', () => {
  try {
    parseNearAccountRelayerResponse(429, { error: 'rate_limited' }, ACCOUNT_ID)
    expect(false).toBe(true)
  } catch (error) {
    expect(error).toBeInstanceOf(NearAccountRelayerResponseError)
    expect(error).toMatchObject({ code: 'rate_limited', httpStatus: 429, message: 'rate_limited' })
  }
  expect(() =>
    parseNearAccountRelayerResponse(
      409,
      { error: 'account_unavailable', accountId: ACCOUNT_ID },
      ACCOUNT_ID
    )
  ).toThrow('NEAR account relayer response is invalid')
})

test('posts the named-account proof without credentials or extra fields', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const result = await submitNearNamedAccount({
    network: 'testnet',
    accountId: ACCOUNT_ID,
    publicKey: PUBLIC_KEY,
    proof,
    origin: 'http://127.0.0.1:8787/',
    fetchImpl: (async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} })
      return new Response(
        JSON.stringify({
          status: 'created',
          accountId: ACCOUNT_ID,
          transactionHash: TRANSACTION_HASH
        }),
        { status: 201, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch
  })
  expect(result.status).toBe('created')
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe('http://127.0.0.1:8787/v1/near/named-accounts')
  expect(calls[0].init.credentials).toBe('omit')
  expect(calls[0].init.cache).toBe('no-store')
  expect(calls[0].init.method).toBe('POST')
  const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
  expect(Object.keys(body).sort()).toEqual(['accountId', 'network', 'proof', 'publicKey'])
  expect(Object.keys(body.proof as object).sort()).toEqual([
    'message',
    'nonce',
    'recipient',
    'signature'
  ])
  expect(JSON.stringify(body)).not.toContain('mnemonic')
  expect(JSON.stringify(body)).not.toContain('private')
})

test('treats an oversized relayer body as an invalid response', async () => {
  await expect(
    submitNearNamedAccount({
      network: 'mainnet',
      accountId: ACCOUNT_ID,
      publicKey: PUBLIC_KEY,
      proof,
      origin: 'https://near-relayer.example',
      fetchImpl: (async () =>
        new Response('{}', {
          status: 201,
          headers: { 'content-type': 'application/json', 'content-length': '5000' }
        })) as typeof fetch
    })
  ).rejects.toThrow('NEAR account relayer response is invalid')
})
