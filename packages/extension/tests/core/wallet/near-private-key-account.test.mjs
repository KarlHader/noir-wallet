import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getNearNetworkConfig } from '../../../src/config/networks.ts'
import {
  importedPrivateKeyIdentityMaterial,
  PrivateKeyProvisioningCoordinator
} from '../../../src/infrastructure/keyring/private-key-provisioning-coordinator.ts'
import { InMemoryCredentialRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'

const PASSWORD = 'synthetic-near-private-key-password'
const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'
const NAMED = 'alice.near'
const CHAIN_ID = getNearNetworkConfig('mainnet').chainId
const VAULT = {
  version: 1,
  kdf: 'argon2id',
  kdfParams: { memoryKib: 19 * 1024, iterations: 2, parallelism: 1 },
  cipher: 'xchacha20poly1305',
  salt: '11'.repeat(16),
  nonce: '22'.repeat(24),
  ciphertext: '33'.repeat(32)
}

class MemoryStorage {
  pointer = null
  snapshots = new Map()

  async getActivePointer() {
    return this.pointer
  }

  async getSnapshot(id) {
    return this.snapshots.get(id) ?? null
  }

  async stage(snapshot) {
    const previous = this.snapshots.get(snapshot.manifest.generationId)
    if (previous && JSON.stringify(previous) !== JSON.stringify(snapshot)) {
      throw new Error('Storage generation conflict')
    }
    this.snapshots.set(snapshot.manifest.generationId, snapshot)
  }

  async commit(pointer, expected) {
    if ((this.pointer?.generationId ?? null) !== expected) return 'active-generation-changed'
    this.pointer = pointer
    return 'committed'
  }

  async discardUncommittedGeneration(id) {
    this.snapshots.delete(id)
  }
}

function namedDiscovery() {
  return {
    implicitAccountId: IMPLICIT,
    primaryAccountId: NAMED,
    accountIds: [NAMED, IMPLICIT]
  }
}

function fixture(discover) {
  const credentialRepository = new InMemoryCredentialRepository()
  const storageRepository = new MemoryStorage()
  let clock = 1_700_000_000_000
  const coordinator = new PrivateKeyProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => ++clock,
    discoverNearAccounts: discover
  })
  coordinator.derive = async () => ({
    vault: VAULT,
    scope: { chainFamily: 'near' },
    derived: [
      {
        chainId: CHAIN_ID,
        address: IMPLICIT,
        addressScheme: 'near',
        publicKey: PUBLIC_KEY
      }
    ]
  })
  const input = {
    privateKey: 'ed25519:synthetic-near-key',
    chainFamily: 'near',
    displayName: 'Imported NEAR Wallet',
    password: PASSWORD,
    network: 'mainnet'
  }
  return {
    credentialRepository,
    storageRepository,
    coordinator,
    input,
    snapshot: async () => storageRepository.getSnapshot(storageRepository.pointer.generationId)
  }
}

function digest(value) {
  return crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(value))
    .then(buffer =>
      [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('')
    )
}

function privateKeyDomainId(accountId) {
  const derived = [{ chainId: CHAIN_ID, address: IMPLICIT, publicKey: PUBLIC_KEY }]
  const material =
    accountId === undefined
      ? importedPrivateKeyIdentityMaterial({ chainFamily: 'near' }, derived)
      : importedPrivateKeyIdentityMaterial({ chainFamily: 'near' }, derived, accountId)
  return digest(material).then(hash => `wallet:private-key-v2:${hash}`)
}

function nearBinding(snapshot, keyDomainId) {
  const account = snapshot.chainAccounts.find(
    item => item.scope.chainId === CHAIN_ID && item.scope.keyDomainId === keyDomainId
  )
  if (!account) throw new Error(`missing NEAR chain account for ${keyDomainId}`)
  return {
    signerId: account.identity.value,
    addresses: snapshot.addresses
      .filter(item => item.chainAccountId === account.id)
      .map(item => ({
        value: item.value,
        preferred: item.preferredForReceive,
        purpose: item.purpose
      }))
  }
}

