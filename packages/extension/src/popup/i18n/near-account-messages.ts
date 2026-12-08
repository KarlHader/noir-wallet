import type { MessageCatalog } from './messages'

/** NEAR account copy in English, Korean, and Traditional Chinese. */
export const nearAccountMessages = {
  accountKind: ['Account type', '계정 유형', '帳戶類型'],
  named: ['Named', '이름', '具名'],
  implicit: ['Implicit', '암시적', '隱式'],
  accountList: ['NEAR accounts', 'NEAR 계정', 'NEAR 帳戶'],
  accountLabel: ['Account {number}', '계정 {number}', '帳戶 {number}'],
  nearBalance: ['{amount} NEAR', '{amount} NEAR', '{amount} NEAR'],
  createNamed: ['Create named account', '이름 계정 만들기', '建立具名帳戶'],
  importSelected: ['Import {count}', '{count}개 가져오기', '匯入 {count} 個'],
  importManually: ['Import manually', '직접 가져오기', '手動匯入'],
  createAccount: ['Create NEAR account', 'NEAR 계정 만들기', '建立 NEAR 帳戶'],
  checking: ['Checking', '확인 중', '檢查中'],
  available: ['Available', '사용 가능', '可使用'],
  taken: ['Taken', '사용 중', '已被使用'],
  invalid: ['Invalid', '올바르지 않음', '無效'],
  create: ['Create', '만들기', '建立'],
  useImplicit: ['Use implicit account', '암시적 계정 사용', '使用隱式帳戶'],
  rateLimited: [
    'Too many attempts. Try again later.',
    '시도 횟수가 너무 많습니다. 나중에 다시 시도하세요.',
    '嘗試次數過多，請稍後再試。'
  ],
  creationPaused: [
    'Account creation is paused.',
    '계정 생성이 일시 중지되었습니다.',
    '帳戶建立已暫停。'
  ],
  loading: ['Loading', '불러오는 중', '載入中'],
  retry: ['Retry', '다시 시도', '重試'],
  accountId: ['Account ID', '계정 ID', '帳戶 ID'],
  addAccount: ['Add', '추가', '新增'],
  refresh: ['Refresh', '새로고침', '重新整理'],
  discoveryFailed: [
    'Could not load NEAR accounts.',
    'NEAR 계정을 불러오지 못했습니다.',
    '無法載入 NEAR 帳戶。'
  ],
  continueImplicit: ['Continue with implicit account', '암시적 계정으로 계속', '繼續使用隱式帳戶'],
  checkFailed: ['Could not check this name.', '이름을 확인하지 못했습니다.', '無法檢查這個名稱。'],
  createFailed: [
    'Could not create this account.',
    '계정을 만들지 못했습니다.',
    '無法建立這個帳戶。'
  ],
  stillCreating: [
    'This name is still being created.',
    '이 이름은 아직 생성 중입니다.',
    '這個名稱仍在建立中。'
  ],
  walletNameRequired: ['Enter a wallet name.', '지갑 이름을 입력하세요.', '請輸入錢包名稱。']
} as const satisfies MessageCatalog
