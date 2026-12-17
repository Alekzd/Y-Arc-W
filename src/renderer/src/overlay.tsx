import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { MAX_PANES, paneIds, placePane, previewRect, sideAt, type Side } from '../../shared/split'
import { findItem, tabTitle } from '../../shared/tree'
import type { AppState, ID, Rect } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, displayHost, isMac, useAppState, useChromeMods, useChromeTheme, useOverlayMode, useToast } from './api'
import { Favicon, Icon } from './icons'
import './styles.css'
import './top-chrome.css'
import './overlay.css'
import './chrome-mods.css'
import { BookmarkBar } from './BookmarkBar'
import { Sidebar } from './Sidebar'
import { TopToolbar } from './TopToolbar'
import { CommandBar } from './panels/CommandBar'

const lazyPanel = <M, P extends object>(load: () => Promise<M>, pick: (mod: M) => ComponentType<P>) =>
  lazy(() => load().then((mod) => ({ default: pick(mod) })))

const AdblockPopover = lazyPanel(() => import('./panels/AdblockPopover'), (m) => m.AdblockPopover)
const AgentNote = lazyPanel(() => import('./panels/AgentNote'), (m) => m.AgentNote)
const BendEditor = lazyPanel(() => import('./panels/BendEditor'), (m) => m.BendEditor)
const BendImport = lazyPanel(() => import('./panels/BendImport'), (m) => m.BendImport)
const BendReview = lazyPanel(() => import('./panels/BendReview'), (m) => m.BendReview)
const BendsPopover = lazyPanel(() => import('./panels/BendsPopover'), (m) => m.BendsPopover)
const BookmarksPopover = lazyPanel(() => import('./panels/BookmarksPopover'), (m) => m.BookmarksPopover)
const CanvasCreateModal = lazyPanel(() => import('./panels/CanvasCreateModal'), (m) => m.CanvasCreateModal)
const Capture = lazyPanel(() => import('./panels/Capture'), (m) => m.Capture)
const ExtensionsPopover = lazyPanel(() => import('./panels/ExtensionsPopover'), (m) => m.ExtensionsPopover)
const UpdateReady = lazyPanel(() => import('./panels/Intro'), (m) => m.UpdateReady)
const WhatsNew = lazyPanel(() => import('./panels/Intro'), (m) => m.WhatsNew)
const Library = lazyPanel(() => import('./panels/Library'), (m) => m.Library)
const LiveFolderEditor = lazyPanel(() => import('./panels/LiveFolderEditor'), (m) => m.LiveFolderEditor)
const Onboarding = lazyPanel(() => import('./panels/Onboarding'), (m) => m.Onboarding)
const Settings = lazyPanel(() => import('./panels/Settings'), (m) => m.Settings)
const SharePicker = lazyPanel(() => import('./panels/SharePicker'), (m) => m.SharePicker)
const SpaceEditor = lazyPanel(() => import('./panels/SpaceEditor'), (m) => m.SpaceEditor)
const ThemePicker = lazyPanel(() => import('./panels/ThemePicker'), (m) => m.ThemePicker)
const TourCard = lazyPanel(() => import('./panels/TourCard'), (m) => m.TourCard)

const close = () => dispatch({ type: 'overlay', mode: { kind: 'none' } })
const endTour = () => dispatch({ type: 'endTour' })

function chromeHostClasses(state: AppState, includeTopToolbar = false): string {
  return cx(
    isMac ? 'mac' : 'win',
    state.fullscreen && 'fullscreen',
    includeTopToolbar && !state.settings.sidebarVisible && 'sidebar-hidden',
    state.settings.sidebarRight && 'sidebar-right',
    includeTopToolbar && 'has-top-toolbar',
    state.tabDrag && 'tab-dragging'
  )
}

