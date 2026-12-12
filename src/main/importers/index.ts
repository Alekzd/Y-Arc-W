import { dialog, type BrowserWindow, type CookiesSetDetails, type MessageBoxOptions, type OpenDialogOptions, type Session } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Browser } from '../browser'
import { MAX_ARCHIVE, newId, SPACE_COLORS } from '../core/store'
import { cloneBookmarkNodes, countBookmarkLinks, mergeBookmarkNodes, type BookmarkNode } from '../../shared/bookmarks'
import { FIRST_SPACE } from '../../shared/colors'
import { FAVICON_MAX } from '../core/tab'
import { SIDEBAR_WIDTH, type ArchivedTab, type ImportChoice, type PersistedState, type PinnedNode, type Profile, type Space, type Split, type TabItem } from '../../shared/types'
import { MAX_PANES } from '../../shared/split'
import type { ImportedProfileBookmarks } from './chromium'
import type { ZenProfile } from './zen'
import type { ParsedZenSplit } from './zen-session'
import { mergePinned, sameName, savedUrl, walkPinned } from '../../shared/tree'

export type ImportSource = 'arc' | 'zen' | 'chrome' | 'bookmarks'

// A test run never reads Arc's real Boosts.
export const boostsDir = (): string | undefined => (process.env.YARC_TEST ? (process.env.YARC_ARC_BOOSTS ?? '') : undefined)

export interface FoundChoice extends ImportChoice {
  source: 'arc' | 'arc-boosts' | 'zen' | 'chromium'
  path: string
  /** Arc's profile folder, or the Chromium profile's name. */
  profile: string
}

export async function runImport(browser: Browser, source: ImportSource, path?: string): Promise<string | undefined> {
  try {
    if (source === 'arc') return await importArc(browser, path)
    if (source === 'zen') return await importZen(browser, path)
    if (source === 'bookmarks') return await importBookmarksFile(browser, path)
    return await importChromium(browser, path)
  } catch (err) {
    console.error('[import]', err)
    return `Import failed: ${(err as Error).message}`
  }
}

export class ImportScan {
  found?: FoundChoice[]
  private scan?: Promise<void>
  private readonly onFound: () => void

  constructor(onFound: () => void) {
    this.onFound = onFound
  }

  rows(): ImportChoice[] | undefined {
    this.scan ??= findImportChoices()
      .catch(() => [])
      .then((found) => {
        this.found = found
        this.onFound()
      })
    return this.found?.map(({ id, browser, name, detail, ticked }) => ({ id, browser, name, detail, ticked }))
  }

  chosen(ids: string[]): FoundChoice[] {
    return (this.found ?? []).filter((c) => ids.includes(c.id))
  }
}

export async function findImportChoices(): Promise<FoundChoice[]> {
  const [{ findZenProfiles }, { findChromiumBrowsers, listProfiles }] = await Promise.all([import('./zen'), import('./chromium')])
  const zen = findZenProfiles()
  const zenChoices = zen.map((p): FoundChoice => ({ id: `zen:${p.path}`, browser: 'Zen', name: zen.length > 1 ? p.name : '', detail: 'Spaces, pinned tabs, bookmarks, cookies and history', ticked: true, source: 'zen', path: p.path, profile: p.name }))
  const chromiumChoices = findChromiumBrowsers().flatMap((b) => {
    const profiles = listProfiles(b.userDataDir)
    return profiles.map((p): FoundChoice => ({ id: `chromium:${p.path}`, browser: b.name, name: profiles.length > 1 ? p.name : '', detail: 'Bookmarks and history', ticked: false, source: 'chromium', path: p.path, profile: p.name }))
  })
  return [...(await findArcChoices()), ...(await findBoostChoice()), ...zenChoices, ...chromiumChoices]
}

// Arc keeps its Boosts apart from its sidebar.
async function findBoostChoice(): Promise<FoundChoice[]> {
  const [{ readArcBoosts }, { boostParts }] = await Promise.all([import('./arc-boosts'), import('./boost-to-bend')])
  const boosts = (await readArcBoosts(boostsDir())).filter((boost) => boostParts(boost)).length
  return boosts ? [{ id: 'arc-boosts', browser: 'Arc', name: 'Boosts', detail: `${plural(boosts, 'Boost')}, as Bends for every space`, ticked: true, source: 'arc-boosts', path: '', profile: '' }] : []
}

