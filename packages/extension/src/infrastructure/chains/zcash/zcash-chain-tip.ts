import { RPC_PROBE_TIMEOUT_MS } from '@/config/rpc-endpoints'
import { fetchLatestBlockHeight } from '@/infrastructure/chains/rpc-registry-client'
import { attestZcashLightwalletdEndpoint } from './zcash-network-attestation'
import type { Network } from '@/types'

export async function fetchZcashChainTip(
  network: Network,
  config: { rpcUrl: string; lightwalletdFallbackUrls?: readonly string[] },
  signal?: AbortSignal
): Promise<number> {
  let lastError: unknown
  for (const rpcUrl of [config.rpcUrl, ...(config.lightwalletdFallbackUrls ?? [])]) {
    signal?.throwIfAborted()
    try {
      if (rpcUrl !== config.rpcUrl) {
        await attestZcashLightwalletdEndpoint({
          network,
          baseUrl: rpcUrl,
          signal,
          timeoutMs: RPC_PROBE_TIMEOUT_MS
        })
      }
      return await fetchLatestBlockHeight(rpcUrl, undefined, RPC_PROBE_TIMEOUT_MS, signal)
    } catch (error) {
      signal?.throwIfAborted()
      lastError = error
    }
  }
  throw lastError
}
