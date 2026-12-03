import { test } from 'node:test'
import { expect } from '@playwright/test'

import { getRecoveryDelayMs, VisibleRecovery } from '../../../src/store/visible-recovery.ts'
import { hasPortfolioBalanceRefreshIssue } from '../../../src/core/portfolio/recovery.ts'

function chain(displayName, status, errorCodes = [], assets = []) {
  return { chain: { displayName, family: 'evm' }, status, errorCodes, assets }
}

test.describe('Portfolio automatic recovery', () => {
  test('retries empty loading chains but preserves cached balances', () => {
    expect(
      hasPortfolioBalanceRefreshIssue([
        chain('Ethereum', 'ready'),
        chain('Bitcoin', 'loading', [], [{ asset: 'cached' }])
      ])
    ).toBe(false)
    expect(hasPortfolioBalanceRefreshIssue([chain('Ethereum', 'loading')])).toBe(true)
  })

  test('retries a complete network failure', () => {
    expect(
      hasPortfolioBalanceRefreshIssue([
        chain('Ethereum', 'error', ['network-unavailable']),
        chain('Bitcoin', 'ready')
      ])
    ).toBe(true)
  })

  test('retries individual asset failures', () => {
    expect(
      hasPortfolioBalanceRefreshIssue([
        chain('Ethereum', 'partial', ['rate-limited']),
        chain('Base', 'partial', ['invalid-response'])
      ])
    ).toBe(true)
  })

  test('backs off retries and caps the delay', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(getRecoveryDelayMs)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000
    ])
    expect(() => getRecoveryDelayMs(-1)).toThrow(/Invalid Portfolio recovery attempt/)
  })

  test('shares recovery work and ignores a completion after visible demand ends', async context => {
    context.mock.timers.enable({ apis: ['setTimeout'] })
    let started = 0
    let complete
    const recovery = new VisibleRecovery(async () => {
      started++
      return new Promise(resolve => {
        complete = resolve
      })
    })
    recovery.schedule()
    recovery.schedule()
    context.mock.timers.tick(1_000)
    expect(started).toBe(1)
    recovery.reset()
    complete(true)
    await Promise.resolve()
    await Promise.resolve()
    context.mock.timers.tick(30_000)
    expect(started).toBe(1)
    recovery.schedule()
    context.mock.timers.tick(1_000)
    expect(started).toBe(2)
    complete(false)
  })
})
