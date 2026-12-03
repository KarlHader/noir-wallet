import type { CheckState, MonitorSnapshot } from './alert-state'
import { publishRpcRegistry, type EndpointQuarantine } from './endpoint-availability'
import { getMonitorTargets, RPC_REGISTRY } from './registry'
import { CHECK_NAMES, resultKey, SUBTREE_POOLS } from './types'

export interface MonitorStatus {
  snapshot: MonitorSnapshot
  quarantine: EndpointQuarantine
}

const TARGETS = getMonitorTargets()
const NUMBER_FORMAT = new Intl.NumberFormat('en-US')
const PROBE_CHECKS: Pick<CheckState, 'check' | 'pool' | 'fullHistory'>[] = [
  ...CHECK_NAMES.filter(check => check !== 'GetSubtreeRoots').map(check => ({ check })),
  ...SUBTREE_POOLS.map(pool => ({ check: 'GetSubtreeRoots' as const, pool })),
  ...SUBTREE_POOLS.filter(pool => pool !== 'ironwood').map(pool => ({
    check: 'GetSubtreeRoots' as const,
    pool,
    fullHistory: true
  }))
]
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff'
}

export async function serveStatusPage(loadStatus: () => Promise<MonitorStatus>): Promise<Response> {
  try {
    return new Response(renderStatusPage(await loadStatus()), { headers: HEADERS })
  } catch {
    return new Response(
      '<!doctype html><title>Zcash RPC Status</title><h1>RPC status unavailable</h1>',
      {
        status: 503,
        headers: HEADERS
      }
    )
  }
}

