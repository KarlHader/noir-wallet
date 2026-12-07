import type { MessageCatalog } from './messages'

export const portfolioMessages = {
  total: ['Total', '합계', '總計'],
  public: ['Public', '공개', '公開'],
  receive: ['Receive', '받기', '接收'],
  retry: ['Retry', '다시 시도', '重試'],
  tryAgain: ['Try again', '다시 시도', '再試一次'],
  openMenu: ['Open menu', '메뉴 열기', '開啟選單'],
  menu: ['Menu', '메뉴', '選單'],
  accounts: ['Accounts', '계정', '帳戶'],
  dappConnections: ['DApp connections', 'DApp 연결', 'DApp 連線'],
  settings: ['Settings', '설정', '設定'],
  tokens: ['Tokens', '토큰', '代幣'],
  activity: ['Activity', '활동', '活動'],
  loadAddressesFailed: [
    'Unable to load account addresses',
    '계정 주소를 불러올 수 없습니다',
    '無法載入帳戶地址'
  ],
  receiveLoadAddressesFailed: [
    'Unable to load account addresses.',
    '계정 주소를 불러올 수 없습니다.',
    '無法載入帳戶地址。'
  ],
  addNetworks: ['Add More Networks', '네트워크 추가', '新增網路'],
  addNow: ['Add now', '지금 추가', '立即新增'],
  moreNetworks: [
    'Ethereum, BNB Chain, Base and more…',
    'Ethereum, BNB Chain, Base 등…',
    'Ethereum、BNB Chain、Base 等…'
  ],
  balanceHidden: ['Balance hidden', '잔액 숨김', '餘額已隱藏'],
  walletBalances: ['Wallet balances', '지갑 잔액', '錢包餘額'],
  showBalances: ['Show balances', '잔액 표시', '顯示餘額'],
  hideBalances: ['Hide balances', '잔액 숨기기', '隱藏餘額'],
  walletBalanceMode: ['Wallet balance mode', '지갑 잔액 모드', '錢包餘額模式'],
  namedBalance: ['{name} balance', '{name} 잔액', '{name}餘額'],
  portfolio: ['Portfolio', '자산 현황', '資產總覽'],
  loadingPortfolio: ['Loading portfolio', '자산 현황 불러오는 중', '正在載入資產總覽'],
  loadPortfolioFailed: [
    'Unable to load portfolio',
    '자산 현황을 불러올 수 없습니다',
    '無法載入資產總覽'
  ],
  filterNetworks: ['Filter portfolio by network', '네트워크로 자산 필터링', '依網路篩選資產'],
  portfolioDataSyncing: [
    'Portfolio data is syncing',
    '자산 데이터를 동기화하는 중',
    '正在同步資產資料'
  ],
  portfolioSyncing: ['Syncing portfolio', '자산 현황 동기화 중', '正在同步資產總覽'],
  syncing: ['Syncing', '동기화 중', '同步中'],
  portfolioView: ['Portfolio view', '자산 보기 방식', '資產檢視方式'],
  viewByToken: ['View by token', '토큰별로 보기', '依代幣檢視'],
  showTokenView: ['Show token view', '토큰 보기 표시', '顯示代幣檢視'],
  viewByNetwork: ['View by network', '네트워크별로 보기', '依網路檢視'],
  showChainView: ['Show chain view', '네트워크 보기 표시', '顯示網路檢視'],
  portfolioOptions: ['Portfolio options', '자산 현황 옵션', '資產總覽選項'],
  manageTokens: ['Manage tokens', '토큰 관리', '管理代幣'],
  refreshList: ['Refresh list', '목록 새로 고침', '重新整理清單'],
  noNetworks: ['No networks available', '사용 가능한 네트워크 없음', '沒有可用的網路'],
  noNetworkSelected: ['No network selected', '선택한 네트워크 없음', '尚未選擇網路'],
  noAssets: ['No assets found', '자산 없음', '找不到資產'],
  noNetworkAssets: ['No assets on this network', '이 네트워크에 자산이 없습니다', '此網路沒有資產'],
  viewDetailsOnNetwork: [
    'View {symbol} details on {network}',
    '{network}의 {symbol} 상세 보기',
    '查看 {network} 上的 {symbol} 詳細資料'
  ],
  collapseLowValue: ['Collapse low value assets', '소액 자산 접기', '收合低價值資產'],
  expandLowValue: ['Expand low value assets', '소액 자산 펼치기', '展開低價值資產'],
  lowValue: ['Low value', '소액 자산', '低價值資產'],
  namedPortfolio: ['{name} portfolio', '{name} 자산 현황', '{name} 資產總覽'],
  collapseNetworkTokens: ['Collapse {name} tokens', '{name} 토큰 접기', '收合 {name} 代幣'],
  expandNetworkTokens: ['Expand {name} tokens', '{name} 토큰 펼치기', '展開 {name} 代幣'],
  networkTokenBalances: ['{name} token balances', '{name} 토큰 잔액', '{name} 代幣餘額'],
  collapse: ['Collapse', '접기', '收合'],
  viewMore: ['View more', '더 보기', '查看更多'],
  collapseTokenNetworks: ['Collapse {name} networks', '{name} 네트워크 접기', '收合 {name} 網路'],
  expandTokenNetworks: ['Expand {name} networks', '{name} 네트워크 펼치기', '展開 {name} 網路'],
  tokenNetworkBalances: ['{name} network balances', '{name} 네트워크별 잔액', '{name} 各網路餘額'],
  assetDetails: ['Asset details', '자산 상세 정보', '資產詳情'],
  loadingAsset: ['Loading asset', '자산 불러오는 중', '正在載入資產'],
  assetUnavailable: ['Asset unavailable', '자산을 확인할 수 없음', '無法取得資產'],
  refreshAssetFailed: [
    'This asset could not be refreshed. Check your connection.',
    '이 자산을 새로 고칠 수 없습니다. 연결 상태를 확인하세요.',
    '無法重新整理此資產。請檢查網路連線。'
  ],
  assetNotInAccount: [
    'This asset is not available for the active Wallet and Account.',
    '현재 지갑과 계정에서 이 자산을 사용할 수 없습니다.',
    '目前的錢包與帳戶無法使用此資產。'
  ],
  addressCopied: ['Address copied', '주소를 복사했습니다', '已複製地址'],
  tokenDetails: ['Token details', '토큰 상세 정보', '代幣詳情'],
  network: ['Network', '네트워크', '網路'],
  contractAddress: ['Contract address', '컨트랙트 주소', '合約地址'],
  copyContractAddress: ['Copy contract address', '컨트랙트 주소 복사', '複製合約地址'],
  balanceView: ['Balance view', '잔액 보기 방식', '餘額檢視方式'],
  accountBalances: ['Account balances', '계정 잔액', '帳戶餘額'],
  transparent: ['Transparent', '투명', '透明'],
  balanceBreakdown: ['Balance breakdown', '잔액 내역', '餘額明細'],
  balance: ['Balance', '잔액', '餘額'],
  pending: ['Pending', '대기 중', '待確認'],
  address: ['Address', '주소', '地址'],
  loadingAddresses: ['Loading addresses', '주소 불러오는 중', '正在載入地址'],
  noAccount: ['No account available', '사용 가능한 계정 없음', '沒有可用的帳戶'],
  account: ['Account', '계정', '帳戶'],
  searchNetwork: ['Search Network', '네트워크 검색', '搜尋網路'],
  noMatchingNetworks: ['No matching networks', '일치하는 네트워크 없음', '找不到符合的網路'],
  accountNetworkAddresses: [
    'Account network addresses',
    '계정의 네트워크별 주소',
    '帳戶的各網路地址'
  ],
  noEnabledNetworkAddresses: [
    'No enabled network addresses are available for this account.',
    '이 계정에 활성화된 네트워크 주소가 없습니다.',
    '此帳戶沒有已啟用的網路地址。'
  ],
  loadAccountAddressesFailed: [
    'Unable to load addresses for this account.',
    '이 계정의 주소를 불러올 수 없습니다.',
    '無法載入此帳戶的地址。'
  ],
  otherChains: ['Other chains', '다른 체인', '其他鏈'],
  otherChainsAddressMode: [
    'Other chains address mode',
    '다른 체인의 주소 모드',
    '其他鏈的地址模式'
  ],
  copy: ['Copy', '복사', '複製'],
  copied: ['Copied', '복사됨', '已複製'],
  copyAddress: ['Copy address', '주소 복사', '複製地址'],
  showQr: ['Show QR code', 'QR 코드 표시', '顯示 QR Code'],
  copyTypedAddress: [
    'Copy {network} {type} address',
    '{network} {type} 주소 복사',
    '複製 {network} {type}地址'
  ],
  showTypedAddressQr: [
    'Show {network} {type} address QR code',
    '{network} {type} 주소 QR 코드 표시',
    '顯示 {network} {type}地址的 QR Code'
  ],
  typedAddress: ['{network} {type} address', '{network} {type} 주소', '{network} {type}地址'],
  namedAddressQr: ['{name} address QR code', '{name} 주소 QR 코드', '{name} 地址的 QR Code'],
  receivingAddress: ['Receiving Address', '받는 주소', '收款地址'],
  closeReceivingAddress: ['Close receiving address', '받는 주소 닫기', '關閉收款地址'],
  publicAddressWarning: [
    'This address and its activity are publicly visible on-chain.',
    '이 주소와 활동은 온체인에 공개됩니다.',
    '此地址及其活動可在鏈上公開查看。'
  ],
  scanToReceive: [
    'Scan this code to receive funds.',
    '자금을 받으려면 이 코드를 스캔하세요.',
    '掃描此 QR Code 即可接收資金。'
  ],
  addressTypeTransparent: ['transparent', '투명', '透明'],
  addressTypeMixed: ['mixed', '혼합', '混合'],
  addressModePublic: ['public', '공개', '公開'],
  loadingPortfolioBalances: [
    'Loading balances from enabled networks.',
    '활성 네트워크의 잔액을 불러오는 중입니다.',
    '正在載入已啟用網路的餘額。'
  ],
  loadingActivity: ['Loading activity', '활동 불러오는 중', '正在載入活動'],
  recentActivity: ['Recent activity', '최근 활동', '近期活動'],
  more: ['More', '더 보기', '更多'],
  moreActivityOnExplorer: [
    'More activity on the block explorer',
    '블록 탐색기에서 활동 더 보기',
    '在區塊鏈瀏覽器查看更多活動'
  ]
} as const satisfies MessageCatalog

export type PortfolioTranslator = (
  key: keyof typeof portfolioMessages,
  values?: Readonly<Record<string, string>>
) => string