async function findArcChoices(): Promise<FoundChoice[]> {
  const [{ findArcRoot, readProfileNames }, { parseArcSidebar }] = await Promise.all([import('./chromium'), import('./arc-sidebar')])
  const root = findArcRoot()
  if (!root || !existsSync(join(root, 'StorableSidebar.json'))) return []
  try {
    const src = resolveArcSource(root)
    const spaces = new Map<string, number>()
    for (const s of parseArcSidebar(await readJson(src.sidebarFile)).spaces) spaces.set(s.profileKey, (spaces.get(s.profileKey) ?? 0) + 1)
    const names = src.userData ? readProfileNames(src.userData) : new Map<string, string>()
    return [...spaces].map(([key, n]) => ({
      id: `arc:${key}`,
      browser: 'Arc',
      name: spaces.size > 1 ? names.get(key) || key : '',
      detail: `${plural(n, 'space')}, pinned tabs, bookmarks and history`,
      ticked: true,
      source: 'arc',
      path: root,
      profile: key
    }))
  } catch (err) {
    console.warn('[import] could not read Arc', err)
    return []
  }
}

/** One summary per browser; a failed one doesn't stop the rest. */
export async function importChoices(browser: Browser, chosen: FoundChoice[]): Promise<string> {
  const arc = chosen.filter((choice) => choice.source === 'arc')
  const jobs = [
    ...(arc.length ? [() => importArc(browser, arc[0].path, new Set(arc.map((choice) => choice.profile)))] : []),
    ...(chosen.some((choice) => choice.source === 'arc-boosts') ? [() => browser.bends.boosts.bringAll(browser)] : []),
    ...chosen.filter((choice) => choice.source === 'zen').map((choice) => () => importZen(browser, choice.path)),
    ...chosen.filter((choice) => choice.source === 'chromium').map((choice) => () => importChromiumSpace(browser, choice))
  ]
  const summaries: string[] = []
  for (const job of jobs) {
    try {
      const summary = await job()
      if (summary) summaries.push(summary)
    } catch (err) {
      console.error('[import]', err)
      summaries.push(`Import failed: ${(err as Error).message}`)
    }
  }
  return summaries.join('. ')
}

function parentWindow(browser: Browser): BrowserWindow | undefined {
  const win = browser.window?.win
  return win && !win.isDestroyed() ? win : undefined
}

async function ask(browser: Browser, opts: MessageBoxOptions): Promise<number> {
  const win = parentWindow(browser)
  return (await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))).response
}

async function pick(browser: Browser, opts: OpenDialogOptions): Promise<string | undefined> {
  const win = parentWindow(browser)
  const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
  return res.canceled ? undefined : res.filePaths[0]
}

async function pickArcSource(browser: Browser, defaultPath?: string): Promise<string | undefined> {
  const title = 'Choose your Arc data'
  const filters = [{ name: 'Arc sidebar (StorableSidebar.json)', extensions: ['json'] }]
  const dialogPicksFileOrFolder = process.platform === 'darwin'
  if (dialogPicksFileOrFolder) {
    return pick(browser, { title, defaultPath, filters, properties: ['openFile', 'openDirectory', 'showHiddenFiles'] })
  }
  const choice = await ask(browser, {
    type: 'question',
    message: 'Where is your Arc data?',
    detail:
      'Choose the Arc folder (it contains StorableSidebar.json and "User Data"), for example one copied from another computer, or the StorableSidebar.json file itself.',
    buttons: ['Choose Folder…', 'Choose File…', 'Cancel'],
    defaultId: 0,
    cancelId: 2
  })
  if (choice === 2) return undefined
  return pick(browser, choice === 0 ? { title, defaultPath, properties: ['openDirectory'] } : { title, defaultPath, filters, properties: ['openFile'] })
}

interface ArcSource {
  sidebarFile: string
  root: string
  userData?: string
}

/** Also accepts a parent such as "Application Support" or the MSIX package dir. */
function resolveArcSource(p: string): ArcSource {
  let st
  try {
    st = statSync(p)
  } catch {
    throw new Error(`${p} does not exist`)
  }
  let sidebarFile: string | undefined
  if (st.isFile()) sidebarFile = p
  else {
    const candidates = [p, dirname(p), join(p, 'Arc'), join(p, 'LocalCache', 'Local', 'Arc')].map((d) => join(d, 'StorableSidebar.json'))
    sidebarFile = candidates.find((f) => existsSync(f))
  }
  if (!sidebarFile) throw new Error(`No StorableSidebar.json found in ${p}`)
  const root = dirname(sidebarFile)
  const userData = join(root, 'User Data')
  return { sidebarFile, root, userData: existsSync(userData) ? userData : undefined }
}

