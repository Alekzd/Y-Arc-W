import { clipboard, dialog, Menu, type Event, type Input, type MenuItemConstructorOptions, type WebContents, type WebContentsView } from 'electron'
import { normalizeBookmarkUrl } from '../../shared/bookmarks'
import type { ClusterActivitySnapshot } from '../../shared/cli-presets'
import type { T3Catalog } from '../../shared/t3-bridge'
import { IPC } from '../../shared/ipc'
import { commandForInput, type CommandId } from '../../shared/keymap'
import { paneIds, removeFromSplits } from '../../shared/split'
import { spaceCanvases, spaceItems } from '../../shared/tree'
import type { AppState, ID } from '../../shared/types'
import { findNonOverlappingPosition, workCanvasToMarkdown, workTableToCsv, type WorkCanvasMeta, type WorkCanvasSnapshot } from '../../shared/work'
import type { Browser } from '../browser'
import { selectedText } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
import { uiView } from '../core/ui-view'

/** Shortcuts kept for a focused Work Canvas (zooming and duplicating/pinning inside ReactFlow). */
const WORK_KEYS = new Set<CommandId>(['togglePin', 'zoomIn', 'zoomOut', 'zoomReset'])

export class WorkPage {
  readonly view: WebContentsView

  constructor(
    readonly id: ID,
    onInput: (e: Event, input: Input) => void
  ) {
    this.view = uiView('work', { id })
    this.view.setBorderRadius(8)
    this.view.webContents.on('before-input-event', onInput)
  }

  get wc(): WebContents {
    return this.view.webContents
  }

  sendUpdate(snapshot: WorkCanvasSnapshot): void {
    if (!this.wc.isDestroyed()) this.wc.send(IPC.workUpdate, snapshot)
  }

  sendClusterActivity(snap: ClusterActivitySnapshot): void {
    if (!this.wc.isDestroyed()) this.wc.send(IPC.workClusterActivityUpdate, snap)
  }

  sendT3Catalog(catalog: T3Catalog): void {
    if (!this.wc.isDestroyed()) this.wc.send(IPC.workT3CatalogUpdate, catalog)
  }

  sendState(state: AppState): void {
    if (!this.wc.isDestroyed()) this.wc.send(IPC.state, state)
  }

  destroy(): void {
    if (!this.wc.isDestroyed()) this.wc.close()
  }
}

const WORK_SPLIT_MIN_RATIO = 0.25
const WORK_SPLIT_MAX_RATIO = 0.75
const WORK_SPLIT_DEFAULT_RATIO = 0.5

interface ExpandedCanvasState {
  hadCompact: boolean
  hadSidebarVisible: boolean
  forcedSidebarHide: boolean
  splitTabId?: ID
}

export class WorkPages {
  private readonly pages = new Map<ID, { profileId: ID; page: WorkPage }>()
  private readonly splitTabs = new Map<ID, ID>()
  private readonly splitRatios = new Map<ID, number>()
  private readonly expandedState = new Map<ID, ExpandedCanvasState>()

  constructor(private readonly browser: Browser) {}

  broadcastClusterActivity(snap: ClusterActivitySnapshot): void {
    for (const entry of this.pages.values()) {
      entry.page.sendClusterActivity(snap)
    }
  }

  broadcastT3Catalog(catalog: T3Catalog): void {
    for (const entry of this.pages.values()) {
      entry.page.sendT3Catalog(catalog)
    }
  }

  broadcastStateForWindow(isShown: (view: WebContentsView) => boolean, state: AppState): void {
    for (const entry of this.pages.values()) {
      if (!entry.page.wc.isDestroyed() && isShown(entry.page.view)) {
        entry.page.sendState(state)
      }
    }
  }

  existingPage(canvasId: ID): WorkPage | undefined {
    const entry = this.pages.get(canvasId)
    return entry && !entry.page.wc.isDestroyed() ? entry.page : undefined
  }

  splitTabFor(canvasId: ID): ID | undefined {
    return this.splitTabs.get(canvasId)
  }

