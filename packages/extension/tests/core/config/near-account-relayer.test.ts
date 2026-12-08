import { test } from 'node:test'
import { expect } from '@playwright/test'
import { nearAccountRelayerOrigin } from '../../../src/config/near-account-relayer'

test('uses the local testnet relayer in development', () => {
  expect(nearAccountRelayerOrigin('testnet', 'development')).toBe('http://localhost:8789')
})

test('uses the hosted testnet relayer outside development', () => {
  expect(nearAccountRelayerOrigin('testnet', 'production')).toBe(
    'https://near-relayer-testnet.zknoir.com'
  )
  expect(nearAccountRelayerOrigin('testnet', 'beta')).toBe(
    'https://near-relayer-testnet.zknoir.com'
  )
})

test('uses the hosted mainnet relayer for every channel', () => {
  expect(nearAccountRelayerOrigin('mainnet', 'production')).toBe('https://near-relayer.zknoir.com')
  expect(nearAccountRelayerOrigin('mainnet', 'development')).toBe('https://near-relayer.zknoir.com')
})
