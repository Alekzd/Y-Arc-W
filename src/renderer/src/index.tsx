import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Action } from '../../shared/actions'
import { devtoolsWidthWithin } from '../../shared/devtools-layout'
import { dividers, dragBorder, SPLIT_GAP, type Divider } from '../../shared/split'
import { findItem } from '../../shared/tree'
import type { SwipeHint } from '../../shared/ipc'
import type { AppState, Rect } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, displayHost, isMac, useAppState, useChromeMods, useChromeTheme, useRafValue, useToast } from './api'
import { BookmarkBar } from './BookmarkBar'
import { Icon } from './icons'
import { Sea } from './sea/Sea'
import { Sidebar } from './Sidebar'
import { StartSurface } from './StartSurface'
import { TopToolbar } from './TopToolbar'
import './styles.css'
import './top-chrome.css'
import './chrome-mods.css'

if (isMac) document.body.classList.add('vibrant')

function App() {
  const state = useAppState()
  const { space, charcoal } = useChromeTheme(state)
  const toast = useToast()
  useChromeMods(state?.settings.enabledChromeMods)

  if (!state || !space) return null
  const s = state.settings
  const hidden = !s.sidebarVisible
  const fullscreenPage = state.layout.views.length === 1 && state.layout.content.x === 0 && state.layout.content.y === 0
  const topToolbarAutoHidden = state.topToolbarRevealed !== undefined
  const showTopToolbar = !!s.topToolbar && !fullscreenPage
  const showBookmarkBar = !!s.bookmarkBar && !fullscreenPage && !topToolbarAutoHidden

  return (
    <div
      className={cx(
        isMac ? 'mac' : 'win',
        hidden && 'sidebar-hidden',
        s.sidebarRight && 'sidebar-right',
        state.fullscreen && 'fullscreen',
        showTopToolbar && !topToolbarAutoHidden && 'has-top-toolbar',
        state.tabDrag && 'tab-dragging'
      )}
      style={{ height: '100%' }}
    >
      {!charcoal && space.background === 'sea' ? <Sea time="sunrise" phase={space.seaPhase} moving={state.seaMoving} water={space.color} sky={space.color2} /> : null}
      {!hidden && !fullscreenPage ? <Sidebar state={state} /> : null}
      {showTopToolbar ? <TopToolbar state={state} /> : !isMac && !state.fullscreen && !fullscreenPage ? <CaptionStrip state={state} /> : null}
      {showBookmarkBar ? <BookmarkBar state={state} /> : null}
      {hidden ? (
        <>
          {isMac && !showTopToolbar ? <div className="drag-strip" /> : null}
          <div
            className="peek-strip"
            style={s.sidebarRight ? { right: 0, top: state.layout.content.y } : { left: 0, top: state.layout.content.y }}
            onMouseEnter={() => dispatch({ type: 'sidebarReveal', show: true })}
          />
        </>
      ) : null}
      <ContentDecor state={state} />
      <DevtoolsBars state={state} />
      <AgentEdges state={state} />
      <SwipeArrow />
      <div className="notices">
        {toast ? <div className="toast">{toast}</div> : null}
      </div>
    </div>
  )
}

const SHIELD = 140

/** Behind the page, in the strip it uncovers as it slides: a shield coming in from the edge, like Chrome's, darker the closer letting go is to going. */
function SwipeArrow() {
  const [hint, setHint] = useState<SwipeHint | null>(null)
  useEffect(() => arc.onSwipe(setHint), [])
  if (!hint) return null
  const { rect, offset, step } = hint
  const back = step === 'back'
  const ready = hint.progress >= 1
  const height = ready ? SHIELD + 10 : SHIELD
  const inside = Math.min(offset, SHIELD / 2)
  const shade = ready ? 0.75 : Math.min(0.65, Math.max(hint.progress, 0.25))
  const edge = inside - SHIELD
  return (
    <div className="swipe-strip" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <div
        className="swipe-shield"
        style={{
          left: back ? edge : undefined,
          right: back ? undefined : edge,
          top: rect.height / 2 - height / 2,
          height,
          background: `color-mix(in srgb, var(--text) ${Math.round(shade * 100)}%, transparent)`
        }}
      />
      <div className="swipe-arrow" style={{ left: back ? 0 : undefined, right: back ? undefined : 0, width: inside, top: rect.height / 2 - 12 }}>
        <Icon name={step} size={24} stroke={2.4} />
      </div>
    </div>
  )
}

function CaptionStrip({ state }: { state: AppState }) {
  const { content } = state.layout
  const s = state.settings
  const left = s.sidebarVisible && !s.sidebarRight ? content.x : 0
  return <div className="caption-strip" style={{ left, right: 0, height: content.y }} />
}

