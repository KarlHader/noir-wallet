export type NearAccountRelayerNetwork = 'mainnet' | 'testnet'

const MAINNET_RELAYER_ORIGIN = 'https://near-relayer.zknoir.com'
const TESTNET_RELAYER_ORIGIN = 'https://near-relayer-testnet.zknoir.com'
const DEVELOPMENT_TESTNET_RELAYER_ORIGIN = 'http://localhost:8789'

function assertNetwork(network: NearAccountRelayerNetwork): void {
  if (network !== 'mainnet' && network !== 'testnet') {
    throw new Error('NEAR relayer network is invalid')
  }
}

/**
 * Origin for the named-account relayer.
 * Pass `channel` in tests. Mainnet always uses the hosted origin.
 * Testnet uses localhost only when the channel is `development`.
 */
export function nearAccountRelayerOrigin(
  network: NearAccountRelayerNetwork,
  channel: string
): string {
  assertNetwork(network)
  if (network === 'mainnet') return MAINNET_RELAYER_ORIGIN
  if (channel === 'development') return DEVELOPMENT_TESTNET_RELAYER_ORIGIN
  return TESTNET_RELAYER_ORIGIN
}

/** Relayer origin for the extension build. The channel is the existing compile-time constant. */
export function getNearAccountRelayerOrigin(network: NearAccountRelayerNetwork): string {
  return nearAccountRelayerOrigin(network, __BUILD_CHANNEL__)
}