test('omitting a selected NEAR account id keeps the implicit identity', async () => {
  const named = fixture(async () => namedDiscovery())
  const implicit = fixture(async () => {
    throw new Error('NEAR account discovery failed with HTTP 503')
  })
  const selected = fixture(async () => namedDiscovery())
  const imported = await named.coordinator.provision(named.input)
  const fallback = await implicit.coordinator.provision(implicit.input)
  const bound = await selected.coordinator.provision({
    ...selected.input,
    selectedNearAccountId: NAMED
  })

  assert.equal(imported.status, 'committed')
  assert.equal(imported.keyDomainId, await privateKeyDomainId())
  assert.equal(fallback.keyDomainId, imported.keyDomainId)
  assert.equal(bound.keyDomainId, await privateKeyDomainId(NAMED))
  assert.notEqual(bound.keyDomainId, imported.keyDomainId)
  assert.deepEqual(nearBinding(await named.snapshot(), imported.keyDomainId), {
    signerId: IMPLICIT,
    addresses: [{ value: IMPLICIT, preferred: true, purpose: 'identity' }]
  })
  assert.equal(
    nearBinding(await implicit.snapshot(), fallback.keyDomainId).signerId,
    IMPLICIT
  )
  assert.deepEqual(nearBinding(await selected.snapshot(), bound.keyDomainId), {
    signerId: NAMED,
    addresses: [
      { value: NAMED, preferred: true, purpose: 'identity' },
      { value: IMPLICIT, preferred: false, purpose: 'receive' }
    ]
  })
})

test('NEAR private-key preview keeps the implicit identity and lists discovered accounts', async () => {
  const state = fixture(async () => namedDiscovery())
  const preview = await state.coordinator.preview({
    privateKey: state.input.privateKey,
    chainFamily: 'near',
    password: PASSWORD,
    network: 'mainnet'
  })
  assert.deepEqual(
    preview.addresses.map(item => ({
      address: item.address,
      preferredForReceive: item.preferredForReceive
    })),
    [
      { address: IMPLICIT, preferredForReceive: true },
      { address: NAMED, preferredForReceive: false }
    ]
  )
  const selected = await state.coordinator.preview({
    privateKey: state.input.privateKey,
    chainFamily: 'near',
    password: PASSWORD,
    network: 'mainnet',
    selectedNearAccountId: NAMED
  })
  assert.deepEqual(
    selected.addresses.map(item => ({
      address: item.address,
      preferredForReceive: item.preferredForReceive
    })),
    [
      { address: NAMED, preferredForReceive: true },
      { address: IMPLICIT, preferredForReceive: false }
    ]
  )
})

test('reconcileImplicitNearAccounts returns the same snapshot', async () => {
  let fail = true
  const state = fixture(async () => {
    if (fail) throw new Error('NEAR account discovery failed with HTTP 503')
    return namedDiscovery()
  })
  const importedWallet = await state.coordinator.provision(state.input)
  const imported = await state.snapshot()
  assert.equal(nearBinding(imported, importedWallet.keyDomainId).signerId, IMPLICIT)

  const unchanged = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.deepEqual(unchanged, { status: 'unchanged', upgradedAccounts: 0 })
  assert.deepEqual(await state.snapshot(), imported)

  fail = false
  const afterDiscovery = await state.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.deepEqual(afterDiscovery, { status: 'unchanged', upgradedAccounts: 0 })
  assert.deepEqual(await state.snapshot(), imported)

  const named = fixture(async () => namedDiscovery())
  const namedWallet = await named.coordinator.provision({
    ...named.input,
    selectedNearAccountId: NAMED
  })
  const bound = await named.snapshot()
  assert.equal(nearBinding(bound, namedWallet.keyDomainId).signerId, NAMED)
  const kept = await named.coordinator.reconcileImplicitNearAccounts('mainnet')
  assert.deepEqual(kept, { status: 'unchanged', upgradedAccounts: 0 })
  assert.deepEqual(await named.snapshot(), bound)
  assert.deepEqual(await state.snapshot(), imported)
})

