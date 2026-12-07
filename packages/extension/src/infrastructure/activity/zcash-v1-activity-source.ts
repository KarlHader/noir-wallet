import {
  parseActivityItem,
  type ActivityItem,
  type ActivityScope,
  type ActivitySegment
} from '@/core/activity'
import { createAssetId, parseAssetId, parseChainId } from '@/core/chains/registry'
import type { ChainId } from '@/core/chains/domain'
import {
  getBitcoinChainId,
  getZcashChainId
} from '@/core/chains/registry/product-chain-definitions'
import type {
  TransactionFailureCode,
  TransactionKind,
  TransactionLifecycleStatus
} from '@/core/transactions/domain'
import { getEvmNetworkConfig, getKnownEvmNetworkIdentities } from '@/config/networks'
import {
  NEAR_MAINNET_NATIVE_ASSET_ID,
  NEAR_MAINNET_WRAPPED_ASSET_ID
} from '@/core/chains/near/near-portfolio-assets'
import { resolveRheaSwapCanonicalAssetId } from '@/core/services/rhea-swap/rhea-swap-asset-identity'
import type { Transaction, TransactionType } from '@/types'
import Big from '@/lib/big'
import { getZcashIntentsOriginStatus } from '@/lib/cross-chain-transaction'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { normalizeTxHash } from '@/lib/tx-history-dedup'

const ZCASH_DECIMALS = 8
const RAW_AMOUNT_PATTERN = /^(?:0|[1-9][0-9]{0,77})$/
function decimalToRaw(value: string): string {
  if (
    typeof value === 'string' &&
    /^(?:0|[1-9][0-9]{0,77})(?:\.[0-9]{1,78})?[eE][+-]?[0-9]{1,2}$/.test(value)
  ) {
    const raw = new Big(value).times(`1e${ZCASH_DECIMALS}`).toFixed()
    if (!RAW_AMOUNT_PATTERN.test(raw)) throw new Error('Invalid Zcash V1 Activity amount')
    return raw
  }
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) {
    throw new Error('Invalid Zcash V1 Activity amount')
  }
  const fraction = value.split('.')[1] ?? ''
  if (fraction.length > ZCASH_DECIMALS) {
    throw new Error('Zcash V1 Activity amount exceeds ZEC precision')
  }
  const raw = parseDisplayUnitAmount(value, ZCASH_DECIMALS)
  if (raw.length > 78) throw new Error('Zcash V1 Activity amount exceeds the storage limit')
  return raw
}

function primaryAmountRaw(transaction: Transaction): string {
  const amount = decimalToRaw(transaction.amount)
  if (transaction.type !== 'shield' || !transaction.id.startsWith('wasm_')) return amount
  const total = (BigInt(amount) + BigInt(decimalToRaw(transaction.fee || '0'))).toString()
  if (!RAW_AMOUNT_PATTERN.test(total)) throw new Error('Invalid Zcash V1 Activity amount')
  return total
}

function mapKind(
  transaction: Transaction,
  sourceAssetId: string,
  destinationAssetId: string | null
): TransactionKind {
  const quote = transaction.quoteBinding
  return transaction.type === 'send' ||
    transaction.type === 'unshield' ||
    (transaction.type === 'swap' &&
      ((quote?.provider === 'rhea-cross-chain-dex' && quote.userAction === 'transfer') ||
        (quote?.recipientType === 'CONFIDENTIAL_INTENTS' &&
          (quote.userAction === 'transfer' ||
            (quote.userAction !== 'swap' && sourceAssetId === destinationAssetId)))))
    ? 'transfer'
    : transaction.type
}

function mapStatus(transaction: Transaction): TransactionLifecycleStatus {
  switch (transaction.status) {
    case 'success':
      return 'final'
    case 'failed':
      return 'failed'
    case 'confirming':
    case 'relay_confirmed':
      return 'confirming'
    case 'pending':
      return transaction.txHash ? 'broadcast' : 'created'
  }
}

function direction(type: TransactionType): 'incoming' | 'outgoing' | 'self' {
  if (type === 'receive' || type === 'withdraw' || type === 'claim') return 'incoming'
  if (type === 'shield' || type === 'unshield') return 'self'
  return 'outgoing'
}

