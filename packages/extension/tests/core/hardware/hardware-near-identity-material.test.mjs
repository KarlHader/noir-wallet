import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ed25519 } from '@noble/curves/ed25519'
import { utils } from 'near-api-js'

import { bytesToHex } from '../../../src/lib/bytes.ts'
import { createMultiAccountsHardwareCredential } from '../../../src/core/wallet/hardware-wallet-data.ts'
import {
  createLedgerMultichainHardwareCredential,
  ledgerNearOnlyCredential
} from '../../../src/core/wallet/ledger-hardware-credential.ts'
import { projectKeystoneMultiCoinAccounts } from '../../../src/lib/keystone/public-account-projection.ts'
import {
  KeystoneHardwareProvisioningCoordinator,
  keystoneCredentialIdentityMaterial
} from '../../../src/infrastructure/keyring/keystone-hardware-provisioning-coordinator.ts'
import {
  LedgerHardwareProvisioningCoordinator,
  ledgerPublicRootIdentityMaterial
} from '../../../src/infrastructure/keyring/ledger-hardware-provisioning-coordinator.ts'
import { InMemoryCredentialRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'

const PUBLIC_KEY = '03fd433450b6924b4f7efdd5d1ed017d364be95ab2b592dc8bddb3b00c1c24f63f'
const CHAIN_CODE = '72ede7334d5acf91c6fda622c205199c595a31f9218ed30792d301d5ee9e3a88'
const NAMED_ACCOUNT_ID = 'alice.near'

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return bytesToHex(new Uint8Array(digest))
}

class MemoryStorage {
  constructor() {
    this.pointer = null
    this.snapshots = new Map()
  }

  async getActivePointer() {
    return this.pointer
  }

  async getSnapshot(generationId) {
    return this.snapshots.get(generationId) ?? null
  }

  async stage(snapshot) {
    const current = this.snapshots.get(snapshot.manifest.generationId)
    if (current && JSON.stringify(current) !== JSON.stringify(snapshot)) {
      throw new Error('generation conflict')
    }
    this.snapshots.set(snapshot.manifest.generationId, snapshot)
  }

  async commit(pointer, expectedGenerationId) {
    if ((this.pointer?.generationId ?? null) !== expectedGenerationId) {
      return 'active-generation-changed'
    }
    this.pointer = pointer
    return 'committed'
  }

  async discardUncommittedGeneration(generationId) {
    this.snapshots.delete(generationId)
  }
}

function keystoneCredential() {
  return createMultiAccountsHardwareCredential({
    type: 'multi-accounts',
    masterFingerprintHex: 'e9181cf3',
    keys: [
      {
        publicKeyHex: PUBLIC_KEY,
        derivationPath: "m/44'/60'/0'/0/0",
        sourceFingerprintHex: 'e9181cf3'
      },
      {
        publicKeyHex: PUBLIC_KEY,
        chainCodeHex: CHAIN_CODE,
        derivationPath: "m/84'/0'/0'",
        sourceFingerprintHex: 'e9181cf3',
        parentFingerprintHex: '0d5de1d7'
      }
    ],
    device: 'Keystone 3 Pro',
    version: '2.0.0'
  })
}

function expectedKeystoneMaterial(credential) {
  const accountExport = credential.accountExport
  const projected = projectKeystoneMultiCoinAccounts(
    {
      type: 'multi-accounts',
      masterFingerprintHex: accountExport.masterFingerprintHex,
      keys: accountExport.keys,
      ...(accountExport.device === undefined ? {} : { device: accountExport.device }),
      ...(accountExport.deviceId === undefined ? {} : { deviceId: accountExport.deviceId }),
      ...(accountExport.version === undefined ? {} : { version: accountExport.version })
    },
    'mainnet'
  )
  const supported = projected.filter(
    account => account.family === 'evm' || account.family === 'bitcoin'
  )
  const anchor =
    supported.find(account => account.accountIndex === 0 && account.family === 'evm') ??
    supported.find(account => account.accountIndex === 0 && account.family === 'bitcoin')
  return JSON.stringify([
    'noir-keystone-public-root-v1',
    credential.firmwareProfile,
    accountExport.protocol,
    accountExport.protocol === 'zcash-accounts-v1'
      ? accountExport.seedFingerprintHex
      : accountExport.masterFingerprintHex,
    anchor.family,
    anchor.derivationPath,
    anchor.identity
  ])
}

