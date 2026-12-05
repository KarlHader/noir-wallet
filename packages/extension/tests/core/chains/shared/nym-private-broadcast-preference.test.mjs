import assert from 'node:assert/strict'
import { test } from 'node:test'

// Evaluated by the config module at import time, as the isolated Nym build defines it.
globalThis.__NYM_PRIVATE_BROADCAST__ = true

const {
  parseNymPrivateBroadcastEnabled,
  readNymPrivateBroadcastEnabled,
  parseNymRouting,
  readNymRouting,
  readNymRoutingFromBackground,
  readNymPrewarmOriginsFromBackground,
  writeNymPrivateBroadcastEnabled,
  writeNymRouteGroup
} = await import('../../../../src/infrastructure/chains/nym-private-broadcast-preferences.ts')
const { NYM_PRIVATE_BROADCAST } = await import('../../../../src/config/nym-private-broadcast.ts')
const { DEFAULT_ZERO_INDEXER_REGISTRY } = await import('../../../../src/config/zero-indexer.ts')
const { createChromeStorageAdapter } = await import('../../../../src/lib/chrome-storage-adapter.ts')
const { isTrustedRuntimeMessageSender, parseTrustedExtensionRuntimeMessage } =
  await import('../../../../src/lib/runtime-message-security.ts')
const { getZeroIndexerBroadcastOptions } =
  await import('../../../../src/background/zero-indexer-node-settings.ts')
const { createNymRoutingSettings } =
  await import('../../../../src/background/nym-routing-settings.ts')

const SETTINGS_KEY = 'wallet_settings'

function stubExtensionStorage(t, initial = {}) {
  const stored = new Map(Object.entries(initial))
  const originalChrome = globalThis.chrome
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return { [key]: stored.get(key) }
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) stored.set(key, value)
        }
      }
    }
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: async (_name, operation) => operation() } }
  })
  t.after(() => {
    globalThis.chrome = originalChrome
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
  })
  return stored
}

const settings = state => JSON.stringify({ state, version: 0 })

const ALL_ROUTED = {
  broadcast: true,
  feeQuote: true,
  transactionLookup: true,
  transparentHistory: true
}

/** Every group turned on, in the order the setting lists them. */
const EVERY_GROUP = ['estimate', 'broadcast', 'history']
const ALL_GROUPS = Object.fromEntries(EVERY_GROUP.map(group => [group, true]))
const NO_GROUPS = Object.fromEntries(EVERY_GROUP.map(group => [group, false]))
const NOTHING_ROUTED = {
  broadcast: false,
  feeQuote: false,
  transactionLookup: false,
  transparentHistory: false
}
/** The Zcash categories with one group turned off. */
const BROADCAST_DIRECT = { ...ALL_ROUTED, broadcast: false, transactionLookup: false }
const ZCASH_HISTORY_DIRECT = { ...ALL_ROUTED, transparentHistory: false }

test('Nym routing is off until the user turns it on', () => {
  assert.equal(parseNymPrivateBroadcastEnabled(undefined), false)
  assert.equal(parseNymPrivateBroadcastEnabled(settings({ networkMode: 'mainnet' })), false)
  assert.equal(
    parseNymPrivateBroadcastEnabled(settings({ nymPrivateBroadcastEnabled: false })),
    false
  )
  assert.equal(
    parseNymPrivateBroadcastEnabled(settings({ nymPrivateBroadcastEnabled: true })),
    true
  )
})

test('unreadable settings leave the Nym preference unknown instead of off', async t => {
  assert.throws(() => parseNymPrivateBroadcastEnabled('{not json'))
  assert.throws(() => parseNymPrivateBroadcastEnabled(settings({ nymPrivateBroadcastEnabled: 1 })))
  assert.throws(() =>
    parseNymPrivateBroadcastEnabled(settings({ nymPrivateBroadcastEnabled: 'true' }))
  )
  stubExtensionStorage(t, { [SETTINGS_KEY]: '{not json' })
  await assert.rejects(readNymPrivateBroadcastEnabled())
})

