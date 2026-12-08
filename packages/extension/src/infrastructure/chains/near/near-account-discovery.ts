import {
  nearImplicitAccountIdFromPublicKey,
  parseNearAccountId,
  parseNearPublicKey
} from '@/core/chains/near'
import type { NearAccountCandidate } from '@/core/chains/near/near-account-selection'
import { FetchResponseTooLargeError, fetchWithTimeout, jsonRequestInit } from '@/lib/fetch-utils'
import type { Network } from '@/types'

import type { NearReadRpc } from './near-rpc-types'

const MAXIMUM_DISCOVERY_RESPONSE_BYTES = 64 * 1024
const MAXIMUM_DISCOVERED_ACCOUNT_COUNT = 32
const DISCOVERY_TIMEOUT_MS = 5_000

export interface NearAccountDiscoveryResult {
  readonly implicitAccountId: string
  readonly primaryAccountId: string
  readonly accountIds: readonly string[]
  readonly candidates: readonly NearAccountCandidate[]
}

export interface DiscoveredNearAccountBalance {
  readonly accountId: string
  readonly balanceRaw: string
}

export interface DiscoverNearAccountsInput {
  readonly network: Network
  readonly publicKey: string
  readonly rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly signal?: AbortSignal
  readonly fetchImpl?: typeof fetch
}

function discoveryOrigin(network: Network): string {
  return network === 'mainnet' ? 'https://api.fastnear.com' : 'https://test.api.fastnear.com'
}

function parseDiscoveryResponse(value: unknown, expectedPublicKey: string): readonly string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid NEAR account discovery response')
  }
  const record = value as Record<string, unknown>
  if (
    Object.keys(record).length !== 2 ||
    record.public_key !== expectedPublicKey ||
    !Array.isArray(record.account_ids) ||
    record.account_ids.length > MAXIMUM_DISCOVERED_ACCOUNT_COUNT
  ) {
    throw new Error('Invalid NEAR account discovery response')
  }
  const accountIds = record.account_ids.map(value =>
    parseNearAccountId(value, 'Discovered NEAR account ID')
  )
  if (new Set(accountIds).size !== accountIds.length) {
    throw new Error('Duplicate NEAR account discovery result')
  }
  return Object.freeze(accountIds)
}

const YOCTO_BALANCE = /^(?:0|[1-9][0-9]*)$/

function yoctoBalance(value: string): bigint {
  if (!YOCTO_BALANCE.test(value)) throw new Error('NEAR account balance is invalid')
  return BigInt(value)
}

/**
 * Named accounts are ordered by balance for display.
 * `primaryAccountId` is only the default selection: the highest-balance named
 * account, or the implicit account when no named full-access account remains.
 */
export function shapeDiscoveredNearAccounts(input: {
  readonly implicitAccountId: string
  readonly implicitBalanceRaw: string
  readonly named: readonly DiscoveredNearAccountBalance[]
}): Pick<NearAccountDiscoveryResult, 'candidates' | 'primaryAccountId' | 'accountIds'> {
  const implicitAccountId = parseNearAccountId(input.implicitAccountId, 'NEAR implicit account')
  const named = input.named.map(candidate =>
    Object.freeze({
      accountId: parseNearAccountId(candidate.accountId, 'Discovered NEAR account ID'),
      balanceRaw: yoctoBalance(candidate.balanceRaw).toString()
    })
  )
  if (named.some(candidate => candidate.accountId === implicitAccountId)) {
    throw new Error('NEAR named account discovery does not match the derived implicit account')
  }
  if (new Set(named.map(candidate => candidate.accountId)).size !== named.length) {
    throw new Error('Duplicate NEAR account discovery result')
  }
  named.sort(
    (left, right) =>
      (left.balanceRaw === right.balanceRaw
        ? 0
        : BigInt(left.balanceRaw) > BigInt(right.balanceRaw)
          ? -1
          : 1) || left.accountId.localeCompare(right.accountId)
  )
  const implicitBalanceRaw = yoctoBalance(input.implicitBalanceRaw).toString()
  const candidates = Object.freeze([
    ...named.map(candidate =>
      Object.freeze({
        accountId: candidate.accountId,
        kind: 'named' as const,
        balanceRaw: candidate.balanceRaw
      })
    ),
    Object.freeze({
      accountId: implicitAccountId,
      kind: 'implicit' as const,
      balanceRaw: implicitBalanceRaw
    })
  ])
  const namedAccountIds = named.map(candidate => candidate.accountId)
  return Object.freeze({
    candidates,
    primaryAccountId: namedAccountIds[0] ?? implicitAccountId,
    accountIds: Object.freeze([...namedAccountIds, implicitAccountId])
  })
}

