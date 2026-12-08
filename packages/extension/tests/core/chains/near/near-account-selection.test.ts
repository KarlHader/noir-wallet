import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  defaultNearAccountSelection,
  selectManualNamedAccount,
  showCreateNamedRow,
  sortNearAccountCandidates,
  validateSelection,
  type NearAccountCandidate
} from '../../../../src/core/chains/near/near-account-selection'

const implicit: NearAccountCandidate = {
  accountId: 'ab'.repeat(32),
  kind: 'implicit',
  balanceRaw: '99999999999999999999999999'
}

const smallerNamed: NearAccountCandidate = {
  accountId: 'smaller.near',
  kind: 'named',
  balanceRaw: '999999999999999999999999'
}

const largerNamed: NearAccountCandidate = {
  accountId: 'larger.near',
  kind: 'named',
  balanceRaw: '10000000000000000000000000'
}

test('sorts named accounts by yocto balance and keeps implicit accounts last', () => {
  expect(
    sortNearAccountCandidates([implicit, smallerNamed, largerNamed]).map(
      candidate => candidate.accountId
    )
  ).toEqual(['larger.near', 'smaller.near', implicit.accountId])
})

test('selects the named primary when one exists', () => {
  expect(defaultNearAccountSelection([implicit, smallerNamed, largerNamed], true)).toEqual({
    accountIds: ['larger.near'],
    createNamed: false
  })
  expect(showCreateNamedRow([implicit, smallerNamed, largerNamed], true)).toBe(false)
})

test('selects create-named and no implicit account when creation is allowed', () => {
  expect(defaultNearAccountSelection([implicit], true)).toEqual({
    accountIds: [],
    createNamed: true
  })
  expect(showCreateNamedRow([implicit], true)).toBe(true)
  expect(validateSelection({ accountIds: [], createNamed: true }, [implicit])).toEqual({ ok: true })
})

test('selects the implicit account for hardware when no named account exists', () => {
  expect(defaultNearAccountSelection([implicit], false)).toEqual({
    accountIds: [implicit.accountId],
    createNamed: false
  })
  expect(showCreateNamedRow([implicit], false)).toBe(false)
})

test('hides the create row after a named account is added', () => {
  const before = [implicit]
  expect(showCreateNamedRow(before, true)).toBe(true)
  const added: NearAccountCandidate = {
    accountId: 'latetower433.near',
    kind: 'named',
    balanceRaw: '0'
  }
  const next = selectManualNamedAccount(before, added, true)
  expect(next.showCreateNamed).toBe(false)
  expect(next.selection).toEqual({ accountIds: ['latetower433.near'], createNamed: false })
  expect(next.candidates.map(candidate => candidate.kind)).toEqual(['named', 'implicit'])
  expect(validateSelection(next.selection, next.candidates)).toEqual({ ok: true })
  expect(validateSelection({ accountIds: [], createNamed: true }, next.candidates)).toEqual({
    ok: false,
    reason: 'create_named_with_named_account'
  })
})

test('rejects an empty selection', () => {
  expect(validateSelection({ accountIds: [], createNamed: false }, [implicit])).toEqual({
    ok: false,
    reason: 'empty_selection'
  })
})
