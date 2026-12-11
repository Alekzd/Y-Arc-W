import { getDomain } from 'tldts-experimental'
import type { DropTarget } from '../../shared/actions'
import { effectiveArchiveHours } from '../../shared/settings.ts'
import { paneIds, planTidyToday, removeFromSplits, restoreTodayOrder, splitOf } from '../../shared/split.ts'
import { containsNode, findCanvas, findFolder, findInPinned, findItem, profileOfItem, reorderSpaceCanvas, spaceItems, stripKind, walkPinned, type FoundItem } from '../../shared/tree.ts'
import type { ID, PinnedCanvas, PinnedFolder, PinnedNode, PinnedTab, Space, SplitAt, TabItem } from '../../shared/types'
import { hostOf, resolveInput } from '../../shared/url.ts'
import type { Browser } from '../browser'
import { MAX_ARCHIVE, newId } from '../core/store.ts'
import type { LiveTab } from '../core/tab'
import { inAnyView } from './window-state.ts'

const UNLOAD_HIDDEN_AFTER = 3600_000

interface ClosedTab {
  url: string
  title: string
  spaceId: ID
}

/** The tabs of the sidebar: opening, closing, archiving, pinning and moving them. */
export class Tabs {
  /** Most recently used first. */
  mru: ID[] = []
  private closedTabs: ClosedTab[] = []
  private hiddenSince = new Map<ID, number>()
  private tidyUndoBySpace = new Map<ID, ID[]>()
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  used(id: ID): void {
    this.mru = [id, ...this.mru.filter((recent) => recent !== id)].slice(0, 200)
  }

  takeInAsTodayTab(tab: LiveTab, space: Space): ID {
    const item: TabItem = { id: newId(), url: tab.wc.getURL(), title: tab.wc.getTitle(), favicon: tab.favicon, lastActive: Date.now() }
    space.today.unshift(item)
    tab.itemId = item.id
    this.browser.live.set(item.id, tab)
    return item.id
  }

  newTab(url: string, opts: { activate?: boolean; spaceId?: ID } = {}): TabItem {
    const space = (opts.spaceId && this.browser.store.space(opts.spaceId)) || this.browser.space
    const item: TabItem = { id: newId(), url, title: url, lastActive: Date.now() }
    space.today.unshift(item)
    if (opts.activate !== false) this.browser.activate(item.id)
    else this.browser.changed()
    return item
  }

  open(input: string, where: 'tab' | 'current' | 'split' | 'background' | 'little' = 'tab', splitAt?: SplitAt): void {
    const url = resolveInput(input, this.browser.state.settings.searchEngine)
    if (where === 'little') return void this.browser.openLittle(url)
    if (where === 'current') {
      const tab = this.browser.activeTab()
      if (tab) {
        const found = findItem(this.browser.state, tab.itemId)
        if (found && (found.loc.kind === 'pinned' || found.loc.kind === 'favorite') && !found.item.savedUrl && url !== 'about:blank') {
          found.item.savedUrl = url
        }
        void tab.load(url)
        tab.wc.focus()
        return
      }
      where = 'tab'
    }
    if (where === 'split') {
      const item = this.newTab(url, { activate: false })
      return this.browser.splits.splitWith(item.id, splitAt)
    }
    this.newTab(url, { activate: where === 'tab' })
  }

