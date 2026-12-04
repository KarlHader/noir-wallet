import { formatFiatAmount, formatTokenPrice, formatTokenQuantity } from '@/lib/number-format'
import { formatShieldSymbol } from '@/lib/format'
import {
  getNearConfidentialIconChain,
  type NearConfidentialHolding
} from '@/core/portfolio/near-confidential-holdings'
import type { PortfolioChainView } from '@/core/portfolio'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { PortfolioUnitPrice } from './PortfolioUnitPrice'

export function NearConfidentialHoldingRow({
  entry,
  balancesHidden,
  chain,
  iconChain,
  showMarketPrice = false,
  showQuantitySymbol = true,
  pricesLoading = false,
  onClick
}: {
  readonly entry: NearConfidentialHolding
  readonly balancesHidden: boolean
  readonly chain?: PortfolioChainView['chain']
  readonly iconChain?: string
  readonly showMarketPrice?: boolean
  readonly showQuantitySymbol?: boolean
  readonly pricesLoading?: boolean
  readonly onClick?: () => void
}) {
  const { asset } = entry
  const symbol = formatShieldSymbol(asset.symbol) || 'Unknown token'
  const price = entry.priceUsd ? formatTokenPrice(entry.priceUsd, { showSign: true }) : '—'
  const content = (
    <>
      <TokenIcon
        assetId={asset.assetId ?? asset.protocolAssetId}
        symbol={symbol}
        icon={asset.iconUrl}
        blockchain={
          getNearConfidentialIconChain(asset) ??
          iconChain ??
          (chain ? resolveChainIconAlias(chain.family, chain.displayName, chain.id) : undefined)
        }
        size={36}
        className="shrink-0"
      />
      <div className="min-w-0 flex-1 text-left">
        <span className="block truncate text-base font-medium" title={symbol}>
          {symbol}
        </span>
        <div title={entry.identityLabel ? asset.protocolAssetId : undefined}>
          {showMarketPrice && asset.symbol ? (
            <PortfolioUnitPrice
              price={entry.priceUsd}
              percent24h={entry.marketChange?.percent24h}
              changeFreshness={entry.marketChange?.freshness}
              loading={pricesLoading}
            />
          ) : (
            <span
              className="block truncate text-xs text-muted"
              title={asset.symbol ? undefined : asset.tokenId}
            >
              {asset.symbol ? (entry.identityLabel ?? price) : asset.tokenId}
            </span>
          )}
        </div>
      </div>
      <span className="min-w-0 max-w-[45%] text-right">
        {!balancesHidden && entry.amount !== null && entry.fiat === null && pricesLoading ? (
          <Skeleton className="ml-auto h-4 w-16" />
        ) : (
          <span className="block break-all text-base font-medium">
            {balancesHidden
              ? '••••'
              : entry.amount === null
                ? '—'
                : formatFiatAmount(entry.fiat ?? '0', { showSign: true })}
          </span>
        )}
        <span className="block break-all text-xs text-muted">
          {balancesHidden
            ? '••••'
            : entry.amount === null
              ? '—'
              : `${formatTokenQuantity(entry.amount)}${showQuantitySymbol ? ` ${symbol}` : ''}`}
        </span>
      </span>
    </>
  )
  const className = 'flex min-h-[72px] w-full min-w-0 items-center gap-3 px-4 py-2.5'
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className={`${className} wallet-interactive hover:bg-white/[0.05] active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary`}
    >
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  )
}