function FloatingTopToolbarLayer({ state, inert }: { state: AppState; inert?: boolean }) {
  if (!state.topToolbarRevealed) return null
  const hasBookmarkBar = !!state.settings.bookmarkBar
  return (
    <div
      className={cx('top-toolbar-overlay-layer', chromeHostClasses(state, true), hasBookmarkBar && 'has-bookmark-bar')}
      inert={inert}
    >
      <div
        className={cx('floating-top-chrome', hasBookmarkBar && 'has-bookmark-bar')}
        onMouseEnter={() => dispatch({ type: 'command', id: 'topToolbarReveal', keepOverlay: true })}
        onFocus={() => dispatch({ type: 'command', id: 'topToolbarPin', keepOverlay: true })}
        onBlur={(event) => {
          const related = event.relatedTarget as Node | null
          if (!inert && !event.currentTarget.contains(related) && !(related instanceof Element && related.closest('.popover, .panel.command'))) {
            dispatch({ type: 'command', id: 'topToolbarUnpin', keepOverlay: true })
          }
        }}
      >
        <TopToolbar state={state} floating />
        {hasBookmarkBar ? <BookmarkBar state={state} floating /> : null}
      </div>
    </div>
  )
}

const TOOLBAR_PINNING_OVERLAYS = new Set(['command', 'extensions', 'adblock', 'bookmarks-popover', 'bookmark-editor', 'bends'])

function App() {
  const state = useAppState()
  const { mode, opened } = useOverlayMode()
  useChromeTheme(state)
  useChromeMods(state?.settings.enabledChromeMods)

  if (!state || mode.kind === 'none') return null
  const freshOnEachOpen = `${mode.kind}-${opened}`
  const body = (() => {
    switch (mode.kind) {
      case 'sidebar': {
        const floatingTopOffset = state.topToolbarRevealed
          ? (state.settings.topToolbar ? 40 : 0) + (state.settings.bookmarkBar ? 30 : 0)
          : state.topToolbarRevealed === undefined && state.tabDrag
            ? state.layout.content.y
            : 0
        return (
          <div
            className={cx(
              chromeHostClasses(state, !!state.topToolbarRevealed),
              state.settings.topToolbar && state.topToolbarRevealed === undefined && 'top-toolbar-docked',
              !!state.topToolbarRevealed && state.settings.bookmarkBar && 'has-bookmark-bar'
            )}
            style={{ height: '100%', '--floating-top-offset': `${floatingTopOffset}px` } as CSSProperties}
          >
            {state.sidebarReveal && state.topToolbarRevealed && !state.tabDrag ? (
              <div className="scrim clear" onMouseDown={() => dispatch({ type: 'command', id: 'topToolbarDismissAll', keepOverlay: true })} />
            ) : null}
            {/* Zones first so the sidebar stays on top: only over the page does a drag make a split. */}
            {state.tabDrag ? <SplitDropZones state={state} overlayInWindow={{ x: 0, y: 0 }} /> : null}
            {state.sidebarReveal || !state.topToolbarRevealed ? <Sidebar state={state} floating /> : null}
          </div>
        )
      }
      case 'find':
        return <FindBar key="find" openTick={opened} />
      case 'notice':
        return (
          <div className="notice" role="status" onMouseDown={close}>
            <span className="notice-text">{mode.text}</span>
          </div>
        )
      case 'switcher':
        return <Switcher state={state} order={mode.order} index={mode.index} />
      case 'command':
        return (
          <>
            <div className="scrim clear" onMouseDown={close} />
            <CommandBar key={freshOnEachOpen} state={state} mode={mode} close={close} />
          </>
        )
      case 'extensions':
        return <ExtensionsPopover key={freshOnEachOpen} state={state} profileId={mode.profileId} anchor={mode.anchor} close={close} />
      case 'adblock':
        return <AdblockPopover key={freshOnEachOpen} state={state} itemId={mode.itemId} anchor={mode.anchor} close={close} />
      case 'bookmarks-popover':
      case 'bookmark-editor':
        return <BookmarksPopover key={freshOnEachOpen} state={state} mode={mode} close={close} />
      case 'settings':
        return (
          <>
            <div className="scrim" onMouseDown={close} />
            <Settings key={freshOnEachOpen} state={state} section={mode.section} extensionId={mode.extensionId} close={close} />
          </>
        )
      case 'library':
        return (
          <>
            <div className="scrim" onMouseDown={close} />
            <Library key={`${freshOnEachOpen}-${mode.tab}`} state={state} close={close} initialTab={mode.tab} />
          </>
        )
      case 'space-editor':
        return (
          <>
            <div className="scrim" onMouseDown={close} />
            <SpaceEditor key={`${freshOnEachOpen}-${mode.spaceId}`} state={state} close={close} spaceId={mode.spaceId} />
          </>
        )
      case 'theme-picker':
        return (
          <>
            <div className="scrim clear" onMouseDown={close} />
            <ThemePicker key={`${freshOnEachOpen}-${mode.spaceId}`} state={state} spaceId={mode.spaceId} close={close} />
          </>
        )
      case 'canvas-create':
        return (
          <>
            <div className="scrim" onMouseDown={close} />
            <CanvasCreateModal key={freshOnEachOpen} close={close} incognito={Boolean(state?.incognito)} />
          </>
        )
      case 'live-folder':
        return (
          <>
            <div className="scrim" onMouseDown={close} />
            <LiveFolderEditor key={`${freshOnEachOpen}-${mode.folderId}`} state={state} close={close} folderId={mode.folderId} />
          </>
        )
      case 'share-picker':
        return (
          <>
            <div className="scrim" onMouseDown={close} />
            <SharePicker key={mode.id} mode={mode} />
          </>
        )
      case 'bends':
        return <BendsPopover key={freshOnEachOpen} state={state} anchor={mode.anchor} close={close} />
      case 'bend-editor':
        return <BendEditor state={state} mode={mode} close={close} />
      case 'bend-review':
        return (
          <>
            <div className="scrim" onMouseDown={() => dispatch({ type: 'bend', op: 'answerReview', id: state.bends?.review?.id ?? '', add: false, spaces: 'this' })} />
            <BendReview key={freshOnEachOpen} state={state} />
          </>
        )
      case 'bend-import':
        return (
          <>
            <div className="scrim" onMouseDown={close} />
            <BendImport key={freshOnEachOpen} state={state} close={close} />
          </>
        )
      case 'peek':
        return <PeekFrame card={mode.card} peekUrl={state.peek?.url} />
      case 'split-drop':
        return <SplitDropZones state={state} overlayInWindow={state.layout.content} />
      case 'agent-note':
        return <AgentNote key={freshOnEachOpen} state={state} itemId={mode.itemId} pageInOverlay={mode.page} readable={mode.readable} close={close} />
      case 'capture':
        return <Capture key={freshOnEachOpen} state={state} pageInOverlay={mode.page} close={close} />
      case 'tour':
        return <TourCard state={state} close={endTour} />
      case 'onboarding':
        return <Onboarding state={state} screen={mode.screen} />
      case 'update':
        return (
          <>
            <div className="scrim intro-scrim" onMouseDown={close} />
            <UpdateReady key={freshOnEachOpen} update={state.update} close={close} />
          </>
        )
      case 'whats-new':
        return (
          <>
            <div className="scrim intro-scrim" onMouseDown={close} />
            <WhatsNew key={freshOnEachOpen} releases={mode.releases} spotlights={mode.spotlights} boards={mode.boards} close={close} />
          </>
        )
    }
  })()

  const isPinningOverlay = TOOLBAR_PINNING_OVERLAYS.has(mode.kind)
  const showFloatingTopToolbar = !!state.topToolbarRevealed && (mode.kind === 'sidebar' || isPinningOverlay)

  return (
    <>
      {showFloatingTopToolbar ? <FloatingTopToolbarLayer state={state} inert={isPinningOverlay} /> : null}
      <Suspense fallback={null}>{body}</Suspense>
    </>
  )
}