function ledgerCredential() {
  const nearBytes = ed25519.getPublicKey(new Uint8Array(32).fill(8))
  return createLedgerMultichainHardwareCredential({
    accounts: [
      {
        family: 'near',
        accountIndex: 0,
        derivationPath: "m/44'/397'/0'/0'/1'",
        publicKey: `ed25519:${utils.serialize.base_encode(nearBytes)}`,
        address: Buffer.from(nearBytes).toString('hex')
      }
    ],
    deviceModel: 'nanoX',
    deviceName: 'Ledger Nano X'
  })
}

function coordinator(Coordinator) {
  const storageRepository = new MemoryStorage()
  return {
    storageRepository,
    coordinator: new Coordinator({
      credentialRepository: new InMemoryCredentialRepository(),
      storageRepository,
      now: () => 1_700_000_000_000
    })
  }
}

test('Keystone public-root material changes only when an account id is passed', async () => {
  const credential = keystoneCredential()
  const omitted = keystoneCredentialIdentityMaterial(credential, 'mainnet')
  const omittedAgain = keystoneCredentialIdentityMaterial(credential, 'mainnet', undefined)
  const historical = expectedKeystoneMaterial(credential)
  assert.equal(omitted, historical)
  assert.equal(omittedAgain, historical)
  assert.equal(historical.includes(NAMED_ACCOUNT_ID), false)

  const named = keystoneCredentialIdentityMaterial(credential, 'mainnet', NAMED_ACCOUNT_ID)
  assert.deepEqual(JSON.parse(named), [...JSON.parse(historical), NAMED_ACCOUNT_ID])
  assert.notEqual(named, historical)
  assert.throws(
    () => keystoneCredentialIdentityMaterial(credential, 'mainnet', 'Not an account'),
    /Keystone NEAR account ID/
  )

  const first = coordinator(KeystoneHardwareProvisioningCoordinator)
  const second = coordinator(KeystoneHardwareProvisioningCoordinator)
  const without = await first.coordinator.provision({
    credential,
    displayName: 'Keystone Multi-Coin',
    password: 'keystone-provisioning-password',
    network: 'mainnet'
  })
  const withAccount = await second.coordinator.provision({
    credential,
    displayName: 'Keystone Multi-Coin',
    password: 'keystone-provisioning-password',
    network: 'mainnet',
    nearAccountId: NAMED_ACCOUNT_ID
  })
  assert.equal(without.keyDomainId, `wallet:keystone-v2:${await sha256(historical)}`)
  assert.equal(withAccount.keyDomainId, `wallet:keystone-v2:${await sha256(named)}`)
  assert.notEqual(withAccount.keyDomainId, without.keyDomainId)

  const snapshot = await second.storageRepository.getSnapshot(withAccount.generationId)
  const projectedValues = [
    ...snapshot.chainAccounts.map(account => account.identity.value),
    ...snapshot.addresses.map(address => address.value)
  ]
  assert.equal(projectedValues.includes(NAMED_ACCOUNT_ID), false)
})

