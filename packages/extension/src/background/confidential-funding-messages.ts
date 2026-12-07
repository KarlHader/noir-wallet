import type {
  CreateExternalShieldDepositInput,
  ExternalShieldDepositScope
} from '@/core/services/confidential-funding'
import type { AccountContextTransitionCoordinator } from './account-context-transition'
import type { PrepareNativeZecIntentsSwapInput } from '@/core/services/native-zec-intents-swap'
import type {
  ConfidentialFundingCoordinator,
  PrepareConfidentialFundingInput
} from './confidential-funding-coordinator'
import { useWalletStore } from '@/store/wallet-store'
import { readNativeZecIntentsSwapStatus } from './native-zec-intents-swap'

interface FundingContext {
  readonly coordinator: ConfidentialFundingCoordinator
  readonly accountContextTransition: Pick<AccountContextTransitionCoordinator, 'runActiveOperation'>
}

interface PrepareMessage {
  readonly request: PrepareConfidentialFundingInput
}

interface PlanMessage {
  readonly planId: string
}

interface ExternalDepositMessage {
  readonly depositId: string
  readonly force?: boolean
}

const handlers = {
  PREPARE_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ request: PrepareNativeZecIntentsSwapInput }>
  ) => coordinator.prepareNativeZecIntentsSwap(message.request),
  GET_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => coordinator.getNativeZecIntentsSwap(message.quoteId),
  GET_NATIVE_ZEC_INTENTS_SWAP_STATUS: async (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => {
    const { currentNetwork, currentWalletId, currentAccountId } = useWalletStore.getState()
    if (!currentWalletId || !currentAccountId) return null
    const review = await coordinator.getNativeZecIntentsSwap(message.quoteId)
    return readNativeZecIntentsSwapStatus(review.quoteBinding, {
      network: currentNetwork,
      walletId: currentWalletId,
      accountId: currentAccountId
    })
  },
  CANCEL_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => coordinator.cancelNativeZecIntentsSwap(message.quoteId),
  PREPARE_CONFIDENTIAL_FUNDING: ({ coordinator }: FundingContext, message: PrepareMessage) =>
    coordinator.prepare(message.request, { recoverSoftwareAuthorization: true }),
  PREVIEW_CONFIDENTIAL_FUNDING: (
    { coordinator }: FundingContext,
    message: PrepareMessage & Readonly<{ clusterFeeOnly?: boolean }>
  ) =>
    message.clusterFeeOnly
      ? coordinator.preview(message.request, true)
      : coordinator.preview(message.request),
  CREATE_EXTERNAL_SHIELD_DEPOSIT: (
    { coordinator }: FundingContext,
    message: Readonly<{ request: CreateExternalShieldDepositInput }>
  ) => coordinator.createExternalDeposit(message.request),
  GET_EXTERNAL_SHIELD_DEPOSIT: ({ coordinator }: FundingContext, message: ExternalDepositMessage) =>
    coordinator.getExternalDeposit(message.depositId),
  LIST_EXTERNAL_SHIELD_DEPOSITS: (
    { coordinator }: FundingContext,
    message: Readonly<{ scope: ExternalShieldDepositScope }>
  ) => coordinator.listExternalDeposits(message.scope),
  REFRESH_EXTERNAL_SHIELD_DEPOSIT: (
    { coordinator }: FundingContext,
    message: ExternalDepositMessage
  ) => coordinator.refreshExternalDeposit(message.depositId, message.force !== false),
  CONFIRM_CONFIDENTIAL_FUNDING: (
    { coordinator }: FundingContext,
    message: PlanMessage & Readonly<{ payloadFingerprint: string }>
  ) => coordinator.confirm(message.planId, message.payloadFingerprint),
  GET_CONFIDENTIAL_FUNDING: ({ coordinator }: FundingContext, message: PlanMessage) =>
    coordinator.getPlan(message.planId),
  CHECK_CONFIDENTIAL_FUNDING_SUBMISSION: (
    { coordinator, accountContextTransition }: FundingContext,
    message: PlanMessage
  ) =>
    accountContextTransition.runActiveOperation(() => coordinator.checkSubmission(message.planId)),
  ENSURE_CONFIDENTIAL_DEPOSIT_ORDER_STATUS: (
    { coordinator }: FundingContext,
    message: PlanMessage
  ) => coordinator.ensureDepositOrderStatus(message.planId),
  CANCEL_CONFIDENTIAL_FUNDING: async ({ coordinator }: FundingContext, message: PlanMessage) => {
    await coordinator.cancel(message.planId)
    return true
  }
}

export function getConfidentialFundingMessageHandler(type: string) {
  if (!Object.prototype.hasOwnProperty.call(handlers, type)) return null
  return handlers[type as keyof typeof handlers]
}
