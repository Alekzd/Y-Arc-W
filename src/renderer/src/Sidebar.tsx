import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import type { DropTarget } from '../../shared/actions'
import type { AgyInstanceActivity, ClusterActivitySnapshot } from '../../shared/cli-presets'
import type { EditRequest } from '../../shared/ipc'
import { MAX_PANES, planTidyToday, type SplitPreset } from '../../shared/split'
import { locationName, type HistorySyncStatus } from '../../shared/sync'
import { spaceCanvases, spaceItems } from '../../shared/tree'
import { SIDEBAR_WIDTH, type AppState, type ID, type FeatureBoard, type OverlayMode, type PinnedCanvas, type UpdateStatus } from '../../shared/types'
import { activeSpace, activeTab, arc, cx, dispatch, displayHost, isMac, openMenu } from './api'
import { AgentMiniChip, resolveAgentBrand } from './agent-brand'
import { ExtensionBar } from './ExtensionBar'
import { Icon } from './icons'
import { MediaCards } from './media-cards'
import { DRAG_TYPE, FavoriteTile, findTab, PinnedList, readDrag, SidebarList, startDrag, type Ctx, type DropHint } from './sidebar-tree'
import { useBlankWindowDrag } from './useBlankWindowDrag'

const SWIPE_MIN_HORIZONTAL_RATIO = 1.5
const SWIPE_GESTURE_GAP_MS = 400
const SWIPE_DISTANCE = 120
const SWIPE_COOLDOWN_MS = 500
const SPACE_DRAG_TYPE = 'application/x-yarc-space'
const SIDEBAR_BLANK_DRAG_IGNORE =
  'button, a, input, select, textarea, [role="button"], [draggable="true"], [contenteditable="true"], ' +
  '.row, .favorite, .space-name, .urlbar, .bottombar, .spaces, .sidebar-resize, ' +
  '.pinned-header-actions, .work-section-actions, .work-bulk-bar, .work-row-checkbox, ' +
  '.live-note, .favorites-drop, .empty-hint, .media-cards, .selection-action-bar, ' +
  '.update-pill, .sign-in-pill, .downloads-pill, .whats-new-hint'

function readDroppedUrl(dataTransfer: DataTransfer): string | undefined {
  const uriList = dataTransfer.getData('text/uri-list')
  const rawUri = uriList
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('#'))
  const candidate = rawUri || dataTransfer.getData('text/plain')?.trim() || ''
  if (!candidate) return undefined
  const parsed = URL.parse(candidate)
  return parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.href : undefined
}

function canDropIntoBlankZone(dataTransfer: DataTransfer, dragging: boolean, dragCanvasId: ID | undefined): boolean {
  if (dragCanvasId) return false
  const types = Array.from(dataTransfer.types ?? [])
  if (types.includes(SPACE_DRAG_TYPE)) return false
  return dragging || types.includes(DRAG_TYPE) || types.includes('text/uri-list') || types.includes('text/plain')
}

