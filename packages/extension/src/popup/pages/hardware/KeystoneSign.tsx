import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { AnimatedQR } from '../../components/hardware/AnimatedQR'
import { QRScanner } from '../../components/hardware/QRScanner'
import { CenteredNotice } from '../../components/hardware/CenteredNotice'
import { HardwareTransactionSummary } from '../../components/hardware/HardwareTransactionSummary'
import { HardwareSigningProgress } from '../../components/hardware/HardwareSigningProgress'
import { Skeleton } from '../../components/ui/skeleton'
import { StandardTransactionResult } from '../../components/transaction/StandardTransactionResult'
import { useLocation } from '../../provider/Router'
import { parseSignedPczt, type UR } from '@/lib/keystone'
import {
  MIN_KEYSTONE_ZCASH_FIRMWARE_VERSION,
  ledgerZcashTransactionBranchId,
  minimumLedgerZcashAppVersion
} from '@/lib/zcash-hardware-compatibility'
import {
  discoverLedger,
  isLedgerTransparentInputDataError,
  ledgerSupportsBluetooth,
  parseLedgerSigningPayload,
  signLedgerPczt,
  type LedgerTransport
} from '@/lib/ledger/device'
import type { LedgerPcztSignatures, LedgerSigningPayload } from '@/core/worker/types'
import {
  clearHardwareSignRequest,
  hardwareSignRequestDeadline,
  isHardwareSignRequestFresh,
  readHardwareSignRequest,
  type HardwareSignRequest
} from '@/lib/hardware-tab'
import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { rheaSwapClient } from '@/popup/services/rhea-swap-client'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { buildAccountKey, useAccountDataStore } from '@/store/account-data-store'
import {
  recordHardwareOperationOutcome,
  recordHardwareSignFailure
} from '@/popup/services/hardware-transaction-analytics'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { ZEC_DECIMALS } from '@/config/wallet'
import { classifyError, getResponseErrorMessage } from '@/lib/errors'
import { TimeoutError } from '@/lib/async-utils'
import { isValidAddTransactionResponse } from '@/lib/transaction-record-response'
import { resolveZcashResultView } from '@/lib/transaction-result-model'
import {
  getConfirmationFailureResultCopy,
  getConfirmedTransactionResultCopy,
  getStandardTransactionResultCopy,
  TRANSACTION_PENDING_MESSAGE
} from '@/lib/transaction-status-copy'
import { publishHardwareSignResult } from '@/lib/hardware-sign-result'
import { closeHardwareSignSurface } from '@/lib/hardware/sign-launcher'
import { toHardwarePcztError } from '@/core/zcash/hardware-pczt'
import {
  formatHardwareSigningError,
  isHardwareDeviceSelectionCancelled
} from '@/lib/hardware-signing-error'
import { logger } from '@/lib/logger'

type Step =
  | 'building'
  | 'show-qr'
  | 'scan'
  | 'ledger-review'
  | 'ledger-device'
  | 'broadcasting'
  | 'pending'
  | 'success'
  | 'failed'
  | 'invalid'

/**
 * Full-tab hardware signing flow: build PCZT, sign on the selected device,
 * then prove and broadcast. Launched via openHardwareSignTab().
 */
