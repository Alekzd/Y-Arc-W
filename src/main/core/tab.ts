import {
  BrowserWindow,
  nativeImage,
  WebContentsView,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type Event,
  type Input,
  type PostBody,
  type Result,
  type Session,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { PAGE_IPC } from '../../shared/ipc'
import type { ID, LiveInfo } from '../../shared/types'
import { originOf } from '../../shared/url'
import { normalizeZoomFactor } from '../../shared/zoom'
import { openExternalLink } from './external-links'
import { userAgentFor } from './useragent'

export type OpenDisposition = 'foreground-tab' | 'background-tab' | 'new-window' | 'other'

export interface TabHost {
  onTabChanged(tab: LiveTab, change: { url?: string; title?: string; favicon?: string; navigated?: boolean }): void
  onTabInput(tab: LiveTab, event: Event, input: Input): void
  onTabDestroyed(tab: LiveTab): void
  onTabFocus(tab: LiveTab): void
  onTabFullscreen(tab: LiveTab, on: boolean): void
  onFoundInPage(tab: LiveTab, result: Result): void
  /** A page opened a tab: adopt the page Electron made from `options`, or, without them, open `url` in a new tab. */
  /** A page the AI app's input opens; return true if it was opened elsewhere, held. */
  openedByApp?(opener: LiveTab, url: string, postBody?: PostBody): boolean
  adoptOpenedPage(opener: LiveTab, options: BrowserWindowConstructorOptions | undefined, disposition: OpenDisposition, url: string): WebContents
  showContextMenu(tab: LiveTab, params: ContextMenuParams): void
  /** A link the user clicked is about to replace the page; return true to open it elsewhere instead. */
  interceptLink?(tab: LiveTab, url: string): boolean
  /** A link the user shift-clicked; return true if it opened in Peek instead of a new window. */
  peekLink?(tab: LiveTab, url: string): boolean
  onPageMouseDown?(tab: LiveTab): void
  onPopupBlocked?(tab: LiveTab, url: string): void
}

const USER_ACTIVATION_MS = 5000
const LINK_CLICK_MS = 1000
/** One unrequested window is always allowed: clicks in a cross-site frame ("Sign in with Google") don't reach the tab's input events. */
const UNREQUESTED_POPUP_MS = 30_000
const LOAD_RETRIES = 3
const LOAD_RETRY_MS = 1500
const PAINT_DELAY_MS = 200

const WEB_SCHEMES = /^(https?|file|about|data|blob|chrome-extension|view-source|devtools|chrome):/i

/** For a page a site opened itself: Chromium already made its webContents, with the opener's preferences. */
export function adoptedTabView(options: BrowserWindowConstructorOptions): WebContentsView {
  const view = new WebContentsView({ webContents: (options as { webContents?: WebContents }).webContents, webPreferences: options.webPreferences })
  view.setBackgroundColor('#ffffff')
  return view
}

export function createTabView(session: Session): WebContentsView {
  const view = new WebContentsView({
    webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, scrollBounce: true }
  })
  view.setBackgroundColor('#ffffff')
  view.setBorderRadius(8)
  return view
}

/** Sites mark drag regions for their own desktop apps (Linear covers its whole page); Electron would apply them to our window, swallowing clicks. */
const IGNORE_APP_REGIONS = '*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }'

export class LiveTab {
  readonly view: WebContentsView
  /** Kept separately: a view drops its webContents reference once the page is destroyed. */
  readonly wc: WebContents
  fullscreen = false
  crashed = false
  playing = false
  private lastClick = 0
  private lastShiftInputAt = 0
  private lastActivation = 0
  private lastUnrequestedPopup = 0

  get userActivated(): boolean {
    return Date.now() - this.lastActivation < USER_ACTIVATION_MS
  }

  constructor(
    public host: TabHost,
    public itemId: ID,
    readonly profileId: ID,
    readonly session: Session,
    url?: string,
    adopt?: WebContentsView
  ) {
    this.view = adopt ?? createTabView(session)
    this.wc = this.view.webContents
    this.view.setBorderRadius(8)
    this.wire()
    if (url) void this.load(url)
  }

  get destroyed(): boolean {
    return this.wc.isDestroyed()
  }

  private wantedUrl?: string
  private loadAttempts = 0

