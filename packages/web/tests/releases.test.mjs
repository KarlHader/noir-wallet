import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { extractChangelogVersion } from '../../../scripts/extract-changelog.mjs'
import {
  RELEASE_NEWS_MS,
  UPDATE_MARK_MS,
  changelogDates,
  compareVersions,
  formatReleaseDay,
  isMajorRelease,
  isNewRelease,
  mayBeNewRelease,
  publishedAtOf,
  releaseLines,
  releasesFrom
} from '../src/home/releases.ts'

const HOUR = 60 * 60 * 1000
const MARKDOWN = `# Changelog

## [2.1.0] - 2026-11-26

- Newest.

## [2.0.0] - 2026-11-19

- Redesign.

## [2.0.0-beta.2] - 2026-11-10

### Added

- Beta.

## [1.0.40] - 2026-10-25

- Old.
`

test('versions sort newest first, a pre-release before its release', () => {
  const sorted = ['1.0.9', '2.0.0-beta.2', '1.0.40', '2.1.0', '2.0.0', '2.0.0-beta.10'].sort(
    (left, right) => compareVersions(right, left)
  )
  assert.deepEqual(sorted, ['2.1.0', '2.0.0', '2.0.0-beta.10', '2.0.0-beta.2', '1.0.40', '1.0.9'])
  assert.equal(compareVersions('2.1.3', '2.1.3'), 0)
})

test('CHANGELOG.md gives each version its day', () => {
  const dates = changelogDates(MARKDOWN.replaceAll('\n', '\r\n'))
  assert.equal(dates.get('2.1.0'), '2026-11-26')
  assert.equal(dates.get('2.0.0-beta.2'), '2026-11-10')
  assert.equal(dates.get('1.0.41'), undefined)
  assert.equal(changelogDates('## [2.1.0]\n## 2.0.0 - 2026-11-19\n').size, 0)
})

test('releases come from changelog.json, newest first, dated from CHANGELOG.md', () => {
  const notes = {
    schemaVersion: 1,
    releases: {
      '1.0.40': { changes: ['Old.'] },
      '2.1.0': { notifyUpdate: false, changes: ['  Newest.  ', ''] },
      '1.0.41': { changes: ['Not in the markdown.'] },
      '2.0.0': { changes: ['Redesign.'] },
      '2.0.1': { changes: [] },
      next: { changes: ['Not a version.'] },
      '1.0.39': { changes: 'not a list' }
    }
  }
  const releases = releasesFrom(notes, MARKDOWN)
  assert.deepEqual(
    releases.map(release => [release.version, release.date]),
    [
      ['2.1.0', '2026-11-26'],
      ['2.0.0', '2026-11-19'],
      ['1.0.41', null],
      ['1.0.40', '2026-10-25']
    ]
  )
  assert.deepEqual(releases[0].changes, ['Newest.'])
})

test('a changelog.json the wallet could not read stops the build', () => {
  assert.throws(() => releasesFrom(null, MARKDOWN), /schemaVersion 1/)
  assert.throws(() => releasesFrom({ schemaVersion: 2, releases: {} }, MARKDOWN), /schemaVersion 1/)
  assert.throws(() => releasesFrom({ schemaVersion: 1, releases: [] }, MARKDOWN), /schemaVersion 1/)
  assert.throws(() => releasesFrom({ schemaVersion: 1, releases: {} }, MARKDOWN), /no releases/)
})

test('releases group by major version, newest line first', () => {
  const releases = releasesFrom(
    {
      schemaVersion: 1,
      releases: {
        '1.0.40': { changes: ['a'] },
        '2.1.0': { changes: ['b'] },
        '2.0.0': { changes: ['c'] }
      }
    },
    MARKDOWN
  )
  assert.deepEqual(
    releaseLines(releases).map(line => [line.major, line.releases.map(release => release.version)]),
    [
      ['2', ['2.1.0', '2.0.0']],
      ['1', ['1.0.40']]
    ]
  )
  assert.equal(isMajorRelease('2.0.0'), true)
  assert.equal(isMajorRelease('2.1.0'), false)
  assert.equal(isMajorRelease('2.0.0-beta.2'), false)
})

test('release days read the same in every time zone', () => {
  assert.equal(formatReleaseDay('2026-11-27'), 'Nov 27, 2026')
  assert.equal(formatReleaseDay('2026-01-01'), 'Jan 1, 2026')
})

