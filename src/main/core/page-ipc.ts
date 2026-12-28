// Channels a web page or an extension can send on, unlike handleUi's: each handler checks its own sender and treats every argument as hostile.
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { PAGE_IPC } from '../../shared/ipc'
import type { KeyInput } from '../../shared/keymap'

type PageChannel = (typeof PAGE_IPC)[keyof typeof PAGE_IPC]

function isValidPageSender(event: IpcMainEvent): boolean {
  const wc = event.sender
  if (!wc || wc.isDestroyed() || !event.senderFrame || event.senderFrame.isDestroyed() || event.senderFrame.top !== wc.mainFrame) {
    return false
  }
  const proto = URL.parse(wc.getURL())?.protocol
  return proto !== 'yarc:' && proto !== 'devtools:'
}

export function onPage(channel: PageChannel, listener: (event: IpcMainEvent, ...args: unknown[]) => void): void {
  ipcMain.on(channel, listener)
}

export function handlePage(channel: PageChannel, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, handler)
}

export function onWheelZoom(handler: (wc: WebContents, dir: 'in' | 'out', prevented: boolean) => void): void {
  onPage(PAGE_IPC.wheelZoom, (event, payload: unknown) => {
    if (!isValidPageSender(event)) return
    if (payload === 'in' || payload === 'out') {
      handler(event.sender, payload, false)
      return
    }
    if (!payload || typeof payload !== 'object') return
    const { dir, prevented } = payload as Record<string, unknown>
    if (dir !== 'in' && dir !== 'out') return
    handler(event.sender, dir, Boolean(prevented))
  })
}

export function onMouseNav(handler: (wc: WebContents, dir: 'back' | 'forward', fromUrl?: string, occurredAt?: number) => void): void {
  onPage(PAGE_IPC.mouseNav, (event, payload: unknown) => {
    if (!isValidPageSender(event)) return
    if (payload === 'back' || payload === 'forward') {
      handler(event.sender, payload)
      return
    }
    if (!payload || typeof payload !== 'object') return
    const { dir, fromUrl, occurredAt } = payload as Record<string, unknown>
    if (dir !== 'back' && dir !== 'forward') return
    const cleanUrl = typeof fromUrl === 'string' && fromUrl.length > 0 && fromUrl.length <= 8192 ? fromUrl : undefined
    const timestamp = typeof occurredAt === 'number' && Number.isFinite(occurredAt) && occurredAt <= Date.now() + 10 ? occurredAt : undefined
    handler(event.sender, dir, cleanUrl, timestamp)
  })
}

export function onPageKey(cb: (wc: WebContents, key: KeyInput, prevented: boolean) => void): void {
  onPage(PAGE_IPC.pageKey, (event, raw: unknown) => {
    if (!isValidPageSender(event)) return
    if (!raw || typeof raw !== 'object') return
    const o = raw as Record<string, unknown>
    if (
      typeof o.key !== 'string' ||
      typeof o.code !== 'string' ||
      typeof o.control !== 'boolean' ||
      typeof o.meta !== 'boolean' ||
      typeof o.alt !== 'boolean' ||
      typeof o.shift !== 'boolean'
    ) {
      return
    }
    cb(
      event.sender,
      {
        type: 'keyDown',
        key: o.key,
        code: o.code,
        control: o.control,
        meta: o.meta,
        alt: o.alt,
        shift: o.shift
      },
      Boolean(o.prevented)
    )
  })
}

export function onJsPrompt(cb: (wc: WebContents, message: string, defaultValue: string) => Promise<string | null>): void {
  ipcMain.on(PAGE_IPC.jsPrompt, (event, rawMsg: unknown, rawDef: unknown) => {
    if (!isValidPageSender(event)) {
      event.returnValue = null
      return
    }
    const message = typeof rawMsg === 'string' ? rawMsg : ''
    const defaultValue = typeof rawDef === 'string' ? rawDef : ''
    void cb(event.sender, message, defaultValue).then(
      (val) => {
        event.returnValue = val
      },
      () => {
        event.returnValue = null
      }
    )
  })
}