function assetDomains(transaction: Transaction): readonly ('public' | 'shield')[] | undefined {
  if (transaction.type === 'shield') return Object.freeze(['public'] as const)
  if (transaction.type === 'unshield') return Object.freeze(['shield'] as const)
  if (transaction.fromType === 'transparent') return Object.freeze(['public'] as const)
  if (transaction.fromType === 'shielded') return Object.freeze(['shield'] as const)
  return undefined
}

export function mapZcashSelfTransferReceipt(
  transaction: Transaction,
  sourceItem: ActivityItem
): ActivityItem | undefined {
  if (transaction.type !== 'shield' && transaction.type !== 'unshield') return undefined
  const segment = sourceItem.segments[0]
  if (!segment?.evidence?.transactionHash || segment.status === 'failed') return undefined
  if (transaction.type === 'unshield' && segment.status !== 'final') return undefined

  const amount =
    transaction.type === 'shield' && transaction.id.startsWith('wasm_')
      ? transaction.amount
      : transaction.settledSelfTransferAmount
  const assetId = sourceItem.snapshot?.primaryAmount?.assetId
  if (!amount || !assetId) return undefined
  const amountRaw = decimalToRaw(amount)
  if (amountRaw === '0') return undefined

  const domain: 'shield' | 'public' = transaction.type === 'shield' ? 'shield' : 'public'
  return Object.freeze({
    ...sourceItem,
    id: `receive:${transaction.id}`,
    kind: 'receive',
    assetDomains: Object.freeze([domain]),
    snapshot: Object.freeze({
      schemaVersion: 1,
      direction: 'incoming',
      primaryAmount: Object.freeze({ assetId, amountRaw }),
      ...(sourceItem.snapshot?.recipient ? { recipient: sourceItem.snapshot.recipient } : {})
    }),
    segments: Object.freeze([Object.freeze({ ...segment, id: `receive:${segment.id}` })])
  })
}

function isCrossChain(type: TransactionType): type is 'swap' | 'supply' | 'withdraw' | 'claim' {
  return type === 'swap' || type === 'supply' || type === 'withdraw' || type === 'claim'
}

function crossChainFailure(transaction: Transaction): TransactionFailureCode | undefined {
  if (transaction.status !== 'failed') return undefined
  if (/refunded/i.test(transaction.memo ?? '')) return 'refunded'
  return transaction.depositAddress || transaction.txHash ? 'relay-failed' : 'unknown'
}

function externalChainId(chain: string, transaction: Transaction): ChainId | null {
  const normalized = chain
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  if (normalized === 'zec' || normalized === 'zcash' || normalized === 'zcashtestnet') {
    return parseChainId(getZcashChainId(transaction.network)).id
  }
  if (normalized === 'near' || normalized === 'nearmainnet') {
    return parseChainId('near:mainnet').id
  }
  if (normalized === 'ethereum' || normalized === 'eth' || normalized === 'sepolia') {
    return parseChainId(getEvmNetworkConfig(transaction.network).chainId).id
  }
  const evmNetwork = getKnownEvmNetworkIdentities(transaction.network).find(config =>
    [config.displayName, config.networkName, config.iconChain].some(
      candidate => candidate.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized
    )
  )
  if (evmNetwork) return parseChainId(evmNetwork.chainId).id
  if (normalized === 'bitcoin' || normalized === 'btc' || normalized === 'bitcointestnet') {
    return parseChainId(getBitcoinChainId(transaction.network)).id
  }
  return null
}

/**
 * A wrap.near quote pays native NEAR. Other quoted assets, including supply, keep
 * their chain token. On-chain wNEAR stays a separate holding.
 */
function resolveQuotedDestinationAssetId(
  transaction: Transaction
): ReturnType<typeof resolveRheaSwapCanonicalAssetId> {
  const protocolAssetId = transaction.quoteBinding?.destinationAsset
  if (!protocolAssetId) return null
  const canonical = resolveRheaSwapCanonicalAssetId(protocolAssetId, transaction.network)
  if (transaction.type === 'swap' && canonical === NEAR_MAINNET_WRAPPED_ASSET_ID) {
    return parseAssetId(NEAR_MAINNET_NATIVE_ASSET_ID).id
  }
  return canonical
}

function boundDestinationChainId(
  transaction: Transaction,
  destinationAssetId: ReturnType<typeof resolveRheaSwapCanonicalAssetId>
): ChainId | null {
  const assetChainId = destinationAssetId ? parseAssetId(destinationAssetId).chainId : null
  const boundChainId = transaction.quoteBinding?.destinationChain
    ? externalChainId(transaction.quoteBinding.destinationChain, transaction)
    : null
  // Unmapped NEAR protocol tokens can represent assets selected on an external chain.
  if (
    boundChainId &&
    assetChainId === parseChainId('near:mainnet').id &&
    transaction.quoteBinding?.destinationAsset?.startsWith('nep141:')
  ) {
    return boundChainId
  }
  return assetChainId ?? boundChainId
}

