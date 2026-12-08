import { parseAccountId } from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { normalizeAccountName } from '@/core/wallet/account-name'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { SecureStorage } from '@/core/wallet/secure-storage'
import {
  assertNearMultiAccountSelection,
  canBindSoftwareNearAccount,
  planNearMultiAccountImport,
  privateKeyIdentityAccountId,
  softwareNearWallet1Lookup,
  type NearMultiAccountPlan,
  type NearMultiAccountSelection
} from '@/core/chains/near/near-multi-account'
import {
  nearPublicKeyFromImplicitAccountId,
  parseNearAccountId
} from '@/core/chains/near/identifiers'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  NEAR_CHAIN_FEATURE_FLAG,
  SOLANA_CHAIN_FEATURE_FLAG
} from '@/config/multichain-feature-flags'
import { getNearNetworkConfig } from '@/config/networks'
import { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { flushWalletStore, useWalletStore } from '@/store/wallet-store'
import type { AccountData } from '@/types'
import { credentialLifecycle } from './credential-lifecycle'
import { credentialSession } from './credential-session'
import { deriveSoftwareEd25519NetworkMetadata } from './software-ed25519-metadata'
import { importPrivateKeyWallet, previewPrivateKeyWallet } from './private-key-wallet'
import { addSoftwareWallet, provisionPrimarySoftwareWallet } from './software-wallet-provisioning'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'

const PENDING_IMPLICIT_KEY = 'near_multi_account_pending_implicit'
const NEAR_ONLY_FAMILIES = Object.freeze(['near']) as readonly AccountNetworkFamily[]
const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

export interface SoftwareNearMultiAccountImportInput {
  readonly flow: 'primary' | 'add'
  readonly mode: 'create' | 'import'
  readonly mnemonic: string
  readonly password?: string
  readonly accountName: string
  readonly birthdayHeight?: number
  readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  readonly selection: NearMultiAccountSelection
}

export interface PrivateKeyNearMultiAccountImportInput {
  readonly privateKey: string
  readonly displayName: string
  readonly selection: NearMultiAccountSelection
}

export interface NearMultiAccountImportResult {
  readonly primaryWalletId: string
  readonly primaryAccountId: string
  readonly additionalWalletIds: readonly string[]
  readonly deferredImplicitAccountId: string | null
  readonly credentialStatus?: string
  readonly reimportedAccountId?: string
}

interface PendingImplicitNearWallet {
  readonly primaryWalletId: string
  readonly implicitAccountId: string
  readonly kind: 'software' | 'private-key'
  readonly mode: 'create' | 'import'
  readonly primaryAccountId?: string
}

let bitcoinDerivation: BitcoinMultichainDerivationClient | null = null

function bitcoinDerivationClient(): BitcoinMultichainDerivationClient {
  bitcoinDerivation ??= new BitcoinMultichainDerivationClient({ credentials: credentialSession })
  return bitcoinDerivation
}

function chainFlags(): { readonly solanaEnabled: boolean; readonly nearEnabled: boolean } {
  return {
    solanaEnabled: __ENABLED_CHAIN_FEATURE_FLAGS__.includes(SOLANA_CHAIN_FEATURE_FLAG),
    nearEnabled: __ENABLED_CHAIN_FEATURE_FLAGS__.includes(NEAR_CHAIN_FEATURE_FLAG)
  }
}

function requireNearEnabled(): { readonly solanaEnabled: boolean } {
  const flags = chainFlags()
  if (!flags.nearEnabled) throw new Error('NEAR is unavailable')
  return { solanaEnabled: flags.solanaEnabled }
}

function requiredPassword(password: string | undefined): string {
  if (typeof password !== 'string' || password.length === 0) throw new Error('Password is required')
  return password
}

function primaryStorageAccount(walletId: string): AccountData {
  const wallet = useWalletStore.getState().getWallet(walletId)
  const account = wallet?.accounts.find(item => item.derivationIndex === 0) ?? wallet?.accounts[0]
  if (!wallet || !account) throw new Error('Software Wallet not found')
  return account
}

function credentialMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === 'Credential is not unlocked' || error.message === 'Wallet is locked')
  )
}

async function credentialIsUnlocked(walletId: string): Promise<boolean> {
  try {
    await credentialSession.getCredentialBinding(walletId)
    return true
  } catch (error) {
    if (credentialMissing(error)) return false
    throw error
  }
}