  async load(url: string): Promise<void> {
    this.wantedUrl = url
    try {
      await this.wc.loadURL(url)
      this.loadAttempts = 0
    } catch (err) {
      const code = (err as { errno?: number }).errno
      // The origin only: a URL can hold tokens, and an incognito tab's shouldn't reach any log.
      console.warn('[tab] load failed', originOf(url), code, (err as Error).message)
      // Right after waking or unlocking, the Mac's network is often still coming back and the first load fails.
      if (this.neverLoaded && this.loadAttempts++ < LOAD_RETRIES) setTimeout(() => this.loadIfEmpty(), LOAD_RETRY_MS * this.loadAttempts)
    }
  }

  get neverLoaded(): boolean {
    return !this.wc.isDestroyed() && this.wc.getURL() === '' && !this.wc.isLoading()
  }

  loadIfEmpty(): void {
    if (this.wantedUrl && this.neverLoaded) void this.load(this.wantedUrl)
  }

  info(): LiveInfo {
    const wc = this.wc
    return {
      wcId: wc.id,
      url: wc.getURL(),
      title: wc.getTitle(),
      favicon: this.favicon,
      loading: wc.isLoading(),
      audible: wc.isCurrentlyAudible(),
      muted: wc.isAudioMuted(),
      playing: this.playing,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      zoom: normalizeZoomFactor(wc.getZoomFactor()),
      blocked: 0,
      shielded: false,
      barColor: this.barColor,
      bends: 0,
      bendsAttention: false
    }
  }

  favicon?: string
  private latestFaviconRequest = 0
  private faviconAbort?: AbortController
  barColor?: string
  /** Set once the tab has been in a split, so later loads read the bar color again. */
  private sampledFor?: string

  sampleBarColor(again = false): void {
    const wc = this.wc
    if (wc.isDestroyed()) return
    const url = wc.getURL()
    if (!again && this.sampledFor === url) return
    this.sampledFor = url
    setTimeout(() => {
      const { width } = this.view.getBounds()
      if (wc.isDestroyed() || width <= 0) return
      void wc
        .capturePage({ x: 0, y: 0, width, height: 2 })
        .then((image) => {
          if (image.isEmpty() || wc.isDestroyed()) return
          const color = commonColor(image.toBitmap())
          if (!color || color === this.barColor) return
          this.barColor = color
          this.host.onTabChanged(this, {})
        })
        .catch(() => {})
    }, PAINT_DELAY_MS)
  }

  private setPlaying(on: boolean): void {
    if (this.playing === on) return
    this.playing = on
    this.host.onTabChanged(this, {})
  }

  destroy(): void {
    this.faviconAbort?.abort()
    this.faviconAbort = undefined
    if (!this.wc.isDestroyed()) this.wc.close()
  }