export function KeystoneSign() {
  const location = useLocation()
  const requestId = new URLSearchParams(location.search).get('req')

  const [step, setStep] = useState<Step>('building')
  const [request, setRequest] = useState<HardwareSignRequest | null>(null)
  const [pcztBytes, setPcztBytes] = useState<Uint8Array | null>(null)
  const [vendor, setVendor] = useState<'keystone' | 'ledger' | null>(null)
  const [ledgerPayload, setLedgerPayload] = useState<LedgerSigningPayload | null>(null)
  const [ledgerDisplayAddress, setLedgerDisplayAddress] = useState<string | null>(null)
  const [ledgerDeviceModel, setLedgerDeviceModel] = useState<string>()
  const [legacyLedgerTransport, setLegacyLedgerTransport] = useState<LedgerTransport>()
  const [reviewNotice, setReviewNotice] = useState<string | null>(null)
  const transparentInputRebuiltRef = useRef(false)
  const [deviceMessage, setDeviceMessage] = useState('Follow the instructions on your Ledger')
  const [feeZats, setFeeZats] = useState<string | null>(null)
  const [builtAmount, setBuiltAmount] = useState<string | null>(null)
  const [scannerKey, setScannerKey] = useState(0)
  const [scanError, setScanError] = useState<string | null>(null)
  const [txHash, setTxHash] = useState('')
  const [recordedTransactionId, setRecordedTransactionId] = useState<string>()
  const [transactionTimestamp, setTransactionTimestamp] = useState<number>()
  const [error, setError] = useState<string | null>(null)
  const [retryable, setRetryable] = useState(true)
  const invalidated = useRef(false)
  const submissionStarted = useRef(false)
  const ledgerAbort = useRef<AbortController | null>(null)

  const network = useWalletStore(state => state.currentNetwork)
  const savedLedgerTransport = useSettingsStore(
    state => state.ledgerSigningTransportByWallet[request?.walletId ?? '']
  )
  const saveLedgerTransport = useSettingsStore(state => state.setLedgerSigningTransport)
  const preferredLedgerTransport: LedgerTransport =
    ledgerSupportsBluetooth(ledgerDeviceModel) &&
    (savedLedgerTransport ?? legacyLedgerTransport) === 'bluetooth'
      ? 'bluetooth'
      : 'usb'

  useEffect(() => {
    if (!useSettingsStore.persist.hasHydrated()) void useSettingsStore.persist.rehydrate()
  }, [])
  const resultAccountKey =
    request && recordedTransactionId
      ? buildAccountKey(network, request.walletId, request.accountId)
      : undefined
  const resultTransaction = useAccountDataStore(state => {
    if (!resultAccountKey || !recordedTransactionId) return undefined
    return state.getTransactions(resultAccountKey).find(tx => tx.id === recordedTransactionId)
  })
  const resultView = resolveZcashResultView(
    { step: step === 'pending' ? 'pending' : 'submitted', txHash, timestamp: transactionTimestamp },
    resultTransaction
  )
  const resultCopy =
    resultView.step === 'success'
      ? getConfirmedTransactionResultCopy()
      : resultView.step === 'failed'
        ? getConfirmationFailureResultCopy(resultTransaction?.failureReason)
        : getStandardTransactionResultCopy(resultView.step, {
            shield: request?.kind === 'shield',
            error
          })
  const startedRef = useRef(false)
  const feeZec = feeZats === null ? undefined : formatBaseUnitDecimalAmount(feeZats, ZEC_DECIMALS)
  const failedCopy = getStandardTransactionResultCopy('failed', { error })

  const expire = useCallback(() => {
    if (invalidated.current || submissionStarted.current) return
    invalidated.current = true
    ledgerAbort.current?.abort()
    if (requestId) void clearHardwareSignRequest(requestId).catch(() => {})
    setStep('invalid')
  }, [requestId])

  const cancelPending = async () => {
    if (submissionStarted.current) return
    invalidated.current = true
    ledgerAbort.current?.abort()
    if (requestId) await clearHardwareSignRequest(requestId).catch(() => {})
    await closeHardwareSignSurface()
  }

  useEffect(() => {
    if (
      !request ||
      (step !== 'building' &&
        step !== 'show-qr' &&
        step !== 'scan' &&
        step !== 'ledger-review' &&
        step !== 'ledger-device' &&
        step !== 'failed')
    )
      return
    const deadline = hardwareSignRequestDeadline(request)
    const timer = window.setTimeout(expire, Math.max(0, deadline - Date.now()))
    return () => window.clearTimeout(timer)
  }, [request, step, expire])

  useEffect(() => {
    if ((step !== 'success' && step !== 'pending') || !resultAccountKey || !recordedTransactionId)
      return
    const reload = () => {
      void useAccountDataStore.getState().reloadTransactions(resultAccountKey)
    }
    reload()
    const listener = (message: unknown) => {
      if (!message || typeof message !== 'object') return
      const update = message as { type?: string; accountKey?: string; transactionId?: string }
      if (
        (update.type === 'TRANSACTION_UPDATED' || update.type === 'TRANSACTION_STATUS_UPDATED') &&
        update.accountKey === resultAccountKey &&
        update.transactionId === recordedTransactionId
      ) {
        reload()
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [step, resultAccountKey, recordedTransactionId])

  const buildPczt = useCallback(
    async (req: HardwareSignRequest) => {
      if (!isHardwareSignRequestFresh(req)) {
        expire()
        return
      }
      setStep('building')
      setError(null)
      setReviewNotice(null)
      setRetryable(true)
      setFeeZats(null)
      setBuiltAmount(null)
      setRecordedTransactionId(undefined)
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'HW_PCZT_BUILD',
          requestId,
          walletId: req.walletId,
          accountId: req.accountId,
          kind: req.kind,
          amount: req.amount,
          ...(req.maxTransfer === undefined ? {} : { maxTransfer: req.maxTransfer }),
          ...(req.to === undefined ? {} : { to: req.to }),
          ...(req.memo === undefined ? {} : { memo: req.memo }),
          ...(req.fundingSource === undefined ? {} : { fundingSource: req.fundingSource }),
          ...(req.marginalFeeZats === undefined ? {} : { marginalFeeZats: req.marginalFeeZats }),
          ...(req.feeQuoteId === undefined ? {} : { feeQuoteId: req.feeQuoteId })
        })
        if (invalidated.current || !isHardwareSignRequestFresh(req)) {
          expire()
          if (requestId) await clearHardwareSignRequest(requestId).catch(() => {})
          return
        }
        if (!res?.success) {
          throw new Error(getResponseErrorMessage(res) || 'Failed to build transaction')
        }
        if (typeof res.feeZats !== 'string' || !/^[1-9]\d*$/.test(res.feeZats)) {
          throw new Error('Network fee estimate is unavailable. Review the transaction again.')
        }
        if (res.vendor === 'ledger') {
          setLedgerPayload(parseLedgerSigningPayload(res.ledgerPayload))
          setLedgerDisplayAddress(res.ledgerDisplayAddress ?? null)
          setLedgerDeviceModel(
            typeof res.ledgerDeviceModel === 'string' ? res.ledgerDeviceModel : undefined
          )
          setLegacyLedgerTransport(
            res.ledgerSigningTransport === 'usb' || res.ledgerSigningTransport === 'bluetooth'
              ? res.ledgerSigningTransport
              : undefined
          )
          setVendor('ledger')
          setPcztBytes(null)
        } else if (res.vendor === 'keystone') {
          setPcztBytes(base64ToBytes(res.redacted))
          setLedgerPayload(null)
          setLedgerDisplayAddress(null)
          setLedgerDeviceModel(undefined)
          setLegacyLedgerTransport(undefined)
          setVendor('keystone')
        } else {
          throw new Error('Unknown hardware signing device')
        }
        setFeeZats(res.feeZats)
        setBuiltAmount(res.amount ?? req.amount)
        setStep(res.vendor === 'ledger' ? 'ledger-review' : 'show-qr')
      } catch (e) {
        if (invalidated.current) return
        const message = formatHardwareSigningError(e)
        logger.error(`[Hardware signing] Build failed: ${message}`)
        if (!isHardwareSignRequestFresh(req)) {
          expire()
          return
        }
        if (message.includes('SAPLING_UNSUPPORTED')) setRetryable(false)
        setError(message)
        recordHardwareSignFailure(req.kind, 'build')
        recordHardwareOperationOutcome(req, requestId, 'failed')
        setStep('failed')
      }
    },
    [requestId, expire]
  )

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true

    const start = async () => {
      const req = requestId ? await readHardwareSignRequest(requestId) : null
      if (invalidated.current) return
      if (!req) {
        setStep('invalid')
        return
      }
      setRequest(req)
      const keySource = useWalletStore.getState().getWallet(req.walletId)?.keySource
      if (keySource === 'ledger' || keySource === 'keystone') setVendor(keySource)
      await buildPczt(req)
    }
    void start().catch(cause => {
      if (invalidated.current) return
      const message = formatHardwareSigningError(cause)
      logger.error(`[Hardware signing] Request loading failed: ${message}`)
      setError(message)
      setRetryable(false)
      setStep('failed')
    })
  }, [requestId, buildPczt])

  const reportDappResult = (
    req: HardwareSignRequest,
    result: { success: boolean; txHash?: string; error?: string }
  ) => {
    if (!req.dappRequestId) return
    chrome.runtime
      .sendMessage({ type: 'HW_SIGN_RESULT', requestId: req.dappRequestId, ...result })
      .catch(console.error)
  }

  const submitHardwareSignature = async (
    signed: { signedPcztBase64: string } | { signatures: LedgerPcztSignatures }
  ) => {
    if (!request || !requestId || invalidated.current || submissionStarted.current) return
    if (!isHardwareSignRequestFresh(request)) {
      expire()
      return
    }
    submissionStarted.current = true
    setScanError(null)
    setStep('broadcasting')

    const accountKey = buildAccountKey(network, request.walletId, request.accountId)
    const wallet = useWalletStore.getState().getWallet(request.walletId)
    const account = wallet?.accounts.find(a => a.id === request.accountId)
    const isShield = request.kind === 'shield'
    const sentAmount = builtAmount ?? request.amount

    let transactionId: string | null = null
    let broadcastHash: string | null = null
    let failureStage: 'record' | 'prepare' = 'record'
    try {
      if (!feeZec) {
        throw new Error('Network fee estimate is unavailable. Review the transaction again.')
      }
      const addResponse = await chrome.runtime.sendMessage({
        type: 'ADD_TRANSACTION',
        accountKey,
        transaction: {
          txHash: '',
          status: 'pending',
          type: request.kind,
          amount: sentAmount,
          to: isShield ? account?.addresses.shielded || '' : request.displayTo || request.to,
          from:
            isShield || request.fundingSource === 'transparent'
              ? account?.addresses.transparent || ''
              : account?.addresses.shielded || '',
          fromType:
            isShield || request.fundingSource === 'transparent' ? 'transparent' : 'shielded',
          memo: isShield ? 'Shielding transparent funds' : request.memo || '',
          fee: feeZec,
          timestamp: Date.now(),
          network,
          notified: false,
          ...(request.quoteBinding ? { quoteBinding: request.quoteBinding } : {})
        }
      })
      if (!isValidAddTransactionResponse(addResponse)) {
        throw new Error(
          getResponseErrorMessage(addResponse) || 'Failed to create transaction record'
        )
      }
      transactionId = addResponse.transaction.id
      setRecordedTransactionId(transactionId)
      setTransactionTimestamp(addResponse.transaction.timestamp)

      setRetryable(false)
      failureStage = 'prepare'
      const submission = await chrome.runtime.sendMessage(
        'signatures' in signed
          ? {
              type: 'SUBMIT_LEDGER_SIGNATURES',
              requestId,
              transactionId,
              signatures: signed.signatures
            }
          : {
              type: 'SUBMIT_HARDWARE_PCZT',
              requestId,
              transactionId,
              signedPcztBase64: signed.signedPcztBase64
            }
      )
      if (!submission?.success || typeof submission.txHash !== 'string') {
        setRetryable(submission?.retryable === true)
        if (submission?.completionPending === true) {
          throw new TimeoutError(TRANSACTION_PENDING_MESSAGE)
        }
        throw new Error(getResponseErrorMessage(submission) || 'Hardware transaction failed')
      }
      const hash = submission.txHash
      broadcastHash = hash

      if (
        request.quoteBinding?.provider === 'rhea-cross-chain-dex' &&
        request.quoteBinding.quoteHandle
      ) {
        try {
          await rheaSwapClient.recordTransactionSubmission(request.quoteBinding.quoteHandle, hash)
          if (transactionId) {
            await rheaSwapClient.startMonitoring({
              quoteHandle: request.quoteBinding.quoteHandle,
              accountKey,
              walletId: request.walletId,
              accountId: request.accountId,
              transactionId,
              isCrossChain: request.quoteBinding.isCrossChain === true,
              destinationAsset: request.quoteBinding.destinationAsset,
              destinationChain: request.quoteBinding.destinationChain
            })
          }
          await rheaSwapClient.reportSubmission(request.quoteBinding.quoteHandle)
        } catch (error) {
          console.warn(
            '[RHEA Swap] Hardware transaction was broadcast but reporting failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
        }
      }

      try {
        const updateResponse = await chrome.runtime.sendMessage({
          type: 'UPDATE_TRANSACTION',
          accountKey,
          transactionId,
          updates: {
            txHash: hash,
            status: 'pending',
            notified: false,
            ...(request.monitorParams?.depositAddress
              ? { depositAddress: request.monitorParams.depositAddress }
              : {})
          }
        })
        if (!updateResponse?.success) {
          throw new Error(
            getResponseErrorMessage(updateResponse) || 'Failed to update transaction record'
          )
        }
      } catch (bookkeepingError) {
        console.error('[HardwareSign] Broadcast record update failed:', bookkeepingError)
      }

      try {
        // Swaps are tracked by the cross-chain monitor; plain Zcash txs on-chain
        if (request.kind === 'swap' && request.monitorParams) {
          await chrome.runtime.sendMessage({
            type: 'START_TRANSACTION_MONITOR',
            swap: {
              ...request.monitorParams,
              amountIn: sentAmount,
              accountKey,
              walletId: request.walletId,
              accountId: request.accountId,
              transactionId
            }
          })
        } else {
          await chrome.runtime.sendMessage({
            type: 'START_ZCASH_TX_MONITOR',
            tx: {
              txHash: hash,
              accountKey,
              walletId: request.walletId,
              accountId: request.accountId,
              transactionId,
              amount: sentAmount,
              type: request.kind
            }
          })
        }
      } catch (monitorError) {
        console.error('[HardwareSign] Broadcast monitor registration failed:', monitorError)
      }

      try {
        zcashWalletRuntimeClient.requestSync()
      } catch (syncError) {
        console.error('[HardwareSign] Post-broadcast sync request failed:', syncError)
      }
      let originResultPublished = false
      if (request.reportToOrigin) {
        try {
          await publishHardwareSignResult({
            requestId,
            status: 'success',
            txHash: hash,
            accountKey,
            amount: sentAmount,
            transactionId: transactionId ?? undefined,
            completedAt: Date.now()
          })
          originResultPublished = true
        } catch (cause) {
          console.error('[HardwareSign] Failed to report result to the origin surface:', cause)
        }
      }
      recordHardwareOperationOutcome(
        request,
        requestId,
        'broadcast',
        transactionId ?? undefined,
        sentAmount
      )
      setTxHash(hash)
      setStep('success')
      if (request.reportToOrigin && originResultPublished) {
        window.setTimeout(() => void closeHardwareSignSurface(), 800)
      }
    } catch (e) {
      if (e instanceof TimeoutError && transactionId && !broadcastHash) {
        logger.warn(
          `[Hardware signing] ${vendor} submission pending: ${formatHardwareSigningError(e)}`
        )
        setError(TRANSACTION_PENDING_MESSAGE)
        setStep('pending')
        return
      }
      if (transactionId && !broadcastHash) {
        chrome.runtime
          .sendMessage({
            type: 'UPDATE_TRANSACTION',
            accountKey,
            transactionId,
            updates: { status: 'failed', notified: true }
          })
          .catch(console.error)
      }
      if (broadcastHash) {
        reportDappResult(request, { success: true, txHash: broadcastHash })
        setTxHash(broadcastHash)
        setStep('success')
        return
      }
      const classified = classifyError(e)
      const failure = toHardwarePcztError(failureStage, e)
      logger.error(
        `[Hardware signing] ${vendor} submission failed: ${formatHardwareSigningError(failure)}`
      )
      recordHardwareSignFailure(request.kind, 'broadcast')
      recordHardwareOperationOutcome(request, requestId, 'failed')
      reportDappResult(request, { success: false, error: classified.technicalMessage })
      submissionStarted.current = false
      if (!isHardwareSignRequestFresh(request)) {
        expire()
        return
      }
      setError(formatHardwareSigningError(failure))
      setStep('failed')
    }
  }

  const handleSignedScan = async (ur: UR) => {
    try {
      await submitHardwareSignature({ signedPcztBase64: bytesToBase64(parseSignedPczt(ur)) })
    } catch (cause) {
      const message = formatHardwareSigningError(cause)
      logger.error(`[Hardware signing] Keystone QR decoding failed: ${message}`)
      setScanError(message)
      setScannerKey(key => key + 1)
    }
  }

  const handleLedgerSign = async (transport: LedgerTransport) => {
    if (!ledgerPayload || !request || invalidated.current) return
    if (!isHardwareSignRequestFresh(request)) {
      expire()
      return
    }
    const controller = new AbortController()
    ledgerAbort.current = controller
    setDeviceMessage(
      transport === 'usb'
        ? 'Select your Ledger in the browser dialog'
        : 'Select your Ledger over Bluetooth'
    )
    setStep('ledger-device')
    let deviceSelected = false
    try {
      // Browser device prompts must start from the button's user gesture.
      const devicePromise = discoverLedger(transport, controller.signal)
      const device = await devicePromise
      deviceSelected = true
      controller.signal.throwIfAborted()
      const signatures = await signLedgerPczt({
        transport,
        payload: ledgerPayload,
        device,
        signal: controller.signal,
        onInteraction: () => setDeviceMessage('Review and approve on your Ledger')
      })
      controller.signal.throwIfAborted()
      if (invalidated.current) return
      if (!isHardwareSignRequestFresh(request)) {
        expire()
        return
      }
      saveLedgerTransport(request.walletId, transport)
      await submitHardwareSignature({ signatures })
    } catch (cause) {
      if (invalidated.current || controller.signal.aborted) return
      const message = formatHardwareSigningError(cause)
      if (!deviceSelected && isHardwareDeviceSelectionCancelled(cause)) {
        logger.info(`[Hardware signing] Ledger device selection cancelled: ${message}`)
        setError(null)
        setStep('ledger-review')
        return
      }
      logger.error(`[Hardware signing] Ledger device signing failed: ${message}`)
      if (
        request.fundingSource === 'transparent' &&
        !transparentInputRebuiltRef.current &&
        isLedgerTransparentInputDataError(cause)
      ) {
        transparentInputRebuiltRef.current = true
        await buildPczt(request)
        setReviewNotice(
          'Transparent inputs changed. Review the rebuilt transaction before signing.'
        )
        return
      }
      setError(message)
      setRetryable(true)
      recordHardwareSignFailure(request.kind, 'sign')
      recordHardwareOperationOutcome(request, requestId, 'failed')
      setStep('failed')
    } finally {
      if (ledgerAbort.current === controller) ledgerAbort.current = null
    }
  }

  const deviceName = vendor === 'ledger' ? 'Ledger' : vendor === 'keystone' ? 'Keystone' : null
  const operation =
    request?.kind === 'shield'
      ? 'Shield'
      : request?.kind === 'unshield'
        ? 'Unshield'
        : request?.kind === 'swap'
          ? 'Swap'
          : 'Send'
  const title = deviceName ? `${operation} with ${deviceName}` : operation
  const confidentialLedgerSwap =
    vendor === 'ledger' && request?.quoteBinding?.recipientType === 'CONFIDENTIAL_INTENTS'

  return (
    <div className="page-container page-container--tab">
      <PageHeader title={title} />

      {step === 'invalid' && (
        <CenteredNotice
          icon="lucide:alert-triangle"
          iconClass="text-warning"
          title="Request expired"
          description="This signing request is no longer available. Close this page and start again from the wallet."
          actionText="Close"
          onAction={closeHardwareSignSurface}
        />
      )}

      {step === 'building' && (
        <>
          <div className="page-content space-y-5 pt-5">
            <HardwareSigningProgress
              title={confidentialLedgerSwap ? 'Preparing Ledger swap' : 'Building transaction'}
            >
              {confidentialLedgerSwap && (
                <p role="status" className="text-center text-sm text-muted">
                  Follow any prompts to authorize with the Ethereum app.
                </p>
              )}
              {request ? (
                <HardwareTransactionSummary
                  request={request}
                  amountPending={request.maxTransfer === true && !builtAmount}
                />
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-col items-center gap-3 py-4">
                    <Skeleton className="size-12 rounded-full" />
                    <Skeleton className="h-8 w-32" />
                  </div>
                  <div className="space-y-3 rounded-lg bg-card p-4">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-3/4" />
                  </div>
                </div>
              )}
              {vendor === 'keystone' && (
                <div className="flex justify-center pt-2">
                  <Skeleton className="size-52 rounded-lg" />
                </div>
              )}
            </HardwareSigningProgress>
          </div>
          <div className="page-footer">
            <Button variant="outline" className="w-full" onClick={() => void cancelPending()}>
              Cancel
            </Button>
          </div>
        </>
      )}

      {step === 'show-qr' && request && pcztBytes && (
        <>
          <div className="page-content">
            <HardwareTransactionSummary
              request={{ ...request, amount: builtAmount ?? request.amount }}
              feeZec={feeZec}
            />
            <div className="flex flex-col items-center mt-6">
              <div className="bg-white rounded-2xl p-4">
                <AnimatedQR family="zcash" bytes={pcztBytes} size={300} />
              </div>
              <p className="text-xs text-muted text-center mt-4 max-w-[260px]">
                Scan with your Keystone, review the details on the device, then sign.
              </p>
              <p className="text-xs text-muted text-center mt-2">
                Requires Cypherpunk firmware {MIN_KEYSTONE_ZCASH_FIRMWARE_VERSION} or newer.
              </p>
            </div>
          </div>
          <div className="page-footer space-y-3">
            <Button onClick={() => setStep('scan')} className="w-full h-[45px]">
              <Icon icon="lucide:camera" width={16} height={16} className="mr-2" />
              Scan Signed Transaction
            </Button>
            <Button
              variant="outline"
              onClick={() => void cancelPending()}
              className="w-full h-[45px]"
            >
              Cancel
            </Button>
          </div>
        </>
      )}

      {step === 'ledger-review' && request && ledgerPayload && (
        <>
          <div className="page-content pt-5">
            <HardwareTransactionSummary
              request={{ ...request, amount: builtAmount ?? request.amount }}
              feeZec={feeZec}
              ledgerDisplayAddress={ledgerDisplayAddress ?? undefined}
            />
            <p className="mt-4 text-xs text-muted text-center">
              {confidentialLedgerSwap ? 'Open the Ledger Zcash app' : 'Requires Ledger Zcash app'}{' '}
              {minimumLedgerZcashAppVersion(
                ledgerZcashTransactionBranchId(ledgerPayload.transaction)
              )}{' '}
              or newer.
            </p>
            {reviewNotice && (
              <p role="status" className="mt-4 text-sm text-warning">
                {reviewNotice}
              </p>
            )}
          </div>
          <div className="page-footer space-y-2">
            {(['usb', 'bluetooth'] as const)
              .filter(
                transport => transport === 'usb' || ledgerSupportsBluetooth(ledgerDeviceModel)
              )
              .sort((a, b) =>
                a === preferredLedgerTransport ? -1 : b === preferredLedgerTransport ? 1 : 0
              )
              .map((transport, index) => (
                <Button
                  key={transport}
                  className="w-full"
                  variant={index === 0 ? undefined : 'outline'}
                  onClick={() => void handleLedgerSign(transport)}
                >
                  <Icon
                    icon={transport === 'usb' ? 'lucide:usb' : 'lucide:bluetooth'}
                    width={16}
                    height={16}
                    className="mr-2"
                  />
                  Sign via {transport === 'usb' ? 'USB' : 'Bluetooth'}
                </Button>
              ))}
            <Button className="w-full" variant="ghost" onClick={() => void cancelPending()}>
              Cancel
            </Button>
          </div>
        </>
      )}

      {step === 'ledger-device' && (
        <>
          <div className="page-content flex flex-col items-center justify-center gap-4 text-center">
            <Icon
              icon="lucide:loader-2"
              width={32}
              height={32}
              className="animate-spin text-primary"
            />
            <p className="text-sm">{deviceMessage}</p>
          </div>
          <div className="page-footer">
            <Button variant="outline" className="w-full" onClick={() => void cancelPending()}>
              Cancel
            </Button>
          </div>
        </>
      )}

      {step === 'scan' && (
        <>
          <div className="page-content">
            <p className="text-sm text-muted text-center mb-4">
              On your Keystone, tap "Get Signature" and scan the QR code it displays.
            </p>
            <QRScanner key={scannerKey} onScan={handleSignedScan} />
            {scanError && <p className="text-xs text-danger text-center mt-3">{scanError}</p>}
          </div>
          <div className="page-footer">
            <Button
              variant="outline"
              onClick={() => setStep('show-qr')}
              className="w-full h-[45px]"
            >
              Back to QR Code
            </Button>
          </div>
        </>
      )}

      {step === 'broadcasting' && request && (
        <div className="page-content space-y-5 pt-5">
          <HardwareSigningProgress title="Finalizing transaction">
            <HardwareTransactionSummary
              request={{ ...request, amount: builtAmount ?? request.amount }}
              feeZec={feeZec}
              ledgerDisplayAddress={ledgerDisplayAddress ?? undefined}
            />
          </HardwareSigningProgress>
        </div>
      )}

      {(step === 'success' || step === 'pending') && request && (
        <div className="flex flex-1 flex-col w-full max-w-[440px] mx-auto min-h-0">
          <StandardTransactionResult
            step={resultView.step}
            shield={request.kind === 'shield'}
            amount={builtAmount ?? request.amount}
            error={error}
            toAddress={request.kind === 'shield' ? undefined : request.displayTo || request.to}
            showTo={request.kind !== 'shield'}
            txHash={resultView.txHash}
            timestamp={resultView.timestamp}
            customTitle={resultCopy.title}
            customDescription={resultCopy.description}
            onDone={closeHardwareSignSurface}
            onCancel={resultView.step === 'failed' ? closeHardwareSignSurface : undefined}
          />
        </div>
      )}

      {step === 'failed' && (
        <CenteredNotice
          icon="lucide:x-circle"
          iconClass="text-danger"
          title={retryable ? failedCopy.title : `Cannot Sign with ${deviceName}`}
          description={error || failedCopy.description}
          actionText="Close"
          onRetry={retryable ? () => request && buildPczt(request) : undefined}
          onAction={closeHardwareSignSurface}
          secondaryText={retryable ? 'Close' : undefined}
          onSecondary={retryable ? closeHardwareSignSurface : undefined}
        />
      )}
    </div>
  )
}
