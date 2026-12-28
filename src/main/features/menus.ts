import { app, clipboard, dialog, Menu, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron'
import { cleanAmbientSite, matchesAmbientSite } from '../../shared/bends'
import { hasBookmarkUrl } from '../../shared/bookmarks'
import { IPC, type EditRequest } from '../../shared/ipc'
import { CHROME_MODS, sanitizeChromeMods, type ChromeModId } from '../../shared/ipc-types'
import { COMPACT_MODE_POLICIES, normalizeCompactModePolicy } from '../../shared/sidebar-geometry'
import { paneIds, splitMenuModel } from '../../shared/split'
import { findCanvas, findFolder, findItem, isAwayFromSaved, spaceCanvases, spaceItems, walkPinned } from '../../shared/tree'
import { THEMES } from '../../shared/settings'
import { hostOf, isYouTubeUrl, SEARCH_ENGINES, searchUrl, withoutTracking } from '../../shared/url'
import { bindingLabel, commandTitle, type CommandId } from '../../shared/keymap'
import type { Browser } from '../browser'
import { chromeInstalled } from '../core/chrome'
import { controlMediaAt } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
import { savePageAs } from './page-actions'
import type { ID, PinnedNode, Settings, Space } from '../../shared/types'

const WEB_LINK = /^https?:/i
const isHttp = (url: string): boolean => WEB_LINK.test(url)

const CHROME_MOD_LABELS: Record<ChromeModId, string> = {
  'compact-sidebar': 'Compact Sidebar',
  'superpins-grid': 'Compact Pins Grid',
  'ghost-tabs': 'Ghost Tabs',
  'floating-findbar': 'Floating Find Bar'
}

const COMPACT_HIDE_LABELS: Record<(typeof COMPACT_MODE_POLICIES)[number]['value'], string> = {
  sidebar: 'Hide Sidebar Only',
  top: 'Hide Top Toolbar Only',
  both: 'Hide Both'
}

function markdownLinkFor(title: string, url: string): string {
  const cleanUrl = withoutTracking(url)
  const label = title.trim() || cleanUrl
  return `[${label}](${cleanUrl})`
}

function chromeModsSubmenu(browser: Browser): MenuItemConstructorOptions {
  const enabled = sanitizeChromeMods(browser.store.state.settings.enabledChromeMods)
  return {
    label: 'Interface Mods',
    submenu: CHROME_MODS.map((mod) => ({
      label: CHROME_MOD_LABELS[mod],
      type: 'checkbox',
      checked: enabled.includes(mod),
      click: () => {
        const current = sanitizeChromeMods(browser.store.state.settings.enabledChromeMods)
        const next = current.includes(mod) ? current.filter((id) => id !== mod) : [...current, mod]
        void browser.dispatch({ type: 'settings', patch: { enabledChromeMods: next } })
      }
    }))
  }
}

function compactPolicyRadioItems(browser: Browser): MenuItemConstructorOptions[] {
  const current = normalizeCompactModePolicy(browser.store.state.settings.compactModePolicy)
  return COMPACT_MODE_POLICIES.map(({ value }) => ({
    label: COMPACT_HIDE_LABELS[value],
    type: 'radio',
    checked: current === value,
    click: () => void browser.dispatch({ type: 'settings', patch: { compactModePolicy: value } })
  }))
}

function compactModeSubmenu(browser: Browser): MenuItemConstructorOptions {
  return {
    label: 'Compact Mode',
    submenu: [
      { label: 'Toggle Compact Mode', click: () => browser.runCommand('toggleSidebar') },
      { type: 'separator' },
      ...compactPolicyRadioItems(browser)
    ]
  }
}

function addToTargetItem(
  label: string,
  targets: { id: string; label: string }[],
  newLabel: string,
  add: (canvasId: string) => void
): MenuItemConstructorOptions {
  return {
    label,
    submenu: [
      ...targets.map((target) => ({ label: target.label, click: () => add(target.id) })),
      ...(targets.length ? [{ type: 'separator' as const }] : []),
      { label: newLabel, click: () => add('new') }
    ]
  }
}

/** A submenu of the space's canvases, and a new one, for what a page offers to put on a canvas. */
function addToCanvasItem(browser: Browser, label: string, add: (canvasId: string) => void): MenuItemConstructorOptions {
  return addToTargetItem(label, spaceCanvases(browser.space).map((c) => ({ id: c.id, label: c.name })), 'New Canvas', add)
}

/** A submenu of the space's Work Canvases, and a new one, to send web excerpts or pages to Work. */
function addToWorkItem(browser: Browser, label: string, add: (canvasId: string) => void): MenuItemConstructorOptions {
  const workCanvases = browser.work.listCanvases(browser.space.profileId, browser.space.id)
  return addToTargetItem(label, workCanvases.map((c) => ({ id: c.id, label: c.title })), 'New Work Canvas', add)
}

function moveToSpaceItem(browser: Browser, id: string, currentSpaceId: ID): MenuItemConstructorOptions | undefined {
  const spaces = browser.store.state.spaces
  if (spaces.length <= 1) return undefined
  return {
    label: 'Move to Space',
    submenu: spaces
      .filter((s) => s.id !== currentSpaceId)
      .map((s) => ({ label: `${s.emoji ?? ''} ${s.name}`.trim(), click: () => void browser.dispatch({ type: 'moveToSpace', id, spaceId: s.id }) }))
  }
}

export function buildContextMenu(browser: Browser, tab: LiveTab, p: ContextMenuParams): Menu {
  const wc = tab.wc
  const items: MenuItemConstructorOptions[] = []
  const sep = () => {
    if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' })
  }

  if (p.linkURL) {
    // Loaded from main, which Chromium doesn't stop from opening local URLs a web page could never navigate to itself.
    if (WEB_LINK.test(p.linkURL) || (/^file:/i.test(p.linkURL) && /^file:/i.test(p.pageURL))) {
      items.push({ label: 'Open Link in New Tab', click: () => browser.tabs.openLinkInBackground(p.linkURL, tab) })
      if (isHttp(p.linkURL) && !browser.incognito) {
        items.push({
          label: 'Open Link in New Window',
          click: () => browser.openNewWindow(p.linkURL)
        })
      }
      if (WEB_LINK.test(p.linkURL) && tab.host === browser) items.push({ label: 'Open Link in Peek', click: () => browser.peekLink(tab, p.linkURL) })
      items.push(
        { label: 'Open Link in Split View', click: () => browser.tabs.open(p.linkURL, 'split') },
        { label: 'Open Link in a Little Window', click: () => browser.openLittle(p.linkURL) },
        { label: 'Open Link in Incognito Window', click: () => browser.openIncognito(p.linkURL) }
      )
    }
    if (isHttp(p.linkURL)) {
      items.push(
        {
          label: 'Save Link As…',
          click: () => {
            browser.downloads.expectSaveAs(wc, p.linkURL)
            wc.downloadURL(p.linkURL)
          }
        },
        addToWorkItem(browser, 'Send Link to Work Canvas', (canvasId) => browser.workPages.addPage(tab, canvasId, p.linkURL))
      )
    }
    items.push({ label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) })
    sep()
  }
  if (p.mediaType === 'image' && p.srcURL) {
    if (WEB_LINK.test(p.srcURL) || /^(data:image\/|blob:https?:)/i.test(p.srcURL)) {
      items.push({ label: 'Open Image in New Tab', click: () => browser.tabs.openLinkInBackground(p.srcURL, tab) })
    }
    if (!browser.incognito && (WEB_LINK.test(p.srcURL) || /^data:image\//i.test(p.srcURL))) {
      items.push(addToCanvasItem(browser, 'Add Image to Canvas', (canvasId) => void browser.canvases.addImage(tab, p.srcURL, canvasId)))
    }
    items.push(
      {
        label: 'Save Image As…',
        click: () => {
          browser.downloads.expectSaveAs(wc, p.srcURL)
          wc.downloadURL(p.srcURL)
        }
      },
      { label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) },
      { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) }
    )
    sep()
  }
  if (p.mediaType === 'video' || p.mediaType === 'audio') {
    const label = p.mediaType === 'video' ? 'Video' : 'Audio'
    const mediaOpts = { frame: p.frame, mediaType: p.mediaType, srcUrl: p.srcURL }
    items.push(
      { label: p.mediaFlags.isPaused ? 'Play' : 'Pause', click: () => void controlMediaAt(wc, p.x, p.y, 'togglePlay', mediaOpts) },
      { label: p.mediaFlags.isMuted ? 'Unmute' : 'Mute', click: () => void controlMediaAt(wc, p.x, p.y, 'toggleMute', mediaOpts) },
      { label: 'Loop', type: 'checkbox', checked: p.mediaFlags.isLooping, click: () => void controlMediaAt(wc, p.x, p.y, 'toggleLoop', mediaOpts) }
    )
    if (p.mediaType === 'video') {
      items.push({
        label: browser.media.state.floating === tab.itemId ? 'Exit Picture in Picture' : 'Picture in Picture',
        click: () => {
          if (browser.live.has(tab.itemId)) void browser.dispatch({ type: 'media', id: tab.itemId, op: 'float' })
          else void controlMediaAt(wc, p.x, p.y, 'pip', mediaOpts)
        }
      })
    }
    if (p.srcURL && isHttp(p.srcURL)) {
      items.push(
        { label: `Open ${label} in New Tab`, click: () => browser.tabs.openLinkInBackground(p.srcURL, tab) },
        {
          label: `Save ${label} As…`,
          click: () => {
            browser.downloads.expectSaveAs(wc, p.srcURL)
            wc.downloadURL(p.srcURL)
          }
        },
        { label: `Copy ${label} Address`, click: () => clipboard.writeText(p.srcURL) }
      )
    }
    sep()
  }
  if (p.isEditable) {
    for (const suggestion of p.dictionarySuggestions.slice(0, 5)) {
      items.push({ label: suggestion, click: () => wc.replaceMisspelling(suggestion) })
    }
    if (p.misspelledWord) {
      items.push({ label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) })
      sep()
    }
    items.push(
      { role: 'undo', enabled: p.editFlags.canUndo },
      { role: 'redo', enabled: p.editFlags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: p.editFlags.canCut },
      { role: 'copy', enabled: p.editFlags.canCopy },
      { role: 'paste', enabled: p.editFlags.canPaste },
      { role: 'pasteAndMatchStyle', enabled: p.editFlags.canPaste },
      { role: 'selectAll' }
    )
    sep()
  }
  if (p.selectionText.trim()) {
    const text = p.selectionText.trim()
    const engine = browser.store.state.settings.searchEngine
    const short = text.length > 24 ? `${text.slice(0, 24)}…` : text
    if (!p.isEditable) items.push({ role: 'copy' })
    items.push({ label: `Search ${SEARCH_ENGINES[engine].name} for “${short}”`, click: () => browser.tabs.open(searchUrl(text, engine), 'tab') })
    if (!p.isEditable) {
      if (!browser.incognito) items.push(addToCanvasItem(browser, 'Add Selection to Canvas', (canvasId) => void browser.canvases.addSelection(tab, text, canvasId)))
      items.push(addToWorkItem(browser, 'Send Selection to Work Canvas', (canvasId) => void browser.workPages.addSelection(tab, text, canvasId)))
    }
    sep()
  }
  if (!p.linkURL && !p.isEditable && !p.selectionText.trim() && p.mediaType !== 'image' && p.mediaType !== 'video' && p.mediaType !== 'audio') {
    const pageUrl = wc.getURL()
    const found = findItem(browser.store.state, tab.itemId)
    const profile = browser.store.profile(tab.profileId)
    const isWebPage = WEB_LINK.test(pageUrl)
    items.push(
      { label: 'Back', enabled: browser.canStepHistory(tab, 'back'), click: () => browser.stepHistory(tab, 'back') },
      { label: 'Forward', enabled: browser.canStepHistory(tab, 'forward'), click: () => browser.stepHistory(tab, 'forward') },
      { label: 'Reload', click: () => wc.reload() },
      { type: 'separator' },
      { label: 'Save Page As…', click: () => void savePageAs(wc, browser.window.win, (msg) => browser.toast(msg)) },
      { label: 'Print…', click: () => wc.print() },
      { type: 'separator' },
      { label: 'Copy URL', click: () => browser.dispatch({ type: 'copyUrl' }) },
      {
        label: 'Copy URL as Markdown',
        click: () => {
          if (browser.live.has(tab.itemId)) {
            void browser.dispatch({ type: 'copyUrl', markdown: true, id: tab.itemId })
          } else {
            clipboard.writeText(markdownLinkFor(wc.getTitle(), pageUrl))
            browser.toast('Copied URL as Markdown')
          }
        }
      }
    )
    if (found && found.loc.kind !== 'favorite') {
      items.push({
        label: found.loc.kind === 'today' ? 'Pin Tab' : 'Unpin Tab',
        click: () => void browser.dispatch({ type: 'togglePin', id: tab.itemId })
      })
    }
    if (found || isWebPage) {
      items.push({
        label: 'Duplicate Tab',
        click: () => {
          if (found) void browser.dispatch({ type: 'duplicate', id: tab.itemId })
          else browser.tabs.newTab(pageUrl)
        }
      })
    }
    items.push({
      label: wc.isAudioMuted() ? 'Unmute Tab' : 'Mute Tab',
      click: () => {
        wc.setAudioMuted(!wc.isAudioMuted())
        browser.emitSoon()
      }
    })
    if (isWebPage) {
      const bookmarked = hasBookmarkUrl(profile?.bookmarks, profile?.otherBookmarks, pageUrl)
      items.push({
        label: bookmarked ? 'Remove Bookmark' : 'Bookmark This Page',
        click: () => browser.bookmarks.toggleCurrent()
      })
    }
    if (!browser.incognito && isWebPage) {
      const ambientHost = cleanAmbientSite(hostOf(pageUrl))
      if (ambientHost) {
        const ambientSites = browser.store.state.settings.ambientWebSites ?? []
        items.push({
          label: `Ambient Web Tint on ${ambientHost}`,
          type: 'checkbox',
          checked: matchesAmbientSite(ambientSites, pageUrl),
          click: () => {
            const current = browser.store.state.settings.ambientWebSites ?? []
            const next = matchesAmbientSite(current, pageUrl)
              ? current.filter((site) => !matchesAmbientSite([site], pageUrl))
              : [...new Set([...current, ambientHost])]
            void browser.dispatch({ type: 'settings', patch: { ambientWebSites: next } })
          }
        })
      }
    }
    if (isWebPage) {
      items.push(addToWorkItem(browser, 'Send Page to Work Canvas', (canvasId) => browser.workPages.addPage(tab, canvasId)))
    }
    if (chromeInstalled()) items.push({ label: 'Open in Chrome', click: () => browser.dispatch({ type: 'openInChrome', id: tab.itemId }) })
    const canViewSource = /^(https?|file):/i.test(pageUrl) && !/^view-source:/i.test(pageUrl)
    if (canViewSource) {
      items.push({ type: 'separator' }, { label: 'View Page Source', click: () => browser.tabs.open(`view-source:${pageUrl}`, 'tab') })
    }
    sep()
  }
  if (p.frameURL && p.frameURL !== p.pageURL && isHttp(p.frameURL)) {
    sep()
    items.push(
      { label: 'Reload Frame', enabled: !!p.frame, click: () => p.frame?.reload() },
      { label: 'View Frame Source', click: () => browser.tabs.open(`view-source:${p.frameURL}`, 'tab') }
    )
    sep()
  }
  const fromExtensions = browser.extensions.contextMenuItems(tab, p)
  if (fromExtensions.length) {
    sep()
    items.push(...(fromExtensions as unknown as MenuItemConstructorOptions[]))
    sep()
  }
  items.push({ label: 'Inspect', click: () => browser.inspect(tab, p.x, p.y) })
  return Menu.buildFromTemplate(items)
}