  private wire(): void {
    const wc = this.wc
    wc.on('dom-ready', () => void wc.insertCSS(IGNORE_APP_REGIONS, { cssOrigin: 'user' }).catch(() => {}))
    wc.on('page-title-updated', (_e, title) => this.host.onTabChanged(this, { title }))
    wc.on('page-favicon-updated', (_e, icons) => {
      this.faviconAbort?.abort()
      const controller = new AbortController()
      this.faviconAbort = controller
      const asked = ++this.latestFaviconRequest
      const candidates = icons.slice(0, 4)
      void (async () => {
        let favicon: string | undefined
        for (const candidate of candidates) {
          if (asked !== this.latestFaviconRequest || wc.isDestroyed() || controller.signal.aborted) return
          const data = await faviconData(this.session, candidate, controller.signal)
          if (data) {
            favicon = data
            break
          }
        }
        if (asked !== this.latestFaviconRequest || wc.isDestroyed() || controller.signal.aborted) return
        this.favicon = favicon
        this.host.onTabChanged(this, { favicon })
      })()
    })
    wc.on('did-start-loading', () => this.host.onTabChanged(this, {}))
    wc.on('did-stop-loading', () => {
      this.host.onTabChanged(this, {})
      if (this.sampledFor !== undefined) this.sampleBarColor(true)
    })
    wc.on('did-navigate', (_e, url) => this.host.onTabChanged(this, { url, navigated: true }))
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) this.host.onTabChanged(this, { url })
    })
    wc.on('audio-state-changed', () => this.host.onTabChanged(this, {}))
    wc.on('zoom-changed', () => this.host.onTabChanged(this, {}))
    wc.on('media-started-playing', () => this.setPlaying(true))
    wc.on('media-paused', () => this.setPlaying(false))
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.setPlaying(false)
    })
    wc.on('before-input-event', (e, input) => this.host.onTabInput(this, e, input))
    wc.on('focus', () => this.host.onTabFocus(this))
    wc.on('context-menu', (_e, params) => this.host.showContextMenu(this, params))
    wc.on('found-in-page', (_e, result) => this.host.onFoundInPage(this, result))
    wc.on('enter-html-full-screen', () => {
      this.fullscreen = true
      this.host.onTabFullscreen(this, true)
    })
    wc.on('leave-html-full-screen', () => {
      this.fullscreen = false
      this.host.onTabFullscreen(this, false)
    })
    wc.once('destroyed', () => {
      this.faviconAbort?.abort()
      this.faviconAbort = undefined
      this.host.onTabDestroyed(this)
    })
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return
      console.warn('[tab] renderer gone', details.reason)
      this.crashed = true
      this.host.onTabChanged(this, {})
    })
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseDown') this.host.onPageMouseDown?.(this)
      if (input.type === 'mouseUp') this.lastClick = Date.now()
      if (isActivationInput(input)) this.lastActivation = Date.now()
      if (
        (input.type === 'mouseDown' || input.type === 'mouseUp' || input.type === 'keyDown' || input.type === 'rawKeyDown') &&
        Array.isArray((input as { modifiers?: string[] }).modifiers) &&
        (input as { modifiers: string[] }).modifiers.includes('shift')
      ) {
        this.lastShiftInputAt = Date.now()
      }
    })
    wc.ipc.on(PAGE_IPC.peekLink, (event, rawUrl: unknown) => {
      if (this.destroyed || !event.senderFrame || event.senderFrame.isDestroyed() || event.senderFrame.top !== wc.mainFrame) return
      if (typeof rawUrl !== 'string' || rawUrl.length > 8192) return
      let parsed: URL
      try {
        parsed = new URL(rawUrl)
      } catch {
        return
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
      this.host.peekLink?.(this, parsed.href)
    })
    wc.on('will-navigate', (e, url) => {
      if (!WEB_SCHEMES.test(url)) {
        e.preventDefault()
        void openExternalLink(wc, url, this.userActivated, frameUrl(e.initiator) ?? frameUrl(e.frame))
        return
      }
      const clicked = Date.now() - this.lastClick < LINK_CLICK_MS
      if (clicked && this.host.interceptLink?.(this, url)) e.preventDefault()
    })
    wc.setWindowOpenHandler(({ url, disposition, features, postBody, referrer }) => {
      if (!WEB_SCHEMES.test(url)) {
        void openExternalLink(wc, url, this.userActivated, referrer?.url || undefined)
        return { action: 'deny' }
      }
      if (!this.userActivated) {
        if (Date.now() - this.lastUnrequestedPopup < UNREQUESTED_POPUP_MS) {
          this.host.onPopupBlocked?.(this, url)
          return { action: 'deny' }
        }
        this.lastUnrequestedPopup = Date.now()
      }
      if (this.host.openedByApp?.(this, url, postBody)) return { action: 'deny' }
      const shiftClicked =
        disposition === 'new-window' &&
        !features &&
        (Date.now() - this.lastShiftInputAt < LINK_CLICK_MS || Date.now() - this.lastClick < LINK_CLICK_MS)
      if (shiftClicked && this.host.peekLink?.(this, url)) return { action: 'deny' }
      // Sized windows (OAuth/SSO) stay popups so window.opener works.
      if (disposition === 'new-window' && features) {
        return { action: 'allow', overrideBrowserWindowOptions: popupOptions(this.session) }
      }
      // A window.open page keeps the session's UA in navigator.userAgent whatever setUserAgent says, so Teams opens with loadURL.
      const ua = this.session.getUserAgent()
      if (userAgentFor(url, ua) !== ua) {
        this.host.adoptOpenedPage(this, undefined, disposition as OpenDisposition, url)
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        createWindow: (options) => this.host.adoptOpenedPage(this, options, disposition as OpenDisposition, url)
      }
    })
    wc.on('did-create-window', (win) => wirePopup(win, this.session))
  }
}

function popupOptions(session: Session): BrowserWindowConstructorOptions {
  return { autoHideMenuBar: true, width: 520, height: 680, webPreferences: { session, sandbox: true, contextIsolation: true } }
}

/** Never the page's own title: a popup has no address bar to check. */
export function popupTitle(url: string): string {
  const u = URL.parse(url)
  if (u?.protocol === 'https:') return u.host
  if (u?.protocol === 'http:') return `Not Secure – ${u.host}`
  return url.length > 80 ? `${url.slice(0, 80)}…` : url
}

function isActivationInput(input: { type: string }): boolean {
  return input.type === 'mouseDown' || input.type === 'mouseUp' || input.type === 'keyDown' || input.type === 'rawKeyDown' || input.type === 'touchEnd'
}