async function readJson(file: string): Promise<unknown> {
  const { readArcJson } = await import('./arc-sidebar')
  try {
    return readArcJson(await readFile(file, 'utf8'))
  } catch {
    // Arc may be rewriting the file right now.
    await sleep(250)
    return readArcJson(await readFile(file, 'utf8'))
  }
}

async function chooseArcSource(browser: Browser, path?: string): Promise<ArcSource | undefined> {
  if (path) return resolveArcSource(path)
  const { findArcRoot } = await import('./chromium')
  const root = findArcRoot()
  if (root && existsSync(join(root, 'StorableSidebar.json'))) {
    const choice = await ask(browser, {
      type: 'question',
      message: 'Import your spaces, pinned tabs, favorites and history from Arc?',
      detail: `Found Arc data in ${root}. Quitting Arc first gives the most complete result.`,
      buttons: ['Import', 'Use a Different Copy…', 'Cancel'],
      defaultId: 0,
      cancelId: 2
    })
    if (choice === 2) return undefined
    if (choice === 0) return resolveArcSource(root)
  }
  const picked = await pickArcSource(browser, root)
  return picked ? resolveArcSource(picked) : undefined
}

/** Arc caches sidebar icons as PNGs named md5(sidebar item id). */
function arcFavicons(root: string): (arcItemId: string) => string | undefined {
  const dir = join(root, 'SidebarItemsFaviconCache')
  return (id) => {
    const file = join(dir, createHash('md5').update(id).digest('hex'))
    try {
      const png = readFileSync(file)
      return png.length <= FAVICON_MAX ? `data:image/png;base64,${png.toString('base64')}` : undefined
    } catch {
      return undefined
    }
  }
}

function isUntouchedDefault(state: PersistedState): boolean {
  const [space] = state.spaces
  return (
    state.spaces.length === 1 &&
    state.profiles.length === 1 &&
    space.name === 'Personal' &&
    !space.pinned.length &&
    !space.today.length &&
    state.profiles.every((p) => !p.favorites.length) &&
    !state.archive.length
  )
}

interface SourceProfile {
  key: string
  name: string
  favorites: TabItem[]
  bookmarks?: BookmarkNode[]
  otherBookmarks?: BookmarkNode[]
}

interface SourceSpace {
  key: string
  name: string
  emoji?: string
  color: string
  color2?: string
  appearance?: 'light' | 'dark'
  profileKey: string
  pinned: PinnedNode[]
  today: TabItem[]
  splits?: Split[]
}

interface AddedSpaces {
  /** By the source browser's keys. */
  profileIds: Map<string, string>
  spaceIds: Map<string, string>
  spaces: Space[]
  /** The caller picks the active space. */
  replace: boolean
  replacedActive: boolean
}

/** Not saved yet. */
function addSpaces(browser: Browser, profiles: SourceProfile[], spaces: SourceSpace[]): AddedSpaces {
  const state = browser.state
  const replace = isUntouchedDefault(state)
  const replacedActive = replace && state.spaces.some((s) => s.id === state.activeSpaceId)
  if (replace) {
    const old = new Set(state.profiles.map((p) => p.id))
    state.spaces = []
    state.profiles = []
    if (old.has(state.settings.littleArcProfileId)) state.settings.littleArcProfileId = ''
  }

  const profileIds = new Map<string, string>()
  const taken = new Set(state.profiles.map((p) => p.name))
  for (const p of profiles) {
    let name = p.name
    if (taken.has(name)) {
      let suffix = 2
      while (taken.has(`${p.name} ${suffix}`)) suffix++
      name = `${p.name} ${suffix}`
    }
    taken.add(name)
    const profile: Profile = {
      id: newId(),
      name,
      favorites: p.favorites,
      ...(p.bookmarks?.length ? { bookmarks: p.bookmarks } : {}),
      ...(p.otherBookmarks?.length ? { otherBookmarks: p.otherBookmarks } : {})
    }
    state.profiles.push(profile)
    profileIds.set(p.key, profile.id)
  }

  const spaceIds = new Map<string, string>()
  const added: Space[] = spaces.map((s) => {
    const space: Space = {
      id: newId(),
      name: s.name,
      emoji: s.emoji,
      color: s.color,
      color2: s.color2,
      appearance: s.appearance,
      profileId: profileIds.get(s.profileKey)!,
      pinned: s.pinned,
      today: s.today,
      splits: s.splits ?? []
    }
    spaceIds.set(s.key, space.id)
    return space
  })
  state.spaces.push(...added)
  return { profileIds, spaceIds, spaces: added, replace, replacedActive }
}

