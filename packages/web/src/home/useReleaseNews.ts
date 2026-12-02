/**
 * The home page's news about the latest wallet release, both counted from its publication on
 * GitHub: the update mark on the "Try the extension" pill (24 hours) and the note above the hero
 * headline (7 days). GitHub is asked only in the days around the release's CHANGELOG.md date, once
 * per release; the answer is kept in this browser (lib/storage.ts), so a returning visitor sees
 * the note on the first paint. Nothing about the visitor is sent.
 */
import { useEffect, useState } from 'react'
import { readStored, writeStored } from '../lib/storage'
import {
  RELEASE_NEWS_MS,
  UPDATE_MARK_MS,
  isNewRelease,
  mayBeNewRelease,
  publishedAtOf,
  type LatestRelease
} from './releases'

const STORAGE_KEY = 'site.release-published.v1'
// setTimeout's longest delay
const MAX_DELAY = 2_147_483_647

export interface ReleaseNews {
  /** The update mark on the "Try the extension" pill */
  readonly mark: boolean
  /** The note above the hero headline */
  readonly note: boolean
  /** GitHub has not answered yet while the note may apply; the hero keeps the note's place */
  readonly checking: boolean
}

interface Published {
  readonly version: string
  readonly publishedAt: number
}

function parsePublished(value: unknown): Published | null {
  if (typeof value !== 'object' || value === null) return null
  const { version, publishedAt } = value as Record<string, unknown>
  if (typeof version !== 'string' || typeof publishedAt !== 'number') return null
  if (!Number.isFinite(publishedAt)) return null
  return { version, publishedAt }
}

function releaseUrl(version: string): string {
  const repository = new URL(__WALLET_REPOSITORY_URL__).pathname.replace(/^\/+|\/+$/g, '')
  return `https://api.github.com/repos/${repository}/releases/tags/v${encodeURIComponent(version)}`
}

/** What is known before anything is fetched: nothing to ask, the answer from an earlier visit, or a question for GitHub */
function firstGuess(latest: LatestRelease): { publishedAt: number | null; checking: boolean } {
  if (!mayBeNewRelease(latest.date, Date.now(), RELEASE_NEWS_MS)) {
    return { publishedAt: null, checking: false }
  }
  const known = readStored(STORAGE_KEY, parsePublished)
  if (known?.version === latest.version) return { publishedAt: known.publishedAt, checking: false }
  return { publishedAt: null, checking: true }
}

export function useReleaseNews(latest: LatestRelease): ReleaseNews {
  const [first] = useState(() => firstGuess(latest))
  const [publishedAt, setPublishedAt] = useState(first.publishedAt)
  const [checking, setChecking] = useState(first.checking)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!checking) return
    const controller = new AbortController()
    fetch(releaseUrl(latest.version), {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    })
      .then(response => (response.ok ? response.json() : null))
      .then((value: unknown) => {
        const time = publishedAtOf(value, latest.version)
        // Not published yet: ask again on a later visit
        if (time === null) return
        writeStored(STORAGE_KEY, { version: latest.version, publishedAt: time })
        setPublishedAt(time)
      })
      .catch(() => undefined)
      .finally(() => {
        if (controller.signal.aborted) return
        setNow(Date.now())
        setChecking(false)
      })
    return () => controller.abort()
  }, [checking, latest.version])

  // The mark and the note go when their time runs out, even on a page left open
  useEffect(() => {
    if (publishedAt === null) return
    const current = Date.now()
    const ends = [publishedAt + UPDATE_MARK_MS, publishedAt + RELEASE_NEWS_MS].filter(
      end => end > current
    )
    if (ends.length === 0) return
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.min(...ends) - current, MAX_DELAY)
    )
    return () => window.clearTimeout(timer)
  }, [publishedAt, now])

  return {
    mark: publishedAt !== null && isNewRelease(publishedAt, now, UPDATE_MARK_MS),
    note: publishedAt !== null && isNewRelease(publishedAt, now, RELEASE_NEWS_MS),
    checking
  }
}