/** Waits until a reopened window shows: showing moves focus, which would close a just-opened command bar. */
function commandRunner(browser: Browser): (cmd: CommandId) => () => void {
  return (cmd) => () => {
    browser.useFocused()
    const win = browser.window?.win
    if (win && !win.isDestroyed()) {
      browser.focusWindow()
      return browser.runCommand(cmd)
    }
    browser.openWindow()
    browser.window.win.once('show', () => browser.runCommand(cmd))
  }
}

export function installDockMenu(browser: Browser): void {
  if (process.platform !== 'darwin') return
  const littles = () => browser.openLittles()
  const build = () => {
    const open = littles().length > 0
    app.dock?.setMenu(
      Menu.buildFromTemplate([
        { label: commandTitle('newWindow'), click: () => browser.openNewWindow() },
        { label: commandTitle('newIncognitoWindow'), click: () => browser.openIncognito() },
        { label: commandTitle('littleArc'), click: () => browser.openLittle() },
        { type: 'separator' },
        { label: 'Show Little Windows', enabled: open, click: () => littles().forEach((l) => l.win.show()) },
        { label: 'Close Little Windows', enabled: open, click: () => littles().forEach((l) => l.win.close()) }
      ])
    )
  }
  build()
  app.on('browser-window-created', (_e, win) => {
    setImmediate(build)
    win.on('closed', () => setImmediate(build))
  })
}

