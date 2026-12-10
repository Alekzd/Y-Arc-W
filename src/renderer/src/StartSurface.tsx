import type { CSSProperties } from 'react'
import type { Action } from '../../shared/actions'
import type { CommandId } from '../../shared/keymap'
import { commandBarPlace } from '../../shared/command-bar-place'
import type { AppState, Rect } from '../../shared/types'
import { activeSpace, cx, dispatch, shortcutLabel } from './api'
import { Icon } from './icons'
import { Sea } from './sea/Sea'
import { useBlankWindowDrag } from './useBlankWindowDrag'
import './start-surface.css'

const START_SURFACE_DRAG_IGNORE =
  'button, a, input, select, textarea, [role="button"], [draggable="true"], [contenteditable="true"], ' +
  '.start-search, .start-quick-btn, .start-card, .start-links'

const GOOD_PARTS: { name: string; line: string; shortcut: CommandId; seeIt: Action }[] = [
  {
    name: 'Work Canvas',
    line: 'Run CLI or T3 agents on a node board and split side by side with any web tab.',
    shortcut: 'newWorkCanvas',
    seeIt: { type: 'command', id: 'newWorkCanvas' }
  },
  {
    name: 'Canvases',
    line: 'Capture part of a page onto a freeform board, arrange notes, and play live cards.',
    shortcut: 'capture',
    seeIt: { type: 'command', id: 'newCanvas' }
  },
  { name: 'Split view', line: 'Drag a tab onto the page. Up to four tabs, side by side or stacked.', shortcut: 'splitAdd', seeIt: { type: 'startTour', step: 'split' } },
  {
    name: 'Your data, your terms',
    line: 'Sync spaces, pinned tabs and history end-to-end encrypted, through a place you pick.',
    shortcut: 'settings',
    seeIt: { type: 'overlay', mode: { kind: 'settings', section: 'sync' } }
  }
]

function ShortcutKbd({ id }: { id: CommandId }) {
  const label = shortcutLabel(id)
  return label ? <kbd className="kbd">{label}</kbd> : null
}

export function StartSurface({ state, rect }: { state: AppState; rect: Rect }) {
  const space = activeSpace(state)
  const charcoal = (state.settings.chromeStyle ?? 'charcoal') === 'charcoal'
  const sea = !charcoal && space.background !== 'sea'
  const seaPhase = space.seaPhase ?? 'sunrise'
  const darkSea = !charcoal && space.background === 'sea' && (seaPhase === 'night' || seaPhase === 'dawn')
  const bar = commandBarPlace({ size: { width: window.innerWidth, height: window.innerHeight }, content: rect })
  const blankDrag = useBlankWindowDrag({
    disabled: state.fullscreen,
    ignoreSelector: START_SURFACE_DRAG_IGNORE
  })
  const surfaceStyle: CSSProperties = {
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
    ...(charcoal
      ? ({ '--sea-ink': 'var(--text-2)', '--white': 'var(--text)' } as CSSProperties)
      : darkSea
        ? ({ '--sea-ink': 'var(--sea-light-text)' } as CSSProperties)
        : undefined)
  }
  return (
    <div
      className="start-surface"
      data-sea-phase={!charcoal && space.background === 'sea' ? seaPhase : undefined}
      style={surfaceStyle}
      onPointerDown={blankDrag.onPointerDown}
      onDoubleClick={blankDrag.onDoubleClick}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement | null
        if (event.defaultPrevented || target?.closest('button, a, input, textarea, [contenteditable="true"], .start-card, .start-links')) return
        event.preventDefault()
        dispatch({ type: 'sidebarMenu' })
      }}
    >
      {sea ? <Sea time="sunrise" moving={state.seaMoving} /> : null}
      <div className="start-column" style={{ paddingTop: bar.y, paddingLeft: bar.x, paddingRight: rect.width - bar.x - bar.width }}>
        <button
          type="button"
          className={cx('start-search', state.newTabOpen && 'under-command-bar')}
          onClick={() => dispatch({ type: 'command', id: 'newTab' })}
        >
          <Icon name="search" size={20} />
          <span>Search or Enter URL…</span>
          <ShortcutKbd id="newTab" />
        </button>
        <div className={cx('start-quick-actions', state.newTabOpen && 'under-command-bar')}>
          <button
            type="button"
            className="start-quick-btn"
            onClick={() => dispatch({ type: 'command', id: 'newWorkCanvas' })}
          >
            <Icon name="work" size={15} />
            <span>New Work Canvas</span>
            <ShortcutKbd id="newWorkCanvas" />
          </button>
          {!state.incognito ? (
            <button
              type="button"
              className="start-quick-btn"
              onClick={() => dispatch({ type: 'command', id: 'newCanvas' })}
            >
              <Icon name="canvas" size={15} />
              <span>New Canvas</span>
              <ShortcutKbd id="newCanvas" />
            </button>
          ) : null}
        </div>
        {state.settings.startSurfaceHidden ? null : <GoodParts incognito={state.incognito} />}
      </div>
    </div>
  )
}

function GoodParts({ incognito }: { incognito?: boolean }) {
  const parts = incognito ? GOOD_PARTS.filter((part) => part.name !== 'Canvases') : GOOD_PARTS
  return (
    <>
      <section className="start-good-parts" aria-labelledby="start-good-parts">
        <h2 id="start-good-parts">The good parts</h2>
        <div className="start-cards">
          {parts.map((part) => (
            <article key={part.name} className="start-card">
              <h3>{part.name}</h3>
              <p>{part.line}</p>
              <div className="start-card-end">
                <button type="button" className="start-see-it" onClick={() => dispatch(part.seeIt)}>
                  See it →
                </button>
                <ShortcutKbd id={part.shortcut} />
              </div>
            </article>
          ))}
        </div>
      </section>
      <nav className="start-links" aria-label="More">
        <button type="button" onClick={() => dispatch({ type: 'command', id: 'whatsNew' })}>
          What's New in YARC
        </button>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={() => dispatch({ type: 'command', id: 'tour' })}>
          Take the tour again
        </button>
        <span className="start-links-gap" />
        <button type="button" onClick={() => dispatch({ type: 'settings', patch: { startSurfaceHidden: true } })}>
          Hide these for good
        </button>
      </nav>
    </>
  )
}
