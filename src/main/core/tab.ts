import {
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  WebContentsView,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type Event,
  type Input,
  type InputEvent,
  type MenuItemConstructorOptions,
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
import { extractBestIcoEntry, isAuthLoginHost, isIcoBuffer, rankFaviconUrls, sniffImageMime } from './favicon-ico'
import { extractPageFavicons } from './page-scripts'
import { userAgentFor } from './useragent'
import { DARK_WINDOW_BG } from './window'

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
  onTabZoom?(tab: LiveTab, direction: 'in' | 'out'): void
  onBeforeUnloadCanceled?(tab: LiveTab): void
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
  void view.webContents.setVisualZoomLevelLimits(1, 5).catch(() => {})
  return view
}

export function createTabView(session: Session): WebContentsView {
  const view = new WebContentsView({
    webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, scrollBounce: true }
  })
  // Chromium paints the view's background color before first commit, which flashes white in dark mode.
  if (nativeTheme.shouldUseDarkColors) {
    view.setBackgroundColor(DARK_WINDOW_BG)
    view.webContents.once('did-navigate', () => view.setBackgroundColor('#ffffff'))
  } else {
    view.setBackgroundColor('#ffffff')
  }
  view.setBorderRadius(8)
  void view.webContents.setVisualZoomLevelLimits(1, 5).catch(() => {})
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
  committedNavigation = false
  adoptedFrom?: ID
  closingForDownload = false
  private lastClick = 0
  private lastShiftInputAt = 0
  private lastBackgroundClickAt = 0
  private accelKeyDown = false
  private shiftKeyDown = false
  private altKeyDown = false
  private isUserActivated: () => boolean = () => false

  get userActivated(): boolean {
    return this.isUserActivated()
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
    const initialUrl = this.wc.getURL()
    if (initialUrl && initialUrl !== 'about:blank') this.committedNavigation = true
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
      console.warn('Failed to load URL: %s with error: %s', originOf(url), code ?? 'unknown')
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
  private faviconOrigin?: string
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

  clearTargetUrl(): void {
    this.sendTargetUrl('')
  }

  private resolveFavicons(icons: readonly string[]): void {
    const wc = this.wc
    if (wc.isDestroyed()) return
    this.faviconAbort?.abort()
    const controller = new AbortController()
    this.faviconAbort = controller
    const asked = ++this.latestFaviconRequest
    const pageUrl = wc.getURL()
    const pageOrigin = originOf(pageUrl)
    const candidates = rankFaviconUrls(icons, pageUrl).slice(0, 10)
    void (async () => {
      let favicon: string | undefined
      for (const candidate of candidates) {
        if (asked !== this.latestFaviconRequest || wc.isDestroyed() || controller.signal.aborted) return
        const data = await faviconData(this.session, candidate, controller.signal, { referrer: pageUrl || undefined })
        if (data) {
          favicon = data
          break
        }
      }
      if (asked !== this.latestFaviconRequest || wc.isDestroyed() || controller.signal.aborted) return
      if (favicon) {
        this.favicon = favicon
        this.faviconOrigin = pageOrigin || undefined
        this.host.onTabChanged(this, { favicon })
      }
    })()
  }

  private resolveDomAndRootFavicon(): void {
    const wc = this.wc
    if (wc.isDestroyed()) return
    const currentUrl = wc.getURL()
    const currentOrigin = originOf(currentUrl)
    if (!currentOrigin || !/^https?:/i.test(currentOrigin)) return
    const needsUpgrade = !this.favicon || this.faviconOrigin !== currentOrigin || !/^data:image\//i.test(this.favicon) || this.favicon.length < 350
    if (!needsUpgrade) return
    const asked = ++this.latestFaviconRequest
    this.faviconAbort?.abort()
    const controller = new AbortController()
    this.faviconAbort = controller
    void (async () => {
      const domIcons = await extractPageFavicons(wc)
      if (asked !== this.latestFaviconRequest || wc.isDestroyed() || controller.signal.aborted) return
      if (originOf(wc.getURL()) !== currentOrigin) return
      const candidates = rankFaviconUrls([...domIcons, `${currentOrigin}/favicon.ico`], currentUrl).slice(0, 10)
      for (const candidate of candidates) {
        if (asked !== this.latestFaviconRequest || wc.isDestroyed() || controller.signal.aborted) return
        const data = await faviconData(this.session, candidate, controller.signal, { referrer: currentUrl })
        if (!data) continue
        if (asked !== this.latestFaviconRequest || wc.isDestroyed() || controller.signal.aborted) return
        if (originOf(wc.getURL()) !== currentOrigin) return
        if (this.favicon !== data || this.faviconOrigin !== currentOrigin) {
          this.favicon = data
          this.faviconOrigin = currentOrigin
          this.host.onTabChanged(this, { favicon: data })
        }
        return
      }
    })()
  }

  private sendTargetUrl(url: string): void {
    if (this.wc.isDestroyed()) return
    let right = false
    if (url) {
      const win = BrowserWindow.fromWebContents(this.wc)
      if (win && !win.isDestroyed()) {
        const cursor = screen.getCursorScreenPoint()
        const winBounds = win.getContentBounds()
        const viewBounds = this.view.getBounds()
        const relX = cursor.x - winBounds.x - viewBounds.x
        const relY = cursor.y - winBounds.y - viewBounds.y
        if (relX < 480 && relY > viewBounds.height - 56) right = true
      }
    }
    this.wc.send(PAGE_IPC.targetUrl, { url, right })
  }

  closeGracefully(): void {
    if (!this.destroyed) this.wc.close({ waitForBeforeUnload: true })
  }

  destroy(): void {
    this.faviconAbort?.abort()
    this.faviconAbort = undefined
    if (!this.wc.isDestroyed()) this.wc.close()
  }

  private wire(): void {
    const wc = this.wc
    wc.on('page-title-updated', (_e, title) => this.host.onTabChanged(this, { title }))
    wc.on('page-favicon-updated', (_e, icons) => {
      this.resolveFavicons(icons)
    })
    wc.on('did-start-loading', () => this.host.onTabChanged(this, {}))
    wc.on('did-stop-loading', () => {
      this.host.onTabChanged(this, {})
      if (this.sampledFor !== undefined) this.sampleBarColor(true)
      this.resolveDomAndRootFavicon()
    })
    wc.on('dom-ready', () => {
      void wc.setVisualZoomLevelLimits(1, 5).catch(() => {})
    })
    wc.on('did-navigate', (_e, url) => {
      if (url && url !== 'about:blank') this.committedNavigation = true
      const nextOrigin = originOf(url)
      if (nextOrigin && this.faviconOrigin && nextOrigin !== this.faviconOrigin) {
        this.faviconOrigin = undefined
      }
      void wc.setVisualZoomLevelLimits(1, 5).catch(() => {})
      this.host.onTabChanged(this, { url, navigated: true })
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) {
        this.host.onTabChanged(this, { url })
        if (!this.favicon) this.resolveDomAndRootFavicon()
      }
    })
    wc.on('audio-state-changed', () => this.host.onTabChanged(this, {}))
    wc.on('zoom-changed', (_event, direction) => {
      if (this.host.onTabZoom) this.host.onTabZoom(this, direction)
      else this.host.onTabChanged(this, {})
    })
    wc.on('update-target-url', (_event, url) => this.sendTargetUrl(url))
    wc.on('blur', () => {
      this.accelKeyDown = false
      this.shiftKeyDown = false
      this.altKeyDown = false
      this.sendTargetUrl('')
    })
    wc.on('media-started-playing', () => this.setPlaying(true))
    wc.on('media-paused', () => this.setPlaying(false))
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame) {
        this.sendTargetUrl('')
        if (!details.isSameDocument) this.setPlaying(false)
      }
    })
    wc.on('will-prevent-unload', (event) => {
      if (process.env.YARC_TEST === '1' && !(globalThis as { __yarcTestBeforeUnload?: unknown }).__yarcTestBeforeUnload) {
        event.preventDefault()
        return
      }
      const parent = BrowserWindow.fromWebContents(wc)
      const opts = {
        type: 'question' as const,
        buttons: ['Leave', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: 'Leave site?',
        detail: 'Changes you made may not be saved.'
      }
      const response = parent ? dialog.showMessageBoxSync(parent, opts) : dialog.showMessageBoxSync(opts)
      if (response === 0) event.preventDefault()
      else this.host.onBeforeUnloadCanceled?.(this)
    })
    wc.on('before-input-event', (e, input) => {
      const accel = process.platform === 'darwin' ? input.meta : input.control
      if (input.type === 'keyDown' || input.type === 'keyUp') {
        this.accelKeyDown = accel
        this.shiftKeyDown = input.shift
        this.altKeyDown = input.alt
        if (input.type === 'keyDown' && input.shift && !accel && !input.alt) this.lastShiftInputAt = Date.now()
      }
      this.host.onTabInput(this, e, input)
    })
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
    const { userActivated, consumeActivation } = wireExternalAndPopups(wc, this.session, {
      onInput: (input) => {
        if (input.type === 'mouseDown') this.host.onPageMouseDown?.(this)
        if (input.type === 'mouseUp') this.lastClick = Date.now()
        const mods = Array.isArray((input as { modifiers?: string[] }).modifiers) ? (input as { modifiers: string[] }).modifiers : []
        const accel = this.accelKeyDown || mods.includes(process.platform === 'darwin' ? 'meta' : 'control')
        const shift = this.shiftKeyDown || mods.includes('shift')
        const alt = this.altKeyDown || mods.includes('alt')
        const middle = (input as { button?: string }).button === 'middle' || mods.includes('middleButtonDown')
        if (input.type === 'mouseDown') {
          if ((middle || (accel && !alt)) && !shift) {
            this.lastBackgroundClickAt = Date.now()
            this.lastShiftInputAt = 0
          } else if (shift && !accel && !alt) {
            this.lastShiftInputAt = Date.now()
            this.lastBackgroundClickAt = 0
          } else {
            this.lastBackgroundClickAt = 0
            this.lastShiftInputAt = 0
          }
        } else if (input.type === 'mouseUp') {
          if ((middle || (accel && !alt)) && !shift) this.lastBackgroundClickAt = Date.now()
          else if (shift && !accel && !alt) this.lastShiftInputAt = Date.now()
        } else if ((input.type === 'keyDown' || input.type === 'rawKeyDown') && shift && !accel && !alt) {
          this.lastShiftInputAt = Date.now()
        }
      },
      onNavigate: (e, url) => {
        const clicked = Date.now() - this.lastClick < LINK_CLICK_MS
        if (clicked && this.host.interceptLink?.(this, url)) e.preventDefault()
      },
      onPopupBlocked: (url) => this.host.onPopupBlocked?.(this, url),
      onWindowOpen: ({ url, disposition, features, postBody }) => {
        if (this.host.openedByApp?.(this, url, postBody)) return { action: 'deny' }
        const now = Date.now()
        const backgroundClicked = now - this.lastBackgroundClickAt < LINK_CLICK_MS
        const shiftClicked =
          disposition === 'new-window' &&
          !features &&
          !backgroundClicked &&
          (now - this.lastShiftInputAt < LINK_CLICK_MS || now - this.lastClick < LINK_CLICK_MS)
        if (shiftClicked && this.host.peekLink?.(this, url)) {
          this.lastShiftInputAt = 0
          return { action: 'deny' }
        }
        // Sized windows (OAuth/SSO/compose) stay popups so window.opener works, respecting requested dimensions.
        if (disposition === 'new-window' && features) {
          const parent = BrowserWindow.fromWebContents(wc) ?? undefined
          return { action: 'allow', overrideBrowserWindowOptions: popupOptions(this.session, features, parent) }
        }
        let effectiveDisposition = disposition as OpenDisposition
        if (backgroundClicked && (effectiveDisposition === 'foreground-tab' || (effectiveDisposition === 'new-window' && !features))) {
          effectiveDisposition = 'background-tab'
          this.lastBackgroundClickAt = 0
        }
        // A window.open page keeps the session's UA in navigator.userAgent whatever setUserAgent says, so Teams opens with loadURL.
        const ua = this.session.getUserAgent()
        if (userAgentFor(url, ua) !== ua) {
          this.host.adoptOpenedPage(this, undefined, effectiveDisposition, url)
          return { action: 'deny' }
        }
        return {
          action: 'allow',
          outlivesOpener: true,
          createWindow: (options) => this.host.adoptOpenedPage(this, options, effectiveDisposition, url)
        }
      }
    })
    void consumeActivation
    this.isUserActivated = userActivated
  }
}