function useStills(enabled: boolean): Record<string, string> {
  const [stills, setStills] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!enabled) return
    return arc.onStill(({ id, image }) => setStills((s) => ({ ...s, [id]: image })))
  }, [enabled])
  return stills
}

function isDarkRgb(color: string | undefined): boolean {
  const m = color?.match(/(\d+),\s*(\d+),\s*(\d+)/)
  if (!m) return false
  const [r, g, b] = [m[1], m[2], m[3]].map(Number)
  return 0.299 * r + 0.587 * g + 0.114 * b < 140
}

type PaneView = AppState['layout']['views'][number] & { bar: Rect }

const PANE_DRAG_MIME = 'application/x-yarc-pane'

interface PaneBarProps {
  state: AppState
  view: PaneView
  active: boolean
  canDrag: boolean
  dragging: boolean
  dropTarget: boolean
  onDragStart: (e: React.DragEvent<HTMLDivElement>) => void
  onDragOver: (e: React.DragEvent<HTMLDivElement>) => void
  onDragLeave: (e: React.DragEvent<HTMLDivElement>) => void
  onDrop: (e: React.DragEvent<HTMLDivElement>) => void
  onDragEnd: () => void
}

function PaneBar({ state, view, active, canDrag, dragging, dropTarget, onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd }: PaneBarProps) {
  const live = state.live[view.id]
  const item = findItem(state, view.id)?.item
  const url = live?.url || item?.url || ''
  const { bar } = view
  const color = live?.barColor
  const focus = (event?: React.MouseEvent) => {
    if (!active && !(event?.target as HTMLElement | null)?.closest('button')) dispatch({ type: 'activate', id: view.id })
  }
  return (
    <>
      {/* Shows in the page's rounded corners, so bar and page read as one card. */}
      <div className="pane-card" style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height + view.rect.height, background: color }} />
      <div
        className={cx('pane-bar', active && 'active', dragging && 'dragging', dropTarget && 'drop-target', color && (isDarkRgb(color) ? 'dark' : 'sampled-light'))}
        style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height, background: color }}
        draggable={canDrag}
        onMouseDown={focus}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onDragEnd={onDragEnd}
      >
        <div className="pane-nav">
          <button className="icon-btn" title="Back" disabled={!live?.canGoBack} onClick={() => dispatch({ type: 'back', id: view.id })}>
            <Icon name="back" size={15} />
          </button>
          <button className="icon-btn" title="Forward" disabled={!live?.canGoForward} onClick={() => dispatch({ type: 'forward', id: view.id })}>
            <Icon name="forward" size={15} />
          </button>
          {active ? (
            <button
              className="icon-btn"
              title={live?.loading ? 'Stop' : 'Reload'}
              disabled={!live}
              onClick={(e) => dispatch(live?.loading ? { type: 'stop', id: view.id } : { type: 'reload', id: view.id, hard: e.shiftKey })}
            >
              <Icon name={live?.loading ? 'x' : 'reload'} size={14} />
            </button>
          ) : null}
        </div>
        <div className="pane-host" title={url}>
          <button className="icon-btn link" title="Copy URL" onClick={() => dispatch({ type: 'copyUrl', id: view.id })}>
            <Icon name="link" size={13} />
          </button>
          <span
            className="host"
            onClick={() => {
              focus()
              dispatch({ type: 'command', id: 'editUrl' })
            }}
          >
            {url ? displayHost(url) : item?.title}
          </span>
        </div>
        <div className="pane-end">
          <button
            className="icon-btn split-menu"
            title="Split View"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              dispatch({ type: 'splitMenu', id: view.id, x: r.left, y: r.bottom + 4 })
            }}
          >
            <Icon name="split" size={15} />
          </button>
          <button className="icon-btn" title="Close tab" onClick={() => dispatch({ type: 'close', id: view.id })}>
            <Icon name="x" size={15} />
          </button>
        </div>
      </div>
    </>
  )
}

/** Behind the page, in the gap around it: a page an AI app is working in is ringed, so it reads at a glance as not quite the user's own. */
function AgentEdges({ state }: { state: AppState }) {
  return (
    <>
      {state.layout.views
        .filter((view) => !view.elsewhere && state.live[view.id]?.agent)
        .map((view) => (
          <div key={view.id} className="agent-edge" style={{ left: view.rect.x, top: view.rect.y, width: view.rect.width, height: view.rect.height }} />
        ))}
    </>
  )
}

