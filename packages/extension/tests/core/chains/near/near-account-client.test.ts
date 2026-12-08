import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  buildNearNamedAccountCheckPayload,
  buildNearNamedAccountCreatePayload,
  createNearAccountClient,
  type NearNamedAccountCreateInput
} from '../../../../src/popup/services/near-account-client'

test('builds check and create payloads without secret fields', async () => {
  const sent: unknown[] = []
  const client = createNearAccountClient(async message => {
    sent.push(message)
    return { ok: true }
  })

  await client.checkNamedAccount('latetower433.near')
  await client.createNamedAccount({
    walletId: 'wallet-1',
    accountId: 'account-1',
    name: 'latetower433.near'
  })

  expect(sent).toEqual([
    { type: 'NEAR_NAMED_ACCOUNT_CHECK', accountId: 'latetower433.near' },
    {
      type: 'NEAR_NAMED_ACCOUNT_CREATE',
      walletId: 'wallet-1',
      accountId: 'account-1',
      name: 'latetower433.near'
    }
  ])
  expect(JSON.stringify(sent)).not.toContain('mnemonic')
  expect(JSON.stringify(sent)).not.toContain('privateKey')
})

test('refuses a create payload that carries secret material', () => {
  const input = Object.assign(
    {
      walletId: 'wallet-1',
      accountId: 'account-1',
      name: 'latetower433.near'
    },
    { mnemonic: 'alpha beta', privateKey: 'secret' }
  ) as NearNamedAccountCreateInput
  expect(() => buildNearNamedAccountCreatePayload(input)).toThrow(/secret/)
  expect(() => buildNearNamedAccountCheckPayload('alpha beta gamma delta epsilon zeta')).toThrow(
    /single token/
  )
})

test('check payload is only the desired account id', () => {
  expect(buildNearNamedAccountCheckPayload('latetower433.near')).toEqual({
    type: 'NEAR_NAMED_ACCOUNT_CHECK',
    accountId: 'latetower433.near'
  })
})

test('asks for a stored claim without sending the desired name', async () => {
  const sent: unknown[] = []
  const client = createNearAccountClient(async message => {
    sent.push(message)
    return { result: { status: 'idle' } }
  })
  await client.claimStatus({ walletId: 'wallet-1', accountId: 'account-1' })
  expect(sent).toEqual([
    {
      type: 'NEAR_NAMED_ACCOUNT_CLAIM_STATUS',
      walletId: 'wallet-1',
      accountId: 'account-1'
    }
  ])
})
