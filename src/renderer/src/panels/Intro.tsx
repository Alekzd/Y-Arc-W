import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import logo from '../../../../build/icon.svg'
import { spotlight, type Spotlight } from '../../../shared/spotlights'
import type { ReleaseNotes, UpdateStatus } from '../../../shared/types'
import { cx, dispatch } from '../api'
import './panels.css'
import './intro.css'

const SpotlightPicture = lazy(() => import('./spotlight-pictures').then((m) => ({ default: m.SpotlightPicture })))

export function UpdateReady({ update, close }: { update: UpdateStatus; close: () => void }) {
  if (update.state !== 'ready') return null
  const releases = update.notes ?? []
  const count = Math.max(1, releases.length)
  return (
    <div className="panel intro whats-new update-ready" onMouseDown={(e) => e.stopPropagation()}>
      <div className="intro-hero compact">
        <img className="logo" src={logo} alt="" />
        <h1>{count > 1 ? `${count} updates are ready` : 'An update is ready'}</h1>
        <p>Relaunch to get YARC {update.version}. Your spaces and tabs come right back.</p>
      </div>
      <div className="intro-body">
        {releases.some((r) => r.changes.length) ? (
          releases.map((r) => <ReleaseSection key={r.version} release={r} showHeading emptyFallback="Small fixes and improvements." />)
        ) : (
          <p className="muted">Fixes and improvements, including the latest Chromium security fixes.</p>
        )}
      </div>
      <footer className="intro-footer">
        <span className="muted hint">Otherwise it installs the next time you quit.</span>
        <span className="spacer" />
        <button className="btn" onClick={close}>
          Later
        </button>
        <button className="btn primary" onClick={() => dispatch({ type: 'relaunchUpdate' })}>
          Relaunch now
        </button>
      </footer>
    </div>
  )
}

export function WhatsNew({ releases, spotlights, boards, close }: { releases: ReleaseNotes[]; spotlights: string[]; boards: string[]; close: () => void }) {
  const cards = spotlights.flatMap((id) => spotlight(id) ?? [])
  const hasChangesPage = releases.length > 0 || cards.length === 0
  const pages = cards.length + (hasChangesPage ? 1 : 0)
  const [page, setPage] = useState(0)
  const primary = useRef<HTMLButtonElement>(null)
  useEffect(() => primary.current?.focus(), [page])
  const last = page === pages - 1
  const card: Spotlight | undefined = cards[page]
  const turn = (to: number) => setPage(Math.max(0, Math.min(pages - 1, to)))

  return (
    <div
      className={cx('panel intro whats-new', card && 'spotlit')}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') turn(page + 1)
        else if (e.key === 'ArrowLeft') turn(page - 1)
      }}
    >
      {card ? <SpotlightCard key={card.id} card={card} hasBoard={boards.includes(card.id)} /> : <ReleaseList releases={releases} title={cards.length ? 'Also in this update' : "What's New"} />}
      <footer className="intro-footer">
        {page > 0 ? (
          <button className="btn ghost" onClick={() => turn(page - 1)}>
            Back
          </button>
        ) : null}
        <span className="spacer" />
        {pages > 1 ? (
          <span className="tour-dots" aria-label={`Page ${page + 1} of ${pages}`}>
            {Array.from({ length: pages }, (_, i) => (
              <i key={i} className={i === page ? 'on' : i < page ? 'done' : ''} />
            ))}
          </span>
        ) : null}
        <span className="spacer" />
        <button ref={primary} className="btn primary" onClick={last ? close : () => turn(page + 1)}>
          {last ? 'Continue' : 'Next'}
        </button>
      </footer>
    </div>
  )
}

function SpotlightCard({ card, hasBoard }: { card: Spotlight; hasBoard: boolean }) {
  return (
    <>
      <Suspense fallback={null}>
        <SpotlightPicture id={card.id} />
      </Suspense>
      <div className="spotlight-text">
        <span className="eyebrow">New in YARC</span>
        <h1>{card.title}</h1>
        <p>{card.text}</p>
        {hasBoard || card.actions?.length ? (
          <div className="intro-buttons centered">
            {hasBoard ? (
              <button className="btn" onClick={() => dispatch({ type: 'openBoard', spotlight: card.id })}>
                Try It on a Canvas
              </button>
            ) : null}
            {card.actions?.map((a) => (
              <button key={a.command} className="btn" onClick={() => dispatch({ type: 'command', id: a.command })}>
                {a.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </>
  )
}

const NAMED_CONTRIBUTORS = 5

function Thanks({ logins }: { logins: string[] }) {
  if (!logins.length) return null
  const names = logins.slice(0, NAMED_CONTRIBUTORS).map((login) => `@${login}`)
  const others = logins.length - names.length
  if (others) names.push(others === 1 ? '1 other' : `${others} others`)
  return <p className="muted">Thanks to {new Intl.ListFormat('en').format(names)} for contributing.</p>
}

function ReleaseSection({ release, showHeading, emptyFallback }: { release: ReleaseNotes; showHeading: boolean; emptyFallback?: string }) {
  return (
    <section className="release">
      {showHeading ? <h2>Version {release.version}</h2> : null}
      {release.changes.length || !emptyFallback ? (
        <ul>
          {release.changes.map((change, i) => (
            <li key={i}>{change}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">{emptyFallback}</p>
      )}
      <Thanks logins={release.thanks} />
    </section>
  )
}

function ReleaseList({ releases, title }: { releases: ReleaseNotes[]; title: string }) {
  return (
    <>
      <div className="intro-hero compact">
        <img className="logo" src={logo} alt="" />
        <h1>{title}</h1>
        {releases.length ? <p>YARC {releases[0].version}</p> : null}
      </div>
      <div className="intro-body">
        {releases.length ? (
          releases.map((r) => <ReleaseSection key={r.version} release={r} showHeading={releases.length > 1} />)
        ) : (
          <p className="muted">This build has no release notes. Releases from GitHub list their changes here.</p>
        )}
      </div>
    </>
  )
}
