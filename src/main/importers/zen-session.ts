import { randomUUID } from 'node:crypto'
import type { PinnedFolder, PinnedNode, TabItem } from '../../shared/types'
import { isImportableUrl, isObj, num, str, type Obj } from './loose-json.ts'

const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : [])

const MOZLZ4_MAX = 64 * 1024 * 1024

/** Firefox's .jsonlz4 files: "mozLz40\0", the decompressed size (u32 LE), then one raw LZ4 block. */
export function readMozLz4(file: Uint8Array, maxBytes = MOZLZ4_MAX): Buffer {
  const buf = Buffer.from(file.buffer, file.byteOffset, file.byteLength)
  if (buf.length < 12 || buf.toString('latin1', 0, 8) !== 'mozLz40\0') throw new Error('Not a mozLz4 file')
  const size = buf.readUInt32LE(8)
  const safeMax = Number.isFinite(maxBytes) ? maxBytes : MOZLZ4_MAX
  const cap = Math.min(Math.max(0, safeMax), MOZLZ4_MAX)
  const lz4MaxRatio = 255
  if (size > cap || size > (buf.length - 12) * lz4MaxRatio + 64) throw new Error('Corrupt mozLz4 data: uncompressed size exceeds limit')
  return lz4Block(buf.subarray(12), size)
}

function lz4Block(src: Buffer, size: number): Buffer {
  const corrupt = (): Error => new Error('Corrupt mozLz4 data')
  if (size > 0 && src.length === 0) throw corrupt()
  const out = Buffer.alloc(size)
  let i = 0
  let o = 0
  const length = (n: number): number => {
    if (n < 15) return n
    let b: number
    do {
      if (i >= src.length) throw corrupt()
      b = src[i++]
      n += b
    } while (b === 255)
    return n
  }
  while (i < src.length) {
    const token = src[i++]
    const literals = length(token >> 4)
    if (i + literals > src.length || o + literals > size) throw corrupt()
    src.copy(out, o, i, i + literals)
    i += literals
    o += literals
    const lastSequenceIsLiteralsOnly = i === src.length
    if (lastSequenceIsLiteralsOnly) break
    if (i + 2 > src.length) throw corrupt()
    const offset = src[i] | (src[i + 1] << 8)
    i += 2
    const match = length(token & 15) + 4
    if (offset === 0 || offset > o || o + match > size) throw corrupt()
    // Byte by byte: the copy may overlap itself.
    for (let k = 0; k < match; k++) out[o + k] = out[o - offset + k]
    o += match
  }
  if (o !== size) throw corrupt()
  return out
}

export interface IniProfile {
  name: string
  path: string
  /** `path` is relative to the folder holding profiles.ini. */
  relative: boolean
}

/** The one Zen opens by default first. */
export function parseProfilesIni(text: string): IniProfile[] {
  const sections: { name: string; values: Map<string, string> }[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const header = /^\[(.+)\]$/.exec(line)
    if (header) sections.push({ name: header[1], values: new Map() })
    else if (sections.length && line.includes('=') && !line.startsWith(';') && !line.startsWith('#')) {
      const at = line.indexOf('=')
      sections[sections.length - 1].values.set(line.slice(0, at).trim(), line.slice(at + 1).trim())
    }
  }
  // Firefox 67+ keeps a default per installation ([Install<hash>] Default=<path>); older files mark one with Default=1.
  const installDefault = sections.find((s) => s.name.startsWith('Install'))?.values.get('Default')
  const profiles = sections
    .filter((s) => /^Profile\d+$/.test(s.name) && s.values.get('Path'))
    .map((s) => ({
      name: s.values.get('Name') || s.values.get('Path')!,
      path: s.values.get('Path')!,
      relative: s.values.get('IsRelative') !== '0',
      rank: s.values.get('Path') === installDefault ? 0 : s.values.get('Default') === '1' ? 1 : 2
    }))
  return profiles.sort((a, b) => a.rank - b.rank).map(({ name, path, relative }) => ({ name, path, relative }))
}

const PREF_LINE = /^user_pref\(("(?:[^"\\]|\\.)*"),[ \t]*([^ \t\r\n][^\r\n]*)\);$/

