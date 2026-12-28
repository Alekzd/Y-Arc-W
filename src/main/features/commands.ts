// What every shortcut, command and UI action does.
import { app, dialog, nativeTheme, type Event, type Input, type Menu, type WebContents } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Action } from '../../shared/actions'
import { normalizeHexColor, validateSeaPhase, validateSpaceChromeTheme } from '../../shared/chrome-theme'
import { IPC } from '../../shared/ipc'
import { markGetStartedUsed } from '../../shared/get-started'
import { commandForInput, isPageOverrideableInput, type CommandId } from '../../shared/keymap'
import { validSettingsPatch } from '../../shared/settings'
import { normalizeCompactModePolicy } from '../../shared/sidebar-geometry'
import { MAX_PANES, resizeGroup, splitOf } from '../../shared/split'
import { findCanvas, findFolder, findItem, spaceItems, visibleSpaceItems } from '../../shared/tree'
import type { ID } from '../../shared/types'
import type { Browser } from '../browser'
import { openInChrome } from '../core/chrome'
import { showDevToolsPanel } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
import { importChoices, runImport } from '../importers'
import { finishOnboarding, importForWelcome } from './onboarding'
import { bookmarksHtml } from './export-files'
import { exportEverything } from './export-everything'
import { FLOATING_DEMO_URL } from './floating-demo'
import { buildAppMenu, buildCanvasMenu, buildFolderMenu, buildItemMenu, buildSpaceMenu, buildSplitMenu, buildTopToolbarMenu, confirmDeleteCanvas } from './menus'
import { openLocalFile, runPageAction, savePageAs } from './page-actions'
import { applyCompactPolicy, setViewCompact } from './window-state'

const isMac = process.platform === 'darwin'

/** Find on a canvas goes to its own page, which searches the board's texts. */
const CANVAS_FIND_OPS = { find: 'open', findNext: 'next', findPrev: 'previous' } as const

const COMMAND_ACTIONS: Partial<Record<CommandId, Action>> = {
  newTab: { type: 'overlay', mode: { kind: 'command', target: 'tab' } },
  splitAdd: { type: 'overlay', mode: { kind: 'command', target: 'split' } },
  find: { type: 'overlay', mode: { kind: 'find' } },
  history: { type: 'overlay', mode: { kind: 'library', tab: 'history' } },
  downloads: { type: 'openDownloads' },
  library: { type: 'overlay', mode: { kind: 'library', tab: 'archive' } },
  settings: { type: 'overlay', mode: { kind: 'settings' } },
  shortcutsSettings: { type: 'overlay', mode: { kind: 'settings', section: 'shortcuts' } },
  trafficControl: { type: 'overlay', mode: { kind: 'settings', section: 'traffic' } },
  historySync: { type: 'overlay', mode: { kind: 'settings', section: 'sync' } },
  agentSettings: { type: 'overlay', mode: { kind: 'settings', section: 'agents' } },
  newSpace: { type: 'overlay', mode: { kind: 'space-editor' } },
  tour: { type: 'startTour' },
  toggleSidebar: { type: 'toggleSidebar' },
  copyUrl: { type: 'copyUrl' },
  copyUrlMarkdown: { type: 'copyUrl', markdown: true },
  littleArc: { type: 'littleArc' },
  reopenClosed: { type: 'reopenClosed' },
  clearToday: { type: 'clearToday' },
  tidyToday: { type: 'tidyToday' },
  undoTidyToday: { type: 'undoTidyToday' },
  showStart: { type: 'showStart' },
  nextSpace: { type: 'switchSpaceRelative', delta: 1 },
  prevSpace: { type: 'switchSpaceRelative', delta: -1 },
  splitClose: { type: 'unsplit' },
  devtools: { type: 'devtools' },
  devtoolsConsole: { type: 'devtoolsConsole' },
  toggleFullscreen: { type: 'toggleFullscreen' },
  print: { type: 'print' },
  savePage: { type: 'savePage' },
  viewSource: { type: 'viewSource' },
  openFile: { type: 'openFile' },
  reload: { type: 'reload' },
  hardReload: { type: 'reload', hard: true },
  stop: { type: 'stop' },
  back: { type: 'back' },
  forward: { type: 'forward' },
  zoomIn: { type: 'zoom', delta: 1 },
  zoomOut: { type: 'zoom', delta: -1 },
  zoomReset: { type: 'zoom', delta: 0 },
  newFolder: { type: 'newFolder' },
  newLiveFolder: { type: 'overlay', mode: { kind: 'live-folder' } },
  openInChrome: { type: 'openInChrome' },
  importArc: { type: 'import', source: 'arc' },
  importZen: { type: 'import', source: 'zen' },
  importChrome: { type: 'import', source: 'chrome' },
  exportBookmarks: { type: 'exportBookmarks' },
  exportEverything: { type: 'exportEverything' },
  extensions: { type: 'extensionsStore' },
  openExtensionsManager: { type: 'overlay', mode: { kind: 'settings', section: 'extensions' } },
  bendSite: { type: 'bend', op: 'new' },
  zapSomething: { type: 'bend', op: 'zapSomething' },
  allBends: { type: 'overlay', mode: { kind: 'library', tab: 'bends' } },
  reloadWithoutBends: { type: 'bend', op: 'reloadWithout' },
  bookmarkCurrent: { type: 'bookmarkToggleCurrent' }
}

