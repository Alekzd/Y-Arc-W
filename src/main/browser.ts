import {
  app,
  BrowserWindow,
  nativeTheme,
  screen,
  type BaseWindow,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type Event,
  type Input,
  type Point,
  type Rectangle,
  type PostBody,
  type Result,
  type Session,
  type View,
  type WebContents,
  type WebContentsView
} from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Action } from '../shared/actions'
import { fileKind } from '../shared/bend-formats'
import type { BendsPanel } from '../shared/bend-views'
import { BOOKMARK_BAR_HEIGHT, TOP_TOOLBAR_HEIGHT, isBookmarkBarVisible, topChromeHeight, type ChromeStyle } from '../shared/bookmarks'
import { resolveSpaceChromeTheme, type ChromeBackdrop, type SeaPhase, type SpaceChromeTheme } from '../shared/chrome-theme'
import { isSidebarAutoHidden, isTopToolbarAutoHidden, normalizeCompactModePolicy, TOP_TOOLBAR_REVEAL_GRACE_PX, TOP_TOOLBAR_REVEAL_TRIGGER_PX } from '../shared/sidebar-geometry'
import type { CliRunInfo, ClusterActivitySnapshot } from '../shared/cli-presets'
import { withPin } from '../shared/extension-pins'
import { IPC, TOAST_MS } from '../shared/ipc'
import type { CommandId, KeyInput } from '../shared/keymap'
import { findCanvas, findItem, isAwayFromSaved, profileOfItem, spaceItems } from '../shared/tree'
import type {
  AppState,
  DefaultBrowserState,
  ExtensionInfo,
  ID,
  OverlayMode,
  Rect,
  Space,
  TabItem,
  WindowView
} from '../shared/types'
import { layoutPanes, PANE_BAR, paneIds, SPLIT_GAP, splitOf } from '../shared/split'
import { afterEvent, startTour, type TourEvent, type TourProgress } from '../shared/tour'
import { matchingRoute, resolvePeekRoute } from '../shared/link-routes'
import { addressAfterNavigation, hostOf, isDownloadsUrl, originOf } from '../shared/url'
import { stepZoomFactor, zoomFactorToPercent, zoomOrigin } from '../shared/zoom'
import type { ImportSummary } from '../shared/onboarding'
import { AdBlock } from './net/adblock'
import { BEND_SCREENS, Bends } from './features/bends'
import { Bookmarks } from './features/bookmarks'
import { Canvases } from './features/canvas'
import { ThemePackStore } from './features/theme-packs'
import { DownloadList } from './core/download-list'
import { isAuthLoginHost } from './core/favicon-ico'
import { Extensions } from './net/extensions'
import { ImportScan } from './importers'
import { LittleWindow } from './features/little'
import { LiveFolders } from './features/live-folders'
import { logInfo, logProblem, setLogContext } from './core/log'
import { Media } from './features/media'
import { Mirror, stillOf } from './features/mirror'
import { DockedDevtools } from './features/docked-devtools'
import { dockedDevtoolsLayout } from '../shared/devtools-layout'
import { commandBarPlace } from '../shared/command-bar-place'
import { Peek, sameSite } from './features/peek'
import { buildContextMenu, buildSidebarMenu } from './features/menus'
import { credentialStorage, Profiles, type ProfileRuntime } from './core/profiles'
import { overlayRect, peekRects, promptAnchor, trafficLightsAt, type WindowFrame } from './features/overlay-layout'
import { PageSwipe, type SwipeTarget } from './features/page-swipe'
import type { DownloadToastItem, DownloadToastOp } from '../shared/download-toast'
import { AgentBarView } from './core/agent-bar-view'
import { DownloadToastView } from './core/download-toast-view'
import { registerExternalPromptHost, unregisterExternalPromptHost } from './core/external-links'
import { ExternalPromptView } from './core/external-prompt-view'
import { PromptView } from './core/prompt-view'
import { SharePicker } from './core/share-picker'
import { abortSwipe, isPinchZoomActive, setSwipeStage, stepHistory, type SwipeStep } from './core/swipe-nav'
import { MouseNavDedupe } from './core/nav-dedupe'
import { onMouseNav, onPageKey, onWheelZoom } from './core/page-ipc'
import { hasBendZoom, setFallbackZoom } from './core/page-bends'
import { incognitoState, newId, Store } from './core/store'
import { HistorySync } from './sync'
import { adoptedTabView, createTabView, LiveTab, type OpenDisposition, type TabHost } from './core/tab'
import { unguard } from './core/page-control'
import { uiView } from './core/ui-view'
import { WorkPool } from './core/work-pool'
import { becomeDefaultBrowser, defaultBrowserState } from './core/default-browser'
import { registerIpc } from './ipc'
import { ApiRunner } from './core/api-runner'
import { CliRunner } from './core/cli-runner'
import { ClusterActivityReader } from './core/cluster-activity'
import { T3Bridge } from './core/t3-bridge'
import { readOrCreateToken } from './net/agent-server'
import { dispatch, handleDevtoolsInput, handleInput, runCommand } from './features/commands'
import { Agent } from './features/agent'
import { Spaces } from './features/spaces'
import { Splits } from './features/splits'
import { Tabs } from './features/tabs'
import { WorkService } from './features/work'
import { WorkPages } from './features/work-pages'
import { WhatsNew } from './features/whats-new'
import { Practice } from './features/practice'
import { Toasts } from './features/toasts'
import { Updater } from './update/updater'
import { MainWindow, PAD, type ViewSlot } from './core/window'
import { applyCompactPolicy, applyView, captureView, cascade, isViewCompact, newView, setViewCompact, stateForView, viewFromState } from './features/window-state'

const HOUSEKEEPING_EVERY = 5 * 60_000
const DEFAULT_BROWSER_TTL_MS = 60_000
const RESIZE_LAYOUT_MS = 16
const SAVE_BOUNDS_DEBOUNCE_MS = 250
const SIDEBAR_REVEAL_TRIGGER_PX = 8
// Slack past the revealed sidebar's edge: room to grab it to resize, and no enter/leave flicker at the screen's edge.
const SIDEBAR_REVEAL_GRACE_PX = 32
const REVEAL_HIDE_DELAY_MS = 300
const TOP_TOOLBAR_PINNING_OVERLAYS = new Set<OverlayMode['kind']>(['extensions', 'adblock', 'bends', 'bookmarks-popover', 'bookmark-editor', 'command'])

type RevealEdge = 'sidebar' | 'top'

class WindowSession {
  peek: Peek | undefined
  sidebarReveal = false
  sidebarPinned = false
  sidebarMenuOpen = false
  topToolbarRevealed = false
  compactActive = false
  topToolbarPinned = false
  topToolbarMenuOpen = false
  tabDrag: ID | undefined
  sidebarRevealHide: ReturnType<typeof setTimeout> | undefined
  topToolbarRevealHide: ReturnType<typeof setTimeout> | undefined
  resizeLayoutTimer: ReturnType<typeof setTimeout> | undefined
  saveBoundsTimer: ReturnType<typeof setTimeout> | undefined
  fullscreenTab: LiveTab | undefined
  fullscreenWasWindowFullscreen = false
  extensionPopupCount = 0
  switcher: { order: ID[]; index: number } | undefined
  appliedBackdrop: ChromeBackdrop = 'none'
  appliedAppearance: 'light' | 'dark' | undefined
  requestedBackdrop: ChromeBackdrop | undefined
  lastOverlayThemeKey = ''
  windowSize: { width: number; height: number }
  focused = false
  fullscreen = false
  pointerWatching = false
  pointerHandler: ((pointer: Point) => void) | undefined
  readonly navDedupe = new MouseNavDedupe()
  layout: AppState['layout'] = { content: { x: 0, y: 0, width: 0, height: 0 }, views: [] }

  constructor(
    readonly main: MainWindow,
    readonly view: WindowView
  ) {
    this.windowSize = main.size()
    if (!main.win.isDestroyed()) {
      this.focused = main.win.isFocused()
      this.fullscreen = main.win.isFullScreen()
    }
  }

  get open(): boolean {
    return !this.main.win.isDestroyed()
  }
}

