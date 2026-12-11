import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { AGENT_DEFAULT_PORT } from '../../shared/agent.ts'
import { normalizeBookmarkUrl, type BookmarkNode } from '../../shared/bookmarks.ts'
import { FIRST_SPACE, SPACE_COLORS } from '../../shared/colors.ts'
import { writeFileAtomic } from './atomic-file.ts'
import { upgradeSplit } from '../../shared/split.ts'
import type { PersistedState, Profile, Settings, Space } from '../../shared/types.ts'

export const newId = (): string => randomUUID()
export const MAX_ARCHIVE = 1000

export { SPACE_COLORS }

export const DEFAULT_SETTINGS: Settings = {
  sidebarVisible: true,
  sidebarWidth: 260,
  devtoolsWidth: 480,
  sidebarRight: false,
  archiveAfterHours: 12,
  searchEngine: 'google',
  littleArcForExternalLinks: true,
  linkRoutes: [],
  littleCloseAfterHours: 1,
  littleArcProfileId: '',
  peekPinnedLinks: true,
  adblock: true,
  adblockAllowlist: [],
  autoUpdate: false,
  floatVideos: true,
  shortcuts: {},
  theme: 'dark',
  syncHistory: false,
  syncSpaces: true,
  syncReminderHidden: false,
  agentControl: false,
  agentPort: AGENT_DEFAULT_PORT,
  startSurfaceHidden: false,
  topToolbar: true,
  bookmarkBar: true,
  chromeStyle: 'charcoal'
}

