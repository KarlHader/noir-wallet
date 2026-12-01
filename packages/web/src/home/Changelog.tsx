/**
 * /changelog: every release of the Noir Wallet extension, newest first, in the home page's look.
 * The notes are the ones the wallet shows after it updates, dated from CHANGELOG.md; the build reads
 * both (releases.ts, vite.config.ts), so a release reaches this page with the site's next deploy.
 * Older major versions show their newest releases and fold the rest behind a button.
 */
import './changelog.css'
import { useEffect, useState } from 'react'
import { CHANGELOG } from '../seo'
import { Icon } from './Icon'
import { useReveals, useSpotlight } from './motion'
import {
  formatReleaseDay,
  isMajorRelease,
  releaseLines,
  type Release,
  type ReleaseLine
} from './releases'
import { SiteFooter, SiteHeader } from './Site'
import { walletLinkProps } from './walletStore'

const RELEASES: readonly Release[] = __RELEASE_NOTES__
const LINES = releaseLines(RELEASES)
const LATEST = RELEASES[0]
/** An older major version shows this many of its newest releases until it is opened */
const SHOWN_WHEN_FOLDED = 2
const FULL_CHANGELOG_URL = `${__WALLET_REPOSITORY_URL__}/blob/main/CHANGELOG.md`

const anchorOf = (version: string) => `v${version}`

/** The lines (by major version) that start folded: all but the newest */
function foldable(line: ReleaseLine): boolean {
  return line !== LINES[0] && line.releases.length > SHOWN_WHEN_FOLDED
}

/** A link to a release (#v1.0.30) opens its folded line, so the page can scroll to it */
function linesOpenedBy(hash: string): ReadonlySet<string> {
  const id = decodeURIComponent(hash.replace(/^#/, ''))
  const line = LINES.find(
    item => foldable(item) && item.releases.some(release => anchorOf(release.version) === id)
  )
  return new Set(line ? [line.major] : [])
}

function spanOf(line: ReleaseLine): string {
  const dated = line.releases.filter(release => release.date !== null)
  if (dated.length === 0) return ''
  const newest = formatReleaseDay(dated[0].date as string)
  const oldest = formatReleaseDay(dated[dated.length - 1].date as string)
  return newest === oldest ? newest : `${oldest} – ${newest}`
}

function Hero() {
  return (
    <section className="cl-hero" aria-labelledby="cl-title">
      <div className="wrap-n cl-hero-grid">
        <div>
          <p className="eyebrow" data-reveal="up">
            Changelog
          </p>
          <h1 id="cl-title" data-reveal="up">
            What’s New in <span className="cl-nb">Noir Wallet</span>
          </h1>
          <p className="cl-lede" data-reveal="up">
            Every release of the Noir Wallet browser extension, newest first. These are the same
            notes the wallet shows you after it updates.
          </p>
          <div className="cta-row" data-reveal="up">
            <a className="btn" {...walletLinkProps}>
              <Icon name="download" />
              Install Wallet
            </a>
            <a
              className="btn btn-ghost"
              href={FULL_CHANGELOG_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              Full changelog on GitHub
              <Icon name="external" />
            </a>
          </div>
        </div>
        <aside className="cl-latest cl-panel spot" aria-label="Latest release" data-reveal="up">
          <p className="cl-label">
            <i aria-hidden="true" />
            Latest release
          </p>
          <p className="cl-ver">{LATEST.version}</p>
          {LATEST.date ? (
            <p className="cl-day">
              Released <time dateTime={LATEST.date}>{formatReleaseDay(LATEST.date)}</time>
            </p>
          ) : null}
          <ul>
            {LATEST.changes.slice(0, 3).map((change, index) => (
              <li key={index}>{change}</li>
            ))}
          </ul>
          <a className="cl-read" href={`#${anchorOf(LATEST.version)}`}>
            Read the release notes <span aria-hidden="true">→</span>
          </a>
        </aside>
      </div>
    </section>
  )
}

function ReleaseItem({ release }: { release: Release }) {
  const latest = release === LATEST
  const major = isMajorRelease(release.version)
  const anchor = anchorOf(release.version)
  return (
    <li id={anchor} className={major ? 'cl-rel is-major' : latest ? 'cl-rel is-latest' : 'cl-rel'}>
      <div className="cl-meta">
        <a className="cl-v" href={`#${anchor}`}>
          v{release.version}
        </a>
        {release.date ? (
          <time dateTime={release.date}>{formatReleaseDay(release.date)}</time>
        ) : null}
        {latest || major ? (
          <span className="cl-tags">
            {latest ? <span className="cl-tag">Latest</span> : null}
            {major ? <span className="cl-tag is-major">Major release</span> : null}
          </span>
        ) : null}
      </div>
      <ul className="cl-items">
        {release.changes.map((change, index) => (
          <li key={index}>{change}</li>
        ))}
      </ul>
    </li>
  )
}

function Line({ line, open, onOpen }: { line: ReleaseLine; open: boolean; onOpen: () => void }) {
  const folded = foldable(line) && !open
  const shown = folded ? line.releases.slice(0, SHOWN_WHEN_FOLDED) : line.releases
  const rest = line.releases.slice(SHOWN_WHEN_FOLDED)
  const span = spanOf(line)
  const count = line.releases.length
  return (
    <section className="cl-line" aria-labelledby={`cl-line-${line.major}`}>
      <div className="cl-line-head" data-reveal="up">
        <h2 id={`cl-line-${line.major}`} className="h2">
          Version {line.major}
        </h2>
        <p>
          {count} {count === 1 ? 'release' : 'releases'}
          {span ? ` · ${span}` : ''}
        </p>
      </div>
      <ol className="cl-timeline">
        {shown.map(release => (
          <ReleaseItem key={release.version} release={release} />
        ))}
      </ol>
      {folded ? (
        <button type="button" className="cl-more" aria-expanded="false" onClick={onOpen}>
          Show {rest.length} earlier {rest.length === 1 ? 'release' : 'releases'}
          <span>
            v{rest[rest.length - 1].version} – v{rest[0].version}
          </span>
        </button>
      ) : null}
    </section>
  )
}

export default function Changelog() {
  useReveals()
  useSpotlight()
  const [hash] = useState(() => window.location.hash)
  const [openLines, setOpenLines] = useState(() => linesOpenedBy(hash))

  useEffect(() => {
    const previous = document.title
    document.title = CHANGELOG.title
    return () => {
      document.title = previous
    }
  }, [])

  // The page loads after the browser looked for #v2.1.0, so scroll to it here
  useEffect(() => {
    if (hash.length > 1)
      document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView()
  }, [hash])

  return (
    <>
      <SiteHeader base="/" />
      <main className="cl">
        <Hero />
        <div className="wrap-n cl-list">
          {LINES.map(line => (
            <Line
              key={line.major}
              line={line}
              open={openLines.has(line.major)}
              onOpen={() => setOpenLines(current => new Set([...current, line.major]))}
            />
          ))}
        </div>
      </main>
      <SiteFooter statue={false} />
    </>
  )
}
