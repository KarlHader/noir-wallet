import { useState, useEffect, useCallback } from 'react'
import { parseZcashRecipient, type ZcashRecipientAddress } from '@/core/zcash/address'
import { getZnsClient } from '@/lib/zns'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types/wallet'

interface ZnsResolveResult {
  /** Resolved Zcash address, null when not resolved */
  address: string | null
  recipient: ZcashRecipientAddress | null
  /** Original ZNS name the user typed */
  name: string | null
  loading: boolean
  error: string | null
  retryable: boolean
  retry: () => void
}

const DEBOUNCE_MS = 500

type ZnsLookup = {
  input: string
  network: Network
  attempt: number
  recipient: ZcashRecipientAddress | null
  error: string | null
  retryable: boolean
}

export function useZnsResolve(input: string | null): ZnsResolveResult {
  const [lookup, setLookup] = useState<ZnsLookup | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  const network = useWalletStore(s => s.currentNetwork)

  useEffect(() => {
    if (!input) return
    const ctrl = new AbortController()
    const timer = setTimeout(async () => {
      const scope = { input, network, attempt }
      try {
        const reg = await getZnsClient(network).resolveName(input)
        if (ctrl.signal.aborted) return
        setLookup({
          ...scope,
          recipient: reg ? parseZcashRecipient(reg.address, network) : null,
          error: reg ? null : 'Name not found',
          retryable: false
        })
      } catch {
        if (!ctrl.signal.aborted) {
          setLookup({ ...scope, recipient: null, error: 'Resolution failed', retryable: true })
        }
      }
    }, DEBOUNCE_MS)

    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [input, network, attempt])

  const current =
    lookup?.input === input && lookup.network === network && lookup.attempt === attempt
      ? lookup
      : null
  const recipient = current?.recipient ?? null
  return {
    address: recipient?.address ?? null,
    recipient,
    name: recipient ? `${input}.zcash` : null,
    loading: Boolean(input && !current),
    error: current?.error ?? null,
    retryable: current?.retryable ?? false,
    retry
  }
}
