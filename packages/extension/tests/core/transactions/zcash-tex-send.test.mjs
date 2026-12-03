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
