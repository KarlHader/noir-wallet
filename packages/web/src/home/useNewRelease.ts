/**
 * Whether the latest wallet release is in its first 24 hours, counted from its publication on
 * GitHub, for the update mark on the "Try the extension" pill. GitHub is asked only in the few
 * days around the release's CHANGELOG.md date, once per release; the answer is kept in this browser
 * (lib/storage.ts). Nothing about the visitor is sent.
 */
import { useEffect, useState } from 'react'
import { readStored, writeStored } from '../lib/storage'
import {
  UPDATE_MARK_MS,
  isNewRelease,
  mayBeNewRelease,
  publishedAtOf,
  type LatestRelease
} from './releases'

const STORAGE_KEY = 'site.release-published.v1'
// setTimeout's longest delay
const MAX_DELAY = 2_147_483_647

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

export function useNewRelease(latest: LatestRelease): boolean {
  const [isNew, setIsNew] = useState(false)

  useEffect(() => {
    if (!mayBeNewRelease(latest.date, Date.now())) return
    let timer = 0
    const show = (publishedAt: number) => {
      const now = Date.now()
      if (!isNewRelease(publishedAt, now)) return
      setIsNew(true)
      // The mark goes when the 24 hours run out, even on a page left open
      timer = window.setTimeout(
        () => setIsNew(false),
        Math.min(publishedAt + UPDATE_MARK_MS - now, MAX_DELAY)
      )
    }

    const known = readStored(STORAGE_KEY, parsePublished)
    if (known?.version === latest.version) {
      show(known.publishedAt)
      return () => window.clearTimeout(timer)
    }

    const controller = new AbortController()
    fetch(releaseUrl(latest.version), {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    })
      .then(response => (response.ok ? response.json() : null))
      .then((value: unknown) => {
        const publishedAt = publishedAtOf(value, latest.version)
        // Not published yet: ask again on a later visit
        if (publishedAt === null) return
        writeStored(STORAGE_KEY, { version: latest.version, publishedAt })
        show(publishedAt)
      })
      .catch(() => undefined)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [latest.version, latest.date])

  return isNew
}