test('no request group follows Nym until the user turns that group on', () => {
  const nothing = { routes: NOTHING_ROUTED, groups: NO_GROUPS }
  assert.deepEqual(parseNymRouting(undefined), { enabled: false, ...nothing })
  // A saved main switch without saved groups routes nothing.
  assert.deepEqual(parseNymRouting(settings({ nymPrivateBroadcastEnabled: true })), {
    enabled: true,
    ...nothing
  })
  assert.deepEqual(
    parseNymRouting(settings({ nymPrivateBroadcastEnabled: true, nymRoutedGroups: EVERY_GROUP })),
    { enabled: true, routes: ALL_ROUTED, groups: ALL_GROUPS }
  )
  // A group takes its Zcash categories with it, so the Zcash Worker follows the same choice.
  assert.deepEqual(
    parseNymRouting(
      settings({
        nymPrivateBroadcastEnabled: true,
        nymRoutedGroups: EVERY_GROUP.filter(group => group !== 'broadcast')
      })
    ),
    {
      enabled: true,
      routes: BROADCAST_DIRECT,
      groups: { ...ALL_GROUPS, broadcast: false }
    }
  )
  // The activity group carries the Zcash transparent history with every other chain's.
  assert.deepEqual(
    parseNymRouting(
      settings({
        nymPrivateBroadcastEnabled: true,
        nymRoutedGroups: EVERY_GROUP.filter(group => group !== 'history')
      })
    ),
    { enabled: true, routes: ZCASH_HISTORY_DIRECT, groups: { ...ALL_GROUPS, history: false } }
  )
})

test('any per-chain activity choice an earlier build saved turns the one activity group on', async t => {
  for (const earlier of [
    'zcashHistory',
    'evmHistory',
    'bitcoinHistory',
    'solanaHistory',
    'nearHistory'
  ]) {
    assert.deepEqual(
      parseNymRouting(settings({ nymPrivateBroadcastEnabled: true, nymRoutedGroups: [earlier] })),
      {
        enabled: true,
        routes: { ...NOTHING_ROUTED, transparentHistory: true },
        groups: { ...NO_GROUPS, history: true }
      }
    )
  }
  // The next save keeps the choice under the one group's name.
  const stored = stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({
      nymPrivateBroadcastEnabled: true,
      nymRoutedGroups: ['evmHistory', 'nearHistory']
    })
  })
  await writeNymRouteGroup('estimate', true)
  assert.deepEqual(JSON.parse(stored.get(SETTINGS_KEY)).state.nymRoutedGroups, [
    'estimate',
    'history'
  ])
})

test('unreadable group settings leave the routing unknown instead of direct', async t => {
  for (const invalid of ['broadcast', [1], ['broadcast', 1], { broadcast: false }, null]) {
    assert.throws(() =>
      parseNymRouting(settings({ nymPrivateBroadcastEnabled: true, nymRoutedGroups: invalid }))
    )
  }
  stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({ nymPrivateBroadcastEnabled: true, nymRoutedGroups: 'broadcast' })
  })
  await assert.rejects(readNymRouting())

  // A name that is not a group routes nothing, so it never widens what leaves through Nym.
  assert.deepEqual(
    parseNymRouting(
      settings({ nymPrivateBroadcastEnabled: true, nymRoutedGroups: ['sendAndSwap', 'estimate'] })
    ),
    {
      enabled: true,
      routes: { ...NOTHING_ROUTED, feeQuote: true },
      groups: { ...NO_GROUPS, estimate: true }
    }
  )
})