export function Sidebar({ state, floating }: { state: AppState; floating?: boolean }) {
  const space = activeSpace(state)
  const profile = state.profiles.find((owner) => owner.id === space.profileId)
  const [edit, setEdit] = useState<EditRequest>()
  const [hint, setHint] = useState<DropHint>()
  const [dragging, setDragging] = useState(false)
  const [dragId, setDragId] = useState<ID>()
  const [selectedIds, setSelectedIds] = useState<ID[]>([])
  const [tidyUndoBySpace, setTidyUndoBySpace] = useState<Record<ID, boolean>>({})
  const swipe = useRef({ distance: 0, at: 0, cooldownUntil: 0, lockedUntilGap: false })
  const newTabRow = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const right = !!state.settings.sidebarRight
  const blankDrag = useBlankWindowDrag({
    disabled: !!floating || state.fullscreen || dragging,
    right,
    ignoreSelector: SIDEBAR_BLANK_DRAG_IGNORE
  })

  useEffect(() => arc.onEdit(setEdit), [])
  useEffect(() => {
    if (state.newTabOpen) newTabRow.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [state.newTabOpen])
  useEffect(() => {
    if (!space.activeItemId) return
    const el = scrollRef.current?.querySelector('.row.active, .split-row.active')
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [space.id, space.activeItemId])
  useEffect(() => setSelectedIds([]), [space.id])
  useEffect(() => {
    if (!selectedIds.length) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedIds([])
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedIds.length])

  const visibleIds = useMemo(() => new Set(spaceItems(state, space).map((item) => item.id)), [state, space])
  const validSelectedIds = useMemo(() => selectedIds.filter((id) => visibleIds.has(id)), [selectedIds, visibleIds])
  const selectedSet = useMemo(() => new Set(validSelectedIds), [validSelectedIds])
  const toggleSelect = (id: ID) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev.filter((item) => visibleIds.has(item)), id]))
  const clearSelect = () => setSelectedIds([])
  const tidyPlan = useMemo(() => planTidyToday(space.today, space.splits), [space.today, space.splits])
  const canUndoTidy = !!tidyUndoBySpace[space.id] && space.today.length > 0

  const canvases = useMemo(() => spaceCanvases(space), [space])
  const hasPinnedItems = useMemo(() => space.pinned.some((node) => node.kind !== 'canvas'), [space.pinned])
  const dragTab = dragId ? findTab(state, space, dragId) : undefined
  const dragCanvasId = dragId && canvases.some((canvas) => canvas.id === dragId) ? dragId : undefined
  const ctx: Ctx = { state, space, edit, setEdit, hint, setHint, dragging, dragTab, dragCanvasId, selectedIds: selectedSet, onToggleSelect: toggleSelect, onClearSelect: clearSelect }
  const { live, url } = activeTab(state, space)
  const favorites = profile?.favorites ?? []
  const hideInlineControls = !!state.settings.topToolbar
  const belowToolbar = !!state.settings.topToolbar && state.topToolbarRevealed === undefined
  const spaceIndex = Math.max(0, state.spaces.findIndex((item) => item.id === space.id))
  const prevSpace = useRef<{ id: ID; index: number }>({ id: space.id, index: spaceIndex })
  const [spaceEnter, setSpaceEnter] = useState<'next' | 'prev' | null>(null)

  useLayoutEffect(() => {
    const prev = prevSpace.current
    if (prev.id === space.id) {
      prev.index = spaceIndex
      return
    }
    const count = state.spaces.length
    let dir: 'next' | 'prev' = spaceIndex >= prev.index ? 'next' : 'prev'
    if (count > 2) {
      if (prev.index === count - 1 && spaceIndex === 0) dir = 'next'
      else if (prev.index === 0 && spaceIndex === count - 1) dir = 'prev'
    }
    prevSpace.current = { id: space.id, index: spaceIndex }
    setSpaceEnter(dir)
  }, [space.id, spaceIndex, state.spaces.length])

  useEffect(() => {
    if (!spaceEnter) return
    const timer = setTimeout(() => setSpaceEnter(null), 240)
    return () => clearTimeout(timer)
  }, [spaceEnter, space.id])

  const switchSpaceOnSwipe = (event: React.WheelEvent) => {
    if (event.ctrlKey || state.spaces.length <= 1) return
    if (Math.abs(event.deltaX) < Math.abs(event.deltaY) * SWIPE_MIN_HORIZONTAL_RATIO) return
    const now = Date.now()
    const gap = now - swipe.current.at
    swipe.current.at = now
    if (gap > SWIPE_GESTURE_GAP_MS) {
      swipe.current.distance = 0
      swipe.current.lockedUntilGap = false
    }
    if (swipe.current.lockedUntilGap || now < swipe.current.cooldownUntil) return
    swipe.current.distance += event.deltaX
    if (Math.abs(swipe.current.distance) > SWIPE_DISTANCE) {
      dispatch({ type: 'switchSpaceRelative', delta: swipe.current.distance > 0 ? 1 : -1 })
      swipe.current.distance = 0
      swipe.current.cooldownUntil = now + SWIPE_COOLDOWN_MS
      swipe.current.lockedUntilGap = true
    }
  }

  const onDrop = (event: DragEvent, to: DropTarget) => {
    event.preventDefault()
    event.stopPropagation()
    const id = readDrag(event)
    setHint(undefined)
    setDragging(false)
    if (id) {
      dispatch({ type: 'move', id, to })
      return
    }
    const droppedUrl = readDroppedUrl(event.dataTransfer)
    if (droppedUrl) dispatch({ type: 'open', url: droppedUrl, where: 'tab' })
  }

  return (
    <div
      className={cx('sidebar', floating && 'floating', right && 'right', belowToolbar && 'below-toolbar', dragging && 'tab-dragging', !floating && state.sidebarEntrance)}
      style={{ width: state.settings.sidebarWidth, [right ? 'right' : 'left']: 0 }}
      onWheel={switchSpaceOnSwipe}
      onPointerDown={blankDrag.onPointerDown}
      onDoubleClick={blankDrag.onDoubleClick}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement | null
        if (target?.closest('input, textarea, [contenteditable="true"]')) return
        if (event.defaultPrevented) return
        event.preventDefault()
        dispatch({ type: 'sidebarMenu' })
      }}
      onDragStart={(event) => {
        blankDrag.cancel()
        setDragging(true)
        // The row's own handler has just set what's dragged.
        const id = readDrag(event)
        setDragId(id)
        if (id && findTab(state, space, id)) dispatch({ type: 'tabDrag', id })
      }}
      onDragEnd={() => {
        // Fires however the drag ends, even with Escape or outside the window.
        setDragging(false)
        setDragId(undefined)
        setHint(undefined)
        dispatch({ type: 'tabDrag' })
      }}
    >
      <ResizeHandle width={state.settings.sidebarWidth} right={right} />
      {!hideInlineControls ? (
        <>
          <TopBar state={state} />

          <div
            className="urlbar"
            role="button"
            tabIndex={0}
            onClick={() => void arc.dispatch({ type: 'command', id: 'editUrl' })}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                void arc.dispatch({ type: 'command', id: 'editUrl' })
              }
            }}
            title={url}
          >
            <Icon name={!url ? 'search' : url.startsWith('https:') ? 'lock' : 'globe'} size={13} />
            <span className={cx('host', !url && 'placeholder')}>{url ? displayHost(url) : 'Search or Enter URL…'}</span>
            {live && state.adblockOn && /^https?:/.test(live.url) ? (
              <button
                className={cx('icon-btn shield', !live.shielded && 'off')}
                title={live.shielded ? `${live.blocked} ads & trackers blocked` : 'Ads allowed on this site'}
                onClick={(event) => {
                  event.stopPropagation()
                  const { x, y, width, height } = event.currentTarget.getBoundingClientRect()
                  dispatch({ type: 'adblockPopover', anchor: { x, y, width, height } })
                }}
              >
                <Icon name="shield" size={14} />
                {live.shielded && live.blocked > 0 ? <span className="count">{live.blocked > 99 ? '99+' : live.blocked}</span> : null}
              </button>
            ) : null}
            {live && /^https?:/.test(live.url) ? (
              <button
                className={cx('icon-btn bend-button', live.bends > 0 && 'on')}
                title={live.bends ? `Bends on this site: ${live.bends} on${live.bendsAttention ? ', and one needs a look' : ''}` : 'Bend this site'}
                onClick={(event) => {
                  event.stopPropagation()
                  const { x, y, width, height } = event.currentTarget.getBoundingClientRect()
                  dispatch({ type: 'bend', op: 'popover', anchor: { x, y, width, height } })
                }}
              >
                <Icon name="bend" size={14} />
                {live.bendsAttention ? <span className="bend-dot" /> : null}
              </button>
            ) : null}
            <span className="extension-bar" onClick={(event) => event.stopPropagation()}>
              <ExtensionBar state={state} profileId={space.profileId} tab={live?.wcId} />
            </span>
          </div>
        </>
      ) : null}

      {favorites.length > 0 ? (
        <div className="favorites" onDragOver={(event) => event.preventDefault()} onDrop={(event) => onDrop(event, { section: 'favorites', index: favorites.length })}>
          {favorites.map((favorite, index) => (
            <FavoriteTile key={favorite.id} item={favorite} index={index} ctx={ctx} onDrop={onDrop} />
          ))}
        </div>
      ) : dragging ? (
        <div
          className={cx('favorites-drop', hint && 'section' in hint && hint.section === 'favorites' && 'drop-into')}
          onDragOver={(event) => {
            event.preventDefault()
            setHint({ section: 'favorites' })
          }}
          onDrop={(event) => onDrop(event, { section: 'favorites', index: 0 })}
        >
          Drop to add to Favorites
        </div>
      ) : null}

      <div
        ref={scrollRef}
        className="scroll"
        onDragOver={(event) => {
          const target = event.target as Element | null
          if (event.defaultPrevented || target?.closest('.pinned-section, .work-section') || !canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) {
            return
          }
          event.preventDefault()
          if (!(hint && 'section' in hint && hint.section === 'today')) setHint({ section: 'today' })
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null) && hint && 'section' in hint && hint.section === 'today') {
            setHint(undefined)
          }
        }}
        onDrop={(event) => {
          const target = event.target as Element | null
          if (event.defaultPrevented || target?.closest('.pinned-section, .work-section') || !canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) {
            return
          }
          onDrop(event, { section: 'today', index: space.today.length })
        }}
      >
        <div
          key={space.id}
          className={cx('space-view', spaceEnter && `space-enter-${spaceEnter}`)}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setSpaceEnter(null)
          }}
        >
          <div className="space-name" onContextMenu={openMenu({ type: 'spaceMenu', id: space.id })}>
            {space.emoji ? <span>{space.emoji}</span> : null}
            <span className="space-name-label">{space.name}</span>
            <button
              type="button"
              className="icon-btn space-edit-btn"
              title="Edit Space…"
              aria-label="Edit Space…"
              onClick={() => dispatch({ type: 'command', id: 'editSpace' })}
            >
              <Icon name="sliders" size={13} />
            </button>
          </div>

          <div
            className={cx('pinned-header', hint && 'section' in hint && hint.section === 'pinned' && 'drop-into')}
            onDragOver={(event) => {
              if (!canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) return
              event.preventDefault()
              event.stopPropagation()
              if (!(hint && 'section' in hint && hint.section === 'pinned')) setHint({ section: 'pinned' })
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null) && hint && 'section' in hint && hint.section === 'pinned') {
                setHint(undefined)
              }
            }}
            onDrop={(event) => {
              if (!canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) return
              onDrop(event, { section: 'pinned', index: space.pinned.length })
            }}
          >
            <span className="pinned-header-label">Pinned</span>
            <div className="pinned-header-actions">
              <button
                type="button"
                className="pinned-action"
                title={`New Folder (${isMac ? '⌘⌥⇧N' : 'Ctrl+Alt+Shift+N'})`}
                onClick={() => dispatch({ type: 'newFolder' })}
              >
                + Folder
              </button>
              <button
                type="button"
                className="icon-btn pinned-icon-action"
                title="New Live Folder…"
                aria-label="New Live Folder…"
                onClick={() => dispatch({ type: 'command', id: 'newLiveFolder' })}
              >
                <Icon name="liveFolder" size={13} />
              </button>
            </div>
          </div>

          <div
            className="pinned-section"
            onDragOver={(event) => {
              if (!canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) return
              event.preventDefault()
              event.stopPropagation()
              if (!(hint && 'section' in hint && hint.section === 'pinned')) setHint({ section: 'pinned' })
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null) && hint && 'section' in hint && hint.section === 'pinned') {
                setHint(undefined)
              }
            }}
            onDrop={(event) => {
              if (!dragCanvasId && canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) {
                onDrop(event, { section: 'pinned', index: space.pinned.length })
              }
            }}
          >
            {!hasPinnedItems && dragging && !dragCanvasId ? (
              <div className={cx('row empty-hint', hint && 'section' in hint && hint.section === 'pinned' && 'drop-into')}>Drop here to pin</div>
            ) : null}
            <PinnedList nodes={space.pinned} ctx={ctx} onDrop={onDrop} />
          </div>

          <WorkSection
            boards={canvases}
            canvases={state.workCanvases ?? []}
            ctx={ctx}
            onDrop={onDrop}
            activeItemId={space.activeItemId}
            runningWorkCanvasIds={state.runningWorkCanvasIds}
            clusterActivity={state.clusterActivity}
            edit={edit}
            setEdit={setEdit}
          />

          <div className="divider">
            <hr />
            <button
              type="button"
              onClick={() => dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })}
              title={`View Archive (${isMac ? '⌘⇧L' : 'Ctrl+Shift+L'})`}
            >
              Archive
            </button>
            {canUndoTidy ? (
              <button
                type="button"
                onClick={() => {
                  setTidyUndoBySpace((prev) => ({ ...prev, [space.id]: false }))
                  dispatch({ type: 'undoTidyToday' })
                }}
                title="Undo last Tidy Today"
              >
                Undo
              </button>
            ) : null}
            {space.today.length > 1 ? (
              <button
                type="button"
                onClick={() => {
                  if (tidyPlan.changed) setTidyUndoBySpace((prev) => ({ ...prev, [space.id]: true }))
                  dispatch({ type: 'tidyToday' })
                }}
                title="Group unpinned tabs by domain"
              >
                Tidy
              </button>
            ) : null}
            {space.today.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setTidyUndoBySpace((prev) => ({ ...prev, [space.id]: false }))
                  dispatch({ type: 'clearToday' })
                }}
                title={`Clear unpinned tabs (${isMac ? '⌘⇧K' : 'Ctrl+Shift+K'})`}
              >
                Clear
              </button>
            ) : null}
          </div>

          <div ref={newTabRow} className={cx('row newtab', state.newTabOpen && 'active')} onClick={() => dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })}>
            <Icon name="plus" size={15} />
            <span className="title">New Tab</span>
          </div>

          <div
            className={cx('today-drop-zone', hint && 'section' in hint && hint.section === 'today' && 'drop-into')}
            data-testid="sidebar-blank-drop-zone"
            onDragOver={(event) => {
              if (!canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) return
              event.preventDefault()
              event.stopPropagation()
              if (!(hint && 'section' in hint && hint.section === 'today')) setHint({ section: 'today' })
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null) && hint && 'section' in hint && hint.section === 'today') {
                setHint(undefined)
              }
            }}
            onDrop={(event) => {
              if (!canDropIntoBlankZone(event.dataTransfer, dragging, dragCanvasId)) return
              onDrop(event, { section: 'today', index: space.today.length })
            }}
          >
            <SidebarList list={space.today} ctx={ctx} section="today" onDrop={onDrop} />
          </div>
        </div>
      </div>

      {validSelectedIds.length > 0 ? (
        <SelectionActionBar
          count={validSelectedIds.length}
          onSplit={(preset) => {
            dispatch({ type: 'applySplitPreset', itemIds: validSelectedIds, preset })
            clearSelect()
          }}
          onCloseTabs={() => {
            for (const id of validSelectedIds) dispatch({ type: 'close', id })
            clearSelect()
          }}
          onClear={clearSelect}
        />
      ) : null}
      <MediaCards state={state} />
      <SignInPill sync={state.historySync} />
      <UpdatePill update={state.update} />
      {state.whatsNew && (state.update.state === 'none' || state.update.state === 'downloading') ? <WhatsNewPill boards={state.whatsNew.boards} /> : null}
      <BottomBar ctx={ctx} />
    </div>
  )
}

