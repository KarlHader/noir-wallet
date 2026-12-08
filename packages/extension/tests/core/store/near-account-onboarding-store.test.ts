import { test } from 'node:test'
import { expect } from '@playwright/test'
import { useNearAccountOnboardingStore } from '../../../src/store/near-account-onboarding-store'

test('defaults to a named account and resets the selection', () => {
  useNearAccountOnboardingStore.getState().reset()
  expect(useNearAccountOnboardingStore.getState().nearAccountKind).toBe('named')
  expect(useNearAccountOnboardingStore.getState().selection).toEqual({
    accountIds: [],
    createNamed: false
  })

  const accountIds = ['latetower433.near']
  useNearAccountOnboardingStore.getState().setNearAccountKind('implicit')
  useNearAccountOnboardingStore.getState().setSelection({ accountIds, createNamed: true })
  accountIds.push('other.near')

  expect(useNearAccountOnboardingStore.getState().nearAccountKind).toBe('implicit')
  expect(useNearAccountOnboardingStore.getState().selection).toEqual({
    accountIds: ['latetower433.near'],
    createNamed: true
  })

  useNearAccountOnboardingStore.getState().reset()
  expect(useNearAccountOnboardingStore.getState()).toMatchObject({
    nearAccountKind: 'named',
    selection: { accountIds: [], createNamed: false }
  })
})
