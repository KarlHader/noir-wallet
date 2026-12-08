import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  buildNamedAccountProofMessage,
  generateNamedAccountPrefix,
  NAMED_ACCOUNT_PROOF_RECIPIENT,
  NEAR_NAMED_ACCOUNT_MAX_LENGTH,
  NEAR_NAMED_ACCOUNT_MIN_PREFIX_LENGTH,
  RESERVED_PREFIXES,
  validateNamedAccountId
} from '../../../../src/core/chains/near/named-account'

const ethereumStyleAccountId = `0x${'a'.repeat(40)}.near`

const mainnetVectors = [
  ['latetower433.near', 'ok'],
  ['late-tower_433.near', 'ok'],
  ['abcdef.near', 'ok'],
  ['noirwallet.near', 'ok'],
  ['abc12.near', 'invalid_account_id'],
  ['Latetower433.near', 'invalid_account_id'],
  ['late..tower.near', 'invalid_account_id'],
  ['sub.latetower433.near', 'invalid_account_id'],
  ['-latetower.near', 'invalid_account_id'],
  ['latetower433.testnet', 'network_mismatch'],
  ['noir-wallet.near', 'reserved_account_id'],
  ['noir_wallet.near', 'reserved_account_id'],
  ['wallet.near', 'reserved_account_id'],
  [ethereumStyleAccountId, 'invalid_account_id']
] as const

test('keeps the named-account limits and reserved prefixes', () => {
  expect(NEAR_NAMED_ACCOUNT_MIN_PREFIX_LENGTH).toBe(6)
  expect(NEAR_NAMED_ACCOUNT_MAX_LENGTH).toBe(64)
  expect(NAMED_ACCOUNT_PROOF_RECIPIENT).toBe('noir-near-account-relayer')
  expect([...RESERVED_PREFIXES]).toEqual([
    'noir',
    'zknoir',
    'near',
    'admin',
    'support',
    'official',
    'wallet'
  ])
})

for (const [accountId, reason] of mainnetVectors) {
  test(`${accountId} on mainnet is ${reason}`, () => {
    expect(validateNamedAccountId(accountId, 'mainnet')).toBe(reason)
  })
}

test('accepts a testnet suffix only on testnet', () => {
  expect(validateNamedAccountId('latetower433.testnet', 'testnet')).toBe('ok')
  expect(validateNamedAccountId('latetower433.near', 'testnet')).toBe('network_mismatch')
})

test('accepts a 64-character id and rejects 65', () => {
  expect(validateNamedAccountId(`${'a'.repeat(59)}.near`, 'mainnet')).toBe('ok')
  expect(validateNamedAccountId(`${'a'.repeat(60)}.near`, 'mainnet')).toBe('invalid_account_id')
  expect(validateNamedAccountId(`${'b'.repeat(56)}.testnet`, 'testnet')).toBe('ok')
  expect(validateNamedAccountId(`${'b'.repeat(57)}.testnet`, 'testnet')).toBe('invalid_account_id')
})

test('rejects an ethereum-style prefix that would otherwise match the charset', () => {
  expect(ethereumStyleAccountId.slice(0, -'.near'.length)).toMatch(/^0x[0-9a-f]{40}$/)
  expect(validateNamedAccountId('0xabcd.near', 'mainnet')).toBe('ok')
})

test('generates prefixes that validate on mainnet and testnet', () => {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const prefix = generateNamedAccountPrefix()
    expect(prefix).toMatch(/^[a-z]+[0-9]{3}$/)
    expect(validateNamedAccountId(`${prefix}.near`, 'mainnet')).toBe('ok')
    expect(validateNamedAccountId(`${prefix}.testnet`, 'testnet')).toBe('ok')
  }
})

test('builds the named-account proof with fixed keys and a numeric issuedAt', () => {
  const message = buildNamedAccountProofMessage({
    network: 'mainnet',
    accountId: 'latetower433.near',
    publicKey: 'ed25519:example',
    issuedAt: 1765119600
  })
  expect(message).toBe(
    '{"action":"near-named-account-create","network":"mainnet","accountId":"latetower433.near","publicKey":"ed25519:example","issuedAt":1765119600}'
  )
  expect(message.includes(' ')).toBe(false)
  const parsed: unknown = JSON.parse(message)
  expect(parsed).toEqual({
    action: 'near-named-account-create',
    network: 'mainnet',
    accountId: 'latetower433.near',
    publicKey: 'ed25519:example',
    issuedAt: 1765119600
  })
  expect(Object.keys(parsed as Record<string, unknown>)).toEqual([
    'action',
    'network',
    'accountId',
    'publicKey',
    'issuedAt'
  ])
  expect(typeof (parsed as { issuedAt: unknown }).issuedAt).toBe('number')
})

test('rejects an ISO string or a fractional issuedAt', () => {
  const fields = {
    network: 'mainnet' as const,
    accountId: 'latetower433.near',
    publicKey: 'ed25519:example'
  }
  expect(() =>
    buildNamedAccountProofMessage({
      ...fields,
      issuedAt: '2026-12-08T00:00:00.000Z' as unknown as number
    })
  ).toThrow()
  expect(() => buildNamedAccountProofMessage({ ...fields, issuedAt: 1.5 })).toThrow()
})
