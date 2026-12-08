import { parseAccountId } from '@/core/accounts/domain'
import {
  nearImplicitAccountIdFromPublicKey,
  nearPublicKeyFromImplicitAccountId,
  parseNearAccountId,
  parseNearPublicKey
} from '@/core/chains/near'
import {
  buildNamedAccountProofMessage,
  NAMED_ACCOUNT_PROOF_RECIPIENT,
  validateNamedAccountId
} from '@/core/chains/near/named-account'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { getNearNetworkConfig } from '@/config/networks'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import type { NearAccountSnapshot, NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import {
  NearAccountRelayerResponseError,
  submitNearNamedAccount
} from '@/infrastructure/chains/near/near-account-relayer-client'
import { DedupPromise, SerialTaskQueue, waitForDelayOrAbort } from '@/lib/async-utils'
import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import {
  DEFAULT_NETWORK,
  initializeRuntimeNetwork,
  isRuntimeNetworkInitialized
} from '@/lib/runtime-network'
import type { Network } from '@/types'
import { BalanceStore } from '@/store/balance/background'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { rehydrateWalletStore } from '@/store/wallet-store'

import { accountContextTransition } from './account-context-transition'
import { ActivityHistoryCache } from './activity-history-cache'
import { credentialLifecycle } from './credential-lifecycle'
import { credentialSession } from './credential-session'
import { createBackgroundNearDAppHandler } from './near-dapp'
import {
  decidePendingNearNamedAccountClaim,
  describeNearNamedAccountClaim,
  NEAR_NAMED_ACCOUNT_MAX_POLLS,
  NEAR_NAMED_ACCOUNT_POLL_INTERVAL_MS,
  type NearNamedAccountClaimObservation,
  type NearNamedAccountClaimPhase,
  type NearNamedAccountClaimStatus
} from './near-named-account-claim'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'

const CLAIMS_KEY = 'near_named_account_pending_claims_v1'
const RELAYER_UNAVAILABLE = 'NEAR account relayer is unavailable'

const claimWrites = new SerialTaskQueue()
const namedAccountOperations = new Map<string, DedupPromise<NearNamedAccountCreateResult>>()

let storageRepository: IndexedDbStorageV2Repository | null = null
let nearSigningClient: NearMultichainSigningClient | null = null
let bitcoinDerivationClient: BitcoinMultichainDerivationClient | null = null

export type NearNamedAccountErrorCode =
  | 'invalid'
  | 'taken'
  | 'unavailable'
  | 'unsupported_wallet'
  | 'implicit_required'
  | 'locked'
  | 'pending'

export class NearNamedAccountRequestError extends Error {
  readonly code: NearNamedAccountErrorCode

  constructor(code: NearNamedAccountErrorCode) {
    super(code)
    this.name = 'NearNamedAccountRequestError'
    this.code = code
  }
}

export interface NearNamedAccountCheckResult {
  readonly status: 'available' | 'taken' | 'invalid'
}

export interface NearNamedAccountCreateResult {
  readonly status: 'created' | 'already_created'
  readonly accountId: string
}

export type NearNamedAccountManualCheckResult =
  | { readonly status: 'invalid' }
  | {
      readonly status: 'valid'
      readonly accountId: string
      readonly kind: 'named' | 'implicit'
      readonly balanceRaw: string
    }

interface StoredNearNamedAccountClaim {
  readonly version: 1
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly namedAccountId: string
  readonly publicKey: string
  readonly implicitAddress: string
  readonly phase: NearNamedAccountClaimPhase
  readonly createdAt: number
}

interface NearAccountIdentity {
  readonly kind: 'software' | 'private-key'
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly accountIndex: number
  readonly currentIdentity: string
  readonly implicitAddress: string
  readonly publicKey: string
  readonly derivationPath: string
}

type PreparedNearNamedAccount =
  | { readonly kind: 'claim'; readonly claim: StoredNearNamedAccountClaim }
  | { readonly kind: 'result'; readonly result: NearNamedAccountCreateResult }

function storage(): IndexedDbStorageV2Repository {
  storageRepository ??= new IndexedDbStorageV2Repository()
  return storageRepository
}

function nearSigner(): NearMultichainSigningClient {
  // No Ledger bridge: hardware wallets cannot sign this path.
  nearSigningClient ??= new NearMultichainSigningClient({ credentials: credentialSession })
  return nearSigningClient
}

function bitcoinDerivation(): BitcoinMultichainDerivationClient {
  bitcoinDerivationClient ??= new BitcoinMultichainDerivationClient({
    credentials: credentialSession
  })
  return bitcoinDerivationClient
}

function nearRpc(network: Network): NearReadRpc {
  const config = getNearNetworkConfig(network)
  return createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
}

async function activeNetwork(): Promise<Network> {
  if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
  return DEFAULT_NETWORK
}

function claimScope(network: Network, walletId: string, accountId: string): string {
  return `${network}\n${walletId}\n${accountId}`
}

function operationKey(scope: string, namedAccountId: string): string {
  return `${scope}\n${namedAccountId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStoredClaim(value: unknown): value is StoredNearNamedAccountClaim {
  if (!isRecord(value)) return false
  return (
    value.version === 1 &&
    (value.network === 'mainnet' || value.network === 'testnet') &&
    typeof value.walletId === 'string' &&
    value.walletId.length > 0 &&
    typeof value.accountId === 'string' &&
    value.accountId.length > 0 &&
    typeof value.namedAccountId === 'string' &&
    typeof value.publicKey === 'string' &&
    typeof value.implicitAddress === 'string' &&
    (value.phase === 'unsent' || value.phase === 'submitted') &&
    typeof value.createdAt === 'number' &&
    Number.isSafeInteger(value.createdAt)
  )
}

function sameClaimScope(
  claim: StoredNearNamedAccountClaim,
  network: Network,
  walletId: string,
  accountId: string
): boolean {
  return claim.network === network && claim.walletId === walletId && claim.accountId === accountId
}

async function readClaims(): Promise<StoredNearNamedAccountClaim[]> {
  const stored = await chrome.storage.local.get(CLAIMS_KEY)
  const value = stored[CLAIMS_KEY]
  if (!Array.isArray(value)) return []
  return value.filter(isStoredClaim)
}

async function writeClaims(
  claims: readonly StoredNearNamedAccountClaim[]
): Promise<StoredNearNamedAccountClaim[]> {
  const next = claims.map(claim => Object.freeze({ ...claim }))
  await chrome.storage.local.set({ [CLAIMS_KEY]: next })
  return next
}

function readClaim(
  claims: readonly StoredNearNamedAccountClaim[],
  network: Network,
  walletId: string,
  accountId: string
): StoredNearNamedAccountClaim | undefined {
  return claims.find(claim => sameClaimScope(claim, network, walletId, accountId))
}

function storeClaim(claim: StoredNearNamedAccountClaim): Promise<StoredNearNamedAccountClaim> {
  const stored = Object.freeze({ ...claim })
  return claimWrites.run(async () => {
    const claims = await readClaims()
    await writeClaims([
      ...claims.filter(
        item => !sameClaimScope(item, claim.network, claim.walletId, claim.accountId)
      ),
      stored
    ])
    return stored
  })
}

function deleteClaim(claim: StoredNearNamedAccountClaim): Promise<void> {
  return claimWrites.run(async () => {
    const claims = await readClaims()
    await writeClaims(
      claims.filter(item => !sameClaimScope(item, claim.network, claim.walletId, claim.accountId))
    )
  })
}

export function deleteNearNamedAccountClaimsForWallet(walletId: string): Promise<void> {
  return claimWrites.run(async () => {
    const claims = await readClaims()
    await writeClaims(claims.filter(claim => claim.walletId !== walletId))
  })
}

function runNamedAccountOperation(
  scope: string,
  namedAccountId: string,
  operation: () => Promise<NearNamedAccountCreateResult>
): Promise<NearNamedAccountCreateResult> {
  const key = operationKey(scope, namedAccountId)
  for (const [pendingKey, pending] of namedAccountOperations) {
    if (pendingKey.startsWith(`${scope}\n`) && pendingKey !== key && pending.isPending) {
      return Promise.reject(new NearNamedAccountRequestError('pending'))
    }
  }
  const dedup = namedAccountOperations.get(key) ?? new DedupPromise<NearNamedAccountCreateResult>()
  namedAccountOperations.set(key, dedup)
  return dedup.run(operation).finally(() => {
    if (!dedup.isPending && namedAccountOperations.get(key) === dedup) {
      namedAccountOperations.delete(key)
    }
  })
}

function yoctoTotal(account: NearAccountSnapshot): string {
  if (
    !/^(?:0|[1-9][0-9]*)$/.test(account.amountRaw) ||
    !/^(?:0|[1-9][0-9]*)$/.test(account.lockedRaw)
  ) {
    throw new NearNamedAccountRequestError('unavailable')
  }
  return (BigInt(account.amountRaw) + BigInt(account.lockedRaw)).toString()
}

async function observeClaim(
  claim: StoredNearNamedAccountClaim
): Promise<NearNamedAccountClaimObservation> {
  try {
    const rpc = nearRpc(claim.network)
    const account = await rpc.getAccount(claim.namedAccountId)
    if (!account) return { account: 'missing' }
    if (account.accountId !== claim.namedAccountId) return { account: 'unknown' }
    const accessKey = await rpc.getAccessKey(claim.namedAccountId, claim.publicKey)
    if (
      !accessKey ||
      accessKey.accountId !== claim.namedAccountId ||
      accessKey.publicKey !== claim.publicKey
    ) {
      return { account: 'present', access: 'missing' }
    }
    return {
      account: 'present',
      access: accessKey.permission.kind === 'full-access' ? 'full-access' : 'limited'
    }
  } catch {
    return { account: 'unknown' }
  }
}

async function loadNearAccountIdentity(
  walletId: string,
  accountId: string,
  network: Network
): Promise<NearAccountIdentity> {
  const snapshot = await readActiveStorageV2Snapshot(storage())
  if (!snapshot) throw new NearNamedAccountRequestError('unavailable')
  let parsedWalletId
  let parsedAccountId
  try {
    parsedWalletId = parseKeyDomainId(walletId)
    parsedAccountId = parseAccountId(accountId)
  } catch {
    throw new NearNamedAccountRequestError('unsupported_wallet')
  }
  const keyDomain = snapshot.keyDomains.find(item => item.id === parsedWalletId)
  const account = snapshot.accounts.find(
    item => item.keyDomainId === parsedWalletId && item.id === parsedAccountId
  )
  if (!keyDomain || !account) throw new NearNamedAccountRequestError('unsupported_wallet')
  if (keyDomain.source.kind === 'hardware') {
    throw new NearNamedAccountRequestError('unsupported_wallet')
  }
  if (keyDomain.source.kind === 'private-key' && keyDomain.source.chainFamily !== 'near') {
    throw new NearNamedAccountRequestError('unsupported_wallet')
  }
  if (keyDomain.source.kind !== 'software' && keyDomain.source.kind !== 'private-key') {
    throw new NearNamedAccountRequestError('unsupported_wallet')
  }
  const chainId = parseChainId(getNearNetworkConfig(network).chainId).id
  const chainAccounts = snapshot.chainAccounts.filter(
    item =>
      item.scope.keyDomainId === parsedWalletId &&
      item.scope.accountId === parsedAccountId &&
      item.scope.chainId === chainId
  )
  if (chainAccounts.length !== 1 || chainAccounts[0].identity.kind !== 'account-identifier') {
    throw new NearNamedAccountRequestError('unavailable')
  }
  const chainAccount = chainAccounts[0]
  const implicitAddresses = snapshot.addresses.filter(
    address =>
      address.chainAccountId === chainAccount.id &&
      address.scheme === 'near' &&
      /^[0-9a-f]{64}$/.test(address.value)
  )
  if (implicitAddresses.length !== 1) throw new NearNamedAccountRequestError('unavailable')
  let publicKey: string
  try {
    publicKey = nearPublicKeyFromImplicitAccountId(implicitAddresses[0].value)
    parseNearPublicKey(publicKey)
  } catch {
    throw new NearNamedAccountRequestError('unavailable')
  }
  return Object.freeze({
    kind: keyDomain.source.kind,
    network,
    walletId,
    accountId,
    accountIndex: account.accountIndex,
    currentIdentity: chainAccount.identity.value,
    implicitAddress: implicitAddresses[0].value,
    publicKey,
    derivationPath: chainAccount.derivation.path
  })
}

async function signNamedAccountProof(
  identity: NearAccountIdentity,
  claim: StoredNearNamedAccountClaim
): Promise<{ readonly message: string; readonly nonce: string; readonly signature: string }> {
  const nonce = crypto.getRandomValues(new Uint8Array(32))
  const message = buildNamedAccountProofMessage({
    network: claim.network,
    accountId: claim.namedAccountId,
    publicKey: claim.publicKey,
    issuedAt: Math.floor(Date.now() / 1000)
  })
  const chainId = parseChainId(getNearNetworkConfig(claim.network).chainId).id
  const keyDomainId = parseKeyDomainId(identity.walletId)
  const signer = nearSigner()
  const prepared = await signer.prepare(keyDomainId, {
    kind: 'near-nep413-message',
    chainId,
    accountIndex: identity.accountIndex,
    request: {
      chainId,
      accountIndex: identity.accountIndex,
      accountId: identity.implicitAddress,
      message,
      recipient: NAMED_ACCOUNT_PROOF_RECIPIENT,
      nonce: [...nonce],
      callbackUrl: null,
      state: null
    }
  })
  if (
    prepared.operation !== 'message' ||
    prepared.execution.kind !== 'internal' ||
    prepared.expiresAt <= Date.now()
  ) {
    await signer.cancel(keyDomainId, prepared.commandId).catch(() => undefined)
    throw new NearNamedAccountRequestError('unavailable')
  }
  let consumed = false
  try {
    const result = await signer.confirm(keyDomainId, prepared.commandId)
    consumed = true
    if (
      result.kind !== 'signature' ||
      result.signature.encoding !== 'base64' ||
      result.address !== identity.implicitAddress
    ) {
      throw new NearNamedAccountRequestError('unavailable')
    }
    const signature = base64ToBytes(result.signature.value)
    const publicKey = result.publicKey.startsWith('ed25519:')
      ? result.publicKey
      : `ed25519:${result.publicKey}`
    if (signature.length !== 64 || publicKey !== identity.publicKey) {
      throw new NearNamedAccountRequestError('unavailable')
    }
    return { message, nonce: bytesToBase64(nonce), signature: result.signature.value }
  } finally {
    if (!consumed) await signer.cancel(keyDomainId, prepared.commandId).catch(() => undefined)
  }
}

async function rebindSoftwareIdentity(
  identity: NearAccountIdentity,
  claim: StoredNearNamedAccountClaim
): Promise<void> {
  await rehydrateWalletStore()
  if (!(await credentialSession.bindZcashCredential(identity.walletId))) {
    throw new NearNamedAccountRequestError('locked')
  }
  const zcashAddresses = await backgroundZcashWalletRuntime.deriveSoftwareWalletAddresses(
    identity.walletId,
    claim.network
  )
  const zcash = zcashAddresses[identity.accountId]
  if (!zcash) throw new NearNamedAccountRequestError('unavailable')
  const bitcoin = await bitcoinDerivation().deriveAddress(parseKeyDomainId(identity.walletId), {
    chainId: parseChainId(getBitcoinChainId(claim.network)).id,
    addressType: 'p2wpkh',
    accountIndex: identity.accountIndex,
    change: false,
    addressIndex: 0
  })
  await credentialLifecycle.rebindNearIdentity({
    kind: 'software',
    metadata: {
      keyDomainId: parseKeyDomainId(identity.walletId),
      accountId: parseAccountId(identity.accountId),
      accountIndex: identity.accountIndex,
      zcashNetwork: claim.network,
      zcashChainId: getZcashChainId(claim.network),
      zcashAddresses: zcash,
      bitcoin,
      near: {
        chainId: getNearNetworkConfig(claim.network).chainId,
        address: claim.namedAccountId,
        publicKey: claim.publicKey,
        derivationPath: identity.derivationPath,
        implicitAddress: claim.implicitAddress,
        accountIds: [claim.namedAccountId, claim.implicitAddress],
        namedAccountDiscovery: 'resolved',
        rebindNearIdentity: true
      }
    }
  })
}

async function dropNearAccountCache(claim: StoredNearNamedAccountClaim): Promise<void> {
  try {
    const scope = {
      keyDomainId: parseKeyDomainId(claim.walletId),
      accountId: parseAccountId(claim.accountId)
    }
    await BalanceStore.clearAccountCache(scope)
    const nearChainId = getNearNetworkConfig(claim.network).chainId
    const cache = new ActivityHistoryCache(claim.network)
    const record = await cache.read(scope)
    if (record) {
      const refreshedAtByChainId = Object.fromEntries(
        Object.entries(record.refreshedAtByChainId).filter(([chainId]) => chainId !== nearChainId)
      )
      const items = record.items.filter(
        item =>
          !item.segments.some(
            segment => segment.target.kind === 'onchain' && segment.target.chainId === nearChainId
          )
      )
      await cache.write(scope, refreshedAtByChainId, items)
    }
    await notifyBalanceChanged({
      keyDomainId: claim.walletId,
      accountId: claim.accountId,
      network: claim.network
    })
  } catch (error) {
    console.warn(
      '[NEAR named account] Cache refresh failed:',
      error instanceof Error ? error.name : 'UnknownError'
    )
  }
  try {
    await createBackgroundNearDAppHandler().notifyAccountsChanged()
  } catch (error) {
    console.warn(
      '[NEAR named account] Account notification failed:',
      error instanceof Error ? error.name : 'UnknownError'
    )
  }
}

async function finishClaim(
  claim: StoredNearNamedAccountClaim,
  status: NearNamedAccountCreateResult['status']
): Promise<NearNamedAccountCreateResult> {
  if (!(await credentialSession.hasUnlockSession())) {
    throw new NearNamedAccountRequestError('locked')
  }
  const identity = await loadNearAccountIdentity(claim.walletId, claim.accountId, claim.network)
  if (
    identity.publicKey !== claim.publicKey ||
    identity.implicitAddress !== claim.implicitAddress
  ) {
    await deleteClaim(claim)
    throw new NearNamedAccountRequestError('unavailable')
  }
  if (
    identity.currentIdentity !== identity.implicitAddress &&
    identity.currentIdentity !== claim.namedAccountId
  ) {
    await deleteClaim(claim)
    throw new NearNamedAccountRequestError('implicit_required')
  }
  if (identity.kind === 'software') await rebindSoftwareIdentity(identity, claim)
  else {
    await credentialLifecycle.rebindNearIdentity({
      kind: 'private-key',
      near: {
        network: claim.network,
        walletId: claim.walletId,
        accountId: claim.accountId,
        namedAccountId: claim.namedAccountId,
        implicitAddress: claim.implicitAddress,
        publicKey: claim.publicKey
      }
    })
  }
  await deleteClaim(claim)
  await dropNearAccountCache(claim)
  return { status, accountId: claim.namedAccountId }
}

async function submitClaim(claim: StoredNearNamedAccountClaim): Promise<
  | {
      readonly kind: 'submitted'
      readonly claim: StoredNearNamedAccountClaim
      readonly relayerStatus: NearNamedAccountCreateResult['status']
    }
  | { readonly kind: 'finished'; readonly result: NearNamedAccountCreateResult }
> {
  const identity = await loadNearAccountIdentity(claim.walletId, claim.accountId, claim.network)
  if (!(await credentialSession.hasUnlockSession())) {
    throw new NearNamedAccountRequestError('locked')
  }
  if (
    identity.currentIdentity !== identity.implicitAddress ||
    identity.publicKey !== claim.publicKey ||
    identity.implicitAddress !== claim.implicitAddress
  ) {
    throw new NearNamedAccountRequestError('implicit_required')
  }
  const proof = await signNamedAccountProof(identity, claim)
  let response: Awaited<ReturnType<typeof submitNearNamedAccount>>
  try {
    response = await submitNearNamedAccount({
      network: claim.network,
      accountId: claim.namedAccountId,
      publicKey: claim.publicKey,
      proof: {
        message: proof.message,
        nonce: proof.nonce,
        recipient: NAMED_ACCOUNT_PROOF_RECIPIENT,
        signature: proof.signature
      }
    })
  } catch (error) {
    const after = await observeClaim(claim)
    if (after.account === 'present' && after.access === 'full-access') {
      return { kind: 'finished', result: await finishClaim(claim, 'already_created') }
    }
    if (error instanceof Error && error.message === RELAYER_UNAVAILABLE) {
      throw new NearNamedAccountRequestError('unavailable')
    }
    if (error instanceof NearAccountRelayerResponseError) {
      await deleteClaim(claim)
      throw error
    }
    await deleteClaim(claim)
    throw new NearNamedAccountRequestError('unavailable')
  }
  const submitted = await storeClaim({ ...claim, phase: 'submitted' })
  return {
    kind: 'submitted',
    claim: submitted,
    relayerStatus: response.status === 'already_created' ? 'already_created' : 'created'
  }
}

async function settleClaim(
  claim: StoredNearNamedAccountClaim,
  recover: boolean
): Promise<NearNamedAccountCreateResult> {
  let current = claim
  let relayerStatus: NearNamedAccountCreateResult['status'] = 'created'
  let observation: NearNamedAccountClaimObservation = { account: 'unknown' }
  for (let attempt = 0; attempt < NEAR_NAMED_ACCOUNT_MAX_POLLS; attempt += 1) {
    observation = await observeClaim(current)
    const decision = decidePendingNearNamedAccountClaim({
      phase: current.phase,
      observation,
      recover,
      ageMs: Date.now() - current.createdAt
    })
    if (decision === 'finish') {
      return accountContextTransition.runActiveOperation(() =>
        finishClaim(current, current.phase === 'submitted' ? relayerStatus : 'already_created')
      )
    }
    if (decision === 'fail') {
      await accountContextTransition.runActiveOperation(() => deleteClaim(current))
      throw new NearNamedAccountRequestError(
        observation.account === 'present' ? 'taken' : 'unavailable'
      )
    }
    if (decision === 'submit') {
      const submitted = await accountContextTransition.runActiveOperation(() =>
        submitClaim(current)
      )
      if (submitted.kind === 'finished') return submitted.result
      current = submitted.claim
      relayerStatus = submitted.relayerStatus
      continue
    }
    await waitForDelayOrAbort(NEAR_NAMED_ACCOUNT_POLL_INTERVAL_MS)
    const claims = await readClaims()
    current = readClaim(claims, current.network, current.walletId, current.accountId) ?? current
  }
  if (current.phase === 'submitted' && observation.account === 'unknown') {
    throw new NearNamedAccountRequestError('unavailable')
  }
  await accountContextTransition.runActiveOperation(() => deleteClaim(current))
  throw new NearNamedAccountRequestError('unavailable')
}

async function prepareClaim(
  walletId: string,
  accountId: string,
  name: string,
  network: Network
): Promise<PreparedNearNamedAccount> {
  if (validateNamedAccountId(name, network) !== 'ok') {
    throw new NearNamedAccountRequestError('invalid')
  }
  if (!(await credentialSession.hasUnlockSession())) {
    throw new NearNamedAccountRequestError('locked')
  }
  const namedAccountId = parseNearAccountId(name, 'NEAR account ID')
  const identity = await loadNearAccountIdentity(walletId, accountId, network)
  if (identity.currentIdentity === namedAccountId) {
    const observation = await observeClaim({
      version: 1,
      network,
      walletId,
      accountId,
      namedAccountId,
      publicKey: identity.publicKey,
      implicitAddress: identity.implicitAddress,
      phase: 'submitted',
      createdAt: Date.now()
    })
    if (observation.account === 'present' && observation.access === 'full-access') {
      const claims = await readClaims()
      const existing = readClaim(claims, network, walletId, accountId)
      if (existing) await deleteClaim(existing)
      await dropNearAccountCache({
        version: 1,
        network,
        walletId,
        accountId,
        namedAccountId,
        publicKey: identity.publicKey,
        implicitAddress: identity.implicitAddress,
        phase: 'submitted',
        createdAt: Date.now()
      })
      return { kind: 'result', result: { status: 'already_created', accountId: namedAccountId } }
    }
    throw new NearNamedAccountRequestError('implicit_required')
  }
  if (identity.currentIdentity !== identity.implicitAddress) {
    throw new NearNamedAccountRequestError('implicit_required')
  }
  const claims = await readClaims()
  const existing = readClaim(claims, network, walletId, accountId)
  if (existing) {
    const sameIdentity =
      existing.namedAccountId === namedAccountId &&
      existing.publicKey === identity.publicKey &&
      existing.implicitAddress === identity.implicitAddress
    const decision = decidePendingNearNamedAccountClaim({
      phase: existing.phase,
      observation: await observeClaim(existing),
      recover: false,
      ageMs: Date.now() - existing.createdAt
    })
    if (!sameIdentity && decision !== 'fail') throw new NearNamedAccountRequestError('pending')
    if (!sameIdentity || decision === 'fail') await deleteClaim(existing)
    else return { kind: 'claim', claim: existing }
  }
  return {
    kind: 'claim',
    claim: await storeClaim({
      version: 1,
      network,
      walletId,
      accountId,
      namedAccountId,
      publicKey: identity.publicKey,
      implicitAddress: identity.implicitAddress,
      phase: 'unsent',
      createdAt: Date.now()
    })
  }
}

export async function checkNearNamedAccount(
  accountId: string
): Promise<NearNamedAccountCheckResult> {
  const network = await activeNetwork()
  if (validateNamedAccountId(accountId, network) !== 'ok') return { status: 'invalid' }
  try {
    const account = await nearRpc(network).getAccount(accountId)
    if (!account || account.accountId !== accountId) return { status: 'available' }
    return { status: 'taken' }
  } catch {
    throw new NearNamedAccountRequestError('unavailable')
  }
}

export async function checkManualNearAccount(
  accountId: string,
  publicKey: string
): Promise<NearNamedAccountManualCheckResult> {
  const network = await activeNetwork()
  let parsedAccountId: string
  let parsedPublicKey: string
  try {
    parsedAccountId = parseNearAccountId(accountId, 'NEAR account ID')
    parsedPublicKey = parseNearPublicKey(publicKey)
  } catch {
    return { status: 'invalid' }
  }
  try {
    const rpc = nearRpc(network)
    const [account, accessKey] = await Promise.all([
      rpc.getAccount(parsedAccountId),
      rpc.getAccessKey(parsedAccountId, parsedPublicKey)
    ])
    if (
      !account ||
      account.accountId !== parsedAccountId ||
      !accessKey ||
      accessKey.accountId !== parsedAccountId ||
      accessKey.publicKey !== parsedPublicKey ||
      accessKey.permission.kind !== 'full-access'
    ) {
      return { status: 'invalid' }
    }
    const implicit = nearImplicitAccountIdFromPublicKey(parsedPublicKey)
    return {
      status: 'valid',
      accountId: parsedAccountId,
      kind: parsedAccountId === implicit ? 'implicit' : 'named',
      balanceRaw: yoctoTotal(account)
    }
  } catch (error) {
    if (error instanceof NearNamedAccountRequestError) throw error
    throw new NearNamedAccountRequestError('unavailable')
  }
}

export async function createNearNamedAccount(input: {
  readonly walletId: string
  readonly accountId: string
  readonly name: string
}): Promise<NearNamedAccountCreateResult> {
  const network = await activeNetwork()
  const scope = claimScope(network, input.walletId, input.accountId)
  return runNamedAccountOperation(scope, input.name, async () => {
    const prepared = await accountContextTransition.runActiveOperation(() =>
      prepareClaim(input.walletId, input.accountId, input.name, network)
    )
    if (prepared.kind === 'result') return prepared.result
    return settleClaim(prepared.claim, false)
  })
}

function parsedClaimKeyDomainId(walletId: string) {
  try {
    return parseKeyDomainId(walletId)
  } catch {
    return null
  }
}

export async function getNearNamedAccountClaimStatus(input: {
  readonly walletId: string
  readonly accountId: string
}): Promise<NearNamedAccountClaimStatus> {
  const network = await activeNetwork()
  const claim = readClaim(await readClaims(), network, input.walletId, input.accountId)
  if (claim) {
    return describeNearNamedAccountClaim({
      network,
      claimNamedAccountId: claim.namedAccountId
    })
  }
  try {
    const identity = await loadNearAccountIdentity(input.walletId, input.accountId, network)
    return describeNearNamedAccountClaim({
      network,
      currentIdentity: identity.currentIdentity
    })
  } catch (error) {
    if (error instanceof NearNamedAccountRequestError && error.code === 'locked') throw error
    return { status: 'idle' }
  }
}

export async function resumeNearNamedAccountClaims(): Promise<void> {
  try {
    const network = await activeNetwork()
    const claims = (await readClaims()).filter(claim => claim.network === network)
    let snapshot: Awaited<ReturnType<typeof readActiveStorageV2Snapshot>>
    try {
      snapshot = await readActiveStorageV2Snapshot(storage())
    } catch {
      return
    }
    if (!snapshot) return
    const runnable: StoredNearNamedAccountClaim[] = []
    for (const claim of claims) {
      const keyDomainId = parsedClaimKeyDomainId(claim.walletId)
      const present =
        keyDomainId !== null && snapshot.keyDomains.some(item => item.id === keyDomainId)
      if (!present) {
        await deleteClaim(claim)
        continue
      }
      runnable.push(claim)
    }
    await Promise.all(
      runnable.map(claim =>
        runNamedAccountOperation(
          claimScope(claim.network, claim.walletId, claim.accountId),
          claim.namedAccountId,
          () => settleClaim(claim, true)
        ).catch(error => {
          console.warn(
            '[NEAR named account] Pending claim recovery failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
        })
      )
    )
  } catch (error) {
    console.warn(
      '[NEAR named account] Pending claim recovery failed:',
      error instanceof Error ? error.name : 'UnknownError'
    )
  }
}
