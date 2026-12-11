import type { Action } from '../../shared/actions'
import { normalizeHexColor, validateSeaPhase, validateSpaceChromeTheme } from '../../shared/chrome-theme'
import { cleanLiveSource, liveFolderName } from '../../shared/live-folders'
import { containsNode, findCanvas, findFolder, findInPinned, findItem, profileOfItem, spaceCanvases, spaceItems, walkPinned } from '../../shared/tree'
import type { ID, LiveSource, PinnedFolder, PinnedNode, Space } from '../../shared/types'
import { nativeTheme } from 'electron'
import type { Browser } from '../browser'
import { newId, SPACE_COLORS } from '../core/store'
import { abortSwipe } from '../core/swipe-nav'
import { applyView } from './window-state'
import { applySidebar, deletedProfileKeys, type SidebarMap } from '../sync/sidebar-map'
import { foldLinkedSpaces } from '../sync/space-link'

/** Spaces and the folders in them. */
export class Spaces {
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  switchSpace(id: ID): void {
    const space = this.browser.store.space(id)
    if (!space) return
    if (id !== this.browser.state.activeSpaceId) {
      const prevTab = this.browser.activeTab()
      this.browser.closeFindIfOpen(prevTab)
      if (prevTab && !prevTab.destroyed) abortSwipe(prevTab.wc)
      this.browser.clearFullscreenTab(this.browser.cur)
    }
    this.browser.closePeek()
    this.browser.state.activeSpaceId = id
    const nextActive = this.resolveSpaceActiveItem(space)
    space.activeItemId = nextActive
    if (nextActive) this.browser.activate(nextActive)
    else {
      this.browser.relayout()
      this.browser.focusWhatIsShown()
    }
    this.browser.bends.refresh()
  }

  private resolveSpaceActiveItem(space: Space): ID | undefined {
    const items = spaceItems(this.browser.state, space)
    const activeId = space.activeItemId
    const belongsToSpace =
      !!activeId &&
      (items.some((item) => item.id === activeId) ||
        spaceCanvases(space).some((canvas) => canvas.id === activeId) ||
        this.browser.work.getCanvasMeta(space.profileId, activeId)?.spaceId === space.id)
    if (belongsToSpace) return activeId
    const itemIds = new Set(items.map((item) => item.id))
    const mru = this.browser.tabs.mru
    return (
      mru.find((itemId) => itemIds.has(itemId) && this.browser.live.has(itemId)) ??
      mru.find((itemId) => itemIds.has(itemId)) ??
      space.today[0]?.id ??
      items[0]?.id
    )
  }

  reorderSpace(id: ID, toIndex: number): void {
    const spaces = this.browser.state.spaces
    const fromIndex = spaces.findIndex((space) => space.id === id)
    if (fromIndex < 0 || !Number.isFinite(toIndex)) return
    const targetIndex = Math.max(0, Math.min(spaces.length - 1, Math.trunc(toIndex)))
    if (targetIndex === fromIndex) return
    const [space] = spaces.splice(fromIndex, 1)
    spaces.splice(targetIndex, 0, space)
    this.browser.changed()
  }

  createSpace(action: Extract<Action, { type: 'createSpace' }>): void {
    let profileId =
      action.profileId && action.profileId !== 'new' && this.browser.store.profile(action.profileId)
        ? action.profileId
        : undefined
    if (!profileId) {
      profileId = newId()
      this.browser.state.profiles.push({ id: profileId, name: action.profileName || action.name, favorites: [] })
    }
    const space: Space = {
      id: newId(),
      name: action.name || 'New Space',
      emoji: action.emoji,
      color: normalizeHexColor(action.color) || SPACE_COLORS[this.browser.state.spaces.length % SPACE_COLORS.length],
      color2: action.color2 ? normalizeHexColor(action.color2) : undefined,
      appearance: action.appearance,
      background: action.background || undefined,
      chromeTheme: action.chromeTheme ? validateSpaceChromeTheme(action.chromeTheme) : undefined,
      seaPhase: validateSeaPhase(action.seaPhase),
      profileId,
      pinned: [],
      today: [],
      splits: []
    }
    const prevChromeStyle = this.browser.state.settings.chromeStyle
    if (action.chromeStyle === 'charcoal' || action.chromeStyle === 'space') {
      this.browser.state.settings.chromeStyle = action.chromeStyle
    }
    const chromeStyleChanged = this.browser.state.settings.chromeStyle !== prevChromeStyle
    this.browser.state.spaces.push(space)
    this.switchSpace(space.id)
    if (chromeStyleChanged) this.relayoutOtherWindows()
  }

