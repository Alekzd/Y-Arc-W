import { MenuItem, screen, session, type BaseWindow, type BrowserWindow, type ContextMenuParams, type Extension, type Menu, type Point, type Rectangle, type Session, type WebContents } from 'electron'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { installChromeWebStore, uninstallExtension, updateExtensions } from 'electron-chrome-web-store'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { clampPopupPosition, isPointInAnchorRect, placeExtensionPopup, resolvePopupResize, type PopupSize } from '../../shared/popup-geometry'
import type { ID } from '../../shared/types'
import type { Browser } from '../browser'
import { NetRules } from './declarative-net-request'
import { ExtensionGrants, extensionRequestsUserScripts, type Grant } from './extension-grants'
import { UserScripts } from './user-scripts'
import { listenBeforeSendHeaders, type ProfileRuntime } from '../core/profiles'
import type { LiveTab } from '../core/tab'

const UPDATE_EVERY = 5 * 3600_000

/** electron-chrome-extensions 4.10 keeps runtime grants in a private map; reaching it is the only way to restore them. */
type LibraryInternals = { api?: { permissions?: { permissionMap?: Map<string, Grant> } } }
/** The library's PopupView, which it doesn't export. */
type Popup = {
  parent?: BaseWindow
  browserWindow?: BrowserWindow
  anchorRect?: Rectangle
  alignment?: string
  blurredOnAnchor?: boolean
  on(event: 'will-move', listener: (position: Point) => void): void
  on(event: 'will-resize', listener: (size: PopupSize) => void): void
  on(event: 'will-blur-close', listener: () => void): void
}
type ActionMenu = { menu: Menu; extensionId: string; anchorRect: Rectangle; sender?: WebContents }

interface ProfileExtensions {
  library: ElectronChromeExtensions
  session: Session
  folder: string
  grants: ExtensionGrants
  rules: NetRules
  userScripts: UserScripts
  refresh: (unloadedId?: string) => void
  updateTimeout?: NodeJS.Timeout
  updateInterval?: NodeJS.Timeout
}

export class Extensions {
  private byProfile = new Map<ID, ProfileExtensions>()
  private selecting = false
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  /** <browser-action-list> in the UI needs crx:// there. */
  static prepareUiSession(): void {
    ElectronChromeExtensions.handleCRXProtocol(session.defaultSession)
  }