  canvasForSplitTab(tabId: ID): ID | undefined {
    for (const [canvasId, pairedTabId] of this.splitTabs) {
      if (pairedTabId === tabId) return canvasId
    }
    return undefined
  }

  clearSplit(canvasId: ID): void {
    this.splitTabs.delete(canvasId)
  }

  clearSplitForTab(tabId: ID): ID | undefined {
    const canvasId = this.canvasForSplitTab(tabId)
    if (canvasId) this.splitTabs.delete(canvasId)
    return canvasId
  }

  splitRatioFor(canvasId: ID): number {
    return this.splitRatios.get(canvasId) ?? WORK_SPLIT_DEFAULT_RATIO
  }

  setSplitRatio(canvasId: ID, ratio: number): void {
    if (!Number.isFinite(ratio)) return
    const clamped = Math.min(WORK_SPLIT_MAX_RATIO, Math.max(WORK_SPLIT_MIN_RATIO, ratio))
    this.splitRatios.set(canvasId, clamped)
    this.browser.layout()
    this.browser.emitSoon()
  }

  private restoreExpanded(canvasId: ID, restoreSplit: boolean): boolean {
    const saved = this.expandedState.get(canvasId)
    if (!saved) return false
    this.expandedState.delete(canvasId)
    if (this.browser.cur?.open) {
      if (!saved.hadCompact && this.browser.cur.compactActive) {
        this.browser.runCommand('toggleSidebar')
      }
      if (saved.forcedSidebarHide) {
        this.browser.state.settings.sidebarVisible = saved.hadSidebarVisible
      }
    }
    if (restoreSplit && saved.splitTabId) {
      const found = this.findById(canvasId)
      const space = found ? (this.browser.store.space(found.snapshot.canvas.spaceId) ?? this.browser.space) : this.browser.space
      if (spaceItems(this.browser.state, space).some((item) => item.id === saved.splitTabId)) {
        this.splitTabs.set(canvasId, saved.splitTabId)
      }
    }
    return true
  }

  toggleExpand(canvasId: ID): boolean {
    if (this.expandedState.has(canvasId)) {
      this.restoreExpanded(canvasId, true)
      this.browser.relayout()
      return false
    }
    const found = this.findById(canvasId)
    if (!found) return false
    if (!this.browser.cur?.open) return false
    const hadCompact = this.browser.cur.compactActive
    const hadSidebarVisible = this.browser.state.settings.sidebarVisible
    const splitTabId = this.splitTabs.get(canvasId)
    if (splitTabId) this.splitTabs.delete(canvasId)
    if (!hadCompact) this.browser.runCommand('toggleSidebar')
    let forcedSidebarHide = false
    if (this.browser.state.settings.sidebarVisible) {
      this.browser.state.settings.sidebarVisible = false
      forcedSidebarHide = true
    }
    this.expandedState.set(canvasId, { hadCompact, hadSidebarVisible, forcedSidebarHide, splitTabId })
    this.browser.relayout()
    return true
  }

  toggleSplit(canvasId: ID): boolean {
    const found = this.findById(canvasId)
    if (!found) return false
    if (this.splitTabs.has(canvasId)) {
      this.splitTabs.delete(canvasId)
      this.browser.layout()
      this.browser.emitSoon()
      return false
    }
    const space = this.browser.store.space(found.snapshot.canvas.spaceId) ?? this.browser.space
    const items = spaceItems(this.browser.state, space)
    if (items.length === 0) {
      this.browser.toast('Open a web tab in this space to split with Work Canvas')
      return false
    }
    const inTabSplit = new Set(space.splits.flatMap((sp) => paneIds(sp.root)))
    const inWorkSplit = new Set(this.splitTabs.values())
    const freeItems = items.filter((item) => !inTabSplit.has(item.id) && !inWorkSplit.has(item.id))
    const pool = freeItems.length > 0 ? freeItems : items
    const byId = new Map(pool.map((item) => [item.id, item]))
    const recentId = this.browser.tabs.mru.find((id) => byId.has(id))
    const target = (recentId ? byId.get(recentId) : undefined) ?? [...pool].sort((a, b) => b.lastActive - a.lastActive)[0]
    if (!target) return false
    if (inTabSplit.has(target.id)) {
      space.splits = removeFromSplits(space.splits, target.id)
    }
    this.clearSplitForTab(target.id)
    this.splitTabs.set(canvasId, target.id)
    if (space.activeItemId !== canvasId) {
      this.browser.state.activeSpaceId = space.id
      space.activeItemId = canvasId
    }
    this.browser.layout()
    this.browser.emitSoon()
    return true
  }