  private relayoutOtherWindows(): void {
    for (const other of this.browser.wins) if (other !== this.browser.cur) this.browser.inWin(other, () => this.browser.layout())
  }

  /** Spaces sync merged edits from other computers (sync/sidebar.ts). */
  takeSynced(map: SidebarMap, links: Record<ID, ID>): void {
    const browser = this.browser
    const state = browser.state
    browser.captureCurrent()
    const spacesBefore = [...state.spaces]
    const itemsBefore = this.itemIds()
    const profileBefore = new Map([...itemsBefore].map((id) => [id, profileOfItem(state, id)]))
    const canvasProfileBefore = new Map(state.spaces.flatMap((space) => spaceCanvases(space).map((canvas) => [canvas.id, space.profileId] as const)))
    applySidebar(state, map, process.platform === 'darwin', newId)
    for (const space of state.spaces) {
      for (const canvas of spaceCanvases(space)) {
        const from = canvasProfileBefore.get(canvas.id)
        if (from && from !== space.profileId) browser.canvases.moveFiles(canvas.id, from, space.profileId)
      }
    }
    this.moveLinkedCanvasFiles(links)
    foldLinkedSpaces(state, links)
    this.keepWhatOnlyThisComputerHas(spacesBefore.filter((space) => !state.spaces.includes(space)))
    const used = new Set(state.spaces.map((space) => space.profileId))
    const deleted = deletedProfileKeys(map)
    const gone = state.profiles.filter((profile) => !used.has(profile.id) && deleted.has(profile.syncKey!))
    for (const profile of gone) {
      browser.work.closeProfile(profile.id)
      void browser.profiles.remove(profile.id)
    }
    state.profiles = state.profiles.filter((profile) => !gone.includes(profile))
    const itemsNow = this.itemIds()
    // A page keeps its profile's session: one whose space moved to another profile reopens there.
    for (const id of itemsBefore) if (!itemsNow.has(id) || profileOfItem(state, id) !== profileBefore.get(id)) browser.dropLive(id)
    browser.tabs.mru = browser.tabs.mru.filter((id) => itemsNow.has(id))
    if (browser.cur) applyView(state, browser.cur.view, (space, id) => browser.work.getCanvasMeta(space.profileId, id)?.spaceId === space.id)
    browser.adblock.sync(state.settings)
    nativeTheme.themeSource = state.settings.theme
    browser.relayout()
  }

  /** A canvas's files live in its profile's folder, and a linked space can take the synced space's profile. */
  private moveLinkedCanvasFiles(links: Record<ID, ID>): void {
    const spaceWithId = (id: ID) => this.browser.state.spaces.find((space) => space.id === id)
    for (const [hereId, syncedId] of Object.entries(links)) {
      const here = spaceWithId(hereId)
      const target = spaceWithId(syncedId)
      if (here && target) for (const canvas of spaceCanvases(here)) this.browser.canvases.moveFiles(canvas.id, here.profileId, target.profileId)
    }
  }

  /** Canvases and Today tabs never sync, so a space deleted on another computer hands them to the current space. */
  private keepWhatOnlyThisComputerHas(removed: Space[]): void {
    const state = this.browser.state
    const keeper = state.spaces.find((space) => space.id === state.activeSpaceId) ?? state.spaces[0]
    for (const space of removed) {
      const canvases = spaceCanvases(space).filter((canvas) => !findCanvas(state, canvas.id))
      for (const canvas of canvases) this.browser.canvases.moveFiles(canvas.id, space.profileId, keeper.profileId)
      keeper.pinned.push(...canvases)
      keeper.today.unshift(...space.today.filter((tab) => !findItem(state, tab.id)))
    }
  }