  async setup(rt: ProfileRuntime): Promise<void> {
    const b = this.browser
    const folder = join(b.profiles.dir(rt.id), 'Extensions')
    const profile = b.store.profile(rt.id)
    // A profile from before pins starts with every extension it has pinned: decided before any loads, so one loaded or a pin changed meanwhile isn't overwritten.
    if (profile && !profile.pinnedExtensions) {
      profile.pinnedExtensions = installedIds(folder)
      b.store.save()
    }
    const grants = new ExtensionGrants(join(b.profiles.dir(rt.id), 'extension-permissions.json'))
    const rules = new NetRules(
      rt.session,
      join(b.profiles.dir(rt.id), 'Extension Rules'),
      (wanted) => listenBeforeSendHeaders(rt.session, wanted ? (details, headers) => rules.requestHeaders(details, headers) : undefined),
      (id) => grants.get(id)?.origins ?? []
    )
    const userScripts = new UserScripts(rt.session, join(b.profiles.dir(rt.id), 'User Scripts'), grants, (wc) => b.activeTab()?.wc === wc)
    // Before the library's preload, which freezes `chrome`.
    const dnrPreload = join(__dirname, '../preload/extension-dnr.js')
    rt.session.registerPreloadScript({ id: 'yarc-dnr', type: 'frame', filePath: dnrPreload })
    rt.session.registerPreloadScript({ id: 'yarc-dnr-sw', type: 'service-worker', filePath: dnrPreload })
    const userScriptsPreload = join(__dirname, '../preload/extension-user-scripts.js')
    rt.session.registerPreloadScript({ id: 'yarc-user-scripts', type: 'frame', filePath: userScriptsPreload })
    rt.session.registerPreloadScript({ id: 'yarc-user-scripts-sw', type: 'service-worker', filePath: userScriptsPreload })
    const ext = new ElectronChromeExtensions({
      session: rt.session,
      createTab: async (details) => {
        const requested = typeof details.url === 'string' ? details.url.trim() : ''
        if (/^chrome:\/\/extensions(?:\/|\?|$)/i.test(requested)) {
          const focusId = URL.parse(requested)?.searchParams.get('id') || undefined
          b.setOverlay({ kind: 'settings', section: 'extensions', extensionId: focusId })
          const active = b.activeTab()
          if (active && !active.destroyed) return [active.wc, b.window.win]
          throw new Error('Opened YARC Extensions Settings')
        }
        const item = b.tabs.newTab(details.url || 'about:blank', { activate: details.active !== false })
        const tab = b.liveFor(item)
        return [tab.wc, b.window.win]
      },
      // Also an echo of our own selectTab: acting on it recursed until the stack overflowed when the tab's window had closed.
      selectTab: (wc) => {
        if (this.selecting) return
        const id = b.itemIdFor(wc)
        if (id) b.activate(id)
      },
      removeTab: (wc) => {
        // The extension store also echoes WebContents destruction during our own tab close.
        if (wc.isDestroyed()) return
        const id = b.itemIdFor(wc)
        if (id) b.tabs.close(id)
      },
      createWindow: async (details) => {
        const url = Array.isArray(details.url) ? details.url[0] : details.url
        return b.openLittle(url).win
      },
      removeWindow: (win) => {
        if (!win.isDestroyed() && !b.isMainWindow(win)) win.close()
      },
      // As the library does without this hook, every request is granted; here it's also remembered.
      requestPermissions: async (extension, request) => {
        grants.add(extension, request)
        if (request.permissions?.includes('userScripts')) {
          userScripts.setAllowed(extension.id, true)
          this.byProfile.get(rt.id)?.refresh()
        }
        return true
      }
    })
    // After the library's own listener, which resets an extension's grants to its manifest.
    const granted = (ext as unknown as LibraryInternals).api?.permissions?.permissionMap
    rt.session.extensions.on('extension-loaded', (_e, extension) => grants.restore(granted?.get(extension.id), extension.id))
    ext.on('browser-action-popup-created', (popup: Popup) => {
      const parentWin = popup.parent
      const popupWin = popup.browserWindow
      if (parentWin && !parentWin.isDestroyed() && popupWin && !popupWin.isDestroyed()) {
        b.setExtensionPopupOpen(parentWin, true)
        popupWin.once('closed', () => b.setExtensionPopupOpen(parentWin, false))
      }
      let lastGoodSize: PopupSize | undefined
      popup.on('will-blur-close', () => {
        const parent = popup.parent
        if (!parent || parent.isDestroyed() || !popup.anchorRect) return
        const origin = b.sidebarOrigin(parent) ?? { x: 0, y: 0 }
        const cursor = screen.getCursorScreenPoint()
        popup.blurredOnAnchor = isPointInAnchorRect(cursor, parent.getContentBounds(), popup.anchorRect, origin)
      })
      popup.on('will-resize', (size: PopupSize) => {
        const resolved = resolvePopupResize(size, lastGoodSize)
        lastGoodSize = resolved.nextLastGood
        size.width = resolved.width
        size.height = resolved.height
      })
      popup.on('will-move', (position: Point) => {
        const parent = popup.parent
        if (!parent || parent.isDestroyed()) return
        const origin = b.sidebarOrigin(parent) ?? { x: 0, y: 0 }
        const contentBounds = parent.getContentBounds()
        const viewBounds = popup.browserWindow && !popup.browserWindow.isDestroyed() ? popup.browserWindow.getBounds() : undefined
        const popupSize = lastGoodSize ?? (viewBounds ? { width: viewBounds.width, height: viewBounds.height } : { width: 360, height: 480 })
        const workArea = screen.getDisplayMatching(contentBounds).workArea
        const placed = popup.anchorRect
          ? placeExtensionPopup({
              contentBounds,
              anchorRect: popup.anchorRect,
              origin,
              popupSize,
              alignment: popup.alignment,
              workArea
            })
          : clampPopupPosition({ x: position.x + origin.x, y: position.y + origin.y }, popupSize, workArea)
        position.x = placed.x
        position.y = placed.y
      })
    })
    ext.on('browser-action-context-menu', ({ menu, extensionId, anchorRect, sender }: ActionMenu) => {
      const clickedWindow = (sender && b.windowOf(sender)) ?? b.window
      const pinned = b.store.profile(rt.id)?.pinnedExtensions?.includes(extensionId) ?? false
      menu.append(new MenuItem({ type: 'separator' }))
      menu.append(new MenuItem({ label: pinned ? 'Unpin' : 'Pin', click: () => b.setExtensionPin(rt.id, extensionId, !pinned) }))
      const fromOverlay = sender === clickedWindow.overlay.webContents
      const origin = fromOverlay ? (b.sidebarOrigin(clickedWindow.win) ?? { x: 0, y: 0 }) : { x: 0, y: 0 }
      menu.popup({ window: clickedWindow.win, x: Math.floor(anchorRect.x + origin.x), y: Math.floor(anchorRect.y + anchorRect.height + origin.y) })
    })
    const refresh = (unloadedId?: string) => {
      b.extensionList[rt.id] = rt.session.extensions
        .getAllExtensions()
        .filter((extension) => extension.id !== unloadedId)
        .map((extension) => {
          const requestsUserScripts = extensionRequestsUserScripts(extension)
          return {
            id: extension.id,
            name: extension.name,
            optionsUrl: optionsUrl(extension),
            ...(requestsUserScripts ? { requestsUserScripts: true, userScriptsAllowed: grants.isUserScriptsAllowed(extension) } : {})
          }
        })
      this.syncUpdateTimers(rt.id)
      b.emitSoon()
    }
    this.byProfile.set(rt.id, { library: ext, session: rt.session, folder, grants, rules, userScripts, refresh })
    // After the library's own listener, which resets an extension's grants to its manifest.
    // And after the library's preload (registered above), so `chrome` already has its APIs to copy.
    const filePath = join(__dirname, '../preload/extension-browser.js')
    rt.session.registerPreloadScript({ id: 'yarc-browser-namespace', type: 'frame', filePath })
    rt.session.registerPreloadScript({ id: 'yarc-browser-namespace-sw', type: 'service-worker', filePath })
    rt.session.extensions.on('extension-loaded', () => refresh())
    // Electron still lists an extension while it emits extension-unloaded for it.
    rt.session.extensions.on('extension-unloaded', (_event, unloaded) => refresh(unloaded.id))
    try {
      await installChromeWebStore({
        session: rt.session,
        extensionsPath: folder,
        // The library's own updater only tracks one session; we update each profile ourselves.
        autoUpdate: false
      })
    } catch (err) {
      console.error('[extensions] web store setup failed', err)
    }
    refresh()
  }

