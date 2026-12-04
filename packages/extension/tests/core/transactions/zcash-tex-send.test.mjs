import assert from 'node:assert/strict'
import test from 'node:test'
import { bech32, bech32m } from '@scure/base'
import {
  parseZcashRecipient,
  resolveZcashTransferFundingSource,
  zcashTransferOutputAddress
} from '../../../src/core/zcash/address.ts'
import { resolveZcashSendRecipientInput } from '../../../src/popup/services/zcash-send-validation.ts'

const mainnet = 'tex1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5a8q78l'
const testnet = 'textest1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5yflgzy'
const transparentMainnet = 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu'
// Sapling encoding vectors from librustzcash `zcash_keys/src/encoding.rs`.
const saplingMainnet =
  'zs1qqqqqqqqqqqqqqqqqqcguyvaw2vjk4sdyeg0lc970u659lvhqq7t0np6hlup5lusxle75c8v35z'
const saplingTestnet =
  'ztestsapling1qqqqqqqqqqqqqqqqqqcguyvaw2vjk4sdyeg0lc970u659lvhqq7t0np6hlup5lusxle75ss7jnk'

test('valid TEX bypasses name lookup and preserves the reviewed address', () => {
  for (const address of [mainnet, mainnet.toUpperCase()]) {
    const { recipient, formatError } = resolveZcashSendRecipientInput(` ${address} `, 'mainnet')
    assert.equal(formatError, null)
    assert.equal(recipient?.kind, 'address')
    assert.equal(recipient?.address, address)
  }
})

test('invalid TEX never falls through to name lookup or transaction construction', () => {
  const words = bech32m.decode(mainnet).words
  for (const address of [
    `${mainnet.slice(0, -1)}q`,
    'tex1short',
    `T${mainnet.slice(1)}`,
    bech32.encode('tex', words),
    testnet
  ]) {
    const result = resolveZcashSendRecipientInput(address, 'mainnet')
    assert.equal(result.recipient, null)
    assert.ok(result.formatError)
    assert.throws(() => zcashTransferOutputAddress(address, 'mainnet', 'transparent'))
  }
})

test('unknown checksummed address formats cannot be resolved as ZNS names or sent', () => {
  const words = bech32m.decode(mainnet).words
  for (const encoding of [bech32, bech32m]) {
    const futureAddress = encoding.encode('future', words)
    assert.throws(() => parseZcashRecipient(futureAddress, 'mainnet', true), /unsupported/i)
    assert.throws(() => zcashTransferOutputAddress(futureAddress, 'mainnet', 'transparent'))
  }
})

test('TEX permits only transparent funding and maps to the matching P2PKH output', () => {
  assert.equal(zcashTransferOutputAddress(mainnet, 'mainnet', 'transparent'), transparentMainnet)
  assert.equal(
    zcashTransferOutputAddress(testnet, 'testnet', 'transparent'),
    'tm9ogR9KukTCiTKvrsSxQwFv2x1vhZTydav'
  )
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', 'shielded'), /transparent/)
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', undefined), /transparent/)
  assert.throws(() => zcashTransferOutputAddress(mainnet, 'mainnet', 'transparent', 'memo'), /memo/)
  assert.equal(
    zcashTransferOutputAddress(transparentMainnet, 'mainnet', 'shielded'),
    transparentMainnet
  )
})

test('omitted funding defaults to transparent only for a TEX recipient', () => {
  const tex = parseZcashRecipient(mainnet, 'mainnet')
  const regular = parseZcashRecipient(transparentMainnet, 'mainnet')
  assert.equal(resolveZcashTransferFundingSource(tex, undefined), 'transparent')
  assert.equal(resolveZcashTransferFundingSource(regular, undefined), 'shielded')
  assert.equal(resolveZcashTransferFundingSource(regular, 'transparent'), 'transparent')
  assert.throws(() => resolveZcashTransferFundingSource(tex, 'shielded'), /transparent/)
  assert.throws(() => resolveZcashTransferFundingSource(tex, null), /fundingSource/)
})

test('Sapling addresses are validated as Bech32, including data characters 0 and l', () => {
  for (const [address, network] of [
    [saplingMainnet, 'mainnet'],
    [saplingTestnet, 'testnet']
  ]) {
    const { recipient, formatError } = resolveZcashSendRecipientInput(address, network)
    assert.equal(formatError, null)
    assert.equal(recipient?.scheme, 'zcash-sapling')
    assert.equal(zcashTransferOutputAddress(address, network, 'shielded', 'memo'), address)
  }
  assert.throws(() => parseZcashRecipient(saplingMainnet, 'testnet'), /different network/)
  assert.throws(() => parseZcashRecipient(saplingTestnet, 'mainnet'), /different network/)
})

test('malformed Sapling addresses are rejected before transaction construction', () => {
  const { words } = bech32.decode(saplingMainnet)
  for (const address of [
    `${saplingMainnet.slice(0, -1)}q`,
    bech32.encode('zs', bech32.toWords(new Uint8Array(42))),
    bech32m.encode('zs', words),
    bech32.encode('zsx', words)
  ]) {
    assert.equal(resolveZcashSendRecipientInput(address, 'mainnet').recipient, null)
    assert.throws(() => zcashTransferOutputAddress(address, 'mainnet', 'shielded'))
  }
})
