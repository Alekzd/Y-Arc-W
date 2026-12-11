import { app, dialog, shell, type BaseWindow, type NativeImage, type Session, type WebContents } from 'electron'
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
}

export class DownloadList {
  items: DownloadItemInfo[] = []
  private burst = new DownloadBurst()
  private icons = new Map<ID, NativeImage>()
  private readonly active = new Set<ID>()

  constructor(private host: DownloadHost) {}

  watch(session: Session, profileId: ID): void {
    session.on('will-download', (e, item, wc) => {
      const site = hostOf(wc && !wc.isDestroyed() ? wc.getURL() : item.getURL())
      const unasked = !!wc && this.host.startedByPage(wc)
      if (unasked && !this.burst.allow(`${profileId}|${site}`)) {
        e.preventDefault()
        this.host.toast(`Blocked more downloads from ${site || 'this page'}`)
        return
      }
      const filename = basename(item.getFilename()) || 'download'
      const info: DownloadItemInfo = {
        id: newId(),
        filename,
        path: '',
        url: item.getURL(),
        state: 'progressing',
        received: 0,
        total: item.getTotalBytes(),
        startedAt: Date.now()
      }
      item.setSavePath(this.uniquePath(app.getPath('downloads'), filename))
      info.path = item.getSavePath()
      this.active.add(info.id)
      this.items.unshift(info)
      this.host.toast(`Downloading ${info.filename}`)
      item.on('updated', (_ev, state) => {
        info.received = item.getReceivedBytes()
        info.total = item.getTotalBytes()
        info.state = state === 'interrupted' ? 'interrupted' : 'progressing'
        this.host.progressed()
      })
      item.once('done', (_ev, state) => {
        this.active.delete(info.id)
        info.state = state
        info.received = item.getReceivedBytes()
        info.total = item.getTotalBytes()
        if (state === 'completed') {
          markFromInternet(info.path, info.url)
          this.host.toast(`Downloaded ${info.filename}`)
          this.host.finished?.(info.path, unasked)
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
      this.host.changed()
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