async function refreshSoftwareCredentials(): Promise<void> {
  const password = await credentialSession.getProvisioningPassword()
  await credentialLifecycle.synchronizeRetainedV1(password)
  await backgroundZcashWalletRuntime.lock()
  const descriptor = await credentialSession.unlock(password)
  if (!descriptor) throw new Error('Credential provisioning produced an empty session')
  const unlocked = await backgroundZcashWalletRuntime.unlock(password, { skipFailCount: true })
  if (!unlocked.success) throw new Error('Wallet provisioning could not restore the wallet')
}

async function ensureSoftwareCredential(
  walletId: string,
  refreshed: { current: boolean }
): Promise<void> {
  if (await credentialIsUnlocked(walletId)) return
  if (refreshed.current) throw new Error('Credential is not unlocked')
  refreshed.current = true
  await refreshSoftwareCredentials()
  if (!(await credentialIsUnlocked(walletId))) throw new Error('Credential is not unlocked')
}

function assertSoftwareNearAccountBindable(
  existingNearAccountId: string | undefined,
  requestedNearAccountId: string,
  allowImplicitClaim = false
): void {
  if (
    !canBindSoftwareNearAccount({
      existingNearAccountId,
      requestedNearAccountId,
      allowImplicitClaim
    })
  ) {
    throw new Error('NEAR account is already bound to a different account')
  }
}

async function rememberSoftwareNearAccountId(
  walletId: string,
  nearAccountId: string,
  options?: { readonly allowImplicitClaim?: boolean }
): Promise<void> {
  const account = primaryStorageAccount(walletId)
  const canonical = parseNearAccountId(nearAccountId, 'NEAR account ID')
  assertSoftwareNearAccountBindable(
    account.nearAccountId,
    canonical,
    options?.allowImplicitClaim === true
  )
  if (account.nearAccountId === canonical) return
  useWalletStore.getState().updateAccountInWallets(walletId, account.id, {
    nearAccountId: canonical
  })
  await flushWalletStore()
}

async function writeSoftwareNearIdentity(walletId: string, nearAccountId: string): Promise<void> {
  const { solanaEnabled } = requireNearEnabled()
  const account = primaryStorageAccount(walletId)
  const zcashAddresses = await backgroundZcashWalletRuntime.deriveSoftwareWalletAddresses(
    walletId,
    DEFAULT_NETWORK
  )
  const zcash = zcashAddresses[account.id]
  if (!zcash) throw new Error('Unable to derive the target Zcash Account')
  const bitcoin = await bitcoinDerivationClient().deriveAddress(parseKeyDomainId(walletId), {
    chainId: parseChainId(getBitcoinChainId(DEFAULT_NETWORK)).id,
    addressType: 'p2wpkh',
    accountIndex: account.derivationIndex,
    change: false,
    addressIndex: 0
  })
  const ed25519 = await deriveSoftwareEd25519NetworkMetadata({
    keyDomainId: walletId,
    accountIndex: account.derivationIndex,
    network: DEFAULT_NETWORK,
    solanaEnabled,
    nearEnabled: true,
    boundNearAccountId: parseNearAccountId(nearAccountId, 'NEAR account ID')
  })
  if (!ed25519.near) throw new Error('NEAR account metadata is unavailable')
  await credentialLifecycle.synchronizeNetworkAccountMetadata([
    {
      keyDomainId: parseKeyDomainId(walletId),
      accountId: parseAccountId(account.id),
      accountIndex: account.derivationIndex,
      zcashNetwork: DEFAULT_NETWORK,
      zcashChainId: getZcashChainId(DEFAULT_NETWORK),
      zcashAddresses: zcash,
      bitcoin,
      ...ed25519,
      near: { ...ed25519.near, rebindNearIdentity: true }
    }
  ])
}

async function bindSoftwareNearIdentity(
  walletId: string,
  nearAccountId: string,
  refreshed: { current: boolean },
  options?: { readonly allowImplicitClaim?: boolean }
): Promise<void> {
  const account = primaryStorageAccount(walletId)
  const canonical = parseNearAccountId(nearAccountId, 'NEAR account ID')
  assertSoftwareNearAccountBindable(
    account.nearAccountId,
    canonical,
    options?.allowImplicitClaim === true
  )
  await ensureSoftwareCredential(walletId, refreshed)
  await writeSoftwareNearIdentity(walletId, canonical)
}