const SPLIT_PRESETS: { preset: SplitPreset; label: string }[] = [
  { preset: 'horizontal', label: 'Split Horizontal' },
  { preset: 'vertical', label: 'Split Vertical' },
  { preset: 'grid', label: 'Split Grid' }
]

function SelectionActionBar({
  count,
  onSplit,
  onCloseTabs,
  onClear
}: {
  count: number
  onSplit: (preset: SplitPreset) => void
  onCloseTabs: () => void
  onClear: () => void
}) {
  const canSplit = count >= 2 && count <= MAX_PANES
  return (
    <div className="selection-action-bar" role="region" aria-label="Multi-tab split actions">
      <div className="selection-action-header">
        <span>{count} selected{count > MAX_PANES ? ` (max ${MAX_PANES})` : ''}</span>
        <button type="button" className="selection-action-btn" onClick={onClear}>
          Clear
        </button>
      </div>
      <div className="selection-action-presets">
        {SPLIT_PRESETS.map(({ preset, label }) => (
          <button key={preset} type="button" className="selection-action-btn" disabled={!canSplit} onClick={() => onSplit(preset)}>
            {label}
          </button>
        ))}
        <button type="button" className="selection-action-btn" onClick={onCloseTabs} title="Close selected tabs">
          Close
        </button>
      </div>
    </div>
  )
}