export function parsePrefs(text: string): Map<string, string | number | boolean> {
  const prefs = new Map<string, string | number | boolean>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (!line.startsWith('user_pref(') || !line.endsWith(');')) continue
    const m = PREF_LINE.exec(line)
    if (!m) continue
    try {
      const value: unknown = JSON.parse(m[2])
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') prefs.set(JSON.parse(m[1]), value)
    } catch {}
  }
  return prefs
}

const DEFAULT_CONTAINERS: Record<number, string> = { 1: 'Personal', 2: 'Work', 3: 'Banking', 4: 'Shopping' }

/** The built-in four have no name stored. */
export function parseContainers(json: unknown): Map<number, string> {
  const names = new Map<number, string>()
  for (const c of objects(isObj(json) ? json.identities : undefined)) {
    const id = num(c.userContextId)
    const name = str(c.name) ?? (id === undefined ? undefined : DEFAULT_CONTAINERS[id])
    if (id !== undefined && name && c.public !== false) names.set(id, name)
  }
  return names
}

export interface ParsedZenProfile {
  /** The userContextId of its spaces. */
  key: string
  name: string
  favorites: TabItem[]
}

export interface ParsedZenSplit {
  id: string
  dir: 'row' | 'column'
  itemIds: string[]
  sizes?: number[]
}

export interface ParsedZenFolderMeta {
  folderId: string
  zenId: string
  parentId?: string
  userIcon?: string
  saveOnWindowClose?: boolean
  prevSiblingInfo?: { type?: string; id?: string }
}

export interface ZenSessionStats {
  totalTabs: number
  imported: number
  skipped: number
  emptyPlaceholders: number
  glanceTabs: number
  unimportableTabs: number
  splits: number
}

export interface ParsedZenSpace {
  zenId: string
  name: string
  emoji?: string
  color: string
  color2?: string
  themeOpacity?: number
  profileKey: string
  pinned: PinnedNode[]
  today: TabItem[]
  splits?: ParsedZenSplit[]
  folderMeta?: ParsedZenFolderMeta[]
}

export interface ParsedZen {
  profiles: ParsedZenProfile[]
  spaces: ParsedZenSpace[]
  /** Distinct essentials (each profile may get its own copy). */
  essentials: number
  activeSpaceId?: string
  stats: ZenSessionStats
}

export interface ParseZenOptions {
  palette?: string[]
  containers?: Map<number, string>
  /** Essentials only show in spaces of their container. */
  containerEssentials?: boolean
  activeSpace?: string
  now?: number
}

interface IndexedTab {
  tab: Obj
  rawIndex: number
}