export async function discoverNearAccounts(
  input: DiscoverNearAccountsInput
): Promise<NearAccountDiscoveryResult> {
  const publicKey = parseNearPublicKey(input.publicKey)
  const implicitAccountId = nearImplicitAccountIdFromPublicKey(publicKey)
  const response = await fetchWithTimeout(
    `${discoveryOrigin(input.network)}/v0/public_key/${encodeURIComponent(publicKey)}`,
    {
      ...jsonRequestInit({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal: input.signal
      }),
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      maxBytes: MAXIMUM_DISCOVERY_RESPONSE_BYTES,
      fetcher: input.fetchImpl,
      acceptHttpErrors: 'status-only'
    }
  ).catch(error => {
    if (error instanceof FetchResponseTooLargeError) {
      throw new Error('NEAR account discovery response is too large')
    }
    throw error
  })
  if (!response.ok) {
    throw new Error(`NEAR account discovery failed with HTTP ${response.status}`)
  }
  const discovered = parseDiscoveryResponse(await response.json(), publicKey)
  const namedCandidates = discovered.filter(accountId => accountId !== implicitAccountId)
  const [verified, implicitAccount] = await Promise.all([
    Promise.all(
      namedCandidates.map(async accountId => {
        const [account, accessKey] = await Promise.all([
          input.rpc.getAccount(accountId, input.signal),
          input.rpc.getAccessKey(accountId, publicKey, input.signal)
        ])
        if (
          !account ||
          !accessKey ||
          account.accountId !== accountId ||
          accessKey.accountId !== accountId ||
          accessKey.publicKey !== publicKey ||
          accessKey.permission.kind !== 'full-access'
        ) {
          return null
        }
        return Object.freeze({
          accountId,
          balanceRaw: (BigInt(account.amountRaw) + BigInt(account.lockedRaw)).toString()
        })
      })
    ),
    input.rpc.getAccount(implicitAccountId, input.signal)
  ])
  const shaped = shapeDiscoveredNearAccounts({
    implicitAccountId,
    implicitBalanceRaw:
      implicitAccount && implicitAccount.accountId === implicitAccountId
        ? (BigInt(implicitAccount.amountRaw) + BigInt(implicitAccount.lockedRaw)).toString()
        : '0',
    named: verified.filter(value => value !== null)
  })
  return Object.freeze({
    implicitAccountId,
    primaryAccountId: shaped.primaryAccountId,
    accountIds: shaped.accountIds,
    candidates: shaped.candidates
  })
}

/**
 * Selects the import preview account. A failed lookup returns the implicit
 * account so the import can continue and a later unlock can retry.
 */
export function nearImportPreviewAddress(
  implicitAccountId: string,
  discovered: NearAccountDiscoveryResult | null
): string {
  if (discovered === null) return implicitAccountId
  if (discovered.implicitAccountId !== implicitAccountId) {
    throw new Error('NEAR named account discovery does not match the derived implicit account')
  }
  return discovered.primaryAccountId
}

/**
 * Applies a completed lookup to a derived implicit NEAR account.
 * `namedAccountDiscovery: "unavailable"` means the lookup failed and an existing
 * named identity must be left in place for a later retry.
 */
export function applyNearNamedAccountDiscovery<T extends { readonly address: string }>(
  account: T,
  discovered: NearAccountDiscoveryResult | null
): T & {
  readonly namedAccountDiscovery: 'resolved' | 'unavailable'
  readonly implicitAddress?: string
  readonly accountIds?: readonly string[]
} {
  if (discovered === null) {
    return Object.freeze({
      ...account,
      namedAccountDiscovery: 'unavailable'
    })
  }
  if (discovered.implicitAccountId !== account.address) {
    throw new Error('NEAR named account discovery does not match the derived implicit account')
  }
  return Object.freeze({
    ...account,
    address: discovered.primaryAccountId,
    implicitAddress: discovered.implicitAccountId,
    accountIds: discovered.accountIds,
    namedAccountDiscovery: 'resolved'
  })
}
