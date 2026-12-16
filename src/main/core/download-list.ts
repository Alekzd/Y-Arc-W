import { app, dialog, shell, type BaseWindow, type DownloadItem, type NativeImage, type Session, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DownloadItemInfo, ID } from '../../shared/types'
import { hostOf } from '../../shared/url'
import { DownloadBurst, isDangerous, markFromInternet } from './downloads'
import { newId } from './store'

export interface DownloadHost {
  toast(text: string): void
  startedByPage(page: WebContents): boolean
  changed(): void
  progressed(): void
  finished?(path: string, unasked: boolean): void
  onDownloadStarted?(wc: WebContents): void
  windowFor?(wc: WebContents): BaseWindow | undefined
}

const SAVE_AS_TTL_MS = 15_000

export class DownloadList {
  items: DownloadItemInfo[] = []
  private burst = new DownloadBurst()
  private icons = new Map<ID, NativeImage>()
  private readonly active = new Map<ID, DownloadItem>()
  private readonly pendingSaveAs = new WeakMap<WebContents, Map<string, number>>()

  constructor(private host: DownloadHost) {}

  expectSaveAs(wc: WebContents, url: string): void {
    if (!url || wc.isDestroyed()) return
    const now = Date.now()
    let map = this.pendingSaveAs.get(wc)
    if (!map) {
      map = new Map()
      this.pendingSaveAs.set(wc, map)
    }
    for (const [k, ts] of map) {
      if (now - ts > SAVE_AS_TTL_MS) map.delete(k)
    }
    map.set(url, now)
  }

  private consumeSaveAs(wc: WebContents | undefined, item: DownloadItem): boolean {
    if (!wc) return false
    const map = this.pendingSaveAs.get(wc)
    if (!map || map.size === 0) return false
    const now = Date.now()
    for (const [k, ts] of map) {
      if (now - ts > SAVE_AS_TTL_MS) map.delete(k)
    }
    const candidates = [item.getURL(), ...item.getURLChain()]
    for (const candidate of candidates) {
      if (map.has(candidate)) {
        map.delete(candidate)
        return true
      }
    }
    return false
  }

  watch(session: Session, profileId: ID): void {
    session.on('will-download', (e, item, wc) => {
      const site = hostOf(wc && !wc.isDestroyed() ? wc.getURL() : item.getURL())
      const isSaveAs = this.consumeSaveAs(wc, item)
      const unasked = !!wc && this.host.startedByPage(wc)
      if (!isSaveAs && unasked && !this.burst.allow(`${profileId}|${site}`)) {
        e.preventDefault()
        this.host.toast(`Blocked more downloads from ${site || 'this page'}`)
        return
      }
      const filename = basename(item.getFilename()) || 'download'
      const defaultPath = this.uniquePath(app.getPath('downloads'), filename)
      const info: DownloadItemInfo = {
        id: newId(),
        filename,
        path: '',
        url: item.getURL(),
        state: 'progressing',
        active: true,
        paused: item.isPaused(),
        canResume: item.canResume(),
        received: 0,
        total: item.getTotalBytes(),
        startedAt: Date.now()
      }
      let toastedStart = false
      const syncSavePath = () => {
        const savePath = item.getSavePath()
        if (savePath && savePath !== info.path) {
          info.path = savePath
          info.filename = basename(savePath) || info.filename
          if (!toastedStart) {
            toastedStart = true
            this.host.toast(`Downloading ${info.filename}`)
          }
        }
      }
      this.active.set(info.id, item)
      this.items.unshift(info)
      item.on('updated', (_ev, state) => {
        syncSavePath()
        info.received = item.getReceivedBytes()
        info.total = item.getTotalBytes()
        info.state = state === 'interrupted' ? 'interrupted' : 'progressing'
        info.paused = item.isPaused()
        info.canResume = item.canResume()
        this.host.progressed()
      })
      item.once('done', (_ev, state) => {
        this.active.delete(info.id)
        if (!this.items.includes(info)) return
        syncSavePath()
        info.state = state
        info.active = false
        info.paused = false
        info.canResume = false
        info.received = item.getReceivedBytes()
        info.total = item.getTotalBytes()
        if (state === 'cancelled' && !info.path) {
          const idx = this.items.indexOf(info)
          if (idx !== -1) this.items.splice(idx, 1)
          this.host.changed()
          return
        }
        if (state === 'completed') {
          markFromInternet(info.path, info.url)
          this.host.toast(`Downloaded ${info.filename}`)
          this.host.finished?.(info.path, unasked && !isSaveAs)
          void app.getFileIcon(info.path).then(
            (icon) => {
              if (this.items.some((d) => d.id === info.id)) this.icons.set(info.id, icon)
            },
            () => undefined
          )
        } else if (state === 'interrupted') {
          this.host.toast(`Download failed: ${info.filename}`)
        }
        this.host.changed()
      })
      if (isSaveAs) {
        // Electron requires setSaveDialogOptions (or setSavePath) synchronously inside will-download.
        item.setSaveDialogOptions({ defaultPath })
        this.host.changed()
        if (wc && !wc.isDestroyed()) this.host.onDownloadStarted?.(wc)
        return
      }
      item.setSavePath(defaultPath)
      syncSavePath()
      this.host.changed()
      if (wc && !wc.isDestroyed()) this.host.onDownloadStarted?.(wc)
    })
  }

