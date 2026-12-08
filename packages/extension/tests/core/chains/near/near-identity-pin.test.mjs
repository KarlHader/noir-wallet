import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pinNearIdentity } from '../../../../src/infrastructure/chains/near/near-identity-pin.ts'

const implicitAccountId = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'

test('pinNearIdentity keeps the implicit account unless a bound account id is supplied', () => {
  const implicit = {
    address: implicitAccountId,
    primaryAccountId: 'rich.near'
  }
  assert.deepEqual(pinNearIdentity(implicit), {
    address: implicitAccountId,
    implicitAddress: implicitAccountId,
    accountIds: [implicitAccountId]
  })
  assert.deepEqual(pinNearIdentity(implicit, implicitAccountId), {
    address: implicitAccountId,
    implicitAddress: implicitAccountId,
    accountIds: [implicitAccountId]
  })
  assert.deepEqual(pinNearIdentity(implicit, 'alice.near'), {
    address: 'alice.near',
    implicitAddress: implicitAccountId,
    accountIds: ['alice.near', implicitAccountId]
  })
  assert.throws(
    () => pinNearIdentity(implicit, 'Alice.near'),
    /Bound NEAR account ID must be a canonical NEAR account ID/
  )
})