test('importing a named NEAR account beside an implicit private key commits a second wallet', async () => {
  const state = fixture(async () => {
    throw new Error('NEAR account discovery failed with HTTP 503')
  })
  const first = await state.coordinator.provision(state.input)
  const retry = new PrivateKeyProvisioningCoordinator({
    credentialRepository: state.credentialRepository,
    storageRepository: state.storageRepository,
    now: () => 1_800_000_000_000,
    discoverNearAccounts: async () => namedDiscovery()
  })
  retry.derive = state.coordinator.derive
  const second = await retry.provision({ ...state.input, selectedNearAccountId: NAMED })
  const snapshot = await state.snapshot()

  assert.equal(second.status, 'committed')
  assert.equal(first.keyDomainId, await privateKeyDomainId())
  assert.equal(second.keyDomainId, await privateKeyDomainId(NAMED))
  assert.notEqual(second.keyDomainId, first.keyDomainId)
  assert.notEqual(second.accountId, first.accountId)
  assert.equal(nearBinding(snapshot, first.keyDomainId).signerId, IMPLICIT)
  assert.equal(nearBinding(snapshot, second.keyDomainId).signerId, NAMED)
})

test('reimporting a claimed NEAR name reuses the wallet and an implicit import opens a companion', async () => {
  const state = fixture(async () => {
    throw new Error('NEAR account discovery failed with HTTP 503')
  })
  const first = await state.coordinator.provision(state.input)
  await state.coordinator.rebindNearIdentity({
    network: 'mainnet',
    walletId: first.keyDomainId,
    accountId: first.accountId,
    namedAccountId: NAMED,
    implicitAddress: IMPLICIT,
    publicKey: PUBLIC_KEY
  })
  const claimed = await state.coordinator.provision({
    ...state.input,
    selectedNearAccountId: NAMED
  })
  let snapshot = await state.snapshot()

  assert.equal(claimed.status, 'already-committed')
  assert.equal(claimed.keyDomainId, first.keyDomainId)
  assert.equal(claimed.accountId, first.accountId)
  assert.equal(first.keyDomainId, await privateKeyDomainId())
  assert.deepEqual(nearBinding(snapshot, first.keyDomainId), {
    signerId: NAMED,
    addresses: [
      { value: NAMED, preferred: true, purpose: 'identity' },
      { value: IMPLICIT, preferred: false, purpose: 'receive' }
    ]
  })

  const companion = await state.coordinator.provision(state.input)
  snapshot = await state.snapshot()
  const companionMaterial = importedPrivateKeyIdentityMaterial(
    { chainFamily: 'near' },
    [{ chainId: CHAIN_ID, address: IMPLICIT, publicKey: PUBLIC_KEY }],
    IMPLICIT
  )

  assert.equal(companion.status, 'committed')
  assert.equal(JSON.parse(companionMaterial)[3], IMPLICIT)
  assert.equal(companion.keyDomainId, `wallet:private-key-v2:${await digest(companionMaterial)}`)
  assert.notEqual(companion.keyDomainId, first.keyDomainId)
  assert.deepEqual(nearBinding(snapshot, first.keyDomainId), {
    signerId: NAMED,
    addresses: [
      { value: NAMED, preferred: true, purpose: 'identity' },
      { value: IMPLICIT, preferred: false, purpose: 'receive' }
    ]
  })
  assert.deepEqual(nearBinding(snapshot, companion.keyDomainId), {
    signerId: IMPLICIT,
    addresses: [{ value: IMPLICIT, preferred: true, purpose: 'identity' }]
  })
})
