import {
  getConfidentialFundingNetworkConfig,
  type ConfidentialFundingNetworkConfig,
  type IntentsAppFee
} from '@/config/intents'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { DedupPromise } from '@/lib/async-utils'
import { getAssetProtocolSourceMappings } from '@/core/prices/asset-market-mappings'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { EvmNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  parseAssetDisplayMetadata,
  parseAssetId,
  type AssetDefinitionInput,
  type AssetRegistry
} from '@/core/chains/registry'
import { nearConfidentialPortfolioAssetId } from '@/core/chains/near/near-portfolio-assets'
import type { SwapToken } from '@/core/services/intents-api'
import {
  isDeprecatedIntentsToken,
  resolveIntentsEvmAssets
} from '@/core/services/intents-evm-assets'
import { backgroundSwapTokenCatalog } from './swap-token-catalog'
import { loadActiveEvmPortfolioContext } from '@/infrastructure/chains/evm'
import {
  createConfiguredNearRpcClient,
  type PreparedNearConfidentialDeposit
} from '@/infrastructure/chains/near'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { parseChainId } from '@/core/chains/registry'
import { parseSigningCommandId } from '@/core/keyring/ports/signing'
import { HardwareEvmSigningContextResolver } from '@/infrastructure/keyring/hardware-evm-signing-context'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { credentialSession } from './credential-session'
import { accountContextTransition } from './account-context-transition'
import { ConfidentialFundingApi } from '@/services/confidential/confidential-funding-api'
import {
  CONFIDENTIAL_FUNDING_MONITOR_ALARM,
  ConfidentialFundingCoordinator,
  type ConfidentialFundingCoordinatorOptions
} from './confidential-funding-coordinator'
import { ConfidentialFundingSigner } from './confidential-funding-signer'
import type { ConfidentialSigningIdentity } from './confidential-funding-signer'
import {
  NearConfidentialDepositAdapter,
  type NearConfidentialAccount,
  type NearConfidentialDepositSigning
} from './confidential-funding-adapters'
import {
  NEAR_CONFIDENTIAL_CHAIN_ASSET_ID,
  NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID
} from './confidential-near-quote'
import { loadActiveNearTransferContext } from './near-transfer'
import { nearLedgerSigningBridge } from './ledger-signing-bridge'
import { ChromeConfidentialFundingStore } from './confidential-funding-store'
import { requestLedgerSignature } from './ledger-signing-coordinator'
import {
  requestKeystoneEvmPersonalSignature,
  requestKeystoneEvmTransactionSignature
} from './keystone-evm-message-signing'
import { queryOneClickOrderStatus } from './one-click-status'

export function createBackgroundConfidentialFundingApi(
  config: ConfidentialFundingNetworkConfig,
  nearRpcUrl: string,
  rheaAccessToken: string
) {
  const clusterAppFeeLookup = new DedupPromise<readonly IntentsAppFee[]>()
  return new ConfidentialFundingApi(config, nearRpcUrl, rheaAccessToken, undefined, read =>
    clusterAppFeeLookup.run(read)
  )
}

type NearShieldDepositSigner = Pick<
  NearMultichainSigningClient,
  'deriveNearPea' | 'prepare' | 'confirm' | 'cancel'
>

