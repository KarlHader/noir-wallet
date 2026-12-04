import type { CombinedEvmSwapInput, CombinedEvmSwapProgress } from '@/background/combined-evm-swap'
import type { TransactionGraph } from '@/core/transactions/domain'
import type {
  SwapApprovalContinuation,
  SwapApprovalContinuationInput,
  SwapApprovalContinuationResult
} from '@/background/swap-approval-continuation'

type LedgerSwapApprovalState =
  | { readonly kind: 'submitted'; readonly graph: TransactionGraph }
  | { readonly kind: 'waiting' | 'failed' | 'signer-ended' }

function observeLedgerSwapApproval(graph: TransactionGraph | null): LedgerSwapApprovalState {
  switch (graph?.root.status) {
    case 'signed':
    case 'broadcast':
    case 'confirming':
    case 'final':
      return { kind: 'submitted', graph }
    case 'failed':
      return { kind: 'failed' }
    default:
      return { kind: 'waiting' }
  }
}

export async function reconcileLedgerSwapApproval({
  signerEnded,
  signal,
  readGraph,
  rejectTransfer,
  hasUnsignedRequest
}: {
  readonly signerEnded: () => boolean
  readonly signal: AbortSignal
  readonly readGraph: () => Promise<TransactionGraph | null>
  readonly rejectTransfer: () => Promise<TransactionGraph>
  readonly hasUnsignedRequest: () => Promise<boolean>
}): Promise<LedgerSwapApprovalState> {
  signal.throwIfAborted()
  const observed = observeLedgerSwapApproval(await readGraph())
  signal.throwIfAborted()
  if (!signerEnded() || observed.kind !== 'waiting') return observed

  try {
    return observeLedgerSwapApproval(await rejectTransfer())
  } catch {
    signal.throwIfAborted()
    const latest = observeLedgerSwapApproval(await readGraph())
    signal.throwIfAborted()
    if (latest.kind !== 'waiting') return latest
    if (await hasUnsignedRequest()) return latest

    signal.throwIfAborted()
    const settled = observeLedgerSwapApproval(await readGraph())
    return settled.kind === 'waiting' ? { kind: 'signer-ended' } : settled
  }
}

async function request<T>(type: string, fields: Record<string, unknown>): Promise<T> {
  const response = await chrome.runtime.sendMessage({ type, ...fields })
  if (!response || typeof response !== 'object') throw new Error('Swap continuation is unavailable')
  if (typeof response.error === 'string') throw new Error(response.error)
  return response.result as T
}

export const swapApprovalContinuationClient = {
  startCombined: (input: CombinedEvmSwapInput) =>
    request<CombinedEvmSwapProgress>('START_COMBINED_EVM_SWAP', { input }),
  getCombined: (transactionId: string) =>
    request<CombinedEvmSwapProgress | null>('GET_COMBINED_EVM_SWAP', { transactionId }),
  save: (input: SwapApprovalContinuationInput) =>
    request<SwapApprovalContinuation>('SAVE_SWAP_APPROVAL_CONTINUATION', { input }),
  get: (transactionId: string) =>
    request<SwapApprovalContinuation | null>('GET_SWAP_APPROVAL_CONTINUATION', { transactionId }),
  continue: (transactionId: string) =>
    request<SwapApprovalContinuationResult>('CONTINUE_SWAP_AFTER_APPROVAL', { transactionId }),
  clear: (transactionId: string) =>
    request<void>('CLEAR_SWAP_APPROVAL_CONTINUATION', { transactionId })
}
