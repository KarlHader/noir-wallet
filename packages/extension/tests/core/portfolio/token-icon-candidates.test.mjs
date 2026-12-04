import { test } from 'node:test'
import { expect } from '@playwright/test'

import { getTokenIconCandidates } from '../../../src/popup/services/token-icon-candidates.ts'
import {
  clearTokenIconUrlFailure,
  hasTokenIconUrlFailed,
  recordTokenIconUrlFailure
} from '../../../src/popup/services/token-icon-failure-cache.ts'

test('leaves native assets without metadata images to the neutral placeholder', () => {
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'btc',
        contractAddress: null,
        icon: null
      }
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'avax',
        contractAddress: null,
        icon: null
      }
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'btc',
        icon: null
      }
    })
  ).toEqual([])
})

test('keeps provider and supplied CoinGecko metadata in order', () => {
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'btc',
        contractAddress: null,
        icon: 'https://tokens.example/btc.png'
      }
    })
  ).toEqual(['https://tokens.example/btc.png'])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'eth',
        contractAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        icon: null,
        coingeckoIcon:
          'https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694'
      }
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694'])
})

test('does not derive contract image URLs and accepts supplied CoinGecko metadata', () => {
  const retiredUrl = 'https://assets-cdn.trustwallet.com/blockchains/ethereum/info/logo.png'
  for (const icon of [
    retiredUrl,
    'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/info/logo.png',
    `https://history.example/token-icon?source=${encodeURIComponent(retiredUrl)}`
  ]) {
    expect(getTokenIconCandidates({ icon, token: { icon, blockchain: 'eth' } })).toEqual([])
  }
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'sol',
        contractAddress: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
        icon: null
      }
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'fogo',
        contractAddress: 'token-address',
        icon: null,
        coingeckoIcon:
          'https://coin-images.coingecko.com/coins/images/54725/large/fogo.png?1749218789'
      }
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/54725/large/fogo.png?1749218789'])
})

test('ignores stale bundled icon URLs in persisted token metadata', () => {
  const assetId = 'eip155:1/slip44:60'
  const [primaryIcon] = getTokenIconCandidates({ assetId })
  const bundledIcon = 'https://coin-images.coingecko.com/coins/images/279/large/ethereum.png'
  expect(
    getTokenIconCandidates({
      assetId,
      icon: '/icons/chains/ethereum.svg',
      token: { blockchain: 'eth', contractAddress: null, icon: 'chrome-extension://old/eth.svg' },
      bundledIcon
    })
  ).toEqual([primaryIcon, bundledIcon])
})

test('uses trusted built-in native assets only for a branded fallback', () => {
  expect(
    getTokenIconCandidates({
      assetId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
      blockchain: 'solana'
    })
  ).toHaveLength(1)

  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/slip44:397',
      blockchain: 'near'
    })
  ).toHaveLength(1)

  expect(
    getTokenIconCandidates({
      assetId:
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      blockchain: 'sol'
    })
  ).toEqual([])

  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/nep141:token%5Fcontract.near',
      blockchain: 'near'
    })
  ).toEqual([])
})

test('prefers the bundled native NEAR icon over provider artwork', () => {
  const providerIcon =
    'https://ref-new-1.s3.amazonaws.com/token/7ed44e2efd01104e008d40a3a2269240.jpg'
  const bundledNear =
    'https://coin-images.coingecko.com/coins/images/10365/large/near.jpg?1696510367'
  const token = {
    blockchain: 'near',
    contractAddress: 'wrap.near',
    icon: providerIcon
  }

  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/slip44:397',
      icon: providerIcon,
      token
    })[0]
  ).toBe(bundledNear)
  expect(
    getTokenIconCandidates({
      assetId: 'nep141:wrap.near',
      icon: 'https://ref-new-1.s3.amazonaws.com/token/30c6d25381569047197b438656d22c7b.jpg',
      token
    })[0]
  ).toBe(bundledNear)
  expect(
    getTokenIconCandidates({
      assetId: 'near:mainnet/nep141:wrap.near',
      icon: providerIcon,
      token
    })[0]
  ).toBe(providerIcon)
})

test('uses a cached CoinGecko metadata icon without deriving another image URL', () => {
  expect(
    getTokenIconCandidates({
      assetId:
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      blockchain: 'sol',
      icon: 'https://coin-images.coingecko.com/coins/images/6319/large/usdc.png'
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/6319/large/usdc.png'])
})

test('does not load token icons directly from public IPFS gateways', () => {
  expect(
    getTokenIconCandidates({
      token: {
        blockchain: 'sol',
        contractAddress: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
        icon: 'https://ipfs.io/ipfs/bafy-token/icon.png',
        coingeckoIcon: 'https://coin-images.coingecko.com/coins/images/1/large/token.png'
      }
    })
  ).toEqual(['https://coin-images.coingecko.com/coins/images/1/large/token.png'])
})

test('shares failed icon URLs across component instances and retries them after expiry', () => {
  const url = 'https://tokens.example/missing.png'
  clearTokenIconUrlFailure(url)
  recordTokenIconUrlFailure(url, 1_000)
  expect(hasTokenIconUrlFailed(url, 1_001)).toBe(true)
  expect(hasTokenIconUrlFailed(url, 5 * 60 * 1000 + 1_001)).toBe(false)
})
