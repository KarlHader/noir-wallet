import type { MessageCatalog } from './messages'

export const shellMessages = {
  back: ['Back', '뒤로', '返回'],
  close: ['Close', '닫기', '關閉'],
  copy: ['Copy', '복사', '複製'],
  copied: ['Copied', '복사됨', '已複製'],
  copyFailed: ['Could not copy', '복사하지 못했습니다', '無法複製'],
  walletUnavailable: ['Wallet unavailable', '지갑을 사용할 수 없음', '錢包無法使用'],
  networkStartupFailed: [
    'Noir Wallet could not load its network settings. Close and reopen the wallet to try again.',
    'Noir Wallet이 네트워크 설정을 불러오지 못했습니다. 지갑을 닫았다가 다시 열어 주세요.',
    'Noir Wallet 無法載入網路設定。請關閉並重新開啟錢包。'
  ],
  sidebar: ['Sidebar', '사이드바', '側邊欄'],
  sidebarMode: ['Side panel mode', '사이드바 모드', '側邊欄模式'],
  displayModeUnchanged: [
    'Display mode unchanged.',
    '표시 모드를 변경하지 못했습니다.',
    '無法變更顯示模式。'
  ]
} as const satisfies MessageCatalog
