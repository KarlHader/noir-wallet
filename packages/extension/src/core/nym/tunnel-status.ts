/**
 * What the Nym tunnel is doing for the requests a user is waiting on, told to the wallet's
 * pages. The offscreen document owns the tunnel and reports each change to the background; the
 * background keeps the latest report in session storage, where every page reads it.
 */

import { NYM_UNAVAILABLE_ERROR } from './private-broadcast-protocol'

export const NYM_TUNNEL_STATUS_MESSAGE = 'NYM_TUNNEL_STATUS'
export const NYM_TUNNEL_STATUS_STORAGE_KEY = 'nymTunnelStatus'

/** Times are epoch milliseconds, so a page that opens later can still judge their age. */
export interface NymTunnelStatus {
  /** Since when such a request has been waiting for a tunnel that can carry it. */
  readonly connectingSince: number | null
  /** When one last failed because the tunnel could not carry it; null once one was answered. */
  readonly failedAt: number | null
}

export const IDLE_NYM_TUNNEL_STATUS: NymTunnelStatus = Object.freeze({
  connectingSince: null,
  failedAt: null
})

export function isNymTunnelStatusTime(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
}

/** An unreadable report is read as idle: the notice is advice, never a gate. */
export function parseNymTunnelStatus(value: unknown): NymTunnelStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return IDLE_NYM_TUNNEL_STATUS
  const { connectingSince, failedAt } = value as Record<string, unknown>
  if (!isNymTunnelStatusTime(connectingSince) || !isNymTunnelStatusTime(failedAt)) {
    return IDLE_NYM_TUNNEL_STATUS
  }
  return { connectingSince, failedAt }
}

const RESET_ERROR = /Private broadcast network was reset/

/**
 * Whether a failed request says the tunnel is not working. A request that was never sent, or
 * one that is safe to repeat, does: trying again or leaving Nym is the remedy. A broadcast
 * that was sent and went unanswered may have arrived, so its own flow reports it. Turning Nym
 * routing off resets the tunnel under its requests, which is no failure of the network.
 */
export function isNymTunnelFailure(error: unknown, repeatable: boolean): boolean {
  const message = error instanceof Error ? error.message : ''
  if (RESET_ERROR.test(message)) return false
  return repeatable || message.startsWith(NYM_UNAVAILABLE_ERROR)
}

export interface NymTunnelStatusReporter {
  /**
   * Follows one request a user is waiting on. `send` calls `sent` once the request entered the
   * tunnel; `repeatable` says sending the request again is harmless.
   */
  track<T>(send: (sent: () => void) => Promise<T>, repeatable: boolean): Promise<T>
  /** Forgets the tunnel's record, for when Nym routing is turned off. */
  reset(): void
}

export function createNymTunnelStatusReporter(options: {
  now(): number
  publish(status: NymTunnelStatus): void
}): NymTunnelStatusReporter {
  let waiting = 0
  let status = IDLE_NYM_TUNNEL_STATUS
  // Advanced by reset(), so a request that began earlier no longer changes the record.
  let generation = 0

  const update = (next: NymTunnelStatus) => {
    if (next.connectingSince === status.connectingSince && next.failedAt === status.failedAt) {
      return
    }
    status = next
    options.publish(status)
  }

  return {
    async track(send, repeatable) {
      const started = generation
      let queued = true
      const settle = (failedAt: number | null) => {
        if (started !== generation) return
        if (queued) waiting -= 1
        queued = false
        update({ connectingSince: waiting > 0 ? status.connectingSince : null, failedAt })
      }
      waiting += 1
      update({
        connectingSince: status.connectingSince ?? options.now(),
        failedAt: status.failedAt
      })
      try {
        const answer = await send(() => settle(status.failedAt))
        settle(null)
        return answer
      } catch (error) {
        settle(isNymTunnelFailure(error, repeatable) ? options.now() : status.failedAt)
        throw error
      }
    },
    reset() {
      generation += 1
      waiting = 0
      update(IDLE_NYM_TUNNEL_STATUS)
    }
  }
}

/** A tunnel that is ready within this never shows as connecting. */
export const NYM_CONNECTING_NOTICE_DELAY_MS = 3_000
/** How long a failure stays on screen unless the user dismisses it or a request succeeds. */
export const NYM_FAILURE_NOTICE_MS = 120_000
/** Past this a "connecting" report is taken as left behind by a document that went away. */
const CONNECTING_REPORT_MAX_AGE_MS = 15 * 60_000

export interface NymTunnelNotice {
  readonly kind: 'connecting' | 'failed' | null
  /** When the notice changes without a new report, for the page to look again. */
  readonly nextChangeAt: number | null
}

/**
 * What a page shows for `status` at `now`. Connecting outranks an earlier failure: a new
 * attempt is under way. `dismissedFailedAt` is the failure whose notice the user closed.
 */
export function nymTunnelNotice(
  status: NymTunnelStatus,
  now: number,
  dismissedFailedAt: number | null = null
): NymTunnelNotice {
  const { connectingSince, failedAt } = status
  if (connectingSince !== null && now - connectingSince < CONNECTING_REPORT_MAX_AGE_MS) {
    const shownAt = connectingSince + NYM_CONNECTING_NOTICE_DELAY_MS
    return now >= shownAt
      ? { kind: 'connecting', nextChangeAt: connectingSince + CONNECTING_REPORT_MAX_AGE_MS }
      : { kind: null, nextChangeAt: shownAt }
  }
  if (failedAt !== null && failedAt !== dismissedFailedAt) {
    const hiddenAt = failedAt + NYM_FAILURE_NOTICE_MS
    if (now < hiddenAt) return { kind: 'failed', nextChangeAt: hiddenAt }
  }
  return { kind: null, nextChangeAt: null }
}