function WorkRenameInput({ initial, onDone }: { initial: string; onDone: (value: string | undefined) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const doneRef = useRef(false)
  useEffect(() => {
    dispatch({ type: 'sidebarPin' })
    ref.current?.focus()
    ref.current?.select()
    let stopListening: (() => void) | undefined
    let mounted = true
    void arc.focus().then(() => {
      if (mounted) stopListening = arc.onBlur(() => ref.current?.blur())
    })
    return () => {
      mounted = false
      stopListening?.()
      dispatch({ type: 'sidebarUnpin' })
    }
  }, [])
  const finish = (value: string | undefined, refocus = false) => {
    if (doneRef.current) return
    doneRef.current = true
    onDone(value === initial ? undefined : value)
    if (refocus) dispatch({ type: 'focusPage' })
  }
  return (
    <input
      ref={ref}
      className="rename"
      defaultValue={initial}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter') finish(event.currentTarget.value, true)
        if (event.key === 'Escape') finish(undefined, true)
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}

type WorkAgents = Map<string, AgyInstanceActivity>

const genericTitleWords = new Set([
  'an', 'and', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with',
  'canvas', 'canvases', 'new', 'run', 'tab', 'task', 'untitled', 'work'
])

interface CachedTitleTokens {
  set: Set<string>
  list: string[]
}

const TITLE_TOKEN_CACHE_MAX = 256
const titleTokenCache = new Map<string, CachedTitleTokens>()
const brandAliasCache = new Map<string, string>()

function cachedAgentAlias(alias: string, workerName?: string): string {
  const key = workerName ? `${alias}\0${workerName}` : alias
  const cached = brandAliasCache.get(key)
  if (cached !== undefined) return cached

  const resolved = resolveAgentBrand(alias, workerName).alias
  if (brandAliasCache.size >= TITLE_TOKEN_CACHE_MAX) {
    const oldestKey = brandAliasCache.keys().next().value
    if (oldestKey !== undefined) brandAliasCache.delete(oldestKey)
  }
  brandAliasCache.set(key, resolved)
  return resolved
}

function titleTokens(title: string): CachedTitleTokens {
  const cached = titleTokenCache.get(title)
  if (cached) return cached

  const words = title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const set = new Set<string>()
  const list: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word.length >= 2 && /\p{L}/u.test(word) && !genericTitleWords.has(word) && !set.has(word)) {
      set.add(word)
      list.push(word)
    }
  }
  const entry: CachedTitleTokens = { set, list }
  if (titleTokenCache.size >= TITLE_TOKEN_CACHE_MAX) {
    const oldestKey = titleTokenCache.keys().next().value
    if (oldestKey !== undefined) titleTokenCache.delete(oldestKey)
  }
  titleTokenCache.set(title, entry)
  return entry
}

export function getWorkAgentsByCanvas(
  canvases: NonNullable<AppState['workCanvases']>,
  activeItemId: ID | undefined,
  activity: ClusterActivitySnapshot | undefined
): Map<ID, WorkAgents> {
  const agentsByCanvas = new Map<ID, WorkAgents>()
  const instances = activity?.workInstances ?? activity?.instances
  if (!canvases.length || !instances?.length) return agentsByCanvas

  const canvasIds = new Set<ID>()
  for (let i = 0; i < canvases.length; i++) canvasIds.add(canvases[i].id)
  const fallbackId = activeItemId && canvasIds.has(activeItemId) ? activeItemId : canvases[0].id
  let canvasTokens: { id: ID; list: string[] }[] | undefined

  for (let i = 0; i < instances.length; i++) {
    const instance = instances[i]
    if (instance.status !== 'working' && instance.status !== 'review' && instance.status !== 'blocked') continue

    let canvasId = instance.canvasId
    if (!canvasId && instance.source === 'cluster-bus') {
      if (!canvasTokens) {
        canvasTokens = new Array(canvases.length)
        for (let j = 0; j < canvases.length; j++) {
          const c = canvases[j]
          canvasTokens[j] = { id: c.id, list: titleTokens(c.title).list }
        }
      }
      const runTokens = titleTokens(instance.taskTitle ? `${instance.runTitle} ${instance.taskTitle}` : instance.runTitle).set
      let bestOverlap = 0
      canvasId = fallbackId
      for (let j = 0; j < canvasTokens.length; j++) {
        const entry = canvasTokens[j]
        const list = entry.list
        let overlap = 0
        for (let k = 0; k < list.length; k++) {
          if (runTokens.has(list[k])) overlap += 1
        }
        if (overlap > bestOverlap || (overlap > 0 && overlap === bestOverlap && entry.id === fallbackId)) {
          bestOverlap = overlap
          canvasId = entry.id
        }
      }
    }
    if (!canvasId || !canvasIds.has(canvasId)) continue

    const alias = cachedAgentAlias(instance.alias, instance.workerName)
    let agents = agentsByCanvas.get(canvasId)
    if (!agents) {
      agents = new Map()
      agentsByCanvas.set(canvasId, agents)
    }
    if (!agents.has(alias)) agents.set(alias, instance)
  }
  return agentsByCanvas
}

