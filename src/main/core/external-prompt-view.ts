import { webContents, type BrowserWindow, type Rectangle, type WebContents, type WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import { computeExternalPromptBounds, type ExternalPromptOp, type ExternalPromptRequest, type ExternalPromptSide } from '../../shared/external-prompt'
import { IPC } from '../../shared/ipc'
import type { AppState } from '../../shared/types'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

type Answer = { open: boolean; remember: boolean }
const CANCELLED: Answer = { open: false, remember: false }
const INITIAL_HEIGHT = 260
const EXIT_MS = 185
const READY_TIMEOUT_MS = 10_000
const views = new Map<number, ExternalPromptView>()

export class ExternalPromptView {
  private view: WebContentsView | undefined
  private current: { request: ExternalPromptRequest; resolve: (answer: Answer) => void } | undefined
  private content: Rectangle
  private side: ExternalPromptSide = 'left'
  private appearance: 'dark' | 'light' = 'dark'
  private height = INITIAL_HEIGHT
  private attached = false
  private ready = false
  private shownAt: number | undefined
  /** Waits for the renderer to start, or for the exit transition to end. */
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly win: BrowserWindow,
    private readonly onDismiss: () => void = () => win.webContents.focus(),
    private readonly onAttach: () => void = () => {}
  ) {
    const [width, height] = win.getContentSize()
    this.content = { x: 0, y: 0, width, height }
    ExternalPromptView.registerIpc()
    win.once('closed', () => {
      this.cancel()
      const wc = this.view?.webContents
      if (wc && !wc.isDestroyed()) wc.close()
    })
  }

  get visible(): boolean {
    return this.current !== undefined
  }

  owns(wc: WebContents): boolean {
    return this.view?.webContents === wc
  }

  setAppearance(appearance: 'dark' | 'light'): void {
    if (this.appearance !== appearance) this.setLayout(this.content, this.side, appearance)
  }

  setLayout(content: Rectangle, side: ExternalPromptSide, appearance: 'dark' | 'light'): void {
    this.content = content
    this.side = side
    this.appearance = appearance
    if (this.attached) this.place()
    const req = this.current?.request
    if (req && (req.side !== side || req.appearance !== appearance)) {
      req.side = side
      req.appearance = appearance
      this.send()
    }
  }

  sendState(state: AppState): void {
    const wc = this.view?.webContents
    if (this.visible && this.ready && wc && !wc.isDestroyed()) wc.send(IPC.state, state)
  }

  ask(req: Omit<ExternalPromptRequest, 'id' | 'side' | 'appearance'>): Promise<Answer> {
    if (this.win.isDestroyed()) return Promise.resolve(CANCELLED)
    this.view ??= this.createView()
    clearTimeout(this.timer)
    this.current?.resolve(CANCELLED)
    this.shownAt = undefined
    this.height = INITIAL_HEIGHT
    return new Promise((resolve) => {
      this.current = { request: { ...req, id: randomUUID(), side: this.side, appearance: this.appearance }, resolve }
      this.place()
      this.view?.webContents.focus()
      if (!this.ready) this.timer = setTimeout(() => this.cancel(), READY_TIMEOUT_MS)
      this.send()
    })
  }

  cancel(): void {
    clearTimeout(this.timer)
    this.resolve(CANCELLED)
    this.detach()
  }

  raise(): void {
    if (this.attached && this.view && !this.win.isDestroyed()) this.win.contentView.addChildView(this.view)
  }

  private createView(): WebContentsView {
    const view = uiView('external-prompt')
    view.setBackgroundColor('#00000000')
    const wc = view.webContents
    const id = wc.id
    views.set(id, this)
    wc.once('destroyed', () => {
      views.delete(id)
      this.ready = false
      this.cancel()
      this.view = undefined
    })
    wc.on('render-process-gone', () => wc.close())
    wc.on('did-fail-load', (_e, code, _description, _url, isMainFrame) => {
      // ERR_ABORTED also occurs during an intentional navigation or shutdown.
      if (isMainFrame && code !== -3 && !wc.isDestroyed()) wc.close()
    })
    // Escape also works while the renderer boots.
    wc.on('before-input-event', (e, input) => {
      if (!this.current || input.type !== 'keyDown' || input.key !== 'Escape') return
      e.preventDefault()
      this.answer(CANCELLED)
    })
    return view
  }

  private place(): void {
    if (!this.view || this.win.isDestroyed()) return
    const bounds = computeExternalPromptBounds(this.content, this.side, this.height)
    const [winWidth, winHeight] = this.win.getContentSize()
    // In a narrow window the sidebar may leave less room than the sheet's minimum width.
    const width = Math.min(bounds.width, winWidth)
    const height = Math.min(bounds.height, winHeight)
    this.view.setBounds({
      x: Math.max(0, Math.min(bounds.x, winWidth - width)),
      y: Math.max(0, Math.min(bounds.y, winHeight - height)),
      width,
      height
    })
    if (this.attached) return
    this.attached = true
    this.raise()
    this.onAttach()
  }

  private detach(): void {
    if (!this.attached || !this.view) return
    this.attached = false
    if (this.win.isDestroyed()) return
    this.restoreFocus()
    this.win.contentView.removeChildView(this.view)
  }

  private restoreFocus(): void {
    const wc = this.view?.webContents
    if (!wc || this.win.isDestroyed() || !this.win.isFocused()) return
    if (wc.isDestroyed() ? !webContents.getFocusedWebContents() : wc.isFocused()) this.onDismiss()
  }

  private send(): void {
    const wc = this.view?.webContents
    if (!this.ready || !wc || wc.isDestroyed()) return
    const req = this.current?.request
    if (req && this.shownAt === undefined) {
      clearTimeout(this.timer)
      this.shownAt = Date.now()
    }
    wc.send(IPC.externalPrompt, req ?? null)
  }

  private resolve(answer: Answer): void {
    const current = this.current
    if (!current) return
    this.current = undefined
    current.resolve(answer)
    this.send()
  }

  private answer(answer: Answer): void {
    clearTimeout(this.timer)
    this.resolve(answer)
    this.restoreFocus()
    this.timer = setTimeout(() => this.detach(), EXIT_MS)
  }

  private op(op: ExternalPromptOp): void {
    if (op?.kind === 'sync') {
      this.ready = true
      return this.send()
    }
    const current = this.current?.request
    if (!op || !current || op.id !== current.id) return
    if (op.kind === 'size' && Number.isFinite(op.height) && op.height > 0) {
      this.height = op.height
      return this.place()
    }
    if (op.kind !== 'answer' || typeof op.open !== 'boolean') return
    if (op.open && (this.shownAt === undefined || Date.now() - this.shownAt < (current.userActivated ? 180 : 450))) return
    this.answer({ open: op.open, remember: op.open && current.allowRemember && op.remember === true })
  }

  private static registered = false

  private static registerIpc(): void {
    if (this.registered) return
    this.registered = true
    handleUi(IPC.externalPromptOp, (e, op: ExternalPromptOp) => views.get(e.sender.id)?.op(op))
  }
}