/** Spaces get one profile per container they use: containers keep cookies apart like profiles do. */
export function parseZenSession(session: unknown, opts: ParseZenOptions = {}): ParsedZen {
  const s = isObj(session) ? session : {}
  const now = opts.now ?? Date.now()
  const palette = opts.palette?.length ? opts.palette : ['#7c3aed']
  const rawTabs = objects(s.tabs)
  let emptyPlaceholders = 0
  let glanceTabs = 0
  const tabs: IndexedTab[] = []
  rawTabs.forEach((t, rawIndex) => {
    if (t.zenIsEmpty === true) {
      emptyPlaceholders++
      return
    }
    if (t.zenIsGlance === true) {
      glanceTabs++
      return
    }
    tabs.push({ tab: t, rawIndex })
  })
  const folders = objects(s.folders)
  const zenSpaces = objects(s.spaces).filter((sp) => str(sp.uuid))
  const splitViewData = objects(s.splitViewData)

  const containerOf = (space: Obj): number => num(space.containerTabId) ?? 0
  const containers = [...new Set(zenSpaces.map(containerOf))]
  const profiles: ParsedZenProfile[] = containers.map((c) => ({
    key: String(c),
    name: containers.length === 1 || c === 0 ? 'Zen' : (opts.containers?.get(c) ?? `Container ${c}`),
    favorites: []
  }))

  let importedTabs = 0
  let totalSplits = 0

  const spaces = zenSpaces.map((space, i): ParsedZenSpace => {
    const zenId = str(space.uuid)!
    const [color, color2] = themeColors(space.theme)
    const opacity = themeOpacity(space.theme)
    const built = spaceTabs(zenId, tabs, folders, now)
    importedTabs += built.importedCount
    const splits = parseSplitViews(splitViewData, zenId, built.tabIdByZenRef, tabs)
    totalSplits += splits.length
    const out: ParsedZenSpace = {
      zenId,
      name: str(space.name) ?? `Space ${i + 1}`,
      color: color ?? palette[i % palette.length],
      profileKey: String(containerOf(space)),
      pinned: built.pinned,
      today: built.today
    }
    if (color2 && color2 !== color) out.color2 = color2
    if (opacity !== undefined) out.themeOpacity = opacity
    const emoji = iconEmoji(space.icon)
    if (emoji) out.emoji = emoji
    if (splits.length) out.splits = splits
    if (built.folderMeta.length) out.folderMeta = built.folderMeta
    return out
  })

  let essentials = 0
  for (const { tab } of tabs) {
    if (tab.zenEssential !== true) continue
    const item = toTab(tab, true, now)
    if (!item) continue
    essentials++
    importedTabs++
    const owner = profiles.find((p) => p.key === String(num(tab.userContextId) ?? 0)) ?? profiles[0]
    for (const p of opts.containerEssentials ? [owner] : profiles) p?.favorites.push({ ...item, id: randomUUID() })
  }

  const unimportableTabs = Math.max(0, tabs.length - importedTabs)
  const stats: ZenSessionStats = {
    totalTabs: rawTabs.length,
    imported: importedTabs,
    skipped: emptyPlaceholders + glanceTabs + unimportableTabs,
    emptyPlaceholders,
    glanceTabs,
    unimportableTabs,
    splits: totalSplits
  }

  const active = opts.activeSpace ?? str(s.activeZenSpace)
  return { profiles, spaces, essentials, activeSpaceId: spaces.some((sp) => sp.zenId === active) ? active : undefined, stats }
}

function parsePrevSiblingInfo(raw: unknown): { type?: string; id?: string } | undefined {
  if (!isObj(raw)) return undefined
  const type = str(raw.type)
  const id = str(raw.id)
  if (!type && !id) return undefined
  return { ...(type ? { type } : {}), ...(id ? { id } : {}) }
}

/** Reorders sibling folders in-place when `prevSiblingInfo` is present, leaving unspecified items intact. */
function applyPrevSiblingOrder(nodes: PinnedNode[], nodeZenId: Map<string, string>, prevByFolderId: Map<string, { type?: string; id?: string }>): void {
  const withInfo = nodes.filter((n) => n.kind === 'folder' && prevByFolderId.has(n.id))
  if (!withInfo.length) return

  // Apply 'start' anchors first (preserving original relative order among them).
  const startFolders = withInfo.filter((n) => prevByFolderId.get(n.id)?.type === 'start')
  if (startFolders.length) {
    const startSet = new Set(startFolders)
    const rest = nodes.filter((n) => !startSet.has(n))
    nodes.length = 0
    nodes.push(...startFolders, ...rest)
  }

  // Apply explicit predecessor anchors (`prevSiblingInfo.id`) in bounded passes to handle chains safely.
  const anchored = withInfo.filter((n) => {
    const info = prevByFolderId.get(n.id)
    return info && info.type !== 'start' && info.id
  })
  for (let pass = 0; pass < anchored.length; pass++) {
    let moved = false
    for (const folder of anchored) {
      const targetZenId = prevByFolderId.get(folder.id)?.id
      if (!targetZenId) continue
      const targetIdx = nodes.findIndex((n) => nodeZenId.get(n.id) === targetZenId)
      const curIdx = nodes.indexOf(folder)
      if (targetIdx === -1 || curIdx === -1 || curIdx === targetIdx + 1) continue
      nodes.splice(curIdx, 1)
      const insertAt = nodes.findIndex((n) => nodeZenId.get(n.id) === targetZenId) + 1
      nodes.splice(insertAt, 0, folder)
      moved = true
    }
    if (!moved) break
  }
}

