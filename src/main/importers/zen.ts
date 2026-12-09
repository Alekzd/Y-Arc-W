import type { CookiesSetDetails } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ImportedVisit } from '../core/history.ts'
import { normalizeBookmarkUrl, type BookmarkNode } from '../../shared/bookmarks.ts'
import type { SearchEngine } from '../../shared/types.ts'
import { BINDINGS, canRemap, effectiveKeymap, usedBy, whyNot, type CommandId, type Shortcuts } from '../../shared/keymap.ts'
import { readDatabaseCopy, searchHome, type ImportedProfileBookmarks } from './chromium.ts'
import { isObj, str, type Obj } from './loose-json.ts'
import { parseContainers, parsePrefs, parseProfilesIni, readMozLz4 } from './zen-session.ts'

export interface ZenProfile {
  name: string
  path: string
}

const roamingAppData = (home: string) => (process.env.YARC_TEST ? join(home, 'AppData', 'Roaming') : process.env.APPDATA || join(home, 'AppData', 'Roaming'))

export function findZenRoots(): string[] {
  const home = searchHome()
  const roots =
    process.platform === 'darwin'
      ? [join(home, 'Library', 'Application Support', 'zen')]
      : process.platform === 'win32'
        ? [join(roamingAppData(home), 'zen')]
        : [join(home, '.zen'), join(home, '.var', 'app', 'app.zen_browser.zen', '.zen')]
  return roots.filter((root) => existsSync(join(root, 'profiles.ini')))
}

/** Newest first; older Zen keeps spaces in the first window of Firefox's session store. */
const SESSION_FILES = [
  'zen-sessions.jsonlz4',
  join('sessionstore-backups', 'recovery.jsonlz4'),
  join('sessionstore-backups', 'recovery.baklz4'),
  join('sessionstore-backups', 'previous.jsonlz4'),
  'sessionstore.jsonlz4'
]

export const isZenProfile = (dir: string): boolean => SESSION_FILES.some((file) => existsSync(join(dir, file)))

const SESSION_MOZLZ4_MAX = 64 * 1024 * 1024
const SEARCH_MOZLZ4_MAX = 4 * 1024 * 1024
const ZEN_TEXT_MAX = 8 * 1024 * 1024

function isSafeRegularFile(path: string, maxBytes: number): boolean {
  try {
    const st = lstatSync(path)
    return st.isFile() && !st.isSymbolicLink() && st.size <= maxBytes
  } catch {
    return false
  }
}

export function listZenProfiles(root: string): ZenProfile[] {
  const iniPath = join(root, 'profiles.ini')
  if (!isSafeRegularFile(iniPath, ZEN_TEXT_MAX)) return []
  let text: string
  try {
    text = readFileSync(iniPath, 'utf8')
  } catch {
    return []
  }
  return parseProfilesIni(text)
    // A network path (\\server\share) would make Windows sign in to that server, handing it the user's password hash.
    .filter((p) => p.relative || !/^(\\\\|\/\/)/.test(p.path))
    .map((p) => ({ name: p.name, path: p.relative ? join(root, p.path) : p.path }))
    .filter((p) => isZenProfile(p.path))
}

export function findZenProfiles(): ZenProfile[] {
  return findZenRoots().flatMap(listZenProfiles)
}

/** `path` is a profile folder, or a Zen data folder whose default profile is used. */
export function resolveZenProfile(path: string): ZenProfile {
  if (isZenProfile(path)) return { name: basename(path), path }
  const [profile] = listZenProfiles(path)
  if (!profile) throw new Error(`No Zen profile found in ${path}`)
  return profile
}

export async function readZenSession(dir: string): Promise<unknown> {
  const failures: string[] = []
  for (const file of SESSION_FILES) {
    const path = join(dir, file)
    if (!existsSync(path)) continue
    if (!isSafeRegularFile(path, SESSION_MOZLZ4_MAX)) {
      failures.push(`${file}: unsafe or oversized file`)
      continue
    }
    try {
      const json = JSON.parse(readMozLz4(await readFile(path), SESSION_MOZLZ4_MAX).toString('utf8'))
      const session = Array.isArray(json?.spaces) && Array.isArray(json?.tabs) ? json : json?.windows?.[0]
      if (Array.isArray(session?.spaces) && Array.isArray(session?.tabs)) return session
      failures.push(`${file}: missing spaces/tabs`)
    } catch (err) {
      failures.push(`${file}: ${(err as Error).message}`)
    }
  }
  const detail = failures.length ? ` (${failures.join('; ')})` : ''
  throw new Error(`No Zen spaces found in ${dir}${detail}`)
}