async function readSoftwareImplicitAccountId(
  walletId: string,
  refreshed: { current: boolean }
): Promise<string> {
  const { solanaEnabled } = requireNearEnabled()
  await ensureSoftwareCredential(walletId, refreshed)
  const account = primaryStorageAccount(walletId)
  const metadata = await deriveSoftwareEd25519NetworkMetadata({
    keyDomainId: walletId,
    accountIndex: account.derivationIndex,
    network: DEFAULT_NETWORK,
    solanaEnabled,
    nearEnabled: true
  })
  const implicitAccountId = metadata.near?.implicitAddress ?? metadata.near?.address
  if (implicitAccountId === undefined || !IMPLICIT_NEAR_ACCOUNT_ID.test(implicitAccountId)) {
    throw new Error('NEAR implicit account is unavailable')
  }
  return parseNearAccountId(implicitAccountId, 'NEAR implicit account')
}

async function createSoftwareNearWallet(input: {
  readonly mnemonic: string
  readonly mode: 'create' | 'import'
  readonly nearAccountId: string
}): Promise<{ readonly walletId: string; readonly created: boolean }> {
  const name = normalizeAccountName(input.nearAccountId)
  const existing = new Set(useWalletStore.getState().wallets.map(wallet => wallet.id))
  const result =
    input.mode === 'create'
      ? await backgroundZcashWalletRuntime.addNewWallet(
          input.mnemonic,
          name,
          name,
          NEAR_ONLY_FAMILIES,
          input.nearAccountId
        )
      : await backgroundZcashWalletRuntime.addImportedWallet(
          input.mnemonic,
          name,
          undefined,
          name,
          NEAR_ONLY_FAMILIES,
          input.nearAccountId
        )
  return { walletId: result.walletId, created: !existing.has(result.walletId) }
}

async function restoreCurrentSoftwareBinding(): Promise<void> {
  const walletId = useWalletStore.getState().currentWalletId
  if (!walletId) return
  const wallet = useWalletStore.getState().getWallet(walletId)
  if (!wallet || isZcashHardwareKeySource(wallet.keySource)) return
  if (!(await credentialIsUnlocked(walletId))) return
  if (!(await credentialSession.bindZcashCredential(walletId))) {
    throw new Error('Unable to bind the Zcash credential session')
  }
}

async function loadSoftwareMnemonic(walletId: string): Promise<string> {
  const password = await credentialSession.getProvisioningPassword()
  const mnemonic = await SecureStorage.loadWalletSeedPhrase(walletId, password)
  if (typeof mnemonic !== 'string' || mnemonic.length === 0) {
    throw new Error('Software Wallet credential is unavailable')
  }
  return mnemonic
}

function implicitAccountIdFromPreview(preview: {
  readonly addresses: readonly { readonly address: string; readonly preferredForReceive: boolean }[]
}): string {
  const preferred = preview.addresses.find(
    item => item.preferredForReceive && IMPLICIT_NEAR_ACCOUNT_ID.test(item.address)
  )
  const fallback = preview.addresses.find(item => IMPLICIT_NEAR_ACCOUNT_ID.test(item.address))
  const accountId = preferred?.address ?? fallback?.address
  if (!accountId) throw new Error('NEAR implicit account is unavailable')
  return parseNearAccountId(accountId, 'NEAR implicit account')
}

function parsePendingMap(value: unknown): Map<string, PendingImplicitNearWallet> {
  const records = new Map<string, PendingImplicitNearWallet>()
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return records
  for (const [walletId, raw] of Object.entries(value)) {
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const record = raw as Record<string, unknown>
    if (
      record.primaryWalletId !== walletId ||
      (record.kind !== 'software' && record.kind !== 'private-key') ||
      (record.mode !== 'create' && record.mode !== 'import') ||
      typeof record.implicitAccountId !== 'string' ||
      (record.primaryAccountId !== undefined && typeof record.primaryAccountId !== 'string')
    ) {
      continue
    }
    try {
      const implicitAccountId = parseNearAccountId(
        record.implicitAccountId,
        'NEAR implicit account'
      )
      if (record.kind === 'private-key' && typeof record.primaryAccountId !== 'string') continue
      records.set(
        walletId,
        Object.freeze({
          primaryWalletId: walletId,
          implicitAccountId,
          kind: record.kind,
          mode: record.mode,
          ...(typeof record.primaryAccountId === 'string'
            ? { primaryAccountId: record.primaryAccountId }
            : {})
        })
      )
    } catch {
      continue
    }
  }
  return records
}

