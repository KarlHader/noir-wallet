import { ZNS } from 'zcashname-sdk'
import type { Network } from '@/types'

const ZNS_ENDPOINTS: Record<Network, string> = {
  mainnet: 'https://main.zcashnames.com',
  testnet: 'https://light.zcash.me/zns-testnet'
}

let instance: ZNS | null = null
let activeNetwork: Network | null = null

export function getZnsClient(network: Network): ZNS {
  if (!instance || activeNetwork !== network) {
    instance = new ZNS({ url: ZNS_ENDPOINTS[network] })
    activeNetwork = network
  }
  return instance
}
