import { nativeTheme, screen, WebContentsView, type BrowserWindow, type BrowserWindowConstructorOptions, type Point, type Rectangle, type View, type WebContents } from 'electron'
import { release } from 'node:os'
import { BOOKMARK_BAR_HEIGHT, TOP_TOOLBAR_HEIGHT } from '../../shared/bookmarks'
import type { ChromeBackdrop } from '../../shared/chrome-theme'
import { IPC } from '../../shared/ipc'
import {
  clampBoundsToWorkArea,
  computeUnmaximizedDragAnchor,
  computeWindowDragBounds,
  hitChromeContextMenuTarget,
  resolveSystemContextMenuClientPoint,
  type WindowDragPhase,
  type WindowDragState
} from '../../shared/sidebar-geometry'
import type { OverlayMode } from '../../shared/types'
import type { AgentBarView } from './agent-bar-view'
import type { DownloadToastView } from './download-toast-view'
import type { ExternalPromptView } from './external-prompt-view'
import type { PromptView } from './prompt-view'
import { uiView, uiWindow } from './ui-view'
import { startNativeWindowsDrag, WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE } from './win32-drag'

export const PAD = 8
export const DARK_WINDOW_BG = '#09090b'

const mac = process.platform === 'darwin'
export const TRAFFIC_LIGHTS = { x: 13, y: 16 }
/** Electron doesn't report the button group's width. From macOS 26 (Darwin 25), apps built with its SDK space the buttons 23pt apart instead of 20. */
export const TRAFFIC_LIGHTS_WIDTH = Number(release().split('.')[0]) >= 25 ? 60 : 54
const SUPPORTS_DWM_BACKDROP = process.platform === 'win32' && Number(release().split('.')[2] ?? 0) >= 22621
export const CAPTION_H = mac ? 0 : TOP_TOOLBAR_HEIGHT
/** The UI's --text (base.css). */
export const captionSymbols = (dark: boolean): string => (dark ? '#f1eff6' : '#1d1b22')

export interface ViewSlot {
  view: View
  rect: Rectangle
}

function onSomeDisplay(r: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea: a }) => {
    const w = Math.min(r.x + (r.width ?? 0), a.x + a.width) - Math.max(r.x, a.x)
    const h = Math.min(r.y + (r.height ?? 0), a.y + a.height) - Math.max(r.y, a.y)
    return w >= 100 && h >= 50
  })
}

export class MainWindow {
  readonly win: BrowserWindow
  readonly overlay: WebContentsView
  overlayMode: OverlayMode = { kind: 'none' }
  private shown: View[] = []
  private overlayAttached = false
  private top: WebContentsView | undefined
  prompt: PromptView | undefined
  externalPrompt: ExternalPromptView | undefined
  agentBar: AgentBarView | undefined
  downloadToast: DownloadToastView | undefined
  /** Unset follows the system. */
  private appearance: 'light' | 'dark' | undefined
  private captionDark: boolean | undefined
  private backdrop: ChromeBackdrop = 'none'
  private pointerWatch: ((p: Point) => void) | undefined
  private pointerStops = new Map<WebContents, () => void>()
  private dockedSidebarRect: Rectangle | undefined
  private dockedTopToolbarRect: Rectangle | undefined
  private dockedBookmarkBarRect: Rectangle | undefined
  private windowDrag: WindowDragState | undefined
  private windowDragTimer: ReturnType<typeof setInterval> | undefined
  private windowDragLastCursor: Point | undefined
  private windowDragLastBounds: Rectangle | undefined
  private windowDragMouseUpOff: (() => void) | undefined
  private cachedSize: { width: number; height: number } | undefined
  private nativeSizeMove = false
  onSidebarContextMenu: (() => void) | undefined
  onTopToolbarContextMenu: (() => void) | undefined
  onBookmarkBarContextMenu: (() => void) | undefined
  onWindowDragEnd: (() => void) | undefined