function ContentDecor({ state }: { state: AppState }) {
  const { content, views, splitId } = state.layout
  const space = activeSpace(state)
  const drag = useRef<{ splitId: string; divider: Divider; start: number } | undefined>(undefined)
  const workDrag = useRef<{ canvasId: string } | undefined>(undefined)
  const [dragPaneId, setDragPaneId] = useState<string | undefined>(undefined)
  const [dropOverPaneId, setDropOverPaneId] = useState<string | undefined>(undefined)
  const stills = useStills(views.some((v) => v.elsewhere))
  const resizeRaf = useRafValue<Action>(dispatch)

  if (views.length === 0) return <StartSurface state={state} rect={content} />
  const blanks = <PageBlanks state={state} />
  const elsewhere = views
    .filter((v) => v.elsewhere)
    .map((v) => (
      <button
        key={`still-${v.id}`}
        className="content-elsewhere"
        style={{ left: v.rect.x, top: v.rect.y, width: v.rect.width, height: v.rect.height }}
        title="Open in another window. Click to show it here."
        onClick={() => dispatch({ type: 'activate', id: v.id })}
      >
        {stills[v.id] ? <img src={stills[v.id]} alt="" /> : null}
      </button>
    ))
  const split = splitId ? space.splits.find((sp) => sp.id === splitId) : undefined
  const panes = views.filter((v): v is PaneView => !!v.bar)
  const isWorkSplit = !split && !!splitId && views.length >= 2 && (state.workCanvases ?? []).some((canvas) => canvas.id === splitId)
  if ((!split && panes.length === 0 && !isWorkSplit) || views.length < 2)
    return (
      <>
        {blanks}
        {elsewhere}
      </>
    )
  const active = panes.find((v) => v.id === space.activeItemId)
  const workFocusPane = isWorkSplit && !active ? views.find((v) => v.id === space.activeItemId) : undefined
  const along = (d: Divider, e: { clientX: number; clientY: number }) => (d.dir === 'row' ? e.clientX : e.clientY)

  return (
    <>
      {blanks}
      {panes.map((v) => (
        <PaneBar
          key={`bar-${v.id}`}
          state={state}
          view={v}
          active={v === active}
          canDrag={!!split}
          dragging={dragPaneId === v.id}
          dropTarget={dropOverPaneId === v.id}
          onDragStart={(e) => {
            if (!split || (e.target as HTMLElement).closest('button')) {
              e.preventDefault()
              return
            }
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData(PANE_DRAG_MIME, v.id)
            setDragPaneId(v.id)
            setDropOverPaneId(undefined)
          }}
          onDragOver={(e) => {
            if (!split || !dragPaneId || dragPaneId === v.id) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (dropOverPaneId !== v.id) setDropOverPaneId(v.id)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropOverPaneId((cur) => (cur === v.id ? undefined : cur))
            }
          }}
          onDrop={(e) => {
            e.preventDefault()
            const sourceId = dragPaneId || e.dataTransfer.getData(PANE_DRAG_MIME)
            setDragPaneId(undefined)
            setDropOverPaneId(undefined)
            if (!split || !sourceId || sourceId === v.id) return
            if (!panes.some((p) => p.id === sourceId)) return
            dispatch({ type: 'swapInSplit', a: sourceId, b: v.id })
          }}
          onDragEnd={() => {
            setDragPaneId(undefined)
            setDropOverPaneId(undefined)
          }}
        />
      ))}
      {elsewhere}
      {active ? (
        <div
          className="focus-ring"
          style={{ left: active.bar.x - 3, top: active.bar.y - 3, width: active.bar.width + 6, height: active.bar.height + active.rect.height + 6 }}
        />
      ) : workFocusPane ? (
        <div
          className="focus-ring"
          style={{ left: workFocusPane.rect.x - 3, top: workFocusPane.rect.y - 3, width: workFocusPane.rect.width + 6, height: workFocusPane.rect.height + 6 }}
        />
      ) : null}
      {split
        ? dividers(split.root, content).map((d) => {
            const grabArea = d.dir === 'row' ? { ...d.rect, x: d.rect.x - 2, width: d.rect.width + 4 } : { ...d.rect, y: d.rect.y - 2, height: d.rect.height + 4 }
            return (
              <div
                key={`${d.path.join('.')}-${d.index}`}
                className={`split-handle ${d.dir}`}
                style={{ left: grabArea.x, top: grabArea.y, width: grabArea.width, height: grabArea.height }}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  drag.current = { splitId: split.id, divider: d, start: along(d, e) }
                }}
                onPointerMove={(e) => {
                  const g = drag.current
                  if (!g) return
                  const length = g.divider.dir === 'row' ? g.divider.group.width : g.divider.group.height
                  const sizes = dragBorder(g.divider.sizes, g.divider.index, along(g.divider, e) - g.start, length)
                  resizeRaf.schedule({ type: 'resizeSplit', splitId: g.splitId, path: g.divider.path, sizes })
                }}
                onPointerUp={() => {
                  drag.current = undefined
                  resizeRaf.flush()
                }}
                onPointerCancel={() => {
                  drag.current = undefined
                  resizeRaf.cancel()
                }}
                onLostPointerCapture={() => {
                  drag.current = undefined
                  resizeRaf.cancel()
                }}
                onDoubleClick={() => {
                  resizeRaf.cancel()
                  dispatch({ type: 'resizeSplit', splitId: split.id, path: d.path, sizes: d.sizes.map(() => 1) })
                }}
              />
            )
          })
        : isWorkSplit && views.length >= 2 && splitId
          ? (
              <div
                className="split-handle row"
                data-testid="work-split-handle"
                style={{ left: views[0].rect.x + views[0].rect.width - 2, top: content.y, width: SPLIT_GAP + 4, height: content.height }}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  workDrag.current = { canvasId: splitId }
                }}
                onPointerMove={(e) => {
                  const activeDrag = workDrag.current
                  if (!activeDrag) return
                  const ratio = Math.min(0.75, Math.max(0.25, (e.clientX - content.x) / Math.max(1, content.width)))
                  resizeRaf.schedule({ type: 'workResizeSplit', canvasId: activeDrag.canvasId, ratio })
                }}
                onPointerUp={() => {
                  workDrag.current = undefined
                  resizeRaf.flush()
                }}
                onPointerCancel={() => {
                  workDrag.current = undefined
                  resizeRaf.cancel()
                }}
                onLostPointerCapture={() => {
                  workDrag.current = undefined
                  resizeRaf.cancel()
                }}
                onDoubleClick={() => {
                  resizeRaf.cancel()
                  dispatch({ type: 'workResizeSplit', canvasId: splitId, ratio: 0.5 })
                }}
              />
            )
          : null}
    </>
  )
}

