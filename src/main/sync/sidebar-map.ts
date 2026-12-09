import { validBend, type Bend } from '../../shared/bends.ts'
import { validateSeaPhase, validateSpaceChromeTheme, type SeaPhase, type SpaceChromeTheme } from '../../shared/chrome-theme.ts'
import { validSettingsPatch } from '../../shared/settings.ts'
import { walkPinned } from '../../shared/tree.ts'
import type { ID, PersistedState, PinnedFolder, PinnedNode, Profile, Settings, Space, TabItem } from '../../shared/types'

/** One synced value: the newest `time` wins, `device` breaks ties. `value: null` is a deletion. */
export interface SidebarEntry {
  time: number
  device: string
  value: unknown
}

export type SidebarMap = Record<string, SidebarEntry>

type Values = Map<string, unknown>

export const SYNCED_SETTINGS = [
  'archiveAfterHours',
  'searchEngine',
  'littleArcForExternalLinks',
  'littleCloseAfterHours',
  'peekPinnedLinks',
  'theme',
  'adblock',
  'adblockAllowlist',
  'floatVideos',
  'linkRoutes',
  'shortcuts'
] as const satisfies (keyof Settings)[]

const MAX_CLOCK_SKEW = 24 * 3600_000
const BEND = 'bend/'
// A YARC from before Bends writes `null` over records it doesn't know, so a deleted Bend is written as this instead.
const BEND_GONE = { gone: true }
const isBendGone = (value: unknown): boolean => !!value && typeof value === 'object' && (value as { gone?: unknown }).gone === true
const isBend = (key: string): boolean => key.startsWith(BEND)
const isUnreadableBend = (key: string, value: unknown): boolean => isBend(key) && value !== null && !isBendGone(value) && !validBend({ ...(value as object), id: key.slice(BEND.length) })
const isEmpty = (key: string, value: unknown): boolean => value === null || (isBend(key) && isBendGone(value))

export function syncedBends(map: SidebarMap): { bends: Bend[]; deleted: string[] } {
  const keys = Object.keys(map).filter((key) => key.startsWith(BEND))
  const id = (key: string) => key.slice(BEND.length)
  return {
    bends: keys.flatMap((key) => (alive(map, key) ? (validBend({ ...(map[key].value as object), id: id(key) }) ?? []) : [])),
    deleted: keys.filter((key) => isBendGone(map[key].value)).map(id)
  }
}

/** Profiles another computer deleted: their last space went there. */
export function deletedProfileKeys(map: SidebarMap): Set<string> {
  return new Set(Object.keys(map).flatMap((key) => (key.startsWith('profile/') && map[key].value === null ? [key.slice(8)] : [])))
}

/** Sent once, not on every change: a page's title and icon change as it's browsed. */
const sentOnce = (key: string) => key.startsWith('look/')

// Shortcuts are written with Cmd on a Mac and Ctrl elsewhere, so each kind of computer keeps its own.
const settingKey = (name: string, mac: boolean) => (name === 'shortcuts' ? `setting/shortcuts/${mac ? 'mac' : 'other'}` : `setting/${name}`)

export function newer(one: SidebarEntry | undefined, other: SidebarEntry): boolean {
  return !one || other.time > one.time || (other.time === one.time && other.device > one.device)
}

// Only a YARC from before Bends writes `null` over a Bend, so that `null` never wins.
const overwrittenBend = (key: string, entry: SidebarEntry | undefined): boolean => isBend(key) && entry?.value === null

export function mergeMaps(...maps: SidebarMap[]): SidebarMap {
  const merged: SidebarMap = {}
  for (const map of maps) {
    for (const [key, entry] of Object.entries(map)) {
      const kept = merged[key]
      const wins = !kept || (overwrittenBend(key, kept) === overwrittenBend(key, entry) ? newer(kept, entry) : overwrittenBend(key, kept))
      if (wins) merged[key] = entry
    }
  }
  return merged
}

export function ownEntries(map: SidebarMap, device: string): SidebarMap {
  return Object.fromEntries(Object.entries(map).filter(([, entry]) => entry.device === device))
}

/** Later than anything merged so far, so an edit here wins over what it was made on top of, even with this clock behind. */
export function nextTime(map: SidebarMap, now = Date.now()): number {
  const seen = Object.values(map).reduce((latest, entry) => (entry.time <= now + MAX_CLOCK_SKEW ? Math.max(latest, entry.time) : latest), 0)
  return Math.max(now, seen + 1)
}