type Point = { x: number; y: number }
type PaneView = AppState['layout']['views'][number]

const distance = (rect: Rect, point: Point) =>
  Math.hypot(Math.max(rect.x - point.x, 0, point.x - rect.x - rect.width), Math.max(rect.y - point.y, 0, point.y - rect.y - rect.height))

function nearestPaneWithBar(views: PaneView[], point: Point) {
  const panes = views.map((view) => ({ id: view.id, rect: view.bar ? { ...view.bar, height: view.bar.height + view.rect.height } : view.rect }))
  return panes.reduce((nearest, pane) => (distance(pane.rect, point) < distance(nearest.rect, point) ? pane : nearest))
}

function useEndMissedTabDrag() {
  useEffect(() => {
    const shown = Date.now()
    const endTabDrag = (event: MouseEvent) => {
      if (event.type === 'mousedown' || (event.buttons === 0 && Date.now() - shown > 300)) dispatch({ type: 'tabDrag' })
    }
    window.addEventListener('mousemove', endTabDrag)
    window.addEventListener('mousedown', endTabDrag)
    return () => {
      window.removeEventListener('mousemove', endTabDrag)
      window.removeEventListener('mousedown', endTabDrag)
    }
  }, [])
}

function SplitDropZones({ state, overlayInWindow }: { state: AppState; overlayInWindow: Point }) {
  const [zone, setZone] = useState<{ target: ID; side: Side; rect: Rect }>()
  const dragged = state.tabDrag ? findItem(state, state.tabDrag)?.item : undefined
  const { content, views, splitId } = state.layout
  const split = splitId ? activeSpace(state).splits.find((candidate) => candidate.id === splitId) : undefined
  useEndMissedTabDrag()

  const zoneAt = (clientX: number, clientY: number) => {
    if (!dragged || views.length === 0) return undefined
    const pointInWindow = { x: clientX + overlayInWindow.x, y: clientY + overlayInWindow.y }
    const pane = nearestPaneWithBar(views, pointInWindow)
    const side = sideAt(pane.rect, pointInWindow.x, pointInWindow.y)
    const root = split && paneIds(split.root).includes(pane.id) ? split.root : undefined
    if (!placePane(root, pane.id, dragged.id, side)) return undefined
    return { target: pane.id, side, rect: previewRect(pane.rect, side) }
  }

  const full = !!split && paneIds(split.root).length >= MAX_PANES && !paneIds(split.root).includes(dragged?.id ?? '')
  return (
    <div
      className="split-drop"
      style={{ left: content.x - overlayInWindow.x, top: content.y - overlayInWindow.y, width: content.width, height: content.height }}
      onDragOver={(event) => {
        const next = zoneAt(event.clientX, event.clientY)
        if (next) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
        }
        if (next?.target !== zone?.target || next?.side !== zone?.side) setZone(next)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setZone(undefined)
      }}
      onDrop={(event) => {
        event.preventDefault()
        const dropZone = zoneAt(event.clientX, event.clientY)
        setZone(undefined)
        if (dropZone && dragged) dispatch({ type: 'placeInSplit', id: dragged.id, target: dropZone.target, side: dropZone.side })
        else dispatch({ type: 'tabDrag' })
      }}
    >
      {zone && dragged ? (
        <div
          className={`split-drop-zone ${zone.side}`}
          style={{ left: zone.rect.x - content.x, top: zone.rect.y - content.y, width: zone.rect.width, height: zone.rect.height }}
        >
          <span className="split-drop-tab">
            <Favicon url={dragged.url} favicon={state.live[dragged.id]?.favicon ?? dragged.favicon} />
            <span>{state.live[dragged.id]?.title || dragged.title || displayHost(dragged.url)}</span>
          </span>
        </div>
      ) : full ? (
        <div className="split-drop-full">Split View holds up to 4 tabs</div>
      ) : null}
    </div>
  )
}