/** A tab's view is see-through until its page first paints: on the Sea, a blank page waits there instead of the whole sea. Not under canvases, which draw on the space. */
function PageBlanks({ state }: { state: AppState }) {
  if (activeSpace(state).background !== 'sea') return null
  const tabs = state.layout.views.filter((view) => !view.elsewhere && state.live[view.id])
  return tabs.map(({ id, rect }) => (
    <div key={`blank-${id}`} className={cx('page-blank', rect.x === 0 && rect.y === 0 && 'edge')} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />
  ))
}

function DevtoolsBars({ state }: { state: AppState }) {
  return (state.layout.devtools ?? []).map((docked) => {
    const pageX = state.layout.views.find((view) => view.id === docked.id)?.rect.x ?? state.layout.content.x
    return <DevtoolsBar key={docked.id} id={docked.id} bar={docked.bar} rect={docked.rect} paneWidth={docked.bar.x + docked.bar.width - pageX} />
  })
}

function DevtoolsBar({ id, bar, rect, paneWidth }: { id: string; bar: Rect; rect: Rect; paneWidth: number }) {
  const drag = useRef<{ startX: number; width: number } | undefined>(undefined)
  const barWidthRef = useRef(bar.width)
  barWidthRef.current = bar.width
  const widthRaf = useRafValue<number>((width) => {
    if (width !== barWidthRef.current) dispatch({ type: 'settings', patch: { devtoolsWidth: width } })
  })
  return (
    <>
      <div className="pane-card" style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height + rect.height }} />
      <div
        className="devtools-resize"
        style={{ left: bar.x - SPLIT_GAP, top: bar.y, width: SPLIT_GAP, height: bar.height + rect.height }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { startX: event.clientX, width: bar.width }
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (!start) return
          const width = devtoolsWidthWithin(paneWidth, start.width + start.startX - event.clientX)
          widthRaf.schedule(width)
        }}
        onPointerUp={() => {
          drag.current = undefined
          widthRaf.flush()
        }}
        onPointerCancel={() => {
          drag.current = undefined
          widthRaf.cancel()
        }}
        onLostPointerCapture={() => {
          drag.current = undefined
          widthRaf.cancel()
        }}
      />
      <div className="pane-bar devtools-bar" style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height }}>
        <span className="devtools-title">Developer Tools</span>
        <button className="icon-btn" title="Open in a separate window" onClick={() => dispatch({ type: 'devtoolsPopOut', id })}>
          <Icon name="external" size={14} />
        </button>
        <button className="icon-btn" title="Close Developer Tools" onClick={() => dispatch({ type: 'devtools', id })}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
