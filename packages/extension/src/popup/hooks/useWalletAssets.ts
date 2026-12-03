import { useWalletStore } from '@/store/wallet-store'
import { useAssetPrices } from './useAssetPrices'
import { usePortfolioSnapshot } from './usePortfolioSnapshot'

export function useWalletAssets(
  walletId: string | null,
  accountId: string | null,
  options?: Parameters<typeof usePortfolioSnapshot>[2]
) {
  const network = useWalletStore(state => state.currentNetwork)
  const portfolio = usePortfolioSnapshot(walletId, accountId, options)
  const prices = useAssetPrices(network)
  return { ...portfolio, prices }
}
