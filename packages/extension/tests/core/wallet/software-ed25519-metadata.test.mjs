import { test } from 'node:test'
import { expect } from '@playwright/test'

import { nearImplicitAccountIdFromPublicKey } from '../../../src/core/chains/near/identifiers.ts'
import { createKeyringCommandSuccess } from '../../../src/core/keyring/ports/index.ts'
import { parseKeyDomainId } from '../../../src/core/keyring/domain/index.ts'
import { getNearNetworkConfig } from '../../../src/config/networks.ts'
import { BackgroundMultichainTransport } from '../../../src/infrastructure/keyring/multichain/background-transport.ts'
import { credentialSession } from '../../../src/background/credential-session.ts'
import { deriveSoftwareEd25519NetworkMetadata } from '../../../src/background/software-ed25519-metadata.ts'

const publicKey = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const implicitAccountId = nearImplicitAccountIdFromPublicKey(publicKey)
const keyDomainId = parseKeyDomainId('key-domain:near-metadata-test')
const binding = {
  kind: 'credential',
  keyDomainId,
  credentialGenerationId: 'credential-generation:1',
  globalUnlockEpoch: 'global-unlock:1'
}

function derivedNearAccount() {
  const chainId = getNearNetworkConfig('mainnet').chainId
  const derivationPath = "m/44'/397'/0'"
  return {
    chainId,
    derivation: { scheme: 'slip10', path: derivationPath },
    identity: { kind: 'account-identifier', value: implicitAccountId },
    addresses: [
      {
        value: implicitAccountId,
        scheme: 'near',
        purpose: 'identity',
        derivation: { scheme: 'slip10', path: derivationPath }
      }
    ],
    publicKey
  }
}

function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

async function deriveWithoutNetwork(boundNearAccountId) {
  const originalExecute = BackgroundMultichainTransport.prototype.execute
  const originalBinding = credentialSession.getCredentialBinding
  const originalFetch = globalThis.fetch
  const networkCalls = []
  BackgroundMultichainTransport.prototype.execute = async function execute(command) {
    return createKeyringCommandSuccess(command.commandId, derivedNearAccount())
  }
  credentialSession.getCredentialBinding = async () => binding
  globalThis.fetch = async (input, init) => {
    const url = requestUrl(input)
    const body = typeof init?.body === 'string' ? init.body : ''
    networkCalls.push({ url, body })
    throw new Error(`Unexpected network request ${url}`)
  }
  try {
    const metadata = await deriveSoftwareEd25519NetworkMetadata({
      keyDomainId,
      accountIndex: 0,
      network: 'mainnet',
      solanaEnabled: false,
      nearEnabled: true,
      ...(boundNearAccountId === undefined ? {} : { boundNearAccountId })
    })
    expect(networkCalls).toEqual([])
    return metadata
  } finally {
    BackgroundMultichainTransport.prototype.execute = originalExecute
    credentialSession.getCredentialBinding = originalBinding
    globalThis.fetch = originalFetch
  }
}

test('unbound NEAR metadata stays the derived implicit account without discovery requests', async () => {
  const metadata = await deriveWithoutNetwork()
  expect(metadata.solana).toBeUndefined()
  expect(metadata.near).toMatchObject({
    chainId: 'near:mainnet',
    address: implicitAccountId,
    publicKey,
    derivationPath: "m/44'/397'/0'",
    implicitAddress: implicitAccountId,
    accountIds: [implicitAccountId],
    namedAccountDiscovery: 'resolved'
  })
})

test('bound NEAR metadata uses the supplied account without discovery requests', async () => {
  const metadata = await deriveWithoutNetwork('alice.near')
  expect(metadata.near).toMatchObject({
    address: 'alice.near',
    implicitAddress: implicitAccountId,
    accountIds: ['alice.near', implicitAccountId],
    namedAccountDiscovery: 'resolved',
    derivationPath: "m/44'/397'/0'"
  })
})