const POPUP_DEFAULT_WIDTH = 600
const POPUP_DEFAULT_HEIGHT = 720
const POPUP_MIN_WIDTH = 420
const POPUP_MIN_HEIGHT = 420

function parsePopupSize(features: string | undefined, workArea: { width: number; height: number }): { width: number; height: number } {
  const maxWidth = Math.max(POPUP_MIN_WIDTH, Math.min(1280, Math.floor(workArea.width * 0.9)))
  const maxHeight = Math.max(POPUP_MIN_HEIGHT, Math.min(960, Math.floor(workArea.height * 0.9)))
  const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(val)))
  let width = POPUP_DEFAULT_WIDTH
  let height = POPUP_DEFAULT_HEIGHT
  if (features) {
    const wMatch = /(?:^|[,\s])(?:inner)?width\s*=\s*(\d+)/i.exec(features)
    const hMatch = /(?:^|[,\s])(?:inner)?height\s*=\s*(\d+)/i.exec(features)
    if (wMatch) width = Number.parseInt(wMatch[1], 10)
    if (hMatch) height = Number.parseInt(hMatch[1], 10)
  }
  return {
    width: clamp(Number.isFinite(width) ? width : POPUP_DEFAULT_WIDTH, POPUP_MIN_WIDTH, maxWidth),
    height: clamp(Number.isFinite(height) ? height : POPUP_DEFAULT_HEIGHT, POPUP_MIN_HEIGHT, maxHeight)
  }
}

