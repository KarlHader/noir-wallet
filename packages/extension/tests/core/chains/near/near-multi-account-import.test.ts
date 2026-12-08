import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAccountNetworkEnabled } from '../../../../src/core/wallet/account-network-selection'
import {
  nearImportDedupMatches,
  nearImportSelectionForFamilies,
  nearNamedAccountRouteState,
  planHardwareNearWallets,
  planNearMultiAccountImport,
  privateKeyIdentityAccountId
} from '../../../../src/core/chains/near/near-multi-account'
import { hidesNearShieldActions } from '../../../../src/core/chains/near/near-shared-shield'
import { importedPrivateKeyIdentityMaterial } from '../../../../src/infrastructure/keyring/private-key-provisioning-coordinator'
import type { AccountData } from '../../../../src/types'

const implicit = 'ab'.repeat(32)

function digest(value: string): Promise<string> {
  return crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(value))
    .then(buffer =>
      [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('')
    )
}

test('software reimport matches the same secret and NEAR account id', () => {
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      existingNearAccountId: 'alice.near',
      requestedNearAccountId: 'alice.near'
    }),
    true
  )
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      existingNearAccountId: 'alice.near',
      requestedNearAccountId: 'bob.near'
    }),
    false
  )
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      requestedNearAccountId: 'alice.near'
    }),
    false
  )
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: false,
      existingNearAccountId: 'alice.near',
      requestedNearAccountId: 'alice.near'
    }),
    false
  )
})

test('omitted NEAR account id keeps seed-only software reimport', () => {
  assert.equal(nearImportDedupMatches({ secretsMatch: true }), true)
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      existingNearAccountId: 'alice.near'
    }),
    true
  )
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      existingNearAccountId: 'alice.near',
      requestedNearAccountId: undefined
    }),
    true
  )
  assert.equal(nearImportDedupMatches({ secretsMatch: false }), false)
})

test('omitted NEAR account id keeps the private-key identity hash preimage', async () => {
  const scope = { chainFamily: 'eip155' as const }
  const derived = [
    {
      chainId: 'eip155:1',
      address: `0x${'1'.repeat(40)}`,
      publicKey: 'public-synthetic-key-a'
    }
  ]
  const legacy = JSON.stringify([
    'noir-imported-private-key-public-v1',
    scope,
    derived.map(item => [item.chainId, item.address, item.publicKey])
  ])
  const omitted = importedPrivateKeyIdentityMaterial(scope, derived)
  assert.equal(omitted, legacy)
  assert.equal(importedPrivateKeyIdentityMaterial(scope, derived, undefined), legacy)
  assert.equal(await digest(omitted), await digest(legacy))

  const bitcoinScope = { chainFamily: 'bip122' as const, bitcoinNetwork: 'mainnet' as const }
  const bitcoinLegacy = JSON.stringify([
    'noir-imported-private-key-public-v1',
    bitcoinScope,
    [['bip122:000000000019d6689c085ae165831e93', 'bc1qexample', '02aa']]
  ])
  assert.equal(
    importedPrivateKeyIdentityMaterial(bitcoinScope, [
      {
        chainId: 'bip122:000000000019d6689c085ae165831e93',
        address: 'bc1qexample',
        publicKey: '02aa'
      }
    ]),
    bitcoinLegacy
  )

  const named = importedPrivateKeyIdentityMaterial(scope, derived, 'alice.near')
  const parsed = JSON.parse(named) as unknown[]
  assert.deepEqual(parsed.slice(0, 3), JSON.parse(legacy))
  assert.equal(parsed[3], 'alice.near')
  assert.notEqual(await digest(named), await digest(legacy))
})