  private clearProfileTimers(profile: ProfileExtensions): void {
    if (profile.updateTimeout) {
      clearTimeout(profile.updateTimeout)
      profile.updateTimeout = undefined
    }
    if (profile.updateInterval) {
      clearInterval(profile.updateInterval)
      profile.updateInterval = undefined
    }
  }

  private syncUpdateTimers(profileId: ID): void {
    const profile = this.byProfile.get(profileId)
    if (!profile) return
    const count = this.browser.extensionList[profileId]?.length ?? 0
    if (count === 0) return this.clearProfileTimers(profile)
    if (profile.updateTimeout || profile.updateInterval) return
    const update = () => updateExtensions(profile.session).catch((err: unknown) => console.warn('[extensions] update failed', err))
    profile.updateTimeout = setTimeout(update, 60_000).unref()
    profile.updateInterval = setInterval(update, UPDATE_EVERY).unref()
  }

  teardown(profileId: ID): void {
    const profile = this.byProfile.get(profileId)
    if (!profile) return
    this.clearProfileTimers(profile)
    this.byProfile.delete(profileId)
  }

  dispose(): void {
    for (const profile of this.byProfile.values()) this.clearProfileTimers(profile)
    this.byProfile.clear()
  }

  setUserScriptsAllowed(profileId: ID, extensionId: string, allowed: boolean): void {
    const profile = this.byProfile.get(profileId)
    if (!profile) return
    profile.userScripts.setAllowed(extensionId, allowed)
    profile.refresh()
  }

  async remove(profileId: ID, extensionId: string): Promise<void> {
    const profile = this.byProfile.get(profileId)
    if (!profile) return
    await uninstallExtension(extensionId, { session: profile.session, extensionsPath: profile.folder })
    this.browser.setExtensionPin(profileId, extensionId, false)
    profile.grants.forget(extensionId)
    await profile.rules.forget(extensionId)
    await profile.userScripts.forget(extensionId)
    await profile.session.clearStorageData({ origin: `chrome-extension://${extensionId}` })
  }

  /** The library makes a tab it adds the active one when its own active tab is gone; YARC selects tabs itself (`activate`). */
  addTab(tab: LiveTab, win: BaseWindow): void {
    this.selecting = true
    try {
      this.byProfile.get(tab.profileId)?.library.addTab(tab.wc, win)
    } finally {
      this.selecting = false
    }
  }

  selectTab(tab: LiveTab): void {
    const ext = this.byProfile.get(tab.profileId)?.library
    if (!ext) return
    this.selecting = true
    try {
      ext.selectTab(tab.wc)
    } finally {
      this.selecting = false
    }
  }

  /** Call it before YARC knows the tab as an item: the library's removeTab callback closes the item. */
  moveTab(tab: LiveTab, win: BaseWindow): void {
    const ext = this.byProfile.get(tab.profileId)?.library
    if (!ext) return
    ext.removeTab(tab.wc)
    this.addTab(tab, win)
  }

  contextMenuItems(tab: LiveTab, params: ContextMenuParams): MenuItem[] {
    return this.byProfile.get(tab.profileId)?.library.getContextMenuItems(tab.wc, params) ?? []
  }
}

function optionsUrl(extension: Extension): string | undefined {
  const page = extension.manifest.options_ui?.page || extension.manifest.options_page
  return typeof page === 'string' && URL.canParse(page, extension.url) ? new URL(page, extension.url).href : undefined
}

/** The ids in a profile's Extensions folder (`<id>/<version>/`), read without loading any. */
function installedIds(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}
