import { app, dialog, shell, type BaseWindow, type DownloadItem, type NativeImage, type Session, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DownloadToastItem, DownloadToastItemState } from '../../shared/download-toast'
import type { DownloadItemInfo, ID } from '../../shared/types'
import { hostOf } from '../../shared/url'
import { DownloadBurst, isDangerous, markFromInternet } from './downloads'
import { newId } from './store'

export interface DownloadHost {
  toast(text: string): void
  onNotice?(item: DownloadToastItem, wc?: WebContents): void
  startedByPage(page: WebContents): boolean
  changed(): void
  progressed(): void
  finished?(path: string, unasked: boolean): void
  onDownloadStarted?(wc: WebContents): void
  windowFor?(wc: WebContents): BaseWindow | undefined
}

const SAVE_AS_TTL_MS = 15_000
const NOTICE_PROGRESS_THROTTLE_MS = 200

function isRetryableUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

export class DownloadList {
  items: DownloadItemInfo[] = []
  private burst = new DownloadBurst()
  private icons = new Map<ID, NativeImage>()
  private readonly active = new Map<ID, DownloadItem>()
  private readonly pendingSaveAs = new WeakMap<WebContents, Map<string, number>>()
  private readonly watchedSessions = new WeakSet<Session>()
  private readonly lastNoticeAt = new Map<ID, number>()

  constructor(private host: DownloadHost) {}

