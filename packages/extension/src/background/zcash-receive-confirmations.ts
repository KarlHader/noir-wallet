import { buildAccountKey } from '@/core/wallet/account-scope'
import {
  fetchTransparentReceiveTransactions,
  readExternalReceiveConfirmations
} from '@/core/wallet/transparent-history'
import { DedupPromise } from '@/lib/async-utils'
import { loadTransactions } from '@/lib/indexed-db'
import { zcashNodeRpcTimeoutMs } from '@/lib/zcash-node-rpc'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { getNetworkConfig } from '@/lib/runtime-network'
import type { AccountData, Network, Transaction } from '@/types/wallet'

const RECEIVE_BATCH_MS = 8_000
const refreshes = new Map<string, DedupPromise<Transaction[]>>()
type TransparentDiscovery = { baseUrl: string; txids: Set<string>; task: Promise<boolean> }
const discoveries = new Map<string, TransparentDiscovery>()

export function readZcashTransparentDiscoveries(
  network: Network,
  walletId: string,
  accountId: string
): string[] {
  const active = discoveries.get(buildAccountKey(network, walletId, accountId))
  return active && active.baseUrl === getNetworkConfig(network).nodeRpcUrl ? [...active.txids] : []
}

export async function discoverZcashTransparentReceipts(
  network: Network,
  walletId: string,
  account: AccountData
): Promise<boolean> {
  const baseUrl = getNetworkConfig(network).nodeRpcUrl
  if (!baseUrl || !account.addresses.transparent) return false
  const accountKey = buildAccountKey(network, walletId, account.id)
  const existing = discoveries.get(accountKey)
  if (existing?.baseUrl === baseUrl) return existing.task
  const txids = new Set<string>()
  const isActive = () =>
    discoveries.get(accountKey) === active && getNetworkConfig(network).nodeRpcUrl === baseUrl
  const notify = () => {
    void chrome.runtime.sendMessage({ type: 'TRANSACTION_UPDATED', accountKey }).catch(() => {})
  }
  const write = async (receipts: Transaction[]) => {
    if (!isActive() || receipts.length === 0) return false
    const { changed } = await writeLocalActivity(
      'legacy-zcash',
      accountKey,
      {
        kind: 'history',
        receipts
      },
      { isActive }
    )
    return changed
  }
  const discover = async () => {
    const current = await loadTransactions(accountKey)
    const published = new Map<string, Transaction>()
    const known = new Set(current.map(transaction => transaction.txHash.toLowerCase()))
    const sent = new Set(
      current
        .filter(transaction => transaction.type !== 'receive' && transaction.txHash)
        .map(transaction => transaction.txHash.toLowerCase())
    )
    const incoming = await fetchTransparentReceiveTransactions(account, network, {
      baseUrl,
      cacheKey: accountKey,
      walletCreatedTxids: sent,
      onProgress: async progress => {
        if (!isActive()) return
        if (progress.kind === 'discovered') {
          for (const hash of progress.txids) {
            const txid = hash.toLowerCase()
            if (/^[a-f0-9]{64}$/.test(txid) && !known.has(txid)) txids.add(txid)
          }
          if (txids.size > 0) notify()
        } else {
          const txid = progress.txid.toLowerCase()
          if (!txids.has(txid)) return
          if (progress.receipt) {
            await write([progress.receipt])
            published.set(progress.receipt.id, progress.receipt)
          }
          if (isActive() && txids.delete(txid)) notify()
        }
      }
    })
    if (await write(incoming.filter(receipt => published.get(receipt.id) !== receipt))) notify()
    return isActive()
  }
  const active: TransparentDiscovery = {
    baseUrl,
    txids,
    task: discover().finally(() => {
      if (discoveries.get(accountKey) !== active) return
      discoveries.delete(accountKey)
      if (txids.size > 0) notify()
    })
  }
  discoveries.set(accountKey, active)
  return active.task
}

export async function refreshZcashReceiveConfirmations(
  network: Network,
  walletId: string,
  accountId: string
): Promise<Transaction[]> {
  const accountKey = buildAccountKey(network, walletId, accountId)
  let refresh = refreshes.get(accountKey)
  if (!refresh) {
    refresh = new DedupPromise()
    refreshes.set(accountKey, refresh)
  }

  try {
    return await refresh.run(async () => {
      const baseUrl = getNetworkConfig(network).nodeRpcUrl
      const transactions = await loadTransactions(accountKey)
      if (!baseUrl) return transactions

      // Bound the whole batch, including the time spent waiting for an RPC slot.
      const observed = await readExternalReceiveConfirmations(
        transactions,
        baseUrl,
        AbortSignal.timeout(await zcashNodeRpcTimeoutMs('transparentHistory', RECEIVE_BATCH_MS))
      )
      if (observed.size === 0) return loadTransactions(accountKey)
      const { changed, transactions: updated } = await writeLocalActivity(
        'legacy-zcash',
        accountKey,
        {
          kind: 'receive-confirmations',
          observed
        }
      )
      if (changed) {
        void chrome.runtime.sendMessage({ type: 'TRANSACTION_UPDATED', accountKey }).catch(() => {})
      }
      return updated
    })
  } finally {
    if (!refresh.isPending && refreshes.get(accountKey) === refresh) refreshes.delete(accountKey)
  }
}
