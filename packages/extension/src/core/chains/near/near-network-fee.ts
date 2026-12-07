const MAXIMUM_U128 = 340_282_366_920_938_463_463_374_607_431_768_211_455n

/**
 * Execution gas above the protocol base for wrap.near and NEP-141 calls whose
 * wasm cost is small. One Tgas puts a three-call wrap near the observed
 * 0.000541 NEAR transaction fee at the 0.0001 NEAR/Tgas floor. The allowance
 * never exceeds the gas attached to that action.
 */
export const NEAR_SIMPLE_FUNCTION_EXECUTION_GAS = 1_000_000_000_000n

const SIMPLE_FUNCTION_METHODS = new Set(['ft_transfer', 'near_deposit', 'storage_deposit'])

export interface NearProtocolGasCost {
  readonly executionGas: bigint
  readonly sendSirGas: bigint
  readonly sendNotSirGas: bigint
}

export interface NearExpectedFeeCosts {
  readonly actionReceiptCreation: NearProtocolGasCost
  readonly transfer: NearProtocolGasCost
  readonly createAccount: NearProtocolGasCost
  readonly addFullAccessKey: NearProtocolGasCost
  readonly functionCall: NearProtocolGasCost
  readonly functionCallPerByte: NearProtocolGasCost
}

export type NearExpectedFeeAction =
  | { readonly kind: 'transfer' }
  | {
      readonly kind: 'function-call'
      readonly methodName: string
      readonly argsByteLength: number
      readonly attachedGas: bigint
    }

export interface NearExpectedNetworkFeeInput {
  readonly gasPriceYocto: bigint
  readonly minimumGasPurchasePriceYocto: bigint
  readonly accountCreationChargeYocto: bigint
  readonly selfReceiver: boolean
  readonly implicitReceiver: boolean
  /** True only when this transfer creates an implicit account that does not exist yet. */
  readonly createsImplicitAccount: boolean
  readonly costs: NearExpectedFeeCosts
  readonly actions: readonly NearExpectedFeeAction[]
}

function assertNonNegative(value: bigint, label: string): void {
  if (value < 0n) throw new Error(`${label} is invalid`)
}

function checked(value: bigint, label: string): bigint {
  if (value < 0n || value > MAXIMUM_U128) throw new Error(`${label} exceeds u128`)
  return value
}

function assertCost(cost: NearProtocolGasCost, label: string): void {
  assertNonNegative(cost.executionGas, `${label} execution gas`)
  assertNonNegative(cost.sendSirGas, `${label} self send gas`)
  assertNonNegative(cost.sendNotSirGas, `${label} send gas`)
}

function sendGas(cost: NearProtocolGasCost, selfReceiver: boolean): bigint {
  return selfReceiver ? cost.sendSirGas : cost.sendNotSirGas
}

/**
 * NEAR the user keeps paying: protocol receipt and action gas at the spot gas
 * price, plus the account-creation charge when a transfer creates an implicit
 * account. Attached function-call gas is a refundable budget and is not the fee.
 * The charge is taken from the purchase-price refund, capped the way nearcore caps it.
 */