test('a group choice is saved next to the other wallet settings', async t => {
  const stored = stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({ networkMode: 'testnet', nymPrivateBroadcastEnabled: true })
  })
  const historyRouted = {
    enabled: true,
    routes: { ...NOTHING_ROUTED, transparentHistory: true },
    groups: { ...NO_GROUPS, history: true }
  }
  assert.deepEqual(await writeNymRouteGroup('history', true), historyRouted)
  await writeNymRouteGroup('estimate', true)
  // Turning a group on twice does not list it twice; the list keeps the settings order.
  await writeNymRouteGroup('history', true)
  assert.deepEqual(JSON.parse(stored.get(SETTINGS_KEY)).state, {
    networkMode: 'testnet',
    nymPrivateBroadcastEnabled: true,
    nymRoutedGroups: ['estimate', 'history']
  })

  assert.deepEqual(await writeNymRouteGroup('estimate', false), historyRouted)
  // Turning the main switch off leaves the saved groups as they are.
  await writeNymPrivateBroadcastEnabled(false)
  assert.deepEqual(await readNymRouting(), { ...historyRouted, enabled: false })
  // Turning it on routes every group again, whatever was left on before.
  await writeNymPrivateBroadcastEnabled(true)
  assert.deepEqual(await readNymRouting(), {
    enabled: true,
    routes: ALL_ROUTED,
    groups: ALL_GROUPS
  })
})

test('the Nym preference is saved next to the other wallet settings', async t => {
  const stored = stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({ networkMode: 'testnet', zeroIndexerEnabled: false })
  })
  assert.equal(await readNymPrivateBroadcastEnabled(), false)

  await writeNymPrivateBroadcastEnabled(true)
  assert.equal(await readNymPrivateBroadcastEnabled(), true)
  // Turning Nym on saves every request group with it, in the same write.
  assert.deepEqual(JSON.parse(stored.get(SETTINGS_KEY)).state, {
    networkMode: 'testnet',
    zeroIndexerEnabled: false,
    nymPrivateBroadcastEnabled: true,
    nymRoutedGroups: EVERY_GROUP
  })

  await writeNymPrivateBroadcastEnabled(false)
  assert.equal(await readNymPrivateBroadcastEnabled(), false)
})

test('a popup settings write can neither drop nor set the Nym preference', async t => {
  const stored = stubExtensionStorage(t, {
    [SETTINGS_KEY]: settings({ networkMode: 'testnet', nymPrivateBroadcastEnabled: true })
  })
  const adapter = createChromeStorageAdapter('local')

  // The popup store does not carry the preference, so its snapshot omits it.
  await adapter.setItem(SETTINGS_KEY, settings({ networkMode: 'testnet', balancesHidden: true }))
  assert.equal(JSON.parse(stored.get(SETTINGS_KEY)).state.nymPrivateBroadcastEnabled, true)
  assert.equal(JSON.parse(stored.get(SETTINGS_KEY)).state.balancesHidden, true)

  await writeNymPrivateBroadcastEnabled(false)
  await adapter.setItem(
    SETTINGS_KEY,
    settings({ networkMode: 'testnet', nymPrivateBroadcastEnabled: true })
  )
  assert.equal(await readNymPrivateBroadcastEnabled(), false)

  // The same holds for the group choices.
  await writeNymRouteGroup('broadcast', true)
  await adapter.setItem(SETTINGS_KEY, settings({ networkMode: 'testnet', nymRoutedGroups: [] }))
  assert.deepEqual(JSON.parse(stored.get(SETTINGS_KEY)).state.nymRoutedGroups, ['broadcast'])

  // Before the background ever committed a choice, a page cannot introduce one either.
  stored.set(SETTINGS_KEY, settings({ networkMode: 'testnet' }))
  await adapter.setItem(
    SETTINGS_KEY,
    settings({
      networkMode: 'testnet',
      nymPrivateBroadcastEnabled: true,
      nymRoutedGroups: ['broadcast']
    })
  )
  assert.equal('nymPrivateBroadcastEnabled' in JSON.parse(stored.get(SETTINGS_KEY)).state, false)
  assert.equal('nymRoutedGroups' in JSON.parse(stored.get(SETTINGS_KEY)).state, false)
})