export function defaultState(): PersistedState {
  const profile: Profile = { id: newId(), name: 'Default', favorites: [] }
  const space: Space = {
    id: newId(),
    ...FIRST_SPACE,
    profileId: profile.id,
    pinned: [],
    today: [],
    splits: []
  }
  return {
    version: 1,
    profiles: [profile],
    spaces: [space],
    activeSpaceId: space.id,
    settings: { ...DEFAULT_SETTINGS },
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

export function normalize(raw: Partial<PersistedState>): PersistedState {
  const base = defaultState()
  const profiles = raw.profiles?.length ? raw.profiles : base.profiles
  const spaces = (raw.spaces?.length ? raw.spaces : base.spaces).map((s) => ({
    ...s,
    pinned: s.pinned ?? [],
    today: s.today ?? [],
    splits: (s.splits ?? []).flatMap((sp) => upgradeSplit(sp) ?? []),
    profileId: profiles.some((p) => p.id === s.profileId) ? s.profileId : profiles[0].id
  }))
  const settings = { ...DEFAULT_SETTINGS, ...raw.settings }
  if (settings.littleArcProfileId && !profiles.some((p) => p.id === settings.littleArcProfileId)) {
    settings.littleArcProfileId = ''
  }
  return {
    version: 1,
    profiles: profiles.map(normalizeProfile),
    spaces,
    activeSpaceId: spaces.some((s) => s.id === raw.activeSpaceId) ? raw.activeSpaceId! : spaces[0].id,
    settings,
    archive: raw.archive ?? [],
    littleArc: { size: raw.littleArc?.size, profileByHost: raw.littleArc?.profileByHost ?? {} },
    lastSeenVersion: raw.lastSeenVersion,
    seenSpotlights: Array.isArray(raw.seenSpotlights) ? raw.seenSpotlights.filter((id) => typeof id === 'string') : undefined,
    getStartedUsed: Array.isArray(raw.getStartedUsed) ? raw.getStartedUsed.filter((id) => typeof id === 'string') : undefined,
    whatsNewSeenVersion: raw.whatsNewSeenVersion,
    waitingUpdate: raw.waitingUpdate,
    windows: (raw.windows ?? []).filter((w) => w && typeof w.id === 'string').map((w) => ({ ...w, selected: w.selected ?? {}, splits: w.splits ?? {} }))
  }
}

export function incognitoState(settings: Settings): PersistedState {
  const state = defaultState()
  state.profiles[0].name = 'Incognito'
  Object.assign(state.spaces[0], { name: 'Incognito', emoji: '🥷', color: '#161616', appearance: 'dark', background: undefined })
  state.settings = structuredClone(settings)
  return state
}

const SAVE_COALESCE_MS = 150

export class Store {
  state: PersistedState
  readonly firstRun: boolean
  private file: string | undefined
  private timer: NodeJS.Timeout | undefined
  private lastSavedJson: string | undefined
  private dirEnsured = false
  beforeWrite: (() => void) | undefined

  /** Without a file (incognito), it lives in memory only. */
  constructor(
    file: string | undefined,
    initial?: PersistedState
  ) {
    this.file = file
    this.firstRun = !!file && !existsSync(file)
    this.state = initial ?? this.load()
  }

  private load(): PersistedState {
    if (!this.file) return defaultState()
    try {
      if (existsSync(this.file)) {
        const rawText = readFileSync(this.file, 'utf8')
        const normalized = normalize(JSON.parse(rawText))
        if (JSON.stringify(normalized) === rawText) this.lastSavedJson = rawText
        return normalized
      }
    } catch (err) {
      console.error('[store] could not read state, keeping a backup and starting fresh', err)
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`)
        pruneBackups(this.file)
      } catch {}
    }
    return defaultState()
  }

  save(): void {
    this.saveSoon()
  }

  saveSoon(delayMs = SAVE_COALESCE_MS): void {
    if (!this.file || this.timer) return
    this.timer = setTimeout(() => this.flush(), delayMs)
    this.timer.unref?.()
  }

  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.file) return
    this.beforeWrite?.()
    const json = JSON.stringify(this.state)
    if (json === this.lastSavedJson) return
    if (!this.dirEnsured) {
      mkdirSync(dirname(this.file), { recursive: true })
      this.dirEnsured = true
    }
    writeFileAtomic(this.file, json)
    this.lastSavedJson = json
  }

  replace(next: PersistedState): void {
    this.state = normalize(next)
    this.save()
  }

  get activeSpace(): Space {
    return this.state.spaces.find((s) => s.id === this.state.activeSpaceId) ?? this.state.spaces[0]
  }

  space(id: string): Space | undefined {
    return this.state.spaces.find((s) => s.id === id)
  }

  profile(id: string): Profile | undefined {
    return this.state.profiles.find((p) => p.id === id)
  }
}

/** Each holds every tab's URL. */
function pruneBackups(file: string): void {
  const dir = dirname(file)
  const prefix = `${basename(file)}.corrupt-`
  const backups = readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)))
  for (const old of backups.slice(3)) rmSync(join(dir, old), { force: true })
}

function normalizeBookmarks(nodes: unknown): BookmarkNode[] {
  if (!Array.isArray(nodes)) return []
  const out: BookmarkNode[] = []
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const id = typeof item.id === 'string' && item.id ? item.id : newId()
    if (item.kind === 'folder') {
      const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : 'Folder'
      out.push({ kind: 'folder', id, title, children: normalizeBookmarks(item.children) })
    } else if (item.kind === 'link' && typeof item.url === 'string') {
      const url = normalizeBookmarkUrl(item.url)
      if (!url) continue
      const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : url
      const favicon = typeof item.favicon === 'string' && item.favicon ? item.favicon : undefined
      out.push(favicon ? { kind: 'link', id, title, url, favicon } : { kind: 'link', id, title, url })
    }
  }
  return out
}

function normalizeProfile(profile: Profile): Profile {
  const next: Profile = { ...profile, favorites: profile.favorites ?? [] }
  if (profile.bookmarks !== undefined) next.bookmarks = normalizeBookmarks(profile.bookmarks)
  if (profile.otherBookmarks !== undefined) next.otherBookmarks = normalizeBookmarks(profile.otherBookmarks)
  return next
}