function popupOptions(session: Session, features?: string, parent?: BrowserWindow): BrowserWindowConstructorOptions {
  const display = parent && !parent.isDestroyed() ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay()
  const area = display.workArea
  const { width, height } = parsePopupSize(features, area)
  const parentBounds = parent && !parent.isDestroyed() ? parent.getBounds() : area
  const x = Math.max(area.x, Math.min(area.x + area.width - width, Math.round(parentBounds.x + (parentBounds.width - width) / 2)))
  const y = Math.max(area.y, Math.min(area.y + area.height - height, Math.round(parentBounds.y + (parentBounds.height - height) / 2)))
  return {
    autoHideMenuBar: true,
    x,
    y,
    width,
    height,
    webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true }
  }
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

type WindowOpenHandler = Parameters<WebContents['setWindowOpenHandler']>[0]

function wireExternalAndPopups(
  wc: WebContents,
  session: Session,
  opts?: {
    onInput?: (input: InputEvent) => void
    onNavigate?: (e: Event, url: string) => void
    onWindowOpen?: WindowOpenHandler
    onPopupBlocked?: (url: string) => void
  }
): { userActivated: () => boolean; consumeActivation: () => boolean } {
  let lastActivation = 0
  let lastUnrequestedPopup = 0
  const userActivated = () => Date.now() - lastActivation < USER_ACTIVATION_MS
  const consumeActivation = () => {
    const active = userActivated()
    if (active) lastActivation = 0
    return active
  }
  wc.on('dom-ready', () => void wc.insertCSS(IGNORE_APP_REGIONS, { cssOrigin: 'user' }).catch(() => {}))
  wc.on('input-event', (_e, input) => {
    if (isActivationInput(input)) lastActivation = Date.now()
    opts?.onInput?.(input)
  })
  wc.on('will-navigate', (e, url) => {
    if (!WEB_SCHEMES.test(url)) {
      e.preventDefault()
      void openExternalLink(wc, url, consumeActivation(), frameUrl(e.initiator) ?? frameUrl(e.frame))
      return
    }
    opts?.onNavigate?.(e, url)
  })
  // Teams, Office 365, Zoom, Slack, and Figma launch desktop apps via hidden <iframe> navigations (will-frame-navigate).
  wc.on('will-frame-navigate', (details) => {
    if (details.isMainFrame || WEB_SCHEMES.test(details.url)) return
    details.preventDefault()
    const sourceUrl = frameUrl(details.initiator) ?? frameUrl(details.frame?.parent) ?? frameUrl(details.frame)
    void openExternalLink(wc, details.url, consumeActivation(), sourceUrl)
  })
  // Launcher endpoints (Teams /dl/launcher, Zoom /j/, Slack /ssb/redirect) also emit HTTP 302 redirects to custom schemes.
  wc.on('will-redirect', (details) => {
    if (WEB_SCHEMES.test(details.url)) return
    details.preventDefault()
    const sourceUrl = frameUrl(details.frame?.parent) ?? frameUrl(details.frame)
    void openExternalLink(wc, details.url, consumeActivation(), sourceUrl)
  })
  wc.setWindowOpenHandler((details) => {
    if (!WEB_SCHEMES.test(details.url)) {
      const sourceUrl = details.referrer?.url || undefined
      void openExternalLink(wc, details.url, consumeActivation(), sourceUrl)
      return { action: 'deny' }
    }
    if (!userActivated()) {
      if (Date.now() - lastUnrequestedPopup < UNREQUESTED_POPUP_MS) {
        opts?.onPopupBlocked?.(details.url)
        return { action: 'deny' }
      }
      lastUnrequestedPopup = Date.now()
    }
    return opts?.onWindowOpen?.(details) ?? {
      action: 'allow',
      overrideBrowserWindowOptions: popupOptions(session, details.features, BrowserWindow.fromWebContents(wc) ?? undefined)
    }
  })
  wc.on('did-create-window', (child) => wirePopup(child, session))
  return { userActivated, consumeActivation }
}

