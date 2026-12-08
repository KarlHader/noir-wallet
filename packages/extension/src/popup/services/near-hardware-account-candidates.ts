import { setActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { NearAccountCandidate } from '@/core/chains/near/near-account-selection'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { createConfiguredNearRpcClient, discoverNearAccounts } from '@/infrastructure/chains/near'
import type { Network } from '@/types'
import { chainEndpointSettingsClient } from './chain-endpoint-settings-client'

export interface NearHardwareAccountCandidates {
  readonly networkName: string
  readonly primaryAccountId: string
  readonly implicitAccountId: string
  readonly primaryExists: boolean
  readonly accounts: readonly NearAccountCandidate[]
}

/** Named and implicit accounts for one hardware public key, with the primary balance. */
export async function loadNearHardwareAccountCandidates(
  network: Network,
  publicKey: string,
  signal?: AbortSignal
): Promise<NearHardwareAccountCandidates> {
  signal?.throwIfAborted()
  const settings = setActiveChainEndpointSettings(await chainEndpointSettingsClient.read())
  signal?.throwIfAborted()
  const config = resolveNearRuntimeNetworkConfig(network, settings)
  const rpc = createConfiguredNearRpcClient(config)
  await rpc.assertExpectedChain(signal)
  const discovered = await discoverNearAccounts({
    network,
    publicKey,
    rpc,
    signal
  })
  const snapshots = await Promise.all(
    discovered.accountIds.map(async accountId => {
      try {
        return await rpc.getAccount(accountId, signal)
      } catch (error) {
        signal?.throwIfAborted()
        if (accountId === discovered.primaryAccountId) throw error
        return null
      }
    })
  )
  signal?.throwIfAborted()
  const primarySnapshot =
    snapshots[discovered.accountIds.indexOf(discovered.primaryAccountId)] ?? null
  return Object.freeze({
    networkName: config.displayName,
    primaryAccountId: discovered.primaryAccountId,
    implicitAccountId: discovered.implicitAccountId,
    primaryExists: primarySnapshot !== null,
    accounts: Object.freeze(
      discovered.accountIds.map((accountId, index) =>
        Object.freeze({
          accountId,
          kind:
            accountId === discovered.implicitAccountId ? ('implicit' as const) : ('named' as const),
          balanceRaw: snapshots[index]?.amountRaw ?? '0'
        })
      )
    )
  })
}