function settle(browser: Browser, added: AddedSpaces, active?: string): void {
  if (added.replace) browser.state.activeSpaceId = active || added.spaces[0].id
  browser.store.save()
  browser.emit()
  if (added.replacedActive) browser.spaces.switchSpace(browser.state.activeSpaceId)
}

async function applySessionCookies(ses: Session, cookies: CookiesSetDetails[]): Promise<number> {
  let applied = 0
  const batchSize = 64
  for (let i = 0; i < cookies.length; i += batchSize) {
    const chunk = cookies.slice(i, i + batchSize)
    await Promise.all(
      chunk.map(async (details) => {
        try {
          await ses.cookies.set(details)
          applied++
        } catch {
          // Skip cookies rejected by Chromium's strict domain/prefix checks without aborting the batch.
        }
      })
    )
  }
  if (applied > 0) await ses.cookies.flushStore().catch(() => {})
  return applied
}

/** `profiles`: only the spaces of these Arc profile folders. */
async function importArc(browser: Browser, path?: string, profiles?: Set<string>): Promise<string | undefined> {
  const src = await chooseArcSource(browser, path)
  if (!src) return undefined

  const [{ parseArcSidebar }, { countTabs, readHistory, readProfileBookmarks, readProfileNames }] = await Promise.all([
    import('./arc-sidebar'),
    import('./chromium')
  ])
  const json = await readJson(src.sidebarFile)
  const archiveFile = join(src.root, 'StorableArchiveItems.json')
  let archive: unknown
  if (existsSync(archiveFile)) {
    try {
      archive = await readJson(archiveFile)
    } catch (err) {
      console.warn('[import] could not read Arc archive', err)
    }
  }
  const parsed = parseArcSidebar(json, { archive, palette: SPACE_COLORS, favicon: arcFavicons(src.root) })
  // Only the count: the warnings name the skipped pages' URLs.
  if (parsed.warnings.length) console.warn(`[import] Arc: skipped ${parsed.warnings.length} items`)
  const spaces = profiles ? parsed.spaces.filter((s) => profiles.has(s.profileKey)) : parsed.spaces
  if (!spaces.length) throw new Error(`No spaces found in ${src.sidebarFile}`)

  const state = browser.state
  const names = src.userData ? readProfileNames(src.userData) : new Map<string, string>()
  const used = new Set(spaces.map((s) => s.profileKey))
  let importedBookmarks = 0
  const sourceProfiles: SourceProfile[] = parsed.profiles
    .filter((p) => used.has(p.key))
    .map((p) => {
      let bookmarks: BookmarkNode[] = []
      let otherBookmarks: BookmarkNode[] = []
      if (src.userData) {
        try {
          const read = readProfileBookmarks(join(src.userData, p.key))
          bookmarks = read.bar
          otherBookmarks = read.other
          importedBookmarks += countBookmarkLinks(bookmarks) + countBookmarkLinks(otherBookmarks)
        } catch (err) {
          console.warn(`[import] Arc bookmarks for ${p.key}`, err)
        }
      }
      return {
        key: p.key,
        name: names.get(p.key) || p.key,
        favorites: p.favorites,
        bookmarks,
        otherBookmarks
      }
    })
  const added = addSpaces(
    browser,
    sourceProfiles,
    spaces.map((s) => ({ ...s, key: s.arcId }))
  )
  const { profileIds, spaceIds } = added

  const archived: ArchivedTab[] = (parsed.archive ?? []).filter((a) => !profiles || !a.spaceArcId || spaceIds.has(a.spaceArcId)).map((a) => ({
    id: newId(),
    url: a.url,
    title: a.title,
    spaceId: (a.spaceArcId && spaceIds.get(a.spaceArcId)) || added.spaces[0].id,
    archivedAt: a.archivedAt
  }))
  if (archived.length) {
    state.archive = [...state.archive, ...archived].sort((a, b) => b.archivedAt - a.archivedAt).slice(0, MAX_ARCHIVE)
  }

  let focused: string | undefined
  if (added.replace) {
    const windows = await readJson(join(src.root, 'StorableWindows.json')).catch(() => undefined)
    const prefs = windows as { lastFocusedSpaceID?: unknown; sidebarViewPreferences?: { sidebarWidth?: unknown } } | undefined
    focused = typeof prefs?.lastFocusedSpaceID === 'string' ? spaceIds.get(prefs.lastFocusedSpaceID) : undefined
    const width = prefs?.sidebarViewPreferences?.sidebarWidth
    if (typeof width === 'number') state.settings.sidebarWidth = Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width)))
  }
  settle(browser, added, focused)

  let visits = 0
  const failed: string[] = []
  if (src.userData) {
    for (const [key, id] of profileIds) {
      const dir = join(src.userData, key)
      if (!existsSync(join(dir, 'History'))) continue
      try {
        visits += browser.profiles.get(id).history.import(await readHistory(dir))
      } catch (err) {
        console.warn(`[import] Arc history for ${key}`, err)
        failed.push(names.get(key) || key)
      }
    }
  }

  const pinned = added.spaces.reduce((n, s) => n + countTabs(s.pinned), 0)
  const favorites = parsed.profiles.filter((p) => used.has(p.key)).reduce((n, p) => n + p.favorites.length, 0)
  let summary = importSummary([
    plural(added.spaces.length, 'space'),
    pinned > 0 && plural(pinned, 'pinned tab'),
    favorites > 0 && plural(favorites, 'favorite'),
    importedBookmarks > 0 && plural(importedBookmarks, 'bookmark'),
    visits > 0 && plural(visits, 'history entry', 'history entries')
  ])
  if (!profiles) void browser.bends.boosts.offer(browser)
  if (failed.length) summary += ` (couldn't read history of ${list(failed)}; quit Arc and import again)`
  return summary
}

