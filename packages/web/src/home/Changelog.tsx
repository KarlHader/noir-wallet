/**
 * /changelog: every release of the Noir Wallet extension, newest first, in the home page's look.
 * The notes are the ones the wallet shows after it updates, dated from CHANGELOG.md; the build reads
 * both (releases.ts, vite.config.ts), so a release reaches this page with the site's next deploy.
 * Older major versions show their newest releases and fold the rest behind a button. A version
 * index (a column beside the timeline on wide screens, a row under the header on narrow ones) jumps
 * to any release and marks the one being read.
 */
import './changelog.css'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { CHANGELOG } from '../seo'
import { Icon } from './Icon'
import { prefersReducedMotion, useReveals, useSpotlight } from './motion'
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
const SHORT_DAY = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC'
})
/** Narrow screens show the index as a row under the header (changelog.css) */
const INDEX_ROW = '(max-width: 1099px)'

/** The lines (by major version) that start folded: all but the newest */
function foldable(line: ReleaseLine): boolean {
  return line !== LINES[0] && line.releases.length > SHOWN_WHEN_FOLDED
}

function lineOf(version: string): ReleaseLine | undefined {
  return LINES.find(line => line.releases.some(release => release.version === version))
}

/** The release a link points at (#v1.0.30), if it is one of ours */
function versionOfHash(hash: string): string | null {
  const id = decodeURIComponent(hash.replace(/^#/, ''))
  return id.startsWith('v') && lineOf(id.slice(1)) ? id.slice(1) : null
}

/** Opens the folded line that holds `version`, if any */
function withLineOf(version: string, open: ReadonlySet<string>): ReadonlySet<string> {
  const line = lineOf(version)
  if (!line || !foldable(line) || open.has(line.major)) return open
  return new Set([...open, line.major])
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

function VersionIndex({ active, onPick }: { active: string; onPick: (version: string) => void }) {
  const navRef = useRef<HTMLElement>(null)

  // The index scrolls on its own (a column, or a row): keep the marked version in sight there,
  // without moving the page
  useEffect(() => {
    const nav = navRef.current
    const link = nav?.querySelector<HTMLElement>('[aria-current="location"]')
    if (!nav || !link) return
    const frame = nav.getBoundingClientRect()
    const box = link.getBoundingClientRect()
    if (box.left < frame.left || box.right > frame.right) {
      nav.scrollLeft += box.left - frame.left - (frame.width - box.width) / 2
    }
    if (box.top < frame.top || box.bottom > frame.bottom) {
      nav.scrollTop += box.top - frame.top - (frame.height - box.height) / 2
    }
  }, [active])

  const click = (event: MouseEvent<HTMLAnchorElement>, version: string) => {
    // Let a new tab or window open the link as it is
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    onPick(version)
  }

  return (
    <nav ref={navRef} className="cl-index" aria-label="Versions">
      <p className="cl-index-title">Versions</p>
      {LINES.map(line => (
        <div key={line.major} className="cl-index-line">
          <p className="cl-index-major">Version {line.major}</p>
          <ol>
            {line.releases.map(release => (
              <li key={release.version}>
                <a
                  href={`#${anchorOf(release.version)}`}
                  aria-current={release.version === active ? 'location' : undefined}
                  onClick={event => click(event, release.version)}
                >
                  <span className="cl-index-v">v{release.version}</span>
                  {release.date ? (
                    <time dateTime={release.date}>
                      {SHORT_DAY.format(new Date(`${release.date}T00:00:00Z`))}
                    </time>
                  ) : null}
                </a>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </nav>
  )
}

export default function Changelog() {
  useReveals()
  useSpotlight()
  const [linked] = useState(() => versionOfHash(window.location.hash))
  const [openLines, setOpenLines] = useState<ReadonlySet<string>>(() =>
    linked ? withLineOf(linked, new Set()) : new Set()
  )
  // The release being read: the last one whose top has passed under the header (and the index row)
  const [active, setActive] = useState(linked ?? LATEST.version)
  // A release picked in the index or linked to, scrolled to once it is on the page
  const [target, setTarget] = useState<{ version: string; smooth: boolean } | null>(() =>
    linked ? { version: linked, smooth: false } : null
  )
  // After a pick the picked release stays marked (the last ones cannot reach the top) until the
  // reader scrolls again
  const pinned = useRef<string | null>(linked)
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const previous = document.title
    document.title = CHANGELOG.title
    return () => {
      document.title = previous
    }
  }, [])

  // Scroll to a picked or linked release once its line is open (the page loads after the browser
  // looked for #v2.1.0, so a link is handled here too)
  useEffect(() => {
    if (!target) return
    const node = document.getElementById(anchorOf(target.version))
    if (!node) return
    const { version, smooth } = target
    // A pick glides there; a link lands at once (the site scrolls smoothly by default)
    node.scrollIntoView({
      behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'instant',
      block: 'start'
    })
    // A link opens the page before its fonts arrive, and their line breaks move everything above
    // the release: go there again once they are in, unless the reader has scrolled since
    if (!smooth) {
      void document.fonts?.ready.then(() => {
        if (pinned.current === version) node.scrollIntoView({ behavior: 'instant', block: 'start' })
      })
    }
    setTarget(null)
  }, [target, openLines])

  // Mark the release being read, and keep the index row under the header (--cl-head)
  useEffect(() => {
    let frame = 0
    const update = () => {
      frame = 0
      const head = document.querySelector('.site-head')?.getBoundingClientRect().height ?? 0
      mainRef.current?.style.setProperty('--cl-head', `${Math.round(head)}px`)
      if (pinned.current) return
      const row = window.matchMedia(INDEX_ROW).matches
        ? (document.querySelector('.cl-index')?.getBoundingClientRect().height ?? 0)
        : 0
      const line = head + row + 32
      let current = LATEST.version
      for (const node of document.querySelectorAll<HTMLElement>('.cl-rel')) {
        if (node.getBoundingClientRect().top > line) break
        current = node.id.slice(1)
      }
      setActive(current)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const release = () => {
      pinned.current = null
      schedule()
    }
    update()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    window.addEventListener('wheel', release, { passive: true })
    window.addEventListener('touchstart', release, { passive: true })
    window.addEventListener('keydown', release)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('wheel', release)
      window.removeEventListener('touchstart', release)
      window.removeEventListener('keydown', release)
    }
  }, [openLines])

  const pick = (version: string) => {
    pinned.current = version
    setActive(version)
    setOpenLines(current => withLineOf(version, current))
    setTarget({ version, smooth: true })
    window.history.replaceState(window.history.state, '', `#${anchorOf(version)}`)
  }

  return (
    <>
      <SiteHeader base="/" />
      <main ref={mainRef} className="cl">
        <Hero />
        <div className="wrap-n cl-list">
          <VersionIndex active={active} onPick={pick} />
          <div className="cl-lines">
            {LINES.map(line => (
              <Line
                key={line.major}
                line={line}
                open={openLines.has(line.major)}
                onOpen={() => setOpenLines(current => new Set([...current, line.major]))}
              />
            ))}
          </div>
        </div>
      </main>
      <SiteFooter statue={false} />
    </>
  )
}