  async open(id: ID, reveal: boolean | undefined, win: BaseWindow): Promise<void> {
    const d = this.items.find((x) => x.id === id)
    if (!d) return
    if (!existsSync(d.path)) {
      this.host.toast('File no longer exists')
      return
    }
    if (reveal) return shell.showItemInFolder(d.path)
    if (d.state !== 'completed') return
    if (isDangerous(d.filename)) {
      const from = hostOf(d.url)
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'YARC',
        noLink: true,
        message: `Open “${d.filename}”?`,
        detail: `This kind of file can run programs on your computer${from ? `. It came from ${from}` : ''}. Only open it if you trust where it came from.`,
        buttons: ['Cancel', 'Open'],
        defaultId: 0,
        cancelId: 0
      })
      if (response !== 1) return
    }
    const error = await shell.openPath(d.path)
    if (error) this.host.toast(error)
  }

  /** Synchronous, so the drag starts while the button is still down; the icon was fetched when the download finished. */
  drag(id: ID, page: WebContents): void {
    const d = this.items.find((x) => x.id === id)
    const icon = this.icons.get(id)
    if (d?.state !== 'completed' || !icon || !existsSync(d.path)) return
    page.startDrag({ file: d.path, icon })
  }

  op(id: ID, op: 'pause' | 'resume' | 'cancel'): void {
    const item = this.active.get(id)
    const info = this.items.find((d) => d.id === id)
    if (!item || !info) return
    if (op === 'pause') {
      if (!item.isPaused()) item.pause()
      info.paused = true
    } else if (op === 'resume') {
      if (item.canResume()) item.resume()
      info.paused = item.isPaused()
    } else if (op === 'cancel') {
      item.cancel()
      info.paused = false
    }
    this.host.changed()
  }

  clearFinished(): void {
    this.items = this.items.filter((d) => this.active.has(d.id))
    this.icons = new Map([...this.icons].filter(([id]) => this.items.some((d) => d.id === id)))
    this.host.changed()
  }

  private uniquePath(dir: string, filename: string): string {
    const safeName = basename(filename) || 'download'
    const dot = safeName.lastIndexOf('.')
    const base = dot > 0 ? safeName.slice(0, dot) : safeName
    const ext = dot > 0 ? safeName.slice(dot) : ''
    let candidate = join(dir, safeName)
    for (let i = 1; existsSync(candidate) || this.items.some((d) => this.active.has(d.id) && d.path === candidate); i++) {
      candidate = join(dir, `${base} (${i})${ext}`)
    }
    return candidate
  }
}