  page(profileId: ID, canvasId: ID): WorkPage {
    const existing = this.pages.get(canvasId)
    if (existing && !existing.page.wc.isDestroyed() && existing.profileId === profileId) {
      return existing.page
    }
    if (existing) this.dropPage(canvasId)
    const page = new WorkPage(canvasId, (e, input) => {
      const cmd = commandForInput(input, process.platform === 'darwin', this.browser.state.settings.shortcuts)
      if (!cmd || !WORK_KEYS.has(cmd)) this.browser.handleInput(e, input)
    })
    page.wc.on('render-process-gone', () => {
      if (this.pages.get(canvasId)?.page !== page) return
      this.dropPage(canvasId)
      this.browser.layout()
    })
    page.wc.once('destroyed', () => {
      if (this.pages.get(canvasId)?.page !== page) return
      this.pages.delete(canvasId)
      this.browser.detachEverywhere(page.view)
    })
    page.wc.on('focus', () => {
      const pairedTabId = this.splitTabs.get(canvasId)
      if (!pairedTabId) return
      const win = this.browser.wins.find((w) => w.open && w.main.isShown(page.view))
      if (!win) return
      this.browser.inWin(win, () => {
        if (this.browser.space.activeItemId === pairedTabId) {
          this.browser.closeFindIfOpen(this.browser.activeTab())
          this.browser.space.activeItemId = canvasId
          this.browser.relayout()
        }
      })
    })
    page.wc.on('input-event', (_e, input) => {
      if (input.type !== 'mouseDown') return
      const win = this.browser.wins.find((w) => w.open && w.main.isShown(page.view))
      this.browser.onContentMouseDown(win ?? this.browser.cur)
    })
    this.pages.set(canvasId, { profileId, page })
    return page
  }

  pageOf(wc: WebContents): { canvasId: ID; profileId: ID; page: WorkPage } | undefined {
    for (const [canvasId, entry] of this.pages) {
      if (entry.page.wc === wc) return { canvasId, profileId: entry.profileId, page: entry.page }
    }
    return undefined
  }

  load(profileId: ID, canvasId: ID): WorkCanvasSnapshot | undefined {
    return this.browser.work.getCanvas(profileId, canvasId)
  }

  notifyChanged(profileId: ID, canvasId: ID): void {
    const entry = this.pages.get(canvasId)
    if (!entry || entry.page.wc.isDestroyed()) return
    const snapshot = this.browser.work.getCanvas(profileId, canvasId)
    if (snapshot) entry.page.sendUpdate(snapshot)
  }

  create(title?: string, spaceId?: ID): WorkCanvasMeta {
    const space = (spaceId && this.browser.store.space(spaceId)) || this.browser.space
    const cleanTitle = title?.trim() || 'Work Canvas'
    const meta = this.browser.work.createCanvas(space.profileId, space.id, cleanTitle)
    this.open(meta.id)
    return meta
  }

  open(canvasId: ID, focus = true): void {
    const found = this.findById(canvasId)
    if (!found) return
    const space = this.browser.store.space(found.snapshot.canvas.spaceId) ?? this.browser.space
    this.browser.closeFindIfOpen()
    this.browser.clearFullscreenTab()
    this.browser.closePeek()
    this.browser.state.activeSpaceId = space.id
    space.activeItemId = canvasId
    const page = this.page(found.profileId, canvasId)
    this.browser.layout()
    if (focus && !this.browser.panelInFront()) page.wc.focus()
    this.browser.changed()
  }