export function installAppMenu(browser: Browser): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }
  const g = appMenuGroups(browser)
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        ...g.about,
        { type: 'separator' },
        g.settings,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { label: 'File', submenu: [...g.windows, { type: 'separator' }, ...g.transfer] },
    { role: 'editMenu' },
    { label: 'View', submenu: [g.toggleSidebar, { role: 'togglefullscreen' }, g.devtools] },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** The sidebar's menu button, for platforms without a menu bar. */
export function buildAppMenu(browser: Browser): Menu {
  const g = appMenuGroups(browser)
  const sep = { type: 'separator' as const }
  return Menu.buildFromTemplate([
    ...g.windows,
    sep,
    { label: 'Import and Export', submenu: g.transfer },
    sep,
    { role: 'togglefullscreen', label: 'Full Screen' },
    g.devtools,
    sep,
    ...g.about,
    sep,
    g.settings,
    sep,
    { role: 'quit', label: 'Exit' }
  ])
}

/** Shared by the macOS menu bar and the sidebar's menu button. */
function appMenuGroups(browser: Browser) {
  const run = commandRunner(browser)
  // Shown, not registered: keymap.ts already handles every shortcut. The macOS menu bar shows none.
  const keys = (id: CommandId) =>
    process.platform === 'darwin' ? {} : { accelerator: bindingLabel(id, false, browser.state.settings.shortcuts) || undefined, registerAccelerator: false }
  const item = (id: CommandId, label = commandTitle(id), click = run(id)): MenuItemConstructorOptions => ({ label, click, ...keys(id) })
  const opensDialog = (id: CommandId) => item(id, `${commandTitle(id)}…`)
  const { state } = browser.updater.status
  const update =
    state === 'available' ? item('installUpdate', 'Update Available…') : state === 'ready' ? item('installUpdate', 'Restart to Update') : item('checkForUpdates')
  return {
    about: [update, item('whatsNew', "What's New"), item('tour', 'Take the Tour')],
    settings: opensDialog('settings'),
    windows: [
      item('newTab'),
      item('newWindow', undefined, () => browser.openNewWindow()),
      item('newIncognitoWindow', undefined, () => browser.openIncognito()),
      item('littleArc'),
      item('newSpace')
    ],
    transfer: [
      opensDialog('importArc'),
      opensDialog('importZen'),
      item('importChrome', 'Import from Chrome…'),
      { type: 'separator' as const },
      opensDialog('exportBookmarks'),
      opensDialog('exportEverything')
    ],
    toggleSidebar: item('toggleSidebar'),
    devtools: item('devtools')
  }
}