export class Browser implements TabHost {
  readonly store: Store
  readonly profiles: Profiles
  readonly extensions: Extensions
  readonly adblock: AdBlock
  readonly updater: Updater
  /** History sync; only the main controller has it, so incognito windows never sync. */
  readonly historySync: HistorySync | undefined
  /** AI apps over MCP; only the main controller has it, so incognito windows are never reachable. */
  readonly agent: Agent | undefined
  readonly cliRunner: CliRunner | undefined
  readonly apiRunner: ApiRunner | undefined
  readonly t3Bridge: T3Bridge | undefined
  readonly clusterActivity: ClusterActivityReader | undefined
  private latestClusterActivity: ClusterActivitySnapshot | undefined
  readonly main: Browser | undefined
  private ownBends: Bends | undefined
  wins: WindowSession[] = []
  /** The window commands act on; after the last window closes on macOS it stays, closed. */
  cur!: WindowSession
  private reportedLost: WindowSession | undefined
  readonly live = new Map<ID, LiveTab>()
  private readonly tabByWc = new WeakMap<WebContents, LiveTab>()
  private readonly lastZoomAt = new WeakMap<WebContents, number>()
  private readonly pendingWheelZoom = new WeakMap<WebContents, ReturnType<typeof setTimeout>>()
  private readonly lastWheelAckAt = new WeakMap<WebContents, number>()
  private readonly lastFallbackWheelZoom = new WeakMap<WebContents, { dir: 'in' | 'out'; at: number }>()
  private readonly pendingPageKeys = new WeakMap<WebContents, { key: KeyInput; timer: ReturnType<typeof setTimeout>; run: () => void }>()
  private readonly beforeUnloadWaiters = new WeakMap<LiveTab, Array<(closed: boolean) => void>>()
  private readonly workCanvasCache = new Map<string, ReturnType<WorkService['listCanvases']>>()
  readonly toasts = new Toasts()
  readonly canvases = new Canvases(this)
  readonly work: WorkService
  readonly workPages = new WorkPages(this)
  private downloadsView?: WebContentsView
  private downloadsReady = false
  readonly workPool = new WorkPool<Session, WebContents>({
    createView: (session) => {
      const view = createTabView(session)
      const wc = view.webContents
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-navigate', (event, url) => {
        if (!isHttpOrHttpsUrl(url)) event.preventDefault()
      })
      wc.on('will-frame-navigate', (event) => {
        if (event.url === 'about:blank' || event.url === 'about:srcdoc') return
        if (!isHttpOrHttpsUrl(event.url)) event.preventDefault()
      })
      return { view, wc }
    },
    onClose: (_id, wc) => unguard(wc)
  })
  readonly devtools = new DockedDevtools(
    (tab) => {
      if (this.live.get(tab.itemId) !== tab) return
      if (!this.wins.some((w) => w.open)) return
      const win = this.winOf(tab)
      if (win?.open) this.inWin(win, () => this.relayout())
    },
    (tab, event, input) => {
      this.use(this.winOf(tab))
      handleDevtoolsInput(this, event, input)
    },
    (tab) => this.onTabFocus(tab)
  )
  readonly tabs = new Tabs(this)
  readonly splits = new Splits(this)
  readonly spaces = new Spaces(this)
  readonly bookmarks = new Bookmarks(this)
  readonly whatsNew = new WhatsNew(this)
  readonly practice = new Practice(this)
  readonly liveFolders = new LiveFolders(this)
  readonly media = new Media(this)
  readonly themePacks = new ThemePackStore(join(app.getPath('userData'), 'theme-packs'))
  private readonly swipe = new PageSwipe((page) => this.swipeTarget(page))
  /** The space editor's unsaved colors; no `spaceId` is a new space, shown on its window's current one. */
  colorPreview:
    | {
        window: WindowSession
        spaceId?: ID
        color: string
        color2?: string
        chromeTheme?: SpaceChromeTheme | null
        seaPhase?: SeaPhase | ''
        background?: Space['background'] | ''
        appearance?: Space['appearance'] | ''
        chromeStyle?: ChromeStyle
      }
    | undefined
  private mirror = new Mirror((wc, still) => this.sendStill(wc, still))
  recordingShortcut = false
  readonly downloads = new DownloadList({
    toast: (text) => this.toast(text),
    onNotice: (item, wc) => this.showDownloadNotice(item, wc),
    startedByPage: (page) => {
      const tab = this.tabByWc.get(page)
      return !!tab && !tab.userActivated
    },
    changed: () => this.emitSoon(),
    progressed: () => this.emitSlowly(),
    finished: (path, unasked) => this.reviewDownloadedBend(path, unasked),
    onDownloadStarted: (wc) => this.discardBlankDownloadTab(wc),
    windowFor: (wc) => BrowserWindow.fromWebContents(wc) ?? this.cur?.main.win
  })
  extensionList: Record<ID, ExtensionInfo[]> = {}
  private emitTimer: NodeJS.Timeout | undefined
  private slowEmitTimer: NodeJS.Timeout | undefined
  private housekeepingTimer: ReturnType<typeof setInterval> | undefined
  private deferredStart: ReturnType<typeof setImmediate> | undefined
  private adblockLoaded = false
  readonly littles = new Set<LittleWindow>()

  /** Read this, not `littles`: Electron marks a closing window destroyed before 'closed' takes it off the list. */
  openLittles(): LittleWindow[] {
    return [...this.littles].filter((little) => !little.win.isDestroyed())
  }
  tour: TourProgress | undefined
  defaultBrowser: DefaultBrowserState = defaultBrowserState()
  private defaultBrowserCheckedAt = Date.now()
  lastImport: ImportSummary | undefined
  sidebarArrivesUntil = 0
  readonly imports = new ImportScan(() => this.emitSoon())
  private legacyWindowFile: string | undefined
  private lastBackfillProfileId: ID | undefined
  private bookmarkBackfillTimer: ReturnType<typeof setTimeout> | undefined
  private static readonly all = new Set<Browser>()

  /** Pass `main` for an incognito window: state and history in memory, no extensions, all gone when it closes. */
  constructor(main?: Browser) {
    this.main = main
    const baseRunnerHooks = {
      onLog: (run: CliRunInfo, line: string) => this.work.onCliLog(run, line),
      onStatus: (run: CliRunInfo) => this.onCliEvent('status', run),
      onCleanup: (run: CliRunInfo) => this.onCliEvent('cleanup', run)
    }
    this.t3Bridge = main
      ? undefined
      : new T3Bridge({
          hooks: {
            ...baseRunnerHooks,
            onThreadBound: (canvasId, threadId) => this.work.onT3ThreadBound(canvasId, threadId)
          }
        })
    this.work = new WorkService(
      (profileId) => (this.incognito ? undefined : this.profiles.dir(profileId)),
      (profileId, canvasId) => {
        this.workCanvasCache.clear()
        this.workPages.notifyChanged(profileId, canvasId)
        this.emitSoon()
      },
      this.t3Bridge
    )
    this.extensions = new Extensions(this)
    this.profiles = new Profiles((runtime) => this.onProfileCreated(runtime), !!main, () => this.syncPrompts())
    if (main) {
      this.store = new Store(undefined, incognitoState(main.state.settings))
      this.adblock = main.adblock
      this.updater = main.updater
      this.historySync = undefined
      this.agent = undefined
      this.cliRunner = undefined
      this.apiRunner = undefined
      this.clusterActivity = undefined
      return
    }
    const userData = app.getPath('userData')
    const store = new Store(join(userData, 'state.json'))
    this.store = store
    this.legacyWindowFile = join(userData, 'window.json')
    // engine.bin was built from Ghostery's stale copies of the lists.
    void rm(join(userData, 'adblock', 'engine.bin'), { force: true })
    this.adblock = new AdBlock(join(userData, 'adblock', 'lists.bin'), () => this.emitSlowly())
    this.updater = new Updater(this)
    this.historySync = new HistorySync({
      get profileList() {
        return store.state.profiles
      },
      history: (id) => this.profiles.history(id),
      settings: this.store.state.settings,
      get state() {
        return store.state
      },
      mac: process.platform === 'darwin',
      applySidebar: (map, links) => {
        this.spaces.takeSynced(map, links)
        this.bends.takeSynced(map, links)
      },
      bends: () => this.bends.all(),
      saveState: () => this.store.save(),
      emitSoon: () => this.emitSoon(),
      window: () => (this.window?.win.isDestroyed() === false ? this.window.win : undefined),
      openSignIn: (url) => {
        this.ensureWindow()
        this.setOverlay({ kind: 'none' }, false)
        const tab = this.tabs.newTab(url)
        this.focusWindow()
        return () => {
          if (!this.cur?.open) return
          void this.tabs.close(tab.id)
          if (this.cur?.open) this.setOverlay({ kind: 'settings', section: 'sync' })
        }
      }
    })
    this.adblock.sync(this.state.settings)
    nativeTheme.themeSource = this.store.state.settings.theme
    this.ownBends = new Bends(this)
    this.agent = new Agent(this)
    this.cliRunner = new CliRunner(userData, baseRunnerHooks)
    this.apiRunner = new ApiRunner(
      userData,
      { ...baseRunnerHooks, onOutput: (run, output) => this.work.onApiOutput(run, output) },
      { storage: credentialStorage() }
    )
    this.work.setApiRunner(this.apiRunner)
    this.clusterActivity = new ClusterActivityReader(undefined, () => [
      ...(this.cliRunner?.listActiveRuns() ?? []),
      ...(this.apiRunner?.listActiveRuns() ?? []),
      ...(this.t3Bridge?.listActiveRuns() ?? [])
    ])
    this.work.setCliHost({
      startRun: (input) => this.cliRunner!.start(input),
      stopRun: (canvasIdOrRunId) => this.cliRunner!.stop(canvasIdOrRunId),
      activeRunForCanvas: (canvasId) => this.cliRunner!.activeRunForCanvas(canvasId),
      getRun: (canvasId) => this.cliRunner!.getRun(canvasId),
      clearCanvas: (canvasId) => this.cliRunner!.clearCanvas(canvasId),
      listActiveRuns: () => this.cliRunner!.listActiveRuns(),
      getPreset: (presetId) => this.cliRunner!.loadPresets().presets.find((p) => p.id === presetId),
      getMcpAuth: async (enableIfOff = true) => {
        if (!enableIfOff && !this.state.settings.agentControl && !this.agent?.connect().listening) {
          throw new Error('YARC Work MCP is off')
        }
        const autoEnabled = enableIfOff && !!this.agent && !this.state.settings.agentControl
        if (autoEnabled) {
          this.state.settings.agentControl = true
          try {
            await this.agent!.sync()
          } catch (err) {
            this.state.settings.agentControl = false
            throw err
          }
        } else if (this.agent && !this.agent.connect().listening) {
          await this.agent.sync()
        }
        const status = this.agent?.connect()
        if (!status?.listening) {
          if (autoEnabled) this.state.settings.agentControl = false
          throw new Error(status?.error || `MCP server failed to listen on port ${this.state.settings.agentPort}`)
        }
        if (autoEnabled) this.changed()
        const mcpUrl = status.address
        const mcpToken = readOrCreateToken(join(userData, 'agent-token'))
        return { mcpUrl, mcpToken }
      },
      resolveAttachedTabs: (spaceId, tabIds) => {
        const space = this.store.space(spaceId)
        if (!space) return []
        const byId = new Map(spaceItems(this.state, space).map((item) => [item.id, item]))
        const attached: { id: ID; title: string; url: string }[] = []
        for (const id of tabIds) {
          const item = byId.get(id)
          if (!item) continue
          const live = this.live.get(id)
          const title = live && !live.destroyed ? live.wc.getTitle() || item.title : item.title
          const url = live && !live.destroyed ? live.wc.getURL() || item.url : item.url
          attached.push({ id: item.id, title, url })
        }
        return attached
      },
      closeSpaceWorkers: (spaceId) => {
        this.workPool.closeSpace(spaceId)
      }
    })
  }

  get bends(): Bends {
    return (this.main ?? this).ownBends!
  }

  get incognito(): boolean {
    return !!this.main
  }

  get window(): MainWindow {
    return this.cur?.main
  }

  openIncognito(url?: string): Browser {
    const main = this.main ?? this
    main.tourEvent('newIncognitoWindow')
    const incognito = new Browser(main)
    incognito.start()
    if (url) incognito.tabs.newTab(url)
    else incognito.window.win.once('show', () => incognito.runCommand('newTab'))
    return incognito
  }

  get state() {
    return this.store.state
  }

  get space(): Space {
    return this.store.activeSpace
  }

  /** Call before start(), so pages load with last run's session cookies. Waits a second at most for the active profile. */
  async restoreSessions(): Promise<void> {
    const activeId = this.space?.profileId
    if (!activeId) return
    const others = this.state.profiles.map((profile) => profile.id).filter((id) => id !== activeId)
    await Promise.race([this.profiles.restoreSessionCookies([activeId]), sleep(1000, undefined, { ref: false })])
    if (others.length) void this.profiles.restoreSessionCookies(others)
  }

  private loadAdblockIfEnabled(): void {
    if (this.incognito || this.adblockLoaded || !this.state.settings.adblock) return
    this.adblockLoaded = true
    void this.adblock.load()
  }

  private refreshDefaultBrowser(force = false): void {
    const now = Date.now()
    if (!force && now - this.defaultBrowserCheckedAt < DEFAULT_BROWSER_TTL_MS) return
    this.defaultBrowserCheckedAt = now
    this.defaultBrowser = defaultBrowserState()
  }

  start(): void {
    Browser.all.add(this)
    if (Browser.all.size === 1) {
      registerIpc(Browser.all)
      setSwipeStage({
        historyAction: (page, step) => {
          for (const browser of Browser.all) {
            const action = browser.swipeHistoryAction(page, step)
            if (action) return action
          }
          return undefined
        },
        show: (page, step, offset, progress) => [...Browser.all].some((browser) => browser.swipe.show(page, step, offset, progress)),
        hide: (page, opts) => {
          for (const browser of Browser.all) if (browser.swipe.hide(page, opts)) return true
          return false
        }
      })
      setLogContext(() => [...Browser.all].map((browser) => browser.describeWindows()).join('; '))
      setFallbackZoom((page, url) => {
        for (const browser of Browser.all) {
          const tab = browser.findTabByWc(page)
          if (tab) return browser.savedSiteZoom(tab.profileId, url)
        }
        return undefined
      })
      onWheelZoom((wc, dir, prevented) => {
        for (const browser of Browser.all) {
          const tab = browser.findTabByWc(wc)
          if (tab) {
            browser.resolveWheelZoom(tab, dir, prevented)
            return
          }
          for (const little of browser.openLittles()) {
            if (little.resolveWheelZoomIfWc(wc, dir, prevented)) return
          }
        }
      })
      onMouseNav((wc, dir, fromUrl, occurredAt) => {
        for (const browser of Browser.all) {
          const tab = browser.findTabByWc(wc)
          if (tab) {
            const win = browser.winOf(tab)
            if (!win?.open || !browser.canReceiveHistory(win, tab)) return
            if (!win.navDedupe.accept({ source: 'mouse-nav', dir, fromUrl, occurredAt, currentUrl: wc.getURL() })) return
            browser.inWin(win, () => browser.stepHistory(tab, dir))
            return
          }
          for (const little of browser.openLittles()) {
            if (little.navigateIfWc(wc, dir, fromUrl, occurredAt)) return
          }
        }
      })
      onPageKey((wc, key, prevented) => {
        for (const browser of Browser.all) {
          const tab = browser.findTabByWc(wc)
          if (tab) {
            browser.resolvePendingPageKey(wc, key, prevented)
            return
          }
          for (const little of browser.openLittles()) {
            if (little.handlePageKeyIfWc(wc, key, prevented)) return
          }
        }
      })
    }
    this.store.beforeWrite = () => this.captureCurrent()
    const saved = this.state.windows
    if (!saved.length) saved.push({ ...viewFromState(this.state, newId()), ...this.legacyBounds() })
    const lastFocused = saved[saved.length - 1]
    saved.forEach((view) => this.openWindow(view, view !== lastFocused))
    if (this.incognito) return
    this.whatsNew.showStartupScreen()
    this.housekeepingTimer = setInterval(() => {
      this.tabs.autoArchive()
      this.tabs.unloadHiddenTabs()
      this.closeIdleLittles()
    }, HOUSEKEEPING_EVERY)
    this.housekeepingTimer.unref?.()
    this.scheduleBookmarkBackfill(this.space.profileId)
    this.deferredStart = setImmediate(() => {
      this.deferredStart = undefined
      if (this.quitting) return
      this.loadAdblockIfEnabled()
      this.tabs.autoArchive()
      this.liveFolders.start()
      this.updater.sync()
      this.historySync?.start()
      void this.agent?.sync()
      this.t3Bridge?.startWatching((catalog) => {
        this.workPages.broadcastT3Catalog(catalog)
        this.canvases.broadcastT3Catalog(catalog)
      })
      this.clusterActivity?.start((snap) => {
        this.latestClusterActivity = snap
        this.workPages.broadcastClusterActivity(snap)
        this.emitSoon()
      })
    })
  }

  private scheduleBookmarkBackfill(profileId: ID): void {
    if (this.quitting || this.incognito || !profileId) return
    this.lastBackfillProfileId = profileId
    clearTimeout(this.bookmarkBackfillTimer)
    this.bookmarkBackfillTimer = setTimeout(() => {
      this.bookmarkBackfillTimer = undefined
      if (this.quitting || this.incognito) return
      if (this.bookmarks.hasMissingFavicons(profileId)) {
        void this.bookmarks.backfillFavicons(profileId)
      }
    }, 1500)
    this.bookmarkBackfillTimer.unref?.()
  }

  tourEvent(event: TourEvent): void {
    const progress = this.tour
    if (!progress) return
    const next = afterEvent(progress, event)
    if (next !== progress) this.practice.show(next)
  }

  pageInFront(): boolean {
    const mode = this.window.overlayMode
    return mode.kind === 'none' || mode.kind === 'notice' || mode.kind === 'tour'
  }

  panelInFront(): boolean {
    return !this.pageInFront() && this.window.overlayMode.kind !== 'sidebar'
  }

  private unopenedOrNewView(): WindowView {
    const unopened = this.state.windows.find((view) => !this.wins.some((window) => window.view === view))
    if (unopened) return unopened
    const view = viewFromState(this.state, newId())
    this.state.windows.push(view)
    return view
  }

  openWindow(view = this.unopenedOrNewView(), background = false): WindowSession {
    const window = new WindowSession(new MainWindow(view.bounds, background), view)
    window.compactActive = isViewCompact(view, this.state.settings)
    this.wins.push(window)
    logInfo(`${this.incognito ? 'incognito ' : ''}window ${short(view.id)} opened`)
    this.use(window)
    const win = window.main.win
    if (view.maximized) win.maximize()
    this.syncTrafficLights()
    const onInput = (event: Event, input: Input): void => {
      if (!window.open) return
      this.use(window)
      this.handleInput(event, input)
    }
    for (const wc of [win.webContents, window.main.overlay.webContents]) wc.on('before-input-event', onInput)
    window.main.agentBar = new AgentBarView(
      win,
      (op) => {
        if (!window.open) return
        this.use(window)
        ;(this.main ?? this).agent?.barOp(op, this)
      },
      () => {
        if (!window.open) return
        this.inWin(window, () => this.focusWhatIsShown())
      }
    )
    window.main.downloadToast = new DownloadToastView(win, (op) => {
      if (!window.open) return
      this.use(window)
      this.handleDownloadToastOp(window, op)
    })
    window.main.externalPrompt = new ExternalPromptView(
      win,
      () =>
        this.inWin(window, () => {
          if (this.panelInFront()) this.window.overlay.webContents.focus()
          else this.focusWhatIsShown()
        }),
      () => window.main.downloadToast?.raise()
    )
    registerExternalPromptHost(win, window.main.externalPrompt)
    const updatePromptAppearance = () => {
      if (window.open) this.syncChromeTheme(window)
    }
    nativeTheme.on('updated', updatePromptAppearance)
    win.once('closed', () => nativeTheme.off('updated', updatePromptAppearance))
    window.main.prompt = new PromptView(
      win,
      (id, answer) => {
        if (!window.open) return
        this.use(window)
        this.answerPrompt(id, answer)
      },
      onInput
    )
    win.on('focus', () => {
      window.focused = true
      this.use(window)
      const kind = window.main.overlayMode.kind
      this.refreshDefaultBrowser(kind === 'onboarding' || kind === 'settings')
      this.saveAsLastFocused(window)
      if (this.wins.length > 1) this.layout()
      else this.emitSoon()
    })
    // The reveal hides when the pointer leaves it, but a pointer over another app sends this window no moves.
    win.on('blur', () =>
      this.inWin(window, () => {
        window.focused = false
        for (const pane of window.layout.views) {
          const tab = !pane.elsewhere ? this.live.get(pane.id) : undefined
          if (tab && !tab.destroyed) abortSwipe(tab.wc)
        }
        if (window.extensionPopupCount > 0) return
        this.hideReveals(window, {
          sidebar: window.sidebarReveal && !window.tabDrag && window.main.overlayMode.kind === 'sidebar' && !window.sidebarMenuOpen,
          top: window.topToolbarRevealed && !window.topToolbarMenuOpen && !TOP_TOOLBAR_PINNING_OVERLAYS.has(window.main.overlayMode.kind)
        })
        this.emitSoon()
      })
    )
    win.on('resize', () => {
      window.windowSize = window.main.size()
      this.inWin(window, () => this.closeTransientPopovers(window))
      if (!window.resizeLayoutTimer) {
        window.resizeLayoutTimer = setTimeout(() => {
          window.resizeLayoutTimer = undefined
          if (window.open) this.inWin(window, () => this.layout())
        }, RESIZE_LAYOUT_MS)
      }
      this.scheduleSaveBounds(window)
    })
    win.on('move', () => {
      if (!window.main.isDraggingWindow()) this.scheduleSaveBounds(window)
    })
    const nativeHistory = (dir: SwipeStep, source: 'native-swipe' | 'app-command') =>
      this.inWin(window, () => {
        const tab = this.activeTab()
        if (!tab || !this.canReceiveHistory(window, tab)) return
        if (window.navDedupe.accept({ source, dir, currentUrl: tab.wc.getURL() })) this.stepHistory(tab, dir)
      })
    win.on('swipe', (_event, direction) => {
      if (direction === 'left') nativeHistory('back', 'native-swipe')
      if (direction === 'right') nativeHistory('forward', 'native-swipe')
    })
    win.on('app-command', (_event, command) => {
      if (command === 'browser-backward' || command === 'browser-forward') {
        nativeHistory(command === 'browser-backward' ? 'back' : 'forward', 'app-command')
      } else if (command === 'browser-refresh') {
        this.inWin(window, () => this.runCommand('reload'))
      } else if (command === 'browser-stop') {
        this.inWin(window, () => this.runCommand('stop'))
      }
    })
    for (const eventName of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) {
      win.on(eventName as 'maximize', () =>
        this.inWin(window, () => {
          if (eventName === 'enter-full-screen') window.fullscreen = true
          if (eventName === 'leave-full-screen') {
            window.fullscreen = false
            if (window.fullscreenTab) {
              window.fullscreenTab = undefined
              window.fullscreenWasWindowFullscreen = false
              if (window.main.overlayMode.kind === 'notice') this.setOverlay({ kind: 'none' }, false)
              this.syncPointerWatch(window)
            }
          }
          clearTimeout(window.resizeLayoutTimer)
          window.resizeLayoutTimer = undefined
          window.windowSize = window.main.size()
          this.closeTransientPopovers(window)
          this.layout()
          this.emit()
          this.saveBounds(window)
        })
      )
    }
    win.on('minimize', () =>
      this.inWin(window, () => {
        this.closeTransientPopovers(window, true)
        this.emit()
      })
    )
    win.on('restore', () =>
      this.inWin(window, () => {
        window.windowSize = window.main.size()
        this.layout()
        this.emit()
      })
    )
    // Detach the pages before the window goes, so they stay alive for the other windows.
    win.on('close', () => {
      clearTimeout(window.resizeLayoutTimer)
      window.resizeLayoutTimer = undefined
      this.flushSaveBounds(window)
      window.main.show([])
      window.main.setTop(undefined)
    })
    win.on('closed', () => this.onWindowClosed(window))
    win.webContents.once('did-finish-load', () => this.emit())
    // A page taking the keyboard doesn't blur the sidebar's focused element (a rename field), so tell it.
    for (const wc of [win.webContents, window.main.overlay.webContents]) wc.on('blur', () => !wc.isDestroyed() && wc.send(IPC.blur))
    window.main.overlay.webContents.on('blur', () => {
      if (!window.open) return
      const mode = window.main.overlayMode
      if (mode.kind !== 'command' && mode.kind !== 'switcher') return
      // Windows blurs the overlay whenever a page finishes loading: hand the keyboard back; only leaving the window closes these panels.
      setTimeout(() => {
        if (!window.open || window.main.overlayMode !== mode || window.main.externalPrompt?.visible) return
        if (win.isFocused()) window.main.overlay.webContents.focus()
        else this.inWin(window, () => this.setOverlay({ kind: 'none' }, false))
      }, 50)
    })
    win.webContents.on('before-mouse-event', (_event, mouse) => {
      const kind = window.main.overlayMode.kind
      if (mouse.type === 'mouseDown' && (kind === 'command' || kind === 'switcher')) this.inWin(window, () => this.setOverlay({ kind: 'none' }, false))
    })
    const active = this.space.activeItemId
    if (active && this.hasItem(active)) this.activate(active, !background)
    else this.layout()
    this.wireSystemContextMenu(window)
    this.syncPointerWatch(window)
    return window
  }

  openNewWindow(url?: string): void {
    if (this.main) return this.main.openNewWindow(url)
    this.useFocused()
    const from = this.cur?.open ? this.cur.main.win.getNormalBounds() : undefined
    const bounds = from ? cascade(from, screen.getDisplayMatching(from).workArea) : undefined
    const view = newView(newId(), this.state.activeSpaceId, bounds)
    this.state.windows.push(view)
    const window = this.openWindow(view)
    if (url) {
      this.inWin(window, () => {
        this.tabs.newTab(url)
      })
    } else {
      // Showing moves the focus, which would close a command bar opened before.
      window.main.win.once('show', () => this.inWin(window, () => this.runCommand('newTab')))
    }
    this.store.save()
  }

  private onWindowClosed(window: WindowSession): void {
    unregisterExternalPromptHost(window.main.win)
    this.wins = this.wins.filter((other) => other !== window)
    logInfo(`${this.incognito ? 'incognito ' : ''}window ${short(window.view.id)} closed, ${this.wins.length} left`)
    clearTimeout(window.sidebarRevealHide)
    clearTimeout(window.topToolbarRevealHide)
    clearTimeout(window.resizeLayoutTimer)
    clearTimeout(window.saveBoundsTimer)
    window.resizeLayoutTimer = window.saveBoundsTimer = undefined
    if (this.colorPreview?.window === window) this.colorPreview = undefined
    window.peek?.destroy()
    window.peek = undefined
    if (this.wins.length) {
      if (!this.quitting) this.state.windows = this.state.windows.filter((view) => view !== window.view)
      if (this.cur === window) this.use(this.wins.findLast((w) => w.open) ?? this.wins[this.wins.length - 1])
      for (const other of this.wins) if (this.waitsForPage(other)) this.inWin(other, () => this.layout())
      this.syncMirrors()
      this.media.sync(this.tabsInSight())
      this.store.save()
      return this.emitSoon()
    }
    this.media.reset()
    this.cliRunner?.stopAll()
    this.apiRunner?.stopAll()
    this.t3Bridge?.stopAll()
    for (const tab of this.live.values()) {
      this.tabByWc.delete(tab.wc)
      tab.destroy()
    }
    this.live.clear()
    if (this.incognito) this.dispose()
  }

  private hasWorkCanvasInSpace = (space: Space, id: ID): boolean =>
    this.work.getCanvasMeta(space.profileId, id)?.spaceId === space.id

  /** Makes `window` current: the state's per-window fields become its own (window-state.ts). */
  private use(window: WindowSession): void {
    if (window === this.cur) return
    if (!window.open && this.wins.length) logProblem(`window ${short(window.view.id)} made current after it closed`)
    if (this.cur) captureView(this.state, this.cur.view, this.cur.compactActive)
    this.cur = window
    applyView(this.state, window.view, this.hasWorkCanvasInSpace)
    window.compactActive = isViewCompact(window.view, this.state.settings)
  }

  inWin(window: WindowSession, run: () => void): void {
    if (!window.open) return
    const previous = this.cur
    this.use(window)
    try {
      run()
    } finally {
      if (previous && previous !== window && previous.open) this.use(previous)
    }
  }

  useFocused(): void {
    const focused = BrowserWindow.getFocusedWindow()
    const window = this.wins.find((candidate) => candidate.main.win === focused)
    if (window) this.use(window)
  }

  captureCurrent(): void {
    if (!this.cur) return
    const curViewLost = this.wins.length > 0 && (!this.cur.open || !this.state.windows.includes(this.cur.view))
    if (curViewLost && this.reportedLost !== this.cur) logProblem(`saving while the current window ${short(this.cur.view.id)} is closed or not saved`)
    this.reportedLost = curViewLost ? this.cur : undefined
    captureView(this.state, this.cur.view, this.cur.compactActive)
  }

  private describeWindows(): string {
    const cur = this.cur
    const flags = cur ? `${cur.open ? '' : ' (closed)'}${this.state.windows.includes(cur.view) ? '' : ' (not saved)'}` : ''
    const ids = (list: { id: ID }[]) => list.map((view) => short(view.id)).join(', ')
    return `${this.incognito ? 'incognito' : 'main'}: current ${cur ? short(cur.view.id) + flags : 'none'}, open [${ids(this.wins.map((window) => window.view))}], saved [${ids(this.state.windows)}]`
  }

  private saveAsLastFocused(window: WindowSession): void {
    const list = this.state.windows
    const index = list.indexOf(window.view)
    if (index < 0 || index === list.length - 1) return
    list.splice(index, 1)
    list.push(window.view)
    this.store.save()
  }

  docksDevtools(tab: LiveTab): boolean {
    return this.wins.some((window) => window.open && window.main.isShown(tab.view))
  }

  inspect(tab: LiveTab, x: number, y: number): void {
    if (tab.destroyed) return
    if (!this.docksDevtools(tab)) return tab.wc.inspectElement(x, y)
    this.use(this.winOf(tab))
    if (this.space.activeItemId !== tab.itemId) this.activate(tab.itemId)
    void this.devtools.inspect(tab, x, y)
  }

  private winOf(tab: LiveTab): WindowSession {
    return this.wins.find((window) => window.peek?.tab === tab || (window.open && window.main.isShown(tab.view))) ?? this.cur
  }

  private closeTransientPopovers(window: WindowSession, includeFloatingSidebar = false): void {
    const kind = window.main.overlayMode.kind
    const isTransient =
      kind === 'extensions' ||
      kind === 'adblock' ||
      kind === 'bends' ||
      kind === 'bookmarks-popover' ||
      kind === 'bookmark-editor' ||
      (includeFloatingSidebar && kind === 'sidebar' && !window.tabDrag)
    if (isTransient) this.setOverlay({ kind: 'none' }, false)
    if (includeFloatingSidebar) this.setTopToolbarRevealed(false)
  }

  sidebarOrigin(win: BaseWindow): Point | undefined {
    const window = this.wins.find((open) => open.main.win === win)
    if (!window) return undefined
    if (window.main.overlayMode.kind === 'sidebar' && window.sidebarReveal) return window.main.sidebarOrigin()
    if (this.state.settings.topToolbar) return { x: 0, y: 0 }
    const sidebarVisible = window === this.cur ? this.state.settings.sidebarVisible : window.view.sidebarVisible
    return sidebarVisible ? { x: 0, y: 0 } : window.main.sidebarOrigin()
  }

  setExtensionPopupOpen(win: BaseWindow, open: boolean): void {
    const window = this.wins.find((candidate) => candidate.main.win === win)
    if (!window) return
    window.extensionPopupCount = Math.max(0, window.extensionPopupCount + (open ? 1 : -1))
  }

  isMainWindow(win: BaseWindow): boolean {
    return this.wins.some((window) => window.main.win === win)
  }

  private teardownSubsystems(): void {
    clearImmediate(this.deferredStart)
    this.deferredStart = undefined
    clearInterval(this.housekeepingTimer)
    this.housekeepingTimer = undefined
    clearTimeout(this.emitTimer)
    clearTimeout(this.slowEmitTimer)
    this.emitTimer = this.slowEmitTimer = undefined
    clearTimeout(this.bookmarkBackfillTimer)
    this.bookmarkBackfillTimer = undefined
    this.liveFolders.stop()
    this.mirror.watch(new Set())
    this.workCanvasCache.clear()
    this.workPages.destroyAll()
    if (this.downloadsView && !this.downloadsView.webContents.isDestroyed()) this.downloadsView.webContents.close()
    this.downloadsView = undefined
    this.downloadsReady = false
    this.workPool.closeAll()
    this.work.closeAll()
    this.ownBends?.dispose()
  }

  private dispose(): void {
    Browser.all.delete(this)
    for (const little of this.openLittles()) little.discard()
    this.teardownSubsystems()
    for (const runtime of this.profiles.all()) void runtime.session.clearData()
    this.profiles.closeAll()
  }

  private saveBounds(window: WindowSession): void {
    clearTimeout(window.saveBoundsTimer)
    window.saveBoundsTimer = undefined
    const win = window.main.win
    if (win.isDestroyed() || win.isFullScreen()) return
    window.view.bounds = win.getNormalBounds()
    window.view.maximized = win.isMaximized()
    this.store.save()
  }

  private scheduleSaveBounds(window: WindowSession): void {
    clearTimeout(window.saveBoundsTimer)
    window.saveBoundsTimer = setTimeout(() => {
      window.saveBoundsTimer = undefined
      this.saveBounds(window)
    }, SAVE_BOUNDS_DEBOUNCE_MS)
  }

  private flushSaveBounds(window: WindowSession): void {
    if (!window.saveBoundsTimer) return
    this.saveBounds(window)
  }

  private legacyBounds(): Pick<WindowView, 'bounds' | 'maximized'> {
    try {
      if (!this.legacyWindowFile || !existsSync(this.legacyWindowFile)) return {}
      const { maximized, ...bounds } = JSON.parse(readFileSync(this.legacyWindowFile, 'utf8')) as Rect & { maximized?: boolean }
      return { bounds, maximized }
    } catch {
      return {}
    }
  }

  readonly sharePicker = new SharePicker((mode, page) => {
    const tab = page && this.tabByWc.get(page)
    if (tab) this.use(this.winOf(tab))
    this.setOverlay(mode)
  })

  private onProfileCreated(runtime: ProfileRuntime): void {
    this.downloads.watch(runtime.session, runtime.id)
    this.sharePicker.answerFor(runtime.session)
    this.adblock.attach(runtime.session)
    if (!this.incognito) void this.extensions.setup(runtime)
  }

  snapshot(window: WindowSession = this.cur, mode = window.main.overlayMode): AppState {
    return this.withPanelData(window, this.snapshotWith(window, this.liveInfo(), mode), mode)
  }

  private withPanelData(window: WindowSession, snap: AppState, mode: OverlayMode): AppState {
    const bends = this.bendsPanel(window, mode)
    if (bends) snap = { ...snap, bends }
    if (mode.kind === 'library') return { ...snap, archive: this.state.archive }
    if (mode.kind === 'settings') return { ...snap, agentConnect: this.agent?.connect(), sitePermissions: Object.fromEntries(this.state.profiles.map((profile) => [profile.id, this.profiles.decisions(profile.id).list()])) }
    if (mode.kind === 'adblock') {
      const tab = this.live.get(mode.itemId)
      return { ...snap, blockedHosts: tab && !tab.destroyed ? this.adblock.blockedHosts(tab.wc) : [] }
    }
    if (mode.kind === 'onboarding') return { ...snap, importChoices: this.imports.rows(), lastImport: this.lastImport, defaultBrowser: this.defaultBrowser }
    return snap
  }

  private sidebarEntrance(window: WindowSession, mode: OverlayMode = window.main.overlayMode): AppState['sidebarEntrance'] {
    if (mode.kind === 'onboarding') return 'waiting'
    return Date.now() < this.sidebarArrivesUntil ? 'arriving' : undefined
  }

  private seaShows(window: WindowSession, mode: OverlayMode = window.main.overlayMode): boolean {
    const startSurface = window.layout.views.length === 0
    return startSurface || mode.kind === 'onboarding'
  }

  private bendsPanel(window: WindowSession, mode: OverlayMode): BendsPanel | undefined {
    if (!BEND_SCREENS.includes(mode.kind)) return undefined
    let panel: BendsPanel | undefined
    this.inWin(window, () => (panel = this.bends.screens.panel(this, mode)))
    return panel
  }

  private liveInfo(): AppState['live'] {
    const live: AppState['live'] = {}
    for (const [id, tab] of this.live) {
      if (tab.destroyed) continue
      const info = tab.info()
      if (!info.canGoBack && tab.adoptedFrom) info.canGoBack = !!this.tabs.backOpener(tab)
      info.blocked = this.adblock.count(tab.wc)
      info.shielded = this.adblock.enabled && !this.adblock.isAllowed(info.url)
      Object.assign(info, this.bends.summaryOf(tab.wc))
      info.agent = this.agent?.actedOn(id)
      live[id] = info
    }
    return live
  }

  private workCanvasesFor(profileId: ID, spaceId: ID): ReturnType<WorkService['listCanvases']> {
    const key = `${profileId}:${spaceId}`
    let list = this.workCanvasCache.get(key)
    if (!list) this.workCanvasCache.set(key, (list = this.work.listCanvases(profileId, spaceId)))
    return list
  }

  private baseStateOf(window: WindowSession) {
    return this.withColorPreview(
      window,
      window === this.cur ? this.state : stateForView(this.state, window.view, this.hasWorkCanvasInSpace)
    )
  }

  private syncChromeTheme(window: WindowSession, baseState = this.baseStateOf(window)) {
    const { resolved } = this.effectiveTheme(window, baseState)
    let backdropChanged = false
    if (window.appliedAppearance !== resolved.appearance || window.requestedBackdrop !== resolved.backdrop) {
      window.appliedAppearance = resolved.appearance
      window.requestedBackdrop = resolved.backdrop
      window.main.setAppearance(resolved.appearance)
      const applied = window.main.applyBackdrop(resolved.backdrop)
      backdropChanged = applied !== window.appliedBackdrop
      window.appliedBackdrop = applied
    }
    resolved.backdrop = window.appliedBackdrop
    return { resolved, backdropChanged }
  }

  private snapshotWith(
    window: WindowSession,
    live: AppState['live'],
    mode: OverlayMode = window.main.overlayMode,
    baseState = this.baseStateOf(window),
    resolvedChromeTheme?: ReturnType<typeof resolveSpaceChromeTheme>
  ): AppState {
    const win = window.main.win
    const open = !win.isDestroyed()
    const activeSpace = baseState.spaces.find((s) => s.id === baseState.activeSpaceId) ?? this.space
    const compactActive = window === this.cur ? window.compactActive : isViewCompact(window.view, baseState.settings)
    const topAutoHidden = !window.fullscreenTab && isTopToolbarAutoHidden(baseState.settings, compactActive)
    if (!resolvedChromeTheme) {
      resolvedChromeTheme = this.effectiveTheme(window, baseState).resolved
      resolvedChromeTheme.backdrop = window.appliedBackdrop
    }
    return {
      ...baseState,
      resolvedChromeTheme,
      live,
      downloads: this.downloads.items,
      extensions: this.extensionList,
      incognito: this.incognito,
      platform: process.platform,
      maximized: open && win.isMaximized(),
      fullscreen: open && win.isFullScreen(),
      sidebarReveal: window.sidebarReveal,
      topToolbarRevealed: topAutoHidden ? window.topToolbarRevealed : undefined,
      tabDrag: window.tabDrag,
      newTabOpen: mode.kind === 'command' && (mode.target ?? 'tab') === 'tab',
      seaMoving: open && win.isFocused() && !win.isMinimized() && this.seaShows(window, mode),
      sidebarEntrance: this.sidebarEntrance(window, mode),
      tour: this.tour,
      peek: window.peek && !window.peek.tab.destroyed ? window.peek.tab.info() : undefined,
      layout: window.layout,
      update: this.updater.status,
      whatsNew: this.whatsNew.whatsNewPill(),
      archive: [],
      sitePermissions: {},
      blockedHosts: [],
      adblockOn: this.adblock.enabled,
      media: this.media.snapshot(),
      historySync: (this.main ?? this).historySync?.status ?? { state: 'off', drives: [], icloud: false },
      agentClients: this.agent?.clients() ?? [],
      agentPaused: !!this.agent?.paused,
      agentBarVisible: !!(this.main ?? this).agent?.barState(),
      workCanvases: this.workCanvasesFor(activeSpace.profileId, activeSpace.id),
      runningWorkCanvasIds: this.incognito ? [] : (this.main ?? this).work.listRunningCanvasIds(),
      clusterActivity: this.incognito ? undefined : (this.main ?? this).latestClusterActivity,
      themePacks: this.incognito ? [] : (this.main ?? this).themePacks.listSummaries()
    }
  }

  private previewAppliesTo(window: WindowSession, state: { activeSpaceId: ID }): boolean {
    const preview = this.colorPreview
    if (!preview) return false
    return preview.spaceId ? preview.spaceId === state.activeSpaceId : preview.window === window
  }

  private effectiveTheme(window: WindowSession, baseState = this.baseStateOf(window)) {
    const activeSpace = baseState.spaces.find((s) => s.id === baseState.activeSpaceId) ?? this.space
    const chromeStyle = baseState.settings.chromeStyle ?? 'charcoal'
    const effectiveDark =
      baseState.settings.theme === 'dark' ? true : baseState.settings.theme === 'light' ? false : nativeTheme.shouldUseDarkColors
    const resolved = resolveSpaceChromeTheme(activeSpace, chromeStyle, effectiveDark)
    return { activeSpace, chromeStyle, resolved }
  }

  private withColorPreview<T extends { activeSpaceId: ID; spaces: Space[]; settings: AppState['settings'] }>(window: WindowSession, state: T): T {
    const preview = this.colorPreview
    const id = preview && (preview.spaceId ?? (preview.window === window ? state.activeSpaceId : undefined))
    if (!preview || !id) return state
    const settings =
      preview.chromeStyle !== undefined && this.previewAppliesTo(window, state)
        ? { ...state.settings, chromeStyle: preview.chromeStyle }
        : state.settings
    return {
      ...state,
      settings,
      spaces: state.spaces.map((space) =>
        space.id === id
          ? {
              ...space,
              color: preview.color,
              color2: preview.color2,
              chromeTheme: preview.chromeTheme === undefined ? space.chromeTheme : preview.chromeTheme === null ? undefined : preview.chromeTheme,
              seaPhase: preview.seaPhase === undefined ? space.seaPhase : preview.seaPhase || undefined,
              background: preview.background === undefined ? space.background : preview.background || undefined,
              appearance: preview.appearance === undefined ? space.appearance : preview.appearance || undefined
            }
          : space
      )
    }
  }

  emit(): void {
    clearTimeout(this.emitTimer)
    clearTimeout(this.slowEmitTimer)
    this.emitTimer = this.slowEmitTimer = undefined
    if (this.quitting) return
    const live = this.liveInfo()
    for (const window of this.wins) {
      if (!window.open) continue
      const baseState = this.baseStateOf(window)
      const { resolved } = this.syncChromeTheme(window, baseState)
      const mode = window.main.overlayMode
      const snap = this.snapshotWith(window, live, mode, baseState, resolved)
      window.main.ui.send(IPC.state, snap)
      window.main.externalPrompt?.sendState(snap)
      this.workPages.broadcastStateForWindow((view) => window.main.isShown(view), snap)
      this.canvases.broadcastStateForWindow((view) => window.main.isShown(view), snap)
      if (this.downloadsView && !this.downloadsView.webContents.isDestroyed() && this.downloadsReady && window.main.isShown(this.downloadsView)) {
        this.downloadsView.webContents.send(IPC.state, snap)
      }
      const { content } = window.layout
      window.main.agentBar?.show((this.main ?? this).agent?.barState(), content)
      window.main.downloadToast?.setLayout(content, resolved.appearance)
      const themeKey = `${snap.activeSpaceId}|${snap.settings.theme}|${snap.settings.chromeStyle ?? ''}|${resolved.appearance}|${resolved.backdrop}|${resolved.fallbackColor}|${resolved.gradientCss}|${resolved.grainOpacity}|${resolved.glassOpacity}|${resolved.lightness}|${resolved.contrast}|${resolved.cssVars['--sg-c0']}|${resolved.cssVars['--sg-c2']}`
      if (mode.kind !== 'none') {
        window.lastOverlayThemeKey = themeKey
        window.main.sendToOverlay(IPC.state, this.withPanelData(window, snap, mode))
      } else if (window.lastOverlayThemeKey !== themeKey) {
        window.lastOverlayThemeKey = themeKey
        window.main.sendToOverlay(IPC.state, snap)
      }
    }
    for (const little of this.openLittles()) little.syncExternalPromptAppearance()
    this.practice.tell()
  }

  emitSoon(): void {
    this.emitTimer ??= setTimeout(() => this.emit(), 30)
  }

  private emitSlowly(): void {
    this.slowEmitTimer ??= setTimeout(() => this.emit(), 1000)
  }

  emitAllSlowly(): void {
    for (const browser of Browser.all) browser.emitSlowly()
  }

  showsAny(kinds: OverlayMode['kind'][]): boolean {
    return [...Browser.all].some((browser) => browser.wins.some((window) => window.open && kinds.includes(window.main.overlayMode.kind)))
  }

  emitAll(): void {
    for (const browser of Browser.all) browser.emitSoon()
  }

  toast(text: string): void {
    const win = this.window?.win
    if (!win || win.isDestroyed()) return
    const mode = this.window.overlayMode
    // When an overlay covers the window (even with sidebar visible), send the toast to the overlay so it isn't hidden beneath.
    if (mode.kind !== 'none' && mode.kind !== 'notice') {
      if (mode.kind === 'sidebar') {
        if (this.cur.sidebarReveal || !!this.cur.tabDrag) return this.toasts.send(this.window.overlay.webContents, text)
        if (!this.state.settings.sidebarVisible || this.cur.fullscreenTab) return this.showNotice(text, TOAST_MS)
      } else {
        const frame = this.frame()
        const overlay = overlayRect(mode, frame, !!this.cur.tabDrag)
        if (overlay && overlay.height >= frame.content.height) return this.toasts.send(this.window.overlay.webContents, text)
      }
    }
    // The sidebar draws toasts under the page, which covers them while the sidebar is hidden or a page is fullscreen.
    if (!this.state.settings.sidebarVisible || this.cur.fullscreenTab) {
      if (mode.kind === 'none' || mode.kind === 'notice') return this.showNotice(text, TOAST_MS)
    }
    this.toasts.send(win.webContents, text)
  }

  private showDownloadNotice(item: DownloadToastItem, wc?: WebContents): void {
    const ownerWin = wc && !wc.isDestroyed() ? BrowserWindow.fromWebContents(wc) : undefined
    const target = (ownerWin ? this.wins.find((w) => w.open && w.main.win === ownerWin) : undefined) ?? (this.cur?.open ? this.cur : this.wins.find((w) => w.open))
    if (!target || target.main.win.isDestroyed()) return
    const appearance = this.syncChromeTheme(target, this.baseStateOf(target)).resolved.appearance
    target.main.downloadToast?.setLayout(target.layout.content, appearance)
    target.main.downloadToast?.upsert(item)
  }

  private handleDownloadToastOp(window: WindowSession, op: DownloadToastOp): void {
    if (op.kind === 'open') {
      if (!window.main.win.isDestroyed()) void this.downloads.open(op.id, op.reveal, window.main.win)
      return
    }
    if (op.kind === 'op') {
      this.downloads.op(op.id, op.op)
      return
    }
    if (op.kind === 'retry') {
      const ses = this.profiles.get(this.space.profileId).session
      this.downloads.retry(op.id, ses, this.activeTab()?.wc)
      return
    }
    if (op.kind === 'openDownloads') {
      this.setOverlay({ kind: 'none' }, false)
      this.tabs.openDownloads()
    }
  }

  private showNotice(text: string, closeAfterMs: number): void {
    const notice: OverlayMode = { kind: 'notice', text }
    this.setOverlay(notice, false)
    const window = this.cur
    setTimeout(() => {
      if (window.open && this.wins.includes(window)) this.inWin(window, () => this.window.overlayMode === notice && this.setOverlay({ kind: 'none' }, false))
    }, closeAfterMs)
  }

  changed(): void {
    this.store.save()
    this.emitSoon()
    this.historySync?.sidebarChanged()
  }

  setExtensionPin(profileId: ID, extensionId: string, pinned: boolean): void {
    const profile = this.store.profile(profileId)
    if (!profile) return
    profile.pinnedExtensions = withPin(profile.pinnedExtensions ?? [], extensionId, pinned)
    this.changed()
  }

  setExtensionUserScripts(profileId: ID, extensionId: string, allowed: boolean): void {
    this.extensions.setUserScriptsAllowed(profileId, extensionId, allowed)
  }

  relayout(): void {
    this.layout()
    this.changed()
  }

  activeTab(): LiveTab | undefined {
    if (this.cur.peek && !this.cur.peek.tab.destroyed) return this.cur.peek.tab
    const id = this.space.activeItemId
    const tab = id ? this.live.get(id) : undefined
    return tab && !tab.destroyed ? tab : undefined
  }

  liveFor(item: TabItem): LiveTab {
    const existing = this.live.get(item.id)
    if (existing && !existing.destroyed && !existing.crashed) return existing
    if (existing) this.dropLive(item.id)
    const profileId = profileOfItem(this.state, item.id) ?? this.space.profileId
    const runtime = this.profiles.get(profileId)
    const tab = new LiveTab(this, item.id, profileId, runtime.session, item.url)
    tab.adoptedFrom = this.tabs.linkOpener(item)
    tab.favicon = item.favicon
    this.live.set(item.id, tab)
    this.tabByWc.set(tab.wc, tab)
    this.extensions.addTab(tab, this.window.win)
    return tab
  }

  itemIdFor(wc: WebContents): ID | undefined {
    return this.tabByWc.get(wc)?.itemId
  }

  hasItem(id: ID): boolean {
    return (
      !!findItem(this.state, id) ||
      !!findCanvas(this.state, id) ||
      !!this.work.findCanvasMeta(
        this.state.profiles.map((p) => p.id),
        id
      )
    )
  }

  detachEverywhere(view: View): void {
    for (const window of this.wins) if (window.open) window.main.detach(view)
  }

  clearFullscreenTab(window: WindowSession = this.cur, exitWindowFullscreen = true): void {
    if (!window?.fullscreenTab) return
    const shouldExit = exitWindowFullscreen && !window.fullscreenWasWindowFullscreen
    window.fullscreenTab = undefined
    window.fullscreenWasWindowFullscreen = false
    if (!window.open) return
    if (window.main.overlayMode.kind === 'notice') {
      this.inWin(window, () => this.setOverlay({ kind: 'none' }, false))
    }
    if (shouldExit && window.main.win.isFullScreen()) {
      window.main.win.setFullScreen(false)
    }
    this.inWin(window, () => this.syncPointerWatch(window))
  }

  closeFindIfOpen(previousTab?: LiveTab): void {
    if (this.window?.overlayMode.kind !== 'find') return
    const target = previousTab ?? this.activeTab()
    if (target && !target.destroyed) target.wc.stopFindInPage('clearSelection')
    this.setOverlay({ kind: 'none' }, false)
  }

  private settleBeforeUnload(tab: LiveTab, closed: boolean): void {
    const waiters = this.beforeUnloadWaiters.get(tab)
    if (!waiters) return
    this.beforeUnloadWaiters.delete(tab)
    for (const resolve of waiters) resolve(closed)
  }

  onBeforeUnloadCanceled(tab: LiveTab): void {
    this.settleBeforeUnload(tab, false)
  }

  requestCloseLiveTab(id: ID): Promise<boolean> {
    const tab = this.live.get(id)
    if (!tab || tab.destroyed) return Promise.resolve(true)
    const existing = this.beforeUnloadWaiters.get(tab)
    if (existing) {
      return new Promise<boolean>((resolve) => existing.push(resolve))
    }
    return new Promise<boolean>((resolve) => {
      this.beforeUnloadWaiters.set(tab, [resolve])
      tab.wc.once('destroyed', () => this.settleBeforeUnload(tab, true))
      tab.closeGracefully()
    })
  }

  dropLive(id: ID): void {
    const tab = this.live.get(id)
    if (!tab) return
    this.settleBeforeUnload(tab, true)
    if (!tab.destroyed) abortSwipe(tab.wc)
    for (const window of this.wins) {
      if (!window.open || window.main.overlayMode.kind !== 'find') continue
      const activeId = window === this.cur ? this.space.activeItemId : window.view.selected[window.view.activeSpaceId]
      if (activeId === id) this.inWin(window, () => this.closeFindIfOpen(tab))
    }
    const devtoolsView = this.devtools.viewOf(tab)
    this.live.delete(id)
    this.tabByWc.delete(tab.wc)
    for (const window of this.wins) {
      if (window.open) {
        window.main.detach(tab.view)
        if (devtoolsView) window.main.detach(devtoolsView)
      }
      if (window.fullscreenTab === tab) this.clearFullscreenTab(window)
    }
    this.devtools.close(tab)
    this.media.gone(id)
    if (!tab.destroyed) this.adblock.resetCount(tab.wc)
    tab.destroy()
  }

  activate(id: ID, focus = true): void {
    const canvas = findCanvas(this.state, id)
    if (canvas) return this.activateCanvas(id, focus)
    const found = findItem(this.state, id)
    if (!found) {
      if (
        this.work.findCanvasMeta(
          this.state.profiles.map((p) => p.id),
          id
        )
      ) {
        this.workPages.open(id, focus)
      }
      return
    }
    const prevTab = this.activeTab()
    if (prevTab?.itemId !== id) {
      this.closeFindIfOpen(prevTab)
      if (prevTab && !prevTab.destroyed) abortSwipe(prevTab.wc)
      this.clearTargetUrl(prevTab)
    }
    if (this.cur.fullscreenTab && this.cur.fullscreenTab.itemId !== id) {
      this.clearFullscreenTab(this.cur)
    }
    this.closePeek()
    let space = this.space
    if (found.loc.kind === 'favorite') {
      const profileId = found.loc.profileId
      if (space.profileId !== profileId) space = this.state.spaces.find((other) => other.profileId === profileId) ?? space
    } else {
      space = this.store.space(found.loc.spaceId) ?? space
    }
    this.state.activeSpaceId = space.id
    space.activeItemId = id
    found.item.lastActive = Date.now()
    this.tabs.used(id)
    if (isDownloadsUrl(found.item.url)) {
      const view = this.ensureDownloadsView()
      this.layout()
      if (focus && !this.panelInFront() && !view.webContents.isDestroyed()) view.webContents.focus()
      this.changed()
      return
    }
    const tab = this.liveFor(found.item)
    tab.loadIfEmpty()
    this.extensions.selectTab(tab)
    this.layout()
    if (focus && !this.panelInFront()) tab.wc.focus()
    this.changed()
  }

  private ensureDownloadsView(): WebContentsView {
    if (this.downloadsView && !this.downloadsView.webContents.isDestroyed()) return this.downloadsView
    const view = uiView('downloads')
    view.setBorderRadius(8)
    this.downloadsView = view
    this.downloadsReady = false
    const wc = view.webContents
    wc.on('before-input-event', (event, input) => {
      this.handleInput(event, input, false, wc)
    })
    wc.on('dom-ready', () => {
      this.downloadsReady = true
      this.emit()
    })
    return view
  }

  focusWhatIsShown(): void {
    if (!this.cur?.open || this.window.externalPrompt?.visible) return
    const tab = this.activeTab()
    if (tab) return tab.wc.focus()
    const activeId = this.space.activeItemId
    const activeItem = activeId ? findItem(this.state, activeId)?.item : undefined
    if (activeItem && isDownloadsUrl(activeItem.url)) {
      const view = this.ensureDownloadsView()
      if (!view.webContents.isDestroyed()) view.webContents.focus()
      return
    }
    const canvasId = this.space.activeItemId
    if (canvasId && findCanvas(this.state, canvasId)) return this.canvases.page(canvasId).wc.focus()
    if (canvasId && this.work.getCanvasMeta(this.space.profileId, canvasId)) {
      return this.workPages.page(this.space.profileId, canvasId).wc.focus()
    }
    this.window.win.webContents.focus()
  }

  private activateCanvas(id: ID, focus = true): void {
    const hit = findCanvas(this.state, id)
    if (!hit) return
    const prevTab = this.activeTab()
    this.closeFindIfOpen(prevTab)
    if (prevTab && !prevTab.destroyed) abortSwipe(prevTab.wc)
    this.clearTargetUrl(prevTab)
    this.clearFullscreenTab(this.cur)
    this.closePeek()
    this.state.activeSpaceId = hit.space.id
    hit.space.activeItemId = id
    hit.canvas.lastActive = Date.now()
    const page = this.canvases.page(id)
    this.layout()
    if (focus && !this.panelInFront()) page.wc.focus()
    this.changed()
  }

  private isTopToolbarDocked(window: WindowSession = this.cur): boolean {
    const settings = this.state.settings
    return !!settings.topToolbar && !window.fullscreenTab && !isTopToolbarAutoHidden(settings, window.compactActive)
  }

  private resetReveal(window: WindowSession, edge: RevealEdge, clearTopMenu = true): boolean {
    this.clearRevealTimer(window, edge)
    if (edge === 'sidebar') {
      const changed = window.sidebarReveal || window.sidebarPinned || window.sidebarMenuOpen
      window.sidebarReveal = window.sidebarPinned = window.sidebarMenuOpen = false
      return changed
    }
    const changed = window.topToolbarRevealed || window.topToolbarPinned || (clearTopMenu && window.topToolbarMenuOpen)
    window.topToolbarRevealed = window.topToolbarPinned = false
    if (clearTopMenu) window.topToolbarMenuOpen = false
    return changed
  }

  private syncRevealOverlay(window: WindowSession): void {
    if (window.main.overlayMode.kind === 'sidebar') {
      const keep = window.sidebarReveal || window.topToolbarRevealed || !!window.tabDrag
      this.setOverlay(keep ? { kind: 'sidebar' } : { kind: 'none' }, false)
      return
    }
    this.syncPointerWatch(window)
    this.syncTrafficLights()
    this.emitSoon()
  }

  private hideReveals(window: WindowSession, opts: { sidebar?: boolean; top?: boolean }): boolean {
    const sidebarChanged = opts.sidebar ? this.resetReveal(window, 'sidebar') : false
    const topChanged = opts.top ? this.resetReveal(window, 'top') : false
    if (!sidebarChanged && !topChanged) return false
    this.syncRevealOverlay(window)
    return true
  }

  private syncTrafficLights(): void {
    const settings = this.state.settings
    const topToolbarDocked = this.isTopToolbarDocked(this.cur)
    const floatingSidebarOnly =
      this.window.overlayMode.kind === 'sidebar' &&
      !settings.sidebarVisible &&
      !this.cur.topToolbarRevealed &&
      !!settings.topToolbar &&
      isTopToolbarAutoHidden(settings, this.cur.compactActive)
    const show =
      !floatingSidebarOnly &&
      (settings.sidebarVisible || topToolbarDocked || this.cur.topToolbarRevealed || this.window.overlayMode.kind === 'sidebar')
    this.window.setTrafficLights(show, trafficLightsAt(this.frame()))
  }

  private peekArea(): Rect {
    const { content, devtools = [] } = this.cur.layout
    const right = Math.max(content.x + content.width, ...devtools.map(({ bar }) => bar.x + bar.width))
    return { ...content, width: right - content.x }
  }

  private frame(nextMode: OverlayMode = this.window.overlayMode): WindowFrame {
    const settings = this.state.settings
    return {
      size: this.window.size(),
      content: this.cur.layout.content,
      peekArea: this.peekArea(),
      settings,
      sidebarRevealed: !settings.sidebarVisible && this.cur.sidebarReveal && nextMode.kind === 'sidebar',
      topToolbarRevealed: this.cur.topToolbarRevealed,
      topToolbarDocked: this.isTopToolbarDocked(this.cur),
      captionHeight: this.window.captionHeight()
    }
  }

  showSidebarContextMenu(win: BrowserWindow = this.window?.win): void {
    if (!win || win.isDestroyed()) return
    const session = this.wins.find((candidate) => candidate.main.win === win)
    if (session && !session.open) return
    if (session) this.use(session)
    const activeSession = this.cur
    if (activeSession.sidebarReveal) this.setSidebarMenuOpen(true)
    buildSidebarMenu(this).popup({
      window: win,
      callback: () => this.inWin(activeSession, () => this.setSidebarMenuOpen(false))
    })
  }

  private wireSystemContextMenu(window: WindowSession): void {
    window.main.onSidebarContextMenu = () => {
      if (!window.open) return
      this.showSidebarContextMenu(window.main.win)
    }
    window.main.onTopToolbarContextMenu = () => {
      if (!window.open) return
      this.use(window)
      void this.dispatch({ type: 'topToolbarMenu' })
    }
    window.main.onBookmarkBarContextMenu = () => {
      if (!window.open) return
      this.use(window)
      void this.dispatch({ type: 'bookmarkBarMenu', profileId: this.space.profileId })
    }
    window.main.onWindowDragEnd = () => {
      if (!window.open) return
      this.saveBounds(window)
    }
  }

  private createInitialWorkObjective(profileId: ID, canvasId: ID, rawPrompt: string): void {
    const prompt = rawPrompt.trim().slice(0, 2_000)
    if (!prompt) return
    const firstLine = prompt.split(/\r?\n/)[0]?.trim() ?? ''
    const title = firstLine.slice(0, 72) || 'Objective'
    this.work.upsertNode(profileId, canvasId, {
      kind: 'objective',
      title,
      data: {
        kind: 'objective',
        prompt,
        status: 'idle',
        logs: []
      }
    })
  }

  private placeTabPane(
    item: TabItem,
    paneRect: Rectangle,
    withBar: boolean,
    slots: ViewSlot[],
    views: AppState['layout']['views'],
    devtools: NonNullable<AppState['layout']['devtools']>,
    loadIfEmpty = false
  ): Rectangle {
    if (isDownloadsUrl(item.url)) {
      const view = this.ensureDownloadsView()
      view.setBorderRadius(8)
      if (withBar) {
        const { x, y, width, height } = paneRect
        const bar = { x, y, width, height: PANE_BAR }
        const rect = { x, y: y + PANE_BAR, width, height: Math.max(0, height - PANE_BAR) }
        slots.push({ view, rect })
        views.push({ id: item.id, rect, bar })
      } else {
        slots.push({ view, rect: paneRect })
        views.push({ id: item.id, rect: paneRect })
      }
      return paneRect
    }
    const tab = this.liveFor(item)
    if (loadIfEmpty) tab.loadIfEmpty()
    tab.view.setBorderRadius(8)
    const devtoolsView = this.devtools.viewOf(tab)
    const docked = devtoolsView && dockedDevtoolsLayout(paneRect, this.state.settings.devtoolsWidth)
    const area = docked?.page ?? paneRect
    if (withBar) {
      const { x, y, width, height } = area
      const bar = { x, y, width, height: PANE_BAR }
      const rect = { x, y: y + PANE_BAR, width, height: Math.max(0, height - PANE_BAR) }
      slots.push({ view: tab.view, rect })
      views.push({ id: item.id, rect, bar })
      tab.sampleBarColor()
    } else {
      slots.push({ view: tab.view, rect: area })
      views.push({ id: item.id, rect: area })
    }
    if (devtoolsView && docked) {
      slots.push({ view: devtoolsView, rect: docked.devtools })
      devtools.push({ id: item.id, bar: docked.bar, rect: docked.devtools })
    }
    return area
  }

  layout(): void {
    if (!this.incognito && this.space.profileId !== this.lastBackfillProfileId) {
      this.scheduleBookmarkBackfill(this.space.profileId)
    }
    const mainWindow = this.window
    if (!mainWindow || mainWindow.win.isDestroyed() || mainWindow.win.isMinimized()) return
    this.cur.windowSize = mainWindow.size()
    const settings = this.state.settings
    if (this.cur.fullscreenTab?.destroyed) {
      this.cur.fullscreenTab = undefined
      this.cur.fullscreenWasWindowFullscreen = false
    }
    const fullscreen = this.cur.fullscreenTab && !this.cur.fullscreenTab.destroyed ? this.cur.fullscreenTab : undefined
    const topToolbarDocked = this.isTopToolbarDocked(this.cur)
    const bookmarkBarDocked = isBookmarkBarVisible(settings, this.cur.compactActive) && !fullscreen
    const content = mainWindow.contentRect(
      settings.sidebarVisible,
      settings.sidebarWidth,
      settings.sidebarRight,
      !!fullscreen,
      topChromeHeight(settings, mainWindow.captionHeight(), this.cur.compactActive),
      topToolbarDocked,
      bookmarkBarDocked
    )
    this.syncTrafficLights()
    const { resolved, backdropChanged } = this.syncChromeTheme(this.cur)
    mainWindow.externalPrompt?.setLayout(content, settings.sidebarRight ? 'right' : 'left', resolved.appearance)
    const views: AppState['layout']['views'] = []
    let splitId: ID | undefined
    let pageArea: Rectangle | undefined
    const devtools: NonNullable<AppState['layout']['devtools']> = []
    if (fullscreen) {
      fullscreen.view.setBorderRadius(0)
      this.show([{ view: fullscreen.view, rect: content }])
      views.push({ id: fullscreen.itemId, rect: content })
    } else {
      const space = this.space
      const active = space.activeItemId && findItem(this.state, space.activeItemId) ? space.activeItemId : undefined
      const canvas = !active && space.activeItemId ? findCanvas(this.state, space.activeItemId) : undefined
      const activeSplitCanvasId =
        active && !splitOf(space.splits, active) ? this.workPages.canvasForSplitTab(active) : undefined
      const splitWorkMeta = activeSplitCanvasId
        ? this.work.getCanvasMeta(space.profileId, activeSplitCanvasId)
        : undefined
      const workMeta =
        splitWorkMeta && splitWorkMeta.spaceId === space.id
          ? splitWorkMeta
          : !active && !canvas && space.activeItemId
            ? this.work.getCanvasMeta(space.profileId, space.activeItemId)
            : undefined
      if (canvas) {
        this.show([{ view: this.canvases.page(canvas.canvas.id).stage, rect: content }])
        views.push({ id: canvas.canvas.id, rect: content })
      } else if (workMeta) {
        const workView = this.workPages.page(space.profileId, workMeta.id).view
        workView.setBorderRadius(8)
        const pairedId = this.workPages.splitTabFor(workMeta.id)
        const pairedItem = pairedId ? spaceItems(this.state, space).find((item) => item.id === pairedId) : undefined
        if (pairedId && !pairedItem) this.workPages.clearSplit(workMeta.id)
        if (pairedItem) {
          splitId = workMeta.id
          const ratio = this.workPages.splitRatioFor(workMeta.id)
          const panes = layoutPanes({ dir: 'row', children: [{ itemId: workMeta.id }, { itemId: pairedItem.id }], sizes: [ratio, 1 - ratio] }, content)
          const workRect = panes[0]?.rect ?? content
          const tabRect = panes[1]?.rect ?? content
          const slots: ViewSlot[] = [{ view: workView, rect: workRect }]
          views.push({ id: workMeta.id, rect: workRect })
          this.placeTabPane(pairedItem, tabRect, true, slots, views, devtools, true)
          this.show(slots)
        } else {
          this.show([{ view: workView, rect: content }])
          views.push({ id: workMeta.id, rect: content })
        }
      } else if (!active) {
        this.show([])
      } else {
        const split = splitOf(space.splits, active)
        splitId = split?.id
        const panes = split ? layoutPanes(split.root, content) : [{ id: active, rect: content }]
        const slots: ViewSlot[] = []
        for (const pane of panes) {
          const item = findItem(this.state, pane.id)?.item
          if (!item) continue
          const area = this.placeTabPane(item, pane.rect, !!split, slots, views, devtools)
          if (!split) pageArea = area
        }
        this.show(slots)
      }
    }
    this.cur.layout = { content: pageArea ?? content, views, splitId, devtools }
    if (this.cur.peek) mainWindow.setTop(this.cur.peek.tab.view, peekRects(content).card)
    const mode = mainWindow.overlayMode.kind === 'peek' ? this.peekMode() : this.placed(mainWindow.overlayMode)
    if (mode.kind !== 'none') mainWindow.updateOverlayBounds(mode, overlayRect(mode, this.frame(mode), !!this.cur.tabDrag))
    this.syncPrompts()
    this.syncMirrors()
    this.media.sync(this.tabsInSight())
    if (backdropChanged) this.emit()
    else this.emitSoon()
    for (const other of this.wins) if (other !== this.cur && this.waitsForPage(other)) this.inWin(other, () => this.layout())
  }

  private paneView(id: ID): { view: View; wc: WebContents } | undefined {
    const tab = this.live.get(id)
    if (tab && !tab.destroyed) return { view: tab.view, wc: tab.wc }
    const foundItem = findItem(this.state, id)?.item
    if (foundItem && isDownloadsUrl(foundItem.url) && this.downloadsView && !this.downloadsView.webContents.isDestroyed()) {
      return { view: this.downloadsView, wc: this.downloadsView.webContents }
    }
    const work = this.workPages.existingPage(id)
    if (work && !work.wc.isDestroyed()) return { view: work.view, wc: work.wc }
    if (findCanvas(this.state, id)) {
      const canvas = this.canvases.page(id)
      if (!canvas.wc.isDestroyed()) return { view: canvas.stage, wc: canvas.wc }
    }
    return undefined
  }

  private waitsForPage(window: WindowSession): boolean {
    if (!window.open || window.main.win.isMinimized()) return false
    return window.layout.views.some((pane) => {
      const view = pane.elsewhere ? this.paneView(pane.id)?.view : undefined
      return !!view && !this.wins.some((other) => other.open && other.main.isShown(view))
    })
  }

  handleInput(event: Event, input: Input, fromPage = false, sourceWc?: WebContents): void {
    handleInput(this, event, input, fromPage, sourceWc)
  }

  armPendingPageKey(wc: WebContents, key: KeyInput, run: () => void): void {
    const existing = this.pendingPageKeys.get(wc)
    if (existing) clearTimeout(existing.timer)
    const timer = setTimeout(() => {
      this.pendingPageKeys.delete(wc)
      if (!wc.isDestroyed()) run()
    }, 120)
    this.pendingPageKeys.set(wc, { key, timer, run })
  }

  resolvePendingPageKey(wc: WebContents, key: KeyInput, prevented: boolean): void {
    const existing = this.pendingPageKeys.get(wc)
    if (!existing) return
    const matchesChord =
      existing.key.code === key.code &&
      existing.key.control === key.control &&
      existing.key.meta === key.meta &&
      existing.key.alt === key.alt &&
      existing.key.shift === key.shift
    if (!matchesChord) return
    clearTimeout(existing.timer)
    this.pendingPageKeys.delete(wc)
    if (!prevented) existing.run()
  }

  runCommand(cmd: CommandId | string): void {
    runCommand(this, cmd)
  }

  async dispatch(action: Action): Promise<void> {
    switch (action.type) {
      case 'reorderSpace':
        this.spaces.reorderSpace(action.id, action.toIndex)
        return
      case 'createCanvas':
        this.newCanvas(action.name, action.initialPrompt)
        return
      case 'workCreate': {
        if (this.window.overlayMode.kind === 'canvas-create') this.setOverlay({ kind: 'none' }, false)
        const meta = this.workPages.create(action.title, action.spaceId)
        if (typeof action.initialPrompt === 'string' && action.initialPrompt.trim()) {
          this.createInitialWorkObjective(meta.profileId, meta.id, action.initialPrompt)
        }
        return
      }
      case 'switchSpace':
      case 'switchSpaceRelative':
      case 'createSpace': {
        if (action.type !== 'switchSpace' || action.id !== this.state.activeSpaceId) {
          this.clearFullscreenTab(this.cur)
          this.clearTargetUrl()
        }
        await dispatch(this, action)
        this.scheduleBookmarkBackfill(this.space.profileId)
        return
      }
      case 'settings':
        await dispatch(this, action)
        this.loadAdblockIfEnabled()
        return
      default:
        return dispatch(this, action)
    }
  }

  private tabsInSight(): Set<ID> {
    const ids = new Set<ID>()
    for (const window of this.wins) if (window.open) for (const pane of window.layout.views) if (!pane.elsewhere) ids.add(pane.id)
    return ids
  }

  /** A page can be in one window only: one another window shows moves here, and that window shows a still of it. */
  private show(slots: ViewSlot[]): void {
    // A view has one parent: the floating video goes back into its page first.
    if (this.media.detachedVideoView) slots = slots.filter((slot) => slot.view !== this.media.detachedVideoView)
    this.media.takeBackFloating(slots.map((slot) => slot.view))
    for (const other of this.wins) {
      if (other === this.cur || !other.open) continue
      for (const { view } of slots) if (other.main.isShown(view)) this.lend(other, view)
    }
    this.window.show(slots.map((slot) => ({ view: slot.view, rect: this.swipe.boundsFor(slot.view, slot.rect) })))
    this.canvases.showing((view) => this.wins.some((window) => window.open && window.main.isShown(view)))
  }

  private lend(window: WindowSession, view: View): void {
    const wasFullscreen = window.fullscreenTab?.view === view
    const docked = window.layout.devtools ?? []
    const removedDevtools: typeof docked = []
    const keptDevtools: typeof docked = []
    for (const shown of docked) {
      if (this.devtools.viewOf(this.live.get(shown.id)) === view) removedDevtools.push(shown)
      else keptDevtools.push(shown)
    }
    const prePane = removedDevtools.length ? undefined : window.layout.views.find((shown) => this.paneView(shown.id)?.view === view)
    const preTarget = prePane ? this.paneView(prePane.id) : undefined
    // Capture before detaching: a detached view can produce an empty frame.
    const capture = preTarget ? preTarget.wc.capturePage().catch(() => undefined) : undefined

    if (wasFullscreen) {
      this.clearFullscreenTab(window)
      this.inWin(window, () => this.layout())
    }
    window.main.detach(view)

    if (removedDevtools.length) {
      window.layout.devtools = keptDevtools
      for (const removed of removedDevtools) {
        const pane = window.layout.views.find((shown) => shown.id === removed.id)
        if (!pane) continue
        const extraWidth = removed.bar.width + SPLIT_GAP
        pane.rect = { ...pane.rect, width: pane.rect.width + extraWidth }
        if (pane.bar) pane.bar = { ...pane.bar, width: pane.bar.width + extraWidth }
        if (!pane.elsewhere) {
          const target = this.paneView(pane.id)
          if (target && window.main.isShown(target.view)) target.view.setBounds(pane.rect)
        }
      }
      return this.emitSoon()
    }
    const pane = window.layout.views.find((shown) => this.paneView(shown.id)?.view === view)
    if (!pane) return
    pane.elsewhere = true
    if (capture) {
      // The mirror only sends a frame when the page paints again; a still page needs one now.
      void capture.then((image) => {
        if (image && window.open && !image.isEmpty()) window.main.ui.send(IPC.still, { id: pane.id, image: stillOf(image) })
      })
    }
    this.emitSoon()
  }

  private syncMirrors(): void {
    const pages = new Set<WebContents>()
    for (const window of this.wins) {
      if (!window.open) continue
      for (const pane of window.layout.views) {
        const tab = pane.elsewhere ? this.live.get(pane.id) : undefined
        if (tab && !tab.destroyed) pages.add(tab.wc)
      }
    }
    this.mirror.watch(pages)
  }

  private sendStill(wc: WebContents, image: string): void {
    const id = this.itemIdFor(wc)
    if (!id) return
    for (const window of this.wins) {
      if (window.open && window.layout.views.some((pane) => pane.id === id && pane.elsewhere)) window.main.ui.send(IPC.still, { id, image })
    }
  }

  setOverlay(mode: OverlayMode, refocus = true): void {
    if (!this.cur?.open) return
    const current = this.window.overlayMode
    const returningFromPinning =
      mode.kind === 'none' &&
      TOP_TOOLBAR_PINNING_OVERLAYS.has(current.kind) &&
      this.cur.topToolbarRevealed &&
      this.isTopAutoHidden(this.cur)
    if (returningFromPinning) mode = { kind: 'sidebar' }
    const closingToTour = !!this.tour && mode.kind === 'none'
    if (mode.kind === 'tour') this.tour ??= startTour()
    else if (closingToTour) mode = { kind: 'tour' }
    if (current.kind === 'share-picker' && mode.kind !== 'share-picker') this.sharePicker.answer(current.id)
    if (mode.kind !== 'settings') this.recordingShortcut = false
    if (mode.kind !== 'peek') this.dropPeek()
    this.bends.screenLeft(this, current, mode)
    if (current.kind === 'find' && mode.kind !== 'find') this.activeTab()?.wc.stopFindInPage('keepSelection')
    if (mode.kind !== 'sidebar') this.resetReveal(this.cur, 'sidebar')
    if (mode.kind !== 'sidebar' && !TOP_TOOLBAR_PINNING_OVERLAYS.has(mode.kind)) this.resetReveal(this.cur, 'top', false)
    if (TOP_TOOLBAR_PINNING_OVERLAYS.has(mode.kind) && this.cur.topToolbarRevealed) this.clearRevealTimer(this.cur, 'top')
    if (mode.kind !== 'sidebar' && mode.kind !== 'split-drop') this.cur.tabDrag = undefined
    if (mode.kind !== 'switcher') this.cur.switcher = undefined
    let backdropChanged = false
    if (mode.kind !== current.kind && this.colorPreview?.window === this.cur) {
      this.colorPreview = undefined
      backdropChanged = this.syncChromeTheme(this.cur).backdropChanged
    }
    mode = this.placed(mode)
    if (mode.kind !== 'none' && !backdropChanged) {
      this.window.sendToOverlay(IPC.state, this.snapshot(this.cur, mode))
    }
    this.window.setOverlay(mode, overlayRect(mode, this.frame(mode), !!this.cur.tabDrag))
    this.syncPointerWatch(this.cur)
    if (returningFromPinning && !this.isRevealHeld(this.cur, 'top') && !this.isPointerInReach(this.cur, 'top')) {
      this.scheduleRevealHide(this.cur, 'top')
    }
    this.syncTrafficLights()
    if ((mode.kind === 'none' || returningFromPinning || closingToTour) && refocus) this.focusWhatIsShown()
    if (mode.kind === 'command') this.tourEvent('newTab')
    this.syncPrompts()
    if (backdropChanged) this.emit()
    else this.emitSoon()
  }

  syncPrompts(): void {
    const queue = this.profiles.permissionQueue
    const waiting = queue.waitingPages()
    const littles = this.openLittles()
    if (waiting.length === 0) {
      for (const little of littles) little.syncPrompt(queue)
      for (const window of this.wins) if (window.open && window.main.prompt?.visible) this.inWin(window, () => this.syncPrompt())
      return
    }
    const canPrompt = this.pagesThatCanPrompt(littles)
    for (const wcId of waiting) {
      if (canPrompt.has(wcId)) continue
      const request = queue.next([wcId])
      if (request) queue.answer(request.id, 'dismiss')
    }
    for (const little of littles) little.syncPrompt(queue)
    for (const window of this.wins) if (window.open) this.inWin(window, () => this.syncPrompt())
  }

  private pagesThatCanPrompt(littles = this.openLittles()): Set<number> {
    const pages = new Set<number>([...this.live.values()].filter((tab) => !tab.destroyed).map((tab) => tab.wc.id))
    for (const window of this.wins) if (window.peek && !window.peek.tab.destroyed) pages.add(window.peek.tab.wc.id)
    for (const little of littles) if (little.pageId !== undefined) pages.add(little.pageId)
    return pages
  }

  private syncPrompt(): void {
    const queue = this.profiles.permissionQueue
    const mainWindow = this.window
    if (!mainWindow.prompt || mainWindow.win.isDestroyed()) return
    const kind = mainWindow.overlayMode.kind
    if (kind !== 'none' && kind !== 'sidebar' && kind !== 'find' && kind !== 'peek') return mainWindow.prompt.show(undefined)
    mainWindow.prompt.show(queue.next(this.pagesOnScreen()), promptAnchor(this.frame(), !!this.cur.fullscreenTab))
  }

  private pagesOnScreen(): number[] {
    const ids: number[] = []
    if (this.cur.peek && !this.cur.peek.tab.destroyed) ids.push(this.cur.peek.tab.wc.id)
    const active = this.space.activeItemId
    const activeFirst = [...this.cur.layout.views.map((pane) => pane.id)].sort((first, second) => Number(second === active) - Number(first === active))
    for (const id of activeFirst) {
      const tab = this.live.get(id)
      if (tab && !tab.destroyed && this.window.isShown(tab.view)) ids.push(tab.wc.id)
    }
    return ids
  }

  private answerPrompt(id: string, answer: 'allow' | 'deny' | 'dismiss'): void {
    this.profiles.permissionQueue.answer(id, answer)
    if (!this.window.prompt?.visible && !this.window.externalPrompt?.visible && this.window.overlayMode.kind === 'none') this.activeTab()?.wc.focus()
  }

  private isSidebarAutoHidden(window: WindowSession = this.cur): boolean {
    return !window.fullscreenTab && isSidebarAutoHidden(this.state.settings, window.compactActive)
  }

  private isTopAutoHidden(window: WindowSession = this.cur): boolean {
    return !window.fullscreenTab && isTopToolbarAutoHidden(this.state.settings, window.compactActive)
  }

  private clearRevealTimer(window: WindowSession, edge: RevealEdge): void {
    const key = edge === 'sidebar' ? 'sidebarRevealHide' : 'topToolbarRevealHide'
    clearTimeout(window[key])
    window[key] = undefined
  }

  private isRevealHeld(window: WindowSession, edge: RevealEdge): boolean {
    return edge === 'sidebar'
      ? window.sidebarPinned || window.sidebarMenuOpen
      : window.topToolbarPinned || window.topToolbarMenuOpen || TOP_TOOLBAR_PINNING_OVERLAYS.has(window.main.overlayMode.kind)
  }

  private cursorInWindow(window: WindowSession): { x: number; y: number; width: number; height: number } | undefined {
    if (!window.open) return undefined
    try {
      const cursor = screen.getCursorScreenPoint()
      const bounds = window.main.win.getContentBounds()
      const x = cursor.x - bounds.x
      const y = cursor.y - bounds.y
      if (x < 0 || x >= bounds.width || y < 0 || y >= bounds.height) return undefined
      return { x, y, width: bounds.width, height: bounds.height }
    } catch {
      return undefined
    }
  }

  private isPointerInReach(window: WindowSession, edge: RevealEdge): boolean {
    const p = this.cursorInWindow(window)
    if (!p) return false
    const settings = this.state.settings
    if (edge === 'sidebar') {
      const reach = settings.sidebarWidth + PAD + SIDEBAR_REVEAL_GRACE_PX
      return settings.sidebarRight ? p.x >= p.width - reach : p.x <= reach
    }
    return p.y <= TOP_TOOLBAR_HEIGHT + (settings.bookmarkBar ? BOOKMARK_BAR_HEIGHT : 0) + TOP_TOOLBAR_REVEAL_GRACE_PX
  }

  private scheduleRevealHide(window: WindowSession, edge: RevealEdge): void {
    const key = edge === 'sidebar' ? 'sidebarRevealHide' : 'topToolbarRevealHide'
    window[key] ??= setTimeout(() => {
      this.inWin(window, () => {
        if (!this.isRevealHeld(window, edge)) this.setReveal(edge, false)
      })
    }, REVEAL_HIDE_DELAY_MS)
  }

  private setReveal(edge: RevealEdge, show: boolean): void {
    const window = this.cur
    const flag = edge === 'sidebar' ? 'sidebarReveal' : 'topToolbarRevealed'
    if (show) {
      const autoHidden = edge === 'sidebar' ? this.isSidebarAutoHidden(window) : this.isTopAutoHidden(window)
      if (!autoHidden || this.panelInFront() || this.inWinPanel(window)) return
      this.clearRevealTimer(window, edge)
      if (window[flag]) return
      window[flag] = true
      this.setOverlay({ kind: 'sidebar' }, false)
      return
    }
    const wasRevealed = window[flag]
    this.resetReveal(window, edge, edge === 'sidebar')
    if (!wasRevealed) return
    this.syncRevealOverlay(window)
  }

  private setRevealHold(
    edge: RevealEdge,
    field: 'sidebarPinned' | 'sidebarMenuOpen' | 'topToolbarPinned' | 'topToolbarMenuOpen',
    active: boolean
  ): void {
    const window = this.cur
    window[field] = active
    if (active) {
      this.clearRevealTimer(window, edge)
      this.syncPointerWatch(window)
      return
    }
    const revealed =
      edge === 'sidebar'
        ? window.sidebarReveal && !window.tabDrag && window.main.overlayMode.kind === 'sidebar'
        : window.topToolbarRevealed
    if (revealed && !this.isRevealHeld(window, edge)) {
      if (!window.open || !window.main.win.isFocused()) {
        this.setReveal(edge, false)
        return
      }
      if (!this.isPointerInReach(window, edge)) this.scheduleRevealHide(window, edge)
    }
    this.syncPointerWatch(window)
  }

  setSidebarReveal(show: boolean): void {
    this.setReveal('sidebar', show)
  }

  setSidebarPinned(pinned: boolean): void {
    this.setRevealHold('sidebar', 'sidebarPinned', pinned)
  }

  setSidebarMenuOpen(open: boolean): void {
    this.setRevealHold('sidebar', 'sidebarMenuOpen', open)
  }

  setTopToolbarRevealed(show: boolean): void {
    this.setReveal('top', show)
  }

  setTopToolbarHold(field: 'topToolbarPinned' | 'topToolbarMenuOpen', active: boolean): void {
    this.setRevealHold('top', field, active)
  }

  syncCompactModeAcrossWindows(): void {
    const policy = normalizeCompactModePolicy(this.state.settings.compactModePolicy)
    for (const window of this.wins) {
      if (!window.open) continue
      if (!this.state.settings.topToolbar && policy === 'top') window.compactActive = false
      const sidebarVisible = !isSidebarAutoHidden(this.state.settings, window.compactActive)
      if (window === this.cur) applyCompactPolicy(this.state.settings, window.compactActive)
      window.view.sidebarVisible = sidebarVisible
      setViewCompact(window.view, window.compactActive)
      if (!this.isTopAutoHidden(window)) this.resetReveal(window, 'top', false)
      if (sidebarVisible) this.resetReveal(window, 'sidebar')
      if (window.main.overlayMode.kind === 'sidebar' && !window.sidebarReveal && !window.topToolbarRevealed) {
        this.inWin(window, () => this.setOverlay({ kind: 'none' }, false))
      }
      this.inWin(window, () => this.syncPointerWatch(window))
    }
    for (const window of this.wins) {
      if (window.open) this.inWin(window, () => this.layout())
    }
    this.emit()
  }

  syncPointerWatch(window: WindowSession = this.cur): void {
    const watchSidebarReveal = window.sidebarReveal && !window.tabDrag && window.main.overlayMode.kind === 'sidebar'
    const watchSidebarTrigger =
      this.isSidebarAutoHidden(window) && !window.sidebarReveal && !window.tabDrag && !this.inWinPanel(window)
    const watchTop = this.isTopAutoHidden(window)
    if (!watchSidebarReveal) this.clearRevealTimer(window, 'sidebar')
    if (!watchTop) this.clearRevealTimer(window, 'top')
    const needsWatch = watchSidebarReveal || watchSidebarTrigger || watchTop
    if (needsWatch === window.pointerWatching) return
    window.pointerWatching = needsWatch
    if (!needsWatch) return window.main.watchPointer(undefined)
    window.pointerHandler ??= (pointer) => this.onWindowPointer(window, pointer)
    window.main.watchPointer(window.pointerHandler)
  }

  private onWindowPointer(window: WindowSession, pointer: Point): void {
    const settings = this.state.settings
    const size = window.windowSize
    const inWindow = pointer.x >= 0 && pointer.x < size.width && pointer.y >= 0 && pointer.y < size.height
    const panelOpen = this.inWinPanel(window)
    if (this.isSidebarAutoHidden(window) && !window.sidebarReveal && !window.tabDrag && !panelOpen) {
      const content = window.layout.content
      const inVerticalBounds = pointer.y >= content.y && pointer.y < content.y + content.height
      const inEdgeStrip = settings.sidebarRight
        ? pointer.x >= size.width - SIDEBAR_REVEAL_TRIGGER_PX
        : pointer.x <= SIDEBAR_REVEAL_TRIGGER_PX
      if (window.focused && inWindow && inVerticalBounds && inEdgeStrip) {
        this.inWin(window, () => this.setReveal('sidebar', true))
      }
    }
    if (window.sidebarReveal && !window.tabDrag && window.main.overlayMode.kind === 'sidebar') {
      const reach = settings.sidebarWidth + PAD + SIDEBAR_REVEAL_GRACE_PX
      if (
        this.isRevealHeld(window, 'sidebar') ||
        (inWindow && (settings.sidebarRight ? pointer.x >= size.width - reach : pointer.x <= reach))
      ) {
        this.clearRevealTimer(window, 'sidebar')
      } else {
        this.scheduleRevealHide(window, 'sidebar')
      }
    }
    if (this.isTopAutoHidden(window)) {
      const inWinCaptionArea = process.platform !== 'darwin' && !window.fullscreen && pointer.x >= size.width - 140
      const topReach = TOP_TOOLBAR_HEIGHT + (settings.bookmarkBar ? BOOKMARK_BAR_HEIGHT : 0) + TOP_TOOLBAR_REVEAL_GRACE_PX
      if (!window.topToolbarRevealed) {
        if (window.focused && inWindow && pointer.y <= TOP_TOOLBAR_REVEAL_TRIGGER_PX && !inWinCaptionArea && !panelOpen) {
          this.inWin(window, () => this.setReveal('top', true))
        }
      } else if ((inWindow && pointer.y <= topReach) || this.isRevealHeld(window, 'top')) {
        this.clearRevealTimer(window, 'top')
      } else {
        this.scheduleRevealHide(window, 'top')
      }
    }
  }

  private inWinPanel(window: WindowSession): boolean {
    const kind = window.main.overlayMode.kind
    return kind !== 'none' && kind !== 'notice' && kind !== 'tour' && kind !== 'sidebar'
  }

  canStepHistory(tab: LiveTab, step: SwipeStep): boolean {
    if (tab.destroyed) return false
    const history = tab.wc.navigationHistory
    return step === 'forward' ? history.canGoForward() : history.canGoBack() || !!this.tabs.backOpener(tab)
  }

  stepHistory(tab: LiveTab, step: SwipeStep): Promise<void> | void {
    if (tab.destroyed) return
    if (step === 'back' && !tab.wc.navigationHistory.canGoBack()) {
      abortSwipe(tab.wc)
      const opener = this.tabs.backOpener(tab)
      if (opener) return this.tabs.close(tab.itemId, opener)
      return
    }
    stepHistory(tab.wc, step)
  }

  private canReceiveHistory(window: WindowSession, tab: LiveTab): boolean {
    if (window.peek) return window.peek.tab === tab
    return window.main.isShown(tab.view) && !this.inWinPanel(window)
  }

  private swipeHistoryAction(page: WebContents, step: SwipeStep): (() => void) | undefined {
    const tab = this.findTabByWc(page)
    if (!tab) return this.openLittles().find((little) => little.pageId === page.id)?.swipeHistoryAction(step)
    const win = this.winOf(tab)
    if (!win?.open || !this.canReceiveHistory(win, tab) || !this.canStepHistory(tab, step)) return
    return () => {
      if (win.navDedupe.accept({ source: 'wheel-swipe', dir: step })) this.inWin(win, () => this.stepHistory(tab, step))
    }
  }

  private swipeTarget(page: WebContents): SwipeTarget | undefined {
    const candidate = this.tabByWc.get(page)
    const tab = candidate && !candidate.destroyed ? candidate : undefined
    const window = tab && this.wins.find((open) => open.open && open.main.isShown(tab.view))
    if (!tab || !window) return undefined
    return { tab, window, relayout: () => this.inWin(window, () => this.layout()) }
  }

  openPeek(profileId: ID, url: string): void {
    if (!/^https?:\/\//i.test(url)) return
    const prevTab = this.activeTab()
    if (prevTab && !prevTab.destroyed) abortSwipe(prevTab.wc)
    this.dropPeek()
    const fallbackProfileId = this.store.profile(profileId) ? profileId : this.space.profileId
    const routed =
      !this.incognito && this.state.settings.routePeekLinks
        ? matchingRoute(this.state.settings.linkRoutes, this.state.spaces, url)
        : undefined
    const effectiveProfileId = routed?.space.profileId ?? fallbackProfileId
    this.cur.peek = new Peek(this, this.profiles.get(effectiveProfileId), url)
    this.window.setTop(this.cur.peek.tab.view, peekRects(this.peekArea()).card)
    this.setOverlay(this.peekMode())
    this.cur.peek.tab.wc.focus()
  }

  closePeek(): void {
    this.clearTargetUrl()
    if (this.window.overlayMode.kind === 'peek') this.setOverlay({ kind: 'none' })
    else this.dropPeek()
  }

  expandPeek(split = false): LiveTab | undefined {
    const peek = this.cur.peek
    if (!peek || peek.tab.destroyed) return undefined
    const currentUrl = peek.tab.wc.getURL() || ''
    const { space: targetSpace } = resolvePeekRoute(
      this.state.settings.linkRoutes,
      this.state.spaces,
      currentUrl,
      !this.incognito && this.state.settings.routePeekLinks,
      this.space
    )
    const crossedProfile = targetSpace.profileId !== peek.tab.profileId
    this.cur.peek = undefined
    this.window.setTop(undefined)
    this.setOverlay({ kind: 'none' }, false)
    this.state.activeSpaceId = targetSpace.id
    if (crossedProfile) {
      const title = peek.tab.wc.getTitle() || currentUrl
      const favicon = peek.tab.favicon
      peek.destroy()
      const safeUrl = /^https?:\/\//i.test(currentUrl) ? currentUrl : 'about:blank'
      const item = this.tabs.newTab(safeUrl, { spaceId: targetSpace.id, activate: false })
      item.title = title
      item.favicon = favicon
      if (split) this.splits.splitWith(item.id)
      else this.activate(item.id)
      return this.live.get(item.id)
    }
    const released = peek.release()
    const id = this.tabs.takeInAsTodayTab(released, targetSpace)
    this.tabByWc.set(released.wc, released)
    if (split) this.splits.splitWith(id)
    else this.activate(id)
    return this.live.get(id) ?? (released.destroyed ? undefined : released)
  }

  private dropPeek(): void {
    const peek = this.cur.peek
    if (!peek) return
    this.cur.peek = undefined
    if (!this.window.win.isDestroyed()) this.window.setTop(undefined)
    peek.destroy()
    this.emitSoon()
  }

  private placed(mode: OverlayMode): OverlayMode {
    if (mode.kind !== 'command') return mode
    const frame = this.frame(mode)
    const base = commandBarPlace(frame)
    const place = frame.topToolbarRevealed ? { x: base.x + frame.content.x, y: base.y + frame.content.y, width: base.width } : base
    const unmoved = mode.place && mode.place.x === place.x && mode.place.y === place.y && mode.place.width === place.width
    return unmoved ? mode : { ...mode, place }
  }

  private peekMode(): OverlayMode {
    return { kind: 'peek', card: peekRects(this.peekArea()).local }
  }

  onPeekChanged(tab: LiveTab, change: { url?: string; navigated?: boolean }): void {
    if (change.navigated && change.url) {
      if (zoomOrigin(change.url) && !hasBendZoom(tab.wc, change.url)) {
        const desired = this.savedSiteZoom(tab.profileId, change.url) ?? 1
        if (Math.abs(tab.wc.getZoomFactor() - desired) > 0.005) tab.wc.setZoomFactor(desired)
      }
      this.recordHistory(tab, (history) => history.visit(change.url!, tab.wc.getTitle()))
    }

    this.emitSoon()
  }

  onPopupBlocked(tab: LiveTab, url: string): void {
    if (this.winOf(tab) !== this.cur) return
    this.toast(`Blocked a pop-up from ${hostOf(tab.wc.getURL()) || 'this page'}${hostOf(url) ? ` to ${hostOf(url)}` : ''}`)
  }

  openedByApp(opener: LiveTab, url: string, postBody?: PostBody): boolean {
    return this.agent?.openedByApp(opener.itemId, opener.wc, url, postBody) ?? false
  }

  /** Peek loads outside the tab's guarded requests, so a link the AI app clicks stays in the tab. */
  interceptLink(tab: LiveTab, url: string): boolean {
    if (!this.state.settings.peekPinnedLinks || !/^https?:/i.test(url) || this.agent?.actingIn(tab.wc)) return false
    const found = findItem(this.state, tab.itemId)
    if (!found || found.loc.kind === 'today' || sameSite(tab.wc.getURL(), url)) return false
    this.use(this.winOf(tab))
    this.openPeek(tab.profileId, url)
    return true
  }

  peekLink(tab: LiveTab, url: string): boolean {
    if (!/^https?:/i.test(url) || tab.host !== this) return false
    this.use(this.winOf(tab))
    this.openPeek(tab.profileId, url)
    return true
  }

  onContentMouseDown(window: WindowSession | undefined, tab?: LiveTab): void {
    if (!window?.open) return
    this.inWin(window, () => {
      this.hideReveals(this.cur, {
        sidebar: this.cur.sidebarReveal && !this.cur.sidebarPinned && !this.cur.sidebarMenuOpen,
        top: this.cur.topToolbarRevealed && !this.cur.topToolbarMenuOpen && !TOP_TOOLBAR_PINNING_OVERLAYS.has(this.window.overlayMode.kind)
      })
      if (tab && !tab.destroyed && this.space.activeItemId !== tab.itemId) {
        this.onTabFocus(tab)
      }
    })
  }

  onPageMouseDown(tab: LiveTab): void {
    this.onContentMouseDown(this.winOf(tab), tab)
  }

  setTabDrag(id: ID | undefined): void {
    if (id === this.cur.tabDrag) return
    const kind = this.window.overlayMode.kind
    if (id) {
      if (this.panelInFront()) return
      this.cur.tabDrag = id
      this.setOverlay(kind === 'sidebar' ? { kind: 'sidebar' } : { kind: 'split-drop' }, false)
    } else {
      this.cur.tabDrag = undefined
      if (kind === 'split-drop') this.setOverlay({ kind: 'none' }, false)
      else if (kind === 'sidebar') this.setOverlay({ kind: 'sidebar' }, false)
      else this.emitSoon()
    }
  }

  onTabChanged(tab: LiveTab, change: { url?: string; title?: string; favicon?: string; navigated?: boolean }): void {
    if (tab.wc.isLoading()) this.practice.forget(tab.itemId)
    if (change.navigated && change.url && zoomOrigin(change.url) && !hasBendZoom(tab.wc, change.url)) {
      const desired = this.savedSiteZoom(tab.profileId, change.url) ?? 1
      if (Math.abs(tab.wc.getZoomFactor() - desired) > 0.005) tab.wc.setZoomFactor(desired)
    }
    const found = findItem(this.state, tab.itemId)
    const item = found?.item
    if (!item) return
    let persist = false
    const url = change.url && addressAfterNavigation(item.url, change.url)
    if (url && url !== item.url) {
      item.url = url
      persist = true
    }
    if (change.title && change.title !== item.title) {
      item.title = change.title
      this.recordHistory(tab, (history) => history.setTitle(tab.wc.getURL(), change.title!))
    }
    const liveUrl = tab.wc.getURL() || item.url
    const isPinned = found.loc.kind === 'pinned' || found.loc.kind === 'favorite'
    const savedOrigin = originOf(item.savedUrl || item.url)
    const liveOrigin = originOf(liveUrl)
    const isLoginRedirect = liveOrigin !== savedOrigin && isAuthLoginHost(liveUrl)
    const pinnedNeedsHydrate =
      isPinned &&
      savedOrigin !== '' &&
      liveOrigin === savedOrigin &&
      (!item.favicon || !/^data:image\//i.test(item.favicon) || item.favicon.length < 350)
    if (change.favicon && change.favicon !== item.favicon && !isLoginRedirect && (!isPinned || !isAwayFromSaved(item, liveUrl) || pinnedNeedsHydrate)) {
      item.favicon = change.favicon
      persist = true
    }
    if (change.favicon && !this.incognito) {
      this.recordHistory(tab, (history) => history.setFavicon(liveUrl, change.favicon!))
      if (this.bookmarks.updateFaviconForUrl(tab.profileId, tab.wc.getURL(), change.favicon)) {
        persist = true
      }
    }
    if (change.navigated && change.url) {
      this.recordHistory(tab, (history) => history.visit(change.url!, tab.wc.getTitle()))
      this.adblock.resetCount(tab.wc)
    }
    if (persist) this.store.save()
    this.media.pageChanged(tab.itemId, change.navigated)
    this.emitSoon()
  }

  private findTabByWc(wc: WebContents): LiveTab | undefined {
    const main = this.tabByWc.get(wc)
    if (main && !main.destroyed) return main
    for (const window of this.wins) {
      if (window.peek && !window.peek.tab.destroyed && window.peek.tab.wc === wc) return window.peek.tab
    }
    return undefined
  }

  savedSiteZoom(profileId: ID, url: string): number | undefined {
    const origin = zoomOrigin(url)
    if (!origin) return undefined
    const factor = this.store.profile(profileId)?.siteZoom?.[origin]
    return typeof factor === 'number' && Number.isFinite(factor) && factor >= 0.25 && factor <= 5 ? factor : undefined
  }

  zoomTab(tab: LiveTab, delta: 1 | -1 | 0, dedupe = false): void {
    if (tab.destroyed) return
    const now = Date.now()
    if (dedupe) {
      const prev = this.lastZoomAt.get(tab.wc) ?? 0
      if (now - prev < 40) return
    }
    this.lastZoomAt.set(tab.wc, now)
    const next = stepZoomFactor(tab.wc.getZoomFactor(), delta)
    tab.wc.setZoomFactor(next)
    if (!this.incognito) {
      const origin = zoomOrigin(tab.wc.getURL())
      const profile = origin ? this.store.profile(tab.profileId) : undefined
      if (origin && profile) {
        if (Math.abs(next - 1) < 0.005) {
          if (profile.siteZoom) {
            delete profile.siteZoom[origin]
            if (Object.keys(profile.siteZoom).length === 0) delete profile.siteZoom
          }
        } else {
          const map = profile.siteZoom ?? (profile.siteZoom = {})
          map[origin] = next
          const keys = Object.keys(map)
          if (keys.length > 500) delete map[keys[0]]
        }
        this.store.save()
      }
    }
    const win = this.winOf(tab)
    if (win?.open) {
      this.inWin(win, () => {
        this.toast(`${zoomFactorToPercent(next)}%`)
        this.emitSoon()
      })
    } else {
      this.emitSoon()
    }
  }

  resolveWheelZoom(tab: LiveTab, direction: 'in' | 'out', prevented: boolean): void {
    if (tab.destroyed) return
    const now = Date.now()
    this.lastWheelAckAt.set(tab.wc, now)
    const existing = this.pendingWheelZoom.get(tab.wc)
    if (existing) {
      clearTimeout(existing)
      this.pendingWheelZoom.delete(tab.wc)
    }
    if (prevented) return
    if (!existing) {
      const fb = this.lastFallbackWheelZoom.get(tab.wc)
      if (fb && fb.dir === direction && now - fb.at < 500) {
        this.lastFallbackWheelZoom.delete(tab.wc)
        return
      }
    }
    if (isPinchZoomActive(tab.wc)) return
    this.zoomTab(tab, direction === 'in' ? 1 : -1, true)
  }

  onTabZoom(tab: LiveTab, direction: 'in' | 'out'): void {
    if (tab.destroyed || isPinchZoomActive(tab.wc)) return
    if (Date.now() - (this.lastWheelAckAt.get(tab.wc) ?? 0) < 180) return
    const existing = this.pendingWheelZoom.get(tab.wc)
    if (existing) clearTimeout(existing)
    // Wait briefly so main-frame swipe-nav.ts can report preventDefault(); iframes/PDFs/error pages zoom via fallback.
    const timer = setTimeout(() => {
      this.pendingWheelZoom.delete(tab.wc)
      if (tab.destroyed || isPinchZoomActive(tab.wc)) return
      if (Date.now() - (this.lastWheelAckAt.get(tab.wc) ?? 0) < 180) return
      this.lastFallbackWheelZoom.set(tab.wc, { dir: direction, at: Date.now() })
      this.zoomTab(tab, direction === 'in' ? 1 : -1, true)
    }, 120)
    this.pendingWheelZoom.set(tab.wc, timer)
  }

  clearTargetUrl(tab?: LiveTab): void {
    ;(tab ?? this.activeTab())?.clearTargetUrl()
    this.cur?.peek?.tab.clearTargetUrl()
  }

  onTabDestroyed(tab: LiveTab): void {
    this.adblock.resetCount(tab.wc)
    if (this.beforeUnloadWaiters.has(tab)) {
      this.settleBeforeUnload(tab, true)
      return
    }
    if (this.live.get(tab.itemId) !== tab) return
    for (const window of this.wins) if (window.fullscreenTab === tab) this.clearFullscreenTab(window)
    this.media.gone(tab.itemId)
    const found = findItem(this.state, tab.itemId)
    if (found?.loc.kind === 'today') void this.tabs.close(tab.itemId)
    else {
      this.live.delete(tab.itemId)
      this.tabByWc.delete(tab.wc)
      this.layout()
      this.emitSoon()
    }
  }

  private recordHistory(tab: LiveTab, write: (history: ProfileRuntime['history']) => void): void {
    if (this.quitting) return
    try {
      write(this.profiles.get(tab.profileId).history)
    } catch (err) {
      console.warn('[history]', (err as Error).message)
    }
  }

  onTabInput(tab: LiveTab, event: Event, input: Input): void {
    this.use(this.winOf(tab))
    this.handleInput(event, input, true, tab.wc)
  }

  onTabFocus(tab: LiveTab): void {
    this.use(this.winOf(tab))
    const space = this.space
    if (space.activeItemId === tab.itemId) return
    const split = splitOf(space.splits, tab.itemId)
    const splitCanvasId = this.workPages.canvasForSplitTab(tab.itemId)
    if ((split && paneIds(split.root).includes(space.activeItemId ?? '')) || (splitCanvasId && space.activeItemId === splitCanvasId)) {
      this.closeFindIfOpen(this.activeTab())
      space.activeItemId = tab.itemId
      this.tabs.used(tab.itemId)
      this.extensions.selectTab(tab)
      this.relayout()
    }
  }

  newCanvas(name?: string, initialPrompt?: string): void {
    if (this.window.overlayMode.kind !== 'none') this.setOverlay({ kind: 'none' }, false)
    if (this.incognito) return this.toast('Canvases aren’t available in incognito windows')
    const canvas = this.canvases.create(this.space, name, initialPrompt)
    this.activate(canvas.id)
    if (this.state.settings.sidebarVisible && !name?.trim()) {
      this.window.ui.send(IPC.edit, { kind: 'renameCanvas', id: canvas.id })
    }
  }

  startCapture(): void {
    if (this.incognito) return this.toast('Canvases aren’t available in incognito windows')
    const tab = this.activeTab()
    const pane = tab && !this.cur.peek ? this.cur.layout.views.find((shown) => shown.id === tab.itemId && !shown.elsewhere) : undefined
    if (!tab || !pane) return this.toast('Open a page to capture part of it')
    const content = this.cur.layout.content
    this.setOverlay({ kind: 'capture', page: { x: pane.rect.x - content.x, y: pane.rect.y - content.y, width: pane.rect.width, height: pane.rect.height } })
  }

  onTabFullscreen(tab: LiveTab, on: boolean): void {
    const targetWin = this.winOf(tab)
    if (!targetWin?.open || tab === targetWin.peek?.tab) return
    this.use(targetWin)
    if (!this.cur?.open || tab === this.cur.peek?.tab) return
    const win = this.window.win
    let wasFullscreenTab = false
    if (on) {
      if (!this.cur.fullscreenTab) this.cur.fullscreenWasWindowFullscreen = win.isFullScreen()
      this.cur.fullscreenTab = tab
      this.hideReveals(this.cur, { sidebar: true, top: true })
      if (this.window.overlayMode.kind === 'sidebar') this.setOverlay({ kind: 'none' }, false)
      if (!win.isFullScreen()) win.setFullScreen(true)
    } else {
      wasFullscreenTab = this.cur.fullscreenTab === tab
      const shouldExitWindowFullscreen = wasFullscreenTab && !this.cur.fullscreenWasWindowFullscreen
      if (wasFullscreenTab) {
        this.cur.fullscreenTab = undefined
        this.cur.fullscreenWasWindowFullscreen = false
      }
      if (shouldExitWindowFullscreen && win.isFullScreen()) win.setFullScreen(false)
    }
    this.syncPointerWatch(this.cur)
    this.layout()
    // A page in full screen could draw a fake browser or system: say whose page it is and how to leave.
    if (on && this.pageInFront()) {
      const site = hostOf(tab.wc.getURL())
      this.showNotice(`${site ? `${site} is` : 'This page is'} in full screen · Press Esc to exit`, 3500)
    } else if (!on && wasFullscreenTab && this.window.overlayMode.kind === 'notice') {
      this.setOverlay({ kind: 'none' }, false)
    }
  }

  onFoundInPage(tab: LiveTab, result: Result): void {
    this.winOf(tab).main.sendToOverlay(IPC.find, { matches: result.matches, active: result.activeMatchOrdinal })
  }

  adoptOpenedPage(opener: LiveTab, options: BrowserWindowConstructorOptions | undefined, disposition: OpenDisposition, url: string): WebContents {
    const openerWin = this.winOf(opener)
    if (openerWin?.open) this.use(openerWin)
    if (!this.cur?.open) this.ensureWindow()
    const openerItem = findItem(this.state, opener.itemId)
    const space =
      (openerItem && openerItem.loc.kind !== 'favorite' ? this.store.space(openerItem.loc.spaceId) : undefined) ??
      (this.space.profileId === opener.profileId
        ? this.space
        : this.state.spaces.find((s) => s.profileId === opener.profileId) ?? this.space)
    const item: TabItem = { id: newId(), url, title: url, lastActive: Date.now() }
    space.today.push(item)
    let tab: LiveTab
    if (options) {
      tab = new LiveTab(this, item.id, opener.profileId, opener.session, undefined, adoptedTabView(options))
    } else {
      tab = new LiveTab(this, item.id, opener.profileId, opener.session, url)
    }
    tab.adoptedFrom = opener.itemId
    this.live.set(item.id, tab)
    this.tabByWc.set(tab.wc, tab)
    this.extensions.addTab(tab, this.window.win)
    const targetWindow = this.cur
    if (disposition === 'background-tab') this.changed()
    else {
      setImmediate(() => {
        if (targetWindow.open && !tab.destroyed && !tab.closingForDownload) this.inWin(targetWindow, () => this.activate(item.id))
      })
    }
    return tab.wc
  }

  private discardBlankDownloadTab(wc: WebContents): void {
    const tab = this.tabByWc.get(wc)
    if (!tab || tab.destroyed || tab.closingForDownload || tab.committedNavigation || tab.wc.navigationHistory.canGoBack()) return
    const found = findItem(this.state, tab.itemId)
    if (!found || found.loc.kind !== 'today') return
    tab.closingForDownload = true
    const win = this.winOf(tab)
    const returnToId = tab.adoptedFrom
    setImmediate(() => {
      if (tab.destroyed) return
      if (win?.open) this.inWin(win, () => this.tabs.discardBlankTodayTab(tab.itemId, returnToId))
      else this.tabs.discardBlankTodayTab(tab.itemId, returnToId)
    })
  }

  showContextMenu(tab: LiveTab, params: ContextMenuParams): void {
    this.use(this.winOf(tab))
    buildContextMenu(this, tab, params).popup({ window: this.window.win })
  }

  openLittle(url?: string, profileId = this.littleProfile(url), bounds?: Rectangle): LittleWindow {
    const little = new LittleWindow(this, this.profiles.get(profileId), url, bounds)
    this.tourEvent('littleArc')
    this.littles.add(little)
    little.win.on('closed', () => this.littles.delete(little))
    return little
  }

  private littleProfile(url?: string): ID {
    const known = (id: ID | undefined) => (id && this.store.profile(id) ? id : undefined)
    return known(this.state.littleArc.profileByHost[hostOf(url ?? '')]) ?? known(this.state.settings.littleArcProfileId) ?? this.space.profileId
  }

  archiveLittle(page: Pick<TabItem, 'url' | 'title' | 'favicon'>, spaceId: ID): void {
    this.tabs.archiveClosed(page, spaceId)
    this.changed()
    // Little Windows close after the state was written for quitting.
    if (this.quitting) this.store.flush()
  }

  private closeIdleLittles(): void {
    const now = Date.now()
    for (const little of this.openLittles()) if (little.expired(now, this.state.settings.littleCloseAfterHours)) little.win.close()
  }

  adoptTab(tab: LiveTab, space: Space): void {
    this.extensions.moveTab(tab, this.window.win)
    tab.host = this
    const id = this.tabs.takeInAsTodayTab(tab, space)
    this.tabByWc.set(tab.wc, tab)
    this.activate(id)
    this.focusWindow()
  }

  private reviewBendFile(path: string, unasked = false): boolean {
    if (this.incognito || fileKind(path) !== 'bend') return false
    this.ensureWindow()
    void this.bends.files.reviewFile(this, path, unasked)
    return true
  }

  private reviewDownloadedBend(path: string, unasked: boolean): void {
    if (this.incognito || (fileKind(path) !== 'bend' && !/\.zip$/i.test(path))) return
    this.ensureWindow()
    this.bends.files.reviewDownload(this, path, unasked).catch((error: Error) => console.warn('bend download', error))
  }

  private static pathOf(url: string): string | undefined {
    try {
      return fileURLToPath(url)
    } catch {
      return undefined
    }
  }

  /** Links opened from other apps. */
  openExternalUrl(url: string): void {
    if (!/^https?:|^file:/i.test(url)) return
    const path = /^file:/i.test(url) ? Browser.pathOf(url) : undefined
    if (path && this.reviewBendFile(path)) return void this.focusWindow()
    const space = matchingRoute(this.state.settings.linkRoutes, this.state.spaces, url)?.space
    if (!space && this.state.settings.littleArcForExternalLinks) return void this.openLittle(url)
    this.ensureWindow()
    if (space && space.id !== this.state.activeSpaceId) this.spaces.switchSpace(space.id)
    this.tabs.newTab(url)
    this.focusWindow()
  }

  windowShowing(id: ID): WindowSession | undefined {
    return this.wins.find((window) => window.open && window.layout.views.some((view) => view.id === id && !view.elsewhere))
  }

  private winFor(wc: WebContents): WindowSession | undefined {
    return this.wins.find((window) => window.open && (window.main.ui === wc || window.main.overlay.webContents === wc || window.main.externalPrompt?.owns(wc)))
  }

  windowOf(wc: WebContents): MainWindow | undefined {
    return this.winFor(wc)?.main
  }

  ownsUi(wc: WebContents): boolean {
    return !!this.winFor(wc)
  }

  ownsDownloadsView(wc: WebContents): boolean {
    return Boolean(this.downloadsView && !this.downloadsView.webContents.isDestroyed() && this.downloadsView.webContents === wc)
  }

  private ownsLittle(wc: WebContents): boolean {
    return this.openLittles().some((little) => little.win.webContents === wc || little.externalPrompt.owns(wc))
  }

  /** Whether an IPC sender is one of this controller's views; its window becomes the current one. */
  takes(sender: WebContents): boolean {
    const window = this.winFor(sender)
    if (window) this.use(window)
    const isDownloads = this.ownsDownloadsView(sender)
    if (isDownloads && this.downloadsView) {
      const dlWin = this.wins.find((candidate) => candidate.open && candidate.main.isShown(this.downloadsView!))
      if (dlWin) this.use(dlWin)
    }
    const workEntry = this.workPages.pageOf(sender)
    if (workEntry) {
      const workWin = this.wins.find((candidate) => candidate.open && candidate.main.isShown(workEntry.page.view))
      if (workWin) this.use(workWin)
    }
    const canvasPage = this.canvases.pageOf(sender)
    if (canvasPage) {
      const canvasWin = this.wins.find((candidate) => candidate.open && candidate.main.isShown(canvasPage.stage))
      if (canvasWin) this.use(canvasWin)
    }
    return !!window || isDownloads || this.ownsLittle(sender) || !!workEntry || !!canvasPage
  }

  makeDefaultBrowser(): void {
    if (!becomeDefaultBrowser() && !app.isPackaged) this.toast('Install YARC first, then pick it in Default apps')
  }

  private onCliEvent(kind: 'status' | 'cleanup', run: CliRunInfo): void {
    if (this.quitting) return
    if (kind === 'status') this.work.onCliStatus(run)
    else this.work.onCliCleanup(run)
    this.refreshClusterActivity()
    this.emitSoon()
  }

  private refreshClusterActivity(): void {
    if (!this.clusterActivity) return
    const snap = this.clusterActivity.snapshot()
    this.latestClusterActivity = snap
    this.workPages.broadcastClusterActivity(snap)
  }

  private quitting = false

  shutdown(): void {
    this.quitting = true
    for (const window of this.wins) {
      clearTimeout(window.resizeLayoutTimer)
      window.resizeLayoutTimer = undefined
      this.flushSaveBounds(window)
    }
    this.clusterActivity?.stop()
    this.cliRunner?.stopAll({ sync: true })
    this.apiRunner?.stopAll()
    this.t3Bridge?.stopWatching()
    this.t3Bridge?.stopAll({ sync: true })
    this.historySync?.shutdown()
    this.agent?.shutdown()
    this.ownBends?.flush()
    this.teardownSubsystems()
    this.store.flush()
    this.profiles.closeAll()
  }

  ensureWindow(): void {
    if (!this.cur?.open) this.openWindow()
  }

  focusWindow(): void {
    if (!this.cur?.open) return void this.openWindow()
    const win = this.cur.main.win
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
}

function isHttpOrHttpsUrl(url: string): boolean {
  const protocol = URL.parse(url)?.protocol
  return protocol === 'http:' || protocol === 'https:'
}

function short(id: ID): string {
  return id.slice(0, 8)
}