function frameUrl(frame: WebFrameMain | null | undefined): string | undefined {
  if (!frame || frame.isDestroyed()) return undefined
  return frame.url || undefined
}

function wirePopup(win: BrowserWindow, session: Session): void {
  const wc = win.webContents
  let lastActivation = 0
  let lastUnrequestedPopup = 0
  const userActivated = () => Date.now() - lastActivation < USER_ACTIVATION_MS
  const show = () => {
    if (!win.isDestroyed()) win.setTitle(popupTitle(wc.getURL()))
  }
  wc.on('input-event', (_e, input) => {
    if (isActivationInput(input)) lastActivation = Date.now()
  })
  wc.on('page-title-updated', (e) => {
    e.preventDefault()
    show()
  })
  wc.on('did-navigate', show)
  wc.on('did-navigate-in-page', show)
  wc.on('will-navigate', (e, url) => {
    if (WEB_SCHEMES.test(url)) return
    e.preventDefault()
    void openExternalLink(wc, url, userActivated(), frameUrl(e.initiator) ?? frameUrl(e.frame))
  })
  wc.on('dom-ready', () => void wc.insertCSS(IGNORE_APP_REGIONS, { cssOrigin: 'user' }).catch(() => {}))
  wc.setWindowOpenHandler(({ url, referrer }) => {
    if (!WEB_SCHEMES.test(url)) {
      void openExternalLink(wc, url, userActivated(), referrer?.url || undefined)
      return { action: 'deny' }
    }
    if (!userActivated()) {
      if (Date.now() - lastUnrequestedPopup < UNREQUESTED_POPUP_MS) return { action: 'deny' }
      lastUnrequestedPopup = Date.now()
    }
    return { action: 'allow', overrideBrowserWindowOptions: popupOptions(session) }
  })
  wc.on('did-create-window', (child) => wirePopup(child, session))
  show()
}

/** Each data: URL is stored with its tab and sent to the UI with every update. */
export const FAVICON_MAX = 16_000
const FAVICON_FETCH_MAX = 512 * 1024
const SVG_DRAWABLE_RE = /<(?:path|circle|rect|ellipse|polygon|polyline|line|text|image|use)\b/i
const IMAGE_TYPES: Record<string, string> = { ico: 'image/x-icon', png: 'image/png', svg: 'image/svg+xml', gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }
const REJECTED_FAVICON_MIMES = new Set(['text/html', 'application/xhtml+xml', 'application/json', 'text/plain', 'application/javascript', 'text/css'])
const EXPLICIT_IMAGE_MIMES = new Set(['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'])
const BLOCKED_METADATA_HOSTS = new Set(['169.254.169.254', '169.254.170.2', 'metadata.google.internal', 'fd00:ec2::254'])

function normalizedHost(rawUrl: string): string {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return ''
  return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

function isBlockedMetadataHost(rawUrl: string): boolean {
  const host = normalizedHost(rawUrl)
  return !host || BLOCKED_METADATA_HOSTS.has(host)
}

function isLoopbackHost(rawUrl: string): boolean {
  const host = normalizedHost(rawUrl)
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '127.0.0.1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    /^::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0|127\.)/.test(host)
  )
}

async function readFaviconBody(res: Response, maxBytes: number): Promise<Buffer | undefined> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {})
    return undefined
  }
  if (!res.body) {
    const body = Buffer.from(await res.arrayBuffer())
    return body.length > 0 && body.length <= maxBytes ? body : undefined
  }
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || !value.byteLength) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return undefined
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    reader.releaseLock()
  }
  const body = Buffer.concat(chunks, total)
  return body.length > 0 && body.length <= maxBytes ? body : undefined
}

function looksLikeTextOrHtmlPayload(body: Buffer): boolean {
  const head = body.subarray(0, 256).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase()
  return head.startsWith('<!') || head.startsWith('<html') || head.startsWith('<head') || head.startsWith('<body') || head.startsWith('{')
}

function isValidSvgPayload(svgText: string): boolean {
  return /<svg\b/i.test(svgText) && SVG_DRAWABLE_RE.test(svgText)
}