test('plans wallet 1 separately from a deferred implicit NEAR account', () => {
  assert.deepEqual(
    planNearMultiAccountImport(
      { accountIds: ['alice.near', implicit], createNamed: true },
      implicit
    ),
    {
      primaryAccountId: null,
      immediateAdditionalAccountIds: ['alice.near'],
      deferredImplicitAccountId: implicit
    }
  )
  assert.deepEqual(
    planNearMultiAccountImport({ accountIds: ['alice.near'], createNamed: true }, implicit),
    {
      primaryAccountId: null,
      immediateAdditionalAccountIds: ['alice.near'],
      deferredImplicitAccountId: null
    }
  )
  assert.deepEqual(
    planNearMultiAccountImport(
      { accountIds: ['alice.near', 'bob.near'], createNamed: false },
      implicit
    ),
    {
      primaryAccountId: 'alice.near',
      immediateAdditionalAccountIds: ['bob.near'],
      deferredImplicitAccountId: null
    }
  )
  assert.equal(
    privateKeyIdentityAccountId({
      accountId: implicit,
      implicitAccountId: implicit,
      separateImplicitWallet: false
    }),
    undefined
  )
  assert.equal(
    privateKeyIdentityAccountId({
      accountId: implicit,
      implicitAccountId: implicit,
      separateImplicitWallet: true
    }),
    implicit
  )
  assert.equal(
    privateKeyIdentityAccountId({
      accountId: 'alice.near',
      implicitAccountId: implicit,
      separateImplicitWallet: false
    }),
    'alice.near'
  )
})

test('hides shield actions only on a later NEAR-only wallet in a shared key domain', () => {
  const first = {
    key: 'wallet-1:account-1',
    keyDomainKey: implicit,
    nearOnly: false,
    createdAt: 1
  }
  const extra = {
    key: 'wallet-2:account-2',
    keyDomainKey: implicit,
    nearOnly: true,
    createdAt: 2
  }
  const sole = {
    key: 'wallet-3:account-3',
    keyDomainKey: 'cd'.repeat(32),
    nearOnly: true,
    createdAt: 3
  }
  assert.equal(hidesNearShieldActions(first.key, [first, extra, sole]), false)
  assert.equal(hidesNearShieldActions(extra.key, [first, extra, sole]), true)
  assert.equal(hidesNearShieldActions(sole.key, [first, extra, sole]), false)
})

test('a NEAR-only network selection does not enable Zcash or Bitcoin', () => {
  const account: AccountData = {
    id: 'account-1',
    name: implicit,
    addresses: { transparent: '', shielded: '' },
    derivationIndex: 0,
    birthdayHeight: 0,
    isPinned: false,
    isHidden: false,
    networkSelections: { mainnet: ['near'], testnet: ['near'] }
  }
  assert.equal(isAccountNetworkEnabled(account, 'mainnet', 'near'), true)
  assert.equal(isAccountNetworkEnabled(account, 'mainnet', 'zcash'), false)
  assert.equal(isAccountNetworkEnabled(account, 'mainnet', 'bitcoin'), false)
  assert.equal(isAccountNetworkEnabled(account, 'testnet', 'solana'), false)
  const legacy: AccountData = { ...account, networkSelections: undefined }
  assert.equal(isAccountNetworkEnabled(legacy, 'mainnet', 'zcash'), true)
})

test('NEAR import selection stays on the old path until a real NEAR choice exists', () => {
  const empty = { accountIds: [], createNamed: false }
  const named = { accountIds: ['alice.near'], createNamed: false }
  assert.equal(nearImportSelectionForFamilies(['zcash'], named), null)
  assert.equal(nearImportSelectionForFamilies(['near'], empty), null)
  assert.equal(nearImportSelectionForFamilies(null, named), null)
  assert.deepEqual(nearImportSelectionForFamilies(['near', 'zcash'], empty), null)
  assert.deepEqual(
    nearImportSelectionForFamilies(['near'], { accountIds: [], createNamed: true }),
    { accountIds: [], createNamed: true }
  )
  assert.deepEqual(nearImportSelectionForFamilies(['near'], named), named)
})

test('hardware NEAR wallets bind the first account and split the rest', () => {
  assert.deepEqual(planHardwareNearWallets(['alice.near', 'bob.near']), {
    primaryAccountId: 'alice.near',
    additionalAccountIds: ['bob.near']
  })
  assert.throws(() => planHardwareNearWallets([]), /Select a NEAR account/)
  assert.throws(() => planHardwareNearWallets(['alice.near', 'alice.near']), /duplicate/)
})

test('named-account route state matches the create-wallet claim handoff', () => {
  assert.deepEqual(
    nearNamedAccountRouteState({
      flowMode: 'addWallet',
      walletId: 'wallet-1',
      accountId: 'account-1'
    }),
    { done: 'home', walletId: 'wallet-1', accountId: 'account-1' }
  )
  assert.deepEqual(nearNamedAccountRouteState({ flowMode: 'onboarding' }), {
    done: 'congratulations'
  })
})
