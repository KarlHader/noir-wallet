import { test } from 'node:test'
import { expect } from '@playwright/test'
import { WALLET_LOCALES } from '../../../src/popup/i18n/locale'
import { nearAccountMessages } from '../../../src/popup/i18n/near-account-messages'

const requiredKeys = [
  'accountKind',
  'named',
  'implicit',
  'accountList',
  'accountLabel',
  'createNamed',
  'importSelected',
  'importManually',
  'createAccount',
  'checking',
  'available',
  'taken',
  'invalid',
  'create',
  'useImplicit',
  'rateLimited',
  'creationPaused',
  'loading',
  'retry',
  'accountId',
  'addAccount',
  'refresh',
  'discoveryFailed',
  'continueImplicit',
  'checkFailed',
  'createFailed',
  'stillCreating',
  'walletNameRequired'
] as const

test('provides English, Korean, and Traditional Chinese for NEAR account copy', () => {
  expect([...WALLET_LOCALES]).toEqual(['en', 'ko', 'zh-TW'])
  for (const key of requiredKeys) {
    const values = nearAccountMessages[key]
    expect(values).toHaveLength(3)
    for (const value of values) {
      expect(value.trim().length).toBeGreaterThan(0)
      expect(value.length).toBeLessThan(80)
    }
    expect(values[0]).not.toMatch(/[\u3400-\u9fff]/)
  }
})
