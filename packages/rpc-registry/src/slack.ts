import type { PlannedNotification } from './alert-state'
import { getMonitorTargets } from './registry'

const SLACK_TIMEOUT_MS = 5_000
const SECTION_CONTENT_LIMIT = 2_950
const STATUS_PAGE_URL = 'https://rpc.zknoir.com/'
const RPC_URLS = new Map(
  getMonitorTargets().map(target => [`${target.chainId}:${target.id}`, target.url])
)

export type SlackFetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

interface SlackPayload {
  text: string
  blocks: Array<{
    type: 'section'
    text: { type: 'mrkdwn'; text: string }
  }>
}

const COPY = {
  opened: {
    level: 'ERROR',
    state: 'open'
  },
  reminder: {
    level: 'WARN',
    state: 'ongoing'
  },
  recovery: {
    level: 'INFO',
    state: 'recovered'
  }
} as const

export function formatSlackNotification(
  notification: PlannedNotification,
  generatedAt: number
): SlackPayload {
  const copy = COPY[notification.kind]
  const utcTime = new Date(generatedAt).toISOString()
  const lines = notification.items.map(item => {
    const level =
      item.severity === 'degraded' && notification.kind === 'opened' ? 'WARN' : copy.level
    const method = [item.check, item.pool, item.fullHistory ? 'history' : undefined]
      .filter(Boolean)
      .join('/')
    const reason = notification.kind === 'recovery' || !item.reason ? '' : ` reason=${item.reason}`
    const provider = RPC_URLS.get(`${item.chainId}:${item.targetId}`) ?? item.targetLabel
    const elapsed = item.elapsedMs === undefined ? 'unknown' : `${item.elapsedMs}ms`
    const height = item.lastHeight === undefined ? 'unknown' : String(item.lastHeight)
    const attempts = item.attempts === undefined ? 'unknown' : String(item.attempts)
    const error =
      notification.kind === 'recovery'
        ? ''
        : ` error=${formatLogValue(item.error ?? 'Unknown RPC failure')}`

    return `${utcTime} level=${level} state=${copy.state}${reason} chain=${formatLogValue(item.chainId)} provider=${formatLogValue(provider)} method=${method} attempts=${attempts} elapsed=${elapsed} height=${height}${error}`
  })
  const sections: string[] = []
  let section = ''
  for (const line of lines) {
    const escaped = escapeMrkdwn(line).slice(0, SECTION_CONTENT_LIMIT)
    if (section.length + escaped.length + 1 > SECTION_CONTENT_LIMIT) {
      sections.push(section)
      section = ''
    }
    section = section ? `${section}\n${escaped}` : escaped
  }
  if (section) sections.push(section)

  return {
    text: [...lines, `Zcash RPC status: ${STATUS_PAGE_URL}`].join('\n'),
    blocks: [
      ...sections.map(text => ({
        type: 'section' as const,
        text: { type: 'mrkdwn' as const, text: `\`\`\`\n${text}\n\`\`\`` }
      })),
      { type: 'section', text: { type: 'mrkdwn', text: `<${STATUS_PAGE_URL}|Zcash RPC status>` } }
    ]
  }
}

export async function sendSlackNotification(
  webhookUrl: string,
  notification: PlannedNotification,
  generatedAt: number,
  fetchFunction: SlackFetchFunction = fetch
): Promise<void> {
  const validatedUrl = validateSlackWebhookUrl(webhookUrl)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), SLACK_TIMEOUT_MS)

  try {
    const response = await fetchFunction(validatedUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(formatSlackNotification(notification, generatedAt)),
      redirect: 'manual',
      signal: controller.signal
    })

    if (!response.ok) {
      throw new Error(`Slack webhook returned HTTP ${response.status}`)
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Slack webhook timed out after ${SLACK_TIMEOUT_MS}ms`)
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

function validateSlackWebhookUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('SLACK_WEBHOOK_URL must be a valid URL')
  }

  if (url.protocol !== 'https:' || url.hostname !== 'hooks.slack.com') {
    throw new Error('SLACK_WEBHOOK_URL must be an HTTPS hooks.slack.com URL')
  }
  if (!url.pathname.startsWith('/services/')) {
    throw new Error('SLACK_WEBHOOK_URL must be a Slack Incoming Webhook URL')
  }
  return url.toString()
}

function escapeMrkdwn(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

function formatLogValue(value: string): string {
  const sanitized = truncate(value.replaceAll('`', "'").replace(/\s+/g, ' ').trim(), 180)
  return JSON.stringify(sanitized)
}