async function exportBookmarks(browser: Browser): Promise<void> {
  const state = (browser.main ?? browser).state
  const defaultPath = join(app.getPath('downloads'), `YARC bookmarks ${new Date().toISOString().slice(0, 10)}.html`)
  const { canceled, filePath } = await dialog.showSaveDialog(browser.window.win, { defaultPath, filters: [{ name: 'Bookmarks', extensions: ['html'] }] })
  if (canceled || !filePath) return
  try {
    const exported = state.spaces.length
    await writeFile(filePath, bookmarksHtml(state))
    browser.toast(`Exported ${exported === 1 ? '1 space' : `${exported} spaces`} as bookmarks`)
  } catch (err) {
    browser.toast(`Export failed: ${(err as Error).message}`)
  }
}

async function floatingPlayerDemo(browser: Browser): Promise<void> {
  if (!browser.state.settings.floatVideos) return browser.toast('Turn on floating videos in Settings first')
  const from = browser.space.activeItemId
  const demo = browser.tabs.newTab(FLOATING_DEMO_URL)
  demo.title = 'Floating Player Demo'
  const tab = browser.live.get(demo.id)
  for (let attempt = 0; attempt < 50 && tab && !tab.playing && !tab.destroyed; attempt++) await sleep(100)
  if (!tab?.playing || browser.space.activeItemId !== demo.id) return
  await sleep(1200)
  if (browser.space.activeItemId !== demo.id) return
  if (from && findItem(browser.state, from)) browser.activate(from)
  else browser.toast('Switch to another tab to see the video float')
}

/** Chromium drops a view's key-ups after a key-down the browser handled, until its next key-down: send one so releasing Ctrl gets through. */
function letSwitcherSeeRelease(browser: Browser): void {
  const window = browser.cur
  const overlay = window.main.overlay.webContents
  setImmediate(() => {
    if (window.switcher && !overlay.isDestroyed()) overlay.sendInputEvent({ type: 'keyDown', keyCode: 'Control', modifiers: ['control'] })
  })
}

export function handleInput(browser: Browser, event: Event, input: Input, fromPage = false, sourceWc?: WebContents): void {
  if (browser.cur.switcher && input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta')) {
    const target = browser.cur.switcher.order[browser.cur.switcher.index]
    browser.cur.switcher = undefined
    browser.setOverlay({ kind: 'none' }, false)
    if (target) browser.activate(target)
    return
  }
  if (input.isComposing || input.key === 'Process') return
  if (browser.recordingShortcut) return
  if (input.type === 'keyDown' && input.key === 'Escape') {
    if (browser.panelInFront()) {
      event.preventDefault()
      const mode = browser.window.overlayMode
      if (mode.kind === 'bend-editor' && mode.picking) return browser.setOverlay({ ...mode, picking: false, repick: undefined })
      if (mode.kind === 'onboarding') return finishOnboarding(browser, false)
      browser.setOverlay({ kind: 'none' })
      browser.setTopToolbarRevealed(false)
      return
    }
    if (browser.cur.topToolbarRevealed && !browser.cur.topToolbarPinned && !browser.cur.topToolbarMenuOpen) {
      event.preventDefault()
      browser.setTopToolbarRevealed(false)
      return
    }
    if (browser.window.overlayMode.kind === 'sidebar' && browser.cur.sidebarReveal && !browser.cur.sidebarPinned && !browser.cur.sidebarMenuOpen) {
      event.preventDefault()
      browser.setSidebarReveal(false)
      browser.focusWhatIsShown()
      return
    }
    const active = browser.activeTab()
    if (active?.wc.isLoading()) {
      event.preventDefault()
      active.wc.stop()
      return
    }
  }
  const cmd = commandForInput(input, isMac, browser.state.settings.shortcuts)
  if (!cmd) return
  if (cmd === 'back' || cmd === 'forward') {
    if (input.isAutoRepeat || !browser.cur.navDedupe.accept({ source: 'keyboard', dir: cmd })) return event.preventDefault()
  }
  if (fromPage && isPageOverrideableInput(cmd, input)) {
    if (sourceWc && !sourceWc.isDestroyed()) {
      const targetWin = browser.cur
      browser.armPendingPageKey(sourceWc, input, () => {
        if (targetWin?.open) browser.inWin(targetWin, () => runCommand(browser, cmd))
      })
    }
    return
  }
  event.preventDefault()
  runCommand(browser, cmd)
}

// DevTools binds these keys itself: its own search, element picker and panel history.
const DEVTOOLS_OWN_KEYS = new Set<CommandId>(['find', 'findNext', 'findPrev', 'copyUrl', 'back', 'forward'])

export function handleDevtoolsInput(browser: Browser, event: Event, input: Input): void {
  if (browser.cur.switcher && input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta')) {
    return handleInput(browser, event, input)
  }
  if (input.isComposing || input.key === 'Process') return
  const cmd = commandForInput(input, isMac, browser.state.settings.shortcuts)
  if (cmd && DEVTOOLS_OWN_KEYS.has(cmd as CommandId)) return
  handleInput(browser, event, input)
}