export function createNearShieldDepositSigning(
  signer: NearShieldDepositSigner,
  now: () => number = Date.now
): NearConfidentialDepositSigning {
  return {
    async prepare(input) {
      return accountContextTransition.runActiveOperation(async () => {
        if (
          input.kind === 'pea-near-transaction' &&
          input.identity.context.keyDomainSource.kind === 'hardware'
        ) {
          throw new Error('Private execution cannot use a hardware signer')
        }
        const keyDomainId = input.identity.context.chainAccount.scope.keyDomainId
        const prepared = await signer.prepare(keyDomainId, {
          kind: input.kind,
          chainId: parseChainId(input.prepared.chainId).id,
          accountIndex: input.prepared.accountIndex,
          transaction: {
            chainId: input.prepared.transaction.chainId,
            accountIndex: input.prepared.transaction.accountIndex,
            signerId: input.prepared.transaction.signerId,
            receiverId: input.prepared.transaction.receiverId,
            nonce: input.prepared.transaction.nonce,
            blockHash: input.prepared.transaction.blockHash,
            actions: input.prepared.transaction.actions
          }
        })
        const externalNearTransaction =
          input.kind === 'near-transaction' &&
          prepared.execution.kind === 'external' &&
          prepared.operation === 'transaction' &&
          prepared.expiresAt > now()
        if (
          !externalNearTransaction &&
          (prepared.execution.kind !== 'internal' ||
            prepared.operation !== 'transaction' ||
            prepared.expiresAt <= now())
        ) {
          await signer.cancel(keyDomainId, prepared.commandId).catch(() => undefined)
          throw new Error('NEAR Shield signing request cannot be approved')
        }
        return {
          commandId: prepared.commandId,
          payloadFingerprint: prepared.payloadFingerprint.digestHex,
          expiresAt: prepared.expiresAt
        }
      })
    },
    async confirm(input: {
      readonly identity: ConfidentialSigningIdentity
      readonly commandId: string
      readonly prepared: PreparedNearConfidentialDeposit
    }) {
      return accountContextTransition.runActiveOperation(async () => {
        const signed = await signer.confirm(
          input.identity.context.chainAccount.scope.keyDomainId,
          parseSigningCommandId(input.commandId)
        )
        if (
          signed.kind !== 'signed-payload' ||
          signed.payload.encoding !== 'base64' ||
          signed.transactionId === undefined
        ) {
          throw new Error('Signed NEAR Shield deposit failed integrity validation')
        }
        return {
          rawTransaction: signed.payload.value,
          transactionHash: signed.transactionId
        }
      })
    },
    cancel(input) {
      return accountContextTransition.runActiveOperation(() =>
        signer.cancel(
          input.identity.context.chainAccount.scope.keyDomainId,
          parseSigningCommandId(input.commandId)
        )
      )
    }
  }
}

export function createNearShieldDeposit(
  storage: Parameters<typeof loadActiveNearTransferContext>[0],
  rpcUrl: string,
  signer: NearShieldDepositSigner = new NearMultichainSigningClient({
    credentials: credentialSession,
    ledger: nearLedgerSigningBridge
  })
): NonNullable<ConfidentialFundingCoordinatorOptions['nearDeposit']> {
  const rpc = createConfiguredNearRpcClient({ chainId: 'near:mainnet', rpcUrl })
  const resolveAccount = async (
    identity: ConfidentialSigningIdentity
  ): Promise<NearConfidentialAccount> => {
    const context = await loadActiveNearTransferContext(storage, 'near:mainnet')
    const source = context?.keyDomainSource
    const importedNearKey =
      source?.kind === 'private-key' && source.chainFamily === 'near' && context?.accountIndex === 0
    const ledgerNear =
      source !== undefined &&
      source.kind === 'hardware' &&
      source.vendor === 'ledger' &&
      source.capabilities.includes('near')
    if (
      !context ||
      !source ||
      context.chainAccount.identity.kind !== 'account-identifier' ||
      (source.kind !== 'software' && !importedNearKey && !ledgerNear) ||
      context.chainAccount.scope.keyDomainId !== identity.context.chainAccount.scope.keyDomainId ||
      context.chainAccount.scope.accountId !== identity.context.chainAccount.scope.accountId
    ) {
      throw new Error('NEAR Shield deposit requires the active NEAR account')
    }
    // Hardware has no Global PEA. Quote and sign the public NEAR account.
    let peaAccountId: string | null = null
    if (source.kind !== 'hardware') {
      try {
        peaAccountId = (
          await signer.deriveNearPea(context.chainAccount.scope.keyDomainId, context.accountIndex)
        ).address
      } catch {
        peaAccountId = null
      }
    }
    return {
      accountIndex: context.accountIndex,
      mainAccountId: context.chainAccount.identity.value,
      publicKey: context.publicKey,
      peaAccountId,
      walletSource:
        source.kind === 'software'
          ? { kind: 'software' }
          : source.kind === 'hardware'
            ? { kind: 'hardware' }
            : {
                kind: 'private-key',
                chainFamily: 'near',
                accountIndex: context.accountIndex
              }
    }
  }
  const signing = createNearShieldDepositSigning(signer)
  return {
    resolveAccount,
    adapter: new NearConfidentialDepositAdapter({ resolve: resolveAccount }, signing, rpc),
    broadcastSignedTransaction: rawTransaction => rpc.broadcastSignedTransaction(rawTransaction),
    getTransactionStatus: (transactionHash, signerId) =>
      rpc.getTransactionStatus(transactionHash, signerId)
  }
}

