import type { CompactModePolicy, Rect, Settings } from './types.ts'

export const SIDEBAR_PAD = 8
export const SIDEBAR_GAP = 6
export const FLOATING_SIDEBAR_INSET = 4
export const TOP_BAR_HEIGHT = 32
export const URL_FIELD_HEIGHT = 36
export const TOP_TOOLBAR_REVEAL_TRIGGER_PX = 8
export const TOP_TOOLBAR_REVEAL_GRACE_PX = 24
export const TOP_TOOLBAR_REVEAL_SHADOW_PAD = 20
export const SIDEBAR_OVERLAY_SHADOW_PAD = 24

export const COMPACT_MODE_POLICIES = [
  { value: 'sidebar', label: 'Sidebar only' },
  { value: 'top', label: 'Top toolbar only' },
  { value: 'both', label: 'Both' }
] as const satisfies readonly { value: CompactModePolicy; label: string }[]

export const SIDEBAR_CSS_LENGTHS = {
  '--sidebar-pad': SIDEBAR_PAD,
  '--sidebar-gap': SIDEBAR_GAP,
  '--floating-sidebar-inset': FLOATING_SIDEBAR_INSET,
  '--top-bar-height': TOP_BAR_HEIGHT,
  '--url-field-height': URL_FIELD_HEIGHT
}

export function normalizeCompactModePolicy(policy: CompactModePolicy | undefined): CompactModePolicy {
  return policy === 'top' || policy === 'both' || policy === 'sidebar' ? policy : 'sidebar'
}

export function isSidebarAutoHidden(settings: Pick<Settings, 'compactModePolicy'>, compactActive: boolean): boolean {
  if (!compactActive) return false
  const policy = normalizeCompactModePolicy(settings.compactModePolicy)
  return policy === 'sidebar' || policy === 'both'
}

export function isTopToolbarAutoHidden(settings: Pick<Settings, 'topToolbar' | 'compactModePolicy'>, compactActive: boolean): boolean {
  if (!compactActive || !settings.topToolbar) return false
  const policy = normalizeCompactModePolicy(settings.compactModePolicy)
  return policy === 'top' || policy === 'both'
}

/** Computes overlay bounds when floating sidebar and/or top toolbar are revealed. */
export function compactOverlayBounds(
  size: { width: number; height: number },
  settings: Pick<Settings, 'sidebarWidth' | 'sidebarRight' | 'topToolbar' | 'compactModePolicy'>,
  state: { sidebarRevealed: boolean; topToolbarRevealed: boolean; tabDrag?: boolean },
  topToolbarHeight: number,
  pad: number = SIDEBAR_OVERLAY_SHADOW_PAD,
  dockedTopHeight?: number
): Rect | undefined {
  const { width, height } = size
  if (state.tabDrag) return { x: 0, y: 0, width, height }
  if (state.sidebarRevealed && state.topToolbarRevealed) {
    return { x: 0, y: 0, width, height }
  }
  if (state.topToolbarRevealed) {
    return { x: 0, y: 0, width, height: Math.min(height, topToolbarHeight + TOP_TOOLBAR_REVEAL_SHADOW_PAD) }
  }
  if (state.sidebarRevealed) {
    const sidebarWidth = Math.min(width, settings.sidebarWidth + pad)
    const top = dockedTopHeight ?? (settings.topToolbar && !isTopToolbarAutoHidden(settings, true) ? topToolbarHeight : 0)
    return {
      x: settings.sidebarRight ? width - sidebarWidth : 0,
      y: top,
      width: sidebarWidth,
      height: Math.max(100, height - top)
    }
  }
  return undefined
}

export type ChromeContextMenuTarget = 'sidebar' | 'bookmarkBar' | 'topToolbar'

export interface ChromeContextMenuRects {
  sidebar?: Rect
  bookmarkBar?: Rect
  topToolbar?: Rect
}

export function pointInRect(rect: Rect | undefined, x: number, y: number): boolean {
  return !!rect && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
}

/**
 * Resolves a `system-context-menu` screen point into client-relative DIP coordinates.
 * On Windows, `rawPoint` may be physical pixels (requiring `screenToDipPoint`) or already DIPs
 * depending on Electron/DPI scaling, whereas `cursorDipPoint` (`screen.getCursorScreenPoint()`)
 * is always in DIPs matching `getContentBounds()`.
 * Keyboard-triggered system menus report `(-1, -1)` and return `undefined` so native behavior stays intact.
 */