export function runCommand(browser: Browser, cmd: CommandId | string): void {
  if (markGetStartedUsed(browser.state, cmd)) browser.changed()
  const tab = browser.activeTab()
  const canvasId = tab ? undefined : browser.space.activeItemId
  if (canvasId && cmd in CANVAS_FIND_OPS && findCanvas(browser.state, canvasId)) return browser.canvases.find(canvasId, CANVAS_FIND_OPS[cmd as keyof typeof CANVAS_FIND_OPS])
  const findsWithNoPageToSearch = cmd === 'find' && !tab
  if (findsWithNoPageToSearch) return
  const action = Object.hasOwn(COMMAND_ACTIONS, cmd) && COMMAND_ACTIONS[cmd as CommandId]
  if (action) return void browser.dispatch(action)
  const space = browser.space
  const num = /^(space|tab)(\d)$/.exec(cmd)
  if (num) {
    const index = Number(num[2]) - 1
    if (num[1] === 'space') {
      const numbered = browser.state.spaces[index]
      if (numbered) void browser.dispatch({ type: 'switchSpace', id: numbered.id })
    } else {
      const items = visibleSpaceItems(browser.state, space, browser.live)
      const item = cmd === 'tab9' ? items[items.length - 1] : items[index]
      if (item) browser.activate(item.id)
    }
    return
  }
  switch (cmd as CommandId) {
    case 'editUrl': {
      // The command bar replaces Peek; edit the Peek page's URL as a real tab.
      const expanded = browser.cur.peek ? browser.expandPeek() : undefined
      return browser.setOverlay({ kind: 'command', target: 'current', editCurrent: true, initial: (expanded ?? tab)?.wc.getURL() ?? '' })
    }
    case 'newWindow':
      return browser.openNewWindow()
    case 'newIncognitoWindow':
      return void browser.openIncognito()
    case 'closeTab':
      if (browser.cur.peek) return browser.closePeek()
      if (space.activeItemId) {
        if (browser.work.getCanvasMeta(space.profileId, space.activeItemId)) {
          space.activeItemId = undefined
          browser.relayout()
          browser.focusWhatIsShown()
          return
        }
        void browser.tabs.close(space.activeItemId)
      }
      return
    case 'togglePin':
      if (browser.cur.peek) return
      if (space.activeItemId) browser.tabs.togglePin(space.activeItemId)
      return
    case 'muteTab':
      if (tab) {
        tab.wc.setAudioMuted(!tab.wc.isAudioMuted())
        if (browser.media.floating.tabId === tab.itemId) browser.media.floating.update()
        browser.emitSoon()
      }
      return
    case 'unloadTab':
      if (browser.cur.peek) return
      if (space.activeItemId && findItem(browser.state, space.activeItemId)) void browser.tabs.unload(space.activeItemId)
      return
    case 'flipSplit':
      if (browser.cur.peek) return
      if (space.activeItemId) browser.splits.flipSplit(space.activeItemId)
      return
    case 'nextTab':
    case 'prevTab': {
      const items = visibleSpaceItems(browser.state, space, browser.live)
      if (!items.length) return
      const index = items.findIndex((item) => item.id === space.activeItemId)
      const nextIndex = index < 0 ? (cmd === 'nextTab' ? 0 : items.length - 1) : (index + (cmd === 'nextTab' ? 1 : -1) + items.length) % items.length
      return browser.activate(items[nextIndex].id)
    }
    case 'switcherNext':
    case 'switcherPrev': {
      const ids = new Set(spaceItems(browser.state, space).map((item) => item.id))
      if (!browser.cur.switcher) {
        const order = [...browser.tabs.mru.filter((id) => ids.has(id)), ...[...ids].filter((id) => !browser.tabs.mru.includes(id))]
        if (order.length < 2) return
        browser.cur.switcher = { order, index: cmd === 'switcherNext' ? 1 : order.length - 1 }
      } else {
        const count = browser.cur.switcher.order.length
        browser.cur.switcher.index = (browser.cur.switcher.index + (cmd === 'switcherNext' ? 1 : -1) + count) % count
      }
      const switcher = browser.cur.switcher
      browser.setOverlay({ kind: 'switcher', order: switcher.order, index: switcher.index })
      browser.cur.switcher = switcher
      letSwitcherSeeRelease(browser)
      return
    }
    case 'findNext':
    case 'findPrev': {
      const step = cmd === 'findNext' ? 1 : -1
      if (browser.window.overlayMode.kind !== 'find') {
        if (!tab) return
        browser.setOverlay({ kind: 'find' })
        setImmediate(() => {
          if (browser.window.overlayMode.kind === 'find') {
            browser.window.sendToOverlay(IPC.find, { step })
          }
        })
        return
      }
      browser.window.sendToOverlay(IPC.find, { step })
      return
    }
    case 'duplicate':
      if (browser.cur.peek) {
        if (tab) browser.tabs.newTab(tab.wc.getURL())
        return
      }
      if (space.activeItemId) return void browser.dispatch({ type: 'duplicate', id: space.activeItemId })
      if (tab) browser.tabs.newTab(tab.wc.getURL())
      return
    case 'resetToSaved':
      if (browser.cur.peek) return
      if (space.activeItemId) browser.tabs.resetToSaved(space.activeItemId)
      return
    case 'splitSeparate':
      if (browser.cur.peek) return
      if (space.activeItemId) browser.splits.separateFromSplit(space.activeItemId)
      return
    case 'focusPage':
      return void tab?.wc.focus()
    case 'setDefaultBrowser':
      return browser.makeDefaultBrowser()
    case 'checkForUpdates':
      return void browser.updater.check(true)
    case 'installUpdate':
      return void browser.updater.apply()
    case 'newCanvas':
      return browser.newCanvas()
    case 'newWorkCanvas':
      return void browser.workPages.create()
    case 'capture':
      return browser.startCapture()
    case 'editSpace':
      return browser.setOverlay({ kind: 'space-editor', spaceId: browser.space.id })
    case 'themePicker':
      return browser.setOverlay({ kind: 'theme-picker', spaceId: browser.space.id })
    case 'whatsNew':
      return browser.whatsNew.openWhatsNew()
    case 'floatingPlayerDemo':
      return void floatingPlayerDemo(browser)
    case 'toggleTopToolbar':
      return changeSettings(browser, { topToolbar: !browser.state.settings.topToolbar })
    case 'toggleBookmarkBar':
      return changeSettings(browser, { bookmarkBar: !browser.state.settings.bookmarkBar })
  }
  switch (cmd) {
    case 'topToolbarReveal':
      return browser.setTopToolbarRevealed(true)
    case 'topToolbarHide':
      return browser.setTopToolbarRevealed(false)
    case 'topToolbarPin':
      return browser.setTopToolbarHold('topToolbarPinned', true)
    case 'topToolbarUnpin':
      return browser.setTopToolbarHold('topToolbarPinned', false)
    case 'topToolbarDismissAll':
      browser.cur.sidebarReveal = false
      browser.setTopToolbarRevealed(false)
      if (browser.window.overlayMode.kind === 'sidebar') browser.setOverlay({ kind: 'none' }, false)
      return
  }
}

