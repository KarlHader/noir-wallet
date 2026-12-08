import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  decidePendingNearNamedAccountClaim,
  describeNearNamedAccountClaim,
  NEAR_NAMED_ACCOUNT_SUBMITTED_POLL_BUDGET_MS,
  NEAR_NAMED_ACCOUNT_UNSENT_TTL_MS
} from '../../../src/background/near-named-account-claim.ts'

test('keeps the unsent deadline at 90s and the submitted poll budget at 120s', () => {
  expect(NEAR_NAMED_ACCOUNT_UNSENT_TTL_MS).toBe(90_000)
  expect(NEAR_NAMED_ACCOUNT_SUBMITTED_POLL_BUDGET_MS).toBe(120_000)
})

test('finishes only a full-access key and never submits during recovery', () => {
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'present', access: 'full-access' },
      recover: true,
      ageMs: 120_000
    })
  ).toBe('finish')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'present', access: 'limited' },
      recover: false,
      ageMs: 0
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'present', access: 'missing' },
      recover: false,
      ageMs: 0
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'present' },
      recover: false,
      ageMs: 0
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'missing' },
      recover: true,
      ageMs: 0
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'missing' },
      recover: true,
      ageMs: 0
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'unknown' },
      recover: true,
      ageMs: 90_000
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'unknown' },
      recover: true,
      ageMs: 120_000
    })
  ).toBe('wait')
})

test('submits an unsent missing account once and keeps a submitted unknown claim past the TTL', () => {
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'missing' },
      recover: false,
      ageMs: 0
    })
  ).toBe('submit')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'missing' },
      recover: false,
      ageMs: 89_999
    })
  ).toBe('submit')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'missing' },
      recover: false,
      ageMs: 90_000
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'missing' },
      recover: false,
      ageMs: 0
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'missing' },
      recover: false,
      ageMs: 90_000
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'missing' },
      recover: false,
      ageMs: 120_000
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'unknown' },
      recover: false,
      ageMs: 90_000
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'unknown' },
      recover: false,
      ageMs: 120_000
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'unknown' },
      recover: false,
      ageMs: 0
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'unknown' },
      recover: false,
      ageMs: 90_000
    })
  ).toBe('fail')
})

test('reads a claim as pending, a named identity as created, and anything else as idle', () => {
  expect(
    describeNearNamedAccountClaim({
      network: 'mainnet',
      claimNamedAccountId: 'latetower433.near',
      currentIdentity: 'latetower433.near'
    })
  ).toEqual({ status: 'pending', accountId: 'latetower433.near' })
  expect(
    describeNearNamedAccountClaim({
      network: 'mainnet',
      currentIdentity: 'latetower433.near'
    })
  ).toEqual({ status: 'created', accountId: 'latetower433.near' })
  expect(
    describeNearNamedAccountClaim({
      network: 'mainnet',
      currentIdentity: 'ab'.repeat(32)
    })
  ).toEqual({ status: 'idle' })
  expect(describeNearNamedAccountClaim({ network: 'testnet' })).toEqual({ status: 'idle' })
})