function originStatus(transaction: Transaction): TransactionLifecycleStatus {
  if (!transaction.txHash) return transaction.status === 'failed' ? 'failed' : 'created'
  if (transaction.status === 'success' || transaction.status === 'relay_confirmed') return 'final'
  return 'broadcast'
}

function relayStatus(transaction: Transaction): TransactionLifecycleStatus {
  switch (transaction.status) {
    case 'success':
    case 'relay_confirmed':
      return 'final'
    case 'failed':
      return 'failed'
    case 'confirming':
    case 'pending':
      return transaction.txHash ? 'confirming' : 'created'
  }
}

function destinationStatus(transaction: Transaction): TransactionLifecycleStatus {
  switch (transaction.status) {
    case 'success':
      return 'final'
    case 'relay_confirmed':
    case 'confirming':
      return 'confirming'
    case 'failed':
      return 'failed'
    case 'pending':
      return 'broadcast'
  }
}

function crossChainSegments(
  transaction: Transaction,
  zcashChainId: ChainId,
  relayReference: string | undefined,
  destinationReceipt?: Transaction
): readonly ActivitySegment[] {
  const failureCode = crossChainFailure(transaction)
  const outboundFromZcash = transaction.type === 'swap' || transaction.type === 'supply'
  const confidentialDestination =
    transaction.type === 'swap' &&
    transaction.quoteBinding?.recipientType === 'CONFIDENTIAL_INTENTS'
  const originChain =
    transaction.chainHashes
      ?.find(item => item.hash.toLowerCase() === transaction.txHash.toLowerCase())
      ?.chain.trim() ?? 'Near'
  const originChainId = outboundFromZcash
    ? zcashChainId
    : (externalChainId(originChain, transaction) ?? parseChainId('near:mainnet').id)
  const destinationAssetId = resolveQuotedDestinationAssetId(transaction)
  const settledDestinationAmount =
    transaction.status === 'success' &&
    destinationAssetId === createAssetId(zcashChainId, 'slip44', '133') &&
    transaction.destinationTxHash &&
    /^[0-9a-fA-F]{64}$/.test(transaction.destinationTxHash) &&
    destinationReceipt?.type === 'receive' &&
    destinationReceipt.network === transaction.network &&
    destinationReceipt.fromType === 'transparent' &&
    destinationReceipt.txHash.toLowerCase() === transaction.destinationTxHash.toLowerCase() &&
    (destinationReceipt.status === 'confirming' || destinationReceipt.status === 'success') &&
    (destinationReceipt.confirmations ?? 0) > 0 &&
    transaction.quoteBinding?.recipient === destinationReceipt.to
      ? Object.freeze({
          assetId: destinationAssetId,
          amountRaw: decimalToRaw(destinationReceipt.amount)
        })
      : undefined
  const segments: ActivitySegment[] = [
    Object.freeze({
      id: `${transaction.id}:origin`,
      role: 'origin' as const,
      target: Object.freeze({ kind: 'onchain' as const, chainId: originChainId }),
      status: outboundFromZcash
        ? getZcashIntentsOriginStatus(transaction)
        : originStatus(transaction),
      ...(transaction.txHash
        ? { evidence: Object.freeze({ transactionHash: transaction.txHash }) }
        : {}),
      ...(!transaction.txHash && failureCode ? { failureCode } : {})
    }),
    Object.freeze({
      id: `${transaction.id}:relay`,
      role: 'relay' as const,
      target: Object.freeze({ kind: 'relay' as const, provider: 'NEAR Intents' }),
      status: relayStatus(transaction),
      ...(relayReference ? { evidence: Object.freeze({ externalReference: relayReference }) } : {}),
      ...(failureCode ? { failureCode } : {})
    })
  ]

  const destinationHashes = new Map<
    string,
    { readonly hash: string; readonly chain: string; readonly chainId?: ChainId }
  >()
  for (const item of transaction.chainHashes ?? []) {
    if (confidentialDestination) continue
    if (item.hash.toLowerCase() === transaction.txHash.toLowerCase()) continue
    destinationHashes.set(item.hash.toLowerCase(), item)
  }
  if (
    !confidentialDestination &&
    transaction.destinationTxHash &&
    transaction.destinationTxHash.toLowerCase() !== transaction.txHash.toLowerCase() &&
    !destinationHashes.has(transaction.destinationTxHash.toLowerCase())
  ) {
    const destinationAssetId = resolveQuotedDestinationAssetId(transaction)
    const destinationChainId =
      transaction.type === 'withdraw' || transaction.type === 'claim'
        ? zcashChainId
        : boundDestinationChainId(transaction, destinationAssetId)
    destinationHashes.set(transaction.destinationTxHash.toLowerCase(), {
      hash: transaction.destinationTxHash,
      chain: transaction.quoteBinding?.destinationChain ?? 'Destination chain',
      ...(destinationChainId ? { chainId: destinationChainId } : {})
    })
  }

  let index = 0
  for (const item of destinationHashes.values()) {
    const chainId = item.chainId ?? externalChainId(item.chain, transaction)
    segments.push(
      Object.freeze({
        id: `${transaction.id}:destination:${index}`,
        role: 'destination' as const,
        target: chainId
          ? Object.freeze({ kind: 'onchain' as const, chainId })
          : Object.freeze({ kind: 'relay' as const, provider: item.chain || 'Destination chain' }),
        status: destinationStatus(transaction),
        evidence: Object.freeze({
          transactionHash: item.hash,
          ...(settledDestinationAmount &&
          chainId === zcashChainId &&
          item.hash.toLowerCase() === transaction.destinationTxHash?.toLowerCase()
            ? { settledAmount: settledDestinationAmount }
            : {}),
          ...(chainId === zcashChainId && transaction.confirmations !== undefined
            ? { confirmations: transaction.confirmations }
            : {}),
          ...(chainId === zcashChainId && transaction.requiredConfirmations !== undefined
            ? { requiredConfirmations: transaction.requiredConfirmations }
            : {})
        }),
        ...(transaction.status === 'failed' ? { failureCode: failureCode ?? 'relay-failed' } : {})
      })
    )
    index += 1
  }
  if (transaction.type === 'swap' && destinationHashes.size === 0) {
    const destinationAssetId = resolveQuotedDestinationAssetId(transaction)
    const destinationChainId = boundDestinationChainId(transaction, destinationAssetId)
    if (destinationChainId || confidentialDestination) {
      segments.push(
        Object.freeze({
          id: `${transaction.id}:destination:0`,
          role: 'destination' as const,
          target: confidentialDestination
            ? Object.freeze({
                kind: 'protocol' as const,
                provider: 'NEAR Confidential',
                account: transaction.quoteBinding!.recipient!
              })
            : Object.freeze({ kind: 'onchain' as const, chainId: destinationChainId! }),
          status: transaction.status === 'success' ? ('final' as const) : ('created' as const)
        })
      )
    }
  }
  return Object.freeze(segments)
}

