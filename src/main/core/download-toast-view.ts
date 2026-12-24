// Floating interactive download popup above every WebContentsView, top-right of the window.
import type { BrowserWindow, Rectangle, WebContentsView } from 'electron'
import type { DownloadToastItem, DownloadToastOp, DownloadToastState } from '../../shared/download-toast'
import { IPC } from '../../shared/ipc'
import type { ID } from '../../shared/types'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

const MAX_ITEMS = 3
const MAX_WIDTH = 368
const EDGE_INSET = 10
const TOP_GAP = 6
const AUTO_DISMISS_MS = 6000
const ERROR_DISMISS_MS = 8000

const views = new Map<number, DownloadToastView>()

export class DownloadToastView {
  private view: WebContentsView | undefined
  private items: DownloadToastItem[] = []
  private timers = new Map<ID, ReturnType<typeof setTimeout>>()
  private appearance: 'dark' | 'light' = 'dark'
  private anchor: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private size = { width: MAX_WIDTH, height: 0 }
  private attached = false
  private ready = false
  private hovered = false

  constructor(
    private readonly win: BrowserWindow,
    private readonly onOp: (op: DownloadToastOp) => void
  ) {
    DownloadToastView.registerIpc()
  }

  private createView(): WebContentsView {
    const view = uiView('download-toast')
    view.setBackgroundColor('#00000000')
    const wc = view.webContents
    const id = wc.id
    views.set(id, this)
    wc.once('destroyed', () => {
      views.delete(id)
      this.clearTimers()
    })
    this.win.once('closed', () => {
      this.clearTimers()
      if (!wc.isDestroyed()) wc.close()
    })
    return view
  }

  get visible(): boolean {
    return this.attached && this.items.length > 0
  }

  setLayout(content: Rectangle, appearance: 'dark' | 'light'): void {
    const themeChanged = this.appearance !== appearance
    const moved =
      this.anchor.x !== content.x ||
      this.anchor.y !== content.y ||
      this.anchor.width !== content.width ||
      this.anchor.height !== content.height
    this.anchor = content
    this.appearance = appearance
    if (this.items.length === 0) return
    if (themeChanged) this.send()
    if (moved) this.place()
  }

  upsert(item: DownloadToastItem): void {
    if (this.win.isDestroyed()) return
    this.view ??= this.createView()
    const idx = this.items.findIndex((existing) => existing.id === item.id)
    if (idx >= 0) this.items[idx] = item
    else this.items.unshift(item)
    if (this.items.length > MAX_ITEMS) {
      const dropped = this.items.splice(MAX_ITEMS)
      for (const old of dropped) this.clearTimer(old.id)
    }
    this.scheduleDismiss(item)
    this.send()
    this.place()
  }

  dismiss(id: ID): void {
    this.clearTimer(id)
    const next = this.items.filter((item) => item.id !== id)
    if (next.length === this.items.length) return
    this.items = next
    if (this.items.length === 0) this.hide()
    else {
      this.send()
      this.place()
    }
  }

  dismissAll(): void {
    this.clearTimers()
    this.items = []
    this.hide()
  }

  dismissFinished(): void {
    const active = this.items.filter((item) => item.state === 'progressing')
    if (active.length === this.items.length) return
    for (const item of this.items) {
      if (item.state !== 'progressing') this.clearTimer(item.id)
    }
    this.items = active
    if (this.items.length === 0) this.hide()
    else {
      this.send()
      this.place()
    }
  }

  raise(): void {
    if (this.attached && this.view && !this.win.isDestroyed()) {
      this.win.contentView.addChildView(this.view)
    }
  }

  private scheduleDismiss(item: DownloadToastItem): void {
    this.clearTimer(item.id)
    if (item.state === 'progressing' || this.hovered) return
    const ms = item.state === 'error' || item.state === 'interrupted' || item.state === 'blocked' ? ERROR_DISMISS_MS : AUTO_DISMISS_MS
    const timer = setTimeout(() => {
      this.timers.delete(item.id)
      this.dismiss(item.id)
    }, ms)
    timer.unref?.()
    this.timers.set(item.id, timer)
  }

  private rescheduleAll(): void {
    for (const item of this.items) this.scheduleDismiss(item)
  }

  private clearTimer(id: ID): void {
    const timer = this.timers.get(id)
    if (!timer) return
    clearTimeout(timer)
    this.timers.delete(id)
  }

  private clearTimers(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  private hide(): void {
    this.hovered = false
    this.send()
    if (!this.attached || !this.view) return
    this.attached = false
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view)
  }

  private send(): void {
    const wc = this.view?.webContents
    if (!this.ready || !wc || wc.isDestroyed()) return
    const payload: DownloadToastState = { items: this.items, appearance: this.appearance }
    wc.send(IPC.downloadToast, payload)
  }

  private place(): void {
    if (!this.view || this.items.length === 0 || this.win.isDestroyed()) return
    const [winWidth, winHeight] = this.win.getContentSize()
    const width = Math.min(MAX_WIDTH, Math.max(240, Math.ceil(this.size.width || MAX_WIDTH), 1))
    const height = Math.ceil(this.size.height || 0)
    if (height <= 0) {
      // Attach invisibly at initial measurement size so the renderer mounts and measures itself cleanly.
      const x = Math.max(EDGE_INSET, winWidth - width - EDGE_INSET)
      const y = Math.max(TOP_GAP, Math.round(this.anchor.y) + TOP_GAP)
      this.view.setBounds({ x, y, width, height: 1 })
    } else {
      const clampedHeight = Math.min(height, Math.max(80, winHeight - 24))
      const x = Math.max(EDGE_INSET, winWidth - width - EDGE_INSET)
      const y = Math.max(TOP_GAP, Math.min(winHeight - clampedHeight - EDGE_INSET, Math.round(this.anchor.y) + TOP_GAP))
      this.view.setBounds({ x, y, width, height: clampedHeight })
    }
    if (!this.attached) {
      this.attached = true
      this.win.contentView.addChildView(this.view)
    }
  }

  private handleOp(op: DownloadToastOp): void {
    if (op.kind === 'sync') {
      this.ready = true
      this.send()
      return
    }
    if (op.kind === 'size') {
      this.size = {
        width: Math.min(MAX_WIDTH, Math.max(240, op.width)),
        height: Math.max(0, op.height)
      }
      if (this.items.length > 0) this.place()
      return
    }
    if (op.kind === 'hover') {
      this.hovered = op.hovered
      if (op.hovered) this.clearTimers()
      else this.rescheduleAll()
      return
    }
    if (op.kind === 'dismiss') {
      this.dismiss(op.id)
      return
    }
    if (op.kind === 'dismissAll') {
      this.dismissAll()
      return
    }
    this.onOp(op)
  }

  private static ipcRegistered = false
  private static registerIpc(): void {
    if (this.ipcRegistered) return
    this.ipcRegistered = true
    handleUi(IPC.downloadToastOp, (e, op: DownloadToastOp) => views.get(e.sender.id)?.handleOp(op))
  }
}