export function alive(map: SidebarMap, key: string): boolean {
  const value = map[key]?.value
  return value !== undefined && !isEmpty(key, value)
}

/** Pinned tabs and favorites keep the address they were pinned with, not wherever they were browsed to. */
export function settleSavedUrls(state: PersistedState): boolean {
  const items = [...state.profiles.flatMap((profile) => profile.favorites), ...state.spaces.flatMap((space) => [...walkPinned(space.pinned)].flatMap((node) => (node.kind === 'tab' ? [node] : [])))]
  const unsettled = items.filter((item) => !item.savedUrl)
  for (const item of unsettled) item.savedUrl = item.url
  return unsettled.length > 0
}

export function sidebarValues(state: PersistedState, mac: boolean, bends: readonly Bend[] = []): Values {
  const values: Values = new Map()
  for (const bend of bends) values.set(`${BEND}${bend.id}`, bend)
  const keyOf = new Map(state.profiles.map((profile) => [profile.id, profile.syncKey]))
  for (const profile of state.profiles) {
    if (!profile.syncKey) continue
    values.set(`profile/${profile.syncKey}`, { name: profile.name })
    values.set(`favorites/${profile.syncKey}`, profile.favorites.map((favorite) => favorite.id))
    for (const favorite of profile.favorites) {
      values.set(`favorite/${favorite.id}`, { profile: profile.syncKey, url: favorite.savedUrl ?? favorite.url, title: favorite.savedTitle ?? null })
      setLook(values, favorite)
    }
  }
  const spaces = state.spaces.filter((space) => keyOf.get(space.profileId))
  values.set('spaces', spaces.map((space) => space.id))
  for (const space of spaces) {
    const { name, emoji, color, color2, appearance, background, chromeTheme, seaPhase } = space
    values.set(`space/${space.id}`, {
      name,
      emoji: emoji ?? null,
      color,
      color2: color2 ?? null,
      appearance: appearance ?? null,
      background: background ?? null,
      chromeTheme: chromeTheme ?? null,
      seaPhase: seaPhase ?? null,
      profile: keyOf.get(space.profileId)
    })
    addChildren(values, space.id, space.pinned)
  }
  for (const name of SYNCED_SETTINGS) values.set(settingKey(name, mac), state.settings[name])
  return values
}

function addChildren(values: Values, parent: ID, nodes: PinnedNode[]): void {
  const synced = nodes.filter((node) => node.kind !== 'canvas')
  values.set(`children/${parent}`, synced.map((node) => node.id))
  for (const node of synced) {
    if (node.kind === 'tab') {
      values.set(`node/${node.id}`, { kind: 'tab', parent, url: node.savedUrl ?? node.url, title: node.savedTitle ?? null })
      setLook(values, node)
    } else if (node.kind === 'folder') {
      values.set(`node/${node.id}`, { kind: 'folder', parent, name: node.name, live: node.live ?? null })
      // A live folder's tabs come from its source on each computer.
      if (!node.live) addChildren(values, node.id, node.children)
    }
  }
}

function setLook(values: Values, item: TabItem): void {
  values.set(`look/${item.id}`, { title: item.title, favicon: item.favicon ?? null })
}

/** `base` plus this computer's edits since it: every value that differs from base gets a new entry. */
export function stampChanges(base: SidebarMap, values: Values, device: string, time = nextTime(base)): SidebarMap {
  const out: SidebarMap = { ...base }
  for (const [key, value] of values) {
    const before = base[key]
    const known = before && !isEmpty(key, before.value)
    if (before && isUnreadableBend(key, before.value)) continue
    if (known && (sentOnce(key) || same(before.value, value) || sameBend(key, before.value, value))) continue
    out[key] = { time, device, value }
  }
  // A setting is never deleted, and each kind of computer only has its own shortcuts.
  const deleted = Object.keys(base).filter((key) => !isEmpty(key, base[key].value) && !values.has(key) && !key.startsWith('setting/') && !isUnreadableBend(key, base[key].value))
  for (const key of deleted) out[key] = { time, device, value: isBend(key) ? BEND_GONE : null }
  return out
}

// A newer version's record may hold fields this one doesn't know: it stays theirs while the Bend is unchanged here.
function sameBend(key: string, recorded: unknown, mine: unknown): boolean {
  return isBend(key) && !!recorded && typeof recorded === 'object' && same(validBend({ ...recorded, id: key.slice(BEND.length) }), mine)
}

function same(one: unknown, other: unknown): boolean {
  return JSON.stringify(one) === JSON.stringify(other)
}