export function mapZcashV1TransactionToActivityItem(
  transaction: Transaction,
  scope: ActivityScope,
  destinationReceipt?: Transaction
): ActivityItem {
  const chainId = parseChainId(getZcashChainId(transaction.network)).id
  const assetId = createAssetId(chainId, 'slip44', '133')
  const status = mapStatus(transaction)
  const transactionHash = transaction.destinationTxHash || transaction.txHash
  const crossChain = isCrossChain(transaction.type)
  const failureCode = crossChain
    ? crossChainFailure(transaction)
    : transaction.status === 'failed'
      ? transaction.failureReason === 'expired'
        ? 'expired'
        : 'unknown'
      : undefined
  const relayReference = transaction.depositAddress || transaction.quoteBinding?.depositAddress
  const counterAssetId = resolveQuotedDestinationAssetId(transaction)
  const counterAmount =
    counterAssetId &&
    transaction.quoteBinding?.expectedAmountOut &&
    RAW_AMOUNT_PATTERN.test(transaction.quoteBinding.expectedAmountOut)
      ? Object.freeze({
          assetId: counterAssetId,
          amountRaw: transaction.quoteBinding.expectedAmountOut
        })
      : undefined
  const finalRecipientChainId = boundDestinationChainId(transaction, counterAssetId)
  const finalRecipient =
    transaction.type === 'swap' &&
    transaction.quoteBinding?.recipientType !== 'CONFIDENTIAL_INTENTS' &&
    transaction.quoteBinding?.recipient &&
    finalRecipientChainId
      ? Object.freeze({
          chainId: finalRecipientChainId,
          address: transaction.quoteBinding.recipient
        })
      : undefined
  const segments = crossChain
    ? crossChainSegments(transaction, chainId, relayReference, destinationReceipt)
    : Object.freeze([
        Object.freeze({
          id: `${transaction.id}:zcash`,
          role: 'origin' as const,
          target: Object.freeze({ kind: 'onchain' as const, chainId }),
          status,
          ...(transactionHash
            ? {
                evidence: Object.freeze({
                  transactionHash,
                  ...(transaction.confirmations === undefined
                    ? {}
                    : { confirmations: transaction.confirmations }),
                  ...(transaction.requiredConfirmations === undefined
                    ? {}
                    : { requiredConfirmations: transaction.requiredConfirmations })
                })
              }
            : {}),
          ...(failureCode ? { failureCode } : {})
        })
      ])
  const domains = assetDomains(transaction)
  return Object.freeze({
    id: transaction.id,
    source: 'zcash-v1',
    ...(domains ? { assetDomains: domains } : {}),
    scope: Object.freeze({
      keyDomainId: scope.keyDomainId,
      accountId: scope.accountId
    }),
    kind: mapKind(transaction, assetId, counterAssetId),
    status,
    snapshot: Object.freeze({
      schemaVersion: 1,
      direction: direction(transaction.type),
      primaryAmount: Object.freeze({
        assetId,
        amountRaw: primaryAmountRaw(transaction)
      }),
      ...(counterAmount ? { counterAmount } : {}),
      ...(transaction.from && !(transaction.type === 'send' && transaction.fromType === 'shielded')
        ? {
            sender: Object.freeze({
              chainId,
              address: transaction.from
            })
          }
        : {}),
      ...(finalRecipient
        ? { recipient: finalRecipient }
        : !crossChain && transaction.to
          ? {
              recipient: Object.freeze({
                chainId,
                address: transaction.to
              })
            }
          : {})
    }),
    segments,
    completeness: crossChain && !relayReference ? 'partial' : 'complete',
    createdAt: transaction.timestamp,
    updatedAt: transaction.timestamp,
    ...(failureCode ? { failureCode } : {})
  })
}

