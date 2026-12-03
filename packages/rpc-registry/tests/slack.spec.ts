import { expect, test } from '@playwright/test'
import type { PlannedNotification } from '../src/alert-state'
import { formatSlackNotification, sendSlackNotification } from '../src/slack'

const NOTIFICATION: PlannedNotification = {
  kind: 'opened',
  items: [
    {
      key: 'zcash-mainnet:deltarpc-web-1:GetSubtreeRoots',
      chainId: 'zcash-mainnet',
      chain: 'zcash',
      network: 'mainnet',
      targetId: 'deltarpc-web-1',
      targetLabel: 'DeltaRPC Singapore Proxy 1',
      check: 'GetSubtreeRoots',
      severity: 'unavailable',
      reason: 'check_failed',
      attempts: 3,
      elapsedMs: 20_001,
      error: 'Timed out after 20000ms',
      lastHeight: 3_100_000
    }
  ]
}

test('formats a plain Slack alert with required RPC context', () => {
  const payload = formatSlackNotification(NOTIFICATION, Date.UTC(2026, 8, 4, 1, 2, 3))
  const encoded = JSON.stringify(payload)

  expect(encoded).toContain('https://zcashwebrpc1.deltarpc.com')
  expect(encoded).toContain('GetSubtreeRoots')
  expect(encoded).toContain('Timed out after 20000ms')
  expect(encoded).toContain('elapsed=20001ms')
  expect(encoded).toContain('3100000')
  expect(encoded).toContain('2026-09-04T01:02:03.000Z')
  expect(encoded).not.toContain('@channel')
  expect(payload.text).toBe(
    '2026-09-04T01:02:03.000Z level=ERROR state=open reason=check_failed chain="zcash-mainnet" provider="https://zcashwebrpc1.deltarpc.com" method=GetSubtreeRoots attempts=3 elapsed=20001ms height=3100000 error="Timed out after 20000ms"\nZcash RPC status: https://rpc.zknoir.com/'
  )
  expect(payload.blocks).toHaveLength(2)
  expect(payload.blocks[1].text.text).toBe('<https://rpc.zknoir.com/|Zcash RPC status>')
})

test('posts the alert without exposing the webhook', async () => {
  let requestBody = ''
  await sendSlackNotification(
    'https://hooks.slack.com/services/T000/B000/secret',
    NOTIFICATION,
    2_000,
    async (_input, init) => {
      requestBody = String(init?.body)
      return new Response('ok', { status: 200 })
    }
  )

  expect(requestBody).toContain('https://zcashwebrpc1.deltarpc.com')
  expect(requestBody).not.toContain('T000/B000/secret')
  expect(JSON.parse(requestBody)).not.toHaveProperty('attachments')
})

test('throws when Slack does not accept the notification', async () => {
  await expect(
    sendSlackNotification(
      'https://hooks.slack.com/services/T000/B000/secret',
      NOTIFICATION,
      0,
      async () => new Response('rate limited', { status: 429 })
    )
  ).rejects.toThrow('Slack webhook returned HTTP 429')
})