export function readZenPrefs(dir: string): Map<string, string | number | boolean> {
  const file = join(dir, 'prefs.js')
  if (!isSafeRegularFile(file, ZEN_TEXT_MAX)) return new Map()
  try {
    return parsePrefs(readFileSync(file, 'utf8'))
  } catch {
    return new Map()
  }
}

export function readZenContainers(dir: string): Map<number, string> {
  const file = join(dir, 'containers.json')
  if (!isSafeRegularFile(file, ZEN_TEXT_MAX)) return new Map()
  try {
    return parseContainers(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return new Map()
  }
}

export async function readZenHistory(dir: string, limit = 50_000): Promise<ImportedVisit[]> {
  const src = join(dir, 'places.sqlite')
  if (!existsSync(src)) return []
  return readDatabaseCopy(src, ['moz_places', 'moz_historyvisits'], (db) => {
    const rows = db
      .prepare(
        `SELECT p.url AS url, COALESCE(p.title, '') AS title, v.visit_date / 1000 AS time
         FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
         WHERE v.visit_date > 0 AND v.visit_type NOT IN (4, 7, 8) AND p.hidden = 0
         ORDER BY v.visit_date DESC LIMIT ?`
      )
      .all(limit) as unknown as ImportedVisit[]
    return rows.reverse()
  })
}

interface MozBookmarkRow {
  id: number
  type: number
  parent: number
  position: number
  title: string
  guid: string
  url: string | null
}

export async function readZenBookmarks(dir: string): Promise<ImportedProfileBookmarks> {
  const src = join(dir, 'places.sqlite')
  if (!existsSync(src)) return { bar: [], other: [] }
  return readDatabaseCopy(src, ['moz_bookmarks', 'moz_places'], (db) => {
    const cols = db.prepare('PRAGMA table_info(moz_bookmarks)').all() as { name: string }[]
    const hasGuid = cols.some((c) => c.name === 'guid')
    const rows = db
      .prepare(
        `SELECT b.id AS id, b.type AS type, b.parent AS parent, b.position AS position,
                COALESCE(b.title, '') AS title, ${hasGuid ? "COALESCE(b.guid, '')" : "''"} AS guid,
                p.url AS url
         FROM moz_bookmarks b
         LEFT JOIN moz_places p ON p.id = b.fk
         ORDER BY b.position ASC, b.id ASC`
      )
      .all() as unknown as MozBookmarkRow[]

    const byParent = new Map<number, MozBookmarkRow[]>()
    for (const row of rows) {
      const list = byParent.get(row.parent) ?? []
      list.push(row)
      byParent.set(row.parent, list)
    }

    const findRoot = (guid: string, fallbackId: number): number | undefined =>
      rows.find((row) => row.type === 2 && row.guid === guid)?.id ??
      rows.find((row) => row.type === 2 && row.id === fallbackId)?.id

    const buildTree = (parentId: number, depth = 0, seen = new Set<number>()): BookmarkNode[] => {
      if (depth > 32 || seen.has(parentId)) return []
      seen.add(parentId)
      const out: BookmarkNode[] = []
      for (const child of byParent.get(parentId) ?? []) {
        if (child.type === 1) {
          const url = typeof child.url === 'string' ? normalizeBookmarkUrl(child.url) : ''
          if (!url) continue
          out.push({
            kind: 'link',
            id: randomUUID(),
            title: child.title.trim() || url,
            url
          })
        } else if (child.type === 2) {
          const children = buildTree(child.id, depth + 1, seen)
          if (!children.length) continue
          out.push({
            kind: 'folder',
            id: randomUUID(),
            title: child.title.trim() || 'Untitled folder',
            children
          })
        }
      }
      return out
    }

    const toolbarId = findRoot('toolbar_____', 3)
    const unfiledId = findRoot('unfiled_____', 5)
    const menuId = findRoot('menu________', 2)
    const mobileId = findRoot('mobile______', 6)

    const bar = toolbarId !== undefined ? buildTree(toolbarId) : []
    const other = unfiledId !== undefined ? buildTree(unfiledId) : []
    if (menuId !== undefined) {
      const menu = buildTree(menuId)
      if (menu.length) other.push({ kind: 'folder', id: randomUUID(), title: 'Bookmarks Menu', children: menu })
    }
    if (mobileId !== undefined) {
      const mobile = buildTree(mobileId)
      if (mobile.length) other.push({ kind: 'folder', id: randomUUID(), title: 'Mobile Bookmarks', children: mobile })
    }
    return { bar, other }
  })
}

export interface ZenCookieRow {
  originAttributes?: string | null
  name: string
  value: string
  host: string
  path?: string | null
  expiry?: number | null
  isSecure?: number | boolean | null
  isHttpOnly?: number | boolean | null
  sameSite?: number | null
}

/** Parses Firefox/Zen moz_cookies originAttributes into a container userContextId, skipping private/partitioned entries. */
export function parseZenOriginAttributes(originAttributes: string | null | undefined): { userContextId: number; skip: boolean } {
  const raw = typeof originAttributes === 'string' ? originAttributes.trim() : ''
  if (!raw) return { userContextId: 0, skip: false }
  const params = new URLSearchParams(raw.replace(/^\^/, ''))
  const privateBrowsing = params.get('privateBrowsingId')
  if (privateBrowsing && privateBrowsing !== '0') return { userContextId: 0, skip: true }
  if (params.has('partitionKey')) return { userContextId: 0, skip: true }
  const parsed = Number.parseInt(params.get('userContextId') ?? '0', 10)
  return { userContextId: Number.isInteger(parsed) && parsed >= 0 ? parsed : 0, skip: false }
}

export function zenCookieToSetDetails(row: ZenCookieRow, nowSec = Math.floor(Date.now() / 1000)): CookiesSetDetails | undefined {
  const name = typeof row.name === 'string' ? row.name : ''
  const host = typeof row.host === 'string' ? row.host.trim() : ''
  if (!name || !host) return undefined

  const hostOnly = !host.startsWith('.')
  const cleanHost = host.replace(/^\./, '')
  if (!cleanHost || /[\s/@\\]/.test(cleanHost)) return undefined

  let expirySec = typeof row.expiry === 'number' && Number.isFinite(row.expiry) ? Math.floor(row.expiry) : 0
  if (expirySec > 1e11) expirySec = Math.floor(expirySec / 1000)
  if (expirySec > 0 && expirySec <= nowSec) return undefined

  const secure = Boolean(row.isSecure)
  const path = typeof row.path === 'string' && row.path.startsWith('/') ? row.path : '/'
  if (name.startsWith('__Secure-') && !secure) return undefined
  if (name.startsWith('__Host-') && (!secure || !hostOnly || path !== '/')) return undefined

  const urlHost = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost
  let sameSite: CookiesSetDetails['sameSite'] = 'unspecified'
  if (row.sameSite === 0) sameSite = secure ? 'no_restriction' : 'unspecified'
  else if (row.sameSite === 1) sameSite = 'lax'
  else if (row.sameSite === 2) sameSite = 'strict'

  const details: CookiesSetDetails = {
    url: `${secure ? 'https' : 'http'}://${urlHost}${path}`,
    name,
    value: typeof row.value === 'string' ? row.value : '',
    path,
    secure,
    httpOnly: Boolean(row.isHttpOnly),
    sameSite
  }
  if (!hostOnly) details.domain = host
  if (expirySec > 0) details.expirationDate = expirySec
  return details
}

/** Reads Zen cookies.sqlite grouped by Firefox container userContextId (0 = default container). */
export async function readZenCookies(dir: string, nowSec = Math.floor(Date.now() / 1000)): Promise<Map<number, CookiesSetDetails[]>> {
  const src = join(dir, 'cookies.sqlite')
  if (!existsSync(src)) return new Map()
  return readDatabaseCopy(src, ['moz_cookies'], (db) => {
    const cols = db.prepare('PRAGMA table_info(moz_cookies)').all() as { name: string }[]
    const hasOriginAttrs = cols.some((c) => c.name === 'originAttributes')
    const hasSameSite = cols.some((c) => c.name === 'sameSite')
    const rows = db
      .prepare(
        `SELECT ${hasOriginAttrs ? "COALESCE(originAttributes, '')" : "''"} AS originAttributes,
                name, value, host, path, expiry, isSecure, isHttpOnly,
                ${hasSameSite ? 'sameSite' : 'NULL'} AS sameSite
         FROM moz_cookies`
      )
      .all() as unknown as ZenCookieRow[]

    const grouped = new Map<number, CookiesSetDetails[]>()
    for (const row of rows) {
      const { userContextId, skip } = parseZenOriginAttributes(row.originAttributes)
      if (skip) continue
      const details = zenCookieToSetDetails(row, nowSec)
      if (!details) continue
      const list = grouped.get(userContextId) ?? []
      list.push(details)
      grouped.set(userContextId, list)
    }
    return grouped
  })
}

export interface ZenCustomKey {
  zenId: string
  commandId?: string
  /** Normalized accelerator with `Mod` for `accel`, e.g. `Mod+Shift+A`. */
  shortcut: string
  /** Platform-resolved accelerator (`Cmd+...` on macOS, `Ctrl+...` elsewhere). */
  platformShortcut: string
}

export interface ParsedZenCustomKeys {
  keys: ZenCustomKey[]
  skippedEmpty: number
  skippedInvalid: number
}

const ZEN_KEY_COMMAND_MAP: Record<string, string> = {
  key_openAddons: 'openExtensionsManager',
  key_newNavigatorTab: 'newTab',
  key_close: 'closeTab',
  key_undoCloseTab: 'reopenClosed',
  key_newNavigator: 'newWindow',
  key_privatebrowsing: 'newIncognitoWindow',
  key_reload: 'reload',
  key_find: 'find',
  key_openDownloads: 'downloads',
  key_gotoHistory: 'history',
  key_openLocation: 'editUrl',
  'zen-toggle-sidebar': 'toggleSidebar',
  'zen-compact-mode-toggle': 'toggleSidebar',
  'zen-split-view-grid': 'splitAdd',
  'zen-split-view-vertical': 'splitAdd',
  'zen-split-view-unsplit': 'splitClose',
  'zen-copy-url': 'copyUrl',
  'zen-copy-url-markdown': 'copyUrlMarkdown',
  key_bookmarkThisPage: 'bookmarkCurrent',
  viewBookmarksToolbarKb: 'toggleBookmarkBar',
  key_fullZoomEnlarge: 'zoomIn',
  key_fullZoomReduce: 'zoomOut',
  key_fullZoomReset: 'zoomReset'
}

const MOD_ORDER = ['Mod', 'Ctrl', 'Cmd', 'Alt', 'Shift'] as const

function normalizeModifier(raw: string): string | undefined {
  switch (raw.trim().toLowerCase()) {
    case 'accel':
    case 'mod':
      return 'Mod'
    case 'ctrl':
    case 'control':
      return 'Ctrl'
    case 'cmd':
    case 'command':
    case 'meta':
    case 'os':
      return 'Cmd'
    case 'alt':
    case 'option':
      return 'Alt'
    case 'shift':
      return 'Shift'
    default:
      return undefined
  }
}

const VK_MAP: Record<string, string> = {
  VK_LEFT: 'Left',
  VK_RIGHT: 'Right',
  VK_UP: 'Up',
  VK_DOWN: 'Down',
  VK_RETURN: 'Enter',
  VK_ESCAPE: 'Escape',
  VK_TAB: 'Tab',
  VK_BACK: 'Backspace',
  VK_DELETE: 'Delete',
  VK_HOME: 'Home',
  VK_END: 'End',
  VK_PAGE_UP: 'PageUp',
  VK_PAGE_DOWN: 'PageDown'
}

function normalizeKeyToken(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (/^[a-zA-Z]$/.test(trimmed)) return trimmed.toUpperCase()
  if (/^[0-9]$/.test(trimmed)) return trimmed
  const vk = trimmed.toUpperCase()
  if (VK_MAP[vk]) return VK_MAP[vk]
  const fnMatch = /^(?:VK_)?(F(?:[1-9]|1[0-2]))$/i.exec(trimmed)
  if (fnMatch) return fnMatch[1].toUpperCase()
  if (/^[A-Za-z0-9]{1,20}$/.test(trimmed)) return trimmed
  return undefined
}

function extractModifiers(raw: unknown): string[] {
  const mods = new Set<string>()
  const add = (token: string) => {
    const norm = normalizeModifier(token)
    if (norm) mods.add(norm)
  }
  if (Array.isArray(raw)) {
    for (const item of raw) if (typeof item === 'string') add(item)
  } else if (typeof raw === 'string') {
    for (const part of raw.split(/[\s,+]+/)) if (part) add(part)
  } else if (isObj(raw)) {
    for (const [k, v] of Object.entries(raw)) if (v === true) add(k)
  }
  return MOD_ORDER.filter((m) => mods.has(m))
}

function resolvePlatformShortcut(shortcut: string, mac: boolean): string {
  const parts = shortcut.split('+')
  const key = parts[parts.length - 1]
  const resolved = new Set<string>()
  for (const mod of parts.slice(0, -1)) {
    resolved.add(mod === 'Mod' ? (mac ? 'Cmd' : 'Ctrl') : mod)
  }
  const order = ['Ctrl', 'Cmd', 'Alt', 'Shift']
  const mods = order.filter((m) => resolved.has(m))
  return [...mods, key].join('+')
}

function parseShortcutDescriptor(zenId: string, entry: unknown, mac: boolean): { key?: ZenCustomKey; empty?: boolean } {
  let keyRaw: string | undefined
  let modsRaw: unknown
  if (typeof entry === 'string') {
    const tokens = entry.trim().split('+').map((t) => t.trim()).filter(Boolean)
    if (!tokens.length) return { empty: true }
    keyRaw = tokens[tokens.length - 1]
    modsRaw = tokens.slice(0, -1)
  } else if (isObj(entry)) {
    if (Object.keys(entry).length === 0) return { empty: true }
    if (entry.disabled === true && !str(entry.key) && !str(entry.keycode) && !str(entry.shortcut)) return { empty: true }
    const direct = str(entry.shortcut) ?? str(entry.accel)
    if (direct) return parseShortcutDescriptor(zenId, direct, mac)
    keyRaw = str(entry.key) ?? str(entry.keycode)
    modsRaw = entry.modifiers
  } else {
    return {}
  }
  const keyToken = keyRaw ? normalizeKeyToken(keyRaw) : undefined
  if (!keyToken) return {}
  const shortcut = [...extractModifiers(modsRaw), keyToken].join('+')
  return {
    key: {
      zenId,
      commandId: ZEN_KEY_COMMAND_MAP[zenId],
      shortcut,
      platformShortcut: resolvePlatformShortcut(shortcut, mac)
    }
  }
}

/** Parses Zen `customKeys.json` safely, ignoring empty `{}` entries and mapping `accel` -> `Mod`. */
export function parseZenCustomKeys(json: unknown, mac = process.platform === 'darwin'): ParsedZenCustomKeys {
  const keys: ZenCustomKey[] = []
  let skippedEmpty = 0
  let skippedInvalid = 0
  if (!isObj(json)) return { keys, skippedEmpty, skippedInvalid }

  const entries: [string, unknown][] = Array.isArray(json.shortcuts)
    ? json.shortcuts
        .filter(isObj)
        .map((item) => [str(item.id) ?? str(item.action) ?? '', item] as [string, unknown])
        .filter(([id]) => Boolean(id))
    : Object.entries(json)

  for (const [zenId, raw] of entries) {
    if (!zenId) continue
    const parsed = parseShortcutDescriptor(zenId, raw, mac)
    if (parsed.key) keys.push(parsed.key)
    else if (parsed.empty) skippedEmpty++
    else skippedInvalid++
  }
  return { keys, skippedEmpty, skippedInvalid }
}

export function readZenCustomKeys(dir: string, mac = process.platform === 'darwin'): ParsedZenCustomKeys {
  const file = join(dir, 'customKeys.json')
  if (!isSafeRegularFile(file, ZEN_TEXT_MAX)) return { keys: [], skippedEmpty: 0, skippedInvalid: 0 }
  try {
    return parseZenCustomKeys(JSON.parse(readFileSync(file, 'utf8')), mac)
  } catch {
    return { keys: [], skippedEmpty: 0, skippedInvalid: 0 }
  }
}

/** Applies mapped Zen custom keys only when the target command exists in runtime BINDINGS and does not conflict. */
export function applyZenCustomKeys(
  current: Shortcuts,
  keys: ZenCustomKey[],
  mac: boolean,
  availableCommands?: readonly string[]
): { shortcuts: Shortcuts; applied: number; skipped: number } {
  const commandSet = new Set<string>(availableCommands ?? BINDINGS.map((b) => b.id))
  const next: Shortcuts = { ...current }
  const defaults = effectiveKeymap(mac, current)
  let applied = 0
  let skipped = 0

  for (const entry of keys) {
    const cmd = entry.commandId
    if (!cmd || !commandSet.has(cmd)) {
      skipped++
      continue
    }
    const commandId = cmd as CommandId
    if (!canRemap(commandId)) {
      skipped++
      continue
    }
    const accel = entry.shortcut.replace(/\bMod\b/g, mac ? 'Cmd' : 'Ctrl')
    if (whyNot(accel, mac)) {
      skipped++
      continue
    }
    if (next[commandId]?.length || usedBy(accel, commandId, mac, next) || defaults.get(commandId)?.includes(accel)) {
      skipped++
      continue
    }
    next[commandId] = [accel]
    applied++
  }

  return { shortcuts: next, applied, skipped }
}

export interface ZenExtensionHint {
  id: string
  name: string
  version: string
  kind: 'chromium-equivalent' | 'bends-css'
  suggestion: string
}

export interface ParsedZenExtensions {
  extensions: ZenExtensionHint[]
  skippedSystem: number
  skippedDisabled: number
}

const SYSTEM_ADDON_LOCATIONS = new Set(['app-builtin', 'app-builtin-addons', 'app-system-defaults', 'app-system-addons'])
const SYSTEM_ADDON_ID_RE = /@(mozilla\.org|search\.mozilla\.org|shield\.mozilla\.org|zen-browser\.app)$/i
const BENDS_CSS_ADDON_IDS = new Set(['addon@darkreader.org', '{7a7a4a92-a2a0-41d1-9fd7-1e92480d6127}'])
const BENDS_CSS_NAME_RE = /\b(dark\s*(reader|mode|theme)|stylus|midnight\s*lizard|user\s*css)\b/i
const ADBLOCK_NAME_RE = /\b(ublock|adblock|adguard|ghostery|privacy\s*badger)\b/i

function suggestExtensionMigration(id: string, name: string, description: string): Pick<ZenExtensionHint, 'kind' | 'suggestion'> {
  if (BENDS_CSS_ADDON_IDS.has(id.toLowerCase()) || BENDS_CSS_NAME_RE.test(name) || BENDS_CSS_NAME_RE.test(description)) {
    return {
      kind: 'bends-css',
      suggestion: 'Use YARC Bends CSS for site-specific dark styling, or install the Chromium equivalent from Chrome Web Store'
    }
  }
  if (ADBLOCK_NAME_RE.test(name) || ADBLOCK_NAME_RE.test(id)) {
    return {
      kind: 'chromium-equivalent',
      suggestion: 'YARC includes built-in ad blocking; install the Chromium equivalent from Chrome Web Store if needed'
    }
  }
  return {
    kind: 'chromium-equivalent',
    suggestion: 'Install the Chromium equivalent from Chrome Web Store'
  }
}

/** Parses enabled user-installed extensions from Zen `extensions.json` metadata only (never reads extension storage/secrets). */
export function parseZenExtensions(json: unknown): ParsedZenExtensions {
  const extensions: ZenExtensionHint[] = []
  let skippedSystem = 0
  let skippedDisabled = 0
  if (!isObj(json) || !Array.isArray(json.addons)) return { extensions, skippedSystem, skippedDisabled }

  for (const raw of json.addons) {
    if (!isObj(raw)) continue
    if (str(raw.type) !== 'extension') {
      skippedSystem++
      continue
    }
    const id = str(raw.id)
    if (!id) continue
    const location = str(raw.location) ?? ''
    if (raw.hidden === true || SYSTEM_ADDON_LOCATIONS.has(location) || SYSTEM_ADDON_ID_RE.test(id)) {
      skippedSystem++
      continue
    }
    if (raw.active !== true || raw.userDisabled === true || raw.appDisabled === true) {
      skippedDisabled++
      continue
    }
    const locale = isObj(raw.defaultLocale) ? raw.defaultLocale : undefined
    const name = str(locale?.name) ?? str(raw.name) ?? id
    const description = str(locale?.description) ?? ''
    const version = str(raw.version) ?? ''
    const { kind, suggestion } = suggestExtensionMigration(id, name, description)
    extensions.push({ id, name, version, kind, suggestion })
  }
  return { extensions, skippedSystem, skippedDisabled }
}

export function readZenExtensions(dir: string): ParsedZenExtensions {
  const file = join(dir, 'extensions.json')
  if (!isSafeRegularFile(file, ZEN_TEXT_MAX)) return { extensions: [], skippedSystem: 0, skippedDisabled: 0 }
  try {
    return parseZenExtensions(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return { extensions: [], skippedSystem: 0, skippedDisabled: 0 }
  }
}

export interface ZenSafePrefs {
  loadTabsInBackground?: boolean
  compactMode?: boolean
  searchEngine?: SearchEngine
  rawSearchEngineId?: string
  readCount: number
  skippedCount: number
}

const SAFE_BOOL_PREFS = [
  ['browser.tabs.loadInBackground', 'loadTabsInBackground'],
  ['zen.view.compact.enable-at-startup', 'compactMode']
] as const

export function mapZenSearchEngine(engineId: string | undefined): SearchEngine | undefined {
  if (!engineId) return undefined
  const lower = engineId.toLowerCase()
  if (lower.includes('google')) return 'google'
  if (lower.includes('ddg') || lower.includes('duckduckgo')) return 'duckduckgo'
  if (lower.includes('bing')) return 'bing'
  if (lower.includes('kagi')) return 'kagi'
  if (lower.includes('brave')) return 'brave'
  return undefined
}

export function readZenDefaultSearchEngineId(dir: string): string | undefined {
  const file = join(dir, 'search.json.mozlz4')
  if (!isSafeRegularFile(file, SEARCH_MOZLZ4_MAX)) return undefined
  try {
    const json = JSON.parse(readMozLz4(readFileSync(file), SEARCH_MOZLZ4_MAX).toString('utf8')) as Obj
    const meta = isObj(json?.metaData) ? json.metaData : undefined
    return str(meta?.defaultEngineId) ?? str(meta?.current)
  } catch {
    return undefined
  }
}

/** Reads allowlisted non-sensitive UI preferences from Zen `prefs.js` and `search.json.mozlz4`. */
export function readZenSafePrefs(dir: string, prefs?: Map<string, string | number | boolean>): ZenSafePrefs {
  const map = prefs ?? readZenPrefs(dir)
  const out: ZenSafePrefs = { readCount: 0, skippedCount: 0 }

  for (const [prefKey, field] of SAFE_BOOL_PREFS) {
    if (!map.has(prefKey)) continue
    const val = map.get(prefKey)
    if (typeof val === 'boolean') {
      out[field] = val
      out.readCount++
    } else {
      out.skippedCount++
    }
  }

  const rawEngine = readZenDefaultSearchEngineId(dir)
  if (rawEngine) {
    out.rawSearchEngineId = rawEngine
    const mapped = mapZenSearchEngine(rawEngine)
    if (mapped) {
      out.searchEngine = mapped
      out.readCount++
    } else {
      out.skippedCount++
    }
  }

  return out
}