export function resolveSystemContextMenuClientPoint(params: {
  rawPoint: { x: number; y: number }
  convertedDipPoint: { x: number; y: number }
  cursorDipPoint?: { x: number; y: number }
  contentBounds: Rect
}): { x: number; y: number } | undefined {
  const { rawPoint, convertedDipPoint, cursorDipPoint, contentBounds } = params
  if (rawPoint.x === -1 && rawPoint.y === -1) return undefined

  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

  let screenDip = convertedDipPoint
  if (cursorDipPoint) {
    const rawDist = dist(rawPoint, cursorDipPoint)
    const convDist = dist(convertedDipPoint, cursorDipPoint)
    if (convDist <= 16 || rawDist <= 16) {
      screenDip = convDist <= rawDist ? convertedDipPoint : rawPoint
    } else if (pointInRect(contentBounds, cursorDipPoint.x, cursorDipPoint.y)) {
      screenDip = cursorDipPoint
    }
  }
  return { x: screenDip.x - contentBounds.x, y: screenDip.y - contentBounds.y }
}

export type WindowDragPhase = 'start' | 'move' | 'end' | 'toggleMaximize'

export interface WindowDragState {
  dx: number
  dy: number
  width: number
  height: number
  startCursorX: number
  startCursorY: number
  osCursorActive: boolean
  startBoundsX: number
  startBoundsY: number
  startClientX: number
  startClientY: number
}

export function clampBoundsToWorkArea(bounds: Rect, workArea: Rect): Rect {
  const minX = workArea.x - bounds.width + 64
  const maxX = workArea.x + workArea.width - 64
  const minY = workArea.y
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - 64)
  return {
    ...bounds,
    x: Math.round(Math.min(maxX, Math.max(minX, bounds.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, bounds.y)))
  }
}

export function computeUnmaximizedDragAnchor(params: {
  beforeBounds: Rect
  restoredBounds: Rect
  clientX?: number
  clientY?: number
  right?: boolean
}): { dx: number; dy: number } {
  const { beforeBounds, restoredBounds, clientX, clientY, right } = params
  const maxX = Math.max(16, restoredBounds.width - 16)
  const rawDx =
    typeof clientX === 'number' && Number.isFinite(clientX)
      ? right
        ? restoredBounds.width - Math.max(16, beforeBounds.width - clientX)
        : clientX
      : Math.round(restoredBounds.width / 2)
  const dx = Math.round(Math.min(maxX, Math.max(16, rawDx)))

  const maxY = Math.max(16, restoredBounds.height - 16)
  const rawDy =
    typeof clientY === 'number' && Number.isFinite(clientY)
      ? clientY > restoredBounds.height - 24 && beforeBounds.height > 0
        ? Math.round((clientY / beforeBounds.height) * restoredBounds.height)
        : clientY
      : 20
  const dy = Math.round(Math.min(maxY, Math.max(16, rawDy)))
  return { dx, dy }
}

export function computeWindowDragBounds(
  drag: WindowDragState,
  cursor: { x: number; y: number },
  fallbackClient?: { x: number; y: number }
): { bounds: Rect; osCursorActive: boolean } {
  const osCursorActive = drag.osCursorActive || cursor.x !== drag.startCursorX || cursor.y !== drag.startCursorY
  const useFallback = !osCursorActive && fallbackClient !== undefined && Number.isFinite(fallbackClient.x) && Number.isFinite(fallbackClient.y)
  const x = useFallback ? Math.round(drag.startBoundsX + (fallbackClient.x - drag.startClientX)) : Math.round(cursor.x - drag.dx)
  const y = useFallback ? Math.round(drag.startBoundsY + (fallbackClient.y - drag.startClientY)) : Math.round(cursor.y - drag.dy)
  return { bounds: { x, y, width: drag.width, height: drag.height }, osCursorActive }
}

export function hitChromeContextMenuTarget(
  rects: ChromeContextMenuRects,
  clientPoint: { x: number; y: number } | undefined
): ChromeContextMenuTarget | undefined {
  if (!clientPoint) return undefined
  if (pointInRect(rects.sidebar, clientPoint.x, clientPoint.y)) return 'sidebar'
  if (pointInRect(rects.bookmarkBar, clientPoint.x, clientPoint.y)) return 'bookmarkBar'
  if (pointInRect(rects.topToolbar, clientPoint.x, clientPoint.y)) return 'topToolbar'
  return undefined
}