async function chooseZenProfile(browser: Browser, path?: string): Promise<ZenProfile | undefined> {
  const { findZenProfiles, findZenRoots, resolveZenProfile } = await import('./zen')
  if (path) return resolveZenProfile(path)
  const found = findZenProfiles()
  if (found.length) {
    const several = found.length > 1
    const buttons = [...(several ? found.map((p) => p.name) : ['Import']), 'Use a Different Copy…', 'Cancel']
    const choice = await ask(browser, {
      type: 'question',
      message: several ? 'Which Zen profile do you want to import?' : 'Import your spaces, pinned tabs, essentials and history from Zen?',
      detail: `${several ? 'Its spaces, pinned tabs, essentials and history are added.' : `Found Zen data in ${found[0].path}.`} Quitting Zen first gives the most complete result.`,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1
    })
    if (choice < 0 || choice === buttons.length - 1) return undefined
    if (choice < found.length) return found[choice]
  }
  const picked = await pick(browser, { title: 'Choose a Zen profile folder', defaultPath: findZenRoots()[0], properties: ['openDirectory', 'showHiddenFiles'] })
  return picked ? resolveZenProfile(picked) : undefined
}

function toYarcSplits(parsedSplits: ParsedZenSplit[] | undefined): Split[] {
  if (!parsedSplits?.length) return []
  const out: Split[] = []
  for (const sp of parsedSplits) {
    const ids = sp.itemIds.slice(0, MAX_PANES)
    if (ids.length < 2) continue
    const rawSizes = sp.sizes && sp.sizes.length === ids.length ? sp.sizes : ids.map(() => 1)
    const sum = rawSizes.reduce((a, b) => a + b, 0)
    const sizes = sum > 0 ? rawSizes.map((s) => s / sum) : ids.map(() => 1 / ids.length)
    out.push({
      id: newId(),
      root: {
        dir: sp.dir,
        children: ids.map((itemId) => ({ itemId })),
        sizes
      }
    })
  }
  return out
}

