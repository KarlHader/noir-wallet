export const CHECK_NAMES = [
  'GetLatestBlock',
  'GetBlockRange',
  'GetBlock',
  'GetTreeState',
  'GetTransaction',
  'GetTaddressTxids',
  'GetAddressUtxosStream',
  'GetSubtreeRoots'
] as const

export type CheckName = (typeof CHECK_NAMES)[number]
export type ProbeOutcome = 'success' | 'failure' | 'skipped'
export const SUBTREE_POOLS = ['sapling', 'orchard', 'ironwood'] as const
export type SubtreePool = (typeof SUBTREE_POOLS)[number]

export interface ProbeAttempt {
  outcome: Exclude<ProbeOutcome, 'skipped'>
  elapsedMs: number
  error?: string
}

export interface RpcTarget {
  chainId: string
  chain: string
  network: string
  probe: 'zcash-lightwalletd-grpc-web'
  id: string
  label: string
  url: string
}

export interface ProbeResult {
  chainId: string
  chain: string
  network: string
  targetId: string
  targetLabel: string
  check: CheckName
  pool?: SubtreePool
  fullHistory?: boolean
  outcome: ProbeOutcome
  attempts: number
  attemptDetails?: ProbeAttempt[]
  elapsedMs: number
  error?: string
  observedHeight?: number
  rootCount?: number
}

export function resultKey(
  result: Pick<ProbeResult, 'chainId' | 'targetId' | 'check' | 'pool' | 'fullHistory'>
): string {
  const key = `${result.chainId}:${result.targetId}:${result.check}`
  const poolKey = result.pool && result.pool !== 'ironwood' ? `${key}:${result.pool}` : key
  return result.fullHistory ? `${poolKey}:history` : poolKey
}
