import type { CheckName, ProbeResult, SubtreePool } from './types'
import { resultKey } from './types'

export const FAILURE_THRESHOLD = 2
export const RECOVERY_THRESHOLD = 2
export const REMINDER_INTERVAL_MS = 60 * 60 * 1_000

const SLOW_AFTER_MS: Record<CheckName, number> = {
  GetLatestBlock: 2_000,
  GetBlockRange: 3_000,
  GetBlock: 3_000,
  GetTreeState: 3_000,
  GetTransaction: 3_000,
  GetTaddressTxids: 3_000,
  GetAddressUtxosStream: 5_000,
  GetSubtreeRoots: 5_000
}

type IncidentSeverity = 'unavailable' | 'degraded'
type ProbeIssueReason = 'high_latency' | 'retry_succeeded' | 'check_failed'

export interface CheckState {
  chainId: string
  chain: string
  network: string
  targetId: string
  targetLabel: string
  check: CheckName
  pool?: SubtreePool
  fullHistory?: boolean
  severity?: IncidentSeverity
  consecutiveFailures: number
  consecutiveOutages?: number
  consecutiveSuccesses: number
  incidentOpen: boolean
  pendingRecovery: boolean
  incidentStartedAt?: number
  recoveredAt?: number
  lastAlertAt?: number
  lastSuccessAt?: number
  lastFailureAt?: number
  lastSkippedAt?: number
  lastElapsedMs?: number
  lastAttempts?: number
  lastRootCount?: number
  lastIssueReason?: ProbeIssueReason
  lastError?: string
  lastHeight?: number
}

export interface MonitorSnapshot {
  version: 2
  checks: Record<string, CheckState>
  lastScheduledTime?: number
}

export type NotificationKind = 'opened' | 'reminder' | 'recovery'

export interface NotificationItem {
  key: string
  chainId: string
  chain: string
  network: string
  targetId: string
  targetLabel: string
  check: CheckName
  pool?: SubtreePool
  fullHistory?: boolean
  severity?: IncidentSeverity
  reason?: ProbeIssueReason
  elapsedMs?: number
  attempts?: number
  error?: string
  lastHeight?: number
  incidentStartedAt?: number
  recoveredAt?: number
}

export interface PlannedNotification {
  kind: NotificationKind
  items: NotificationItem[]
}

export interface StateTransition {
  snapshot: MonitorSnapshot
  notifications: PlannedNotification[]
}

export function createEmptySnapshot(): MonitorSnapshot {
  return { version: 2, checks: {} }
}

export function isCheckUnavailable(state: CheckState | undefined): boolean {
  return (state?.lastFailureAt ?? -1) > (state?.lastSuccessAt ?? -1)
}

export function parseStoredSnapshot(value: unknown): MonitorSnapshot {
  if (!value || typeof value !== 'object') return createEmptySnapshot()
  const candidate = value as Partial<MonitorSnapshot>
  if (candidate.version !== 2 || !candidate.checks || typeof candidate.checks !== 'object') {
    return createEmptySnapshot()
  }
  return cloneSnapshot(candidate as MonitorSnapshot)
}

export function advanceMonitorState(
  previous: MonitorSnapshot,
  results: ProbeResult[],
  now: number
): StateTransition {
  const snapshot = cloneSnapshot(previous)

  for (const result of results) {
    const key = resultKey(result)
    const state = snapshot.checks[key] ?? createCheckState(result)
    snapshot.checks[key] = state
    state.chainId = result.chainId
    state.chain = result.chain
    state.network = result.network
    state.targetId = result.targetId
    state.targetLabel = result.targetLabel
    state.check = result.check
    state.pool = result.pool
    state.fullHistory = result.fullHistory
    if (result.outcome === 'skipped') {
      state.lastSkippedAt = now
      continue
    }
    state.lastSkippedAt = undefined
    state.lastElapsedMs = result.elapsedMs
    state.lastAttempts = result.attempts
    state.lastRootCount = result.rootCount
    if (result.observedHeight !== undefined) state.lastHeight = result.observedHeight

    const issue = getProbeIssue(result)
    if (result.outcome === 'success') state.lastSuccessAt = now
    if (!issue) {
      state.consecutiveFailures = 0
      state.consecutiveOutages = 0
      state.consecutiveSuccesses += 1

      if (state.incidentOpen && state.consecutiveSuccesses >= RECOVERY_THRESHOLD) {
        state.incidentOpen = false
        state.pendingRecovery = true
        state.recoveredAt = now
      }
    } else {
      state.lastFailureAt = now
      state.lastIssueReason = issue.reason
      state.lastError = issue.error
      state.consecutiveSuccesses = 0
      state.consecutiveFailures += 1
      state.consecutiveOutages =
        issue.severity === 'unavailable'
          ? (state.consecutiveOutages ?? state.consecutiveFailures - 1) + 1
          : 0

      if (state.pendingRecovery) {
        state.pendingRecovery = false
        state.recoveredAt = undefined
        state.incidentOpen = true
      } else if (!state.incidentOpen && state.consecutiveFailures >= FAILURE_THRESHOLD) {
        state.incidentOpen = true
        state.severity = state.consecutiveOutages >= FAILURE_THRESHOLD ? 'unavailable' : 'degraded'
        state.incidentStartedAt = now
        state.lastAlertAt = undefined
      }
      if (
        state.incidentOpen &&
        state.severity === 'degraded' &&
        state.consecutiveOutages >= FAILURE_THRESHOLD
      ) {
        state.severity = 'unavailable'
        state.lastAlertAt = undefined
      }
    }
  }

  return {
    snapshot,
    notifications: planNotifications(snapshot, now)
  }
}

