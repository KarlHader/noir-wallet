import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAccountNetworkEnabled } from '../../../../src/core/wallet/account-network-selection'
import {
  canBindSoftwareNearAccount,
  nearImportDedupMatches,
  nearImportSelectionForFamilies,
  nearNamedAccountRouteState,
  planHardwareNearWallets,
  planNearMultiAccountImport,
  privateKeyIdentityAccountId,
  softwareNearWallet1Lookup,
  type NearMultiAccountSelection
} from '../../../../src/core/chains/near/near-multi-account'
import {
  hidesNearShieldActions,
  type NearShieldAccountRef
} from '../../../../src/core/chains/near/near-shared-shield'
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

interface SimulatedNearWallet {
  readonly id: string
  nearAccountId?: string
}

function importSameMnemonic(
  wallets: readonly SimulatedNearWallet[],
  selection: NearMultiAccountSelection,
  implicitAccountId: string,
  allocateId: () => string
): SimulatedNearWallet[] {
  const lookup = softwareNearWallet1Lookup(selection)
  const plan = planNearMultiAccountImport(selection, implicitAccountId)
  const next = wallets.map(wallet => ({ ...wallet }))
  const primary = next.find(wallet =>
    nearImportDedupMatches({
      secretsMatch: true,
      existingNearAccountId: wallet.nearAccountId,
      requestedNearAccountId: lookup.nearAccountId,
      implicitIdentityOnly: lookup.nearImplicitIdentityOnly
    })
  )
  const wallet1 = primary ?? {
    id: allocateId(),
    ...(lookup.nearAccountId === undefined ? {} : { nearAccountId: lookup.nearAccountId })
  }
  if (!primary) next.push(wallet1)
  if (plan.primaryAccountId !== null) {
    if (
      !canBindSoftwareNearAccount({
        existingNearAccountId: wallet1.nearAccountId,
        requestedNearAccountId: plan.primaryAccountId
      })
    ) {
      throw new Error('NEAR account is already bound to a different account')
    }
    if (wallet1.nearAccountId === undefined) wallet1.nearAccountId = plan.primaryAccountId
  }
  for (const accountId of plan.immediateAdditionalAccountIds) {
    const existing = next.find(wallet =>
      nearImportDedupMatches({
        secretsMatch: true,
        existingNearAccountId: wallet.nearAccountId,
        requestedNearAccountId: accountId
      })
    )
    if (
      existing &&
      !canBindSoftwareNearAccount({
        existingNearAccountId: existing.nearAccountId,
        requestedNearAccountId: accountId
      })
    ) {
      throw new Error('NEAR account is already bound to a different account')
    }
    if (!existing) next.push({ id: allocateId(), nearAccountId: accountId })
  }
  return next
}

test('createNamed wallet lookup matches only an implicit identity', () => {
  assert.deepEqual(softwareNearWallet1Lookup({ accountIds: ['alice.near'], createNamed: false }), {
    nearAccountId: 'alice.near',
    nearImplicitIdentityOnly: false
  })
  assert.deepEqual(softwareNearWallet1Lookup({ accountIds: [], createNamed: true }), {
    nearImplicitIdentityOnly: true
  })
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      existingNearAccountId: 'alice.near',
      implicitIdentityOnly: true
    }),
    false
  )
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      implicitIdentityOnly: true
    }),
    true
  )
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: true,
      existingNearAccountId: implicit,
      implicitIdentityOnly: true
    }),
    true
  )
  assert.equal(
    nearImportDedupMatches({
      secretsMatch: false,
      implicitIdentityOnly: true
    }),
    false
  )
})

test('software NEAR rebind keeps a different account and allows an implicit claim', () => {
  assert.equal(
    canBindSoftwareNearAccount({
      existingNearAccountId: 'alice.near',
      requestedNearAccountId: 'bob.near'
    }),
    false
  )
  assert.equal(
    canBindSoftwareNearAccount({
      existingNearAccountId: 'alice.near',
      requestedNearAccountId: 'bob.near',
      allowImplicitClaim: true
    }),
    false
  )
  assert.equal(
    canBindSoftwareNearAccount({
      existingNearAccountId: implicit,
      requestedNearAccountId: 'alice.near'
    }),
    false
  )
  assert.equal(
    canBindSoftwareNearAccount({
      existingNearAccountId: implicit,
      requestedNearAccountId: 'alice.near',
      allowImplicitClaim: true
    }),
    true
  )
  assert.equal(
    canBindSoftwareNearAccount({
      existingNearAccountId: 'alice.near',
      requestedNearAccountId: 'alice.near'
    }),
    true
  )
  assert.equal(canBindSoftwareNearAccount({ requestedNearAccountId: 'alice.near' }), true)
  assert.equal(
    canBindSoftwareNearAccount({
      existingNearAccountId: implicit,
      requestedNearAccountId: implicit
    }),
    true
  )
})

