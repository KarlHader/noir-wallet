/** The one-time introduction of Nym routing on the home page. */

export const NYM_INTRO_NOTICE_STORAGE_KEY = 'nym_intro_notice_shown'
export const NYM_INTRO_IMAGE_URL = 'https://assets.zknoir.com/images/nym-ad-bg.svg'

export async function readNymIntroNoticeShown(): Promise<boolean> {
  const stored = await chrome.storage.local.get(NYM_INTRO_NOTICE_STORAGE_KEY)
  return stored[NYM_INTRO_NOTICE_STORAGE_KEY] === true
}

export async function markNymIntroNoticeShown(): Promise<void> {
  await chrome.storage.local.set({ [NYM_INTRO_NOTICE_STORAGE_KEY]: true })
}
