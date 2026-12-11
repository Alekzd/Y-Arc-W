import type { Rectangle, View, WebContents } from 'electron'
import { IPC } from '../../shared/ipc.ts'
import type { SwipeStep } from '../core/swipe-nav'
import type { LiveTab } from '../core/tab'
import type { MainWindow } from '../core/window'

const CANCEL_SETTLE_MS = 180

export interface SwipeTarget {
  tab: LiveTab
  window: { readonly open: boolean; readonly main: MainWindow }
  relayout(): void
}

interface Swipe extends SwipeTarget {
  base: Rectangle
  step: SwipeStep
  offset: number
  progress: number
  timer?: ReturnType<typeof setTimeout>
  onDone?: () => void
}

export class PageSwipe {
  private current: Swipe | undefined
  private readonly targetOf: (page: WebContents) => SwipeTarget | undefined

  constructor(targetOf: (page: WebContents) => SwipeTarget | undefined) {
    this.targetOf = targetOf
  }

  /** Slides a tab's page `offset` toward where the swipe goes, uncovering the arrow behind it; false if this browser doesn't show it. */
  show(page: WebContents, step: SwipeStep, offset: number, progress: number): boolean {
    if (this.current?.tab.wc === page && this.current.onDone) this.end()
    const swipe = this.current?.tab.wc === page ? this.current : this.start(page)
    if (!swipe) return false
    clearTimeout(swipe.timer)
    swipe.step = step
    this.slide(swipe, offset, progress)
    return true
  }

  hide(page: WebContents, opts?: { durationMs?: number; onDone?: () => void }): boolean {
    const swipe = this.current
    if (swipe?.tab.wc !== page) return false
    clearTimeout(swipe.timer)
    swipe.onDone = opts?.onDone
    const duration = opts?.durationMs ?? CANCEL_SETTLE_MS
    if (swipe.offset <= 0.5 || duration <= 0) {
      this.end()
      return true
    }
    const { offset, progress } = swipe
    const started = performance.now()
    const settle = () => {
      const t = Math.min(1, (performance.now() - started) / duration)
      const remaining = (1 - t) ** 2
      if (remaining === 0 || swipe.tab.destroyed || !swipe.window.open) return this.end()
      this.slide(swipe, offset * remaining, progress * remaining)
      swipe.timer = setTimeout(settle, 8)
    }
    swipe.timer = setTimeout(settle, 8)
    return true
  }

  boundsFor(view: View, rect: Rectangle): Rectangle {
    if (this.current && this.current.tab.view === view) {
      this.current.base = rect
      return { ...rect, x: rect.x + Math.round(this.current.step === 'back' ? this.current.offset : -this.current.offset) }
    }
    return rect
  }

  private start(page: WebContents): Swipe | undefined {
    const target = this.targetOf(page)
    if (!target || target.tab.destroyed) return undefined
    this.end()
    this.current = { ...target, base: target.tab.view.getBounds(), step: 'back', offset: 0, progress: 0 }
    return this.current
  }

  private slide(swipe: Swipe, offset: number, progress: number): void {
    if (swipe.tab.destroyed || !swipe.window.open) return this.end()
    swipe.offset = offset
    swipe.progress = progress
    const { base } = swipe
    const back = swipe.step === 'back'
    swipe.tab.view.setBounds({ ...base, x: base.x + Math.round(back ? offset : -offset) })
    swipe.window.main.ui.send(IPC.swipe, { rect: base, offset, step: swipe.step, progress })
  }

  private end(): void {
    const swipe = this.current
    if (!swipe) return
    const onDone = swipe.onDone
    clearTimeout(swipe.timer)
    this.current = undefined
    if (swipe.window.open) {
      swipe.window.main.ui.send(IPC.swipe, null)
      if (!swipe.tab.destroyed) {
        if (swipe.window.main.isShown(swipe.tab.view)) swipe.tab.view.setBounds(swipe.base)
        else swipe.relayout()
      }
    }
    onDone?.()
  }
}
