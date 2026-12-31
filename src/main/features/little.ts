import {
  clipboard,
  Menu,
  nativeTheme,
  screen,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type Event,
  type Input,
  type Rectangle,
  type WebContents
} from 'electron'
import { resolveSpaceChromeTheme } from '../../shared/chrome-theme'
import { IPC, type LittleAnchor, type LittleOp, type LittleState } from '../../shared/ipc'
import { matches, type KeyInput } from '../../shared/keymap'
import type { ID, Space } from '../../shared/types'
import { hostOf, withoutTracking } from '../../shared/url'
import { stepZoomFactor, zoomOrigin } from '../../shared/zoom'
import type { Browser } from '../browser'
import { registerExternalPromptHost, unregisterExternalPromptHost } from '../core/external-links'
import { ExternalPromptView } from '../core/external-prompt-view'
import { hasBendZoom } from '../core/page-bends'
import { littleBarColor, littleBounds, littleExpired } from './little-layout'
import { buildContextMenu } from './menus'
import { exitPageFullscreen } from '../core/page-scripts'
import type { PermissionQueue } from '../core/permission-queue'
import type { ProfileRuntime } from '../core/profiles'
import { PromptView } from '../core/prompt-view'
import { MouseNavDedupe } from '../core/nav-dedupe'
import { isPinchZoomActive, stepHistory, type SwipeStep } from '../core/swipe-nav'
import { applyWindowFavicon, LiveTab, type OpenDisposition, type TabHost } from '../core/tab'
import { uiWindow } from '../core/ui-view'

const TOOLBAR_HEIGHT = 47
const isMac = process.platform === 'darwin'
const TRAFFIC_LIGHTS_END = isMac ? 83 : 8
const URL_PILL_SITE_NAME_X = TRAFFIC_LIGHTS_END + 120
const URL_PILL_BOTTOM = TOOLBAR_HEIGHT - 6
const MAIN_WINDOW_TAB_RADIUS = 8

export class LittleWindow implements TabHost {
  readonly win: BrowserWindow
  readonly externalPrompt: ExternalPromptView
  private tab: LiveTab | undefined
  private released = false
  /** Reopened with another profile, or an incognito window's. */
  private discarded = false
  private lastActive = Date.now()
  private readonly navDedupe = new MouseNavDedupe()
  private pendingZoomTimer: ReturnType<typeof setTimeout> | undefined
  private lastWheelAckAt = 0
  private lastFallbackWheelZoom: { dir: 'in' | 'out'; at: number } | undefined
  private pendingPageKey: { key: KeyInput; timer: ReturnType<typeof setTimeout>; run: () => void } | undefined
  private prompt: PromptView

