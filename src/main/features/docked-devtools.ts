import type { Event, Input, WebContentsView } from 'electron'
import { devtoolsViewFor } from '../core/page-devtools'
import { showDevToolsPanel } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'

interface Docked {
  view: WebContentsView
  opened: Promise<void>
  settle: () => void
  onOpened: () => void
  onClosed: () => void
  onDestroyed: () => void
}

export class DockedDevtools {
  private docked = new Map<LiveTab, Docked>()

  constructor(
    private onChange: (tab: LiveTab) => void,
    private onInput: (tab: LiveTab, event: Event, input: Input) => void,
    private onFocus?: (tab: LiveTab) => void
  ) {}

  viewOf(tab: LiveTab | undefined): WebContentsView | undefined {
    return tab ? this.docked.get(tab)?.view : undefined
  }

  toggle(tab: LiveTab): void {
    if (this.docked.has(tab)) return this.close(tab)
    if (tab.wc.isDevToolsOpened()) return tab.wc.closeDevTools()
    void this.open(tab)
  }

  open(tab: LiveTab): Promise<void> {
    if (tab.destroyed) return Promise.resolve()
    if (this.docked.has(tab)) return this.docked.get(tab)!.opened
    const opened = this.dock(tab)
    this.onChange(tab)
    return opened
  }

  async openPanel(tab: LiveTab, panel: 'console'): Promise<void> {
    if (tab.destroyed) return
    if (!this.docked.has(tab) && !tab.wc.isDevToolsOpened()) {
      await this.open(tab)
    }
    if (tab.destroyed) return
    const dtWc = this.viewOf(tab)?.webContents ?? tab.wc.devToolsWebContents
    if (dtWc && !dtWc.isDestroyed()) {
      await showDevToolsPanel(dtWc, panel)
      dtWc.focus()
    }
  }

  private dock(tab: LiveTab): Promise<void> {
    const view = devtoolsViewFor(tab.wc)
    view.setBorderRadius(8)
    view.webContents.on('before-input-event', (event, input) => this.onInput(tab, event, input))
    view.webContents.on('focus', () => this.onFocus?.(tab))
    let settle!: () => void
    const opened = new Promise<void>((resolve) => {
      settle = resolve
    })
    const onOpened = () => settle()
    const onClosed = () => {
      settle()
      this.forget(tab, view)
    }
    const onDestroyed = () => {
      settle()
      this.forget(tab, view)
    }
    this.docked.set(tab, { view, opened, settle, onOpened, onClosed, onDestroyed })
    tab.wc.once('devtools-opened', onOpened)
    tab.wc.once('devtools-closed', onClosed)
    tab.wc.once('destroyed', onDestroyed)
    tab.wc.openDevTools({ mode: 'detach' })
    return opened
  }

  close(tab: LiveTab): void {
    const docked = this.docked.get(tab)
    if (!docked) return
    if (!tab.destroyed) tab.wc.closeDevTools()
    this.forget(tab, docked.view)
  }

  popOut(tab: LiveTab): void {
    const openDetached = (): void => {
      setImmediate(() => !tab.destroyed && tab.wc.openDevTools({ mode: 'detach' }))
    }
    if (!this.docked.has(tab)) return openDetached()
    tab.wc.once('devtools-closed', openDetached)
    this.close(tab)
  }

  // Chromium hit-tests the page as it is laid out now, so inspect before docking narrows it.
  async inspect(tab: LiveTab, x: number, y: number): Promise<void> {
    if (tab.destroyed) return
    if (this.docked.has(tab)) {
      await this.docked.get(tab)!.opened
      if (tab.destroyed || !this.docked.has(tab)) return
      tab.wc.inspectElement(x, y)
      return
    }
    if (tab.wc.isDevToolsOpened()) return tab.wc.inspectElement(x, y)
    await this.dock(tab)
    if (tab.destroyed || !this.docked.has(tab)) return
    tab.wc.inspectElement(x, y)
    this.onChange(tab)
  }

  private forget(tab: LiveTab, view: WebContentsView): void {
    const docked = this.docked.get(tab)
    if (docked?.view !== view) return
    this.docked.delete(tab)
    docked.settle()
    if (!tab.destroyed) {
      tab.wc.off('devtools-opened', docked.onOpened)
      tab.wc.off('devtools-closed', docked.onClosed)
      tab.wc.off('destroyed', docked.onDestroyed)
    }
    if (!view.webContents.isDestroyed()) view.webContents.close()
    this.onChange(tab)
  }
}