const PANE_BAR_ACTIONS = new Set<Action['type']>(['back', 'forward', 'reload', 'stop', 'copyUrl', 'devtools', 'devtoolsConsole', 'devtoolsPopOut', 'print', 'savePage', 'viewSource'])

function liveTab(browser: Browser, id: ID): LiveTab | undefined {
  const tab = browser.live.get(id)
  return tab && !tab.destroyed ? tab : undefined
}

function tabFor(browser: Browser, action: Action): LiveTab | undefined {
  const id = PANE_BAR_ACTIONS.has(action.type) && 'id' in action ? action.id : undefined
  return id ? liveTab(browser, id) : browser.activeTab()
}

function popupSidebarMenu(browser: Browser, menu: Menu | undefined): void {
  if (!menu) return
  const window = browser.cur
  if (window.sidebarReveal) browser.setSidebarMenuOpen(true)
  menu.popup({
    window: browser.window.win,
    callback: () => browser.inWin(window, () => browser.setSidebarMenuOpen(false))
  })
}

function popupTopMenu(browser: Browser, menu: Menu | undefined, pos?: { x: number; y: number }): void {
  if (!menu) return
  const window = browser.cur
  if (window.topToolbarRevealed) browser.setTopToolbarHold('topToolbarMenuOpen', true)
  menu.popup({
    window: browser.window.win,
    ...(pos ? { x: Math.round(pos.x), y: Math.round(pos.y) } : {}),
    callback: () => browser.inWin(window, () => browser.setTopToolbarHold('topToolbarMenuOpen', false))
  })
}

