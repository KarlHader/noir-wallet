/**
 * The wallet's release notes on the website: the /changelog page, the demo wallet's About version
 * and the update mark on the "Try the extension" pill. The notes are the ones the extension shows
 * after it updates (public/changelog.json), dated from the repository's CHANGELOG.md.
 * vite.config.ts reads both files when the site is built (__RELEASE_NOTES__, __LATEST_RELEASE__),
 * so a release that updates them reaches the site with its next deploy. This file stays free of
 * browser and Vite globals: the Vite config and the tests import it too.
 */

export interface Release {
  readonly version: string
  /** The day in CHANGELOG.md, "2026-11-27"; null when the version is not listed there */
  readonly date: string | null
  readonly changes: readonly string[]
}

export interface LatestRelease {
  readonly version: string
  readonly date: string | null
}

export interface ReleaseLine {
  /** "2" for 2.1.3 */
  readonly major: string
  /** Newest first */
  readonly releases: readonly Release[]
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
/** "## [2.1.3] - 2026-11-27" */
const HEADING = /^## \[([^\]\s]+)\] - (\d{4}-\d{2}-\d{2})[ \t]*$/gm
const HOUR = 60 * 60 * 1000

/** How long the "Try the extension" pill marks a new release, from its publication on GitHub */
export const UPDATE_MARK_MS = 24 * HOUR
/** How many days the home page announces a new release above its headline */
export const RELEASE_NEWS_DAYS = 7

const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC'
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function versionParts(version: string): { core: number[]; pre: string | null } {
  const [core, ...pre] = version.split('-')
  return { core: core.split('.').map(Number), pre: pre.length > 0 ? pre.join('-') : null }
}

/** Positive when `left` is the newer version; a pre-release comes before its release */
export function compareVersions(left: string, right: string): number {
  const a = versionParts(left)
  const b = versionParts(right)
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (difference !== 0) return difference
  }
  if (a.pre === b.pre) return 0
  if (a.pre === null) return 1
  if (b.pre === null) return -1
  return a.pre.localeCompare(b.pre, 'en', { numeric: true })
}

/** Each version's day in CHANGELOG.md */
export function changelogDates(markdown: string): ReadonlyMap<string, string> {
  const dates = new Map<string, string>()
  for (const match of markdown.replace(/\r\n/g, '\n').matchAll(HEADING)) {
    if (!dates.has(match[1])) dates.set(match[1], match[2])
  }
  return dates
}

/**
 * The releases in changelog.json, newest first, with their days from CHANGELOG.md. A file the
 * wallet could not read either stops the build; a single release without notes is left out.
 */
export function releasesFrom(notes: unknown, markdown: string): Release[] {
  if (!isRecord(notes) || notes.schemaVersion !== 1 || !isRecord(notes.releases)) {
    throw new Error('changelog.json needs schemaVersion 1 and a releases object')
  }
  const dates = changelogDates(markdown)
  const releases: Release[] = []
  for (const [version, entry] of Object.entries(notes.releases)) {
    if (!VERSION.test(version) || !isRecord(entry) || !Array.isArray(entry.changes)) continue
    const changes = entry.changes
      .filter((change): change is string => typeof change === 'string')
      .map(change => change.trim())
      .filter(change => change.length > 0)
    if (changes.length === 0) continue
    releases.push({ version, date: dates.get(version) ?? null, changes })
  }
  if (releases.length === 0) throw new Error('changelog.json lists no releases')
  return releases.sort((left, right) => compareVersions(right.version, left.version))
}

/** Releases by major version, newest first: Version 2, then Version 1 */
export function releaseLines(releases: readonly Release[]): ReleaseLine[] {
  const lines = new Map<string, Release[]>()
  for (const release of releases) {
    const major = release.version.split('.')[0]
    const line = lines.get(major)
    if (line) line.push(release)
    else lines.set(major, [release])
  }
  return [...lines].map(([major, list]) => ({ major, releases: list }))
}

export function isMajorRelease(version: string): boolean {
  return /^\d+\.0\.0$/.test(version)
}

/** "Nov 27, 2026" */
export function formatReleaseDay(date: string): string {
  return DAY_FORMAT.format(new Date(`${date}T00:00:00Z`))
}

/**
 * Whether a release dated `date` in CHANGELOG.md could still be in its first 24 hours on GitHub.
 * Those days are the release team's local day, so the publication can fall a day either side of
 * it. Outside this window the site does not ask GitHub at all.
 */
export function mayBeNewRelease(date: string | null, now: number): boolean {
  if (date === null) return false
  const day = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(day)) return false
  return now >= day - 24 * HOUR && now < day + 72 * HOUR
}

/**
 * Whether the home page announces the release: from its day in CHANGELOG.md (UTC) for
 * RELEASE_NEWS_DAYS days. A day is close enough for a week, and it needs nothing but the build.
 */
export function isReleaseNews(date: string | null, now: number): boolean {
  if (date === null) return false
  const day = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(day)) return false
  return now >= day && now < day + RELEASE_NEWS_DAYS * 24 * HOUR
}

export function isNewRelease(publishedAt: number, now: number): boolean {
  return now >= publishedAt && now - publishedAt < UPDATE_MARK_MS
}

/** When GitHub published the release (GET /repos/{owner}/{repo}/releases/tags/v{version}) */
export function publishedAtOf(value: unknown, version: string): number | null {
  if (!isRecord(value) || value.tag_name !== `v${version}`) return null
  if (value.draft === true || value.prerelease === true) return null
  if (typeof value.published_at !== 'string') return null
  const time = Date.parse(value.published_at)
  return Number.isNaN(time) ? null : time
}