export const WorkAgentChips = memo(function WorkAgentChips({ agents }: { agents: WorkAgents }) {
  return (
    <>
      {Array.from(agents).slice(0, 3).map(([alias, instance]) => (
        <AgentMiniChip
          key={alias}
          compact
          alias={instance.alias}
          hint={instance.workerName}
          status={instance.status}
          title={`${instance.alias} (${instance.status})${instance.taskTitle ? ` - ${instance.taskTitle}` : ''}`}
        />
      ))}
    </>
  )
})

function useCollapsibleSection(storageKey: string, revealTrigger: string | undefined) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(storageKey) === '1'
    } catch {
      return false
    }
  })

  const setAndPersist = (next: boolean) => {
    setCollapsed(next)
    try {
      window.localStorage.setItem(storageKey, next ? '1' : '0')
    } catch {}
  }

  useEffect(() => {
    if (revealTrigger) setAndPersist(false)
  }, [revealTrigger])

  return {
    collapsed,
    toggle: () => setAndPersist(!collapsed),
    expand: () => {
      if (collapsed) setAndPersist(false)
    }
  }
}

function InteractiveBoardRow({
  node,
  ctx,
  index,
  onDrop
}: {
  node: PinnedCanvas
  ctx: Ctx
  index: number
  onDrop: (event: DragEvent, to: DropTarget) => void
}) {
  const { hint, setHint, dragCanvasId } = ctx
  const canReorder = !!dragCanvasId && dragCanvasId !== node.id
  const pos = canReorder && hint && 'id' in hint && hint.id === node.id ? hint.pos : undefined
  const cls = pos === 'before' ? 'drop-before' : pos === 'after' ? 'drop-after' : undefined
  const editing = ctx.edit?.kind === 'renameCanvas' && ctx.edit.id === node.id
  const active = ctx.space.activeItemId === node.id

  return (
    <div
      className={cx('row canvas', active && 'active', cls)}
      draggable={!editing}
      onDragStart={(event) => startDrag(event, node.id)}
      onDragOver={(event) => {
        if (!canReorder) return
        event.preventDefault()
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        const next = event.clientY - rect.top < rect.height / 2 ? 'before' : 'after'
        if (pos !== next) setHint({ id: node.id, pos: next })
      }}
      onDrop={(event) => {
        if (!canReorder) return
        onDrop(event, { section: 'canvas', index: pos === 'after' ? index + 1 : index })
      }}
      onClick={(event) => {
        if (event.detail > 1) return
        dispatch({ type: 'activate', id: node.id })
      }}
      onDoubleClick={() => ctx.setEdit({ kind: 'renameCanvas', id: node.id })}
      onContextMenu={openMenu({ type: 'canvasMenu', id: node.id })}
    >
      <span className="favicon-wrap" title="Interactive Board & Chat">
        <Icon name="boardChat" size={16} />
      </span>
      {editing ? (
        <WorkRenameInput
          initial={node.name}
          onDone={(name) => {
            ctx.setEdit(undefined)
            if (name !== undefined) dispatch({ type: 'renameCanvas', id: node.id, name })
          }}
        />
      ) : (
        <span className="title">{node.name}</span>
      )}
      {!editing ? (
        <button
          type="button"
          className="icon-btn close"
          title="Delete Canvas"
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'deleteCanvas', id: node.id })
          }}
        >
          <Icon name="x" size={14} />
        </button>
      ) : null}
    </div>
  )
}

