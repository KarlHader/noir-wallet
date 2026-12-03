import { test } from 'node:test'
import { expect } from '@playwright/test'
import { parseZcashRecipient } from '../../../src/core/zcash/address'

function znsName(input: string): string | null {
  try {
    const recipient = parseZcashRecipient(input.trim(), 'mainnet', true)
    return recipient.kind === 'zns' ? recipient.name : null
  } catch {
    return null
  }
}

test.describe('ZNS name input', () => {
  test('detects bare names and supported suffixes', () => {
    for (const input of [
      'alice',
      'ALICE',
      'alice.zec',
      'ALICE.ZEC',
      'alice.zcash',
      'ALICE.ZCASH',
      '  alice.zcash  '
    ]) {
      expect(znsName(input)).toBe('alice')
    }
    expect(znsName('my-name_123.zcash')).toBe('my-name_123')
  })

  test('does not match regular addresses', () => {
    expect(znsName('u1qqlzrf9abc')).toBeNull()
    expect(znsName('t1Rv4eNkJ...')).toBeNull()
    expect(znsName('utest1abc')).toBeNull()
    expect(znsName(`t1${'a'.repeat(33)}`)).toBeNull()
    expect(znsName(`tm${'a'.repeat(33)}`)).toBeNull()
    expect(znsName('')).toBeNull()
  })

  test('does not match partial suffixes or invalid bare names', () => {
    expect(znsName('alice.zc')).toBeNull()
    expect(znsName('alice-name')).toBeNull()
  })
})
