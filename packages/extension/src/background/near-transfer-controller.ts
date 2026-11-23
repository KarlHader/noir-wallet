import { parseNearAccountId } from '@/core/chains/near'
import type {
  NearTransferOrchestrator,
  PreparedNearTransferApproval
} from '@/infrastructure/chains/near'
import {
  BackgroundNativeTransferController,
  projectNativeTransferReview,
  type ActiveNativeTransferContext,
  type BackgroundNativeTransferReview,
  type NativeTransferControllerOptions
} from './native-transfer-controller'

export interface ActiveNearTransferContext extends ActiveNativeTransferContext {
  readonly publicKey: string
}

type PrepareInput = Parameters<NearTransferOrchestrator['prepare']>[0]

export type BackgroundNearTransferControllerOptions = NativeTransferControllerOptions<
  ActiveNearTransferContext,
  PrepareInput,
  PreparedNearTransferApproval
>

export interface BackgroundNearTransferReview extends BackgroundNativeTransferReview {
  readonly debit: PreparedNearTransferApproval['debit']
}

export interface BackgroundNearTransferReview {
  readonly graph: TransactionGraph
  readonly debit: {
    readonly maximumFeeRaw: string
    readonly storageReserveRaw: string
    readonly wrapAmountRaw?: string
    readonly storageFeeRaw?: string
  }
  readonly review: {
    readonly chainId: ChainId
    readonly operation: 'transaction'
    readonly summary: SigningSummary
    readonly payloadFingerprint: {
      readonly algorithm: 'sha256'
      readonly digestHex: string
    }
    readonly expiresAt: number
  }
}

type NearTransferIntent =
  | Readonly<{
      readonly assetId: string
      readonly recipient: string
      readonly amountRaw: string
    }>
  | Readonly<{
      readonly kind: 'intents-deposit'
      readonly assetId: string
      readonly recipient: string
      readonly amountRaw: string
      readonly memo: string
    }>

const MAXIMUM_U128 = 340_282_366_920_938_463_463_374_607_431_768_211_455n

function parseIntent(value: unknown): NearTransferIntent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid NEAR transfer intent')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('Invalid NEAR transfer intent')
  }
  const record = value as Record<string, unknown>
  const intentsDeposit = record.kind === 'intents-deposit'
  const keys = intentsDeposit
    ? ['kind', 'assetId', 'recipient', 'amountRaw', 'memo']
    : ['assetId', 'recipient', 'amountRaw']
  if (
    (record.kind !== undefined && record.kind !== 'intents-deposit') ||
    Object.keys(record).length !== keys.length ||
    !keys.every(key => Object.prototype.hasOwnProperty.call(record, key)) ||
    typeof record.assetId !== 'string' ||
    typeof record.recipient !== 'string' ||
    typeof record.amountRaw !== 'string' ||
    !/^[1-9][0-9]*$/.test(record.amountRaw) ||
    BigInt(record.amountRaw) > MAXIMUM_U128 ||
    (intentsDeposit &&
      (typeof record.memo !== 'string' ||
        record.memo.length === 0 ||
        record.memo.length > 2048 ||
        !record.assetId.endsWith('/nep141:wrap.near')))
  ) {
    throw new Error('Invalid NEAR transfer intent')
  }
  const recipient = parseNearAccountId(record.recipient)
  if (!intentsDeposit) {
    return Object.freeze({
      assetId: record.assetId,
      recipient,
      amountRaw: record.amountRaw
    })
  }
  return Object.freeze({
    kind: 'intents-deposit' as const,
    assetId: record.assetId,
    recipient,
    amountRaw: record.amountRaw,
    memo: record.memo as string
  })
}

function toBackgroundReview(value: PreparedNearTransferApproval): BackgroundNearTransferReview {
  return Object.freeze({
    graph: value.graph,
    debit: value.debit,
    review: Object.freeze({
      chainId: value.signing.chainId,
      operation: 'transaction' as const,
      summary: value.signing.summary,
      payloadFingerprint: value.signing.payloadFingerprint,
      expiresAt: value.signing.expiresAt
    })
  })
}

export class BackgroundNearTransferController {
  constructor(private readonly options: BackgroundNearTransferControllerOptions) {}

  async prepare(
    intentValue: unknown,
    nearIntentsBindingValue?: unknown
  ): Promise<BackgroundNearTransferReview> {
    const intent = parseIntent(intentValue)
    const nearIntentsBinding =
      nearIntentsBindingValue === undefined
        ? undefined
        : parseNearIntentsTransactionBinding(nearIntentsBindingValue)
    return accountContextTransition.runActiveOperation(async () => {
      const context = await this.requireActiveContext()
      if (!intent.assetId.startsWith(`${context.chainAccount.scope.chainId}/`)) {
        throw new Error('NEAR transfer asset does not match the active network')
      }
      const base = {
        chainAccount: context.chainAccount,
        accountIndex: context.accountIndex,
        publicKey: context.publicKey,
        receiverId: intent.recipient,
        ...(nearIntentsBinding === undefined ? {} : { nearIntentsBinding })
      }
      return toBackgroundReview(
        await this.options.orchestrator.prepare(
          'kind' in intent
            ? {
                ...base,
                kind: 'intents-deposit' as const,
                amountRaw: intent.amountRaw,
                memo: intent.memo
              }
            : intent.assetId === `${context.chainAccount.scope.chainId}/slip44:397`
              ? { ...base, depositYocto: intent.amountRaw }
              : { ...base, assetId: intent.assetId, amountRaw: intent.amountRaw }
        )
      )
    })
  }
}