  nextActiveAfter(space: Space, closedId: ID, splitPartner?: ID): ID | undefined {
    if (splitPartner) return splitPartner
    const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id))
    visible.delete(closedId)
    const recent = this.mru.find((id) => visible.has(id) && this.browser.live.has(id))
    if (recent) return recent
    return space.today.find((item) => item.id !== closedId)?.id
  }

  close(id: ID): void {
    const canvas = findCanvas(this.browser.state, id)
    if (canvas) {
      // Closing a canvas only deselects it; Delete Canvas is in its menu.
      const wasActive = canvas.space.activeItemId === id
      if (wasActive) canvas.space.activeItemId = undefined
      if (canvas.canvas.temporary) this.browser.canvases.discard(id)
      this.browser.layout()
      if (wasActive && canvas.space.id === this.browser.space.id) this.browser.focusWhatIsShown()
      return this.browser.changed()
    }
    const found = findItem(this.browser.state, id)
    if (!found) return
    const loc = found.loc
    const spaces = this.spacesForFound(found)
    if (spaces.length === 0) return
    const affected = spaces.map((space) => {
      const split = splitOf(space.splits, id)
      const partner = split && paneIds(split.root).find((paneId) => paneId !== id)
      const wasActive = space.activeItemId === id
      space.splits = removeFromSplits(space.splits, id)
      return { space, partner, wasActive }
    })
    const splitCanvasId = this.browser.workPages.clearSplitForTab(id)
    this.browser.dropLive(id)
    this.mru = this.mru.filter((recent) => recent !== id)
    if (loc.kind === 'today') {
      loc.list.splice(loc.index, 1)
      this.archiveClosed(found.item, spaces[0].id)
    } else if (found.item.savedUrl) found.item.url = found.item.savedUrl
    let activeSpaceNext: ID | undefined
    let activeSpaceCleared = false
    for (const { space, partner, wasActive } of affected) {
      if (!wasActive) continue
      const next = this.nextActiveAfter(space, id, partner ?? this.splitCanvasForSpace(space, splitCanvasId))
      space.activeItemId = next
      if (space.id === this.browser.space.id) {
        if (next) activeSpaceNext = next
        else activeSpaceCleared = true
      }
    }
    if (activeSpaceNext) return this.browser.activate(activeSpaceNext)
    this.browser.relayout()
    if (activeSpaceCleared) this.browser.focusWhatIsShown()
  }

  removePinned(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found || found.loc.kind !== 'pinned') return
    const space = this.browser.store.space(found.loc.spaceId)
    if (!space) return
    const splitCanvasId = this.browser.workPages.clearSplitForTab(id)
    const split = splitOf(space.splits, id)
    const partner = split && paneIds(split.root).find((p) => p !== id)
    const wasActive = space.activeItemId === id
    space.splits = removeFromSplits(space.splits, id)
    this.browser.dropLive(id)
    this.mru = this.mru.filter((r) => r !== id)
    found.loc.list.splice(found.loc.index, 1)
    this.archiveClosed(found.item, space.id)
    if (wasActive) {
      space.activeItemId = this.nextActiveAfter(space, id, partner ?? this.splitCanvasForSpace(space, splitCanvasId))
      if (space.activeItemId && space.id === this.browser.space.id) return this.browser.activate(space.activeItemId)
    }
    this.browser.relayout()
  }

  archive(item: Pick<TabItem, 'url' | 'title' | 'favicon'>, spaceId: ID): void {
    if (!/^https?:/.test(item.url)) return
    this.browser.state.archive.unshift({ id: newId(), url: item.url, title: item.title, favicon: item.favicon, spaceId, archivedAt: Date.now() })
    if (this.browser.state.archive.length > MAX_ARCHIVE) this.browser.state.archive.length = MAX_ARCHIVE
  }

  archiveClosed(item: Pick<TabItem, 'url' | 'title' | 'favicon'>, spaceId: ID): void {
    this.archive(item, spaceId)
    if (!/^https?:/.test(item.url)) return
    this.closedTabs.push({ url: item.url, title: item.title, spaceId })
  }

  shownOrPlaying(id: ID): boolean {
    return (
      inAnyView(this.browser.state.windows, id) ||
      (this.browser.live.get(id)?.info().audible ?? false) ||
      this.browser.media.keepsLoaded(id) ||
      !!this.browser.workPages.canvasForSplitTab(id) ||
      this.browser.state.spaces.some((s) => s.activeItemId === id)
    )
  }

  autoArchive(): void {
    const settings = this.browser.state.settings
    const now = Date.now()
    let captured = false
    let any = false
    for (const space of this.browser.state.spaces) {
      const profile = this.browser.store.profile(space.profileId)
      const hours = effectiveArchiveHours(profile, settings)
      if (!hours) continue
      if (!captured) {
        this.browser.captureCurrent()
        captured = true
      }
      const cutoff = now - hours * 3600_000
      const keep: TabItem[] = []
      for (const item of space.today) {
        if (!this.shownOrPlaying(item.id) && item.lastActive < cutoff) {
          this.archive(item, space.id)
          this.mru = this.mru.filter((recent) => recent !== item.id)
          space.splits = removeFromSplits(space.splits, item.id)
          this.browser.workPages.clearSplitForTab(item.id)
          this.browser.dropLive(item.id)
          any = true
        } else keep.push(item)
      }
      space.today = keep
    }
    if (any) this.browser.changed()
  }

  unloadHiddenTabs(): void {
    const now = Date.now()
    this.browser.captureCurrent()
    let dirty = false
    for (const [id, tab] of [...this.browser.live]) {
      if (tab.destroyed) continue
      const inUse =
        inAnyView(this.browser.state.windows, id) ||
        tab.wc.isCurrentlyAudible() ||
        this.browser.media.keepsLoaded(id) ||
        this.browser.workPages.canvasForSplitTab(id) !== undefined
      const since = this.hiddenSince.get(id)
      if (inUse) this.hiddenSince.delete(id)
      else if (since === undefined) this.hiddenSince.set(id, now)
      else if (now - since >= UNLOAD_HIDDEN_AFTER) {
        const item = findItem(this.browser.state, id)?.item
        if (item?.savedUrl) {
          item.url = item.savedUrl
          dirty = true
        }
        this.browser.dropLive(id)
      }
    }
    for (const id of this.hiddenSince.keys()) if (!this.browser.live.has(id)) this.hiddenSince.delete(id)
    if (dirty) this.browser.store.save()
    this.browser.emitSoon()
  }

  clearToday(): void {
    const space = this.browser.space
    this.tidyUndoBySpace.delete(space.id)
    const cleared = [...space.today]
    const clearedIds = new Set(cleared.map((item) => item.id))
    const activeId = space.activeItemId
    const wasToday = !!activeId && clearedIds.has(activeId)
    const activeSplit = wasToday ? splitOf(space.splits, activeId) : undefined
    const splitPartner = activeSplit && paneIds(activeSplit.root).find((paneId) => !clearedIds.has(paneId))
    let splitCanvasId: ID | undefined
    for (const item of cleared) {
      this.archiveClosed(item, space.id)
      space.splits = removeFromSplits(space.splits, item.id)
      const clearedCanvasId = this.browser.workPages.clearSplitForTab(item.id)
      if (item.id === activeId && clearedCanvasId) splitCanvasId = clearedCanvasId
      this.browser.dropLive(item.id)
    }
    this.mru = this.mru.filter((recent) => !clearedIds.has(recent))
    space.today = []
    if (wasToday && activeId) {
      space.activeItemId = this.nextActiveAfter(space, activeId, splitPartner ?? this.splitCanvasForSpace(space, splitCanvasId))
      if (space.activeItemId) return this.browser.activate(space.activeItemId)
    }
    this.browser.relayout()
  }

  tidyToday(spaceId = this.browser.space.id): boolean {
    const space = this.browser.store.space(spaceId)
    if (!space) return false
    const domainOf = (url: string) => getDomain(url) ?? hostOf(url)
    const { items, previousOrder, changed } = planTidyToday(space.today, space.splits, domainOf)
    if (!changed) {
      this.browser.toast('Today tabs are already tidy')
      return false
    }
    this.tidyUndoBySpace.set(space.id, previousOrder)
    space.today = items
    this.browser.changed()
    this.browser.toast('Tidied Today tabs')
    return true
  }

  undoTidyToday(spaceId = this.browser.space.id): boolean {
    const space = this.browser.store.space(spaceId)
    if (!space) return false
    const previousOrder = this.tidyUndoBySpace.get(space.id)
    if (!previousOrder) {
      this.browser.toast('Nothing to undo')
      return false
    }
    this.tidyUndoBySpace.delete(space.id)
    space.today = restoreTodayOrder(space.today, previousOrder)
    this.browser.changed()
    this.browser.toast('Restored Today tab order')
    return true
  }

  showStart(): void {
    const space = this.browser.space
    if (!space.activeItemId) return
    space.activeItemId = undefined
    this.browser.relayout()
    this.browser.focusWhatIsShown()
  }

  reopenClosed(): void {
    const last = this.closedTabs.pop()
    if (!last) return
    if (this.browser.store.space(last.spaceId) && this.browser.state.activeSpaceId !== last.spaceId) {
      this.browser.spaces.switchSpace(last.spaceId)
    }
    this.newTab(last.url)
  }

  togglePin(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found || found.loc.kind === 'favorite') return
    this.browser.tourEvent('togglePin')
    const item = found.item
    const space = this.browser.store.space(found.loc.spaceId)!
    found.loc.list.splice(found.loc.index, 1)
    if (found.loc.kind === 'today') {
      const currentUrl = this.browser.live.get(id)?.wc.getURL() || item.url
      const savedUrl = currentUrl && currentUrl !== 'about:blank' ? currentUrl : undefined
      const pinned: PinnedTab = { ...stripKind(item), kind: 'tab', url: currentUrl, savedUrl, savedTitle: item.savedTitle }
      space.pinned.push(pinned)
      this.browser.toast('Pinned tab')
    } else {
      const unpinned = stripKind(item)
      delete unpinned.savedUrl
      space.today.unshift(unpinned)
      this.browser.toast('Unpinned tab')
    }
    if (splitOf(space.splits, id)) this.browser.relayout()
    else this.browser.changed()
  }

  addFavorite(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found || found.loc.kind === 'favorite') return
    const space = this.browser.store.space(found.loc.spaceId)!
    const profile = this.browser.store.profile(space.profileId)!
    found.loc.list.splice(found.loc.index, 1)
    const fav = stripKind(found.item)
    if (fav.url && fav.url !== 'about:blank') fav.savedUrl ??= fav.url
    profile.favorites.push(fav)
    this.browser.changed()
  }

  move(id: ID, to: DropTarget): void {
    const space = this.browser.space
    const profile = this.browser.store.profile(space.profileId)!
    let node: PinnedNode | TabItem | undefined
    let fromList: (PinnedNode | TabItem)[] | undefined
    let fromFavoriteProfileId: ID | undefined
    const pinnedHit = findInPinned(space.pinned, id)
    if (pinnedHit) {
      node = pinnedHit.list[pinnedHit.index]
      fromList = pinnedHit.list
    } else {
      const found = findItem(this.browser.state, id)
      if (!found) return
      node = found.item
      fromList = found.loc.list
      if (found.loc.kind === 'favorite') fromFavoriteProfileId = found.loc.profileId
    }
    // Pure canvases live in the dedicated Canvas section and only reorder among canvases.
    const isCanvas = 'kind' in node && node.kind === 'canvas'
    if (isCanvas) {
      if (to.section !== 'canvas') return
      if (reorderSpaceCanvas(space, id, to.index)) this.browser.relayout()
      return
    }
    if (to.section === 'canvas') return
    // Folders move as they are, and only among pinned items.
    const isFolder = 'kind' in node && node.kind === 'folder'
    let target: unknown[]
    if (to.section === 'favorites') target = profile.favorites
    else if (to.section === 'today') target = space.today
    else {
      const folder = to.folderId ? findFolder(space, to.folderId) : undefined
      if (folder && (folder.live || containsNode(node as PinnedNode, folder.id))) return
      target = folder ? folder.children : space.pinned
    }
    if (isFolder && to.section !== 'pinned') return
    const split = isFolder || to.section === 'favorites' ? undefined : splitOf(space.splits, id)
    const ids = split ? paneIds(split.root) : [id]
    const group = fromList.filter((member) => ids.includes(member.id))
    const profileBefore = new Map(group.map((member) => [member.id, profileOfItem(this.browser.state, member.id)]))
    let index = to.index
    if (fromList === target) index -= group.filter((member) => fromList.indexOf(member) < to.index).length
    for (const member of group) fromList.splice(fromList.indexOf(member), 1)
    const moved = group.map((member) => {
      if (isFolder) return member
      const item = stripKind(member as TabItem)
      if (to.section === 'today') delete item.savedUrl
      else if (item.url && item.url !== 'about:blank') item.savedUrl ??= item.url
      return to.section === 'pinned' ? ({ ...item, kind: 'tab' } satisfies PinnedTab) : item
    })
    target.splice(Math.max(0, Math.min(index, target.length)), 0, ...moved)
    if (fromFavoriteProfileId && to.section !== 'favorites') {
      const movedIds = new Set(group.map((member) => member.id))
      for (const sibling of this.browser.state.spaces) {
        if (sibling.profileId !== fromFavoriteProfileId || sibling.id === space.id) continue
        const activeId = sibling.activeItemId
        const wasActive = !!activeId && movedIds.has(activeId)
        const activeSplit = wasActive ? splitOf(sibling.splits, activeId) : undefined
        const splitPartner = activeSplit && paneIds(activeSplit.root).find((paneId) => !movedIds.has(paneId))
        let splitCanvasId: ID | undefined
        for (const movedId of movedIds) {
          sibling.splits = removeFromSplits(sibling.splits, movedId)
          const canvasId = this.browser.workPages.canvasForSplitTab?.(movedId)
          if (canvasId && this.splitCanvasForSpace(sibling, canvasId)) {
            this.browser.workPages.clearSplitForTab(movedId)
            if (movedId === activeId) splitCanvasId = canvasId
          }
        }
        if (wasActive && activeId) {
          sibling.activeItemId = this.nextActiveAfter(sibling, activeId, splitPartner ?? splitCanvasId)
        }
      }
    }
    if (!isFolder) {
      for (const member of group) {
        if (profileOfItem(this.browser.state, member.id) === profileBefore.get(member.id)) continue
        this.browser.dropLive(member.id)
        if (space.activeItemId === member.id) this.browser.activate(member.id)
      }
    }
    this.browser.relayout()
  }

  moveToSpace(id: ID, spaceId: ID): void {
    const canvas = findCanvas(this.browser.state, id)
    if (canvas) return this.moveCanvasToSpace(id, spaceId)
    const found = findItem(this.browser.state, id)
    if (!found) {
      const folderHit = this.findFolderHitAcrossSpaces(id)
      if (folderHit) {
        const target = this.browser.store.space(spaceId)
        if (!target || folderHit.space.id === target.id) return
        const { space: from, list, index, folder } = folderHit
        const movedTabs: PinnedTab[] = []
        const movedCanvases: PinnedCanvas[] = []
        for (const node of walkPinned(folder.children)) {
          if (node.kind === 'tab') movedTabs.push(node)
          else if (node.kind === 'canvas') movedCanvases.push(node)
        }
        const movedIds = new Set<ID>([...movedTabs.map((t) => t.id), ...movedCanvases.map((c) => c.id)])
        const activeId = from.activeItemId
        const wasActive = !!activeId && movedIds.has(activeId)
        const activeSplit = wasActive ? splitOf(from.splits, activeId) : undefined
        const splitPartner = activeSplit && paneIds(activeSplit.root).find((paneId) => !movedIds.has(paneId))
        let splitCanvasId: ID | undefined
        list.splice(index, 1)
        for (const tab of movedTabs) {
          from.splits = removeFromSplits(from.splits, tab.id)
          const clearedCanvasId = this.browser.workPages.clearSplitForTab(tab.id)
          if (tab.id === activeId && clearedCanvasId) splitCanvasId = clearedCanvasId
          if (from.profileId !== target.profileId) this.browser.dropLive(tab.id)
        }
        for (const movedCanvas of movedCanvases) {
          if (from.profileId !== target.profileId) this.browser.canvases.moveFiles(movedCanvas.id, from.profileId, target.profileId)
        }
        target.pinned.push(folder)
        if (wasActive && activeId) {
          from.activeItemId = this.nextActiveAfter(from, activeId, splitPartner ?? this.splitCanvasForSpace(from, splitCanvasId))
          if (from.id === this.browser.space.id && from.activeItemId) return this.browser.activate(from.activeItemId)
        }
        this.browser.relayout()
        return
      }
      const workMeta = this.browser.work.findCanvasMeta(
        this.browser.state.profiles.map((p) => p.id),
        id
      )
      if (workMeta) return this.browser.workPages.moveToSpace(id, spaceId)
      return
    }
    const target = this.browser.store.space(spaceId)
    if (!target || found.loc.kind === 'favorite') return
    const from = this.browser.store.space(found.loc.spaceId)!
    if (from.id === target.id) return
    const split = splitOf(from.splits, id)
    const splitPartner = split && paneIds(split.root).find((paneId) => paneId !== id)
    const splitCanvasId = this.browser.workPages.clearSplitForTab(id)
    const wasActive = from.activeItemId === id
    found.loc.list.splice(found.loc.index, 1)
    from.splits = removeFromSplits(from.splits, id)
    const item = stripKind(found.item)
    if (found.loc.kind === 'pinned') target.pinned.push({ ...item, kind: 'tab' })
    else target.today.unshift(item)
    if (from.profileId !== target.profileId) this.browser.dropLive(id)
    if (wasActive) {
      from.activeItemId = this.nextActiveAfter(from, id, splitPartner ?? this.splitCanvasForSpace(from, splitCanvasId))
      if (from.id === this.browser.space.id) return this.browser.activate(id)
    }
    this.browser.relayout()
  }

  /** For tabs already taken out of the sidebar. */
  forgetPinned(space: Space, nodes: PinnedNode[]): void {
    const wasActive = space.activeItemId
    for (const node of walkPinned(nodes)) {
      if (node.kind !== 'tab') continue
      this.browser.dropLive(node.id)
      space.splits = removeFromSplits(space.splits, node.id)
      this.browser.workPages.clearSplitForTab(node.id)
      this.mru = this.mru.filter((recent) => recent !== node.id)
      if (space.activeItemId === node.id) space.activeItemId = this.nextActiveAfter(space, node.id)
    }
    if (space.activeItemId !== wasActive && space.activeItemId) return this.browser.activate(space.activeItemId)
    this.browser.relayout()
  }

  resetToSaved(id: ID): void {
    const item = findItem(this.browser.state, id)?.item
    if (!item?.savedUrl) return
    item.url = item.savedUrl
    void this.browser.live.get(id)?.load(item.savedUrl)
    this.browser.activate(id)
  }

  private spacesForFound(found: FoundItem): Space[] {
    if (found.loc.kind === 'favorite') {
      const { profileId } = found.loc
      return this.browser.state.spaces.filter((s) => s.profileId === profileId)
    }
    const space = this.browser.store.space(found.loc.spaceId)
    return space ? [space] : []
  }

  private splitCanvasForSpace(space: Space, canvasId?: ID): ID | undefined {
    if (!canvasId) return undefined
    const meta = this.browser.work?.getCanvasMeta(space.profileId, canvasId)
    return !meta || meta.spaceId === space.id ? canvasId : undefined
  }

  private findFolderHitAcrossSpaces(
    folderId: ID
  ): { space: Space; list: PinnedNode[]; index: number; folder: PinnedFolder } | undefined {
    for (const space of this.browser.state.spaces) {
      const hit = findInPinned(space.pinned, folderId)
      const node = hit?.list[hit.index]
      if (hit && node?.kind === 'folder') return { space, list: hit.list, index: hit.index, folder: node }
    }
    return undefined
  }

  private findFolderPath(nodes: PinnedNode[], folderId: ID): PinnedFolder[] | undefined {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue
      if (node.id === folderId) return [node]
      const nested = this.findFolderPath(node.children, folderId)
      if (nested) return [node, ...nested]
    }
    return undefined
  }

  unload(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found) {
      this.browser.dropLive(id)
      return
    }
    const spaces = this.spacesForFound(found)
    if (spaces.length === 0) return
    const splitCanvasId = this.browser.workPages.clearSplitForTab(id)
    let layoutDirty = !!splitCanvasId
    const affected = spaces.map((space) => {
      const split = splitOf(space.splits, id)
      const splitPartner = split && paneIds(split.root).find((paneId) => paneId !== id)
      const wasActive = space.activeItemId === id
      if (split) {
        space.splits = removeFromSplits(space.splits, id)
        layoutDirty = true
      }
      return { space, splitPartner, wasActive }
    })
    this.browser.dropLive(id)
    if (found.item.savedUrl) found.item.url = found.item.savedUrl
    let activated = false
    for (const { space, splitPartner, wasActive } of affected) {
      if (!wasActive) continue
      const next = this.nextActiveAfter(space, id, splitPartner ?? this.splitCanvasForSpace(space, splitCanvasId))
      space.activeItemId = next
      if (space.id === this.browser.space.id) {
        if (next) {
          this.browser.activate(next)
          activated = true
        } else {
          layoutDirty = true
        }
      }
    }
    if (activated) return
    if (layoutDirty) this.browser.relayout()
    else this.browser.changed()
  }

  unloadFolder(folderId: ID): void {
    const hit = this.findFolderHitAcrossSpaces(folderId)
    if (!hit) return
    const { space, folder } = hit
    const liveTabs: PinnedTab[] = []
    for (const node of walkPinned(folder.children)) {
      if (node.kind === 'tab' && this.browser.live.has(node.id)) liveTabs.push(node)
    }
    if (liveTabs.length === 0) return
    const unloadedIds = new Set(liveTabs.map((node) => node.id))
    const activeId = space.activeItemId
    const wasActive = !!activeId && unloadedIds.has(activeId)
    const activeSplit = activeId ? splitOf(space.splits, activeId) : undefined
    const splitPartner = activeSplit && paneIds(activeSplit.root).find((paneId) => !unloadedIds.has(paneId))
    let splitCanvasId: ID | undefined
    let layoutDirty = false
    for (const node of liveTabs) {
      if (splitOf(space.splits, node.id)) {
        space.splits = removeFromSplits(space.splits, node.id)
        layoutDirty = true
      }
      const clearedCanvasId = this.browser.workPages.clearSplitForTab(node.id)
      if (clearedCanvasId) {
        layoutDirty = true
        if (node.id === activeId) splitCanvasId = clearedCanvasId
      }
      this.browser.dropLive(node.id)
      if (node.savedUrl) node.url = node.savedUrl
    }
    let activated = false
    if (wasActive && activeId) {
      const next = this.nextActiveAfter(space, activeId, splitPartner ?? this.splitCanvasForSpace(space, splitCanvasId))
      space.activeItemId = next
      if (space.id === this.browser.space.id) {
        if (next) {
          this.browser.activate(next)
          activated = true
        } else {
          layoutDirty = true
        }
      }
    }
    if (!activated && layoutDirty) this.browser.relayout()
    else this.browser.changed()
    const count = liveTabs.length
    this.browser.toast(count === 1 ? 'Unloaded 1 tab' : `Unloaded ${count} tabs`)
  }

  newTabInFolder(folderId: ID): void {
    let path: PinnedFolder[] | undefined
    for (const space of this.browser.state.spaces) {
      path = this.findFolderPath(space.pinned, folderId)
      if (path) break
    }
    const target = path?.[path.length - 1]
    if (!path || !target || target.live) return
    for (const ancestor of path) ancestor.open = true
    const item: PinnedTab = { kind: 'tab', id: newId(), url: 'about:blank', title: 'New Tab', lastActive: Date.now() }
    target.children.unshift(item)
    this.browser.activate(item.id)
  }

  restoreArchived(id: ID): void {
    const entry = this.browser.state.archive.find((archived) => archived.id === id)
    if (!entry) return
    this.browser.state.archive = this.browser.state.archive.filter((archived) => archived.id !== id)
    this.browser.setOverlay({ kind: 'none' }, false)
    this.newTab(entry.url, { spaceId: this.browser.store.space(entry.spaceId) ? entry.spaceId : undefined })
  }

  moveCanvasToSpace(id: ID, spaceId: ID): void {
    const hit = findCanvas(this.browser.state, id)
    const target = this.browser.store.space(spaceId)
    if (!hit || !target || hit.space.id === target.id) return
    this.browser.canvases.moveFiles(id, hit.space.profileId, target.profileId)
    hit.list.splice(hit.index, 1)
    target.pinned.push(hit.canvas)
    if (hit.space.activeItemId === id) hit.space.activeItemId = undefined
    this.browser.layout()
    this.browser.changed()
  }
}