test('Ledger public-root material changes only when an account id is passed', async () => {
  const credential = ledgerCredential()
  const anchor = credential.accountExport.accounts[0]
  const historical = JSON.stringify([
    'noir-ledger-public-root-v3',
    anchor.family,
    anchor.derivationPath,
    anchor.publicKey
  ])
  const omitted = ledgerPublicRootIdentityMaterial(anchor)
  const omittedAgain = ledgerPublicRootIdentityMaterial(anchor, undefined)
  assert.equal(omitted, historical)
  assert.equal(omittedAgain, historical)
  assert.equal(historical.includes(NAMED_ACCOUNT_ID), false)

  const named = ledgerPublicRootIdentityMaterial(anchor, NAMED_ACCOUNT_ID)
  assert.deepEqual(JSON.parse(named), [...JSON.parse(historical), NAMED_ACCOUNT_ID])
  assert.notEqual(named, historical)
  assert.throws(
    () => ledgerPublicRootIdentityMaterial(anchor, 'Not an account'),
    /Ledger NEAR account ID/
  )

  const input = {
    credential,
    displayName: 'Ledger',
    password: 'test-ledger-password',
    network: 'mainnet'
  }
  const first = coordinator(LedgerHardwareProvisioningCoordinator)
  const second = coordinator(LedgerHardwareProvisioningCoordinator)
  const without = await first.coordinator.provision(input)
  const withAccount = await second.coordinator.provision({
    ...input,
    nearAccountId: NAMED_ACCOUNT_ID
  })
  assert.equal(without.keyDomainId, `wallet:ledger-v3:${await sha256(historical)}`)
  assert.equal(withAccount.keyDomainId, `wallet:ledger-v3:${await sha256(named)}`)
  assert.notEqual(withAccount.keyDomainId, without.keyDomainId)

  const snapshot = await second.storageRepository.getSnapshot(withAccount.generationId)
  const nearChain = snapshot.chainAccounts.find(account => String(account.scope.chainId).startsWith('near:'))
  assert.equal(nearChain.identity.value, anchor.address)
  assert.notEqual(nearChain.identity.value, NAMED_ACCOUNT_ID)
  assert.equal(JSON.stringify(credential).includes(NAMED_ACCOUNT_ID), false)
})

function keystoneCredentialWithNear() {
  const nearPublic = bytesToHex(ed25519.getPublicKey(new Uint8Array(32).fill(4)))
  const base = keystoneCredential()
  return createMultiAccountsHardwareCredential({
    type: 'multi-accounts',
    masterFingerprintHex: base.accountExport.masterFingerprintHex,
    keys: [
      ...base.accountExport.keys,
      {
        publicKeyHex: nearPublic,
        derivationPath: "m/44'/397'/0'",
        sourceFingerprintHex: base.accountExport.masterFingerprintHex
      }
    ],
    device: base.accountExport.device,
    version: base.accountExport.version
  })
}