export function getProbeIssue(
  result: ProbeResult
): { severity: IncidentSeverity; reason: ProbeIssueReason; error: string } | undefined {
  if (result.outcome === 'failure') {
    return {
      severity: 'unavailable',
      reason: 'check_failed',
      error: result.error ?? 'Unknown RPC failure'
    }
  }
  const retryError = result.attemptDetails?.find(attempt => attempt.outcome === 'failure')?.error
  const limitMs = SLOW_AFTER_MS[result.check]
  if (result.attempts > 1) {
    return {
      severity: 'degraded',
      reason: 'retry_succeeded',
      error: `Succeeded after retry${retryError ? `: ${retryError}` : ''}`
    }
  }
  if (result.elapsedMs >= limitMs) {
    return {
      severity: 'degraded',
      reason: 'high_latency',
      error: `High latency: ${result.elapsedMs}ms (threshold ${limitMs}ms)`
    }
  }
}

export function markNotificationSent(
  previous: MonitorSnapshot,
  notification: PlannedNotification,
  sentAt: number
): MonitorSnapshot {
  const snapshot = cloneSnapshot(previous)

  for (const item of notification.items) {
    const state = snapshot.checks[item.key]
    if (!state) continue

    if (notification.kind === 'recovery') {
      state.pendingRecovery = false
      state.incidentStartedAt = undefined
      state.recoveredAt = undefined
      state.lastAlertAt = undefined
      state.lastIssueReason = undefined
      state.lastError = undefined
      state.severity = undefined
      continue
    }

    if (state.incidentOpen) state.lastAlertAt = sentAt
  }

  return snapshot
}

function planNotifications(snapshot: MonitorSnapshot, now: number): PlannedNotification[] {
  const grouped: Record<NotificationKind, NotificationItem[]> = {
    opened: [],
    reminder: [],
    recovery: []
  }

  for (const [key, state] of Object.entries(snapshot.checks)) {
    const item = toNotificationItem(key, state)
    if (state.pendingRecovery) {
      grouped.recovery.push(item)
    } else if (state.incidentOpen && state.lastAlertAt === undefined) {
      grouped.opened.push(item)
    } else if (
      state.incidentOpen &&
      state.lastAlertAt !== undefined &&
      now - state.lastAlertAt >= REMINDER_INTERVAL_MS
    ) {
      grouped.reminder.push(item)
    }
  }

  return (['opened', 'reminder', 'recovery'] as const)
    .filter(kind => grouped[kind].length > 0)
    .map(kind => ({
      kind,
      items: grouped[kind].sort(compareNotificationItems)
    }))
}

function createCheckState(result: ProbeResult): CheckState {
  return {
    chainId: result.chainId,
    chain: result.chain,
    network: result.network,
    targetId: result.targetId,
    targetLabel: result.targetLabel,
    check: result.check,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    incidentOpen: false,
    pendingRecovery: false
  }
}

function toNotificationItem(key: string, state: CheckState): NotificationItem {
  return {
    key,
    chainId: state.chainId,
    chain: state.chain,
    network: state.network,
    targetId: state.targetId,
    targetLabel: state.targetLabel,
    check: state.check,
    pool: state.pool,
    fullHistory: state.fullHistory,
    severity: state.severity,
    reason: state.lastIssueReason,
    elapsedMs: state.lastElapsedMs,
    attempts: state.lastAttempts,
    error: state.lastError,
    lastHeight: state.lastHeight,
    incidentStartedAt: state.incidentStartedAt,
    recoveredAt: state.recoveredAt
  }
}

function compareNotificationItems(left: NotificationItem, right: NotificationItem): number {
  return (
    left.targetLabel.localeCompare(right.targetLabel) ||
    left.check.localeCompare(right.check) ||
    (left.pool ?? '').localeCompare(right.pool ?? '') ||
    Number(Boolean(left.fullHistory)) - Number(Boolean(right.fullHistory))
  )
}

function cloneSnapshot(snapshot: MonitorSnapshot): MonitorSnapshot {
  return {
    ...snapshot,
    checks: Object.fromEntries(
      Object.entries(snapshot.checks).map(([key, state]) => [key, { ...state }])
    )
  }
}