  /** `background`: windows restored behind the front one. */
  constructor(bounds: Partial<Rectangle> | undefined, background = false) {
    const area = screen.getPrimaryDisplay().workArea
    if (bounds?.x !== undefined && bounds.y !== undefined && !onSomeDisplay(bounds as Rectangle)) bounds = { width: bounds.width, height: bounds.height }
    const options: Omit<BrowserWindowConstructorOptions, 'webPreferences'> = {
      width: bounds?.width ?? Math.min(1440, area.width - 80),
      height: bounds?.height ?? Math.min(920, area.height - 80),
      x: bounds?.x,
      y: bounds?.y,
      minWidth: 520,
      minHeight: 360,
      show: false,
      titleBarStyle: mac ? 'hiddenInset' : 'hidden',
      trafficLightPosition: TRAFFIC_LIGHTS
    }
    if (mac) {
      options.vibrancy = 'under-window'
      options.visualEffectState = 'active'
      options.backgroundColor = '#00000000'
    } else {
      options.backgroundColor = nativeTheme.shouldUseDarkColors ? DARK_WINDOW_BG : '#e9e7f3'
      this.captionDark = nativeTheme.shouldUseDarkColors
      options.titleBarOverlay = { color: '#00000000', symbolColor: captionSymbols(this.captionDark), height: CAPTION_H }
    }
    this.win = uiWindow('index', options)
    const updateSize = (): void => {
      if (this.win.isDestroyed()) return
      const [width, height] = this.win.getContentSize()
      this.cachedSize = { width, height }
    }
    updateSize()
    this.win.on('resize', updateSize)
    if (!mac) {
      const sync = () => this.syncCaption()
      nativeTheme.on('updated', sync)
      this.win.once('closed', () => nativeTheme.off('updated', sync))
    }
    if (process.platform === 'win32' || process.platform === 'linux') {
      // Prevent Windows/Linux from replacing docked chrome right-clicks with the native window system menu.
      const contextMenuHandlers = {
        sidebar: () => this.onSidebarContextMenu,
        bookmarkBar: () => this.onBookmarkBarContextMenu,
        topToolbar: () => this.onTopToolbarContextMenu
      }
      this.win.on('system-context-menu', (event, point) => {
        if (this.win.isDestroyed()) return
        const clientPoint = resolveSystemContextMenuClientPoint({
          rawPoint: point,
          convertedDipPoint: screen.screenToDipPoint(point),
          cursorDipPoint: screen.getCursorScreenPoint(),
          contentBounds: this.win.getContentBounds()
        })
        const target = hitChromeContextMenuTarget(
          {
            sidebar: this.dockedSidebarRect,
            bookmarkBar: this.dockedBookmarkBarRect,
            topToolbar: this.dockedTopToolbarRect
          },
          clientPoint
        )
        const getHandler = target ? contextMenuHandlers[target] : undefined
        if (!getHandler) return
        event.preventDefault()
        setTimeout(() => {
          if (!this.win.isDestroyed()) getHandler()?.()
        }, 0)
      })
    }
    this.win.setMenuBarVisibility(false)
    this.win.once('ready-to-show', () => (background ? this.win.showInactive() : this.win.show()))
    if (process.platform === 'win32') {
      this.win.hookWindowMessage(WM_ENTERSIZEMOVE, () => {
        this.nativeSizeMove = true
      })
      this.win.hookWindowMessage(WM_EXITSIZEMOVE, () => {
        if (!this.nativeSizeMove) return
        this.nativeSizeMove = false
        if (!this.win.isDestroyed()) this.onWindowDragEnd?.()
      })
    }
    this.win.on('blur', () => {
      this.nativeSizeMove = false
      this.stopWindowDrag(true)
    })

    this.overlay = uiView('overlay')
    this.overlay.setBackgroundColor('#00000000')
    this.win.once('closed', () => {
      this.stopWindowDrag(false)
      // Its pointer listeners sit on tab pages that outlive it in other windows.
      this.watchPointer(undefined)
      if (!this.overlay.webContents.isDestroyed()) this.overlay.webContents.close()
    })
  }

  sendToOverlay(channel: string, data: unknown): void {
    if (!this.overlay.webContents.isDestroyed()) this.overlay.webContents.send(channel, data)
  }

  get ui(): WebContents {
    return this.win.webContents
  }