async function readPending(): Promise<Map<string, PendingImplicitNearWallet>> {
  const stored = await chrome.storage.local.get(PENDING_IMPLICIT_KEY)
  return parsePendingMap(stored[PENDING_IMPLICIT_KEY])
}

async function writePending(
  records: ReadonlyMap<string, PendingImplicitNearWallet>
): Promise<void> {
  const value: Record<string, PendingImplicitNearWallet> = {}
  for (const [walletId, record] of records) value[walletId] = record
  await chrome.storage.local.set({ [PENDING_IMPLICIT_KEY]: value })
}

async function savePending(record: PendingImplicitNearWallet): Promise<void> {
  const records = await readPending()
  records.set(record.primaryWalletId, record)
  await writePending(records)
}

async function deletePending(primaryWalletId: string): Promise<void> {
  const records = await readPending()
  records.delete(primaryWalletId)
  await writePending(records)
}

async function openAdditionalSoftwareWallets(input: {
  readonly mnemonic: string
  readonly mode: 'create' | 'import'
  readonly accountIds: readonly string[]
  readonly refreshed: { current: boolean }
}): Promise<readonly string[]> {
  const walletIds: string[] = []
  for (const accountId of input.accountIds) {
    const created = await createSoftwareNearWallet({
      mnemonic: input.mnemonic,
      mode: input.mode,
      nearAccountId: accountId
    })
    walletIds.push(created.walletId)
  }
  for (const [index, accountId] of input.accountIds.entries()) {
    const walletId = walletIds[index]
    if (!walletId) continue
    await bindSoftwareNearIdentity(walletId, accountId, input.refreshed)
  }
  return walletIds
}

/**
 * Wallet 1 keeps the selected chains. It is reused only when the mnemonic and
 * target NEAR account match. createNamed reuses a wallet only while that
 * identity is still implicit. The remaining accounts are NEAR-only wallets at
 * derivation index 0. Their default name is the account id. Claiming a name and
 * keeping the implicit account waits to open that second implicit wallet until
 * the claim settles.
 */
export async function importSoftwareNearAccounts(
  input: SoftwareNearMultiAccountImportInput,
  synchronizeNetworkMetadata?: () => Promise<void>
): Promise<NearMultiAccountImportResult> {
  if (input.flow !== 'primary' && input.flow !== 'add') {
    throw new Error('Invalid NEAR wallet import')
  }
  if (input.mode !== 'create' && input.mode !== 'import') {
    throw new Error('Invalid NEAR wallet import')
  }
  const wallet1 = softwareNearWallet1Lookup(input.selection)
  const shared = {
    mode: input.mode,
    mnemonic: input.mnemonic,
    accountName: input.accountName,
    ...(input.birthdayHeight === undefined ? {} : { birthdayHeight: input.birthdayHeight }),
    ...(input.selectedNetworkFamilies === undefined
      ? {}
      : { selectedNetworkFamilies: input.selectedNetworkFamilies }),
    ...(wallet1.nearAccountId === undefined ? {} : { nearAccountId: wallet1.nearAccountId }),
    ...(wallet1.nearImplicitIdentityOnly ? { nearImplicitIdentityOnly: true } : {})
  }
  const provisioned =
    input.flow === 'primary'
      ? await provisionPrimarySoftwareWallet(
          { ...shared, password: requiredPassword(input.password) },
          synchronizeNetworkMetadata
        )
      : await addSoftwareWallet(shared, synchronizeNetworkMetadata)
  const primaryWalletId = provisioned.walletId || useWalletStore.getState().currentWalletId
  if (!primaryWalletId) throw new Error('Wallet setup produced no active wallet')
  const refreshed = { current: false }
  const implicitAccountId = await readSoftwareImplicitAccountId(primaryWalletId, refreshed)
  const plan = planNearMultiAccountImport(input.selection, implicitAccountId)
  const additionalWalletIds = await finishSoftwarePlan({
    primaryWalletId,
    mnemonic: input.mnemonic,
    mode: input.mode,
    plan,
    implicitAccountId,
    refreshed
  })
  return Object.freeze({
    primaryWalletId,
    primaryAccountId: primaryStorageAccount(primaryWalletId).id,
    additionalWalletIds,
    deferredImplicitAccountId: plan.deferredImplicitAccountId,
    credentialStatus: provisioned.credentialStatus,
    ...(provisioned.reimportedAccountId === undefined
      ? {}
      : { reimportedAccountId: provisioned.reimportedAccountId })
  })
}