  rename(canvasId: ID, title: string): void {
    const clean = title.trim()
    if (!clean) return
    const found = this.findById(canvasId)
    if (!found) return
    const renamed = this.browser.work.renameCanvas(found.profileId, canvasId, clean)
    if (!renamed) return
    this.notifyChanged(found.profileId, canvasId)
    this.browser.changed()
  }

  duplicate(canvasId: ID): WorkCanvasMeta | undefined {
    const found = this.findById(canvasId)
    if (!found) return undefined
    const copy = this.browser.work.duplicateCanvas(found.profileId, canvasId)
    if (!copy) return undefined
    this.open(copy.id)
    return copy
  }

  moveToSpace(canvasId: ID, spaceId: ID): void {
    const found = this.findById(canvasId)
    const target = this.browser.store.space(spaceId)
    if (!found || !target || found.snapshot.canvas.spaceId === target.id) return
    const fromSpace = this.browser.store.space(found.snapshot.canvas.spaceId)
    const moved = this.browser.work.moveCanvas(found.profileId, target.profileId, canvasId, target.id)
    if (!moved) return
    this.splitTabs.delete(canvasId)
    if (found.profileId !== target.profileId) this.dropPage(canvasId)
    if (fromSpace && fromSpace.activeItemId === canvasId) {
      const remainingTab = spaceItems(this.browser.state, fromSpace)[0]?.id
      const remainingCanvas = spaceCanvases(fromSpace)[0]?.id
      const remainingWork = this.browser.work.listCanvases(fromSpace.profileId, fromSpace.id)[0]?.id
      fromSpace.activeItemId = remainingTab ?? remainingCanvas ?? remainingWork
    }
    this.browser.relayout()
  }

  private targetForSend(canvasId: ID | 'new', defaultTitle?: string): { profileId: ID; meta: WorkCanvasMeta } | undefined {
    if (canvasId === 'new') {
      const space = this.browser.space
      const title = defaultTitle?.trim().slice(0, 80) || 'Work Canvas'
      const meta = this.browser.work.createCanvas(space.profileId, space.id, title)
      this.browser.changed()
      return { profileId: space.profileId, meta }
    }
    const found = this.findById(canvasId)
    return found ? { profileId: found.profileId, meta: found.snapshot.canvas } : undefined
  }

  async addSelection(tab: LiveTab, shownInMenu: string, canvasId: ID | 'new'): Promise<void> {
    const selection = await selectedText(tab.wc).catch(() => shownInMenu)
    if (tab.wc.isDestroyed()) return
    const quote = String(selection || shownInMenu).trim().slice(0, 1_800)
    if (!quote) return
    const pageTitle = tab.wc.getTitle().trim() || 'Web Excerpt'
    const cleanUrl = normalizeBookmarkUrl(tab.wc.getURL())
    const target = this.targetForSend(canvasId, pageTitle)
    if (!target) return
    const snapshot = this.browser.work.getCanvas(target.profileId, target.meta.id)
    const data = {
      kind: 'card' as const,
      summary: quote,
      fields: cleanUrl ? [{ label: 'Source', value: pageTitle.slice(0, 120) }] : [],
      sourceUrl: cleanUrl || undefined,
      badge: 'Excerpt'
    }
    const position = findNonOverlappingPosition(snapshot?.nodes ?? [], 'card', data)
    try {
      this.browser.work.upsertNode(target.profileId, target.meta.id, {
        kind: 'card',
        title: pageTitle.slice(0, 120),
        position,
        data
      })
      this.browser.toast(`Added excerpt to “${target.meta.title}”`)
    } catch {
      this.browser.toast('Couldn’t add excerpt to Work Canvas')
    }
  }

