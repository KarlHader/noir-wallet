import {
  nearExpectedNetworkFeeYocto,
  type NearExpectedFeeAction,
  type NearExpectedFeeCosts,
  type NearProtocolGasCost
} from '@/core/chains/near'
import type { NearGasCostComponents, NearNativeTransferCostConfig } from './near-rpc-types'

function parseGas(value: string, label: string): bigint {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) throw new Error(`${label} is invalid`)
  return BigInt(value)
}

function parseCost(cost: NearGasCostComponents, label: string): NearProtocolGasCost {
  return {
    executionGas: parseGas(cost.executionGas, `${label} execution gas`),
    sendSirGas: parseGas(cost.sendSirGas, `${label} self send gas`),
    sendNotSirGas: parseGas(cost.sendNotSirGas, `${label} send gas`)
  }
}

export function nearProtocolFeeCosts(costs: NearNativeTransferCostConfig): NearExpectedFeeCosts & {
  readonly minimumGasPurchasePriceYocto: bigint
  readonly accountCreationChargeYocto: bigint
} {
  return {
    minimumGasPurchasePriceYocto: parseGas(
      costs.minGasPurchasePriceRaw,
      'NEAR minimum gas purchase price'
    ),
    accountCreationChargeYocto: parseGas(
      costs.accountCreationChargeRaw,
      'NEAR account creation charge'
    ),
    actionReceiptCreation: parseCost(costs.actionReceiptCreation, 'NEAR receipt'),
    transfer: parseCost(costs.transfer, 'NEAR transfer'),
    createAccount: parseCost(costs.createAccount, 'NEAR create account'),
    addFullAccessKey: parseCost(costs.addFullAccessKey, 'NEAR full access key'),
    functionCall: parseCost(costs.functionCall, 'NEAR function call'),
    functionCallPerByte: parseCost(costs.functionCallPerByte, 'NEAR function call byte')
  }
}

export function nearFunctionCallArgBytes(
  methodName: string,
  args: Readonly<Record<string, unknown>> | readonly number[]
): number {
  const argBytes = Array.isArray(args)
    ? args.length
    : new TextEncoder().encode(JSON.stringify(args)).length
  return new TextEncoder().encode(methodName).length + argBytes
}

export function nearExpectedNetworkFeeFromConfig(input: {
  readonly gasPriceYocto: bigint
  readonly costs: NearNativeTransferCostConfig
  readonly selfReceiver: boolean
  readonly implicitReceiver?: boolean
  readonly createsImplicitAccount?: boolean
  readonly actions: readonly NearExpectedFeeAction[]
}): bigint {
  const parsed = nearProtocolFeeCosts(input.costs)
  return nearExpectedNetworkFeeYocto({
    gasPriceYocto: input.gasPriceYocto,
    minimumGasPurchasePriceYocto: parsed.minimumGasPurchasePriceYocto,
    accountCreationChargeYocto: parsed.accountCreationChargeYocto,
    selfReceiver: input.selfReceiver,
    implicitReceiver: input.implicitReceiver ?? false,
    createsImplicitAccount: input.createsImplicitAccount ?? false,
    costs: parsed,
    actions: input.actions
  })
}
