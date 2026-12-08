import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  candidatesFromPrivateKeyPreview,
  readPrivateKeyImportTarget,
  readSoftwareNearPreview
} from '../../../../src/popup/services/near-account-preview'
import {
  readNearNamedAccountCheck,
  readNearNamedAccountClaimStatus,
  readNearNamedAccountCreate,
  readNearNamedAccountRouteState
} from '../../../../src/popup/services/near-account-status'
import { createNearAccountClient } from '../../../../src/popup/services/near-account-client'

const implicit = 'ab'.repeat(32)

test('reads software preview candidates and treats a missing list as discovery failure', () => {
  expect(
    readSoftwareNearPreview([
      {
        family: 'near',
        candidates: [
          { accountId: 'alice.near', kind: 'named', balanceRaw: '20' },
          { accountId: implicit, kind: 'implicit', balanceRaw: '0' }
        ]
      }
    ])
  ).toEqual({
    ok: true,
    candidates: [
      { accountId: 'alice.near', kind: 'named', balanceRaw: '20' },
      { accountId: implicit, kind: 'implicit', balanceRaw: '0' }
    ]
  })
  expect(readSoftwareNearPreview([{ family: 'near', address: implicit }])).toEqual({ ok: false })
  expect(
    readSoftwareNearPreview([
      { family: 'near', candidates: [{ accountId: 'alice.near', kind: 'named', balanceRaw: '' }] }
    ])
  ).toEqual({ ok: false })
})

test('maps private-key preview rows without inventing a balance', () => {
  expect(
    candidatesFromPrivateKeyPreview({
      chainFamily: 'near',
      addresses: [
        {
          chainId: 'near:testnet',
          address: implicit,
          addressScheme: 'near',
          preferredForReceive: true
        },
        {
          chainId: 'near:testnet',
          address: 'alice.testnet',
          addressScheme: 'near',
          preferredForReceive: false
        },
        {
          chainId: 'near:testnet',
          address: implicit,
          addressScheme: 'near',
          preferredForReceive: false
        }
      ]
    })
  ).toEqual([
    { accountId: implicit, kind: 'implicit', balanceRaw: '' },
    { accountId: 'alice.testnet', kind: 'named', balanceRaw: '' }
  ])
  expect(readPrivateKeyImportTarget({ keyDomainId: 'wallet-1', accountId: 'account-1' })).toEqual({
    walletId: 'wallet-1',
    accountId: 'account-1'
  })
  expect(readPrivateKeyImportTarget({ privateKey: 'secret' })).toBeNull()
})

test('keeps an unhandled named-account response from looking like a taken name', () => {
  const unsupported = { error: 'Invalid or unsupported runtime message' }
  expect(readNearNamedAccountCheck(unsupported)).toEqual({ status: 'issue', issue: 'failed' })
  expect(readNearNamedAccountCheck({ result: { status: 'available' } })).toEqual({
    status: 'available'
  })
  expect(readNearNamedAccountCheck({ result: { status: 'taken' } })).toEqual({ status: 'taken' })
  expect(readNearNamedAccountCheck({ result: { status: 'invalid' } })).toEqual({
    status: 'invalid'
  })
  expect(readNearNamedAccountCheck({ error: 'taken' })).toEqual({ status: 'taken' })
  expect(readNearNamedAccountCheck({ success: true, available: true })).toEqual({
    status: 'available'
  })
  expect(readNearNamedAccountCheck({ success: true, available: false })).toEqual({
    status: 'taken'
  })
  expect(readNearNamedAccountCheck({ status: 429, code: 'rate_limited' })).toEqual({
    status: 'issue',
    issue: 'rate_limited'
  })
  expect(readNearNamedAccountCheck({ status: 503, error: 'service_paused' })).toEqual({
    status: 'issue',
    issue: 'paused'
  })
  expect(
    readNearNamedAccountCreate({ result: { status: 'created', accountId: 'a.near' } })
  ).toEqual({
    status: 'created'
  })
  expect(
    readNearNamedAccountCreate({ result: { status: 'already_created', accountId: 'a.near' } })
  ).toEqual({ status: 'created' })
  expect(readNearNamedAccountCreate({ success: true, status: 'pending' })).toEqual({
    status: 'pending'
  })
  expect(readNearNamedAccountCreate({ error: 'pending' })).toEqual({ status: 'pending' })
  expect(
    readNearNamedAccountCreate({ result: { status: 'pending', accountId: 'a.near' } })
  ).toEqual({ status: 'pending' })
  expect(
    readNearNamedAccountClaimStatus({
      result: { status: 'pending', accountId: 'latetower433.near' }
    })
  ).toEqual({ status: 'pending', accountId: 'latetower433.near' })
  expect(
    readNearNamedAccountClaimStatus({ result: { status: 'created', accountId: 'a.near' } })
  ).toEqual({ status: 'created', accountId: 'a.near' })
  expect(readNearNamedAccountClaimStatus({ result: { status: 'idle' } })).toEqual({
    status: 'idle'
  })
  expect(readNearNamedAccountClaimStatus({ error: 'unavailable' })).toEqual({
    status: 'issue',
    issue: 'failed'
  })
  expect(
    readNearNamedAccountCreate({ success: false, status: 409, code: 'account_unavailable' })
  ).toEqual({
    status: 'taken'
  })
  expect(readNearNamedAccountCreate(unsupported)).toEqual({ status: 'issue', issue: 'failed' })
  expect(
    readNearNamedAccountRouteState({ done: 'home', walletId: 'wallet-1', accountId: 'a' })
  ).toEqual({
    done: 'home',
    walletId: 'wallet-1',
    accountId: 'a'
  })
  expect(readNearNamedAccountRouteState(null)).toEqual({
    done: null,
    walletId: null,
    accountId: null
  })
})

test('does not send an availability check that is already aborted', async () => {
  const controller = new AbortController()
  controller.abort()
  const client = createNearAccountClient(async () => {
    throw new Error('should not send')
  })
  await expect(client.checkNamedAccount('latetower433.near', controller.signal)).rejects.toThrow(
    /abort/i
  )
})

test('stops waiting when an availability check is aborted', async () => {
  let resolveSend: (value: unknown) => void = () => undefined
  const client = createNearAccountClient(
    () =>
      new Promise(resolve => {
        resolveSend = resolve
      })
  )
  const controller = new AbortController()
  const pending = client.checkNamedAccount('latetower433.near', controller.signal)
  controller.abort()
  await expect(pending).rejects.toThrow(/abort/i)
  resolveSend({ success: true, available: true })
})