function requestEdit(browser: Browser, req: EditRequest): void {
  browser.window.ui.send(IPC.edit, req)
}

function normalFolderTargets(space: Space, excludeId?: ID): { id: ID; label: string }[] {
  const targets: { id: ID; label: string }[] = []
  const seen = new Set<ID>()
  const walk = (nodes: PinnedNode[], prefix: string) => {
    for (const node of nodes) {
      if (node.kind !== 'folder' || seen.has(node.id)) continue
      seen.add(node.id)
      if (node.live) continue
      if (excludeId && node.id === excludeId) continue
      const label = prefix ? `${prefix} / ${node.name}` : node.name
      targets.push({ id: node.id, label })
      walk(node.children, label)
    }
  }
  walk(space.pinned, '')
  return targets
}

export function buildItemMenu(browser: Browser, id: string, selectedIds?: ID[]): Menu | undefined {
  const state = browser.store.state
  const found = findItem(state, id)
  if (!found) return undefined
  const { item, loc } = found
  const live = browser.live.get(id)
  const url = live?.wc.getURL() || item.url
  const d = (a: Parameters<Browser['dispatch']>[0]) => () => void browser.dispatch(a)
  const space = browser.store.activeSpace
  const profileId = loc.kind === 'favorite' ? loc.profileId : (browser.store.space(loc.spaceId)?.profileId ?? space.profileId)
  const inSplit = space.splits.some((sp) => paneIds(sp.root).includes(id))
  const items: MenuItemConstructorOptions[] = []
  if (loc.kind === 'today') {
    items.push({ label: 'Pin Tab', click: d({ type: 'togglePin', id }) }, { label: 'Add to Favorites', click: d({ type: 'addFavorite', id }) })
  } else if (loc.kind === 'pinned') {
    items.push({ label: 'Unpin Tab', click: d({ type: 'togglePin', id }) }, { label: 'Add to Favorites', click: d({ type: 'addFavorite', id }) })
  } else {
    items.push({ label: 'Remove from Favorites', click: d({ type: 'move', id, to: { section: 'today', index: 0 } }) })
  }
  if (item.savedUrl && isAwayFromSaved(item, url)) items.push({ label: 'Back to Pinned URL', click: d({ type: 'resetToSaved', id }) })
  items.push({ type: 'separator' })
  const tabIds = [...new Set(selectedIds ?? [])].filter((selectedId) => !!findItem(state, selectedId))
  if (space.activeItemId && space.activeItemId !== id) items.push({ label: 'Open in Split View', click: d({ type: 'splitWith', id }) })
  if (tabIds.length >= 2) items.push({ label: 'Open Selected in Split View', click: d({ type: 'splitSelected', ids: tabIds.slice(0, 4) }) })
  if (!inSplit) items.push({ label: 'Add Split View', click: () => browser.setOverlay({ kind: 'command', target: 'split', splitAt: { target: id, side: 'right' } }) })
  if (inSplit) items.push({ label: 'Remove from Split View', click: d({ type: 'unsplit', id }) })
  const title = (live?.wc.getTitle() || item.savedTitle || item.title || url).trim()
  items.push(
    ...(WEB_LINK.test(url)
      ? [
          { label: 'Open in Little Window', click: d({ type: 'littleArc', url }) },
          { label: 'Preview in Peek', click: () => browser.openPeek(profileId, url) }
        ]
      : []),
    { label: 'Duplicate', click: d({ type: 'duplicate', id }) },
    { label: 'Copy URL', click: () => clipboard.writeText(url) },
    { label: 'Copy URL as Markdown', click: () => clipboard.writeText(markdownLinkFor(title, url)) },
    { label: 'Rename…', click: () => requestEdit(browser, { kind: 'rename', id }) }
  )
  if (loc.kind !== 'favorite') {
    const folders = normalFolderTargets(space, id)
    const currentFolderId = loc.kind === 'pinned' ? loc.folder?.id : undefined
    items.push({
      label: 'Move to Folder',
      submenu: [
        {
          label: 'Root (Pinned)',
          enabled: loc.kind === 'today' || !!currentFolderId,
          click: d({ type: 'move', id, to: { section: 'pinned', index: space.pinned.length } })
        },
        ...(folders.length ? [{ type: 'separator' as const }] : []),
        ...folders.map((folder) => ({
          label: folder.label,
          enabled: currentFolderId !== folder.id,
          click: d({ type: 'move', id, to: { section: 'pinned', folderId: folder.id, index: findFolder(space, folder.id)?.children.length ?? 0 } })
        }))
      ]
    })
  }
  if (loc.kind !== 'favorite') {
    const move = moveToSpaceItem(browser, id, loc.spaceId)
    if (move) items.push(move)
  }
  if (live) {
    items.push({ label: live.wc.isAudioMuted() ? 'Unmute Tab' : 'Mute Tab', click: d({ type: 'mute', id }) })
    if (live.playing || isYouTubeUrl(url) || browser.media.state.floating === id) {
      items.push({
        label: browser.media.state.floating === id ? 'Exit Picture in Picture' : 'Picture in Picture',
        click: d({ type: 'media', id, op: 'float' })
      })
    }
  }
  if (chromeInstalled()) items.push({ label: 'Open in Chrome', click: d({ type: 'openInChrome', id }) })
  const showClose = loc.kind === 'today' || !!live || inSplit || !!(item.savedUrl && isAwayFromSaved(item, url))
  if (live || showClose) items.push({ type: 'separator' })
  if (live) items.push({ label: 'Unload Tab', click: d({ type: 'unload', id }) })
  if (showClose) items.push({ label: loc.kind === 'today' ? 'Close Tab' : 'Close (keep in sidebar)', click: d({ type: 'close', id }) })
  return Menu.buildFromTemplate(items)
}