function renderStatusPage({ snapshot, quarantine }: MonitorStatus): string {
  const listed = new Set(
    getMonitorTargets(publishRpcRegistry(RPC_REGISTRY, quarantine)).map(
      target => `${target.chainId}:${target.id}`
    )
  )
  const rows = TARGETS.map(target => {
    const key = `${target.chainId}:${target.id}`
    const checks = PROBE_CHECKS.map(probe => ({
      probe,
      state: snapshot.checks[resultKey({ chainId: target.chainId, targetId: target.id, ...probe })]
    }))
    const latestBlock =
      snapshot.checks[
        resultKey({ chainId: target.chainId, targetId: target.id, check: 'GetLatestBlock' })
      ]
    const lastCheckedAt = Math.max(...checks.map(({ state }) => getCheckedAt(state)))
    const observed = checks.filter(({ state }) => getHealth(state) !== 'Unchecked')
    const checked = observed.filter(({ state }) => state?.lastSkippedAt === undefined).length
    const failed = observed.filter(({ state }) => getHealth(state) === 'Failed')
    const degraded = observed.filter(({ state }) => getHealth(state) === 'Degraded')
    const health = getNodeHealth(observed.length, failed.length, degraded.length)
    const issues = [...failed, ...degraded]
    const firstIssue = issues[0]
    const issue = firstIssue && getIssueText(firstIssue.state)
    const issueText = firstIssue && issue ? `${getProbeLabel(firstIssue.probe)} · ${issue}` : '—'
    const additionalIssues = issues.length > 1 ? ` (+${issues.length - 1})` : ''
    const details = checks.map(({ probe, state }) => renderCheck(probe, state)).join('')
    return `<tr>
      <th scope="row" class="endpoint">${escapeHtml(target.url)}<span class="subtle">${escapeHtml(target.network)}</span></th>
      <td>${badge(health)}<span class="subtle">${listed.has(key) ? 'Listed' : 'Delisted'}</span></td>
      <td class="number">${formatNumber(latestBlock?.lastHeight)}</td>
      <td class="number">${formatLatency(latestBlock?.lastElapsedMs)}</td>
      <td class="time">${formatTime(lastCheckedAt)}</td>
      <td class="checks">${escapeHtml(issueText + additionalIssues)}
        <details><summary>Probe details (${checked}/${checks.length} checked)</summary><dl>${details}</dl></details>
      </td>
    </tr>`
  })

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Zcash RPC Status</title>
  <style>
    body { max-width: 78rem; margin: 2rem auto; padding: 0 1rem; font: .875rem/1.5 system-ui, sans-serif; color: #20242b; }
    h1 { font-size: 1.5rem; }
    table { width: 100%; min-width: 55rem; border-collapse: collapse; }
    th, td { padding: .65rem; text-align: left; vertical-align: top; border-bottom: 1px solid #e2e4e8; }
    thead th { background: #f4f4f5; }
    .endpoint { font-weight: 500; max-width: 17rem; overflow-wrap: anywhere; }
    .subtle { display: block; color: #545c68; font-weight: 400; }
    .number, .time { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .badge { font-weight: 650; }
    .healthy { color: #167044; }
    .degraded { color: #855200; }
    .unavailable { color: #a32020; }
    .unchecked { color: #545c68; }
    .checks { width: 32%; }
    summary { color: #2853a2; cursor: pointer; margin-top: .2rem; }
    dl { margin: .5rem 0 0; }
    dl div { padding: .35rem 0; border-top: 1px solid #e2e4e8; }
    dt { font-weight: 600; overflow-wrap: anywhere; }
    dd { margin: 0; color: #454d58; }
    .table-scroll { overflow-x: auto; }
  </style>
</head>
<body>
  <main>
    <h1>Zcash RPC Status</h1>
    <div class="table-scroll" tabindex="0" role="region" aria-label="RPC endpoints">
      <table>
        <thead><tr><th scope="col">RPC endpoint</th><th scope="col">Status</th><th scope="col">Last reported height</th><th scope="col">Latest block latency</th><th scope="col">Last checked (UTC)</th><th scope="col">Issues</th></tr></thead>
        <tbody>${rows.join('\n')}</tbody>
      </table>
    </div>
  </main>
</body>
</html>`
}

function renderCheck(
  probe: Pick<CheckState, 'check' | 'pool' | 'fullHistory'>,
  state: CheckState | undefined
): string {
  const label = getProbeLabel(probe)
  const time = formatTime(getCheckedAt(state))
  if (state?.lastSkippedAt !== undefined)
    return `<div><dt>${label}</dt><dd>Skipped · ${time}</dd></div>`
  if (!state) return `<div><dt>${label}</dt><dd>Unchecked</dd></div>`
  const metrics = [getHealth(state), formatLatency(state.lastElapsedMs)]
  if (state.lastAttempts !== undefined) metrics.push(`Attempts: ${state.lastAttempts}`)
  if (state.lastRootCount !== undefined) metrics.push(`Roots: ${formatNumber(state.lastRootCount)}`)
  metrics.push(time)
  const issue = getIssueText(state)
  return `<div><dt>${label}</dt><dd>${metrics.join(' · ')}</dd>${issue ? `<dd>${escapeHtml(issue)}</dd>` : ''}</div>`
}

function getProbeLabel({
  check,
  pool,
  fullHistory
}: Pick<CheckState, 'check' | 'pool' | 'fullHistory'>): string {
  if (!pool) return check
  return `${check} · ${pool} ${fullHistory ? 'history' : 'sample'}`
}

function getCheckedAt(state: CheckState | undefined): number {
  return Math.max(
    state?.lastSuccessAt ?? -1,
    state?.lastFailureAt ?? -1,
    state?.lastSkippedAt ?? -1
  )
}

function getHealth(state: CheckState | undefined): 'Unchecked' | 'Failed' | 'Degraded' | 'Passed' {
  if (!state || (state.lastSuccessAt === undefined && state.lastFailureAt === undefined)) {
    return 'Unchecked'
  }
  if ((state.lastFailureAt ?? -1) > (state.lastSuccessAt ?? -1)) return 'Failed'
  if (state.consecutiveFailures > 0 || state.incidentOpen) return 'Degraded'
  return 'Passed'
}

function getNodeHealth(observed: number, failed: number, degraded: number) {
  if (!observed) return 'Unchecked'
  if (failed) return 'Unavailable'
  if (degraded) return 'Degraded'
  return 'Healthy'
}

function badge(health: ReturnType<typeof getNodeHealth>): string {
  return `<span class="badge ${health.toLowerCase()}">${health}</span>`
}

function getIssueText(state: CheckState | undefined): string | undefined {
  if (!state) return undefined
  if (state.incidentOpen && state.consecutiveSuccesses > 0) return 'Recovering'
  const health = getHealth(state)
  if (health === 'Passed' || health === 'Unchecked') return undefined
  if (state.lastIssueReason === 'high_latency') return 'High latency'
  if (state.lastIssueReason === 'retry_succeeded') return 'Succeeded after retry'
  const error = state.lastError ?? ''
  if (/^Timed out after \d+ms$/.test(error)) return error
  if (/^(HTTP|gRPC status) \d+\b/.test(error)) return error.match(/^(?:HTTP|gRPC status) \d+/)?.[0]
  const lag = error.match(/^Chain tip \d+ is (\d+) blocks behind peer RPCs$/)?.[1]
  if (lag) return `${formatNumber(Number(lag))} blocks behind peers`
  if (
    state.check === 'GetSubtreeRoots' &&
    /^Expected .* subtree roots, received \d+$/.test(error)
  ) {
    return 'Unexpected subtree root count'
  }
  return health === 'Failed' ? 'RPC check failed' : 'RPC check degraded'
}

function formatNumber(value: number | undefined): string {
  return value === undefined ? '—' : NUMBER_FORMAT.format(value)
}

function formatLatency(value: number | undefined): string {
  return value === undefined ? '—' : `${formatNumber(value)} ms`
}

function formatTime(value: number): string {
  return value < 0 ? '—' : new Date(value).toISOString().replace('T', ' ').slice(0, 19)
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