async function finishSoftwarePlan(input: {
  readonly primaryWalletId: string
  readonly mnemonic: string
  readonly mode: 'create' | 'import'
  readonly plan: NearMultiAccountPlan
  readonly implicitAccountId: string
  readonly refreshed: { current: boolean }
}): Promise<readonly string[]> {
  if (input.plan.primaryAccountId !== null) {
    await rememberSoftwareNearAccountId(input.primaryWalletId, input.plan.primaryAccountId)
    await bindSoftwareNearIdentity(
      input.primaryWalletId,
      input.plan.primaryAccountId,
      input.refreshed
    )
  }
  const additionalWalletIds = await openAdditionalSoftwareWallets({
    mnemonic: input.mnemonic,
    mode: input.mode,
    accountIds: input.plan.immediateAdditionalAccountIds,
    refreshed: input.refreshed
  })
  await restoreCurrentSoftwareBinding()
  if (input.plan.deferredImplicitAccountId) {
    await savePending({
      primaryWalletId: input.primaryWalletId,
      implicitAccountId: input.implicitAccountId,
      kind: 'software',
      mode: input.mode
    })
  }
  return Object.freeze(additionalWalletIds)
}

/**
 * Private-key wallet 1 reuses the existing import. Further NEAR accounts use the
 * same key at derivation index 0. The account id enters the identity hash only
 * for those extra wallets, and for a named wallet 1.
 */
export async function importPrivateKeyNearAccounts(
  input: PrivateKeyNearMultiAccountImportInput
): Promise<NearMultiAccountImportResult> {
  assertNearMultiAccountSelection(input.selection)
  const preview = await previewPrivateKeyWallet({
    privateKey: input.privateKey,
    chainFamily: 'near'
  })
  const implicitAccountId = implicitAccountIdFromPreview(preview)
  const plan = planNearMultiAccountImport(input.selection, implicitAccountId)
  const primaryIdentity =
    plan.primaryAccountId === null
      ? undefined
      : privateKeyIdentityAccountId({
          accountId: plan.primaryAccountId,
          implicitAccountId,
          separateImplicitWallet: false
        })
  const primary = await importPrivateKeyWallet({
    privateKey: input.privateKey,
    chainFamily: 'near',
    displayName: input.displayName,
    ...(primaryIdentity === undefined ? {} : { selectedNearAccountId: primaryIdentity })
  })
  const additionalWalletIds: string[] = []
  for (const accountId of plan.immediateAdditionalAccountIds) {
    const identity = privateKeyIdentityAccountId({
      accountId,
      implicitAccountId,
      separateImplicitWallet: false
    })
    const created = await importPrivateKeyWallet({
      privateKey: input.privateKey,
      chainFamily: 'near',
      displayName: normalizeAccountName(accountId),
      ...(identity === undefined ? {} : { selectedNearAccountId: identity })
    })
    additionalWalletIds.push(created.keyDomainId)
  }
  if (plan.deferredImplicitAccountId) {
    await savePending({
      primaryWalletId: primary.keyDomainId,
      implicitAccountId,
      kind: 'private-key',
      mode: 'import',
      primaryAccountId: primary.accountId
    })
  }
  return Object.freeze({
    primaryWalletId: primary.keyDomainId,
    primaryAccountId: primary.accountId,
    additionalWalletIds: Object.freeze(additionalWalletIds),
    deferredImplicitAccountId: plan.deferredImplicitAccountId
  })
}

export function nearSelectionFromMessage(value: unknown): NearMultiAccountSelection {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid NEAR account selection')
  }
  const record = value as { readonly accountIds?: unknown; readonly createNamed?: unknown }
  const selection = {
    accountIds: record.accountIds as readonly string[],
    createNamed: record.createNamed as boolean
  }
  assertNearMultiAccountSelection(selection)
  return Object.freeze({
    accountIds: Object.freeze([...selection.accountIds]),
    createNamed: selection.createNamed
  })
}