export function projectZcashV1Activity(
  transactions: readonly Transaction[],
  scope: ActivityScope
): { items: ActivityItem[]; skippedRecordCount: number } {
  const projected: { transaction: Transaction; item: ActivityItem }[] = []
  const destinationReceipts = new Map<string, Transaction[]>()
  let skippedRecordCount = 0
  for (const transaction of transactions) {
    try {
      const item = parseActivityItem(mapZcashV1TransactionToActivityItem(transaction, scope), scope)
      const hash = normalizeTxHash(transaction.txHash)
      if (transaction.type === 'receive' && hash) {
        const receipts = destinationReceipts.get(hash)
        if (receipts) receipts.push(transaction)
        else destinationReceipts.set(hash, [transaction])
      }
      projected.push({ transaction, item })
    } catch {
      skippedRecordCount += 1
    }
  }

  const items = projected.flatMap(({ transaction, item }) => {
    try {
      const matchingReceipts = destinationReceipts
        .get(normalizeTxHash(transaction.destinationTxHash))
        ?.filter(
          receipt =>
            receipt.network === transaction.network &&
            receipt.fromType === 'transparent' &&
            receipt.to === transaction.quoteBinding?.recipient &&
            (receipt.confirmations ?? 0) > 0
        )
      if (matchingReceipts?.length === 1) {
        item = parseActivityItem(
          mapZcashV1TransactionToActivityItem(transaction, scope, matchingReceipts[0]),
          scope
        )
      }
      const receipt = mapZcashSelfTransferReceipt(transaction, item)
      if (!receipt) return [item]
      const destinationPool = transaction.type === 'unshield' ? 'transparent' : 'shielded'
      const observedReceipt = destinationReceipts
        .get(normalizeTxHash(transaction.txHash))
        ?.some(
          observation =>
            observation.network === transaction.network &&
            observation.fromType === destinationPool &&
            decimalToRaw(observation.amount) === receipt.snapshot?.primaryAmount?.amountRaw
        )
      return observedReceipt ? [item] : [item, parseActivityItem(receipt, scope)]
    } catch {
      return [item]
    }
  })
  return { items, skippedRecordCount }
}