test('binding a NEAR account does not change the public-root hash or the credential', async () => {
  const credential = keystoneCredentialWithNear()
  const omitted = keystoneCredentialIdentityMaterial(credential, 'mainnet')
  const named = keystoneCredentialIdentityMaterial(credential, 'mainnet', NAMED_ACCOUNT_ID)
  assert.equal(omitted, keystoneCredentialIdentityMaterial(keystoneCredential(), 'mainnet'))
  assert.equal(JSON.stringify(credential).includes(NAMED_ACCOUNT_ID), false)

  const bound = coordinator(KeystoneHardwareProvisioningCoordinator)
  const boundResult = await bound.coordinator.provision({
    credential,
    displayName: 'Keystone Multi-Coin',
    password: 'keystone-provisioning-password',
    network: 'mainnet',
    boundNearAccountId: NAMED_ACCOUNT_ID
  })
  assert.equal(boundResult.keyDomainId, `wallet:keystone-v2:${await sha256(omitted)}`)
  const boundSnapshot = await bound.storageRepository.getSnapshot(boundResult.generationId)
  const boundNear = boundSnapshot.chainAccounts.find(account =>
    String(account.scope.chainId).startsWith('near:')
  )
  assert.equal(boundNear.identity.value, NAMED_ACCOUNT_ID)

  const hashed = coordinator(KeystoneHardwareProvisioningCoordinator)
  const hashedResult = await hashed.coordinator.provision({
    credential,
    displayName: 'Keystone Multi-Coin',
    password: 'keystone-provisioning-password',
    network: 'mainnet',
    nearAccountId: NAMED_ACCOUNT_ID,
    boundNearAccountId: NAMED_ACCOUNT_ID
  })
  assert.equal(hashedResult.keyDomainId, `wallet:keystone-v2:${await sha256(named)}`)
  const hashedSnapshot = await hashed.storageRepository.getSnapshot(hashedResult.generationId)
  const hashedNear = hashedSnapshot.chainAccounts.find(account =>
    String(account.scope.chainId).startsWith('near:')
  )
  assert.equal(hashedNear.identity.value, NAMED_ACCOUNT_ID)
  assert.equal(JSON.stringify(credential).includes(NAMED_ACCOUNT_ID), false)

  const nearOnly = coordinator(KeystoneHardwareProvisioningCoordinator)
  const nearOnlyResult = await nearOnly.coordinator.provision({
    credential,
    displayName: 'Keystone NEAR',
    password: 'keystone-provisioning-password',
    network: 'mainnet',
    nearAccountId: NAMED_ACCOUNT_ID,
    boundNearAccountId: NAMED_ACCOUNT_ID,
    nearOnly: true
  })
  assert.equal(nearOnlyResult.keyDomainId, `wallet:keystone-v2:${await sha256(named)}`)
  const nearOnlySnapshot = await nearOnly.storageRepository.getSnapshot(nearOnlyResult.generationId)
  const domainChains = nearOnlySnapshot.chainAccounts.filter(
    account => account.scope.keyDomainId === nearOnlyResult.keyDomainId
  )
  assert.equal(domainChains.length > 0, true)
  assert.equal(
    domainChains.every(account => String(account.scope.chainId).startsWith('near:')),
    true
  )
  assert.equal(JSON.stringify(credential).includes(NAMED_ACCOUNT_ID), false)

  const ledger = ledgerCredential()
  const ledgerInput = {
    credential: ledger,
    displayName: 'Ledger',
    password: 'test-ledger-password',
    network: 'mainnet'
  }
  const ledgerBound = coordinator(LedgerHardwareProvisioningCoordinator)
  const ledgerBoundResult = await ledgerBound.coordinator.provision({
    ...ledgerInput,
    boundNearAccountId: NAMED_ACCOUNT_ID
  })
  const ledgerAnchor = ledger.accountExport.accounts[0]
  const historical = ledgerPublicRootIdentityMaterial(ledgerAnchor)
  const namedLedger = ledgerPublicRootIdentityMaterial(ledgerAnchor, NAMED_ACCOUNT_ID)
  assert.equal(ledgerBoundResult.keyDomainId, `wallet:ledger-v3:${await sha256(historical)}`)
  const ledgerSnapshot = await ledgerBound.storageRepository.getSnapshot(
    ledgerBoundResult.generationId
  )
  const ledgerNear = ledgerSnapshot.chainAccounts.find(account =>
    String(account.scope.chainId).startsWith('near:')
  )
  assert.equal(ledgerNear.identity.value, NAMED_ACCOUNT_ID)
  assert.equal(JSON.stringify(ledger).includes(NAMED_ACCOUNT_ID), false)

  const ledgerNamed = coordinator(LedgerHardwareProvisioningCoordinator)
  const ledgerNamedResult = await ledgerNamed.coordinator.provision({
    ...ledgerInput,
    nearAccountId: NAMED_ACCOUNT_ID,
    boundNearAccountId: NAMED_ACCOUNT_ID
  })
  assert.equal(ledgerNamedResult.keyDomainId, `wallet:ledger-v3:${await sha256(namedLedger)}`)
  const ledgerNamedSnapshot = await ledgerNamed.storageRepository.getSnapshot(
    ledgerNamedResult.generationId
  )
  const ledgerNamedNear = ledgerNamedSnapshot.chainAccounts.find(account =>
    String(account.scope.chainId).startsWith('near:')
  )
  assert.equal(ledgerNamedNear.identity.value, NAMED_ACCOUNT_ID)
  assert.equal(JSON.stringify(ledger).includes(NAMED_ACCOUNT_ID), false)

  const nearOnlyLedger = ledgerNearOnlyCredential(ledger)
  assert.deepEqual(nearOnlyLedger.capabilities, ['near'])
  assert.equal(nearOnlyLedger.accountExport.accounts.length, 1)
  assert.equal(JSON.stringify(nearOnlyLedger).includes(NAMED_ACCOUNT_ID), false)
})