  private itemIds(): Set<ID> {
    return new Set(this.browser.state.spaces.flatMap((space) => spaceItems(this.browser.state, space).map((item) => item.id)))
  }

  deleteSpace(id: ID): void {
    if (this.browser.state.spaces.length <= 1) return this.browser.toast('You need at least one space')
    const space = this.browser.store.space(id)
    if (!space) return
    this.browser.workPool.closeSpace(id)
    const deletedIds = this.browser.work.deleteSpaceCanvases(space.profileId, id)
    for (const deletedId of deletedIds) this.browser.workPages.clearSplit(deletedId)
    this.browser.workPages.dropPages(deletedIds)
    for (const canvas of spaceCanvases(space)) this.browser.canvases.delete(canvas.id)
    for (const item of spaceItems(this.browser.state, space)) if (!this.browser.state.profiles.some((profile) => profile.favorites.includes(item))) this.browser.dropLive(item.id)
    this.browser.state.spaces = this.browser.state.spaces.filter((other) => other.id !== id)
    this.browser.state.settings.linkRoutes = this.browser.state.settings.linkRoutes.filter((route) => route.spaceId !== id)
    if (!this.browser.state.spaces.some((other) => other.profileId === space.profileId)) {
      const profile = this.browser.store.profile(space.profileId)
      for (const favorite of profile?.favorites ?? []) this.browser.dropLive(favorite.id)
      this.browser.state.profiles = this.browser.state.profiles.filter((other) => other.id !== space.profileId)
      if (this.browser.state.settings.littleArcProfileId === space.profileId) {
        this.browser.state.settings.littleArcProfileId = ''
      }
      this.browser.work.closeProfile(space.profileId)
      void this.browser.profiles.remove(space.profileId)
      this.browser.historySync?.profilesChanged()
    }
    if (this.browser.state.activeSpaceId === id) this.switchSpace(this.browser.state.spaces[0].id)
    else this.browser.changed()
  }

  createFolder(space: Space, name?: string, parentId?: ID): PinnedFolder | undefined {
    const cleanName = (typeof name === 'string' ? name.trim() : '') || 'New Folder'
    const parent = parentId !== undefined ? findNormalFolder(space.pinned, parentId) : undefined
    if (parentId !== undefined && !parent) return undefined
    const id = newId()
    if (parent && containsNode(parent, id)) return undefined
    const folder: PinnedFolder = { kind: 'folder', id, name: cleanName, open: true, children: [] }
    if (parent) {
      parent.open = true
      parent.children.unshift(folder)
    } else {
      space.pinned.unshift(folder)
    }
    this.browser.changed()
    return folder
  }

  saveLiveFolder(space: Space, id: ID | undefined, name: string, source: LiveSource): void {
    const live = cleanLiveSource(source)
    if (!live) return this.browser.toast('That address can’t be used as a feed')
    let folder = id ? findFolder(space, id) : undefined
    if (id && !folder) return
    if (!folder) {
      folder = { kind: 'folder', id: newId(), name: '', open: true, children: [] }
      space.pinned.unshift(folder)
    }
    folder.name = name.trim() || liveFolderName(live)
    if (JSON.stringify(folder.live) !== JSON.stringify(live)) {
      folder.live = live
      folder.liveError = undefined
    }
    this.browser.changed()
    void this.browser.liveFolders.refresh(folder.id)
  }

  deleteFolder(space: Space, id: ID): void {
    const hit = findInPinned(space.pinned, id)
    const folder = hit?.list[hit.index]
    if (!hit || folder?.kind !== 'folder') return
    if (!folder.live) {
      hit.list.splice(hit.index, 1, ...folder.children)
      return this.browser.changed()
    }
    hit.list.splice(hit.index, 1)
    this.browser.tabs.forgetPinned(space, folder.children)
  }