export function buildSplitMenu(browser: Browser, id: string): Menu | undefined {
  const split = browser.store.activeSpace.splits.find((sp) => paneIds(sp.root).includes(id))
  if (!split) return undefined
  const m = splitMenuModel(split.root, id)
  const d = (a: Parameters<Browser['dispatch']>[0]) => () => void browser.dispatch(a)
  return Menu.buildFromTemplate([
    { label: m.moveBack.label, enabled: m.moveBack.enabled, click: d({ type: 'moveInSplit', id, delta: -1 }) },
    { label: m.moveForward.label, enabled: m.moveForward.enabled, click: d({ type: 'moveInSplit', id, delta: 1 }) },
    { type: 'separator' },
    { label: m.addAfter.label, enabled: m.canAdd, click: d({ type: 'addSplit', id, side: m.addAfter.side }) },
    { label: m.addBefore.label, enabled: m.canAdd, click: d({ type: 'addSplit', id, side: m.addBefore.side }) },
    { type: 'separator' },
    { label: 'Separate Tab from Split', click: d({ type: 'separateFromSplit', id }) },
    { label: m.convert, click: d({ type: 'flipSplit', id }) }
  ])
}

export async function confirmDeleteCanvas(browser: Browser, id: ID): Promise<void> {
  const hit = findCanvas(browser.store.state, id)
  if (!hit) return
  let space = hit.space
  if (hit.canvas.temporary) {
    browser.canvases.discard(id)
  } else {
    const { response } = await dialog.showMessageBox(browser.window.win, {
      type: 'warning',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Delete the canvas “${hit.canvas.name}”?`,
      detail: 'Its files stay in the profile’s trash folder for 30 days.'
    })
    if (response !== 0) return
    const latest = findCanvas(browser.store.state, id)
    if (!latest) return
    space = latest.space
    browser.canvases.delete(id)
  }
  if (browser.store.state.spaces.includes(space) && space.activeItemId === id) {
    const remainingTab = spaceItems(browser.store.state, space)[0]?.id
    const remainingCanvas = spaceCanvases(space)[0]?.id
    const remainingWork = browser.work.listCanvases(space.profileId, space.id)[0]?.id
    space.activeItemId = remainingTab ?? remainingCanvas ?? remainingWork
  }
  browser.layout()
  browser.changed()
}

export function buildCanvasMenu(browser: Browser, id: string): Menu | undefined {
  const hit = findCanvas(browser.store.state, id)
  if (!hit) return undefined
  const items: MenuItemConstructorOptions[] = [{ label: 'Rename…', click: () => requestEdit(browser, { kind: 'renameCanvas', id }) }]
  if (hit.canvas.temporary) {
    items.unshift({
      label: 'Keep This Canvas',
      click: () => {
        browser.canvases.keep(id)
        browser.changed()
      }
    })
  }
  const move = moveToSpaceItem(browser, id, hit.space.id)
  if (move) items.push(move)
  items.push(
    { type: 'separator' },
    {
      label: 'Delete Canvas…',
      click: () => void confirmDeleteCanvas(browser, id)
    }
  )
  return Menu.buildFromTemplate(items)
}

export function buildFolderMenu(browser: Browser, id: string): Menu | undefined {
  const folder = findFolder(browser.store.activeSpace, id)
  if (!folder) return undefined
  const hasLive = [...walkPinned(folder.children)].some((node) => node.kind === 'tab' && browser.live.has(node.id))
  const toggle: MenuItemConstructorOptions = { label: folder.open ? 'Collapse Folder' : 'Expand Folder', click: () => void browser.dispatch({ type: 'toggleFolder', id }) }
  const unloadTabs: MenuItemConstructorOptions = { label: 'Unload Open Tabs', enabled: hasLive, click: () => void browser.dispatch({ type: 'unloadFolder', id }) }
  const rename: MenuItemConstructorOptions = { label: 'Rename…', click: () => requestEdit(browser, { kind: 'renameFolder', id }) }
  const createItems: MenuItemConstructorOptions[] = [
    { label: 'New Folder', click: () => void browser.dispatch({ type: 'newFolder' }) },
    { label: 'New Live Folder…', click: () => browser.setOverlay({ kind: 'live-folder' }) }
  ]
  if (folder.live) {
    return Menu.buildFromTemplate([
      toggle,
      unloadTabs,
      { label: 'Refresh Now', click: () => void browser.dispatch({ type: 'refreshLiveFolder', id }) },
      { label: 'Edit Live Folder…', click: () => browser.setOverlay({ kind: 'live-folder', folderId: id }) },
      rename,
      { type: 'separator' },
      ...createItems,
      { type: 'separator' },
      { label: 'Delete Live Folder', click: () => void browser.dispatch({ type: 'deleteFolder', id }) }
    ])
  }
  return Menu.buildFromTemplate([
    toggle,
    { label: 'New Tab in Folder', click: () => void browser.dispatch({ type: 'newTabInFolder', folderId: id }) },
    unloadTabs,
    { label: 'New Subfolder', click: () => void browser.dispatch({ type: 'newFolder', parentId: id }) },
    ...createItems,
    { type: 'separator' },
    rename,
    { type: 'separator' },
    { label: 'Delete Folder (keep tabs)', click: () => void browser.dispatch({ type: 'deleteFolder', id }) }
  ])
}

export function buildSidebarMenu(browser: Browser): Menu {
  const { settings } = browser.store.state
  const patch = (changes: Partial<Settings>) => void browser.dispatch({ type: 'settings', patch: changes })
  const runAndCloseSidebar = (cmd: CommandId) => () => {
    if (browser.window.overlayMode.kind === 'sidebar') browser.setOverlay({ kind: 'none' }, false)
    browser.runCommand(cmd)
  }
  return Menu.buildFromTemplate([
    { label: 'New Folder', click: () => void browser.dispatch({ type: 'newFolder' }) },
    { label: 'New Live Folder…', click: () => browser.setOverlay({ kind: 'live-folder' }) },
    { label: 'New Canvas Board', enabled: !browser.incognito, click: runAndCloseSidebar('newCanvas') },
    { label: 'New Work Canvas', click: runAndCloseSidebar('newWorkCanvas') },
    ...(browser.space.today.length > 1
      ? [{ label: 'Tidy Today Tabs', click: () => void browser.dispatch({ type: 'tidyToday' }) }]
      : []),
    ...(browser.space.today.length > 0
      ? [{ label: 'Clear Unpinned Tabs', click: () => browser.runCommand('clearToday') }]
      : []),
    { type: 'separator' },
    { label: 'New Space…', click: () => browser.setOverlay({ kind: 'space-editor' }) },
    { label: 'Edit Space…', click: () => browser.setOverlay({ kind: 'space-editor', spaceId: browser.space.id }) },
    { label: 'Theme Colors', click: () => browser.setOverlay({ kind: 'theme-picker', spaceId: browser.space.id }) },
    { type: 'separator' },
    { label: 'Toggle Sidebar', type: 'checkbox', checked: !!settings.sidebarVisible, click: () => browser.runCommand('toggleSidebar') },
    { label: 'Toggle Top Toolbar', type: 'checkbox', checked: !!settings.topToolbar, click: () => browser.runCommand('toggleTopToolbar') },
    { label: 'Toggle Bookmark Bar', type: 'checkbox', checked: !!settings.bookmarkBar, click: () => browser.runCommand('toggleBookmarkBar') },
    compactModeSubmenu(browser),
    { type: 'separator' },
    {
      label: 'Appearance',
      submenu: THEMES.map(({ value, label }) => ({ label, type: 'radio', checked: settings.theme === value, click: () => patch({ theme: value }) }))
    },
    chromeModsSubmenu(browser),
    { type: 'separator' },
    { label: 'Sidebar on the Left', type: 'radio', checked: !settings.sidebarRight, click: () => patch({ sidebarRight: false }) },
    { label: 'Sidebar on the Right', type: 'radio', checked: settings.sidebarRight, click: () => patch({ sidebarRight: true }) }
  ])
}

export function buildTopToolbarMenu(browser: Browser): Menu {
  const { settings } = browser.store.state
  return Menu.buildFromTemplate([
    { label: 'Toggle Compact Mode', click: () => browser.runCommand('toggleSidebar') },
    {
      label: 'Compact Mode Hides',
      submenu: compactPolicyRadioItems(browser)
    },
    { type: 'separator' },
    { label: 'Toggle Top Toolbar', type: 'checkbox', checked: !!settings.topToolbar, click: () => browser.runCommand('toggleTopToolbar') },
    { label: 'Toggle Bookmark Bar', type: 'checkbox', checked: !!settings.bookmarkBar, click: () => browser.runCommand('toggleBookmarkBar') },
    { type: 'separator' },
    { label: 'Theme Colors', click: () => browser.setOverlay({ kind: 'theme-picker', spaceId: browser.space.id }) },
    chromeModsSubmenu(browser),
    { type: 'separator' },
    { label: 'Settings…', click: () => browser.runCommand('settings') }
  ])
}

export function buildSpaceMenu(browser: Browser, id: string): Menu | undefined {
  const space = browser.store.space(id)
  if (!space) return undefined
  const state = browser.store.state
  const profile = browser.store.profile(space.profileId)
  const idx = state.spaces.findIndex((s) => s.id === id)
  return Menu.buildFromTemplate([
    { label: 'Theme Colors', click: () => browser.setOverlay({ kind: 'theme-picker', spaceId: space.id }) },
    { label: 'Edit Space…', click: () => browser.setOverlay({ kind: 'space-editor', spaceId: id }) },
    { label: 'Move Space Left', enabled: idx > 0, click: () => void browser.dispatch({ type: 'reorderSpace', id, toIndex: idx - 1 }) },
    { label: 'Move Space Right', enabled: idx >= 0 && idx < state.spaces.length - 1, click: () => void browser.dispatch({ type: 'reorderSpace', id, toIndex: idx + 1 }) },
    ...(space.id !== browser.space.id ? [{ label: 'Switch to Space', click: () => browser.spaces.switchSpace(space.id) }] : []),
    { label: `Profile: ${profile?.name ?? '?'}`, enabled: false },
    { type: 'separator' },
    {
      label: 'Delete Space…',
      enabled: state.spaces.length > 1,
      click: async () => {
        const shared = state.spaces.some((s) => s.id !== id && s.profileId === space.profileId)
        const { response } = await dialog.showMessageBox(browser.window.win, {
          type: 'warning',
          buttons: ['Delete', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          message: `Delete the space “${space.name}”?`,
          detail: shared
            ? 'Its pinned and Today tabs will be removed. The profile is shared with another space and is kept.'
            : 'Its tabs, and the profile’s cookies, history and extensions, will be permanently removed.'
        })
        if (response === 0) void browser.dispatch({ type: 'deleteSpace', id })
      }
    }
  ])
}