async function importZen(browser: Browser, path?: string): Promise<string | undefined> {
  const profile = await chooseZenProfile(browser, path)
  if (!profile) return undefined

  const [
    {
      applyZenCustomKeys,
      readZenBookmarks,
      readZenContainers,
      readZenCookies,
      readZenCustomKeys,
      readZenExtensions,
      readZenHistory,
      readZenPrefs,
      readZenSafePrefs,
      readZenSession
    },
    { parseZenSession },
    { countTabs }
  ] = await Promise.all([import('./zen'), import('./zen-session'), import('./chromium')])

  const prefs = readZenPrefs(profile.path)
  const active = prefs.get('zen.workspaces.active')
  const parsed = parseZenSession(await readZenSession(profile.path), {
    palette: SPACE_COLORS,
    containers: readZenContainers(profile.path),
    containerEssentials: prefs.get('zen.workspaces.container-specific-essentials-enabled') === true,
    activeSpace: typeof active === 'string' ? active : undefined
  })
  if (!parsed.spaces.length) throw new Error(`No Zen spaces found in ${profile.path}`)
  if (parsed.stats.skipped > 0) {
    console.info(`[import] Zen: imported ${parsed.stats.imported} tabs, skipped ${parsed.stats.skipped} (${parsed.stats.emptyPlaceholders} empty placeholders)`)
  }

  let zenBookmarks: ImportedProfileBookmarks = { bar: [], other: [] }
  try {
    zenBookmarks = await readZenBookmarks(profile.path)
  } catch (err) {
    console.warn('[import] Zen bookmarks', err)
  }
  const bookmarkCount = countBookmarkLinks(zenBookmarks.bar) + countBookmarkLinks(zenBookmarks.other)

  const customKeys = readZenCustomKeys(profile.path)
  const extensions = readZenExtensions(profile.path)

  const added = addSpaces(
    browser,
    parsed.profiles.map((p) => ({
      ...p,
      bookmarks: cloneBookmarkNodes(zenBookmarks.bar, newId),
      otherBookmarks: cloneBookmarkNodes(zenBookmarks.other, newId)
    })),
    parsed.spaces.map((s) => ({ ...s, key: s.zenId, splits: toYarcSplits(s.splits) }))
  )

  const keybindResult = applyZenCustomKeys(browser.state.settings.shortcuts, customKeys.keys, process.platform === 'darwin')
  if (keybindResult.applied > 0) browser.state.settings.shortcuts = keybindResult.shortcuts
  if (added.replace) {
    const safePrefs = readZenSafePrefs(profile.path, prefs)
    if (safePrefs.searchEngine) browser.state.settings.searchEngine = safePrefs.searchEngine
  }

  settle(browser, added, parsed.activeSpaceId && added.spaceIds.get(parsed.activeSpaceId))

  // Zen keeps one history for all its spaces.
  let visits = 0
  let historyFailed = false
  try {
    const history = await readZenHistory(profile.path)
    for (const id of added.profileIds.values()) visits = Math.max(visits, browser.profiles.get(id).history.import(history))
  } catch (err) {
    console.warn('[import] Zen history', err)
    historyFailed = true
  }

  // Zen keeps cookies in one cookies.sqlite separated by container userContextId.
  let cookiesImported = 0
  let cookiesFailed = false
  try {
    const cookiesByContainer = await readZenCookies(profile.path)
    for (const [profileKey, yarcProfileId] of added.profileIds) {
      const containerId = Number(profileKey)
      const list = cookiesByContainer.get(containerId)
      if (!list?.length) continue
      cookiesImported += await applySessionCookies(browser.profiles.get(yarcProfileId).session, list)
    }
  } catch (err) {
    console.warn('[import] Zen cookies', err)
    cookiesFailed = true
  }

  const pinned = added.spaces.reduce((n, s) => n + countTabs(s.pinned), 0)
  let summary = importSummary([
    plural(added.spaces.length, 'space'),
    pinned > 0 && plural(pinned, 'pinned tab'),
    parsed.essentials > 0 && plural(parsed.essentials, 'favorite'),
    bookmarkCount > 0 && plural(bookmarkCount, 'bookmark'),
    cookiesImported > 0 && plural(cookiesImported, 'cookie'),
    keybindResult.applied > 0 && plural(keybindResult.applied, 'shortcut'),
    extensions.extensions.length > 0 && plural(extensions.extensions.length, 'extension migration hint'),
    visits > 0 && plural(visits, 'history entry', 'history entries')
  ])
  const unreadable = [...(historyFailed ? ['history'] : []), ...(cookiesFailed ? ['cookies'] : [])]
  if (unreadable.length) summary += ` (couldn't read its ${list(unreadable)}; quit Zen and import again)`
  return summary
}

interface ChromiumCandidate {
  browserName: string
  profileName: string
  dir: string
}