  constructor(
    private browser: Browser,
    readonly profile: ProfileRuntime,
    url = 'https://www.google.com/',
    bounds?: Rectangle
  ) {
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    this.win = uiWindow('little', {
      ...(bounds ?? littleBounds(area, browser.state.littleArc.size)),
      minWidth: 360,
      minHeight: 240,
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      trafficLightPosition: { x: 11, y: 17 },
      titleBarOverlay: isMac ? undefined : { color: '#00000000', symbolColor: '#f1eff6', height: TOOLBAR_HEIGHT },
      backgroundColor: littleBarColor(this.targetSpace.color),
      show: false
    })
    this.win.setMenuBarVisibility(false)
    this.win.webContents.on('before-input-event', (e, input) => this.onTabInput(undefined, e, input))
    this.win.once('ready-to-show', () => this.win.show())

    this.tab = new LiveTab(this, 'little', profile.id, profile.session, url)
    this.tab.view.setBorderRadius(0)
    this.browser.extensions.addTab(this.tab, this.win)
    this.win.contentView.addChildView(this.tab.view)
    this.prompt = new PromptView(
      this.win,
      (id, answer) => {
        browser.profiles.permissionQueue.answer(id, answer)
        if (!this.prompt.visible && !this.externalPrompt.visible) this.tab?.wc.focus()
      },
      (e, input) => this.onTabInput(undefined, e, input)
    )
    this.externalPrompt = new ExternalPromptView(this.win, () => {
      const tab = this.tab
      if (tab && !tab.destroyed) tab.wc.focus()
      else this.win.webContents.focus()
    })
    registerExternalPromptHost(this.win, this.externalPrompt)
    this.layout()
    this.win.on('resize', () => this.layout())
    const updateAppearance = () => this.syncExternalPromptAppearance()
    nativeTheme.on('updated', updateAppearance)
    this.win.on('resized', () => {
      const [width, height] = this.win.getSize()
      browser.state.littleArc.size = { width, height }
      browser.store.save()
    })
    this.win.on('focus', () => (this.lastActive = Date.now()))
    this.win.on('blur', () => (this.lastActive = Date.now()))
    this.win.on('swipe', (_e, direction) => {
      if (direction !== 'left' && direction !== 'right') return
      const dir = direction === 'left' ? 'back' : 'forward'
      if (this.navDedupe.accept({ source: 'native-swipe', dir })) this.op(dir)
    })
    this.win.on('app-command', (_e, command) => {
      if (command === 'browser-backward' || command === 'browser-forward') {
        const dir = command === 'browser-backward' ? 'back' : 'forward'
        const currentUrl = this.tab && !this.tab.destroyed ? this.tab.wc.getURL() : undefined
        if (!this.navDedupe.accept({ source: 'app-command', dir, currentUrl })) return
        this.op(dir)
      }
      if (command === 'browser-refresh') this.op('reload')
      if (command === 'browser-stop') this.tab?.wc.stop()
    })
    this.win.on('close', () => {
      if (this.released || this.discarded || !this.tab || this.tab.destroyed) return
      const { url, title, favicon } = this.tab.info()
      this.browser.archiveLittle({ url, title, favicon }, this.targetSpace.id)
    })
    this.win.on('closed', () => {
      unregisterExternalPromptHost(this.win)
      nativeTheme.off('updated', updateAppearance)
      if (!this.released) this.tab?.destroy()
    })
    this.tab.wc.focus()
  }

  expired(now: number, hours: number): boolean {
    const audible = !!this.tab && !this.tab.destroyed && this.tab.info().audible
    return littleExpired({ inFront: this.win.isFocused(), audible, lastActive: this.lastActive }, now, hours)
  }

  discard(): void {
    this.discarded = true
    this.win.close()
  }

  get url(): string {
    // '' once the page is gone: it can be destroyed while the window is still closing.
    return this.tab && !this.tab.destroyed ? this.tab.wc.getURL() : ''
  }

  get pageId(): number | undefined {
    return this.tab && !this.tab.destroyed && !this.released ? this.tab.wc.id : undefined
  }

  get targetSpace(): Space {
    const { store } = this.browser
    if (store.activeSpace.profileId === this.profile.id) return store.activeSpace
    return store.state.spaces.find((s) => s.profileId === this.profile.id) ?? store.activeSpace
  }

  switchProfile(profileId: ID): void {
    const url = this.url
    const host = hostOf(url)
    if (host) this.browser.state.littleArc.profileByHost[host] = profileId
    this.browser.store.save()
    this.browser.openLittle(url, profileId, this.win.getBounds())
    this.discard()
  }

  private openInMain(spaceId?: ID): void {
    if (!this.tab || this.released || this.tab.destroyed) return
    this.browser.ensureWindow()
    const space = (spaceId && this.browser.store.space(spaceId)) || this.targetSpace
    const tab = this.release()
    if (tab) this.browser.adoptTab(tab, space)
  }

  syncPrompt(queue: PermissionQueue): void {
    if (this.win.isDestroyed()) return
    const id = this.pageId
    if (id === undefined || this.win.isFullScreen()) return this.prompt.show(undefined)
    this.prompt.show(queue.next([id]), { arrow: true, x: URL_PILL_SITE_NAME_X, y: URL_PILL_BOTTOM })
  }

