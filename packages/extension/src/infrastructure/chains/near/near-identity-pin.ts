import { parseNearAccountId } from '@/core/chains/near'

export interface NearIdentityPin {
  readonly address: string
  readonly implicitAddress: string
  readonly accountIds: readonly string[]
}

/**
 * Returns the NEAR identity for a derived implicit account.
 * When `boundAccountId` is omitted, the implicit account remains the identity.
 * When it is set, that id is the identity and is stored beside the implicit account.
 */
export function pinNearIdentity(
  implicitAccount: { readonly address: string },
  boundAccountId?: string
): NearIdentityPin {
  const implicitAddress = parseNearAccountId(implicitAccount.address, 'NEAR implicit account')
  if (boundAccountId === undefined) {
    return Object.freeze({
      address: implicitAddress,
      implicitAddress,
      accountIds: Object.freeze([implicitAddress])
    })
  }
  const boundAddress = parseNearAccountId(boundAccountId, 'Bound NEAR account ID')
  return Object.freeze({
    address: boundAddress,
    implicitAddress,
    accountIds: Object.freeze(
      boundAddress === implicitAddress ? [implicitAddress] : [boundAddress, implicitAddress]
    )
  })
}
