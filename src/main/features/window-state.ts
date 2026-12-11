// The state's `activeSpaceId`, `activeItemId`, `splits` and `sidebarVisible` are always the current window's (docs/multi-window.md).
import { isSidebarAutoHidden, normalizeCompactModePolicy } from '../../shared/sidebar-geometry.ts'
import { paneIds, removePane } from '../../shared/split.ts'
import { spaceCanvases, spaceItems } from '../../shared/tree.ts'
import type { ID, PersistedState, Rect, Settings, Space, Split, WindowView } from '../../shared/types'

const viewCompact = new WeakMap<WindowView, boolean>()

export function isViewCompact(view: WindowView, settings?: Pick<Settings, 'compactModePolicy'>): boolean {
  const tracked = viewCompact.get(view)
  if (tracked !== undefined) return tracked
  return normalizeCompactModePolicy(settings?.compactModePolicy) === 'top' ? false : !view.sidebarVisible
}

export function setViewCompact(view: WindowView, compact: boolean): void {
  viewCompact.set(view, compact)
}

export function applyCompactPolicy(settings: Pick<Settings, 'sidebarVisible' | 'compactModePolicy'>, compactActive: boolean): boolean {
  settings.sidebarVisible = !isSidebarAutoHidden(settings, compactActive)
  return compactActive
}

export function viewFromState(state: PersistedState, id: ID): WindowView {
  const view: WindowView = { id, activeSpaceId: state.activeSpaceId, selected: {}, splits: {}, sidebarVisible: state.settings.sidebarVisible }
  captureView(state, view)
  return view
}

export function newView(id: ID, spaceId: ID, bounds?: Rect): WindowView {
  const view: WindowView = { id, activeSpaceId: spaceId, selected: {}, splits: {}, sidebarVisible: true, bounds }
  viewCompact.set(view, false)
  return view
}

export function captureView(state: PersistedState, view: WindowView, compactActive?: boolean): void {
  view.activeSpaceId = state.activeSpaceId
  view.selected = {}
  view.splits = {}
  for (const s of state.spaces) {
    if (s.activeItemId) view.selected[s.id] = s.activeItemId
    if (s.splits.length) view.splits[s.id] = s.splits
  }
  view.sidebarVisible = state.settings.sidebarVisible
  if (compactActive !== undefined) viewCompact.set(view, compactActive)
  else if (normalizeCompactModePolicy(state.settings.compactModePolicy) !== 'top') viewCompact.set(view, !state.settings.sidebarVisible)
}

function sidebarVisibleForView(settings: Pick<Settings, 'compactModePolicy'>, view: WindowView): boolean {
  return normalizeCompactModePolicy(settings.compactModePolicy) === 'top'
    ? !isSidebarAutoHidden(settings, isViewCompact(view, settings))
    : view.sidebarVisible
}

export function applyView(state: PersistedState, view: WindowView, hasExtraItem?: (space: Space, id: ID) => boolean): void {
  state.activeSpaceId = spaceOf(state, view)
  for (const s of state.spaces) {
    s.activeItemId = selectedIn(state, s, view, hasExtraItem)
    s.splits = splitsIn(state, s, view)
  }
  state.settings.sidebarVisible = sidebarVisibleForView(state.settings, view)
}

export function stateForView<T extends PersistedState>(state: T, view: WindowView, hasExtraItem?: (space: Space, id: ID) => boolean): T {
  return {
    ...state,
    activeSpaceId: spaceOf(state, view),
    spaces: state.spaces.map((s) => ({ ...s, activeItemId: selectedIn(state, s, view, hasExtraItem), splits: splitsIn(state, s, view) })),
    settings: { ...state.settings, sidebarVisible: sidebarVisibleForView(state.settings, view) }
  }
}

export function inAnyView(views: WindowView[], id: ID): boolean {
  return views.some(
    (v) => Object.values(v.selected).includes(id) || Object.values(v.splits).some((list) => list.some((sp) => paneIds(sp.root).includes(id)))
  )
}

export function cascade(from: Rect, area: Rect, step = 22): Rect {
  const width = Math.min(from.width, area.width)
  const height = Math.min(from.height, area.height)
  let x = from.x + step
  let y = from.y + step
  if (x + width > area.x + area.width) x = area.x
  if (y + height > area.y + area.height) y = area.y
  return { x, y, width, height }
}

function spaceOf(state: PersistedState, view: WindowView): ID {
  return state.spaces.some((s) => s.id === view.activeSpaceId) ? view.activeSpaceId : state.spaces[0].id
}

function selectedIn(state: PersistedState, space: Space, view: WindowView, hasExtraItem?: (space: Space, id: ID) => boolean): ID | undefined {
  const id = view.selected[space.id]
  if (!id) return undefined
  if (spaceItems(state, space).some((i) => i.id === id)) return id
  if (spaceCanvases(space).some((c) => c.id === id)) return id
  return hasExtraItem?.(space, id) ? id : undefined
}

function splitsIn(state: PersistedState, space: Space, view: WindowView): Split[] {
  const list = view.splits[space.id]
  if (!list?.length) return []
  const here = new Set(spaceItems(state, space).map((i) => i.id))
  return list.flatMap((sp) => {
    let root: Split['root'] | undefined = sp.root
    for (const id of paneIds(sp.root)) if (root && !here.has(id)) root = removePane(root, id)
    if (!root || paneIds(root).length < 2) return []
    return root === sp.root ? [sp] : [{ ...sp, root }]
  })
}
