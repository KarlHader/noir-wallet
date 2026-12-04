import { test } from 'node:test'
import { expect } from '@playwright/test'

import { canCompleteIncognitoSetup } from '../../../src/popup/services/incognito-card-availability.ts'

function account({ walletSource, accountIndex = 0, chainIds }) {
  return {
    accountIndex,
    walletSource,
    networks: chainIds.map(id => ({ chain: { id } }))
  }
}

test('allows Incognito setup for EVM and NEAR index-0 private keys', () => {
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'eip155' },
        chainIds: ['eip155:1']
      })
    )
  ).toBe(true)
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'near' },
        chainIds: ['near:mainnet']
      })
    )
  ).toBe(true)
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'software' },
        chainIds: ['eip155:1']
      })
    )
  ).toBe(true)
})

test('rejects later NEAR key indexes, hardware wallets, and missing accounts', () => {
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: { kind: 'private-key', chainFamily: 'near' },
        accountIndex: 1,
        chainIds: ['near:mainnet']
      })
    )
  ).toBe(false)
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: {
          kind: 'hardware',
          hardware: { vendor: 'ledger', capabilities: ['evm', 'near'] }
        },
        chainIds: ['eip155:1', 'near:mainnet']
      })
    )
  ).toBe(false)
  expect(
    canCompleteIncognitoSetup(
      account({
        walletSource: {
          kind: 'hardware',
          hardware: { vendor: 'keystone', capabilities: ['evm', 'near'] }
        },
        chainIds: ['eip155:1', 'near:mainnet']
      })
    )
  ).toBe(false)
  expect(canCompleteIncognitoSetup(null)).toBe(false)
  expect(canCompleteIncognitoSetup(undefined)).toBe(false)
})