function PeekFrame({ card, peekUrl }: { card: Rect; peekUrl?: string }) {
  const peek = (op: 'close' | 'expand' | 'split') => () => dispatch({ type: 'peek', op })
  return (
    <>
      <div className="scrim" onMouseDown={peek('close')} />
      <div className="peek-buttons" style={{ left: card.x + card.width, top: card.y, width: card.x }}>
        <button title="Close (Esc)" onClick={peek('close')}>
          <Icon name="x" />
        </button>
        <button title={`Open as a tab (${isMac ? '⌘O' : 'Ctrl+O'})`} onClick={peek('expand')}>
          <Icon name="expand" />
        </button>
        <button title={`Open in split view (${isMac ? '⌘⇧O' : 'Ctrl+Shift+O'})`} onClick={peek('split')}>
          <Icon name="split" />
        </button>
        <button title="Copy URL" aria-label="Copy URL" onClick={() => dispatch({ type: 'copyUrl' })}>
          <Icon name="link" />
        </button>
        <button
          title="Open in Little Window"
          aria-label="Open in Little Window"
          disabled={!peekUrl}
          onClick={() => {
            if (peekUrl) dispatch({ type: 'littleArc', url: peekUrl })
            dispatch({ type: 'peek', op: 'close' })
          }}
        >
          <Icon name="external" />
        </button>
      </div>
    </>
  )
}

