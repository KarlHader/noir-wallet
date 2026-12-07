import { useState } from 'react'
import { QuoteFeeAmount } from './QuoteFeeAmount'
import type { RheaSwapToken } from '@/core/services/rhea-swap'
import { formatChainName, formatInsufficientBalance, formatSymbol } from '@/lib/format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { ChainSelector, type ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { getSwapQuoteNotice } from '@/popup/services/swap-quote-error-message'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { RouteProviderLabel } from './RouteProviderLabel'
import { SendRouteInfoCard, SendFormActions } from './SendInputCards'
import { SendFormSlot } from './SendFormLayout'

interface CrossChainSendFormViewProps {
  readonly shareForm: boolean
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly destinationOptions: readonly ChainSelectorOption[]
  readonly selectedDestinationChainId?: string | null
  readonly onSelectDestination: (chainId: string) => void
  readonly amount: string
  readonly estimatedOut: string
  readonly routeCost?: string | null
  readonly appFee?: { readonly sourceAmountRaw: string; readonly bps: number }
  readonly recipient: string
  readonly spendableBalance: string
  readonly onSelectSourceAsset?: () => void
  readonly initializing?: boolean
  readonly destinationNameFallback?: string
  readonly sourceSymbolFallback?: string
  readonly sourceNetworkNameFallback?: string
  readonly isQuoting: boolean
  readonly quoteError?: string | null
  readonly recipientError?: string | null
  readonly catalogError: boolean
  readonly sourceAssetsLoading: boolean
  readonly destinationAssetsLoading: boolean
  readonly destinationNetworksLoading?: boolean
  readonly hasInsufficientFunds: boolean
  readonly maxDisabled: boolean
  readonly maxDisabledReason?: string
  readonly canGetQuote: boolean
  readonly actionLoading: boolean
  readonly providerName?: string
  readonly routerName?: string
  readonly onAmountChange: (value: string) => void
  readonly onMaxClick?: () => void
  readonly onRecipientChange: (value: string) => void
  readonly onSelectRecipient?: () => void
  readonly onRetryCatalog: () => void
  readonly onRetryQuote?: () => void
  readonly onReview: () => void
}

export function CrossChainSendFormView({
  shareForm,
  tokenIn,
  tokenOut,
  destinationOptions,
  selectedDestinationChainId,
  onSelectDestination,
  amount,
  estimatedOut,
  routeCost,
  appFee,
  recipient,
  spendableBalance,
  onSelectSourceAsset,
  initializing = false,
  destinationNameFallback,
  sourceSymbolFallback,
  sourceNetworkNameFallback,
  isQuoting,
  quoteError,
  recipientError,
  catalogError,
  sourceAssetsLoading,
  destinationAssetsLoading,
  destinationNetworksLoading = false,
  hasInsufficientFunds,
  maxDisabled,
  maxDisabledReason,
  canGetQuote,
  actionLoading,
  providerName,
  routerName,
  onAmountChange,
  onMaxClick,
  onRecipientChange,
  onSelectRecipient,
  onRetryCatalog,
  onRetryQuote,
  onReview
}: CrossChainSendFormViewProps) {
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const sourceSymbol = formatSymbol(tokenIn?.symbol) || sourceSymbolFallback || 'Token'
  const quoteNotice = getSwapQuoteNotice(quoteError)
  const destinationId = selectedDestinationChainId ?? tokenOut?.rheaChainId ?? null
  const destination = destinationOptions.find(option => option.id === destinationId)
  const destinationName =
    destination?.name ??
    destinationNameFallback ??
    (tokenOut ? formatChainName(tokenOut.blockchain) : 'Select network')

  return (
    <>
      <SendFormSlot
        inline={!shareForm}
        adapter={{
          recipient: {
            id: 'cross-chain-send-recipient',
            value: recipient,
            onChange: onRecipientChange,
            placeholder: 'Enter address',
            readOnly: initializing,
            invalid: Boolean(recipientError),
            onSelectRecipient,
            notice: recipientError ? { message: recipientError } : null,
            network: {
              name: destinationName,
              icon: destination?.icon ?? tokenOut?.blockchain ?? destinationNameFallback,
              onSelect: () => setNetworkPickerOpen(true),
              disabled:
                initializing || (destinationAssetsLoading && destinationOptions.length === 0)
            }
          },
          amount: {
            ariaLabel: `${sourceSymbol} amount`,
            value: amount,
            onChange: onAmountChange,
            disabled: initializing || sourceAssetsLoading,
            invalid: hasInsufficientFunds,
            notice: hasInsufficientFunds
              ? { message: formatInsufficientBalance(tokenIn?.symbol), tone: 'warning' }
              : null
          },
          asset: {
            assetId: tokenIn?.assetId,
            symbol: sourceSymbol,
            icon: tokenIn?.icon ?? undefined,
            networkName: tokenIn
              ? formatChainName(tokenIn.blockchain)
              : (sourceNetworkNameFallback ?? ''),
            blockchain: tokenIn?.blockchain ?? sourceNetworkNameFallback,
            onSelectAsset: onSelectSourceAsset
          },
          balance: { value: spendableBalance },
          maximum: {
            onClick: onMaxClick,
            disabled: initializing || !onMaxClick || maxDisabled,
            title: maxDisabled ? maxDisabledReason : 'Max'
          }
        }}
        globalNotice={
          catalogError
            ? { message: 'Unable to load assets', onRetry: onRetryCatalog }
            : !recipientError && !hasInsufficientFunds && !isQuoting && quoteError
              ? {
                  message: quoteNotice ?? quoteError,
                  tone: quoteNotice ? 'muted' : onRetryQuote ? 'warning' : 'error',
                  onRetry: onRetryQuote
                }
              : null
        }
        footer={
          <SendFormActions
            onContinue={onReview}
            disabled={initializing || !canGetQuote || hasInsufficientFunds || isQuoting}
            loading={actionLoading || isQuoting}
          />
        }
      >
        <SendRouteInfoCard
          provider={
            !isQuoting && providerName ? (
              <RouteProviderLabel router={providerName} routerName={routerName} />
            ) : (
              '—'
            )
          }
          fee={
            !isQuoting && tokenIn && appFee?.bps ? (
              <QuoteFeeAmount
                {...appFee}
                decimals={tokenIn.decimals}
                symbol={sourceSymbol}
                fallbackAmount={routeCost}
              />
            ) : isQuoting || routeCost === undefined ? (
              '—'
            ) : routeCost === null ? (
              'Unavailable'
            ) : (
              <AmountDisplay value={routeCost} symbol={sourceSymbol} profile="fee" />
            )
          }
          estimatedReceive={
            !isQuoting && tokenOut && estimatedOut
              ? { value: estimatedOut, symbol: formatSwapReceiveSymbol(tokenOut) || sourceSymbol }
              : undefined
          }
        />
      </SendFormSlot>
      <ChainSelector
        open={networkPickerOpen}
        onOpenChange={setNetworkPickerOpen}
        options={destinationOptions}
        enabledFirst
        loading={destinationNetworksLoading}
        allowSelectionWhileLoading
        selectedId={destinationId}
        onSelect={onSelectDestination}
      />
    </>
  )
}
