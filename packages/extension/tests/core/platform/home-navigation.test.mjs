import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import { selectHomeActions } from '../../../src/popup/services/shield-action-selection.ts'

import {
  homeAssetDomainPath,
  legacyShieldHomePath,
  resolveLegacyShieldFundsPath,
  resolveHomeDefaultTab
} from '../../../src/popup/services/home-navigation.ts'

test.describe('Home navigation', () => {
  test('opens Activity only for the explicit internal tab target', () => {
    expect(resolveHomeDefaultTab('?tab=activity')).toBe('activity')
    expect(resolveHomeDefaultTab('')).toBe('assets')
    expect(resolveHomeDefaultTab('?tab=lending')).toBe('assets')
    expect(resolveHomeDefaultTab('?tab=activity&tab=assets')).toBe('activity')
    expect(resolveHomeDefaultTab('?tab=shield')).toBe('assets')
  })

  test('opens legacy Shield links in the corresponding current view', () => {
    expect(legacyShieldHomePath('?tab=shield')).toBe('/?domain=shield&tab=providers')
    expect(resolveLegacyShieldFundsPath('?action=send')).toBe('/send?sourceMode=shield')
    expect(legacyShieldHomePath('?tab=shield&action=receive')).toBe('/receive?mode=shield')
    expect(resolveLegacyShieldFundsPath('?action=swap')).toBe('/swap?balanceDomain=shield')
    expect(legacyShieldHomePath('?domain=shield&mode=private')).toBeNull()
    expect(legacyShieldHomePath('?tab=activity')).toBeNull()
    expect(homeAssetDomainPath('', 'shield')).toBe('/?domain=shield')
  })

  test('uses shielded funding for Zcash-only Keystone without disabling its public receive address', () => {
    const chain = createInitialProductChainRegistry('mainnet')
      .list()
      .find(chain => chain.family === 'zcash')
    const actionsFor = walletSource =>
      selectHomeActions({ walletSource, networks: [{ chain, addresses: [] }] }, 'mainnet')
    const keystone = actionsFor({
      kind: 'hardware',
      hardware: { vendor: 'keystone', capabilities: ['zcash'] }
    })
    expect(keystone).toMatchObject({
      canSendPublic: false,
      canReceivePublic: true,
      canShield: false,
      canUnshield: true,
      sendFromNativeShield: true
    })
    expect(keystone.providersFor('send')).toEqual(['zcash-shield'])
    expect(keystone.providersFor('receive')).toEqual(['zcash-shield'])

    const ledger = actionsFor({
      kind: 'hardware',
      hardware: { vendor: 'ledger', capabilities: ['zcash'] }
    })
    expect(ledger).toMatchObject({
      canSendPublic: true,
      canShield: true,
      sendFromNativeShield: false
    })
  })

  test('keeps NEAR Confidential available to a supported hardware EVM account', () => {
    const chain = createInitialProductChainRegistry('mainnet')
      .list()
      .find(chain => chain.family === 'evm')
    const actions = selectHomeActions(
      {
        walletSource: { kind: 'hardware', hardware: { vendor: 'keystone', capabilities: ['evm'] } },
        networks: [
          {
            chain,
            addresses: [
              { preferredForReceive: true, value: '0x1111111111111111111111111111111111111111' }
            ]
          }
        ]
      },
      'mainnet'
    )
    expect(actions).toMatchObject({ canSendPublic: true, canShield: true, canManageNear: true })
    expect(actions.providersFor('receive')).toEqual(['near-confidential'])
    expect(actions.providersFor('swap')).toEqual(['near-confidential'])
  })
})