/** Sets a BrowserWindow's native titlebar/taskbar icon on Windows/Linux from a validated favicon data URL. */
export function applyWindowFavicon(win: BrowserWindow, faviconDataUrl: string | undefined): void {
  if (process.platform === 'darwin' || !faviconDataUrl || win.isDestroyed()) return
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(faviconDataUrl)
  if (!match) return
  const mime = match[1].toLowerCase()
  try {
    const buf = Buffer.from(match[2], 'base64')
    let img = nativeImage.createFromBuffer(buf)
    if (img.isEmpty() && (mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon' || isIcoBuffer(buf))) {
      const extracted = extractBestIcoEntry(buf, FAVICON_MAX)
      if (extracted?.kind === 'png') img = nativeImage.createFromBuffer(extracted.data)
    }
    if (!img.isEmpty() && !win.isDestroyed()) win.setIcon(img)
  } catch {
    // Ignore malformed icon payloads on window chrome
  }
}

function wirePopup(win: BrowserWindow, session: Session): void {
  const wc = win.webContents
  const show = () => {
    if (!win.isDestroyed()) win.setTitle(popupTitle(wc.getURL()))
  }
  let popupIconSeq = 0
  let popupIconAbort: AbortController | undefined
  const refreshPopupIcon = (icons: readonly string[]) => {
    if (process.platform === 'darwin' || win.isDestroyed() || wc.isDestroyed()) return
    popupIconAbort?.abort()
    const controller = new AbortController()
    popupIconAbort = controller
    const seq = ++popupIconSeq
    const pageUrl = wc.getURL()
    const candidates = rankFaviconUrls(icons, pageUrl).slice(0, 6)
    void (async () => {
      for (const candidate of candidates) {
        if (seq !== popupIconSeq || win.isDestroyed() || wc.isDestroyed() || controller.signal.aborted) return
        const data = await faviconData(session, candidate, controller.signal, { referrer: pageUrl || undefined })
        if (data && seq === popupIconSeq && !win.isDestroyed()) {
          applyWindowFavicon(win, data)
          return
        }
      }
    })()
  }
  wc.on('page-title-updated', (e) => {
    e.preventDefault()
    show()
  })
  wc.on('page-favicon-updated', (_e, icons) => refreshPopupIcon(icons))
  wc.on('did-stop-loading', () => {
    const pageUrl = wc.getURL()
    const origin = originOf(pageUrl)
    if (!origin || !/^https?:/i.test(origin)) return
    void extractPageFavicons(wc).then((domIcons) => {
      if (!win.isDestroyed() && !wc.isDestroyed()) refreshPopupIcon([...domIcons, `${origin}/favicon.ico`])
    })
  })
  win.once('closed', () => popupIconAbort?.abort())
  wc.on('did-navigate', show)
  wc.on('did-navigate-in-page', show)
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return
    const accel = process.platform === 'darwin' ? input.meta : input.control
    if (accel && !input.alt && input.key.toLowerCase() === 'w') {
      e.preventDefault()
      if (!win.isDestroyed()) win.close()
    } else if ((accel && !input.alt && input.key.toLowerCase() === 'r') || input.key === 'F5') {
      e.preventDefault()
      wc.reload()
    }
  })
  wc.on('context-menu', (_e, params) => {
    const items: MenuItemConstructorOptions[] = []
    if (params.isEditable) {
      items.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
        { type: 'separator' }
      )
    } else if (params.selectionText) {
      items.push({ role: 'copy' }, { type: 'separator' })
    }
    items.push(
      { label: 'Reload', click: () => wc.reload() },
      {
        label: 'Copy Page URL',
        click: () => {
          const url = wc.getURL()
          if (url) clipboard.writeText(url)
        }
      }
    )
    Menu.buildFromTemplate(items).popup({ window: win })
  })
  wireExternalAndPopups(wc, session)
  show()
}