async function chromiumCandidates(path?: string): Promise<ChromiumCandidate[]> {
  const { findChromiumBrowsers, listProfiles } = await import('./chromium')
  if (path) {
    const isProfileDir = existsSync(join(path, 'History')) || existsSync(join(path, 'Bookmarks'))
    if (isProfileDir) {
      return [{ browserName: 'Chrome', profileName: basename(path), dir: path }]
    }
    return listProfiles(path).map((p) => ({ browserName: 'Chrome', profileName: p.name, dir: p.path }))
  }
  return findChromiumBrowsers().flatMap((b) => listProfiles(b.userDataDir).map((p) => ({ browserName: b.name, profileName: p.name, dir: p.path })))
}

async function importChromium(browser: Browser, path?: string): Promise<string | undefined> {
  const { countTabs, readChromiumBookmarks, readHistory } = await import('./chromium')
  const candidates = await chromiumCandidates(path)
  if (!candidates.length) throw new Error(path ? `No browser profile found in ${path}` : 'No Chrome, Edge or Brave profile found')
  let chosen = candidates[0]
  if (candidates.length > 1) {
    const choice = await ask(browser, {
      type: 'question',
      message: 'Which browser profile do you want to import?',
      detail: 'History and bookmarks are added to the profile of the current space.',
      buttons: [...candidates.map((c) => `${c.browserName} — ${c.profileName}`), 'Cancel'],
      defaultId: 0,
      cancelId: candidates.length
    })
    if (choice < 0 || choice >= candidates.length) return undefined
    chosen = candidates[choice]
  }

  const space = browser.store.activeSpace
  const { pinned: bookmarks, profile: profileBookmarks } = readChromiumBookmarks(chosen.dir)
  const bookmarkCount = countTabs(bookmarks)
  const activeProfile = browser.store.profile(space.profileId)
  let barAdded = 0
  if (activeProfile && (profileBookmarks.bar.length || profileBookmarks.other.length)) {
    activeProfile.bookmarks ??= []
    activeProfile.otherBookmarks ??= []
    barAdded += mergeBookmarkNodes(activeProfile.bookmarks, profileBookmarks.bar)
    barAdded += mergeBookmarkNodes(activeProfile.otherBookmarks, profileBookmarks.other)
  }
  if (bookmarks.length || barAdded > 0) {
    if (bookmarks.length) {
      space.pinned.push({ kind: 'folder', id: newId(), name: 'Bookmarks', open: false, children: bookmarks })
    }
    browser.store.save()
    browser.emit()
  }

  let visits = 0
  try {
    visits = browser.profiles.get(space.profileId).history.import(await readHistory(chosen.dir))
  } catch (err) {
    if (!bookmarkCount) throw err
    console.warn('[import] history', err)
    return `Imported ${plural(bookmarkCount, 'bookmark')}; couldn't read history (quit ${chosen.browserName} and import again)`
  }
  const summary = importSummary([
    visits > 0 && plural(visits, 'history entry', 'history entries'),
    bookmarkCount > 0 && plural(bookmarkCount, 'bookmark')
  ])
  return summary || `Nothing to import from ${chosen.browserName} — ${chosen.profileName}`
}

async function importChromiumSpace(browser: Browser, c: FoundChoice): Promise<string> {
  const { countTabs, readChromiumBookmarks, readHistory } = await import('./chromium')
  const name = c.name || c.browser
  const { pinned: bookmarks, profile: profileBookmarks } = readChromiumBookmarks(c.path)
  const bookmarkCount = countTabs(bookmarks)
  const pinned: PinnedNode[] = bookmarks.length ? [{ kind: 'folder', id: newId(), name: 'Bookmarks', open: false, children: bookmarks }] : []
  const color = SPACE_COLORS[browser.state.spaces.length % SPACE_COLORS.length]
  const added = addSpaces(
    browser,
    [{ key: c.profile, name, favorites: [], bookmarks: profileBookmarks.bar, otherBookmarks: profileBookmarks.other }],
    [{ key: c.path, name, color, profileKey: c.profile, pinned, today: [] }]
  )
  settle(browser, added)

  let visits = 0
  try {
    visits = browser.profiles.get(added.spaces[0].profileId).history.import(await readHistory(c.path))
  } catch (err) {
    console.warn(`[import] ${c.browser} history`, err)
    return `Imported ${plural(bookmarkCount, 'bookmark')}; couldn't read history (quit ${c.browser} and import again)`
  }
  return (
    importSummary([
      visits > 0 && plural(visits, 'history entry', 'history entries'),
      bookmarkCount > 0 && plural(bookmarkCount, 'bookmark')
    ]) || `Imported ${name}`
  )
}