  size(): { width: number; height: number } {
    if (this.win.isDestroyed()) return this.cachedSize ?? { width: 0, height: 0 }
    if (this.cachedSize) return this.cachedSize
    const [width, height] = this.win.getContentSize()
    this.cachedSize = { width, height }
    return this.cachedSize
  }

  isDraggingWindow(): boolean {
    return this.windowDrag !== undefined || this.nativeSizeMove
  }

  private stopWindowDrag(notifyEnd: boolean): void {
    const wasDragging = this.windowDrag !== undefined
    this.windowDrag = undefined
    this.windowDragLastCursor = undefined
    this.windowDragLastBounds = undefined
    if (this.windowDragTimer !== undefined) {
      clearInterval(this.windowDragTimer)
      this.windowDragTimer = undefined
    }
    this.windowDragMouseUpOff?.()
    this.windowDragMouseUpOff = undefined
    if (notifyEnd && wasDragging && !this.win.isDestroyed()) {
      this.onWindowDragEnd?.()
    }
  }

  private startWindowDragPolling(): void {
    if (this.windowDragTimer !== undefined) clearInterval(this.windowDragTimer)
    this.windowDragLastCursor = screen.getCursorScreenPoint()
    this.windowDragLastBounds = undefined
    const wc = this.ui
    if (!wc.isDestroyed()) {
      this.windowDragMouseUpOff?.()
      const onMouse = (_e: Electron.Event, m: Electron.MouseInputEvent): void => {
        if (m.type === 'mouseUp') this.stopWindowDrag(true)
      }
      wc.on('before-mouse-event', onMouse)
      this.windowDragMouseUpOff = () => {
        if (!wc.isDestroyed()) wc.off('before-mouse-event', onMouse)
      }
    }
    // 120Hz hardware cursor tracking keeps window movement smooth even if cursor temporarily outruns DOM pointermove.
    this.windowDragTimer = setInterval(() => {
      const drag = this.windowDrag
      if (!drag || this.win.isDestroyed() || this.win.isFullScreen()) {
        this.stopWindowDrag(false)
        return
      }
      const cursor = screen.getCursorScreenPoint()
      if (this.windowDragLastCursor && cursor.x === this.windowDragLastCursor.x && cursor.y === this.windowDragLastCursor.y) {
        return
      }
      this.windowDragLastCursor = cursor
      const { bounds, osCursorActive } = computeWindowDragBounds(drag, cursor)
      drag.osCursorActive = osCursorActive
      if (osCursorActive) {
        const prev = this.windowDragLastBounds
        if (!prev || prev.x !== bounds.x || prev.y !== bounds.y || prev.width !== bounds.width || prev.height !== bounds.height) {
          this.windowDragLastBounds = bounds
          this.win.setBounds(bounds)
        }
      }
    }, 8)
  }