/** Each data: URL is stored with its tab and sent to the UI with every update. */
export const FAVICON_MAX = 32_768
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
  return /<svg\b/i.test(svgText) && /<\/svg\s*>/i.test(svgText) && SVG_DRAWABLE_RE.test(svgText)
}

const FAVICON_CACHE_MAX = 256
const FAVICON_NEGATIVE_TTL_MS = 2 * 60_000
type FaviconCacheEntry = { data: string | null; expiresAt?: number }
const faviconCaches = new WeakMap<Session, Map<string, FaviconCacheEntry>>()

function sessionFaviconCache(session: Session): Map<string, FaviconCacheEntry> {
  let cache = faviconCaches.get(session)
  if (!cache) {
    cache = new Map()
    faviconCaches.set(session, cache)
  }
  return cache
}

function setFaviconCache(cache: Map<string, FaviconCacheEntry>, url: string, value: string | null): void {
  if (cache.has(url)) cache.delete(url)
  else if (cache.size >= FAVICON_CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(url, value === null ? { data: null, expiresAt: Date.now() + FAVICON_NEGATIVE_TTL_MS } : { data: value })
}

function encodeResizedNativeImage(buf: Buffer, fallbackMime: string, existingUrl?: string): string | undefined {
  const img = nativeImage.createFromBuffer(buf)
  if (img.isEmpty()) return undefined
  const { width, height } = img.getSize()
  if (width <= 1 || height <= 1) return undefined
  const tooLarge = existingUrl ? existingUrl.length > FAVICON_MAX * 1.4 : buf.length > FAVICON_MAX
  if (tooLarge || width > 64 || height > 64) {
    const resized = img.resize({ width: 32, height: 32 }).toPNG()
    if (resized.length === 0 || resized.length > FAVICON_MAX) return undefined
    return `data:image/png;base64,${resized.toString('base64')}`
  }
  return existingUrl ?? `data:${fallbackMime};base64,${buf.toString('base64')}`
}

function normalizeFaviconImage(buf: Buffer, declaredMime: string, existingUrl?: string): string | undefined {
  const sniffed = sniffImageMime(buf)
  const mime = sniffed ?? declaredMime
  const tooLarge = existingUrl ? existingUrl.length > FAVICON_MAX * 1.4 : buf.length > FAVICON_MAX
  const encode = () => `data:${mime};base64,${buf.toString('base64')}`
  if (mime === 'image/svg+xml') {
    const svgText = buf.toString('utf8')
    if (!isValidSvgPayload(svgText) || buf.length > FAVICON_MAX) return undefined
    // Always store SVG as base64 so unencoded '#' or '%' inside inline SVG data URLs never truncate <img src>.
    return `data:image/svg+xml;base64,${buf.toString('base64')}`
  }
  if (mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon' || isIcoBuffer(buf)) {
    const extracted = extractBestIcoEntry(buf, FAVICON_MAX)
    if (extracted) {
      if (extracted.kind === 'png') {
        const pngData = encodeResizedNativeImage(extracted.data, 'image/png')
        if (pngData) return pngData
      } else if (extracted.data.length <= FAVICON_MAX) {
        return `data:image/x-icon;base64,${extracted.data.toString('base64')}`
      }
    }
  }
  const reusableExisting = existingUrl && sniffed && existingUrl.toLowerCase().startsWith(`data:${sniffed};base64,`) ? existingUrl : undefined
  const nativeEncoded = encodeResizedNativeImage(buf, mime, reusableExisting)
  if (nativeEncoded) return nativeEncoded
  if (tooLarge || buf.length < 16) return undefined
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg') return undefined
  return encode()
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
      try {
        buf = Buffer.from(decodeURIComponent(payload), 'utf8')
      } catch {
        // Inline SVG data URLs frequently mix valid %XX escapes (e.g. %23) with bare '%' (e.g. width="100%").
        if (mime !== 'image/svg+xml') return undefined
        const safeDecoded = payload.replace(/%[0-9a-fA-F]{2}/g, (seq) => {
          try {
            return decodeURIComponent(seq)
          } catch {
            return seq
          }
        })
        buf = Buffer.from(safeDecoded, 'utf8')
      }
    }
  } catch {
    return undefined
  }
  if (buf.length === 0) return undefined
  return normalizeFaviconImage(buf, mime, isBase64 ? url : undefined)
}