let lastFindQuery = ''
let lastMatchCase = false

function FindBar({ openTick }: { openTick: number }) {
  const [query, setQuery] = useState(lastFindQuery)
  const [matchCase, setMatchCase] = useState(lastMatchCase)
  const [count, setCount] = useState<{ active: number; matches: number }>()
  const input = useRef<HTMLInputElement>(null)
  const queryRef = useRef(query)
  const matchCaseRef = useRef(matchCase)
  const composing = useRef(false)
  queryRef.current = query
  matchCaseRef.current = matchCase
  lastFindQuery = query
  lastMatchCase = matchCase

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
    if (queryRef.current) {
      dispatch({ type: 'find', query: queryRef.current, matchCase: matchCaseRef.current })
    }
    return arc.onFind((found) => {
      if (found.step) {
        if (queryRef.current) {
          dispatch({ type: 'find', query: queryRef.current, forward: found.step > 0, findNext: true, matchCase: matchCaseRef.current })
        }
        input.current?.focus()
      } else if (found.matches !== undefined) setCount({ active: found.active ?? 0, matches: found.matches })
    })
  }, [])

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [openTick])

  return (
    <div className="findbar">
      <Icon name="search" size={15} />
      <input
        ref={input}
        value={query}
        placeholder="Find in page"
        spellCheck={false}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={(event) => {
          composing.current = false
          const value = event.currentTarget.value
          setQuery(value)
          if (!value) setCount(undefined)
          dispatch({ type: 'find', query: value, matchCase })
        }}
        onChange={(event) => {
          const value = event.target.value
          setQuery(value)
          if (!value) setCount(undefined)
          if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) {
            dispatch({ type: 'find', query: value, matchCase })
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return
          if (event.key === 'Enter') {
            event.preventDefault()
            if (query) dispatch({ type: 'find', query, forward: !event.shiftKey, findNext: true, matchCase })
          }
        }}
      />
      {count && query ? (
        <span className="count">
          {count.matches ? count.active : 0}/{count.matches}
        </span>
      ) : null}
      <button
        type="button"
        className={cx('icon-btn find-case', matchCase && 'active')}
        title="Match case"
        aria-label="Match case"
        aria-pressed={matchCase}
        onClick={() => {
          const next = !matchCase
          setMatchCase(next)
          lastMatchCase = next
          if (query) dispatch({ type: 'find', query, matchCase: next, reset: true })
          input.current?.focus()
        }}
      >
        Aa
      </button>
      <button className="icon-btn" title="Previous" onClick={() => query && dispatch({ type: 'find', query, forward: false, findNext: true, matchCase })}>
        <Icon name="up" />
      </button>
      <button className="icon-btn" title="Next" onClick={() => query && dispatch({ type: 'find', query, forward: true, findNext: true, matchCase })}>
        <Icon name="down" />
      </button>
      <button className="icon-btn" title="Close" onClick={() => dispatch({ type: 'stopFind' })}>
        <Icon name="x" />
      </button>
    </div>
  )
}

function Switcher({ state, order, index }: { state: AppState; order: string[]; index: number }) {
  const items = order
    .slice(0, 8)
    .map((id) => ({ id, item: findItem(state, id)?.item }))
    .filter((entry): entry is { id: string; item: NonNullable<ReturnType<typeof findItem>>['item'] } => !!entry.item)
  const selectedPosition = items.length > 0 ? index % items.length : -1
  return (
    <>
      <div className="scrim" style={{ background: 'transparent' }} />
      <div className="panel switcher">
        {items.map(({ id, item }, position) => {
          const live = state.live[id]
          return (
            <div key={id} className={cx('switch-card', position === selectedPosition && 'sel')}>
              <Favicon url={item.url} favicon={live?.favicon ?? item.favicon} />
              <span className="t">{tabTitle(item, live?.title)}</span>
            </div>
          )
        })}
      </div>
    </>
  )
}

/** Only while the sidebar, which shows toasts otherwise, is hidden under an open panel. */
function Toast() {
  const toast = useToast()
  if (!toast) return null
  return (
    <div className="notices overlay-notices">
      <div className="toast">{toast}</div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <Toast />
  </>
)
