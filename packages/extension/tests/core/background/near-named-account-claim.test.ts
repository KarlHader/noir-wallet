import { test } from 'node:test'
import { expect } from '@playwright/test'

import { decidePendingNearNamedAccountClaim } from '../../../src/background/near-named-account-claim.ts'

test('finishes only a full-access key and never submits during recovery', () => {
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'present', access: 'full-access' },
      recover: true,
      expired: true
    })
  ).toBe('finish')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'present', access: 'limited' },
      recover: false,
      expired: false
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'present', access: 'missing' },
      recover: false,
      expired: false
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'present' },
      recover: false,
      expired: false
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'missing' },
      recover: true,
      expired: false
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'missing' },
      recover: true,
      expired: false
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'unknown' },
      recover: true,
      expired: true
    })
  ).toBe('fail')
})

test('submits an unsent missing account once and waits after the claim is marked submitted', () => {
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'missing' },
      recover: false,
      expired: false
    })
  ).toBe('submit')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'missing' },
      recover: false,
      expired: true
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'missing' },
      recover: false,
      expired: false
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'submitted',
      observation: { account: 'missing' },
      recover: false,
      expired: true
    })
  ).toBe('fail')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'unknown' },
      recover: false,
      expired: false
    })
  ).toBe('wait')
  expect(
    decidePendingNearNamedAccountClaim({
      phase: 'unsent',
      observation: { account: 'unknown' },
      recover: false,
      expired: true
    })
  ).toBe('fail')
})