test('saving a Nym choice answers without waiting for the Worker to take the send timeout', async t => {
  stubExtensionStorage(t)
  // The Worker applies the timeout after the wallet's running operation, here a sync batch.
  const syncBatches = []
  const closed = []
  const opened = []
  const settings = createNymRoutingSettings({
    applySendTimeout: () => new Promise(resolve => syncBatches.push(resolve)),
    openTunnel: async () => {
      opened.push('opened')
      throw new Error('no offscreen document')
    },
    closeTunnel: async () => {
      closed.push('closed')
      throw new Error('no offscreen document')
    }
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))

  // Turning the main switch on turns every group on with it.
  assert.deepEqual(await settings.setEnabled(true), {
    enabled: true,
    routes: ALL_ROUTED,
    groups: ALL_GROUPS
  })
  await settle()
  assert.equal(syncBatches.length, 1)
  // Turning Nym on starts the tunnel; a failure to do so does not fail the save.
  assert.deepEqual(opened, ['opened'])
  assert.deepEqual(closed, [])

  // A group without the broadcast or its transaction lookup never involves the Worker.
  assert.equal((await settings.setGroup('history', false)).groups.history, false)
  assert.equal((await settings.setGroup('estimate', false)).routes.feeQuote, false)
  await settle()
  assert.equal(syncBatches.length, 1)

  // Saves that land while the Worker is busy are answered at once and share one later update.
  assert.equal((await settings.setGroup('broadcast', true)).routes.transactionLookup, true)
  const routing = await settings.setGroup('broadcast', false)
  assert.equal(routing.routes.broadcast, false)
  await settle()
  assert.equal(syncBatches.length, 1)
  syncBatches[0]()
  await settle()
  assert.equal(syncBatches.length, 2)
  syncBatches[1]()
  await settle()
  assert.equal(syncBatches.length, 2)

  // Turning Nym off drops the tunnel; a failure to do so does not fail the save.
  assert.equal((await settings.setEnabled(false)).enabled, false)
  await settle()
  assert.deepEqual(closed, ['closed'])
  assert.equal(syncBatches.length, 3)
  // Turning Nym off leaves the saved groups as they are.
  assert.deepEqual(await readNymRouting(), { ...routing, enabled: false })
})

test('Nym preference messages enforce their runtime contract and sender boundary', () => {
  const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
  const page = { id: extensionId, url: `chrome-extension://${extensionId}/index.html` }
  const offscreen = {
    id: extensionId,
    url: `chrome-extension://${extensionId}/src/offscreen/index.html`
  }
  const read = { type: 'GET_NYM_PRIVATE_BROADCAST_ENABLED' }
  const write = { type: 'SET_NYM_PRIVATE_BROADCAST_ENABLED', enabled: true }
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(read), read)
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(write), write)
  // The offscreen tunnel host asks before each broadcast; only pages may change the setting.
  assert.equal(isTrustedRuntimeMessageSender(read.type, page, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(read.type, offscreen, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(write.type, page, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(write.type, offscreen, extensionId), false)
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...write, enabled: 'true' }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ type: write.type }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...read, unexpected: true }))

  const group = { type: 'SET_NYM_ROUTE_GROUP', group: 'broadcast', enabled: false }
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(group), group)
  assert.equal(isTrustedRuntimeMessageSender(group.type, page, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(group.type, offscreen, extensionId), false)
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...group, group: 'everything' }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ ...group, enabled: 'false' }))
  assert.throws(() => parseTrustedExtensionRuntimeMessage({ type: group.type, enabled: true }))
})

test('the offscreen document accepts only a definite answer from the background', async t => {
  const originalChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = originalChrome
  })
  const answer = response => {
    globalThis.chrome = {
      runtime: {
        async sendMessage(message) {
          assert.deepEqual(message, { type: 'GET_NYM_PRIVATE_BROADCAST_ENABLED' })
          return response
        }
      }
    }
  }
  const routes = ZCASH_HISTORY_DIRECT
  const groups = { ...ALL_GROUPS, history: false }
  answer({ success: true, enabled: true, routes, groups })
  assert.deepEqual(await readNymRoutingFromBackground(), { enabled: true, routes, groups })
  const all = { routes: ALL_ROUTED, groups: ALL_GROUPS }
  answer({ success: true, enabled: false, ...all })
  assert.deepEqual(await readNymRoutingFromBackground(), { enabled: false, ...all })
  for (const invalid of [
    undefined,
    { success: false, error: 'Could not load privacy preference' },
    { success: true, ...all },
    { success: true, enabled: 'true', ...all },
    // A missing or incomplete set of categories or groups is not an answer either.
    { success: true, enabled: true },
    { success: true, enabled: true, routes: ALL_ROUTED },
    { success: true, enabled: true, routes: { broadcast: true }, groups: ALL_GROUPS },
    { success: true, enabled: true, routes: { ...ALL_ROUTED, broadcast: 0 }, groups: ALL_GROUPS },
    { success: true, enabled: true, routes: ALL_ROUTED, groups: { broadcast: true } }
  ]) {
    answer(invalid)
    await assert.rejects(readNymRoutingFromBackground())
  }
})