function nearConfidentialCatalogDefinitions(
  tokens: readonly SwapToken[],
  existing: AssetRegistry
): readonly AssetDefinitionInput[] {
  if (
    DEFAULT_NETWORK !== 'mainnet' ||
    !readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG)
  ) {
    return []
  }
  return tokens.flatMap(token => {
    const assetId = nearConfidentialPortfolioAssetId(token.assetId)
    if (
      !assetId ||
      assetId === NEAR_CONFIDENTIAL_CHAIN_ASSET_ID ||
      token.blockchain !== 'near' ||
      isDeprecatedIntentsToken(token) ||
      existing.inspect(assetId)
    ) {
      return []
    }
    try {
      const parsed = parseAssetId(assetId)
      if (parsed.namespace !== 'nep141' || parsed.chainId !== 'near:mainnet') return []
      const metadata = parseAssetDisplayMetadata({
        name: token.symbol,
        symbol: token.symbol,
        decimals: token.decimals,
        ...(token.icon ? { iconUrl: token.icon } : {})
      })
      return [
        Object.freeze({
          chainId: parsed.chainId,
          namespace: 'nep141' as const,
          reference: parsed.reference,
          kind: 'token' as const,
          metadata,
          source: 'protocol' as const,
          verification: 'trusted' as const
        })
      ]
    } catch {
      return []
    }
  })
}

