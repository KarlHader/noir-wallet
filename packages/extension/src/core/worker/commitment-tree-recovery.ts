import { ZcashSyncRequiredError } from '../zcash/transfer-result'

export function isIncompleteCommitmentTreeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('CommitmentTree(Query(TreeIncomplete')
}

const MAX_TRANSFER_CATCH_UP_BLOCKS = 500

function isScanSensitiveProposalError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (
    /^Failed to propose transfer\.[\s\S]*\bInsufficientFunds\s*\{/.test(error.message) ||
    error.message === 'Wallet must be synced to an ordinary anchor for custom expiry'
  )
}

export async function runWithCommitmentTreeRecovery<T>({
  refresh,
  recover,
  pendingScanBlocks,
  operation
}: {
  refresh: () => Promise<void>
  recover: (minimumBlocks?: number) => Promise<void>
  pendingScanBlocks: () => Promise<number>
  operation: () => Promise<T>
}): Promise<T> {
  await refresh()

  try {
    return await operation()
  } catch (error) {
    if (isScanSensitiveProposalError(error)) {
      const pending = await pendingScanBlocks()
      if (pending === 0) throw error
      if (pending > MAX_TRANSFER_CATCH_UP_BLOCKS) throw new ZcashSyncRequiredError()
      await recover(pending)
    } else if (
      isIncompleteCommitmentTreeError(error) ||
      (error instanceof Error && error.name === 'TransparentHistoryIncomplete')
    ) {
      await recover()
    } else {
      throw error
    }
  }

  try {
    return await operation()
  } catch (error) {
    if (isScanSensitiveProposalError(error) && (await pendingScanBlocks()) > 0) {
      throw new ZcashSyncRequiredError()
    }
    throw error
  }
}