  addPage(tab: LiveTab, canvasId: ID | 'new', overrideUrl?: string): void {
    if (!overrideUrl && tab.wc.isDestroyed()) return
    const cleanUrl = normalizeBookmarkUrl(overrideUrl ?? tab.wc.getURL())
    if (!cleanUrl) return
    const pageTitle = overrideUrl ? cleanUrl.replace(/^https?:\/\/(www\.)?/i, '').slice(0, 100) : tab.wc.getTitle().trim() || cleanUrl
    const target = this.targetForSend(canvasId, pageTitle)
    if (!target) return
    const snapshot = this.browser.work.getCanvas(target.profileId, target.meta.id)
    const data = {
      kind: 'live_page' as const,
      url: cleanUrl,
      caption: pageTitle.slice(0, 160)
    }
    const position = findNonOverlappingPosition(snapshot?.nodes ?? [], 'live_page', data)
    try {
      this.browser.work.upsertNode(target.profileId, target.meta.id, {
        kind: 'live_page',
        title: pageTitle.slice(0, 120),
        position,
        data
      })
      this.browser.toast(`Added page to “${target.meta.title}”`)
    } catch {
      this.browser.toast('Couldn’t add page to Work Canvas')
    }
  }

  delete(canvasId: ID): void {
    const found = this.findById(canvasId)
    if (!found) return
    this.restoreExpanded(canvasId, false)
    this.browser.work.stopCli(canvasId)
    this.splitTabs.delete(canvasId)
    this.splitRatios.delete(canvasId)
    this.dropPage(canvasId)
    this.browser.work.deleteCanvas(found.profileId, canvasId)
    for (const space of this.browser.state.spaces) {
      if (space.activeItemId !== canvasId) continue
      const remainingTab = spaceItems(this.browser.state, space)[0]?.id
      const remainingCanvas = spaceCanvases(space)[0]?.id
      const remainingWork = this.browser.work.listCanvases(space.profileId, space.id)[0]?.id
      space.activeItemId = remainingTab ?? remainingCanvas ?? remainingWork
    }
    this.browser.relayout()
  }

  deleteMany(canvasIds: ID[]): number {
    const uniqueIds = [...new Set(canvasIds)]
    const deletedIds = new Set<ID>()
    for (const id of uniqueIds) {
      const found = this.findById(id)
      if (!found) continue
      this.restoreExpanded(id, false)
      this.browser.work.stopCli(id)
      this.splitTabs.delete(id)
      this.splitRatios.delete(id)
      this.dropPage(id)
      this.browser.work.deleteCanvas(found.profileId, id)
      deletedIds.add(id)
    }
    if (deletedIds.size === 0) return 0
    for (const space of this.browser.state.spaces) {
      if (!space.activeItemId || !deletedIds.has(space.activeItemId)) continue
      const remainingTab = spaceItems(this.browser.state, space)[0]?.id
      const remainingCanvas = spaceCanvases(space)[0]?.id
      const remainingWork = this.browser.work.listCanvases(space.profileId, space.id)[0]?.id
      space.activeItemId = remainingTab ?? remainingCanvas ?? remainingWork
    }
    this.browser.relayout()
    return deletedIds.size
  }

  openUrl(url: string, mode: 'peek' | 'tab' | 'split' = 'peek'): void {
    const clean = normalizeBookmarkUrl(url)
    if (!clean) return
    if (mode === 'peek') {
      this.browser.openPeek(this.browser.space.profileId, clean)
    } else if (mode === 'split') {
      const activeId = this.browser.space.activeItemId
      if (activeId && this.findById(activeId)) {
        const tab = this.browser.tabs.newTab(clean, { activate: false })
        this.splitTabs.set(activeId, tab.id)
        this.browser.layout()
        this.browser.changed()
        return
      }
      this.browser.tabs.open(clean, 'split')
    } else {
      this.browser.tabs.open(clean, 'tab')
    }
  }

  export(profileId: ID, canvasId: ID, format: 'markdown' | 'csv', nodeId?: ID): boolean {
    const snapshot = this.browser.work.getCanvas(profileId, canvasId)
    if (!snapshot) return false
    if (format === 'csv') {
      const node = nodeId
        ? snapshot.nodes.find((n) => n.id === nodeId && n.data.kind === 'table')
        : snapshot.nodes.find((n) => n.data.kind === 'table')
      if (!node || node.data.kind !== 'table') return false
      clipboard.writeText(workTableToCsv(node.data))
      this.browser.toast('Copied table CSV')
      return true
    }
    clipboard.writeText(workCanvasToMarkdown(snapshot))
    this.browser.toast('Copied Work Canvas Markdown')
    return true
  }

