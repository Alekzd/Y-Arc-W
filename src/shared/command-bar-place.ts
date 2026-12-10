import type { CommandBarPlace, Rect } from './types'

const COMMAND_BAR = { maxWidth: 766, windowMargin: 32, pageMargin: 16, topShare: 0.35 }

/** Centred on the window with its top at 35% of its height, moved only as far as it takes to stay over the page. */
export function commandBarPlace({ size, content }: { size: { width: number; height: number }; content: Rect }): CommandBarPlace {
  const width = Math.max(0, Math.min(COMMAND_BAR.maxWidth, size.width - 2 * COMMAND_BAR.windowMargin, content.width - 2 * COMMAND_BAR.pageMargin))
  const leftmost = content.x + COMMAND_BAR.pageMargin
  const rightmost = content.x + content.width - COMMAND_BAR.pageMargin - width
  const centred = (size.width - width) / 2
  return {
    x: Math.round(Math.min(Math.max(centred, leftmost), rightmost) - content.x),
    y: Math.round(Math.max(8, size.height * COMMAND_BAR.topShare - content.y)),
    width: Math.round(width)
  }
}
