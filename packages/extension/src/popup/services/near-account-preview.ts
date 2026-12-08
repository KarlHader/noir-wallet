import type { NearAccountCandidate } from '@/core/chains/near/near-account-selection'
import type { PrivateKeyAddressPreview } from '@/popup/services/private-key-preview'

const YOCTO_BALANCE = /^(0|[1-9][0-9]*)$/
const IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function candidateFromAccountId(accountId: string): NearAccountCandidate {
  return {
    accountId,
    kind: IMPLICIT_ACCOUNT_ID.test(accountId) ? 'implicit' : 'named',
    balanceRaw: ''
  }
}

function readCandidate(value: unknown): NearAccountCandidate | null {
  if (!isRecord(value)) return null
  const { accountId, kind, balanceRaw } = value
  if (typeof accountId !== 'string' || accountId.length === 0) return null
  if (kind !== 'named' && kind !== 'implicit') return null
  if (typeof balanceRaw !== 'string' || !YOCTO_BALANCE.test(balanceRaw)) return null
  return { accountId, kind, balanceRaw }
}

/**
 * Reads the candidate list attached to the existing software address preview.
 * A NEAR row without that list means discovery failed and the implicit address was kept.
 */
export function readSoftwareNearPreview(
  previews: readonly { readonly family: string; readonly candidates?: unknown }[]
):
  | { readonly ok: true; readonly candidates: readonly NearAccountCandidate[] }
  | { readonly ok: false } {
  const near = previews.find(preview => preview.family === 'near')
  if (!near || !Array.isArray(near.candidates) || near.candidates.length === 0) {
    return { ok: false }
  }
  const candidates: NearAccountCandidate[] = []
  const seen = new Set<string>()
  for (const item of near.candidates) {
    const candidate = readCandidate(item)
    if (!candidate || seen.has(candidate.accountId)) return { ok: false }
    seen.add(candidate.accountId)
    candidates.push(candidate)
  }
  return { ok: true, candidates }
}

/** Maps the existing private-key preview rows. That result has no balance field. */
export function candidatesFromPrivateKeyPreview(
  preview: PrivateKeyAddressPreview
): readonly NearAccountCandidate[] {
  const seen = new Set<string>()
  const candidates: NearAccountCandidate[] = []
  for (const address of preview.addresses) {
    if (address.addressScheme !== 'near' || seen.has(address.address)) continue
    seen.add(address.address)
    candidates.push(candidateFromAccountId(address.address))
  }
  return candidates
}

/** Wallet ids already returned by IMPORT_PRIVATE_KEY_WALLET. */
export function readPrivateKeyImportTarget(
  result: unknown
): { readonly walletId: string; readonly accountId: string } | null {
  if (!isRecord(result)) return null
  const { keyDomainId, accountId } = result
  if (typeof keyDomainId !== 'string' || keyDomainId.length === 0) return null
  if (typeof accountId !== 'string' || accountId.length === 0) return null
  return { walletId: keyDomainId, accountId }
}
