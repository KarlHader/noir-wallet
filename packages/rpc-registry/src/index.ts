import { DurableObject } from 'cloudflare:workers'
import {
  advanceMonitorState,
  markNotificationSent,
  parseStoredSnapshot,
  type MonitorSnapshot
} from './alert-state'
import { getRpcTargets, probeAllTargets } from './probes'
import { sendSlackNotification } from './slack'
import { resultKey, type ProbeResult } from './types'
import { handleRegistryRequest } from './api'
import { serveStatusPage, type MonitorStatus } from './status-page'
import { RPC_REGISTRY } from './registry'
import {
  updateEndpointQuarantine,
  type EndpointAvailabilityChange,
  type EndpointQuarantine
} from './endpoint-availability'

const STORAGE_KEY = 'monitor-snapshot-v2'
const QUARANTINE_KEY = 'endpoint-quarantine-v1'
const COORDINATOR_NAME = 'rpc-registry'
const SCHEDULE_INTERVAL_MS = 5 * 60_000
const ROTATION_SIZE = 3
const SLOTS_PER_HOUR = 12

interface Env {
  SLACK_WEBHOOK_URL: string
  MONITOR_COORDINATOR: DurableObjectNamespace<MonitorCoordinator>
}

export interface MonitorRunSummary {
  checkedAt: string
  results: ProbeResult[]
  availabilityChanges: EndpointAvailabilityChange[]
  notificationErrors: string[]
}

export class MonitorCoordinator extends DurableObject<Env> {
  private inFlight?: Promise<MonitorRunSummary | undefined>

  async getQuarantine(): Promise<EndpointQuarantine> {
    return (await this.ctx.storage.get<EndpointQuarantine>(QUARANTINE_KEY)) ?? {}
  }

  async getStatus(): Promise<MonitorStatus> {
    const stored = await this.ctx.storage.get([STORAGE_KEY, QUARANTINE_KEY])
    return {
      snapshot: parseStoredSnapshot(stored.get(STORAGE_KEY)),
      quarantine: (stored.get(QUARANTINE_KEY) as EndpointQuarantine | undefined) ?? {}
    }
  }

  run(scheduledTime: number): Promise<MonitorRunSummary | undefined> {
    if (this.inFlight) return this.inFlight

    const run = this.execute(scheduledTime)
    this.inFlight = run
    const clearInFlight = () => {
      if (this.inFlight === run) this.inFlight = undefined
    }
    void run.then(clearInFlight, clearInFlight)
    return run
  }

  private async execute(scheduledTime: number): Promise<MonitorRunSummary | undefined> {
    const stored = await this.ctx.storage.get<unknown>(STORAGE_KEY)
    const previous = parseStoredSnapshot(stored)
    if (previous.lastScheduledTime !== undefined && previous.lastScheduledTime >= scheduledTime)
      return

    const checkedAt = Date.now()
    const targets = getRpcTargets()
    const slot = Math.floor(scheduledTime / SCHEDULE_INTERVAL_MS)
    const cohort = slot % ROTATION_SIZE
    const fullHistory = slot % SLOTS_PER_HOUR < ROTATION_SIZE
    const results = await probeAllTargets(
      targets.filter((_, index) => index % ROTATION_SIZE === cohort),
      undefined,
      undefined,
      fullHistory
    )
    const transition = advanceMonitorState(previous, results, checkedAt)
    let snapshot: MonitorSnapshot = transition.snapshot
    snapshot.lastScheduledTime = scheduledTime
    const notificationErrors: string[] = []
    const { quarantine, changes: availabilityChanges } = updateEndpointQuarantine(
      RPC_REGISTRY,
      await this.getQuarantine(),
      snapshot,
      results
    )

    await this.ctx.storage.put({ [STORAGE_KEY]: snapshot, [QUARANTINE_KEY]: quarantine })

    for (const notification of transition.notifications) {
      try {
        await sendSlackNotification(this.env.SLACK_WEBHOOK_URL, notification, checkedAt)
        snapshot = markNotificationSent(snapshot, notification, Date.now())
        await this.ctx.storage.put(STORAGE_KEY, snapshot)
      } catch (error) {
        const message = safeErrorMessage(error)
        notificationErrors.push(`${notification.kind}: ${message}`)
        console.error(
          JSON.stringify({
            event: 'slack_notification_failed',
            kind: notification.kind,
            checks: notification.items.map(resultKey),
            error: message
          })
        )
      }
    }

    const summary = {
      checkedAt: new Date(checkedAt).toISOString(),
      fullHistory,
      results,
      availabilityChanges,
      notificationErrors
    }
    console.log(JSON.stringify({ event: 'rpc_monitor_run', ...summary }))
    return summary
  }
}

export default {
  fetch(request, env): Promise<Response> {
    if (request.method === 'GET' && new URL(request.url).pathname === '/') {
      return serveStatusPage(() => env.MONITOR_COORDINATOR.getByName(COORDINATOR_NAME).getStatus())
    }
    return handleRegistryRequest(request, () =>
      env.MONITOR_COORDINATOR.getByName(COORDINATOR_NAME).getQuarantine()
    )
  },
  scheduled(controller, env, ctx): void {
    const stub = env.MONITOR_COORDINATOR.getByName(COORDINATOR_NAME)
    ctx.waitUntil(stub.run(controller.scheduledTime).then(() => undefined))
  }
} satisfies ExportedHandler<Env>

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 500)
}