export function nearExpectedNetworkFeeYocto(input: NearExpectedNetworkFeeInput): bigint {
  assertNonNegative(input.gasPriceYocto, 'NEAR gas price')
  assertNonNegative(input.minimumGasPurchasePriceYocto, 'NEAR minimum gas purchase price')
  assertNonNegative(input.accountCreationChargeYocto, 'NEAR account creation charge')
  if (typeof input.selfReceiver !== 'boolean') throw new Error('NEAR fee receiver is invalid')
  if (typeof input.implicitReceiver !== 'boolean') {
    throw new Error('NEAR implicit receiver is invalid')
  }
  if (typeof input.createsImplicitAccount !== 'boolean') {
    throw new Error('NEAR account creation is invalid')
  }
  if (input.createsImplicitAccount && !input.implicitReceiver) {
    throw new Error('NEAR account creation requires an implicit receiver')
  }
  assertCost(input.costs.actionReceiptCreation, 'NEAR receipt')
  assertCost(input.costs.transfer, 'NEAR transfer')
  assertCost(input.costs.createAccount, 'NEAR create account')
  assertCost(input.costs.addFullAccessKey, 'NEAR full access key')
  assertCost(input.costs.functionCall, 'NEAR function call')
  assertCost(input.costs.functionCallPerByte, 'NEAR function call byte')
  if (input.actions.length === 0) throw new Error('NEAR network fee requires an action')

  const burnPrice = input.gasPriceYocto
  const buyPrice =
    input.gasPriceYocto > input.minimumGasPurchasePriceYocto
      ? input.gasPriceYocto
      : input.minimumGasPurchasePriceYocto
  let send = sendGas(input.costs.actionReceiptCreation, input.selfReceiver)
  let execution = input.costs.actionReceiptCreation.executionGas
  let allowance = 0n
  let attached = 0n
  let sawTransfer = false

  for (const action of input.actions) {
    if (action.kind === 'transfer') {
      if (sawTransfer) throw new Error('NEAR network fee has more than one transfer')
      sawTransfer = true
      send = checked(send + sendGas(input.costs.transfer, input.selfReceiver), 'NEAR send gas')
      execution = checked(execution + input.costs.transfer.executionGas, 'NEAR execution gas')
      if (input.implicitReceiver) {
        send = checked(
          send +
            sendGas(input.costs.createAccount, input.selfReceiver) +
            sendGas(input.costs.addFullAccessKey, input.selfReceiver),
          'NEAR send gas'
        )
        execution = checked(
          execution +
            input.costs.createAccount.executionGas +
            input.costs.addFullAccessKey.executionGas,
          'NEAR execution gas'
        )
      }
      continue
    }
    if (action.kind !== 'function-call') throw new Error('NEAR network fee action is invalid')
    if (typeof action.methodName !== 'string' || action.methodName.length === 0) {
      throw new Error('NEAR function call method is invalid')
    }
    if (!Number.isSafeInteger(action.argsByteLength) || action.argsByteLength < 0) {
      throw new Error('NEAR function call size is invalid')
    }
    assertNonNegative(action.attachedGas, 'NEAR attached gas')
    const bytes = BigInt(action.argsByteLength)
    send = checked(
      send +
        sendGas(input.costs.functionCall, input.selfReceiver) +
        sendGas(input.costs.functionCallPerByte, input.selfReceiver) * bytes,
      'NEAR send gas'
    )
    execution = checked(
      execution +
        input.costs.functionCall.executionGas +
        input.costs.functionCallPerByte.executionGas * bytes,
      'NEAR execution gas'
    )
    attached = checked(attached + action.attachedGas, 'NEAR attached gas')
    if (SIMPLE_FUNCTION_METHODS.has(action.methodName)) {
      const actionAllowance =
        action.attachedGas < NEAR_SIMPLE_FUNCTION_EXECUTION_GAS
          ? action.attachedGas
          : NEAR_SIMPLE_FUNCTION_EXECUTION_GAS
      allowance = checked(allowance + actionAllowance, 'NEAR execution gas')
    }
  }
  if (input.createsImplicitAccount && !sawTransfer) {
    throw new Error('NEAR account creation requires a transfer')
  }

  const burnedExecution = checked(execution + allowance, 'NEAR execution gas')
  const gasFee = checked((send + burnedExecution) * burnPrice, 'NEAR network fee')
  const cap = checked((send + execution + attached) * burnPrice, 'NEAR network fee limit')
  const priced = gasFee > cap ? cap : gasFee

  let charge = 0n
  if (input.createsImplicitAccount) {
    const refund = checked(burnedExecution * (buyPrice - burnPrice), 'NEAR gas price refund')
    const createExecutionCost = checked(
      input.costs.createAccount.executionGas * burnPrice,
      'NEAR create account execution cost'
    )
    const uncovered =
      input.accountCreationChargeYocto > createExecutionCost
        ? input.accountCreationChargeYocto - createExecutionCost
        : 0n
    charge = uncovered < refund ? uncovered : refund
  }
  return checked(priced + charge, 'NEAR network fee')
}
