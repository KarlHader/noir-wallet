import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  detectedEvmAssetToDefinition,
  parseDetectedEvmAssetRecord,
  parseUserEvmAssetRecord,
  userEvmAssetToDefinition,
  type DetectedEvmAssetRecord,
  type UserEvmAssetRecord
} from '@/core/chains/user-assets'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  parseAssetDisplayMetadata,
  parseChainId,
  type AssetDefinitionInput,
  type ChainRegistry
} from '@/core/chains/registry'
import { parsePortfolioReadModel, type PortfolioReadModel } from '@/core/portfolio'
import { excludeDeprecatedConfidentialAssets } from '@/core/services/confidential-funding/confidential-funding-portfolio'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  assertExactKeys,
  EvmWalletClientError,
  parseClientInput,
  parseRuntimeResult,
  readRecord,
  type RuntimeMessenger
} from '@/ports/runtime/evm-wallet-response'

export type ConfidentialBalanceErrorCode =
  | 'authorization_required'
  | 'account_unavailable'
  | 'balance_unavailable'

export class ConfidentialBalanceError extends Error {
  constructor(
    message: string,
    readonly balanceErrorCode: ConfidentialBalanceErrorCode
  ) {
    super(message)
  }
}

type PortfolioOptions = {
  readonly forceDiscovery?: boolean
  readonly waitForTokenDiscovery?: boolean
  readonly refreshConfidential?: boolean
  readonly chainIds?: readonly string[]
  readonly automatic?: boolean
  readonly detailAssetId?: string
} & (
  | {
      readonly channel?: undefined
      readonly expectedWalletId?: string
      readonly expectedAccountId?: string
      readonly authorize?: never
    }
  | {
      readonly channel: 'confidential'
      readonly expectedWalletId: string
      readonly expectedAccountId: string
      readonly authorize: boolean
    }
)

function resolveProductRegistries(
  userAssets: readonly UserEvmAssetRecord[] = [],
  detectedAssets: readonly DetectedEvmAssetRecord[] = [],
  protocolAssets: readonly AssetDefinitionInput[] = []
) {
  const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
  const custom = catalog.filter(network => network.source === 'custom')
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK, custom)
  const protocolAssetIds = new Set(
    protocolAssets.map(
      asset => `${asset.chainId}/${asset.namespace}:${asset.reference.toLowerCase()}`
    )
  )
  return Object.freeze({
    chains,
    assets: createAssetRegistry(chains, [
      ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, custom),
      ...userAssets.map(userEvmAssetToDefinition),
      ...detectedAssets
        .filter(asset => !protocolAssetIds.has(asset.assetId.toLowerCase()))
        .map(detectedEvmAssetToDefinition),
      ...protocolAssets
    ])
  })
}

function parseProtocolAssetDefinitions(
  chains: ChainRegistry,
  value: unknown
): readonly AssetDefinitionInput[] {
  if (!Array.isArray(value) || value.length > 256) {
    throw new Error('Invalid Portfolio protocol asset inventory')
  }
  const candidates = value.map(candidate => {
    const record = readRecord(candidate, 'Portfolio protocol asset')
    assertExactKeys(
      record,
      ['chainId', 'namespace', 'reference', 'kind', 'metadata', 'source', 'verification'],
      'Portfolio protocol asset'
    )
    const metadata = readRecord(record.metadata, 'Portfolio protocol asset metadata')
    const metadataKeys = Object.keys(metadata)
    if (
      metadataKeys.length < 3 ||
      metadataKeys.length > 4 ||
      !['name', 'symbol', 'decimals'].every(key =>
        Object.prototype.hasOwnProperty.call(metadata, key)
      ) ||
      metadataKeys.some(key => !['name', 'symbol', 'decimals', 'iconUrl'].includes(key)) ||
      typeof record.chainId !== 'string' ||
      typeof record.namespace !== 'string' ||
      typeof record.reference !== 'string' ||
      record.kind !== 'token' ||
      record.source !== 'protocol' ||
      record.verification !== 'trusted'
    ) {
      throw new Error('Invalid Portfolio protocol asset')
    }
    return Object.freeze({
      chainId: record.chainId,
      namespace: record.namespace,
      reference: record.reference,
      kind: record.kind,
      metadata: parseAssetDisplayMetadata(metadata),
      source: record.source,
      verification: record.verification
    })
  })
  const registry = createAssetRegistry(chains, candidates)
  if (registry.list().length !== candidates.length) {
    throw new Error('Invalid Portfolio protocol asset inventory')
  }
  return Object.freeze(
    registry.list().map(entry => {
      const chain = chains.resolve(entry.asset.chainId)
      if (
        (chain.family !== 'solana' && chain.family !== 'near' && chain.family !== 'evm') ||
        entry.asset.kind !== 'token' ||
        (chain.family === 'evm'
          ? entry.asset.namespace !== 'erc20'
          : entry.asset.namespace !== 'token' && entry.asset.namespace !== 'nep141') ||
        entry.source !== 'protocol' ||
        entry.verification !== 'trusted'
      ) {
        throw new Error('Invalid Portfolio protocol asset')
      }
      return Object.freeze({
        chainId: entry.asset.chainId,
        namespace: entry.asset.namespace,
        reference: entry.asset.reference,
        kind: entry.asset.kind,
        metadata: entry.metadata,
        source: entry.source,
        verification: entry.verification
      })
    })
  )
}

