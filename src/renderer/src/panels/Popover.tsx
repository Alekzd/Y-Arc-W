import type { ReactNode } from 'react'
import type { Rect } from '../../../shared/types'
import './popover.css'

const GAP = 6
const EDGE = 8

export function Popover({ anchor, width, sidebarRight, close, children }: { anchor: Rect; width: number; sidebarRight: boolean; close: () => void; children: ReactNode }) {
  const alignRight = sidebarRight || anchor.x > window.innerWidth / 2
  const wanted = alignRight ? anchor.x + anchor.width - width : anchor.x
  const left = Math.max(EDGE, Math.min(wanted, window.innerWidth - width - EDGE))
  const top = Math.min(anchor.y + anchor.height + GAP, Math.max(EDGE, window.innerHeight - 160))
  const maxHeight = Math.max(140, window.innerHeight - top - EDGE)
  return (
    <>
      <div className="scrim clear" onMouseDown={close} />
      <div className="popover" style={{ left, top, width, maxHeight, overflowY: 'auto' }}>
        {children}
      </div>
    </>
  )
}