test('the update mark lasts 24 hours from the GitHub release, and GitHub is asked only near it', () => {
  const published = Date.parse('2026-11-27T18:55:12Z')
  assert.equal(isNewRelease(published, published), true)
  assert.equal(isNewRelease(published, published + UPDATE_MARK_MS - 1), true)
  assert.equal(isNewRelease(published, published + UPDATE_MARK_MS), false)
  assert.equal(isNewRelease(published, published - 1), false)

  // The CHANGELOG.md day can be a day either side of the publication
  const day = Date.parse('2026-11-27T00:00:00Z')
  assert.equal(mayBeNewRelease('2026-11-27', day - 24 * HOUR), true)
  assert.equal(mayBeNewRelease('2026-11-27', day + 72 * HOUR - 1), true)
  assert.equal(mayBeNewRelease('2026-11-27', day - 24 * HOUR - 1), false)
  assert.equal(mayBeNewRelease('2026-11-27', day + 72 * HOUR), false)
  assert.equal(mayBeNewRelease(null, day), false)
  assert.equal(mayBeNewRelease('soon', day), false)
})

test('the publication time comes only from the release itself', () => {
  const release = {
    tag_name: 'v2.1.3',
    draft: false,
    prerelease: false,
    published_at: '2026-11-27T18:55:12Z'
  }
  assert.equal(publishedAtOf(release, '2.1.3'), Date.parse('2026-11-27T18:55:12Z'))
  assert.equal(publishedAtOf(release, '2.1.2'), null)
  assert.equal(publishedAtOf({ ...release, prerelease: true }, '2.1.3'), null)
  assert.equal(publishedAtOf({ ...release, draft: true }, '2.1.3'), null)
  assert.equal(publishedAtOf({ ...release, published_at: null }, '2.1.3'), null)
  assert.equal(publishedAtOf({ message: 'Not Found' }, '2.1.3'), null)
  assert.equal(publishedAtOf(null, '2.1.3'), null)
})

test("the repository's own release notes read cleanly", () => {
  const notes = JSON.parse(
    readFileSync(new URL('../public/changelog.json', import.meta.url), 'utf8')
  )
  const markdown = readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8')
  const releases = releasesFrom(notes, markdown)
  assert.equal(releases.length, Object.keys(notes.releases).length)
  for (let index = 1; index < releases.length; index += 1) {
    assert.ok(compareVersions(releases[index - 1].version, releases[index].version) > 0)
  }
  const [latest, previous] = releases
  const { version } = JSON.parse(
    readFileSync(new URL('../../extension/package.json', import.meta.url), 'utf8')
  )
  const firstHeading = markdown.split(/\r?\n/).find(line => line.startsWith('## '))
  const isCandidate = latest.version === version && firstHeading === `## [${version}]`
  extractChangelogVersion(markdown, latest.version)
  const published = isCandidate ? previous : latest
  assert.notEqual(published.date, null, `CHANGELOG.md has no day for ${published.version}`)
})

test('the hero note lasts 7 days from the GitHub release, and GitHub is asked only near it', () => {
  const published = Date.parse('2026-11-27T18:55:12Z')
  assert.equal(isNewRelease(published, published, RELEASE_NEWS_MS), true)
  assert.equal(isNewRelease(published, published + RELEASE_NEWS_MS - 1, RELEASE_NEWS_MS), true)
  assert.equal(isNewRelease(published, published + RELEASE_NEWS_MS, RELEASE_NEWS_MS), false)
  // The 24-hour mark is over long before the note
  assert.equal(isNewRelease(published, published + 2 * 24 * HOUR), false)
  assert.equal(isNewRelease(published, published + 2 * 24 * HOUR, RELEASE_NEWS_MS), true)

  // The publication can be a day either side of the CHANGELOG.md day, so the question window
  // runs until two days after that day plus the note's week
  const day = Date.parse('2026-11-27T00:00:00Z')
  assert.equal(mayBeNewRelease('2026-11-27', day - 24 * HOUR, RELEASE_NEWS_MS), true)
  assert.equal(
    mayBeNewRelease('2026-11-27', day + 48 * HOUR + RELEASE_NEWS_MS - 1, RELEASE_NEWS_MS),
    true
  )
  assert.equal(
    mayBeNewRelease('2026-11-27', day + 48 * HOUR + RELEASE_NEWS_MS, RELEASE_NEWS_MS),
    false
  )
  assert.equal(mayBeNewRelease('2026-11-27', day - 24 * HOUR - 1, RELEASE_NEWS_MS), false)
})