/** With the tab's own session (in memory for incognito), so YARC's UI never loads anything from the network itself. */
export async function faviconData(
  session: Session,
  url: string | undefined,
  signal?: AbortSignal,
  opts?: { referrer?: string; bypassCache?: boolean }
): Promise<string | undefined> {
  if (!url) return undefined
  const cache = sessionFaviconCache(session)
  if (!opts?.bypassCache && cache.has(url)) {
    const entry = cache.get(url)!
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      cache.delete(url)
    } else {
      cache.delete(url)
      cache.set(url, entry)
      return entry.data ?? undefined
    }
  }
  const remember = (result: string | undefined): string | undefined => {
    setFaviconCache(cache, url, result ?? null)
    return result
  }
  if (/^data:image\//i.test(url)) return remember(validateDataImageUrl(url))
  if (!/^https?:/i.test(url) || isBlockedMetadataHost(url)) return remember(undefined)
  if (signal?.aborted) return undefined
  try {
    const timeoutSignal = AbortSignal.timeout(10_000)
    const fetchSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
    const init: RequestInit = {
      signal: fetchSignal,
      credentials: 'include',
      headers: { Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' }
    }
    if (opts?.referrer && /^https?:/i.test(opts.referrer)) {
      init.referrer = opts.referrer
      init.referrerPolicy = 'strict-origin-when-cross-origin'
    }
    const res = await session.fetch(url, init)
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return remember(undefined)
    }
    const finalUrl = res.url || url
    if (!/^https?:/i.test(finalUrl) || isBlockedMetadataHost(finalUrl) || (!isLoopbackHost(url) && isLoopbackHost(finalUrl))) {
      await res.body?.cancel().catch(() => {})
      return remember(undefined)
    }
    // Reject cross-origin redirects to SSO/identity login pages so login icons never poison an app's favicon.
    if (originOf(finalUrl) !== originOf(url) && isAuthLoginHost(finalUrl)) {
      await res.body?.cancel().catch(() => {})
      return remember(undefined)
    }
    const rawType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (REJECTED_FAVICON_MIMES.has(rawType)) {
      await res.body?.cancel().catch(() => {})
      return remember(undefined)
    }
    let type = rawType
    if (!type.startsWith('image/')) {
      const ext = /\.(\w+)$/.exec(new URL(finalUrl).pathname)?.[1]?.toLowerCase() ?? /\.(\w+)$/.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? ''
      type = IMAGE_TYPES[ext] ?? ''
    }
    const maxRead = type === 'image/svg+xml' ? FAVICON_MAX : FAVICON_FETCH_MAX
    const body = await readFaviconBody(res, maxRead)
    if (signal?.aborted) return undefined
    if (!body || body.length === 0) return remember(undefined)
    const sniffed = sniffImageMime(body)
    if (sniffed) type = sniffed
    if (!type) return remember(undefined)
    if (!EXPLICIT_IMAGE_MIMES.has(rawType) && !sniffed && looksLikeTextOrHtmlPayload(body)) return remember(undefined)
    return remember(normalizeFaviconImage(body, type))
  } catch {
    if (signal?.aborted) return undefined
    return remember(undefined)
  }
}

function commonColor(bgra: Buffer): string | undefined {
  if (bgra.length < 4) return undefined
  const buckets = new Uint32Array(4096 * 4)
  let bestIdx = -1
  let bestCount = 0
  for (let i = 0; i + 3 < bgra.length; i += 4) {
    const b = bgra[i]
    const g = bgra[i + 1]
    const r = bgra[i + 2]
    const base = (((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)) << 2
    const n = ++buckets[base]
    buckets[base + 1] += r
    buckets[base + 2] += g
    buckets[base + 3] += b
    if (n > bestCount) {
      bestCount = n
      bestIdx = base
    }
  }
  if (bestIdx < 0) return undefined
  return `rgb(${Math.round(buckets[bestIdx + 1] / bestCount)}, ${Math.round(buckets[bestIdx + 2] / bestCount)}, ${Math.round(buckets[bestIdx + 3] / bestCount)})`
}