export function createBackgroundConfidentialFundingCoordinator(
  evmNetworks: readonly EvmNetworkConfig[],
  customEvmNetworks: readonly EvmNetworkConfig[],
  userEvmAssets: readonly AssetDefinitionInput[],
  protocolAssets: readonly AssetDefinitionInput[],
  protocolTokens: readonly SwapToken[],
  endpointSettings: ChainEndpointSettings,
  refreshPortfolio: NonNullable<ConfidentialFundingCoordinatorOptions['refreshPortfolio']>,
  store: ChromeConfidentialFundingStore = new ChromeConfidentialFundingStore(),
  nativeZecFunding?: Required<
    Pick<
      ConfidentialFundingCoordinatorOptions,
      'getNativeZecActiveAccount' | 'broadcastZcashShieldDeposit'
    >
  >
): ConfidentialFundingCoordinator | null {
  const config = getConfidentialFundingNetworkConfig(DEFAULT_NETWORK)
  if (!config) return null
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
  const existingDefinitions = [
    ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks),
    ...userEvmAssets,
    ...protocolAssets
  ]
  const definitionId = (asset: AssetDefinitionInput): string =>
    `${asset.chainId}/${asset.namespace}:${asset.namespace === 'erc20' ? asset.reference.toLowerCase() : asset.reference}`
  const existingAssets = createAssetRegistry(chains, existingDefinitions)
  const confidentialEvmAssets = resolveIntentsEvmAssets(protocolTokens, evmNetworks)
  const confidentialEvmDefinitions = confidentialEvmAssets
    .filter(asset => {
      const existing = existingAssets.inspect(asset.assetId)
      // Auto-registered catalog assets remain unverified in the wallet registry.
      // A matching current protocol definition may supply this runtime's trust.
      return (
        !existing ||
        (existing.verification === 'unverified' && existing.metadata.decimals === asset.decimals)
      )
    })
    .flatMap(asset => {
      try {
        const metadata = parseAssetDisplayMetadata({
          name: asset.symbol,
          symbol: asset.symbol,
          decimals: asset.decimals,
          ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
        })
        return [
          Object.freeze({
            chainId: asset.chainId,
            namespace: 'erc20',
            reference: asset.contractAddress,
            kind: 'token' as const,
            metadata,
            source: 'protocol' as const,
            verification: 'trusted' as const
          })
        ]
      } catch {
        return []
      }
    })
  const protocolDefinitionIds = new Set(confidentialEvmDefinitions.map(definitionId))
  const nearTokenDefinitions = nearConfidentialCatalogDefinitions(protocolTokens, existingAssets)
  const assets = createAssetRegistry(chains, [
    ...existingDefinitions.filter(asset => !protocolDefinitionIds.has(definitionId(asset))),
    ...confidentialEvmDefinitions,
    ...nearTokenDefinitions
  ])
  const storage = new IndexedDbStorageV2Repository()
  const signerClient = new EvmMultichainSigningClient({ credentials: credentialSession })
  const hardware = new HardwareEvmSigningContextResolver({
    storageRepository: storage,
    credentialRepository: new IndexedDbCredentialRepository(),
    credentials: credentialSession,
    network: DEFAULT_NETWORK
  })
  const near = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const mappings = new Map(
    [
      ...getAssetProtocolSourceMappings(DEFAULT_NETWORK, assets),
      ...confidentialEvmAssets.map(asset => ({
        assetId: asset.assetId,
        protocolAssetId: asset.protocolAssetId
      }))
    ].map(mapping => [mapping.assetId, Object.freeze(mapping)])
  )
  const nearShieldEnabled =
    DEFAULT_NETWORK === 'mainnet' &&
    readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG) &&
    near.chainId === 'near:mainnet' &&
    assets.get(NEAR_CONFIDENTIAL_CHAIN_ASSET_ID) !== undefined
  if (nearShieldEnabled) {
    if (
      ![...mappings.values()].some(
        mapping => mapping.protocolAssetId === NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID
      )
    ) {
      mappings.set(
        NEAR_CONFIDENTIAL_CHAIN_ASSET_ID,
        Object.freeze({
          assetId: NEAR_CONFIDENTIAL_CHAIN_ASSET_ID,
          protocolAssetId: NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID
        })
      )
    }
    for (const token of protocolTokens) {
      const assetId = nearConfidentialPortfolioAssetId(token.assetId)
      if (
        !assetId ||
        assetId === NEAR_CONFIDENTIAL_CHAIN_ASSET_ID ||
        mappings.has(assetId) ||
        assets.get(assetId) === undefined ||
        token.blockchain !== 'near' ||
        isDeprecatedIntentsToken(token)
      ) {
        continue
      }
      mappings.set(assetId, Object.freeze({ assetId, protocolAssetId: token.assetId }))
    }
  }
  return new ConfidentialFundingCoordinator({
    network: DEFAULT_NETWORK,
    api: createBackgroundConfidentialFundingApi(config, near.rpcUrl, __RHEA_SWAP_ACCESS_TOKEN__),
    queryOneClickOrderStatus,
    store,
    getActiveGenerationId: async () => (await storage.getActivePointer())?.generationId ?? null,
    signer: new ConfidentialFundingSigner(
      signerClient,
      chainId => loadActiveEvmPortfolioContext(storage, chainId),
      operation => accountContextTransition.runActiveOperation(operation),
      {
        client: new NearMultichainSigningClient({
          credentials: credentialSession,
          ledger: nearLedgerSigningBridge
        }),
        rpc: createConfiguredNearRpcClient({ chainId: near.chainId, rpcUrl: near.rpcUrl }),
        chainId: parseChainId(near.chainId).id,
        loadContext: async chainId => {
          const context = await loadActiveNearTransferContext(storage, chainId)
          const pointer = await storage.getActivePointer()
          if (!context || !pointer) return null
          return Object.freeze({
            generationId: pointer.generationId,
            chainAccount: context.chainAccount,
            keyDomainSource: context.keyDomainSource,
            accountIndex: context.accountIndex,
            publicKey: context.publicKey
          })
        }
      },
      DEFAULT_NETWORK === 'mainnet'
        ? {
            resolve: chainAccount => hardware.resolve(chainAccount),
            request: (vendor, request, binding, masterFingerprintHex) => {
              if (vendor === 'ledger') return requestLedgerSignature(request, binding)
              if (!masterFingerprintHex) throw new Error('Keystone account fingerprint unavailable')
              if (request.kind === 'personal-sign') {
                return requestKeystoneEvmPersonalSignature(
                  { ...request, address: request.expectedAddress, masterFingerprintHex },
                  binding
                )
              }
              return requestKeystoneEvmTransactionSignature(
                { ...request, address: request.expectedAddress, masterFingerprintHex },
                binding
              )
            }
          }
        : undefined
    ),
    repository: new IndexedDbTransactionRepository(),
    assets,
    evmNetworks,
    protocolTokens,
    getProtocolTokens: () => {
      const cached = backgroundSwapTokenCatalog.getCachedTokens()
      return cached.length > 0 ? cached : protocolTokens
    },
    ...nativeZecFunding,
    assetMappings: Object.freeze([...mappings.values()]),
    ...(nearShieldEnabled ? { nearDeposit: createNearShieldDeposit(storage, near.rpcUrl) } : {}),
    scheduleMonitoring: async (delayInMinutes = 0.1) => {
      const alarm = await chrome.alarms.get(CONFIDENTIAL_FUNDING_MONITOR_ALARM)
      if (
        alarm &&
        alarm.scheduledTime > Date.now() &&
        alarm.scheduledTime <= Date.now() + delayInMinutes * 60_000
      )
        return
      await chrome.alarms.create(CONFIDENTIAL_FUNDING_MONITOR_ALARM, { delayInMinutes })
    },
    onActivityChanged: async scope => {
      await chrome.runtime.sendMessage({
        type: 'TRANSACTION_UPDATED',
        accountKey: buildAccountKey(scope.network, scope.keyDomainId, scope.accountId)
      })
    },
    refreshPortfolio
  })
}

export {
  CONFIDENTIAL_FUNDING_MONITOR_ALARM,
  type PrepareConfidentialFundingInput
} from './confidential-funding-coordinator'