  menu(canvasId: ID): void {
    const found = this.findById(canvasId)
    if (!found) return
    const isSplit = this.splitTabs.has(canvasId)
    const spaces = this.browser.state.spaces
    const items: MenuItemConstructorOptions[] = [
      { label: 'Open', click: () => this.open(canvasId) },
      { label: isSplit ? 'Close Split View' : 'Split View with Tab', click: () => this.toggleSplit(canvasId) },
      { type: 'separator' },
      { label: 'Rename…', click: () => this.browser.window.ui.send(IPC.edit, { kind: 'renameWork', id: canvasId }) },
      { label: 'Duplicate', click: () => this.duplicate(canvasId) }
    ]
    if (spaces.length > 1) {
      items.push({
        label: 'Move to Space',
        submenu: spaces
          .filter((space) => space.id !== found.snapshot.canvas.spaceId)
          .map((space) => ({
            label: `${space.emoji ?? ''} ${space.name}`.trim(),
            click: () => this.moveToSpace(canvasId, space.id)
          }))
      })
    }
    items.push(
      { label: 'Copy as Markdown', click: () => this.export(found.profileId, canvasId, 'markdown') },
      { type: 'separator' },
      { label: 'Delete', click: () => this.delete(canvasId) }
    )
    if (this.browser.work.listCanvases(found.profileId, found.snapshot.canvas.spaceId).length > 1) {
      items.push({
        label: 'Delete All Work Canvases in Space…',
        click: () => {
          void (async () => {
            try {
              const canvases = this.browser.work.listCanvases(found.profileId, found.snapshot.canvas.spaceId)
              if (canvases.length === 0 || this.browser.window.win.isDestroyed()) return
              const { response } = await dialog.showMessageBox(this.browser.window.win, {
                type: 'warning',
                buttons: ['Delete All', 'Cancel'],
                defaultId: 1,
                cancelId: 1,
                message: `Delete all ${canvases.length} Work Canvases in this space?`,
                detail: 'This permanently deletes their boards, nodes, and conversation history.'
              })
              if (response !== 0) return
              this.deleteMany(canvases.map((c) => c.id))
            } catch {}
          })()
        }
      })
    }
    const activeSession = this.browser.cur
    const menu = Menu.buildFromTemplate(items)
    if (activeSession?.open && activeSession.sidebarReveal) {
      this.browser.inWin(activeSession, () => this.browser.setSidebarMenuOpen(true))
    }
    menu.popup({
      window: this.browser.window.win,
      callback: () => {
        if (activeSession?.open) this.browser.inWin(activeSession, () => this.browser.setSidebarMenuOpen(false))
      }
    })
  }

  dropPage(canvasId: ID): void {
    const restored = this.restoreExpanded(canvasId, false)
    this.splitRatios.delete(canvasId)
    const entry = this.pages.get(canvasId)
    if (!entry) {
      if (restored && this.browser.cur?.open) this.browser.relayout()
      return
    }
    this.pages.delete(canvasId)
    this.browser.detachEverywhere(entry.page.view)
    entry.page.destroy()
    if (restored && this.browser.cur?.open) this.browser.relayout()
  }

  dropPages(canvasIds: Iterable<ID>): void {
    for (const id of canvasIds) {
      this.dropPage(id)
    }
  }

  dropSpace(spaceId: ID): void {
    for (const [canvasId, entry] of [...this.pages.entries()]) {
      const meta = this.browser.work.getCanvasMeta(entry.profileId, canvasId)
      if (meta?.spaceId === spaceId) {
        this.dropPage(canvasId)
      }
    }
  }

  destroyAll(): void {
    for (const id of [...this.pages.keys()]) {
      this.dropPage(id)
    }
  }

  private findById(canvasId: ID): { profileId: ID; snapshot: WorkCanvasSnapshot } | undefined {
    const profileIds = this.browser.state.profiles.map((p) => p.id)
    return this.browser.work.findCanvas(profileIds, canvasId)
  }
}
