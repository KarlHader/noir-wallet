export interface RheaSwapPendingStore<Pending> {
  readonly get: (quoteHandle: string) => Promise<Pending | null>
  readonly list: () => Promise<readonly Pending[]>
  readonly put: (value: Pending) => Promise<void>
  readonly delete: (quoteHandle: string) => Promise<void>
}

export function readRheaSwapStoredString(value: unknown, label: string, maximum = 512): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value)
  ) {
    throw new Error(`${label} is invalid`)
  }
  return value
}

const pendingPrefixes = {
  near: 'rhea_swap_near:',
  solana: 'rhea_swap_solana:',
  evm: 'rhea_swap_signature:'
} as const

export class ChromeSessionRheaSwapPendingStore<
  Pending extends { readonly quoteHandle: string }
> implements RheaSwapPendingStore<Pending> {
  private readonly prefix: string

  constructor(
    kind: keyof typeof pendingPrefixes,
    private readonly parse: (value: unknown) => Pending
  ) {
    this.prefix = pendingPrefixes[kind]
  }

  async get(quoteHandle: string): Promise<Pending | null> {
    const key = this.key(quoteHandle)
    const value = (await chrome.storage.session.get(key))[key]
    return value === undefined ? null : this.parse(value)
  }

  async list(): Promise<readonly Pending[]> {
    return Object.entries(await chrome.storage.session.get(null))
      .filter(([key]) => key.startsWith(this.prefix))
      .map(([, value]) => this.parse(value))
  }

  async put(value: Pending): Promise<void> {
    const parsed = this.parse(value)
    await chrome.storage.session.set({ [this.key(parsed.quoteHandle)]: parsed })
  }

  async delete(quoteHandle: string): Promise<void> {
    await chrome.storage.session.remove(this.key(quoteHandle))
  }

  private key(quoteHandle: string): string {
    return `${this.prefix}${encodeURIComponent(readRheaSwapStoredString(quoteHandle, 'RHEA Swap quote handle', 160))}`
  }
}