  handleWindowDrag(params: { phase: WindowDragPhase; clientX?: number; clientY?: number; right?: boolean }): void {
    if (this.win.isDestroyed() || this.win.isFullScreen()) {
      this.stopWindowDrag(false)
      return
    }
    if (params.phase === 'toggleMaximize') {
      this.stopWindowDrag(false)
      if (this.win.isMaximized()) this.win.unmaximize()
      else this.win.maximize()
      return
    }
    if (params.phase === 'end') {
      this.stopWindowDrag(true)
      return
    }
    if (params.phase === 'start') {
      const cursor = screen.getCursorScreenPoint()
      let fallbackDx: number | undefined
      let fallbackDy: number | undefined
      if (this.win.isMaximized()) {
        const beforeBounds = this.win.getContentBounds()
        const workArea = screen.getDisplayNearestPoint(cursor).workArea
        this.win.unmaximize()
        const restoredBounds = this.win.getBounds()
        const { dx, dy } = computeUnmaximizedDragAnchor({
          beforeBounds,
          restoredBounds,
          clientX: params.clientX,
          clientY: params.clientY,
          right: params.right
        })
        fallbackDx = dx
        fallbackDy = dy
        const placed = clampBoundsToWorkArea(
          {
            x: Math.round(cursor.x - dx),
            y: Math.round(cursor.y - dy),
            width: restoredBounds.width,
            height: restoredBounds.height
          },
          workArea
        )
        this.win.setBounds(placed)
      }
      if (startNativeWindowsDrag(this.win)) {
        this.stopWindowDrag(false)
        return
      }
      const bounds = this.win.getBounds()
      const dx = cursor.x - bounds.x
      const dy = cursor.y - bounds.y
      this.windowDrag = {
        dx,
        dy,
        width: bounds.width,
        height: bounds.height,
        startCursorX: cursor.x,
        startCursorY: cursor.y,
        osCursorActive: false,
        startBoundsX: bounds.x,
        startBoundsY: bounds.y,
        startClientX: typeof params.clientX === 'number' && Number.isFinite(params.clientX) ? params.clientX : (fallbackDx ?? dx),
        startClientY: typeof params.clientY === 'number' && Number.isFinite(params.clientY) ? params.clientY : (fallbackDy ?? dy)
      }
      this.startWindowDragPolling()
      return
    }
    const drag = this.windowDrag
    if (!drag) return
    const cursor = screen.getCursorScreenPoint()
    this.windowDragLastCursor = cursor
    const fallbackClient =
      typeof params.clientX === 'number' && typeof params.clientY === 'number'
        ? { x: params.clientX, y: params.clientY }
        : undefined
    const { bounds, osCursorActive } = computeWindowDragBounds(drag, cursor, fallbackClient)
    drag.osCursorActive = osCursorActive
    // setBounds, not setPosition: Windows grows a moving window by a pixel at fractional scales.
    this.win.setBounds(bounds)
  }

  captionHeight(): number {
    return mac || this.win.isFullScreen() ? 0 : CAPTION_H
  }

  /** Electron shows them again at macOS's default spot, out of line with the sidebar's top bar. */
  setTrafficLights(visible: boolean, at: Point): void {
    if (!mac) return
    this.win.setWindowButtonVisibility(visible)
    if (visible) this.win.setWindowButtonPosition(at)
  }