  private emitNotice(
    info: DownloadItemInfo,
    state: DownloadToastItemState,
    message: string,
    wc?: WebContents
  ): void {
    const canOpen = info.state === 'completed' && !info.missing
    const canReveal = Boolean(info.path) && !info.missing && (info.state === 'completed' || info.state === 'progressing')
    const canRetry = !info.active && (state === 'interrupted' || state === 'cancelled' || state === 'error') && isRetryableUrl(info.url)
    this.host.onNotice?.(
      {
        id: info.id,
        filename: info.filename,
        state,
        message,
        received: info.received,
        total: info.total,
        paused: info.paused,
        canResume: info.canResume,
        canOpen,
        canReveal,
        canRetry,
        updatedAt: Date.now()
      },
      wc
    )
  }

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
    if (this.watchedSessions.has(session)) return
    this.watchedSessions.add(session)
    session.on('will-download', (e, item, wc) => {
      const site = hostOf(wc && !wc.isDestroyed() ? wc.getURL() : item.getURL())
      const isSaveAs = this.consumeSaveAs(wc, item)
      const unasked = !!wc && this.host.startedByPage(wc)
      if (!isSaveAs && unasked && !this.burst.allow(`${profileId}|${site}`)) {
        e.preventDefault()
        const msg = `Blocked more downloads from ${site || 'this page'}`
        this.host.toast(msg)
        this.host.onNotice?.(
          {
            id: newId(),
            filename: basename(item.getFilename()) || 'download',
            state: 'blocked',
            message: msg,
            received: 0,
            total: 0,
            updatedAt: Date.now()
          },
          wc
        )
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
            this.emitNotice(info, 'progressing', 'Downloading...', wc)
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
        if (state === 'interrupted') {
          info.error = 'Download interrupted'
          this.emitNotice(info, 'interrupted', 'Download interrupted', wc)
          this.host.changed()
          return
        }
        info.error = undefined
        const now = Date.now()
        const prev = this.lastNoticeAt.get(info.id) ?? 0
        if (now - prev >= NOTICE_PROGRESS_THROTTLE_MS) {
          this.lastNoticeAt.set(info.id, now)
          this.emitNotice(info, 'progressing', info.paused ? 'Paused' : 'Downloading...', wc)
        }
        this.host.progressed()
      })
      item.once('done', (_ev, state) => {
        this.active.delete(info.id)
        this.lastNoticeAt.delete(info.id)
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
          info.error = undefined
          info.missing = false
          markFromInternet(info.path, info.url)
          this.host.toast(`Downloaded ${info.filename}`)
          this.emitNotice(info, 'completed', 'Download complete', wc)
          this.host.finished?.(info.path, unasked && !isSaveAs)
          void app.getFileIcon(info.path).then(
            (icon) => {
              if (this.items.some((d) => d.id === info.id)) this.icons.set(info.id, icon)
            },
            () => undefined
          )
        } else if (state === 'interrupted') {
          info.error = 'Download failed'
          this.host.toast(`Download failed: ${info.filename}`)
          this.emitNotice(info, 'interrupted', 'Download failed', wc)
        } else if (state === 'cancelled') {
          info.error = 'Cancelled'
          this.host.toast(`Cancelled ${info.filename}`)
          this.emitNotice(info, 'cancelled', 'Download cancelled', wc)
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
    if (!d.path || !existsSync(d.path)) {
      d.missing = true
      d.error = 'File no longer exists'
      this.host.toast('File no longer exists')
      this.emitNotice(d, 'error', 'File no longer exists')
      this.host.changed()
      return
    }
    if (reveal) {
      d.missing = false
      d.error = undefined
      shell.showItemInFolder(d.path)
      this.host.changed()
      return
    }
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
      if (!existsSync(d.path)) {
        d.missing = true
        d.error = 'File no longer exists'
        this.host.toast('File no longer exists')
        this.emitNotice(d, 'error', 'File no longer exists')
        this.host.changed()
        return
      }
    }
    const error = await shell.openPath(d.path)
    if (error) {
      d.error = error
      this.host.toast(error)
      this.emitNotice(d, 'error', error)
      this.host.changed()
      return
    }
    d.missing = false
    d.error = undefined
    this.host.changed()
  }

  /** Synchronous, so the drag starts while the button is still down; the icon was fetched when the download finished. */
  drag(id: ID, page: WebContents): void {
    const d = this.items.find((x) => x.id === id)
    if (!d || d.state !== 'completed') return
    if (!d.path || !existsSync(d.path)) {
      d.missing = true
      d.error = 'File no longer exists'
      this.host.toast('File no longer exists')
      this.emitNotice(d, 'error', 'File no longer exists')
      this.host.changed()
      return
    }
    const icon = this.icons.get(id)
    if (!icon) return
    page.startDrag({ file: d.path, icon })
  }

  op(id: ID, op: 'pause' | 'resume' | 'cancel'): void {
    const item = this.active.get(id)
    const info = this.items.find((d) => d.id === id)
    if (!item || !info) return
    if (op === 'pause') {
      if (!item.isPaused()) item.pause()
      info.paused = item.isPaused()
      info.canResume = item.canResume()
      this.emitNotice(info, 'progressing', 'Paused')
    } else if (op === 'resume') {
      if (item.canResume()) {
        item.resume()
        info.paused = item.isPaused()
        info.canResume = item.canResume()
        info.error = undefined
        this.emitNotice(info, 'progressing', 'Downloading...')
      } else {
        info.error = 'Cannot resume download'
        this.host.toast('Cannot resume download')
        this.emitNotice(info, 'error', 'Cannot resume download')
      }
    } else if (op === 'cancel') {
      item.cancel()
      info.paused = false
      info.canResume = false
    }
    this.host.changed()
  }

  remove(id: ID): void {
    if (this.active.has(id)) return
    const idx = this.items.findIndex((d) => d.id === id)
    if (idx === -1) return
    this.items.splice(idx, 1)
    this.icons.delete(id)
    this.lastNoticeAt.delete(id)
    this.host.changed()
  }

  retry(id: ID, session?: Session, wc?: WebContents): void {
    const d = this.items.find((x) => x.id === id)
    if (!d || d.active) return
    if (!isRetryableUrl(d.url)) {
      d.error = 'Cannot retry temporary download'
      this.host.toast('Cannot retry temporary download')
      this.emitNotice(d, 'error', 'Cannot retry temporary download')
      this.host.changed()
      return
    }
    if (wc && !wc.isDestroyed()) {
      wc.downloadURL(d.url)
      return
    }
    if (session) {
      session.downloadURL(d.url)
      return
    }
    d.error = 'Cannot retry download right now'
    this.host.toast('Cannot retry download right now')
    this.emitNotice(d, 'error', 'Cannot retry download right now')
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