/** Folders go at the place of their first tab, refined by `prevSiblingInfo` when present. */
function spaceTabs(
  spaceId: string,
  tabs: IndexedTab[],
  folders: Obj[],
  now: number
): {
  pinned: PinnedNode[]
  today: TabItem[]
  folderMeta: ParsedZenFolderMeta[]
  tabIdByZenRef: Map<string, string>
  importedCount: number
} {
  const pinned: PinnedNode[] = []
  const today: TabItem[] = []
  const folderMeta: ParsedZenFolderMeta[] = []
  const nodeZenId = new Map<string, string>()
  const prevByFolderId = new Map<string, { type?: string; id?: string }>()
  const tabIdByZenRef = new Map<string, string>()
  let importedCount = 0

  const own = new Map<string, Obj>()
  for (const f of folders) {
    const id = str(f.id)
    if (id && f.workspaceId === spaceId) own.set(id, f)
  }
  const placed = new Map<string, PinnedFolder>()
  const place = (id: string, seen = new Set<string>()): PinnedFolder | undefined => {
    const done = placed.get(id)
    if (done) return done
    const folder = own.get(id)
    if (!folder) return undefined
    seen.add(id)
    const parentId = str(folder.parentId)
    const parent = parentId && !seen.has(parentId) ? place(parentId, seen) : undefined
    const node: PinnedFolder = { kind: 'folder', id: randomUUID(), name: str(folder.name) ?? 'Untitled folder', open: folder.collapsed !== true, children: [] }
    placed.set(id, node)
    nodeZenId.set(node.id, id)

    const prevSiblingInfo = parsePrevSiblingInfo(folder.prevSiblingInfo)
    if (prevSiblingInfo) prevByFolderId.set(node.id, prevSiblingInfo)

    const userIcon = str(folder.userIcon)
    const saveOnWindowClose = typeof folder.saveOnWindowClose === 'boolean' ? folder.saveOnWindowClose : undefined
    const meta: ParsedZenFolderMeta = { folderId: node.id, zenId: id }
    if (parentId) meta.parentId = parentId
    if (userIcon) meta.userIcon = userIcon
    if (saveOnWindowClose !== undefined) meta.saveOnWindowClose = saveOnWindowClose
    if (prevSiblingInfo) meta.prevSiblingInfo = prevSiblingInfo
    folderMeta.push(meta)

    const siblings = parent ? parent.children : pinned
    siblings.push(node)
    return node
  }

  const registerTabRefs = (tab: Obj, rawIndex: number, itemId: string) => {
    const syncId = str(tab.zenSyncId)
    const tabId = str(tab.id)
    if (syncId) {
      tabIdByZenRef.set(syncId, itemId)
      nodeZenId.set(itemId, syncId)
    }
    if (tabId) {
      tabIdByZenRef.set(tabId, itemId)
      if (!nodeZenId.has(itemId)) nodeZenId.set(itemId, tabId)
    }
    tabIdByZenRef.set(String(rawIndex), itemId)
  }

  for (const { tab, rawIndex } of tabs) {
    if (tab.zenWorkspace !== spaceId || tab.zenEssential === true) continue
    if (tab.pinned === true) {
      const item = toTab(tab, true, now)
      if (!item) continue
      importedCount++
      registerTabRefs(tab, rawIndex, item.id)
      const folder = typeof tab.groupId === 'string' ? place(tab.groupId) : undefined
      const siblings = folder ? folder.children : pinned
      siblings.push({ kind: 'tab', ...item })
    } else {
      const item = toTab(tab, false, now)
      if (item) {
        importedCount++
        registerTabRefs(tab, rawIndex, item.id)
        today.push(item)
      }
    }
  }
  for (const emptyFolderId of own.keys()) place(emptyFolderId)

  const reorderTree = (list: PinnedNode[]) => {
    applyPrevSiblingOrder(list, nodeZenId, prevByFolderId)
    for (const n of list) {
      if (n.kind === 'folder' && n.children.length) reorderTree(n.children)
    }
  }
  reorderTree(pinned)

  today.sort((a, b) => b.lastActive - a.lastActive)
  return { pinned, today, folderMeta, tabIdByZenRef, importedCount }
}

const MAX_SPLIT_PANES = 4