function WorkSection({
  boards,
  canvases,
  ctx,
  onDrop,
  activeItemId,
  runningWorkCanvasIds,
  clusterActivity,
  edit,
  setEdit
}: {
  boards: PinnedCanvas[]
  canvases: NonNullable<AppState['workCanvases']>
  ctx: Ctx
  onDrop: (event: DragEvent, to: DropTarget) => void
  activeItemId: ID | undefined
  runningWorkCanvasIds?: ID[]
  clusterActivity?: ClusterActivitySnapshot
  edit: EditRequest | undefined
  setEdit: (edit: EditRequest | undefined) => void
}) {
  const activeBoardOrWorkId =
    boards.some((board) => board.id === activeItemId) || canvases.some((canvas) => canvas.id === activeItemId)
      ? activeItemId
      : undefined
  const editingId = edit?.kind === 'renameCanvas' || edit?.kind === 'renameWork' ? edit.id : undefined
  const { collapsed, toggle, expand } = useCollapsibleSection('yarc:sidebar:work-collapsed', editingId ?? activeBoardOrWorkId)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<ID[]>([])

  useEffect(() => {
    setSelectMode(false)
    setSelectedIds([])
  }, [ctx.space.id])

  useEffect(() => {
    if (canvases.length <= 1) {
      setSelectMode(false)
      setSelectedIds([])
      return
    }
    const valid = new Set(canvases.map((canvas) => canvas.id))
    setSelectedIds((prev) => {
      const filtered = prev.filter((id) => valid.has(id))
      return filtered.length === prev.length ? prev : filtered
    })
  }, [canvases])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const allSelected = canvases.length > 0 && selectedIds.length === canvases.length
  const toggleWorkSelect = (id: ID) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

  const runningIds = useMemo(() => new Set(runningWorkCanvasIds ?? []), [runningWorkCanvasIds])
  const agentsByCanvas = useMemo(
    () => getWorkAgentsByCanvas(canvases, activeItemId, clusterActivity),
    [canvases, activeItemId, clusterActivity]
  )
  const activeWorkAgents = useMemo(() => {
    const merged: WorkAgents = new Map()
    for (const agents of agentsByCanvas.values()) {
      for (const [alias, instance] of agents) {
        if (!merged.has(alias)) merged.set(alias, instance)
      }
    }
    return merged
  }, [agentsByCanvas])
  const totalCount = boards.length + canvases.length

  return (
    <div
      className="work-section"
      onDragOver={(event) => {
        if (!ctx.dragCanvasId) return
        event.preventDefault()
        ctx.setHint({ section: 'canvas' })
      }}
      onDrop={(event) => {
        if (!ctx.dragCanvasId) return
        onDrop(event, { section: 'canvas', index: boards.length })
      }}
    >
      <div className="work-section-header">
        <span className="work-section-title-group">
          <button
            type="button"
            className="section-toggle work-section-toggle"
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand Work section' : 'Collapse Work section'}
            onClick={toggle}
          >
            <span className={cx('section-chevron', !collapsed && 'open')}>
              <Icon name="chevron" size={11} />
            </span>
            <span className="work-section-label">Work</span>
            {collapsed && totalCount > 0 ? <span className="section-count">{totalCount}</span> : null}
          </button>
          {activeWorkAgents.size > 0 ? (
            <span className="work-agy-pill" title={Array.from(activeWorkAgents.keys()).join(', ')}>
              <WorkAgentChips agents={activeWorkAgents} />
              <span className="work-agy-count">{activeWorkAgents.size} Live</span>
            </span>
          ) : null}
        </span>
        <div className="work-section-actions">
          {canvases.length > 1 ? (
            <button
              type="button"
              className={cx('work-section-select-toggle', selectMode && 'active')}
              data-testid="work-section-select-toggle"
              title={selectMode ? 'Exit bulk select' : 'Select multiple Work Canvases'}
              onClick={() => {
                if (selectMode) {
                  setSelectMode(false)
                  setSelectedIds([])
                } else {
                  expand()
                  setSelectMode(true)
                }
              }}
            >
              {selectMode ? 'Done' : 'Select'}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-btn work-section-add"
            title="New Canvas or Workspace"
            aria-label="New Canvas or Workspace"
            onClick={() => {
              expand()
              dispatch({ type: 'overlay', mode: { kind: 'canvas-create' } })
            }}
          >
            <Icon name="plus" size={13} />
          </button>
        </div>
      </div>
      {!collapsed ? (
        <>
          {selectMode ? (
            <div className="work-bulk-bar">
              <button
                type="button"
                className="work-bulk-btn"
                onClick={() => setSelectedIds(allSelected ? [] : canvases.map((canvas) => canvas.id))}
              >
                {allSelected ? 'None' : 'All'}
              </button>
              <button
                type="button"
                className="work-bulk-btn work-bulk-delete"
                data-testid="work-bulk-delete-btn"
                disabled={selectedIds.length === 0}
                onClick={() => {
                  dispatch({ type: 'workDeleteMany', ids: selectedIds })
                  setSelectedIds([])
                  setSelectMode(false)
                }}
              >
                Delete ({selectedIds.length})
              </button>
            </div>
          ) : null}
          {boards.map((board, index) => (
            <InteractiveBoardRow key={board.id} node={board} ctx={ctx} index={index} onDrop={onDrop} />
          ))}
          {canvases.map((canvas) => {
            const running = runningIds.has(canvas.id)
            const editing = edit?.kind === 'renameWork' && edit.id === canvas.id
            const isSelected = selectMode && selectedSet.has(canvas.id)
            const agents = agentsByCanvas.get(canvas.id)
            return (
              <div
                key={canvas.id}
                className={cx('row work-row', activeItemId === canvas.id && 'active', isSelected && 'selected', running && 'work-running')}
                draggable={!editing && !selectMode}
                onDragStart={(event) => startDrag(event, canvas.id)}
                title={running ? `${canvas.title} (Running)` : canvas.title}
                onClick={(event) => {
                  if (event.detail > 1) return
                  if (selectMode) {
                    toggleWorkSelect(canvas.id)
                    return
                  }
                  dispatch({ type: 'workOpen', id: canvas.id })
                }}
                onDoubleClick={() => {
                  if (!selectMode) setEdit({ kind: 'renameWork', id: canvas.id })
                }}
                onContextMenu={openMenu({ type: 'workMenu', id: canvas.id })}
              >
                {selectMode ? (
                  <input
                    type="checkbox"
                    className="work-row-checkbox"
                    data-testid="work-row-checkbox"
                    checked={isSelected}
                    aria-label={`Select ${canvas.title}`}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => toggleWorkSelect(canvas.id)}
                  />
                ) : null}
                <span className="favicon-wrap" title="Realtime Agent Workspace">
                  <Icon name="agentFlow" size={16} />
                </span>
                {editing ? (
                  <WorkRenameInput
                    initial={canvas.title}
                    onDone={(title) => {
                      setEdit(undefined)
                      const clean = title?.trim()
                      if (clean) dispatch({ type: 'workRename', id: canvas.id, title: clean })
                    }}
                  />
                ) : (
                  <span className="title">{canvas.title}</span>
                )}
                {agents || running ? (
                  <div className="work-row-agents" data-testid="work-row-agents">
                    {agents ? <WorkAgentChips agents={agents} /> : null}
                    {agents && agents.size > 3 ? <span className="work-row-agents-more">+{agents.size - 3}</span> : null}
                    {running ? <span className="work-running-dot" aria-label="Running" /> : null}
                  </div>
                ) : null}
                {!editing && !selectMode ? (
                  <button
                    type="button"
                    className="icon-btn close"
                    title="Delete Work Canvas"
                    onClick={(event) => {
                      event.stopPropagation()
                      dispatch({ type: 'workDelete', id: canvas.id })
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                ) : null}
              </div>
            )
          })}
        </>
      ) : null}
    </div>
  )
}

/** Settings closes while a drive's sign-in tab is open; this keeps it one click away. */
function SignInPill({ sync }: { sync: HistorySyncStatus }) {
  if (sync.state !== 'working' || !sync.cancellable) return null
  return (
    <div className="update-pill">
      <button className="update-pill-main" title="Show Sync settings" onClick={() => dispatch({ type: 'command', id: 'historySync' })}>
        <Icon name="reload" size={13} />
        <span>Signing in to {locationName(sync.location)}…</span>
      </button>
      <button className="icon-btn update-pill-close sign-in-pill-cancel" title="Cancel signing in" onClick={() => dispatch({ type: 'syncCancel' })}>
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}

function UpdatePill({ update }: { update: UpdateStatus }) {
  const [dismissed, setDismissed] = useState(false)
  if ((update.state !== 'ready' && update.state !== 'available') || dismissed) return null
  const ready = update.state === 'ready'
  const count = ready ? Math.max(1, update.notes?.length ?? 1) : 1
  const what = count > 1 ? `${count} updates are ready (YARC ${update.version})` : `YARC ${update.version} is ready`
  return (
    <div className="update-pill">
      <button
        className="update-pill-main"
        title={ready ? `${what}. It also installs the next time you quit.` : `Download YARC ${update.version}`}
        onClick={() => dispatch({ type: 'command', id: 'installUpdate' })}
      >
        <Icon name={ready ? 'reload' : 'download'} size={13} />
        <span>{ready ? 'Restart to Update' : 'Update Available'}</span>
      </button>
      <button className="icon-btn update-pill-close" title="Hide until YARC restarts" onClick={() => setDismissed(true)}>
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}

function WhatsNewPill({ boards }: { boards: FeatureBoard[] }) {
  return (
    <div className="whats-new-hint">
      {boards.length ? (
        <div className="whats-new-boards">
          <span className="whats-new-boards-title">Try it on a canvas</span>
          {boards.map((board) => (
            <button key={board.spotlight} className="whats-new-board" onClick={() => dispatch({ type: 'openBoard', spotlight: board.spotlight })}>
              <Icon name="canvas" size={14} />
              <span>{board.title}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="update-pill">
        <button className="update-pill-main" title={boards.length ? undefined : 'See what changed in YARC'} onClick={() => dispatch({ type: 'command', id: 'whatsNew' })}>
          <Icon name="bell" size={13} />
          <span>What’s New</span>
        </button>
        <button className="icon-btn update-pill-close" title="Hide until the next update" onClick={() => dispatch({ type: 'hideWhatsNew' })}>
          <Icon name="x" size={12} />
        </button>
      </div>
    </div>
  )
}

function ResizeHandle({ width, right }: { width: number; right: boolean }) {
  const drag = useRef<{ startX: number; width: number } | undefined>(undefined)
  return (
    <div
      className="sidebar-resize"
      style={right ? { left: 0 } : { right: 0 }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { startX: event.screenX, width }
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (!start) return
        const delta = right ? start.startX - event.screenX : event.screenX - start.startX
        const next = Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, start.width + delta)))
        if (next !== width) dispatch({ type: 'settings', patch: { sidebarWidth: next } })
      }}
      onPointerUp={() => (drag.current = undefined)}
      onPointerCancel={() => (drag.current = undefined)}
      onLostPointerCapture={() => (drag.current = undefined)}
    />
  )
}

function TopBar({ state }: { state: AppState }) {
  const space = activeSpace(state)
  const live = state.peek ?? (space.activeItemId ? state.live[space.activeItemId] : undefined)
  const toggle = (
    <button className="icon-btn sidebar-toggle" title={`Toggle sidebar (${isMac ? '⌘S' : 'Ctrl+S'})`} onClick={() => dispatch({ type: 'toggleSidebar' })}>
      <Icon name="sidebar" />
    </button>
  )
  const menu = isMac ? null : (
    <button
      className="icon-btn"
      title="Menu"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        dispatch({ type: 'appMenu', x: rect.left, y: rect.bottom + 4 })
      }}
    >
      <Icon name="menu" />
    </button>
  )
  const nav = (
    <>
      <button className="icon-btn" disabled={!live?.canGoBack} onClick={() => dispatch({ type: 'back' })} title="Back">
        <Icon name="back" />
      </button>
      <button className="icon-btn" disabled={!live?.canGoForward} onClick={() => dispatch({ type: 'forward' })} title="Forward">
        <Icon name="forward" />
      </button>
      <button
        className="icon-btn"
        disabled={!live}
        onClick={(event) => dispatch(live?.loading ? { type: 'stop' } : { type: 'reload', hard: event.shiftKey })}
        title={live?.loading ? 'Stop' : 'Reload'}
      >
        <Icon name={live?.loading ? 'x' : 'reload'} />
      </button>
      <button className="icon-btn" disabled={!space.activeItemId} onClick={() => dispatch({ type: 'showStart' })} title={`Start Page (${isMac ? '⌘⇧H' : 'Alt+Home'})`}>
        <Icon name="home" />
      </button>
    </>
  )
  return (
    <div className="topbar">
      {state.settings.sidebarRight ? (
        <>
          {nav}
          <div className="spacer" />
          {menu}
          {toggle}
        </>
      ) : (
        <>
          {toggle}
          {menu}
          <div className="spacer" />
          {nav}
        </>
      )}
    </div>
  )
}

function BottomBar({ ctx }: { ctx: Ctx }) {
  const { state, space: currentSpace, hint, setHint, dragging } = ctx
  const [draggingSpaceId, setDraggingSpaceId] = useState<ID>()
  const [spaceDrop, setSpaceDrop] = useState<{ id: ID; pos: 'before' | 'after' }>()
  const spacesWheelRef = useRef({ delta: 0, at: 0, cooldownUntil: 0, lockedUntilGap: false })
  const downloading = state.downloads.some((download) => download.state === 'progressing')
  return (
    <div className="bottombar">
      <button className="icon-btn" title="Library" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'library', tab: downloading ? 'downloads' : 'archive' } })}>
        <Icon name={downloading ? 'download' : 'archive'} />
      </button>
      <div
        className="spaces"
        onWheel={(event) => {
          if (event.ctrlKey || state.spaces.length <= 1) return
          const el = event.currentTarget
          if (el.scrollWidth > el.clientWidth && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
            event.stopPropagation()
            return
          }
          event.stopPropagation()
          event.preventDefault()
          const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
          if (delta === 0) return
          const now = Date.now()
          const wheel = spacesWheelRef.current
          if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) {
            wheel.delta = 0
            wheel.at = now
            wheel.lockedUntilGap = false
            dispatch({ type: 'switchSpaceRelative', delta: delta > 0 ? 1 : -1 })
            return
          }
          const gap = now - wheel.at
          wheel.at = now
          if (gap > 200) {
            wheel.delta = 0
            wheel.lockedUntilGap = false
          }
          if (wheel.lockedUntilGap || now < wheel.cooldownUntil) return
          wheel.delta += delta
          if (Math.abs(wheel.delta) >= 40) {
            dispatch({ type: 'switchSpaceRelative', delta: wheel.delta > 0 ? 1 : -1 })
            wheel.delta = 0
            wheel.cooldownUntil = now + 200
            wheel.lockedUntilGap = true
          }
        }}
        onDragOver={(event) => {
          const isSpaceDrag = !!draggingSpaceId || event.dataTransfer.types.includes(SPACE_DRAG_TYPE)
          if (!isSpaceDrag || state.spaces.length < 2) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          const last = state.spaces[state.spaces.length - 1]
          if (event.target === event.currentTarget && last && last.id !== draggingSpaceId) {
            setSpaceDrop({ id: last.id, pos: 'after' })
          }
        }}
        onDrop={(event) => {
          const draggedSpaceId = event.dataTransfer.getData(SPACE_DRAG_TYPE) || draggingSpaceId
          if (!draggedSpaceId || event.target !== event.currentTarget) return
          event.preventDefault()
          event.stopPropagation()
          const fromIndex = state.spaces.findIndex((candidate) => candidate.id === draggedSpaceId)
          const toIndex = state.spaces.length - 1
          setDraggingSpaceId(undefined)
          setSpaceDrop(undefined)
          if (fromIndex >= 0 && toIndex !== fromIndex) {
            dispatch({ type: 'reorderSpace', id: draggedSpaceId, toIndex })
          }
        }}
      >
        {state.spaces.map((space, index) => {
          const over = !draggingSpaceId && dragging && hint && 'section' in hint && hint.section === `space:${space.id}`
          const dropPos = spaceDrop?.id === space.id ? spaceDrop.pos : undefined
          return (
            <button
              key={space.id}
              className={cx(
                'space-dot',
                space.id === currentSpace.id && 'active',
                over && 'drop-into',
                dropPos === 'before' && 'drop-before',
                dropPos === 'after' && 'drop-after'
              )}
              title={space.name}
              draggable
              onDragStart={(event) => {
                event.stopPropagation()
                event.dataTransfer.setData(SPACE_DRAG_TYPE, space.id)
                event.dataTransfer.effectAllowed = 'move'
                setDraggingSpaceId(space.id)
              }}
              onDragEnd={(event) => {
                event.stopPropagation()
                setDraggingSpaceId(undefined)
                setSpaceDrop(undefined)
              }}
              onClick={() => dispatch(space.id === currentSpace.id ? { type: 'spaceMenu', id: space.id } : { type: 'switchSpace', id: space.id })}
              onContextMenu={openMenu({ type: 'spaceMenu', id: space.id })}
              onDragOver={(event) => {
                const isSpaceDrag = !!draggingSpaceId || event.dataTransfer.types.includes(SPACE_DRAG_TYPE)
                if (isSpaceDrag) {
                  event.preventDefault()
                  event.stopPropagation()
                  event.dataTransfer.dropEffect = 'move'
                  if (draggingSpaceId === space.id) {
                    if (spaceDrop) setSpaceDrop(undefined)
                    return
                  }
                  const rect = event.currentTarget.getBoundingClientRect()
                  const pos: 'before' | 'after' = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
                  if (spaceDrop?.id !== space.id || spaceDrop.pos !== pos) setSpaceDrop({ id: space.id, pos })
                  return
                }
                event.preventDefault()
                setHint({ section: `space:${space.id}` })
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null) && spaceDrop?.id === space.id) {
                  setSpaceDrop(undefined)
                }
              }}
              onDrop={(event) => {
                event.preventDefault()
                const draggedSpaceId = event.dataTransfer.getData(SPACE_DRAG_TYPE) || draggingSpaceId
                if (draggedSpaceId) {
                  event.stopPropagation()
                  const rect = event.currentTarget.getBoundingClientRect()
                  const pos: 'before' | 'after' =
                    spaceDrop?.id === space.id
                      ? spaceDrop.pos
                      : event.clientX < rect.left + rect.width / 2
                        ? 'before'
                        : 'after'
                  const fromIndex = state.spaces.findIndex((candidate) => candidate.id === draggedSpaceId)
                  const rawIndex = pos === 'after' ? index + 1 : index
                  const toIndex = fromIndex >= 0 && fromIndex < rawIndex ? rawIndex - 1 : rawIndex
                  setDraggingSpaceId(undefined)
                  setSpaceDrop(undefined)
                  if (fromIndex >= 0 && toIndex !== fromIndex) {
                    dispatch({ type: 'reorderSpace', id: draggedSpaceId, toIndex })
                  }
                  return
                }
                const id = readDrag(event)
                setHint(undefined)
                if (id) dispatch({ type: 'moveToSpace', id, spaceId: space.id })
              }}
            >
              {space.emoji ? <span className="emoji">{space.emoji}</span> : <span className="dot" />}
              {space.agentAccess && state.settings.agentControl && (
                <span className="space-agent" title="AI apps can read this space">
                  <Icon name="sparkle" size={9} stroke={2} />
                </span>
              )}
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className="icon-btn"
        title="Theme Colors"
        aria-label="Theme Colors"
        data-testid="sidebar-theme-btn"
        onClick={() => dispatch({ type: 'overlay', mode: { kind: 'theme-picker', spaceId: currentSpace.id } as unknown as OverlayMode })}
      >
        <Icon name="sun" size={14} />
      </button>
      <button className="icon-btn" title="New space" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })}>
        <Icon name="plus" />
      </button>
    </div>
  )
}
