import type { Point, Rectangle } from 'electron'
import { BOOKMARK_BAR_HEIGHT, TOP_TOOLBAR_HEIGHT, topChromeHeight } from '../../shared/bookmarks'
import { compactOverlayBounds, FLOATING_SIDEBAR_INSET, SIDEBAR_GAP, SIDEBAR_OVERLAY_SHADOW_PAD, SIDEBAR_PAD, TOP_BAR_HEIGHT, URL_FIELD_HEIGHT } from '../../shared/sidebar-geometry'
import type { OverlayMode, Rect, Settings } from '../../shared/types'
import { PROMPT_WIDTH, type PromptAnchor } from '../core/prompt-view'
import { TRAFFIC_LIGHTS, TRAFFIC_LIGHTS_WIDTH } from '../core/window'

export interface WindowFrame {
  size: { width: number; height: number }
  content: Rect
  peekArea: Rect
  settings: Pick<Settings, 'sidebarVisible' | 'sidebarWidth' | 'sidebarRight' | 'topToolbar' | 'bookmarkBar' | 'compactModePolicy'>
  sidebarRevealed: boolean
  topToolbarRevealed?: boolean
  topToolbarDocked?: boolean
  captionHeight: number
}

export function overlayRect(mode: OverlayMode, frame: WindowFrame, tabDrag: boolean): Rectangle | undefined {
  const { width, height } = frame.size
  const whole = { x: 0, y: 0, width, height }
  const { content, settings } = frame
  const centeredX = (cardWidth: number) => Math.round(content.x + (content.width - cardWidth) / 2)
  switch (mode.kind) {
    case 'none':
      return undefined
    case 'sidebar': {
      const revealedTopH = TOP_TOOLBAR_HEIGHT + (settings.bookmarkBar ? BOOKMARK_BAR_HEIGHT : 0)
      const dockedTopH = topChromeHeight(settings, frame.captionHeight, true)
      return (
        compactOverlayBounds(
          frame.size,
          settings,
          {
            sidebarRevealed: frame.sidebarRevealed,
            topToolbarRevealed: !!frame.topToolbarRevealed,
            tabDrag
          },
          revealedTopH,
          SIDEBAR_OVERLAY_SHADOW_PAD,
          dockedTopH
        ) ?? whole
      )
    }
    case 'extensions':
    case 'adblock':
    case 'bends':
    case 'bookmarks-popover':
    case 'bookmark-editor':
    case 'theme-picker':
      return whole
    case 'bend-editor': {
      if (mode.picking) return content
      const panelWidth = Math.min(BEND_EDITOR.margin + (mode.tab === 'code' ? BEND_EDITOR.wide : BEND_EDITOR.width) + BEND_EDITOR.margin, content.width)
      return { x: content.x + content.width - panelWidth, y: content.y, width: panelWidth, height: Math.min(content.height, (mode.height ?? content.height) + 2 * BEND_EDITOR.margin) }
    }
    case 'peek':
      return frame.peekArea
    case 'command':
      return frame.topToolbarRevealed ? whole : content
    case 'split-drop':
    case 'capture':
    case 'agent-note':
      return content
    case 'notice': {
      const cardWidth = Math.min(440, content.width - 24)
      return { x: centeredX(cardWidth), y: content.y + 16, width: cardWidth, height: 44 }
    }
    case 'find': {
      const padX = 24
      const padTop = 16
      const padBottom = 28
      const cardWidth = Math.max(Math.min(220, width - padX * 2), Math.min(360, content.width - 16))
      const rectWidth = Math.min(width, cardWidth + padX * 2)
      const rectHeight = Math.min(height, 44 + padTop + padBottom)
      const x = Math.max(0, Math.min(width - rectWidth, content.x + content.width - cardWidth - 16 - padX))
      const y = Math.max(0, content.y + 12 - padTop)
      return { x, y, width: rectWidth, height: rectHeight }
    }
    case 'tour': {
      const cardWidth = Math.min(460, content.width - 24)
      const cardHeight = 176
      return { x: centeredX(cardWidth), y: content.y + content.height - cardHeight - 16, width: cardWidth, height: cardHeight }
    }
    default:
      return whole
  }
}

export const BEND_EDITOR = { width: 320, wide: 560, margin: 12 }

/** In the sidebar's top bar at the window's outer corner, and as much lower as the revealed sidebar is inset. */
export function trafficLightsAt(frame: WindowFrame): Point {
  return {
    x: frame.settings.sidebarRight ? frame.size.width - TRAFFIC_LIGHTS.x - TRAFFIC_LIGHTS_WIDTH : TRAFFIC_LIGHTS.x,
    y: TRAFFIC_LIGHTS.y + (!frame.topToolbarDocked && !frame.topToolbarRevealed && frame.sidebarRevealed ? FLOATING_SIDEBAR_INSET : 0)
  }
}

export function promptAnchor(frame: WindowFrame, fullscreenPage: boolean): PromptAnchor {
  const { settings, content, sidebarRevealed } = frame
  if (settings.topToolbar && !fullscreenPage) {
    const maxX = Math.max(12, frame.size.width - PROMPT_WIDTH - 12)
    const x = Math.max(12, Math.min(maxX, Math.round(frame.size.width / 2 - PROMPT_WIDTH / 2)))
    return { arrow: false, x, y: content.y + 8 }
  }
  if ((settings.sidebarVisible || sidebarRevealed) && !fullscreenPage) {
    const inset = sidebarRevealed ? FLOATING_SIDEBAR_INSET : 0
    const fieldRight = settings.sidebarRight ? frame.size.width - 10 : inset + settings.sidebarWidth - 6
    const fieldBottom = topBarY(frame, inset) + TOP_BAR_HEIGHT + SIDEBAR_GAP + URL_FIELD_HEIGHT
    return { arrow: true, x: fieldRight - 22, y: fieldBottom + 2 }
  }
  const x = settings.sidebarRight ? content.x + content.width - PROMPT_WIDTH - 12 : content.x + 12
  return { arrow: false, x, y: content.y + 12 }
}

function topBarY(frame: WindowFrame, inset: number): number {
  const caption = frame.captionHeight
  const revealed = frame.sidebarRevealed
  const right = frame.settings.sidebarRight
  // Windows' caption buttons sit top right: a left sidebar's top bar shares their strip, a right one's goes below.
  if (!caption || (revealed && !right)) return inset + SIDEBAR_PAD
  if (right) return caption + (revealed ? SIDEBAR_PAD : 0)
  return 0
}

export function peekRects(content: Rect): { card: Rectangle; local: Rect } {
  const margin = Math.round(Math.max(56, content.width * 0.08))
  const local = { x: margin, y: 4, width: Math.max(100, content.width - 2 * margin), height: Math.max(100, content.height - 8) }
  return { card: { ...local, x: content.x + local.x, y: content.y + local.y }, local }
}
