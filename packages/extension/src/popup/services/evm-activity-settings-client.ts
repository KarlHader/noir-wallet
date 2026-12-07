import type { Network } from '@/types'

export async function clearEvmActivity(target: {
  readonly networkMode: Network
  readonly chainId: string
  readonly walletId: string
  readonly accountId: string
}): Promise<number> {
  const response = await chrome.runtime.sendMessage({ type: 'CLEAR_EVM_ACTIVITY', ...target })
  const count = response?.result
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error(
      typeof response?.error === 'string'
        ? response.error
        : 'Check the account and network and try again.'
    )
  }
  return count
}