  setAppearance(appearance: 'light' | 'dark' | undefined): void {
    this.appearance = appearance
    this.externalPrompt?.setAppearance(appearance ?? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'))
    this.syncCaption()
  }

  private opaqueBg(): string {
    const dark = this.appearance ? this.appearance === 'dark' : nativeTheme.shouldUseDarkColors
    return dark ? '#09090b' : '#e9e7f3'
  }

  /** Windows 11 Mica/Acrylic DWM backdrop on the chrome shell; macOS keeps its vibrancy path intact. */
  applyBackdrop(backdrop: ChromeBackdrop): ChromeBackdrop {
    if (this.win.isDestroyed()) return this.backdrop
    if (process.platform !== 'win32') return 'none'
    const effective: ChromeBackdrop = backdrop !== 'none' && SUPPORTS_DWM_BACKDROP ? backdrop : 'none'
    if (effective === this.backdrop) return this.backdrop
    try {
      if (effective !== 'none') {
        this.win.setBackgroundMaterial(effective)
        this.win.setBackgroundColor('#00000000')
      } else {
        this.win.setBackgroundColor(this.opaqueBg())
        this.win.setBackgroundMaterial('none')
      }
      this.backdrop = effective
    } catch {
      // Windows < 11 22H2 does not support DWM backdrop materials; silently fall back to opaque 'none'.
      this.win.setBackgroundColor(this.opaqueBg())
      this.backdrop = 'none'
    }
    return this.backdrop
  }

  private syncCaption(): void {
    if (mac || this.win.isDestroyed()) return
    const dark = this.appearance ? this.appearance === 'dark' : nativeTheme.shouldUseDarkColors
    if (dark === this.captionDark) return
    this.captionDark = dark
    this.win.setTitleBarOverlay({ symbolColor: captionSymbols(dark) })
    if (this.backdrop === 'none') this.win.setBackgroundColor(this.opaqueBg())
  }

  contentRect(
    sidebarVisible: boolean,
    sidebarWidth: number,
    right: boolean,
    fullscreenPage: boolean,
    topChrome = 0,
    topToolbarDocked = false,
    bookmarkBarDocked = false
  ): Rectangle {
    const { width, height } = this.size()
    if (fullscreenPage) {
      this.dockedSidebarRect = undefined
      this.dockedTopToolbarRect = undefined
      this.dockedBookmarkBarRect = undefined
      return { x: 0, y: 0, width, height }
    }
    this.dockedTopToolbarRect = topToolbarDocked ? { x: 0, y: 0, width, height: TOP_TOOLBAR_HEIGHT } : undefined
    const barLeft = sidebarVisible && !right ? sidebarWidth : PAD
    const barRight = sidebarVisible && right ? sidebarWidth : PAD
    const barY = topToolbarDocked ? TOP_TOOLBAR_HEIGHT : Math.max(PAD, this.captionHeight())
    this.dockedBookmarkBarRect = bookmarkBarDocked
      ? { x: barLeft, y: barY, width: Math.max(0, width - barLeft - barRight), height: BOOKMARK_BAR_HEIGHT }
      : undefined
    if (!sidebarVisible) {
      this.dockedSidebarRect = undefined
    } else {
      const sidebarX = right ? Math.max(0, width - sidebarWidth) : 0
      const sidebarY = topToolbarDocked ? TOP_TOOLBAR_HEIGHT : right ? this.captionHeight() : 0
      this.dockedSidebarRect = {
        x: sidebarX,
        y: sidebarY,
        width: sidebarWidth,
        height: Math.max(0, height - sidebarY)
      }
    }
    const side = sidebarVisible ? sidebarWidth : PAD
    const w = Math.max(100, width - side - PAD)
    const top = Math.max(PAD, topChrome > 0 ? topChrome : this.captionHeight())
    return { x: right ? PAD : side, y: top, width: w, height: Math.max(100, height - top - PAD) }
  }

  show(slots: ViewSlot[]): void {
    const next = slots.map((s) => s.view)
    for (const v of this.shown) if (!next.includes(v)) this.win.contentView.removeChildView(v)
    for (const s of slots) {
      if (!this.shown.includes(s.view)) this.win.contentView.addChildView(s.view)
      s.view.setBounds(s.rect)
    }
    this.shown = next
    if (this.overlayAttached) this.raiseOverlay()
    else {
      if (this.top) this.win.contentView.addChildView(this.top)
      this.prompt?.raise()
    }
    this.agentBar?.raise()
    this.externalPrompt?.raise()
    this.downloadToast?.raise()
    this.listenForPointer()
  }

  setTop(view: WebContentsView | undefined, rect?: Rectangle): void {
    if (this.top && this.top !== view) this.win.contentView.removeChildView(this.top)
    this.top = view
    if (!view) {
      this.prunePointerStops()
      return
    }
    if (rect) view.setBounds(rect)
    this.win.contentView.addChildView(view)
    this.prompt?.raise()
    this.agentBar?.raise()
    this.externalPrompt?.raise()
    this.downloadToast?.raise()
    this.listenForPointer()
  }

  /** In window coordinates, from mouse events in its own views: on Wayland, `screen` knows neither the cursor nor the window. */
  watchPointer(onMove: ((p: Point) => void) | undefined): void {
    for (const stop of this.pointerStops.values()) stop()
    this.pointerStops.clear()
    this.pointerWatch = onMove
    this.listenForPointer()
  }

  private prunePointerStops(active?: Set<WebContents>): void {
    if (!this.pointerStops.size) return
    if (!active) {
      active = new Set<WebContents>()
      if (!this.ui.isDestroyed()) active.add(this.ui)
      const collect = (views: View[]): void => {
        for (const view of views) {
          if (view instanceof WebContentsView && !view.webContents.isDestroyed()) active!.add(view.webContents)
          collect(view.children)
        }
      }
      if (!this.win.isDestroyed()) collect(this.win.contentView.children)
    }
    for (const [wc, stop] of this.pointerStops) {
      if (active.has(wc)) continue
      stop()
      this.pointerStops.delete(wc)
    }
  }

  private listenForPointer(): void {
    if (!this.pointerWatch || this.win.isDestroyed()) return
    const active = new Set<WebContents>()
    const listen = (wc: WebContents, origin: () => Point): void => {
      if (wc.isDestroyed()) return
      active.add(wc)
      if (this.pointerStops.has(wc)) return
      const onMouse = (_e: Electron.Event, m: Electron.MouseInputEvent): void => {
        if (m.type === 'mouseLeave') {
          if (this.win.isDestroyed()) return
          try {
            const cursor = screen.getCursorScreenPoint()
            const bounds = this.win.getContentBounds()
            if (bounds.width > 0 && bounds.height > 0) {
              const px = cursor.x - bounds.x
              const py = cursor.y - bounds.y
              const outsideWindow = px < 0 || px >= bounds.width || py < 0 || py >= bounds.height
              const inCaptionStrip = !mac && this.captionHeight() > 0 && px >= bounds.width - 140 && py >= 0 && py < this.captionHeight()
              if (outsideWindow || inCaptionStrip) {
                this.pointerWatch?.({ x: px, y: py })
              }
            }
          } catch {
            // Wayland / headless environments may not expose cursor screen coordinates.
          }
          return
        }
        const o = origin()
        this.pointerWatch?.({ x: o.x + m.x, y: o.y + m.y })
      }
      const onDestroyed = (): void => {
        this.pointerStops.delete(wc)
      }
      wc.on('before-mouse-event', onMouse)
      wc.once('destroyed', onDestroyed)
      this.pointerStops.set(wc, () => {
        if (wc.isDestroyed()) return
        wc.off('before-mouse-event', onMouse)
        wc.off('destroyed', onDestroyed)
      })
    }
    const walk = (views: View[], origin: () => Point): void => {
      for (const view of views) {
        const at = (): Point => {
          const o = origin()
          const b = view.getBounds()
          return { x: o.x + b.x, y: o.y + b.y }
        }
        if (view instanceof WebContentsView) listen(view.webContents, at)
        walk(view.children, at)
      }
    }
    listen(this.ui, () => ({ x: 0, y: 0 }))
    walk(this.win.contentView.children, () => ({ x: 0, y: 0 }))
    this.prunePointerStops(active)
  }

  detach(view: View): void {
    if (this.shown.includes(view)) {
      this.win.contentView.removeChildView(view)
      this.shown = this.shown.filter((v) => v !== view)
      this.prunePointerStops()
    }
  }

  /** <browser-action-list> measures its anchor inside the view showing the sidebar, not the window. */
  sidebarOrigin(): Point {
    if (this.overlayMode.kind !== 'sidebar') return { x: 0, y: 0 }
    const { x, y } = this.overlay.getBounds()
    return { x, y }
  }

  isShown(view: View): boolean {
    return this.shown.includes(view)
  }

  setOverlay(mode: OverlayMode, rect: Rectangle | undefined): void {
    this.applyOverlay(mode, rect, true)
  }

  updateOverlayBounds(mode: OverlayMode, rect: Rectangle | undefined): void {
    this.applyOverlay(mode, rect, false)
  }

  private applyOverlay(mode: OverlayMode, rect: Rectangle | undefined, notify: boolean): void {
    this.overlayMode = mode
    if (notify) this.sendToOverlay(IPC.overlay, mode)
    if (mode.kind === 'none' || !rect) {
      if (this.overlayAttached) {
        this.win.contentView.removeChildView(this.overlay)
        this.overlayAttached = false
        this.prunePointerStops()
      }
      return
    }
    this.overlay.setBounds(rect)
    this.overlayAttached = true
    this.raiseOverlay()
    if (notify) {
      const keepFocus = mode.kind === 'sidebar' || mode.kind === 'notice' || mode.kind === 'peek' || mode.kind === 'split-drop' || mode.kind === 'tour'
      if (!keepFocus && !this.externalPrompt?.visible) this.overlay.webContents.focus()
    }
  }

  private raiseOverlay(): void {
    // Re-adding an existing child moves it to the top.
    this.win.contentView.addChildView(this.overlay)
    if (this.top) this.win.contentView.addChildView(this.top)
    this.prompt?.raise()
    this.agentBar?.raise()
    this.externalPrompt?.raise()
    this.downloadToast?.raise()
    this.listenForPointer()
  }
}