/** Parses real Zen `splitViewData` entries for one space; folder `groups` are never passed here. */
function parseSplitViews(splitViewData: Obj[], spaceId: string, tabIdByZenRef: Map<string, string>, tabs: IndexedTab[]): ParsedZenSplit[] {
  if (!splitViewData.length) return []
  const splits: ParsedZenSplit[] = []
  const usedTabs = new Set<string>()

  for (const entry of splitViewData) {
    const entryId = str(entry.id) ?? randomUUID()
    const rawRefs = Array.isArray(entry.tabs) ? entry.tabs : Array.isArray(entry.tabIds) ? entry.tabIds : []
    const resolved: string[] = []
    for (const ref of rawRefs) {
      const key = typeof ref === 'string' ? ref : typeof ref === 'number' && Number.isInteger(ref) ? String(ref) : undefined
      if (!key) continue
      const itemId = tabIdByZenRef.get(key)
      if (itemId && !resolved.includes(itemId) && !usedTabs.has(itemId)) resolved.push(itemId)
    }
    // Fallback: tabs tagged directly with `zenSplitViewId === entry.id` in this space.
    if (resolved.length < 2 && str(entry.id)) {
      for (const { tab, rawIndex } of tabs) {
        if (tab.zenWorkspace !== spaceId || str(tab.zenSplitViewId) !== entry.id) continue
        const itemId = tabIdByZenRef.get(str(tab.zenSyncId) ?? str(tab.id) ?? String(rawIndex))
        if (itemId && !resolved.includes(itemId) && !usedTabs.has(itemId)) resolved.push(itemId)
      }
    }
    if (resolved.length < 2) continue
    const itemIds = resolved.slice(0, MAX_SPLIT_PANES)
    for (const id of itemIds) usedTabs.add(id)

    const dir: 'row' | 'column' = str(entry.gridType) === 'hsep' ? 'column' : 'row'
    const rawSizes = Array.isArray(entry.sizes) ? entry.sizes.map(num).filter((v): v is number => v !== undefined && v > 0) : undefined
    const sizes = rawSizes && rawSizes.length === itemIds.length ? rawSizes : undefined
    const split: ParsedZenSplit = { id: entryId, dir, itemIds }
    if (sizes) split.sizes = sizes
    splits.push(split)
  }
  return splits
}

function toTab(tab: Obj, saved: boolean, now: number): TabItem | undefined {
  const entries = objects(tab.entries)
  const current = entries[Math.min(Math.max((num(tab.index) ?? entries.length) - 1, 0), entries.length - 1)]
  const initial = isObj(tab._zenPinnedInitialState) && isObj(tab._zenPinnedInitialState.entry) ? tab._zenPinnedInitialState.entry : undefined
  const url = saved ? (str(initial?.url) ?? str(current?.url)) : str(current?.url)
  if (!isImportableUrl(url)) return undefined
  const label = str(tab.zenStaticLabel)
  const item: TabItem = {
    id: randomUUID(),
    url,
    title: label ?? (saved ? str(initial?.title) : undefined) ?? str(current?.title) ?? url,
    lastActive: num(tab.lastAccessed) ?? now
  }
  const favicon = str(tab.image)
  if (favicon && /^(data:image\/|https:)/.test(favicon)) item.favicon = favicon
  if (saved) {
    item.savedUrl = url
    if (label) item.savedTitle = label
  }
  return item
}

/** The primary color first. */
function themeColors(theme: unknown): string[] {
  const colors = objects(isObj(theme) ? theme.gradientColors : undefined)
  const primary = colors.find((x) => x.isPrimary === true) ?? colors[0]
  return [primary, ...colors.filter((x) => x !== primary)].map((x) => rgbHex(x?.c)).filter((c) => c !== undefined)
}

function themeOpacity(theme: unknown): number | undefined {
  if (!isObj(theme)) return undefined
  const op = num(theme.opacity)
  if (op === undefined || op < 0 || op > 1) return undefined
  return op
}

function rgbHex(c: unknown): string | undefined {
  if (!Array.isArray(c) || c.length < 3) return undefined
  const rgb = c.slice(0, 3).map(num)
  if (rgb.some((v) => v === undefined)) return undefined
  return '#' + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v!))).toString(16).padStart(2, '0')).join('')
}

/** Zen stores an emoji, or an icon file path/URL that YARC can't show. */
function iconEmoji(icon: unknown): string | undefined {
  const s = str(icon)
  if (!s || /^([a-z-]+:|\/)/i.test(s) || [...s].length > 4) return undefined
  return s
}
