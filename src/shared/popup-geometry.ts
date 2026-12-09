import type { Rect } from './types.ts'

/** electron-chrome-extensions PopupView.BOUNDS.minWidth / minHeight reset value on load(). */
const POPUP_MIN_CLOBBER = 25
const POPUP_PADDING = 5
const POPUP_EDGE_MARGIN = 8

export interface PopupSize {
  width: number
  height: number
}

interface PopupPlacementArgs {
  contentBounds: Rect
  anchorRect: Rect
  origin?: { x: number; y: number }
  popupSize: PopupSize
  alignment?: string
  workArea: Rect
}

/**
 * Prevents PopupView from collapsing extension popups on degenerate one-axis or 25x25
 * resize emissions after a valid preferred size has already been reported.
 */
export function resolvePopupResize(
  requested: PopupSize,
  lastGood: PopupSize | undefined
): { width: number; height: number; nextLastGood: PopupSize | undefined } {
  const isDegenerate = requested.width <= POPUP_MIN_CLOBBER || requested.height <= POPUP_MIN_CLOBBER
  if (isDegenerate && lastGood) {
    return { width: lastGood.width, height: lastGood.height, nextLastGood: lastGood }
  }
  if (!isDegenerate) {
    const kept = { width: requested.width, height: requested.height }
    return { ...kept, nextLastGood: kept }
  }
  return { width: requested.width, height: requested.height, nextLastGood: lastGood }
}

/**
 * Checks whether a screen-space cursor point lies within (or within `slack` px of) an anchor button rect.
 */
export function isPointInAnchorRect(
  point: { x: number; y: number },
  contentBounds: Rect,
  anchorRect: Rect,
  origin: { x: number; y: number } = { x: 0, y: 0 },
  slack = 8
): boolean {
  const left = contentBounds.x + origin.x + anchorRect.x - slack
  const top = contentBounds.y + origin.y + anchorRect.y - slack
  const right = left + anchorRect.width + slack * 2
  const bottom = top + anchorRect.height + slack * 2
  return point.x >= left && point.x <= right && point.y >= top && point.y <= bottom
}

export function clampPopupPosition(point: { x: number; y: number }, popupSize: PopupSize, workArea: Rect): { x: number; y: number } {
  const minX = workArea.x + POPUP_EDGE_MARGIN
  const maxX = Math.max(minX, workArea.x + workArea.width - popupSize.width - POPUP_EDGE_MARGIN)
  const minY = workArea.y + POPUP_EDGE_MARGIN
  const maxY = Math.max(minY, workArea.y + workArea.height - popupSize.height - POPUP_EDGE_MARGIN)

  return {
    x: Math.round(Math.max(minX, Math.min(point.x, maxX))),
    y: Math.round(Math.max(minY, Math.min(point.y, maxY)))
  }
}

/**
 * Computes screen coordinates for an extension popup from the parent window's content bounds
 * (avoiding Windows maximized -8px frame offset) and clamps strictly inside the display workArea.
 */
export function placeExtensionPopup(args: PopupPlacementArgs): { x: number; y: number } {
  const { contentBounds, anchorRect, popupSize, alignment, workArea } = args
  const origin = args.origin ?? { x: 0, y: 0 }
  const anchorX = contentBounds.x + origin.x + anchorRect.x
  const anchorY = contentBounds.y + origin.y + anchorRect.y

  const x = alignment?.includes('right') ? anchorX : anchorX + anchorRect.width - popupSize.width
  let y = alignment?.includes('top')
    ? anchorY - popupSize.height - POPUP_PADDING
    : anchorY + anchorRect.height + POPUP_PADDING

  const bottomLimit = workArea.y + workArea.height - POPUP_EDGE_MARGIN
  if (!alignment?.includes('top') && y + popupSize.height > bottomLimit) {
    const flippedY = anchorY - popupSize.height - POPUP_PADDING
    if (flippedY >= workArea.y + POPUP_EDGE_MARGIN) y = flippedY
  }

  return clampPopupPosition({ x, y }, popupSize, workArea)
}