async function rebindPrivateKeyNearIdentity(input: {
  readonly walletId: string
  readonly accountId: string
  readonly namedAccountId: string
  readonly implicitAccountId: string
}): Promise<void> {
  await credentialLifecycle.rebindNearIdentity({
    kind: 'private-key',
    near: {
      network: DEFAULT_NETWORK,
      walletId: input.walletId,
      accountId: input.accountId,
      namedAccountId: input.namedAccountId,
      implicitAddress: input.implicitAccountId,
      publicKey: nearPublicKeyFromImplicitAccountId(input.implicitAccountId)
    }
  })
}

async function loadImportedPrivateKey(walletId: string, accountId: string): Promise<string> {
  const password = await credentialSession.getProvisioningPassword()
  const binding = await credentialSession.getCredentialBinding(walletId)
  const exported = await credentialLifecycle.exportPrivateKey({
    keyDomainId: walletId,
    accountId,
    chainId: getNearNetworkConfig(DEFAULT_NETWORK).chainId,
    password,
    binding
  })
  return exported.privateKey
}

/**
 * Opens the deferred implicit NEAR wallet after the name claim succeeds.
 * Giving up leaves wallet 1 as the implicit account and does not open another.
 */
export async function settleNearMultiAccountClaim(input: {
  readonly primaryWalletId: string
  readonly outcome: 'created' | 'abandoned'
  readonly namedAccountId?: string
}): Promise<readonly string[]> {
  if (input.outcome !== 'created' && input.outcome !== 'abandoned') {
    throw new Error('Invalid NEAR account claim result')
  }
  const pending = (await readPending()).get(input.primaryWalletId)
  if (!pending) return Object.freeze([])
  if (input.outcome === 'abandoned') {
    if (pending.kind === 'software') {
      await rememberSoftwareNearAccountId(pending.primaryWalletId, pending.implicitAccountId)
    }
    await deletePending(pending.primaryWalletId)
    return Object.freeze([])
  }
  const namedAccountId = parseNearAccountId(input.namedAccountId, 'NEAR account ID')
  if (namedAccountId === pending.implicitAccountId) {
    if (pending.kind === 'software') {
      await rememberSoftwareNearAccountId(pending.primaryWalletId, pending.implicitAccountId)
    }
    await deletePending(pending.primaryWalletId)
    return Object.freeze([])
  }
  if (pending.kind === 'software') {
    const refreshed = { current: false }
    await rememberSoftwareNearAccountId(pending.primaryWalletId, namedAccountId, {
      allowImplicitClaim: true
    })
    await bindSoftwareNearIdentity(pending.primaryWalletId, namedAccountId, refreshed, {
      allowImplicitClaim: true
    })
    const mnemonic = await loadSoftwareMnemonic(pending.primaryWalletId)
    const created = await createSoftwareNearWallet({
      mnemonic,
      mode: pending.mode,
      nearAccountId: pending.implicitAccountId
    })
    await bindSoftwareNearIdentity(created.walletId, pending.implicitAccountId, refreshed)
    await restoreCurrentSoftwareBinding()
    await deletePending(pending.primaryWalletId)
    return Object.freeze([created.walletId])
  }
  if (!pending.primaryAccountId) throw new Error('Imported NEAR private key is unavailable')
  await rebindPrivateKeyNearIdentity({
    walletId: pending.primaryWalletId,
    accountId: pending.primaryAccountId,
    namedAccountId,
    implicitAccountId: pending.implicitAccountId
  })
  const privateKey = await loadImportedPrivateKey(pending.primaryWalletId, pending.primaryAccountId)
  const created = await importPrivateKeyWallet({
    privateKey,
    chainFamily: 'near',
    displayName: normalizeAccountName(pending.implicitAccountId),
    selectedNearAccountId: privateKeyIdentityAccountId({
      accountId: pending.implicitAccountId,
      implicitAccountId: pending.implicitAccountId,
      separateImplicitWallet: true
    })
  })
  await deletePending(pending.primaryWalletId)
  return Object.freeze([created.keyDomainId])
}