/** YARC's own export comes back as its spaces; a file from another browser as one folder in the current space. */
async function importBookmarksFile(browser: Browser, path?: string): Promise<string | undefined> {
  const file = path ?? (await pick(browser, { title: 'Choose a bookmarks file', filters: [{ name: 'Bookmarks', extensions: ['html', 'htm'] }], properties: ['openFile'] }))
  if (!file) return undefined
  const [{ parseBookmarksHtml }, { countTabs }] = await Promise.all([import('./bookmarks-file'), import('./chromium')])
  const parsed = parseBookmarksHtml(await readFile(file, 'utf8'))
  const state = browser.state
  const active = browser.store.activeSpace
  const newTabs = (into: PinnedNode[], from: PinnedNode[]) => countTabs(from) - mergePinned(into, from).length
  const folderCount = () => state.spaces.reduce((count, space) => count + [...walkPinned(space.pinned)].filter((node) => node.kind === 'folder').length, 0)
  const foldersBefore = folderCount()
  let bookmarks = 0
  let spaces = 0
  let restyled = 0
  const spacesBefore = [...state.spaces]
  for (const space of parsed.spaces) {
    const existing = spacesBefore.find((candidate) => sameName(candidate.name, space.name))
    if (existing) {
      spacesBefore.splice(spacesBefore.indexOf(existing), 1)
      // A new install's untouched first space takes the exported look; one the user styled keeps theirs.
      if (isFirstSpaceAsInstalled(existing) && (space.emoji !== existing.emoji || (space.color ?? existing.color) !== existing.color || space.color2)) {
        Object.assign(existing, { emoji: space.emoji, color: space.color ?? existing.color, color2: space.color2 })
        restyled++
      }
      bookmarks += newTabs(existing.pinned, space.pinned)
      const open = new Set(existing.today.map(savedUrl))
      const reopened = space.today.filter((tab) => !open.has(tab.url) && open.add(tab.url))
      existing.today.push(...reopened)
      bookmarks += reopened.length
      continue
    }
    const color = space.color ?? SPACE_COLORS[state.spaces.length % SPACE_COLORS.length]
    state.spaces.push({ id: newId(), name: space.name, emoji: space.emoji, color, color2: space.color2, profileId: active.profileId, pinned: space.pinned, today: space.today, splits: [] })
    bookmarks += countTabs(space.pinned) + space.today.length
    spaces++
  }
  for (const group of parsed.favorites) {
    const profile = state.profiles.find((candidate) => group.profile && sameName(candidate.name, group.profile)) ?? browser.store.profile(active.profileId)!
    const seen = new Set(profile.favorites.map(savedUrl))
    const fresh = group.items.filter((item) => !seen.has(item.url) && seen.add(item.url))
    profile.favorites.push(...fresh)
    bookmarks += fresh.length
  }
  if (parsed.loose.length) {
    const name = `Bookmarks from ${basename(file).replace(/\.html?$/i, '')}`
    bookmarks += newTabs(active.pinned, [{ kind: 'folder', id: newId(), name, open: false, children: parsed.loose }])
  }
  const folders = folderCount() - foldersBefore
  if (!bookmarks && !spaces && !folders && !restyled) return 'Nothing new in that bookmarks file'
  browser.changed()
  if (!bookmarks && !spaces && !folders) return `Restored the look of ${plural(restyled, 'space')}`
  return `Imported ${list([...(bookmarks || !folders ? [plural(bookmarks, 'bookmark')] : []), ...(spaces ? [plural(spaces, 'space')] : []), ...(!bookmarks && folders ? [plural(folders, 'folder')] : [])])}`
}

function isFirstSpaceAsInstalled(space: Space): boolean {
  return space.name === FIRST_SPACE.name && space.emoji === FIRST_SPACE.emoji && space.color === FIRST_SPACE.color && !space.color2
}

function importSummary(parts: (string | false | undefined)[]): string {
  const nonEmpty = parts.filter((part): part is string => Boolean(part))
  return nonEmpty.length ? `Imported ${nonEmpty.join(', ')}` : ''
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
}

function list(parts: string[]): string {
  return parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}
