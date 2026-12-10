import type { ReactNode } from 'react'
import type { Rect } from '../../../shared/types'
import './popover.css'

const GAP = 6
const EDGE = 8

export function placePopover(anchor: Rect, preferredWidth: number, alignRight: boolean, gap = GAP) {
  const width = Math.max(0, Math.min(preferredWidth, window.innerWidth - 2 * EDGE))
  const wanted = alignRight ? anchor.x + anchor.width - width : anchor.x
  const left = Math.max(EDGE, Math.min(wanted, window.innerWidth - width - EDGE))
  const spaceBelow = window.innerHeight - (anchor.y + anchor.height + gap) - EDGE
  const spaceAbove = anchor.y - gap - EDGE
  if (spaceBelow < 180 && spaceAbove > spaceBelow) {
    const bottom = Math.max(EDGE, window.innerHeight - (anchor.y - gap))
    const maxHeight = Math.max(0, Math.min(spaceAbove, window.innerHeight - 2 * EDGE))
    return { left, bottom, width, maxWidth: 'calc(100vw - 16px)', maxHeight } as const
  }
  const top = Math.max(EDGE, Math.min(anchor.y + anchor.height + gap, Math.max(EDGE, window.innerHeight - EDGE)))
  const maxHeight = Math.max(0, window.innerHeight - top - EDGE)
  return { left, top, width, maxWidth: 'calc(100vw - 16px)', maxHeight } as const
}

export function Popover({ anchor, width, sidebarRight, close, children }: { anchor: Rect; width: number; sidebarRight: boolean; close: () => void; children: ReactNode }) {
  const alignRight = sidebarRight || anchor.x > window.innerWidth / 2
  const style = placePopover(anchor, width, alignRight)
  return (
    <>
      <div className="scrim clear" onMouseDown={close} />
      <div className="popover" style={{ ...style, overflowY: 'auto' }}>
        {children}
      </div>
    </>
  )
}
