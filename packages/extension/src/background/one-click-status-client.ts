import type { OneClickOrder, OneClickViewer } from '@/core/services/near-intents/one-click-order'
import { DedupPromise } from '@/lib/async-utils'
import { FetchHttpError, FetchTimeoutError, type fetchJsonWithTimeout } from '@/lib/fetch-utils'
import {
  OneClickStatusApi,
  parseOneClickChallenge,
  type OneClickChallenge
} from '@/services/swap/one-click-status-api'
import type { Network } from '@/types/wallet'

export interface OneClickAccount {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
}

export interface OneClickTokenScope extends OneClickAccount {
  readonly endpoint: string
  readonly viewer: OneClickViewer
}

export interface OneClickTokenStore {
  read(scope: OneClickTokenScope): Promise<string | null>
  write(scope: OneClickTokenScope, token: string): Promise<void>
  invalidate(scope: OneClickTokenScope, rejectedToken: string): Promise<void>
}

interface Options {
  readonly tokens: OneClickTokenStore
  readonly resolveSigner: (
    scope: OneClickTokenScope
  ) => Promise<((challenge: OneClickChallenge) => Promise<Record<string, string> | null>) | null>
  readonly now?: () => number
  readonly request?: typeof fetchJsonWithTimeout
}

const STATEMENT = 'Rhea 1Click Order Status Read Authorization v1'
const SIGNING_METHODS = {
  evm: ['personal_sign'],
  solana: ['signMessage', 'solana_signMessage'],
  near: ['NEP-413'],
  btc: ['signMessage', 'bip322-simple', 'btc_signMessage'],
  zcash: ['signmessage', 'signMessage', 'zcash_signMessage']
} as const satisfies Record<OneClickViewer['chainFamily'], readonly string[]>

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid 1Click authorization response')
  }
  return value as Record<string, unknown>
}

const NEAR_IMPLICIT_ACCOUNT = /^[0-9a-f]{64}$/

export function nearOneClickSigningAccount({
  mainAccountId,
  peaAddress,
  walletAddress
}: {
  readonly mainAccountId: string
  readonly peaAddress: string
  readonly walletAddress: string
}): 'main' | 'incognito' | null {
  if (walletAddress === mainAccountId) return 'main'
  if (
    peaAddress.toLowerCase() === mainAccountId.toLowerCase() ||
    !NEAR_IMPLICIT_ACCOUNT.test(peaAddress) ||
    !NEAR_IMPLICIT_ACCOUNT.test(walletAddress) ||
    peaAddress.toLowerCase() !== walletAddress.toLowerCase()
  ) {
    return null
  }
  return 'incognito'
}

export function oneClickTokenKey(scope: OneClickTokenScope): string {
  return JSON.stringify([
    scope.endpoint,
    scope.network,
    scope.walletId,
    scope.accountId,
    scope.viewer.chainFamily,
    scope.viewer.chainFamily === 'evm'
      ? scope.viewer.walletAddress.toLowerCase()
      : scope.viewer.walletAddress
  ])
}

export class OneClickStatusClient {
  private readonly auth = new Map<string, DedupPromise<string | null>>()
  private readonly backoff = new Map<string, { until: number; interval: number }>()
  private readonly api: OneClickStatusApi
  private readonly now: () => number

  constructor(private readonly options: Options) {
    this.api = new OneClickStatusApi(options.request)
    this.now = options.now ?? Date.now
  }

  private async getToken(
    scope: OneClickTokenScope,
    resolveSigner = this.options.resolveSigner
  ): Promise<string | null> {
    const key = oneClickTokenKey(scope)
    const pending = this.auth.get(key)
    if (pending) return pending.run(() => this.authorize(scope, resolveSigner))
    const task = new DedupPromise<string | null>()
    this.auth.set(key, task)
    try {
      return await task.run(() => this.authorize(scope, resolveSigner))
    } finally {
      this.auth.delete(key)
    }
  }

  async authorizeOwner(
    scope: OneClickTokenScope,
    sign: NonNullable<Awaited<ReturnType<Options['resolveSigner']>>>
  ): Promise<boolean> {
    const resolveSigner = async () => sign
    return Boolean(
      (await this.getToken(scope, resolveSigner)) ?? (await this.getToken(scope, resolveSigner))
    )
  }

  private async authorize(
    scope: OneClickTokenScope,
    resolveSigner: Options['resolveSigner']
  ): Promise<string | null> {
    const cached = await this.options.tokens.read(scope)
    if (cached) return cached
    const sign = await resolveSigner(scope)
    if (!sign) return null
    const challenge = parseOneClickChallenge(
      await this.api.challenge(scope.endpoint, scope.viewer),
      scope.viewer.chainFamily,
      this.now()
    )
    const proof = await sign(challenge)
    if (!proof) return null
    if (this.now() >= challenge.expiresAt) throw new Error('1Click signing challenge expired')
    const token = await this.api.verify(scope.endpoint, challenge.id, proof)
    await this.options.tokens.write(scope, token)
    return token
  }

  async query(
    scope: OneClickTokenScope,
    order: OneClickOrder,
    signal?: AbortSignal
  ): Promise<unknown | null> {
    signal?.throwIfAborted()
    if ((this.backoff.get(scope.endpoint)?.until ?? 0) > this.now()) return null
    try {
      for (const attempt of [0, 1]) {
        const token = await this.getToken(scope)
        signal?.throwIfAborted()
        if (!token) return null
        try {
          const status = await this.api.query(scope.endpoint, token, order, signal)
          this.backoff.delete(scope.endpoint)
          return status
        } catch (error) {
          if (!(error instanceof FetchHttpError) || error.status !== 401) throw error
          await this.options.tokens.invalidate(scope, token)
          if (attempt === 1) return null
        }
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (
        error instanceof FetchTimeoutError ||
        (error instanceof FetchHttpError && [502, 503].includes(error.status))
      ) {
        const last = this.backoff.get(scope.endpoint)?.interval ?? 15_000
        const interval = Math.min(last * 2, 5 * 60_000)
        this.backoff.set(scope.endpoint, { until: this.now() + interval, interval })
        return null
      }
      if (error instanceof FetchHttpError && [401, 404].includes(error.status)) return null
      throw error
    }
    return null
  }
}