test('prewarm destinations from the background are validated before use', async t => {
  const originalChrome = globalThis.chrome
  t.after(() => {
    globalThis.chrome = originalChrome
  })
  const answer = response => {
    globalThis.chrome = {
      runtime: {
        async sendMessage(message) {
          assert.deepEqual(message, { type: 'GET_NYM_PREWARM_ORIGINS' })
          return response
        }
      }
    }
  }
  answer({ success: true, origins: ['https://node.example/path', 'http://plain.example'] })
  assert.deepEqual(await readNymPrewarmOriginsFromBackground(), ['https://node.example'])
  answer({ success: true, origins: [] })
  assert.deepEqual(await readNymPrewarmOriginsFromBackground(), [])
  for (const invalid of [undefined, { success: false }, { success: true, origins: 'https://a' }]) {
    answer(invalid)
    await assert.rejects(readNymPrewarmOriginsFromBackground())
  }

  const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
  const page = { id: extensionId, url: `chrome-extension://${extensionId}/index.html` }
  const offscreen = {
    id: extensionId,
    url: `chrome-extension://${extensionId}/src/offscreen/index.html`
  }
  const message = { type: 'GET_NYM_PREWARM_ORIGINS' }
  assert.deepEqual(parseTrustedExtensionRuntimeMessage(message), message)
  assert.equal(isTrustedRuntimeMessageSender(message.type, offscreen, extensionId), true)
  assert.equal(isTrustedRuntimeMessageSender(message.type, page, extensionId), false)
})

test('ZeroIndexer sends wait for the mixnet only while Nym routing is on', async t => {
  stubExtensionStorage(t)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async input => {
    if (String(input).includes('/v1/zero-indexer-endpoints')) {
      return Response.json(DEFAULT_ZERO_INDEXER_REGISTRY)
    }
    throw new Error('unexpected request')
  }
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  const direct = await getZeroIndexerBroadcastOptions('mainnet', true)
  assert.ok(direct.urls.length > 0)
  assert.equal(direct.sendTimeoutMs, undefined)

  // Turning Nym on routes every group, the broadcast among them.
  await writeNymPrivateBroadcastEnabled(true)
  const routed = await getZeroIndexerBroadcastOptions('mainnet', true)
  assert.deepEqual(routed.urls, direct.urls)
  assert.equal(routed.sendTimeoutMs, NYM_PRIVATE_BROADCAST.zeroIndexerSendTimeoutMs)

  // The longer wait covers the broadcast and its transaction lookup, which share one group.
  await writeNymRouteGroup('estimate', false)
  const withoutEstimate = await getZeroIndexerBroadcastOptions('mainnet', true)
  assert.equal(withoutEstimate.sendTimeoutMs, NYM_PRIVATE_BROADCAST.zeroIndexerSendTimeoutMs)
  await writeNymRouteGroup('broadcast', false)
  assert.equal((await getZeroIndexerBroadcastOptions('mainnet', true)).sendTimeoutMs, undefined)
  await writeNymRouteGroup('broadcast', true)
  assert.equal(
    (await getZeroIndexerBroadcastOptions('mainnet', true)).sendTimeoutMs,
    NYM_PRIVATE_BROADCAST.zeroIndexerSendTimeoutMs
  )
})
