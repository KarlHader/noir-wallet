import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  detectPrivateKeyImport,
  normalizeImportedNearPrivateKey,
  selectPrivateKeyImportDetection
} from '../../../src/core/keyring/application/private-key-import-detection.ts'

const HEX_KEY = '00'.repeat(31) + '01'
const BARE_BASE58 = '2'.repeat(44)
const PREFIXED_NEAR = `ed25519:${'3'.repeat(44)}`

test.describe('private-key import detection', () => {
  test('detects Bitcoin compressed WIF without asking for a network', () => {
    expect(detectPrivateKeyImport('KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn')).toEqual({
      chainFamily: 'bip122',
      format: 'bitcoin-wif',
      ambiguous: false,
      compatibleFamilies: ['bip122']
    })
  })

  test('detects prefixed EVM hex and treats plain hex as an explicit EVM default', () => {
    expect(detectPrivateKeyImport(`0x${HEX_KEY}`)).toEqual({
      chainFamily: 'eip155',
      format: 'evm-prefixed-hex',
      ambiguous: false,
      compatibleFamilies: ['eip155']
    })
    expect(detectPrivateKeyImport(HEX_KEY)).toEqual({
      chainFamily: 'eip155',
      format: 'ambiguous-hex',
      ambiguous: true,
      compatibleFamilies: ['eip155']
    })
  })

  test('detects Solana JSON/Base58 and prefixed NEAR Ed25519 keys', () => {
    expect(detectPrivateKeyImport(JSON.stringify(Array.from({ length: 32 }, (_, i) => i)))).toEqual(
      {
        chainFamily: 'solana',
        format: 'solana-json',
        ambiguous: false,
        compatibleFamilies: ['solana']
      }
    )
    expect(detectPrivateKeyImport(BARE_BASE58)).toEqual({
      chainFamily: 'solana',
      format: 'solana-base58',
      ambiguous: true,
      compatibleFamilies: ['solana', 'near']
    })
    expect(detectPrivateKeyImport('4'.repeat(88))).toEqual({
      chainFamily: 'solana',
      format: 'solana-base58',
      ambiguous: true,
      compatibleFamilies: ['solana', 'near']
    })
    expect(detectPrivateKeyImport(PREFIXED_NEAR)).toEqual({
      chainFamily: 'near',
      format: 'near-ed25519',
      ambiguous: false,
      compatibleFamilies: ['near']
    })
  })

  test('selects NEAR for an unprefixed Base58 key when Solana is unavailable', () => {
    const detected = detectPrivateKeyImport(BARE_BASE58)
    expect(selectPrivateKeyImportDetection(detected, ['eip155', 'near'])).toEqual({
      chainFamily: 'near',
      format: 'solana-base58',
      ambiguous: false,
      compatibleFamilies: ['near']
    })
    expect(selectPrivateKeyImportDetection(detected, ['solana', 'near'])).toEqual({
      chainFamily: 'solana',
      format: 'solana-base58',
      ambiguous: true,
      compatibleFamilies: ['solana', 'near']
    })
    expect(selectPrivateKeyImportDetection(detected, ['solana'])).toEqual({
      chainFamily: 'solana',
      format: 'solana-base58',
      ambiguous: false,
      compatibleFamilies: ['solana']
    })
  })

  test('keeps a plain hex key ambiguous when EVM is enabled', () => {
    expect(selectPrivateKeyImportDetection(detectPrivateKeyImport(HEX_KEY), ['eip155'])).toEqual({
      chainFamily: 'eip155',
      format: 'ambiguous-hex',
      ambiguous: true,
      compatibleFamilies: ['eip155']
    })
  })

  test('does not claim invalid or incomplete input belongs to a network', () => {
    expect(detectPrivateKeyImport('')).toBeNull()
    expect(detectPrivateKeyImport('0x1234')).toBeNull()
    expect(detectPrivateKeyImport('not-a-private-key')).toBeNull()
    expect(selectPrivateKeyImportDetection(detectPrivateKeyImport(PREFIXED_NEAR), ['eip155'])).toBeNull()
  })

  test('prefixes only an unprefixed NEAR Base58 key before it reaches the engine', () => {
    expect(normalizeImportedNearPrivateKey(BARE_BASE58, 'near')).toBe(`ed25519:${BARE_BASE58}`)
    expect(normalizeImportedNearPrivateKey(PREFIXED_NEAR, 'near')).toBe(PREFIXED_NEAR)
    expect(normalizeImportedNearPrivateKey(`secp256k1:${BARE_BASE58}`, 'near')).toBe(
      `secp256k1:${BARE_BASE58}`
    )
    expect(normalizeImportedNearPrivateKey(`ED25519:${BARE_BASE58}`, 'near')).toBe(
      `ED25519:${BARE_BASE58}`
    )
    expect(normalizeImportedNearPrivateKey(BARE_BASE58, 'solana')).toBe(BARE_BASE58)
    expect(normalizeImportedNearPrivateKey(BARE_BASE58, 'eip155')).toBe(BARE_BASE58)
    expect(normalizeImportedNearPrivateKey('not-base58', 'near')).toBe('not-base58')
  })
})