interface SpaceValue {
  name: string
  emoji: string | null
  color: string
  color2: string | null
  appearance: 'light' | 'dark' | null
  /** Missing from records an older YARC wrote. */
  background?: 'sea' | null
  chromeTheme?: SpaceChromeTheme | null
  seaPhase?: SeaPhase | null
  profile: string
}

type NodeValue = { kind: 'tab'; parent: ID; url: string; title: string | null } | { kind: 'folder'; parent: ID; name: string; live: PinnedFolder['live'] | null }

interface FavoriteValue {
  profile: string
  url: string
  title: string | null
}

interface LookValue {
  title: string
  favicon: string | null
}

/**
 * Makes `state` say what `map` says, keeping the objects of items that stay so their open pages stay too.
 * Anything the map has never heard of (new here, a canvas, a Today tab) keeps its place.
 */
export function applySidebar(state: PersistedState, map: SidebarMap, mac: boolean, newId: () => ID): void {
  const value = <T>(key: string) => (alive(map, key) ? (map[key].value as T) : undefined)
  const heard = (key: string) => key in map
  const profileFor = (key: string): Profile => {
    // The key also names the profile's history folder in the sync folder.
    if (!/^[0-9a-f]{16,64}$/.test(key)) return state.profiles[0]
    let profile = state.profiles.find((candidate) => candidate.syncKey === key)
    if (!profile) {
      profile = { id: newId(), name: value<{ name: string }>(`profile/${key}`)?.name ?? 'Profile', favorites: [], syncKey: key }
      state.profiles.push(profile)
    }
    return profile
  }
  for (const profile of state.profiles) {
    const synced = profile.syncKey && value<{ name: string }>(`profile/${profile.syncKey}`)
    if (synced) profile.name = synced.name
  }

  const items = new Map<ID, TabItem>()
  const folders = new Map<ID, PinnedFolder>()
  for (const profile of state.profiles) for (const favorite of profile.favorites) items.set(favorite.id, favorite)
  for (const space of state.spaces) {
    for (const tab of space.today) items.set(tab.id, tab)
    for (const node of walkPinned(space.pinned)) {
      if (node.kind === 'tab') items.set(node.id, node)
      if (node.kind === 'folder') folders.set(node.id, node)
    }
  }
  const look = (id: ID, url: string): LookValue => value<LookValue>(`look/${id}`) ?? { title: url, favicon: null }
  const tabFrom = (id: ID, url: string, title: string | null): TabItem => {
    const existing = items.get(id)
    if (existing) {
      if (existing.savedUrl && existing.url === existing.savedUrl) existing.url = url
      existing.savedUrl = url
      existing.savedTitle = title ?? undefined
      return existing
    }
    const { title: pageTitle, favicon } = look(id, url)
    return { id, url, title: pageTitle, favicon: favicon ?? undefined, savedUrl: url, savedTitle: title ?? undefined, lastActive: 0 }
  }

  const nodesUnder = new Map<ID, ID[]>()
  for (const key of Object.keys(map)) {
    const node = key.startsWith('node/') && value<NodeValue>(key)
    if (node) nodesUnder.set(node.parent, [...(nodesUnder.get(node.parent) ?? []), key.slice('node/'.length)])
  }
  const placed = new Set<ID>()
  const place = (id: ID): PinnedNode[] => {
    const node = value<NodeValue>(`node/${id}`)
    if (!node || placed.has(id)) return []
    placed.add(id)
    if (node.kind === 'tab') return [Object.assign(tabFrom(id, node.url, node.title), { kind: 'tab' as const })]
    const folder = folders.get(id) ?? { kind: 'folder', id, name: node.name, open: false, children: [] }
    folder.name = node.name
    folder.live = node.live ?? undefined
    if (!folder.live) folder.children = build(id, folder.children)
    return [folder]
  }
  const build = (parent: ID, local: PinnedNode[]): PinnedNode[] => {
    const synced = ordered(value<ID[]>(`children/${parent}`), nodesUnder.get(parent) ?? []).flatMap(place)
    return keepUnheard(synced, local, (node) => !heard(`node/${node.id}`))
  }

  const spaceIds = ordered(value<ID[]>('spaces'), Object.keys(map).flatMap((key) => (key.startsWith('space/') && alive(map, key) ? [key.slice(6)] : [])))
  const synced = spaceIds.flatMap((id): Space[] => {
    const spaceValue = value<SpaceValue>(`space/${id}`)
    if (!spaceValue) return []
    const space = state.spaces.find((candidate) => candidate.id === id) ?? { id, name: '', color: '', profileId: '', pinned: [], today: [], splits: [] }
    space.name = spaceValue.name
    space.emoji = spaceValue.emoji ?? undefined
    space.color = spaceValue.color
    space.color2 = spaceValue.color2 ?? undefined
    space.appearance = spaceValue.appearance ?? undefined
    // An older YARC writes the space without it; that keeps this computer's.
    if ('background' in spaceValue) space.background = spaceValue.background ?? undefined
    if ('chromeTheme' in spaceValue) space.chromeTheme = spaceValue.chromeTheme === null ? undefined : validateSpaceChromeTheme(spaceValue.chromeTheme)
    if ('seaPhase' in spaceValue) space.seaPhase = spaceValue.seaPhase === null ? undefined : validateSeaPhase(spaceValue.seaPhase)
    space.profileId = profileFor(spaceValue.profile).id
    space.pinned = build(id, space.pinned)
    return [space]
  })
  const before = state.spaces
  state.spaces = keepUnheard(synced, state.spaces, (space) => !heard(`space/${space.id}`))
  // Two computers each deleting the other's last space: keep these, and they sync back.
  if (!state.spaces.length) state.spaces = before
  for (const space of state.spaces) {
    if (heard(`space/${space.id}`)) continue
    space.pinned = build(space.id, space.pinned)
  }
  // Moved into a folder another computer deleted, or two folders moved into each other at once: keep them in the first space.
  const topUnplaced = (id: ID): ID => {
    const seen = new Set([id])
    for (let at = id; ; ) {
      const parent = value<NodeValue>(`node/${at}`)?.parent
      if (!parent || seen.has(parent) || placed.has(parent) || !value<NodeValue>(`node/${parent}`)) return at
      seen.add(parent)
      at = parent
    }
  }
  // A live folder doesn't build what is under it, so whatever is left after placing its chain goes on its own.
  const unplaced = [...nodesUnder.values()].flat().sort().flatMap((id) => (placed.has(id) ? [] : [...place(topUnplaced(id)), ...place(id)]))
  state.spaces[0].pinned.push(...unplaced)

  // A tab pinned on one computer while another made it a favorite stays pinned; the favorite is deleted at the next stamp.
  const pinnedIds = new Set(state.spaces.flatMap((space) => [...walkPinned(space.pinned)].map((node) => node.id)))
  for (const profile of state.profiles) {
    if (!profile.syncKey) continue
    const isFavoriteHere = (key: string) => key.startsWith('favorite/') && !pinnedIds.has(key.slice(9)) && value<FavoriteValue>(key)?.profile === profile.syncKey
    const ids = Object.keys(map).flatMap((key) => (isFavoriteHere(key) ? [key.slice(9)] : []))
    const favorites = ordered(value<ID[]>(`favorites/${profile.syncKey}`), ids).map((id) => {
      const favorite = value<FavoriteValue>(`favorite/${id}`)!
      const item: TabItem & { kind?: string } = tabFrom(id, favorite.url, favorite.title)
      delete item.kind
      return item
    })
    profile.favorites = keepUnheard(favorites, profile.favorites, (favorite) => !heard(`favorite/${favorite.id}`) && !pinnedIds.has(favorite.id))
  }
  const sidebarIds = new Set([...state.profiles.flatMap((profile) => profile.favorites), ...state.spaces.flatMap((space) => [...walkPinned(space.pinned)])].map((item) => item.id))
  for (const space of state.spaces) space.today = space.today.filter((tab) => !sidebarIds.has(tab.id))

  for (const name of SYNCED_SETTINGS) {
    const setting = value<unknown>(settingKey(name, mac))
    if (setting !== undefined) Object.assign(state.settings, validSettingsPatch(state.settings, { [name]: setting }, mac))
  }
}

/** `order` first, then whatever else belongs here, oldest key first. */
function ordered(order: ID[] | undefined, members: ID[]): ID[] {
  const set = new Set(members)
  const first = (order ?? []).filter((id) => set.has(id))
  const rest = members.filter((id) => !first.includes(id)).sort()
  return [...first, ...rest]
}

/** Puts the items the sync never heard of back where they were. */
function keepUnheard<T extends { id: ID }>(synced: T[], local: T[], unheard: (item: T) => boolean): T[] {
  const out = [...synced]
  local.forEach((item, index) => {
    if (unheard(item) && !out.some((other) => other.id === item.id)) out.splice(Math.min(index, out.length), 0, item)
  })
  return out
}