function validateDataImageUrl(url: string): string | undefined {
  const match = /^data:(image\/[a-z0-9.+-]+)(;[^,]*)?,(.*)$/i.exec(url)
  if (!match) return undefined
  const mime = match[1].toLowerCase()
  const params = (match[2] ?? '').toLowerCase()
  const payload = match[3] ?? ''
  if (!payload) return undefined
  const isBase64 = params.split(';').includes('base64')
  let buf: Buffer
  try {
    if (isBase64) {
      const cleaned = payload.replace(/\s+/g, '')
      if (!cleaned) return undefined
      buf = Buffer.from(cleaned, 'base64')
    } else {
      buf = Buffer.from(decodeURIComponent(payload), 'utf8')
    }
  } catch {
    return undefined
  }
  if (buf.length === 0) return undefined
  if (mime === 'image/svg+xml') {
    if (url.length > FAVICON_MAX * 1.4) return undefined
    return isValidSvgPayload(buf.toString('utf8')) ? url : undefined
  }
  const img = nativeImage.createFromBuffer(buf)
  if (!img.isEmpty()) {
    const { width, height } = img.getSize()
    if (width <= 1 || height <= 1) return undefined
    if (url.length > FAVICON_MAX * 1.4) {
      const resized = img.resize({ width: 32, height: 32 }).toPNG()
      if (resized.length === 0 || resized.length > FAVICON_MAX) return undefined
      return `data:image/png;base64,${resized.toString('base64')}`
    }
    return url
  }
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg') return undefined
  if (buf.length < 16 || url.length > FAVICON_MAX * 1.4) return undefined
  return url
}

/** With the tab's own session (in memory for incognito), so YARC's UI never loads anything from the network itself. */
export async function faviconData(session: Session, url: string | undefined, signal?: AbortSignal): Promise<string | undefined> {
  if (!url) return undefined
  if (/^data:image\//i.test(url)) return validateDataImageUrl(url)
  if (!/^https?:/i.test(url) || isBlockedMetadataHost(url)) return undefined
  if (signal?.aborted) return undefined
  try {
    const timeoutSignal = AbortSignal.timeout(10_000)
    const fetchSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
    const res = await session.fetch(url, { signal: fetchSignal })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return undefined
    }
    const finalUrl = res.url || url
    if (!/^https?:/i.test(finalUrl) || isBlockedMetadataHost(finalUrl) || (!isLoopbackHost(url) && isLoopbackHost(finalUrl))) {
      await res.body?.cancel().catch(() => {})
      return undefined
    }
    const rawType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (REJECTED_FAVICON_MIMES.has(rawType)) {
      await res.body?.cancel().catch(() => {})
      return undefined
    }
    let type = rawType
    if (!type.startsWith('image/')) {
      const ext = /\.(\w+)$/.exec(new URL(finalUrl).pathname)?.[1]?.toLowerCase() ?? /\.(\w+)$/.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? ''
      type = IMAGE_TYPES[ext] ?? ''
    }
    if (!type) {
      await res.body?.cancel().catch(() => {})
      return undefined
    }
    const maxRead = type === 'image/svg+xml' ? FAVICON_MAX : FAVICON_FETCH_MAX
    const body = await readFaviconBody(res, maxRead)
    if (!body || body.length === 0) return undefined
    if (!EXPLICIT_IMAGE_MIMES.has(rawType) && looksLikeTextOrHtmlPayload(body)) return undefined
    if (type === 'image/svg+xml') {
      if (!isValidSvgPayload(body.toString('utf8'))) return undefined
      return `data:${type};base64,${body.toString('base64')}`
    }
    const img = nativeImage.createFromBuffer(body)
    if (!img.isEmpty()) {
      const { width, height } = img.getSize()
      if (width <= 1 || height <= 1) return undefined
      if (body.length > FAVICON_MAX) {
        const resized = img.resize({ width: 32, height: 32 }).toPNG()
        if (resized.length === 0 || resized.length > FAVICON_MAX) return undefined
        return `data:image/png;base64,${resized.toString('base64')}`
      }
      return `data:${type};base64,${body.toString('base64')}`
    }
    if (body.length > FAVICON_MAX) return undefined
    if (type === 'image/png' || type === 'image/jpeg' || type === 'image/jpg') return undefined
    if (body.length < 16) return undefined
    return `data:${type};base64,${body.toString('base64')}`
  } catch {
    return undefined
  }
}

function commonColor(bgra: Buffer): string | undefined {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i + 3 < bgra.length; i += 4) {
    const b = bgra[i]
    const g = bgra[i + 1]
    const r = bgra[i + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const s = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    s.n++
    s.r += r
    s.g += g
    s.b += b
    buckets.set(key, s)
  }
  let best: { n: number; r: number; g: number; b: number } | undefined
  for (const s of buckets.values()) if (!best || s.n > best.n) best = s
  if (!best) return undefined
  return `rgb(${Math.round(best.r / best.n)}, ${Math.round(best.g / best.n)}, ${Math.round(best.b / best.n)})`
}