  updateSpace(action: Extract<Action, { type: 'updateSpace' }>): void {
    const space = this.browser.store.space(action.id)
    if (!space) return
    if (this.browser.colorPreview?.spaceId === space.id) this.browser.colorPreview = undefined
    if (action.name !== undefined) space.name = action.name
    if (action.emoji !== undefined) space.emoji = action.emoji || undefined
    if (action.color !== undefined) {
      const color = normalizeHexColor(action.color)
      if (color) space.color = color
    }
    if (action.color2 !== undefined) {
      if (action.color2 === '') space.color2 = undefined
      else {
        const color2 = normalizeHexColor(action.color2)
        if (color2) space.color2 = color2
      }
    }
    if (action.appearance !== undefined) {
      if (action.appearance === 'light' || action.appearance === 'dark') space.appearance = action.appearance
      else if (action.appearance === '') space.appearance = undefined
    }
    if (action.agentAccess !== undefined) {
      space.agentAccess = action.agentAccess === 'read' || action.agentAccess === 'act' ? action.agentAccess : undefined
      if (space.agentAccess !== 'act') this.browser.workPool.closeSpace(space.id)
    }
    if (action.background !== undefined) {
      if (action.background === 'sea') space.background = 'sea'
      else if (action.background === '') space.background = undefined
    }
    if (action.chromeTheme !== undefined) space.chromeTheme = action.chromeTheme === null ? undefined : validateSpaceChromeTheme(action.chromeTheme)
    if (action.seaPhase !== undefined) space.seaPhase = action.seaPhase === '' ? undefined : validateSeaPhase(action.seaPhase)
    const prevChromeStyle = this.browser.state.settings.chromeStyle
    if (action.chromeStyle === 'charcoal' || action.chromeStyle === 'space') {
      this.browser.state.settings.chromeStyle = action.chromeStyle
    }
    const chromeStyleChanged = this.browser.state.settings.chromeStyle !== prevChromeStyle
    if (action.profileId && action.profileId !== space.profileId && this.browser.store.profile(action.profileId)) {
      const prevProfileId = space.profileId
      this.browser.workPool.closeSpace(space.id)
      for (const meta of this.browser.work.listCanvases(prevProfileId, space.id)) {
        this.browser.workPages.clearSplit(meta.id)
      }
      this.browser.workPages.dropSpace(space.id)
      this.browser.work.moveSpaceCanvases(prevProfileId, action.profileId, space.id)
      for (const canvas of spaceCanvases(space)) this.browser.canvases.moveFiles(canvas.id, prevProfileId, action.profileId)
      for (const node of walkPinned(space.pinned)) if (node.kind === 'tab') this.browser.dropLive(node.id)
      for (const item of space.today) this.browser.dropLive(item.id)
      space.profileId = action.profileId
      if (!this.browser.state.spaces.some((other) => other.profileId === prevProfileId)) {
        const prevProfile = this.browser.store.profile(prevProfileId)
        for (const favorite of prevProfile?.favorites ?? []) this.browser.dropLive(favorite.id)
      }
      space.splits = []
      space.activeItemId = this.resolveSpaceActiveItem(space)
      if (space.id === this.browser.space.id) {
        if (space.activeItemId) {
          this.browser.activate(space.activeItemId)
          if (chromeStyleChanged) this.relayoutOtherWindows()
          this.browser.bends.refresh()
          return
        }
        if (chromeStyleChanged) this.relayoutOtherWindows()
        this.browser.relayout()
        this.browser.focusWhatIsShown()
        this.browser.bends.refresh()
        return
      }
    }
    if (chromeStyleChanged) this.relayoutOtherWindows()
    this.browser.relayout()
    this.browser.bends.refresh()
  }
}

function findNormalFolder(nodes: PinnedNode[], id: ID, seen = new Set<ID>()): PinnedFolder | undefined {
  for (const node of nodes) {
    if (node.kind !== 'folder' || seen.has(node.id)) continue
    seen.add(node.id)
    if (node.live) continue
    if (node.id === id) return node
    const hit = findNormalFolder(node.children, id, seen)
    if (hit) return hit
  }
  return undefined
}