  syncExternalPromptAppearance(): void {
    this.externalPrompt.setAppearance(this.promptAppearance())
  }

  private layout(): void {
    if (!this.tab || this.released) return
    const [w, h] = this.win.getContentSize()
    if (this.tab.fullscreen || this.win.isFullScreen()) {
      this.tab.view.setBounds({ x: 0, y: 0, width: w, height: h })
    } else {
      this.tab.view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: w, height: h - TOOLBAR_HEIGHT })
    }
    this.externalPrompt.setLayout(
      { x: 0, y: TOOLBAR_HEIGHT, width: w, height: Math.max(200, h - TOOLBAR_HEIGHT) },
      'left',
      this.promptAppearance()
    )
  }

  private promptAppearance(): 'dark' | 'light' {
    const { chromeStyle, theme } = this.browser.state.settings
    const dark = theme === 'system' ? nativeTheme.shouldUseDarkColors : theme === 'dark'
    return resolveSpaceChromeTheme(this.targetSpace, chromeStyle, dark).appearance
  }

  private push(): void {
    if (!this.tab || this.tab.destroyed || this.win.isDestroyed()) return
    const { url, title, favicon, loading } = this.tab.info()
    const spaces = this.browser.state.spaces.filter((s) => s.profileId === this.profile.id)
    const state: LittleState = {
      url,
      title,
      favicon,
      loading,
      barColor: littleBarColor(this.targetSpace.color),
      profileName: this.browser.store.profile(this.profile.id)?.name ?? '',
      spaceName: this.targetSpace.name,
      moreSpaces: spaces.length > 1
    }
    this.win.webContents.send(IPC.little, state)
  }

  release(): LiveTab | undefined {
    if (!this.tab || this.released || this.tab.destroyed) return undefined
    const tab = this.tab
    if (tab.fullscreen) {
      tab.fullscreen = false
      if (!this.win.isDestroyed() && this.win.isFullScreen()) this.win.setFullScreen(false)
      exitPageFullscreen(tab.wc)
    }
    this.released = true
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(tab.view)
    tab.view.setBorderRadius(MAIN_WINDOW_TAB_RADIUS)
    this.tab = undefined
    if (!this.win.isDestroyed()) this.win.close()
    return tab
  }

  op(op: LittleOp, at?: LittleAnchor): void {
    const wc = this.tab?.wc
    switch (op) {
      case 'sync':
        return this.push()
      case 'openInMain':
        return this.openInMain()
      case 'close':
        return this.win.close()
      case 'copyUrl':
        if (wc) clipboard.writeText(withoutTracking(wc.getURL()))
        return
      case 'back':
      case 'forward':
        if (wc) stepHistory(wc, op)
        return
      case 'reload':
        return wc?.reload()
      case 'profileMenu':
        return this.profileMenu(at)
      case 'spaceMenu':
        return this.spaceMenu(at)
    }
  }

  private profileMenu(at?: LittleAnchor): void {
    const items = this.browser.state.profiles.map((p) => ({
      label: p.name,
      type: 'radio' as const,
      checked: p.id === this.profile.id,
      click: () => {
        if (p.id !== this.profile.id) this.switchProfile(p.id)
      }
    }))
    Menu.buildFromTemplate(items).popup({ window: this.win, x: at?.x, y: at?.y })
  }

  private spaceMenu(at?: LittleAnchor): void {
    const spaces = this.browser.state.spaces.filter((s) => s.profileId === this.profile.id)
    const items = spaces.map((s) => ({
      label: s.emoji ? `${s.emoji}  ${s.name}` : s.name,
      click: () => this.openInMain(s.id)
    }))
    Menu.buildFromTemplate(items).popup({ window: this.win, x: at?.x, y: at?.y })
  }

  onTabChanged = (tab: LiveTab, change: { url?: string; favicon?: string; navigated?: boolean }) => {
    if (change.navigated && change.url && zoomOrigin(change.url) && !hasBendZoom(tab.wc, change.url)) {
      const desired = this.browser.savedSiteZoom(tab.profileId, change.url) ?? 1
      if (Math.abs(tab.wc.getZoomFactor() - desired) > 0.005) tab.wc.setZoomFactor(desired)
    }
    if (change.favicon) applyWindowFavicon(this.win, change.favicon)
    this.push()
  }
  adoptOpenedPage = (opener: LiveTab, options: BrowserWindowConstructorOptions | undefined, disposition: OpenDisposition, url: string) =>
    this.browser.adoptOpenedPage(opener, options, disposition, url)

  onTabInput(tab: LiveTab | undefined, e: Event, input: Input): void {
    if (input.type !== 'keyDown') return
    const mod = isMac ? 'Cmd' : 'Ctrl'
    const run = (op: LittleOp) => {
      e.preventDefault()
      if (op === 'back' || op === 'forward') {
        if (input.isAutoRepeat || !this.navDedupe.accept({ source: 'keyboard', dir: op })) return
      }
      this.op(op)
    }
    if (matches(input, `${mod}+W`)) return run('close')
    if (matches(input, `${mod}+O`)) return run('openInMain')
    if (matches(input, `${mod}+Shift+O`)) return run('spaceMenu')
    if (matches(input, `${mod}+Shift+C`)) return run('copyUrl')
    if (matches(input, `${mod}+R`) || matches(input, 'F5')) return run('reload')
    const armOrRun = (action: () => void) => {
      if (tab) {
        if (this.pendingPageKey) clearTimeout(this.pendingPageKey.timer)
        const timer = setTimeout(() => {
          this.pendingPageKey = undefined
          if (this.tab && !this.tab.destroyed) action()
        }, 120)
        this.pendingPageKey = { key: input, timer, run: action }
        return
      }
      e.preventDefault()
      if (this.tab && !this.tab.destroyed) action()
    }
    if (matches(input, `${mod}+P`)) {
      return armOrRun(() => this.tab?.wc.print())
    }
    if (matches(input, isMac ? 'Cmd+Alt+U' : 'Ctrl+U')) {
      return armOrRun(() => {
        const url = this.tab?.wc.getURL() ?? ''
        if (/^(https?|file):/i.test(url) && !/^view-source:/i.test(url)) {
          this.browser.ensureWindow()
          this.browser.tabs.newTab(`view-source:${url}`)
        }
      })
    }
    if (matches(input, 'F12') || matches(input, `${mod}+Shift+I`)) {
      e.preventDefault()
      if (this.tab && !this.tab.destroyed) {
        if (this.tab.wc.isDevToolsOpened()) this.tab.wc.closeDevTools()
        else this.tab.wc.openDevTools({ mode: 'detach' })
      }
      return
    }
    const zoomDelta =
      matches(input, `${mod}+Equal`) || matches(input, `${mod}+Shift+Equal`) || matches(input, `${mod}+NumpadAdd`)
        ? 1
        : matches(input, `${mod}+Minus`) || matches(input, `${mod}+NumpadSubtract`)
          ? -1
          : matches(input, `${mod}+Digit0`) || matches(input, `${mod}+Numpad0`)
            ? 0
            : undefined
    if (zoomDelta !== undefined) {
      e.preventDefault()
      if (this.tab && !this.tab.destroyed) {
        this.tab.wc.setZoomFactor(stepZoomFactor(this.tab.wc.getZoomFactor(), zoomDelta))
      }
      return
    }
    if (matches(input, isMac ? 'Cmd+BracketLeft' : 'Alt+Left')) return run('back')
    if (matches(input, isMac ? 'Cmd+BracketRight' : 'Alt+Right')) return run('forward')
  }

  onTabZoom(tab: LiveTab, direction: 'in' | 'out'): void {
    if (tab.destroyed || isPinchZoomActive(tab.wc)) return
    if (Date.now() - this.lastWheelAckAt < 180) return
    if (this.pendingZoomTimer) clearTimeout(this.pendingZoomTimer)
    this.pendingZoomTimer = setTimeout(() => {
      this.pendingZoomTimer = undefined
      if (tab.destroyed || isPinchZoomActive(tab.wc)) return
      if (Date.now() - this.lastWheelAckAt < 180) return
      this.lastFallbackWheelZoom = { dir: direction, at: Date.now() }
      const next = stepZoomFactor(tab.wc.getZoomFactor(), direction === 'in' ? 1 : -1)
      tab.wc.setZoomFactor(next)
    }, 120)
  }

  resolveWheelZoomIfWc(wc: WebContents, direction: 'in' | 'out', prevented: boolean): boolean {
    if (!this.tab || this.tab.destroyed || this.tab.wc !== wc) return false
    const now = Date.now()
    this.lastWheelAckAt = now
    const hadPending = !!this.pendingZoomTimer
    if (this.pendingZoomTimer) {
      clearTimeout(this.pendingZoomTimer)
      this.pendingZoomTimer = undefined
    }
    if (prevented) return true
    if (!hadPending && this.lastFallbackWheelZoom && this.lastFallbackWheelZoom.dir === direction && now - this.lastFallbackWheelZoom.at < 500) {
      this.lastFallbackWheelZoom = undefined
      return true
    }
    if (isPinchZoomActive(wc)) return true
    const next = stepZoomFactor(this.tab.wc.getZoomFactor(), direction === 'in' ? 1 : -1)
    this.tab.wc.setZoomFactor(next)
    return true
  }

  swipeHistoryAction(dir: SwipeStep): (() => void) | undefined {
    if (!this.tab || !this.browser.canStepHistory(this.tab, dir)) return
    return () => {
      if (this.navDedupe.accept({ source: 'wheel-swipe', dir })) this.op(dir)
    }
  }

  navigateIfWc(wc: WebContents, dir: 'back' | 'forward', fromUrl?: string, occurredAt?: number): boolean {
    if (!this.tab || this.tab.destroyed || this.tab.wc !== wc) return false
    if (!this.navDedupe.accept({ source: 'mouse-nav', dir, fromUrl, occurredAt, currentUrl: wc.getURL() })) return true
    this.op(dir)
    return true
  }

  handlePageKeyIfWc(wc: WebContents, key: KeyInput, prevented: boolean): boolean {
    if (!this.tab || this.tab.destroyed || this.tab.wc !== wc) return false
    const pending = this.pendingPageKey
    if (!pending) return true
    const matchesChord =
      pending.key.code === key.code &&
      pending.key.control === key.control &&
      pending.key.meta === key.meta &&
      pending.key.alt === key.alt &&
      pending.key.shift === key.shift
    if (!matchesChord) return true
    clearTimeout(pending.timer)
    this.pendingPageKey = undefined
    if (!prevented) pending.run()
    return true
  }

  onTabFocus(): void {}

  onTabDestroyed(): void {
    if (!this.released && !this.win.isDestroyed()) this.win.close()
  }

  onTabFullscreen(_tab: LiveTab, on: boolean): void {
    if (this.win.isDestroyed()) return
    this.win.setFullScreen(on)
    this.browser.syncPrompts()
    if (on && this.tab) this.tab.view.setBounds({ x: 0, y: 0, ...sizeOf(this.win) })
    else this.layout()
  }

  onFoundInPage(): void {}

  showContextMenu(tab: LiveTab, params: ContextMenuParams): void {
    buildContextMenu(this.browser, tab, params).popup({ window: this.win })
  }
}

function sizeOf(win: BrowserWindow): { width: number; height: number } {
  const [width, height] = win.getContentSize()
  return { width, height }
}