test('importing another NEAR account does not rewrite wallet 1', () => {
  let nextId = 1
  const allocateId = () => `w${nextId++}`
  const select = (accountIds: readonly string[]): NearMultiAccountSelection => ({
    accountIds,
    createNamed: false
  })
  let wallets = importSameMnemonic([], select(['alice.near']), implicit, allocateId)
  assert.deepEqual(
    wallets.map(wallet => wallet.nearAccountId),
    ['alice.near']
  )
  const aliceId = wallets[0]?.id
  assert.ok(aliceId)

  wallets = importSameMnemonic(wallets, select(['bob.near']), implicit, allocateId)
  const bobId = wallets[1]?.id
  assert.ok(bobId)
  assert.deepEqual(
    wallets.map(wallet => ({ id: wallet.id, nearAccountId: wallet.nearAccountId })),
    [
      { id: aliceId, nearAccountId: 'alice.near' },
      { id: bobId, nearAccountId: 'bob.near' }
    ]
  )

  wallets = importSameMnemonic(wallets, select(['bob.near', 'alice.near']), implicit, allocateId)
  assert.deepEqual(
    wallets.map(wallet => wallet.id),
    [aliceId, bobId]
  )
  assert.equal(wallets.find(wallet => wallet.id === aliceId)?.nearAccountId, 'alice.near')
  assert.equal(wallets.find(wallet => wallet.id === bobId)?.nearAccountId, 'bob.near')

  wallets = importSameMnemonic(wallets, select(['alice.near']), implicit, allocateId)
  assert.deepEqual(
    wallets.map(wallet => wallet.id),
    [aliceId, bobId]
  )

  wallets = wallets.filter(wallet => wallet.id !== aliceId)
  wallets = importSameMnemonic(wallets, select(['alice.near']), implicit, allocateId)
  assert.equal(wallets.find(wallet => wallet.id === bobId)?.nearAccountId, 'bob.near')
  const recreatedAlice = wallets.find(wallet => wallet.nearAccountId === 'alice.near')
  assert.ok(recreatedAlice)
  assert.notEqual(recreatedAlice.id, aliceId)
  assert.equal(wallets.length, 2)

  const beforeBobImport = wallets.map(wallet => ({ ...wallet }))
  wallets = importSameMnemonic(wallets, select(['bob.near']), implicit, allocateId)
  assert.deepEqual(wallets, beforeBobImport)
})

test('createNamed reuses an implicit wallet and leaves a named wallet unchanged', () => {
  let nextId = 1
  const allocateId = () => `w${nextId++}`
  let wallets = importSameMnemonic(
    [],
    { accountIds: ['alice.near'], createNamed: false },
    implicit,
    allocateId
  )
  wallets = importSameMnemonic(wallets, { accountIds: [], createNamed: true }, implicit, allocateId)
  assert.equal(wallets.length, 2)
  assert.equal(wallets[0]?.nearAccountId, 'alice.near')
  assert.equal(wallets[1]?.nearAccountId, undefined)

  const reusedUnset = importSameMnemonic(
    wallets,
    { accountIds: [], createNamed: true },
    implicit,
    allocateId
  )
  assert.deepEqual(reusedUnset, wallets)

  const storedImplicit = [
    { id: 'named', nearAccountId: 'alice.near' },
    { id: 'implicit-wallet', nearAccountId: implicit }
  ]
  assert.deepEqual(
    importSameMnemonic(storedImplicit, { accountIds: [], createNamed: true }, implicit, allocateId),
    storedImplicit
  )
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

function shieldAccount(
  overrides: Partial<NearShieldAccountRef> & Pick<NearShieldAccountRef, 'key'>
): NearShieldAccountRef {
  return {
    keyDomainKey: implicit,
    nearOnly: false,
    createdAt: 1,
    sharesMnemonicPea: true,
    implicitIdentity: false,
    ...overrides
  }
}

test('hides shield actions only on a later named NEAR-only mnemonic wallet', () => {
  const primary = shieldAccount({
    key: 'wallet-1:account-1',
    nearOnly: false,
    createdAt: 1
  })
  const namedExtra = shieldAccount({
    key: 'wallet-2:account-2',
    nearOnly: true,
    createdAt: 2
  })
  const implicitExtra = shieldAccount({
    key: 'wallet-3:account-3',
    nearOnly: true,
    createdAt: 3,
    implicitIdentity: true
  })
  const sole = shieldAccount({
    key: 'wallet-4:account-4',
    keyDomainKey: 'cd'.repeat(32),
    nearOnly: true,
    createdAt: 4
  })
  const privateKeyExtra = shieldAccount({
    key: 'wallet-5:account-5',
    nearOnly: true,
    createdAt: 5,
    sharesMnemonicPea: false
  })
  const ledgerExtra = shieldAccount({
    key: 'wallet-6:account-6',
    nearOnly: true,
    createdAt: 6,
    sharesMnemonicPea: false
  })
  const catalog = [primary, namedExtra, implicitExtra, sole, privateKeyExtra, ledgerExtra]
  assert.equal(hidesNearShieldActions(primary, catalog), false)
  assert.equal(hidesNearShieldActions(namedExtra, catalog), true)
  assert.equal(hidesNearShieldActions(implicitExtra, catalog), false)
  assert.equal(hidesNearShieldActions(sole, catalog), false)
  assert.equal(hidesNearShieldActions(privateKeyExtra, catalog), false)
  assert.equal(hidesNearShieldActions(ledgerExtra, catalog), false)
  assert.equal(hidesNearShieldActions(namedExtra, null), true)
  assert.equal(hidesNearShieldActions(primary, null), false)
  assert.equal(hidesNearShieldActions(implicitExtra, null), false)
  assert.equal(hidesNearShieldActions(privateKeyExtra, null), false)
  assert.equal(hidesNearShieldActions(ledgerExtra, null), false)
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
