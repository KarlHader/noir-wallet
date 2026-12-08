import { test } from 'node:test'
import { expect } from '@playwright/test'

import { shapeDiscoveredNearAccounts } from '../../../../src/infrastructure/chains/near/near-account-discovery.ts'

const implicitAccountId = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'

test('sorts named candidates by balance and keeps the implicit account last', () => {
  const shaped = shapeDiscoveredNearAccounts({
    implicitAccountId,
    implicitBalanceRaw: '999',
    named: [
      { accountId: 'zeta.near', balanceRaw: '10' },
      { accountId: 'alpha.near', balanceRaw: '10' },
      { accountId: 'funded.near', balanceRaw: '20' }
    ]
  })
  expect(shaped.candidates).toEqual([
    { accountId: 'funded.near', kind: 'named', balanceRaw: '20' },
    { accountId: 'alpha.near', kind: 'named', balanceRaw: '10' },
    { accountId: 'zeta.near', kind: 'named', balanceRaw: '10' },
    { accountId: implicitAccountId, kind: 'implicit', balanceRaw: '999' }
  ])
  expect(shaped.primaryAccountId).toBe('funded.near')
  expect(shaped.accountIds).toEqual(['funded.near', 'alpha.near', 'zeta.near', implicitAccountId])
})

test('uses the implicit account when no named full-access account was supplied', () => {
  const shaped = shapeDiscoveredNearAccounts({
    implicitAccountId,
    implicitBalanceRaw: '0',
    named: []
  })
  expect(shaped.primaryAccountId).toBe(implicitAccountId)
  expect(shaped.candidates).toEqual([
    { accountId: implicitAccountId, kind: 'implicit', balanceRaw: '0' }
  ])
  expect(shaped.accountIds).toEqual([implicitAccountId])
})

test('rejects a named account that duplicates the implicit account or another name', () => {
  expect(() =>
    shapeDiscoveredNearAccounts({
      implicitAccountId,
      implicitBalanceRaw: '0',
      named: [{ accountId: implicitAccountId, balanceRaw: '1' }]
    })
  ).toThrow('NEAR named account discovery does not match the derived implicit account')
  expect(() =>
    shapeDiscoveredNearAccounts({
      implicitAccountId,
      implicitBalanceRaw: '0',
      named: [
        { accountId: 'alpha.near', balanceRaw: '1' },
        { accountId: 'alpha.near', balanceRaw: '2' }
      ]
    })
  ).toThrow('Duplicate NEAR account discovery result')
  expect(() =>
    shapeDiscoveredNearAccounts({
      implicitAccountId,
      implicitBalanceRaw: '01',
      named: []
    })
  ).toThrow('NEAR account balance is invalid')
})