export function createBalanceTransport(sendMessage: RuntimeMessenger) {
  return Object.freeze({
    getPortfolio: async (action: 'read' | 'refresh', options: PortfolioOptions = {}) => {
      const requestedChainIds = options.chainIds
      const chainIds =
        requestedChainIds === undefined
          ? undefined
          : parseClientInput(() => {
              if (requestedChainIds.length === 0 || requestedChainIds.length > 64) {
                throw new Error('Invalid Portfolio refresh chain IDs')
              }
              const normalized = requestedChainIds.map(chainId => parseChainId(chainId).id)
              if (new Set(normalized).size !== normalized.length) {
                throw new Error('Duplicate Portfolio refresh chain IDs')
              }
              return Object.freeze(normalized)
            })
      const response = await sendMessage({
        type: 'GET_PORTFOLIO',
        action,
        ...(options.channel === undefined ? {} : { channel: options.channel }),
        ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
        ...(options.forceDiscovery === undefined ? {} : { forceDiscovery: options.forceDiscovery }),
        ...(options.waitForTokenDiscovery ? { waitForTokenDiscovery: true } : {}),
        ...(options.refreshConfidential === undefined
          ? {}
          : { refreshConfidential: options.refreshConfidential }),
        ...(chainIds === undefined ? {} : { chainIds }),
        ...(options.automatic === undefined ? {} : { automatic: options.automatic }),
        ...(options.detailAssetId === undefined ? {} : { detailAssetId: options.detailAssetId }),
        ...(options.expectedWalletId === undefined
          ? {}
          : { expectedWalletId: options.expectedWalletId }),
        ...(options.expectedAccountId === undefined
          ? {}
          : { expectedAccountId: options.expectedAccountId })
      })
      if (options.channel === 'confidential') {
        const envelope = readRecord(response, 'Portfolio response')
        const code = envelope.balanceErrorCode
        if (
          code === 'authorization_required' ||
          code === 'account_unavailable' ||
          code === 'balance_unavailable'
        ) {
          assertExactKeys(envelope, ['error', 'balanceErrorCode'], 'Confidential balance error')
          const message = envelope.error
          if (typeof message === 'string' && message.length > 0 && message.length <= 256) {
            throw new ConfidentialBalanceError(message, code)
          }
          throw new EvmWalletClientError('invalid-response', 'Invalid Confidential balance error')
        }
      }
      return parseRuntimeResult<PortfolioReadModel | null>(response, value => {
        const result = readRecord(value, 'Portfolio result')
        assertExactKeys(
          result,
          ['model', 'userAssets', 'detectedAssets', 'protocolAssets'],
          'Portfolio result'
        )
        if (!Array.isArray(result.userAssets) || result.userAssets.length > 64) {
          throw new Error('Invalid Portfolio user asset inventory')
        }
        const userAssets = result.userAssets.map(item =>
          parseUserEvmAssetRecord(resolveProductRegistries().chains, item)
        )
        if (!Array.isArray(result.detectedAssets) || result.detectedAssets.length > 512) {
          throw new Error('Invalid Portfolio detected asset inventory')
        }
        const detectedAssets = result.detectedAssets.map(item =>
          parseDetectedEvmAssetRecord(resolveProductRegistries().chains, item)
        )
        const baseRegistries = resolveProductRegistries(userAssets, detectedAssets)
        const protocolAssets = parseProtocolAssetDefinitions(
          baseRegistries.chains,
          result.protocolAssets
        )
        if (result.model === null) return null
        const { chains, assets } = resolveProductRegistries(
          userAssets,
          detectedAssets,
          protocolAssets
        )
        return excludeDeprecatedConfidentialAssets(
          parsePortfolioReadModel(result.model, chains, assets)
        )
      })
    }
  })
}

export const balanceTransport = createBalanceTransport(message =>
  chrome.runtime.sendMessage(message)
)
