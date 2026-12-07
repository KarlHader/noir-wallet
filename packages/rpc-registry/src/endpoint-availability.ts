import { getProbeIssue, isCheckUnavailable, type MonitorSnapshot } from './alert-state'
import type { RpcRegistryDocument } from './registry'
import { resultKey, type ProbeResult } from './types'

const DELIST_AFTER = 3
const RELIST_AFTER = 2

interface QuarantinedEndpoint {
  url: string
  blockedChecks: string[]
  cleanRounds: number
}

export type EndpointQuarantine = Record<string, QuarantinedEndpoint>

export interface MonitorStatus {
  snapshot: MonitorSnapshot
  quarantine: EndpointQuarantine
}

export interface EndpointAvailabilityChange {
  chainId: string
  targetId: string
  action: 'delisted' | 'relisted'
  checks: string[]
}

function isProtectedEndpoint(chainId: string, endpointId: string, index: number): boolean {
  if (chainId === 'zcash-mainnet') {
    return endpointId === 'zec-rocks' || endpointId === 'deltarpc-web-2'
  }
  return index === 0
}

export function reconcileStoredAvailability({
  snapshot,
  quarantine
}: MonitorStatus): MonitorStatus {
  const checks = { ...snapshot.checks }
  const ignoredChecks = new Set<string>()
  for (const [key, state] of Object.entries(checks)) {
    if (
      state.check !== 'GetLatestBlock' ||
      !/^Chain tip \d+ is \d+ blocks behind peer RPCs$/.test(state.lastError ?? '')
    )
      continue

    ignoredChecks.add(key)
    checks[key] = {
      ...state,
      consecutiveFailures: 0,
      consecutiveOutages: 0,
      incidentOpen: false,
      pendingRecovery: false,
      severity: undefined,
      incidentStartedAt: undefined,
      recoveredAt: undefined,
      lastAlertAt: undefined,
      lastSuccessAt: Math.max(state.lastFailureAt ?? 0, state.lastSuccessAt ?? 0),
      lastFailureAt: undefined,
      lastIssueReason: undefined,
      lastError: undefined
    }
  }
  if (ignoredChecks.size === 0) return { snapshot, quarantine }

  const retainedQuarantine: EndpointQuarantine = {}
  for (const [key, entry] of Object.entries(quarantine)) {
    const blockedChecks = entry.blockedChecks.filter(check => !ignoredChecks.has(check))
    if (blockedChecks.length || entry.blockedChecks.length === 0) {
      retainedQuarantine[key] = { ...entry, blockedChecks }
    }
  }
  return { snapshot: { ...snapshot, checks }, quarantine: retainedQuarantine }
}

export function updateEndpointQuarantine(
  registry: RpcRegistryDocument,
  previous: EndpointQuarantine,
  snapshot: MonitorSnapshot,
  results: ProbeResult[]
): { quarantine: EndpointQuarantine; changes: EndpointAvailabilityChange[] } {
  const quarantine: EndpointQuarantine = {}
  const changes: EndpointAvailabilityChange[] = []
  const resultsByEndpoint = new Map<string, ProbeResult[]>()
  for (const result of results) {
    const key = `${result.chainId}:${result.targetId}`
    const matching = resultsByEndpoint.get(key)
    if (matching) matching.push(result)
    else resultsByEndpoint.set(key, [result])
  }

  for (const chain of registry.chains) {
    if (chain.probe !== 'zcash-lightwalletd-grpc-web') continue
    for (const [index, endpoint] of chain.endpoints.entries()) {
      if (isProtectedEndpoint(chain.id, endpoint.id, index)) continue
      const key = `${chain.id}:${endpoint.id}`
      const current = previous[key]?.url === endpoint.url ? previous[key] : undefined
      const observations = resultsByEndpoint.get(key)
      if (!observations) {
        if (current) quarantine[key] = current
        continue
      }

      const outages = observations
        .filter(result => result.outcome === 'failure')
        .map(resultKey)
        .filter(check => (snapshot.checks[check]?.consecutiveOutages ?? 0) >= DELIST_AFTER)
      if (!current && outages.length === 0) continue

      const blockedChecks = [...new Set([...(current?.blockedChecks ?? []), ...outages])]
      const isClean = observations.every(
        result => result.outcome === 'success' && !getProbeIssue(result)
      )
      const cleanRounds = isClean ? (current?.cleanRounds ?? 0) + 1 : 0
      if (
        current &&
        cleanRounds >= RELIST_AFTER &&
        blockedChecks.every(
          check => (snapshot.checks[check]?.consecutiveSuccesses ?? 0) >= RELIST_AFTER
        )
      ) {
        changes.push({
          chainId: chain.id,
          targetId: endpoint.id,
          action: 'relisted',
          checks: blockedChecks
        })
        continue
      }

      quarantine[key] = { url: endpoint.url, blockedChecks, cleanRounds }
      if (!current) {
        changes.push({
          chainId: chain.id,
          targetId: endpoint.id,
          action: 'delisted',
          checks: blockedChecks
        })
      }
    }
  }

  return { quarantine, changes }
}

export function publishRpcRegistry(
  registry: RpcRegistryDocument,
  { snapshot, quarantine }: MonitorStatus
): RpcRegistryDocument {
  const unavailable = new Set(
    Object.values(snapshot.checks)
      .filter(isCheckUnavailable)
      .map(state => `${state.chainId}:${state.targetId}`)
  )
  return {
    ...registry,
    chains: registry.chains.map(chain => {
      if (chain.probe !== 'zcash-lightwalletd-grpc-web') return chain
      const endpoints = chain.endpoints.filter(
        (endpoint, index) =>
          isProtectedEndpoint(chain.id, endpoint.id, index) ||
          quarantine[`${chain.id}:${endpoint.id}`]?.url !== endpoint.url
      )
      if (chain.id === 'zcash-mainnet') {
        endpoints.sort(
          (left, right) =>
            Number(unavailable.has(`${chain.id}:${left.id}`)) -
            Number(unavailable.has(`${chain.id}:${right.id}`))
        )
      }
      return { ...chain, endpoints }
    })
  }
}
