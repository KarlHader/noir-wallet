import { getProbeIssue, type MonitorSnapshot } from './alert-state'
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

export interface EndpointAvailabilityChange {
  chainId: string
  targetId: string
  action: 'delisted' | 'relisted'
  checks: string[]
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
    for (const endpoint of chain.endpoints.slice(1)) {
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
  quarantine: EndpointQuarantine
): RpcRegistryDocument {
  return {
    ...registry,
    chains: registry.chains.map(chain =>
      chain.probe === 'zcash-lightwalletd-grpc-web'
        ? {
            ...chain,
            endpoints: chain.endpoints.filter(
              (endpoint, index) =>
                index === 0 || quarantine[`${chain.id}:${endpoint.id}`]?.url !== endpoint.url
            )
          }
        : chain
    )
  }
}