export async function dispatch(browser: Browser, action: Action): Promise<void> {
  const tab = tabFor(browser, action)
  const space = browser.space
  switch (action.type) {
    case 'activate':
      return browser.activate(action.id)
    case 'close':
      return browser.tabs.close(action.id)
    case 'removePinned':
      return browser.tabs.removePinned(action.id)
    case 'open':
      browser.setOverlay({ kind: 'none' }, false)
      return browser.tabs.open(action.url, action.where, action.splitAt)
    case 'reopenClosed':
      return browser.tabs.reopenClosed()
    case 'togglePin':
      return browser.tabs.togglePin(action.id)
    case 'addFavorite':
      return browser.tabs.addFavorite(action.id)
    case 'resetToSaved':
      return browser.tabs.resetToSaved(action.id)
    case 'duplicate': {
      const item = findItem(browser.state, action.id)?.item
      if (item) browser.tabs.newTab(liveTab(browser, action.id)?.wc.getURL() || item.url)
      return
    }
    case 'rename': {
      const item = findItem(browser.state, action.id)?.item
      if (!item) return
      item.savedTitle = action.title.trim() || undefined
      return browser.changed()
    }
    case 'move':
      return browser.tabs.move(action.id, action.to)
    case 'moveToSpace':
      return browser.tabs.moveToSpace(action.id, action.spaceId)
    case 'clearToday':
      return browser.tabs.clearToday()
    case 'tidyToday':
      return void browser.tabs.tidyToday()
    case 'undoTidyToday':
      return void browser.tabs.undoTidyToday()
    case 'showStart':
      return browser.tabs.showStart()
    case 'unload':
      return browser.tabs.unload(action.id)
    case 'unloadFolder':
      return browser.tabs.unloadFolder(action.id)
    case 'newTabInFolder':
      return void browser.tabs.newTabInFolder(action.folderId)
    case 'mute': {
      const muted = liveTab(browser, action.id)
      if (muted) {
        muted.wc.setAudioMuted(!muted.wc.isAudioMuted())
        if (browser.media.floating.tabId === action.id) browser.media.floating.update()
      }
      return browser.emitSoon()
    }
    case 'media':
      return browser.media.card(action.id, action.op)
    case 'zoom': {
      if (!tab) return
      return browser.zoomTab(tab, action.delta)
    }
    case 'back':
    case 'forward':
      return tab && browser.stepHistory(tab, action.type)
    case 'reload':
    case 'stop':
    case 'copyUrl':
    case 'devtools':
    case 'find': {
      if (!tab) {
        if (action.type === 'copyUrl') browser.toast('No page URL to copy')
        return
      }
      if (action.type === 'devtools' && browser.docksDevtools(tab)) return browser.devtools.toggle(tab)
      const toast = runPageAction(tab.wc, action)
      if (toast) browser.toast(toast)
      return
    }
    case 'devtoolsConsole': {
      if (!tab) return
      if (browser.docksDevtools(tab)) return void browser.devtools.openPanel(tab, 'console')
      if (tab.wc.isDevToolsOpened()) {
        void showDevToolsPanel(tab.wc.devToolsWebContents, 'console')
        tab.wc.devToolsWebContents?.focus()
      } else {
        tab.wc.once('devtools-opened', () => {
          if (!tab.destroyed) {
            void showDevToolsPanel(tab.wc.devToolsWebContents, 'console')
            tab.wc.devToolsWebContents?.focus()
          }
        })
        tab.wc.openDevTools({ mode: 'detach' })
      }
      return
    }
    case 'devtoolsPopOut':
      return tab && browser.devtools.popOut(tab)
    case 'toggleFullscreen':
      return browser.window.win.setFullScreen(!browser.window.win.isFullScreen())
    case 'print':
      if (tab && !tab.destroyed) tab.wc.print()
      return
    case 'savePage':
      if (tab && !tab.destroyed) return savePageAs(tab.wc, browser.window.win, (msg) => browser.toast(msg))
      return
    case 'viewSource': {
      const url = tab && !tab.destroyed ? tab.wc.getURL() : ''
      if (/^(https?|file):/i.test(url) && !/^view-source:/i.test(url)) {
        browser.tabs.newTab(`view-source:${url}`)
      }
      return
    }
    case 'openFile': {
      const urls = await openLocalFile(browser.window.win)
      for (const url of urls) browser.tabs.newTab(url)
      return
    }
    case 'newFolder':
      return void browser.spaces.createFolder(space, action.name, action.parentId)
    case 'toggleFolder': {
      const folder = findFolder(space, action.id)
      if (folder) folder.open = !folder.open
      if (folder?.open && folder.live) browser.liveFolders.opened(folder.id)
      return browser.changed()
    }
    case 'renameFolder': {
      const folder = findFolder(space, action.id)
      if (folder) folder.name = action.name.trim() || folder.name
      return browser.changed()
    }
    case 'deleteFolder':
      return browser.spaces.deleteFolder(space, action.id)
    case 'saveLiveFolder':
      return browser.spaces.saveLiveFolder(space, action.id, action.name, action.source)
    case 'refreshLiveFolder':
      return void browser.liveFolders.refresh(action.id)
    case 'switchSpace':
      return browser.spaces.switchSpace(action.id)
    case 'switchSpaceRelative': {
      const list = browser.state.spaces
      if (list.length <= 1) return
      const index = list.findIndex((other) => other.id === space.id)
      if (index < 0) return
      const next = list[(index + action.delta + list.length) % list.length]
      if (next) browser.spaces.switchSpace(next.id)
      return
    }
    case 'createSpace': {
      browser.setOverlay({ kind: 'none' }, false)
      const created = browser.spaces.createSpace(action)
      browser.historySync?.profilesChanged()
      return created
    }
    case 'updateSpace':
      return browser.spaces.updateSpace(action)
    case 'deleteSpace':
      return browser.spaces.deleteSpace(action.id)
    case 'renameProfile': {
      const profile = browser.store.profile(action.id)
      if (profile) profile.name = action.name
      browser.historySync?.profilesChanged()
      return browser.changed()
    }
    case 'setProfileArchive': {
      const profile = browser.store.profile(action.id)
      if (!profile) return
      if (action.hours === undefined || action.hours === null) {
        delete profile.archiveAfterHours
      } else if (typeof action.hours === 'number' && Number.isFinite(action.hours) && action.hours >= 0) {
        profile.archiveAfterHours = action.hours
      } else {
        return
      }
      return browser.changed()
    }
    case 'splitWith':
      return browser.splits.splitWith(action.id, action.at)
    case 'applySplitPreset':
      return browser.splits.applySplitPreset(action.itemIds, action.preset)
    case 'splitSelected':
      if (Array.isArray(action.ids) && action.ids.length >= 2) {
        browser.splits.applySplitPreset(action.ids.slice(0, MAX_PANES), 'horizontal')
      }
      return
    case 'splitMenu':
      return popupTopMenu(browser, buildSplitMenu(browser, action.id), action)
    case 'moveInSplit':
      return browser.splits.moveInSplit(action.id, action.delta)
    case 'swapInSplit':
      return browser.splits.swapInSplit(action.a, action.b)
    case 'focusPage':
      return browser.focusWhatIsShown()
    case 'addSplit':
      if (!splitOf(space.splits, action.id)) return
      return browser.setOverlay({ kind: 'command', target: 'split', splitAt: { target: action.id, side: action.side } })
    case 'separateFromSplit':
      return browser.splits.separateFromSplit(action.id)
    case 'flipSplit':
      return browser.splits.flipSplit(action.id)
    case 'unsplit':
      return browser.splits.unsplit(action.id)
    case 'placeInSplit':
      browser.setTabDrag(undefined)
      return browser.splits.placeInSplit(action.id, action.target, action.side)
    case 'tabDrag':
      return browser.setTabDrag(action.id)
    case 'resizeSplit': {
      const split = space.splits.find((other) => other.id === action.splitId)
      const root = split && resizeGroup(split.root, action.path, action.sizes)
      if (!split || !root) return
      split.root = root
      return browser.relayout()
    }
    case 'toggleSidebar':
      return toggleSidebar(browser)
    case 'sidebarReveal':
      return browser.setSidebarReveal(action.show)
    case 'sidebarPin':
      return browser.setSidebarPinned(true)
    case 'sidebarUnpin':
      return browser.setSidebarPinned(false)
    case 'windowDrag':
      return browser.window.handleWindowDrag(action)
    case 'overlay':
      return browser.setOverlay(action.mode, action.refocus ?? true)
    case 'previewSpaceColors': {
      const overlayKind = browser.window.overlayMode.kind
      if (overlayKind !== 'space-editor' && overlayKind !== 'theme-picker') return
      const color = normalizeHexColor(action.color)
      if (!color) return
      const color2 = action.color2 ? normalizeHexColor(action.color2) : undefined
      const background = action.background === 'sea' || action.background === '' ? action.background : undefined
      const appearance = action.appearance === 'light' || action.appearance === 'dark' || action.appearance === '' ? action.appearance : undefined
      const chromeStyle = action.chromeStyle === 'charcoal' || action.chromeStyle === 'space' ? action.chromeStyle : undefined
      browser.colorPreview = {
        window: browser.cur,
        spaceId: action.spaceId,
        color,
        color2,
        chromeTheme: action.chromeTheme === undefined ? undefined : action.chromeTheme === null ? null : validateSpaceChromeTheme(action.chromeTheme) ?? null,
        seaPhase: action.seaPhase === undefined ? undefined : action.seaPhase === '' ? '' : validateSeaPhase(action.seaPhase) ?? '',
        background,
        appearance,
        chromeStyle
      }
      return browser.emitSoon()
    }
    case 'finishOnboarding':
      return finishOnboarding(browser, action.tour)
    case 'startTour':
      return browser.practice.start(action.step)
    case 'moveTourCard':
      return browser.practice.move(action.to)
    case 'endTour':
      browser.tour = undefined
      return browser.setOverlay({ kind: 'none' })
    case 'settings':
      return changeSettings(browser, action.patch)
    case 'recordShortcut':
      browser.recordingShortcut = action.on === true
      return
    case 'littleArc':
      return void browser.openLittle(typeof action.url === 'string' && /^https?:\/\//i.test(action.url) ? action.url : undefined)
    case 'peek':
      if (action.op === 'close') return browser.closePeek()
      browser.expandPeek(action.op === 'split')
      return
    case 'openInChrome':
      return openTabInChrome(browser, action.id ? liveTab(browser, action.id) : tab, action.id)
    case 'stopFind':
      tab?.wc.stopFindInPage('keepSelection')
      return browser.setOverlay({ kind: 'none' })
    case 'openDownloads':
      browser.setOverlay({ kind: 'none' }, false)
      browser.tabs.openDownloads()
      return
    case 'downloadOpen': {
      const win = browser.window?.win
      if (!win || win.isDestroyed()) return
      return browser.downloads.open(action.id, action.reveal, win)
    }
    case 'downloadOp':
      return browser.downloads.op(action.id, action.op)
    case 'downloadRemove':
      return browser.downloads.remove(action.id)
    case 'downloadRetry': {
      const ses = browser.profiles.get(browser.space.profileId).session
      return browser.downloads.retry(action.id, ses, browser.activeTab()?.wc)
    }
    case 'sharePick':
      if (browser.sharePicker.answer(action.id, action.sourceId, action.systemAudio === true) && browser.window.overlayMode.kind === 'share-picker') browser.setOverlay({ kind: 'none' })
      return
    case 'downloadsClear':
      browser.downloads.clearFinished()
      for (const w of browser.wins) {
        if (w.open) w.main.downloadToast?.dismissFinished()
      }
      return
    case 'archiveRestore':
      return browser.tabs.restoreArchived(action.id)
    case 'syncPickFolder':
      return (browser.main ?? browser).historySync?.pickFolder()
    case 'syncICloud':
      return (browser.main ?? browser).historySync?.useICloud()
    case 'syncNearby':
      return (browser.main ?? browser).historySync?.setUpNearby()
    case 'syncCloud':
      return (browser.main ?? browser).historySync?.signInToDrive(action.drive)
    case 'syncServer':
      return (browser.main ?? browser).historySync?.setUpServer(action.url, action.username, action.password)
    case 'syncSignIn':
      return (browser.main ?? browser).historySync?.signInAgain()
    case 'syncConnect':
      return (browser.main ?? browser).historySync?.connect(action.password, action.create)
    case 'syncChangePassword':
      return (browser.main ?? browser).historySync?.changePassword(action.password)
    case 'syncProfile':
      return (browser.main ?? browser).historySync?.setProfileSync(action.id, action.on)
    case 'syncLinkSpaces':
      return (browser.main ?? browser).historySync?.linkSpaces(action.links)
    case 'syncNow':
      return (browser.main ?? browser).historySync?.syncNow()
    case 'syncDeviceName':
      return (browser.main ?? browser).historySync?.setDeviceName(action.name)
    case 'syncCancel':
      return (browser.main ?? browser).historySync?.cancelSetup()
    case 'syncOff':
      return (browser.main ?? browser).historySync?.turnOff()
    case 'archiveClear':
      browser.state.archive = []
      return browser.changed()
    case 'import': {
      if (!action.keepOverlay) browser.setOverlay({ kind: 'none' }, false)
      const summary = await runImport(browser, action.source, action.path)
      browser.historySync?.profilesChanged()
      return summary ? browser.toast(summary) : undefined
    }
    case 'exportBookmarks':
      browser.setOverlay({ kind: 'none' }, false)
      return exportBookmarks(browser)
    case 'exportEverything':
      browser.setOverlay({ kind: 'none' }, false)
      return exportEverything(browser)
    case 'importChoices': {
      if (browser.window.overlayMode.kind === 'onboarding') return importForWelcome(browser, action.ids)
      const summary = await importChoices(browser, browser.imports.chosen(action.ids))
      if (summary) browser.toast(summary)
      browser.historySync?.profilesChanged()
      return
    }
    case 'relaunchUpdate':
      return void browser.updater.apply(true)
    case 'command': {
      const before = browser.window.overlayMode
      runCommand(browser, action.id)
      if (!action.keepOverlay && browser.window.overlayMode === before) browser.setOverlay({ kind: 'none' }, false)
      return
    }
    case 'adblockToggleSite':
      return toggleAdblockOn(browser, action.id ? liveTab(browser, action.id) : tab)
    case 'sitePermission':
      if (browser.store.profile(action.profileId) && browser.profiles.setSitePermission(action.profileId, action.origin, action.key, action.setting)) browser.emitSoon()
      return
    case 'extensionPin':
      return browser.setExtensionPin(action.profileId, action.extensionId, action.pinned)
    case 'extensionUserScripts':
      return browser.setExtensionUserScripts(action.profileId, action.extensionId, action.allowed)
    case 'adblockPopover': {
      if (!tab) return
      // Any other overlay closes Peek, which would take the popover's page with it.
      if (browser.cur.peek) return toggleAdblockOn(browser, tab)
      const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
      return browser.setOverlay({ kind: 'adblock', itemId: tab.itemId, anchor: { ...action.anchor, x: action.anchor.x + origin.x, y: action.anchor.y + origin.y } })
    }
    case 'adblockOff':
      browser.setOverlay({ kind: 'none' }, false)
      for (const owner of new Set([browser.main ?? browser, browser])) changeSettings(owner, { adblock: false })
      browser.emitAll()
      return browser.toast('Ad blocking is off. Turn it back on in Settings.')
    case 'extensionsPopover': {
      if (browser.window.overlayMode.kind === 'extensions') return browser.setOverlay({ kind: 'none' }, false)
      const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
      return browser.setOverlay({ kind: 'extensions', profileId: action.profileId, anchor: { ...action.anchor, x: action.anchor.x + origin.x, y: action.anchor.y + origin.y } })
    }
    case 'itemMenu':
      return popupSidebarMenu(browser, buildItemMenu(browser, action.id, action.selectedIds))
    case 'folderMenu':
      return popupSidebarMenu(browser, buildFolderMenu(browser, action.id))
    case 'canvasMenu':
      return popupSidebarMenu(browser, buildCanvasMenu(browser, action.id))
    case 'appMenu': {
      const window = browser.cur
      if (window.topToolbarRevealed) browser.setTopToolbarHold('topToolbarMenuOpen', true)
      if (window.sidebarReveal) browser.setSidebarMenuOpen(true)
      const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
      buildAppMenu(browser).popup({
        window: browser.window.win,
        x: Math.round(Number(action.x) + origin.x),
        y: Math.round(Number(action.y) + origin.y),
        callback: () =>
          browser.inWin(window, () => {
            browser.setTopToolbarHold('topToolbarMenuOpen', false)
            browser.setSidebarMenuOpen(false)
          })
      })
      return
    }
    case 'renameCanvas':
      browser.canvases.rename(action.id, String(action.name))
      return browser.changed()
    case 'deleteCanvas':
      return void confirmDeleteCanvas(browser, action.id)
    case 'agentNewToken':
      return browser.agent?.newToken()
    case 'agentCopyCommand':
      return browser.agent?.copyCommand()
    case 'agentNote':
      browser.setOverlay({ kind: 'none' }, false)
      return browser.agent?.addNote(String(action.itemId), String(action.text), action.pick)
    case 'hideWhatsNew':
      browser.whatsNew.markWhatsNewSeen()
      return browser.changed()
    case 'openBoard':
      return browser.whatsNew.openBoard(String(action.spotlight))
    case 'capture': {
      const mode = browser.window.overlayMode
      browser.setOverlay({ kind: 'none' }, false)
      const page = browser.activeTab()
      if (mode.kind !== 'capture' || !page || browser.incognito) return
      return browser.canvases.capture(page, action.rect, action.to, action.whole)
    }
    case 'spaceMenu':
      return popupSidebarMenu(browser, buildSpaceMenu(browser, action.id))
    case 'sidebarMenu':
      return browser.showSidebarContextMenu(browser.window.win)
    case 'topToolbarMenu':
      return popupTopMenu(browser, buildTopToolbarMenu(browser))
    case 'extensionsStore':
      browser.setOverlay({ kind: 'none' }, false)
      browser.tabs.newTab('https://chromewebstore.google.com/category/extensions')
      return
    case 'extensionOptions': {
      const optionsUrl = browser.extensionList[action.profileId]?.find((extension) => extension.id === action.id)?.optionsUrl
      if (!optionsUrl) return
      browser.setOverlay({ kind: 'none' }, false)
      browser.tabs.newTab(optionsUrl)
      return
    }
    case 'removeExtension':
      return browser.extensions.remove(action.profileId, action.id)
    case 'bend':
      return browser.bends.run(browser, action)
    case 'bookmarkAdd':
      return browser.bookmarks.add(action.profileId, action.title, action.url, action.favicon, action.section, action.folderId)
    case 'bookmarkAddFolder':
      return browser.bookmarks.addFolder(action.profileId, action.title, action.section, action.folderId)
    case 'bookmarkUpdate':
      return browser.bookmarks.update(action.profileId, action.id, { title: action.title, url: action.url })
    case 'bookmarkDelete':
      return browser.bookmarks.delete(action.profileId, action.id)
    case 'bookmarkMove':
      return browser.bookmarks.move(action.profileId, action.id, action.toIndex, action.section)
    case 'bookmarkToggleCurrent':
      return browser.bookmarks.toggleCurrent()
    case 'bookmarkMenu':
      return browser.bookmarks.itemMenu(action.profileId, action.id, action.section)
    case 'bookmarkBarMenu':
      return browser.bookmarks.barMenu(action.profileId)
    case 'bookmarksPopover':
      return browser.bookmarks.openPopover(action.profileId, action.section, action.anchor, action.folderId, action.overflowFrom)
    case 'workOpen':
      return browser.workPages.open(action.id)
    case 'workRename':
      return browser.workPages.rename(action.id, action.title)
    case 'workDuplicate':
      return void browser.workPages.duplicate(action.id)
    case 'workDelete':
      return browser.workPages.delete(action.id)
    case 'workDeleteMany':
      return void browser.workPages.deleteMany(action.ids)
    case 'workMenu':
      return browser.workPages.menu(action.id)
    case 'workToggleSplit': {
      const activeId = space.activeItemId
      const targetId =
        action.canvasId ??
        (activeId && browser.work.getCanvasMeta(space.profileId, activeId)
          ? activeId
          : activeId
            ? browser.workPages.canvasForSplitTab(activeId)
            : undefined)
      if (targetId) browser.workPages.toggleSplit(targetId)
      return
    }
    case 'workResizeSplit':
      return browser.workPages.setSplitRatio(action.canvasId, action.ratio)
  }
}

function toggleSidebar(browser: Browser): void {
  const settings = browser.state.settings
  const policy = normalizeCompactModePolicy(settings.compactModePolicy)
  const canToggleCompact = policy !== 'top' || !!settings.topToolbar
  const nextCompact = canToggleCompact ? !browser.cur.compactActive : false
  browser.cur.compactActive = nextCompact
  applyCompactPolicy(settings, nextCompact)
  setViewCompact(browser.cur.view, nextCompact)
  browser.cur.sidebarReveal = false
  browser.cur.sidebarMenuOpen = false
  browser.cur.topToolbarMenuOpen = false
  browser.setTopToolbarRevealed(false)
  if (browser.window.overlayMode.kind === 'sidebar') browser.setOverlay({ kind: 'none' }, false)
  browser.syncPointerWatch()
  browser.relayout()
  browser.emit()
  if (browser.tour && browser.window.overlayMode.kind === 'none') browser.setOverlay({ kind: 'tour' }, false)
  browser.tourEvent('toggleSidebar')
}

const RELAYOUT_KEYS = ['sidebarRight', 'sidebarWidth', 'devtoolsWidth', 'topToolbar', 'bookmarkBar', 'chromeStyle', 'compactModePolicy'] as const

function changeSettings(browser: Browser, patch: Extract<Action, { type: 'settings' }>['patch']): void {
  if (!patch || typeof patch !== 'object') return
  Object.assign(browser.state.settings, validSettingsPatch(browser.state.settings, patch, isMac))
  if (patch.sidebarVisible !== undefined) {
    const policy = normalizeCompactModePolicy(browser.state.settings.compactModePolicy)
    const nextCompact = !browser.state.settings.sidebarVisible && (policy !== 'top' || !!browser.state.settings.topToolbar)
    browser.cur.compactActive = nextCompact
    applyCompactPolicy(browser.state.settings, nextCompact)
    setViewCompact(browser.cur.view, nextCompact)
    browser.cur.view.sidebarVisible = browser.state.settings.sidebarVisible
    if (browser.state.settings.sidebarVisible) {
      browser.cur.sidebarReveal = false
      if (browser.window.overlayMode.kind === 'sidebar') browser.setOverlay({ kind: 'none' }, false)
    }
    browser.syncPointerWatch()
  }
  if (patch.compactModePolicy !== undefined || patch.topToolbar !== undefined) {
    browser.syncCompactModeAcrossWindows()
  }
  browser.adblock.sync(browser.state.settings)
  if (patch.theme) nativeTheme.themeSource = patch.theme
  if (patch.autoUpdate !== undefined) browser.updater.sync()
  if (patch.agentControl !== undefined || patch.agentPort !== undefined) void browser.agent?.sync()
  if (patch.syncSpaces !== undefined) browser.historySync?.spacesSwitched()
  if (patch.ambientWebSites !== undefined || patch.chromeStyle !== undefined) browser.bends.refresh()
  if (RELAYOUT_KEYS.some((key) => patch[key] !== undefined)) {
    for (const other of browser.wins) if (other !== browser.cur) browser.inWin(other, () => browser.layout())
  }
  browser.relayout()
}

async function openTabInChrome(browser: Browser, tab: LiveTab | undefined, id?: ID): Promise<void> {
  const url = tab?.wc.getURL() || (id ? findItem(browser.state, id)?.item.url : undefined)
  if (!url) return
  const ok = await openInChrome(url)
  browser.toast(ok ? 'Opened in Chrome' : 'Chrome was not found on this computer')
}

function toggleAdblockOn(browser: Browser, tab: LiveTab | undefined): void {
  const toggled = tab && browser.adblock.toggleSite(browser.state.settings, tab.wc)
  if (!toggled) return
  browser.toast(toggled.allowed ? `Ads allowed on ${toggled.host}` : `Blocking ads on ${toggled.host}`)
  browser.changed()
}
