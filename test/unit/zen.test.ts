import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import {
  applyZenCustomKeys,
  parseZenCustomKeys,
  parseZenExtensions,
  readZenSafePrefs,
  readZenSession
} from '../../src/main/importers/zen.ts'
import { parseContainers, parsePrefs, parseProfilesIni, parseZenSession, readMozLz4 } from '../../src/main/importers/zen-session.ts'
import type { PinnedNode } from '../../src/shared/types.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

/** A mozLz4 file whose LZ4 block is the given sequences. */
function mozLz4(block: number[], size: number): Buffer {
  const header = Buffer.alloc(12)
  header.write('mozLz40\0', 0, 'latin1')
  header.writeUInt32LE(size, 8)
  return Buffer.concat([header, Buffer.from(block)])
}

/** The simplest valid LZ4 block: all literals in one final sequence. */
function literalsOnly(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8')
  const lengths: number[] = []
  let token = bytes.length
  if (token >= 15) {
    for (let rest = bytes.length - 15; ; rest -= 255) {
      lengths.push(Math.min(rest, 255))
      if (rest < 255) break
    }
    token = 15
  }
  return mozLz4([token << 4, ...lengths, ...bytes], bytes.length)
}

test('readMozLz4 decodes literals and overlapping matches', () => {
  const json = JSON.stringify({ spaces: [], tabs: [], note: 'x'.repeat(300) })
  assert.equal(readMozLz4(literalsOnly(json)).toString('utf8'), json)
  // "abc", then a match 3 back for 6 bytes (it copies bytes it is writing), then an empty last sequence.
  const abc = [0x32, 0x61, 0x62, 0x63, 3, 0, 0x00]
  assert.equal(readMozLz4(mozLz4(abc, 9)).toString('latin1'), 'abcabcabc')
})

test('readMozLz4 rejects other files and broken data', () => {
  assert.throws(() => readMozLz4(Buffer.from('{"spaces":[]}')), /Not a mozLz4 file/)
  assert.throws(() => readMozLz4(mozLz4([0x30, 0x61], 3)), /Corrupt/) // 3 literals announced, 1 present
  assert.throws(() => readMozLz4(mozLz4([0x10, 0x61, 9, 0], 5)), /Corrupt/) // match before the start
})

test('Zen’s profiles list the install’s default first and keep absolute paths', () => {
  const ini = `[Install6ED35B3CA1B5D3AF]\r\nDefault=Profiles/b.Default (release)\r\nLocked=1\r\n\r\n[Profile1]\r\nName=Old\r\nIsRelative=1\r\nPath=Profiles/a.default\r\nDefault=1\r\n\r\n[Profile0]\r\nName=Default (release)\r\nIsRelative=1\r\nPath=Profiles/b.Default (release)\r\n\r\n[Profile2]\r\nName=Elsewhere\r\nIsRelative=0\r\nPath=/Volumes/USB/zen\r\n\r\n[General]\r\nVersion=2\r\n`
  assert.deepEqual(parseProfilesIni(ini), [
    { name: 'Default (release)', path: 'Profiles/b.Default (release)', relative: true },
    { name: 'Old', path: 'Profiles/a.default', relative: true },
    { name: 'Elsewhere', path: '/Volumes/USB/zen', relative: false }
  ])
})

test('Zen’s settings and container names are read', () => {
  const prefs = parsePrefs('// Mozilla User Preferences\nuser_pref("zen.workspaces.active", "{s2}");\nuser_pref("zen.workspaces.container-specific-essentials-enabled", true);\nuser_pref("browser.x", 3);\n')
  assert.equal(prefs.get('zen.workspaces.active'), '{s2}')
  assert.equal(prefs.get('zen.workspaces.container-specific-essentials-enabled'), true)
  assert.equal(prefs.get('browser.x'), 3)
  const containers = parseContainers({ identities: [{ userContextId: 1, public: true }, { userContextId: 6, name: 'Clients', public: true }, { userContextId: 5, name: 'Hidden', public: false }] })
  assert.deepEqual([...containers], [
    [1, 'Personal'],
    [6, 'Clients']
  ])
})

const NOW = Date.UTC(2026, 10, 2)
const icon = 'data:image/png;base64,AAAA'
const page = (url: string, title: string) => ({ url, title })
const pinnedTab = (space: string | null, url: string, title: string, extra: Record<string, unknown> = {}) => ({
  entries: [page(url, title), page(`${url}moved`, 'Moved on')],
  index: 2,
  pinned: true,
  zenWorkspace: space,
  _zenPinnedInitialState: { entry: page(url, title) },
  image: icon,
  lastAccessed: 1000,
  userContextId: 0,
  ...extra
})
const session = {
  spaces: [
    { uuid: '{s1}', name: 'Home', icon: '🏠', containerTabId: 0, theme: { gradientColors: [{ c: [10, 20, 30], isPrimary: false }, { c: [255, 128, 0], isPrimary: true }] } },
    { uuid: '{s2}', name: '', containerTabId: 2, theme: { gradientColors: [] } }
  ],
  folders: [
    { id: 'f1', name: 'Reading', workspaceId: '{s1}', parentId: null, collapsed: true },
    { id: 'f2', name: 'Inner', workspaceId: '{s1}', parentId: 'f1', collapsed: false },
    { id: 'f3', name: 'Empty', workspaceId: '{s1}', parentId: null, collapsed: false }
  ],
  tabs: [
    pinnedTab(null, 'https://mail.example/', 'Mail', { zenEssential: true, userContextId: 2 }),
    pinnedTab('{s1}', 'https://docs.example/', 'Docs', { zenStaticLabel: 'My docs' }),
    pinnedTab('{s1}', 'https://news.example/', 'News', { groupId: 'f2' }),
    pinnedTab('{s1}', 'https://blog.example/', 'Blog', { groupId: 'f1' }),
    pinnedTab('{s1}', 'about:preferences', 'Settings'),
    { entries: [page('https://a.example/', 'A')], index: 1, zenWorkspace: '{s1}', lastAccessed: 10 },
    { entries: [page('https://b.example/', 'B')], index: 1, zenWorkspace: '{s1}', lastAccessed: 20 },
    { entries: [page('https://glance.example/', 'G')], index: 1, zenWorkspace: '{s1}', zenIsGlance: true },
    { entries: [page('about:blank', '')], index: 1, zenWorkspace: '{s1}', pinned: true, zenIsEmpty: true, groupId: 'f3' },
    { entries: [page('https://work.example/', 'Work')], index: 1, zenWorkspace: '{s2}', lastAccessed: 30 }
  ]
}

const outline = (nodes: PinnedNode[]): unknown[] => nodes.map((n) => (n.kind === 'folder' ? { [`${n.name}${n.open ? '' : ' (closed)'}`]: outline(n.children) } : n.kind === 'tab' ? n.title : n.name))

test('Zen’s spaces become spaces, with a profile per container', () => {
  const parsed = parseZenSession(session, { palette: ['#123456'], containers: new Map([[2, 'Work']]), activeSpace: '{s2}', now: NOW })
  assert.deepEqual(
    parsed.profiles.map((p) => [p.key, p.name]),
    [
      ['0', 'Zen'],
      ['2', 'Work']
    ]
  )
  const [home, second] = parsed.spaces
  assert.deepEqual([home.name, home.emoji, home.color, home.color2, home.profileKey], ['Home', '🏠', '#ff8000', '#0a141e', '0'])
  assert.deepEqual([second.name, second.emoji, second.color, second.profileKey], ['Space 2', undefined, '#123456', '2'])
  assert.equal(parsed.activeSpaceId, '{s2}')
})

test('Zen’s pinned tabs keep their pinned URL, folders and renamed titles', () => {
  const [home] = parseZenSession(session, { now: NOW }).spaces
  assert.deepEqual(outline(home.pinned), ['My docs', { 'Reading (closed)': [{ Inner: ['News'] }, 'Blog'] }, { Empty: [] }])
  const docs = home.pinned[0]
  assert.equal(docs.kind, 'tab')
  if (docs.kind !== 'tab') return
  assert.equal(docs.url, 'https://docs.example/')
  assert.equal(docs.savedUrl, 'https://docs.example/')
  assert.equal(docs.savedTitle, 'My docs')
  assert.equal(docs.favicon, icon)
})

test('Zen’s other web tabs become Today tabs, newest first, without Glance tabs', () => {
  const [home, second] = parseZenSession(session, { now: NOW }).spaces
  assert.deepEqual(
    home.today.map((t) => [t.title, t.savedUrl]),
    [
      ['B', undefined],
      ['A', undefined]
    ]
  )
  assert.deepEqual(
    second.today.map((t) => t.url),
    ['https://work.example/']
  )
})

test('essentials become favorites in every profile, or only their container’s when Zen keeps them apart', () => {
  const shared = parseZenSession(session, { now: NOW })
  assert.equal(shared.essentials, 1)
  assert.deepEqual(
    shared.profiles.map((p) => p.favorites.map((f) => [f.title, f.savedUrl])),
    [[['Mail', 'https://mail.example/']], [['Mail', 'https://mail.example/']]]
  )
  assert.notEqual(shared.profiles[0].favorites[0].id, shared.profiles[1].favorites[0].id)

  const apart = parseZenSession(session, { now: NOW, containerEssentials: true })
  assert.deepEqual(
    apart.profiles.map((p) => p.favorites.length),
    [0, 1]
  )
})

test('a Zen session with missing or odd data still imports', () => {
  assert.deepEqual(parseZenSession(undefined), {
    profiles: [],
    spaces: [],
    essentials: 0,
    activeSpaceId: undefined,
    stats: {
      totalTabs: 0,
      imported: 0,
      skipped: 0,
      emptyPlaceholders: 0,
      glanceTabs: 0,
      unimportableTabs: 0,
      splits: 0
    }
  })
  const looped = parseZenSession(
    {
      spaces: [{ uuid: 'x', name: 'X' }],
      folders: [
        { id: 'a', name: 'A', workspaceId: 'x', parentId: 'b' },
        { id: 'b', name: 'B', workspaceId: 'x', parentId: 'a' }
      ],
      tabs: [{ pinned: true, zenWorkspace: 'x', groupId: 'a', entries: [] }]
    },
    { now: NOW }
  )
  assert.deepEqual(outline(looped.spaces[0].pinned), [{ B: [{ A: [] }] }])
  assert.equal(looped.profiles[0].name, 'Zen')
})

test('readMozLz4 rejects oversized uncompressed length headers, NaN maxBytes, and truncated payloads', () => {
  // Claims 100 MiB uncompressed in a tiny payload -> rejected before allocation.
  const oversized = mozLz4([0x10, 0x61], 100 * 1024 * 1024)
  assert.throws(() => readMozLz4(oversized), /Corrupt/)
  // Non-finite maxBytes falls back to MOZLZ4_MAX and still rejects oversized headers.
  assert.throws(() => readMozLz4(oversized, Number.NaN), /Corrupt/)
  assert.throws(() => readMozLz4(oversized, Number.POSITIVE_INFINITY), /Corrupt/)
  // Custom cap also enforced.
  const validSmall = literalsOnly('{"ok":true}')
  assert.throws(() => readMozLz4(validSmall, 4), /Corrupt/)
  // Empty body with non-zero declared size.
  assert.throws(() => readMozLz4(mozLz4([], 16)), /Corrupt/)
})

test('parsePrefs avoids quadratic backtracking on adversarial lines', () => {
  const adversarial = `user_pref("k", ${' '.repeat(50_000)}true\nuser_pref("ok", true);\n`
  const start = performance.now()
  const prefs = parsePrefs(adversarial)
  const elapsed = performance.now() - start
  assert.equal(prefs.get('ok'), true)
  assert.equal(prefs.has('k'), false)
  assert.ok(elapsed < 500, `parsePrefs took too long (${elapsed}ms)`)
})

test('readZenSession falls back cleanly when primary session file is corrupt or has .corrupt neighbor', async () => {
  const dir = makeTempDir('yarc-zen-fallback-')
  // Corrupt primary zen-sessions.jsonlz4 + a .corrupt neighbor file.
  writeFileSync(join(dir, 'zen-sessions.jsonlz4'), mozLz4([0x10, 0x61], 200 * 1024 * 1024))
  writeFileSync(join(dir, 'zen-sessions.jsonlz4.corrupt'), Buffer.from('truncated-garbage'))

  // Valid secondary fallback in sessionstore-backups/recovery.jsonlz4.
  const backupDir = join(dir, 'sessionstore-backups')
  mkdirSync(backupDir, { recursive: true })
  const fallbackPayload = {
    windows: [
      {
        spaces: [{ uuid: '{ws-backup}', name: 'Recovered', containerTabId: 0 }],
        tabs: [{ entries: [page('https://recovered.example.com/', 'Recovered')], index: 1, zenWorkspace: '{ws-backup}', lastAccessed: 100 }]
      }
    ]
  }
  writeFileSync(join(backupDir, 'recovery.jsonlz4'), literalsOnly(JSON.stringify(fallbackPayload)))

  const recovered = (await readZenSession(dir)) as { spaces: { uuid: string }[]; tabs: unknown[] }
  assert.equal(recovered.spaces[0].uuid, '{ws-backup}')
  assert.equal(recovered.tabs.length, 1)
})

test('Zen 1.24.3b sanitized snapshot: 42 entries -> 7 essentials, 26 pinned, 6 Today, 3 root folders, 3 zenIsEmpty filtered, groups not splits', () => {
  const ws = '{ws-main-1243b}'
  const essentials = Array.from({ length: 7 }, (_, i) =>
    pinnedTab(null, `https://essential-${i + 1}.example.com/`, `Essential ${i + 1}`, {
      zenEssential: true,
      zenSyncId: `ess-${i + 1}`,
      userContextId: 0
    })
  )
  const pinnedInFolders = [
    ...Array.from({ length: 8 }, (_, i) =>
      pinnedTab(ws, `https://folder-a-${i + 1}.example.com/`, `Alpha ${i + 1}`, { groupId: 'fld-alpha', zenSyncId: `pa-${i + 1}` })
    ),
    ...Array.from({ length: 7 }, (_, i) =>
      pinnedTab(ws, `https://folder-b-${i + 1}.example.com/`, `Beta ${i + 1}`, { groupId: 'fld-beta', zenSyncId: `pb-${i + 1}` })
    ),
    ...Array.from({ length: 6 }, (_, i) =>
      pinnedTab(ws, `https://folder-c-${i + 1}.example.com/`, `Gamma ${i + 1}`, { groupId: 'fld-gamma', zenSyncId: `pc-${i + 1}` })
    ),
    ...Array.from({ length: 5 }, (_, i) =>
      pinnedTab(ws, `https://root-pin-${i + 1}.example.com/`, `RootPin ${i + 1}`, { zenSyncId: `pr-${i + 1}` })
    )
  ]
  const todayTabs = Array.from({ length: 6 }, (_, i) => ({
    entries: [page(`https://today-${i + 1}.example.org/`, `Today ${i + 1}`)],
    index: 1,
    zenWorkspace: ws,
    zenSyncId: `td-${i + 1}`,
    lastAccessed: 1000 + i
  }))
  const emptyPlaceholders = [
    { entries: [page('about:blank', '')], index: 1, zenWorkspace: ws, pinned: true, zenIsEmpty: true, groupId: 'fld-alpha' },
    { entries: [page('about:blank', '')], index: 1, zenWorkspace: ws, pinned: true, zenIsEmpty: true, groupId: 'fld-beta' },
    { entries: [page('about:blank', '')], index: 1, zenWorkspace: ws, pinned: true, zenIsEmpty: true, groupId: 'fld-gamma' }
  ]

  const snapshot = {
    spaces: [
      {
        uuid: ws,
        name: 'Workspace',
        containerTabId: 0,
        theme: { type: 'gradient', gradientColors: [], opacity: 0.5, rotation: null, texture: 0 }
      }
    ],
    folders: [
      { id: 'fld-gamma', name: 'Gamma', workspaceId: ws, parentId: null, collapsed: true, userIcon: 'folder-code', saveOnWindowClose: true, prevSiblingInfo: { type: 'group', id: 'fld-beta' } },
      { id: 'fld-alpha', name: 'Alpha', workspaceId: ws, parentId: null, collapsed: false, userIcon: 'folder-star', saveOnWindowClose: true, prevSiblingInfo: { type: 'start', id: null } },
      { id: 'fld-beta', name: 'Beta', workspaceId: ws, parentId: null, collapsed: false, saveOnWindowClose: false, prevSiblingInfo: { type: 'group', id: 'fld-alpha' } }
    ],
    // Folder groups in Zen 1.24.3b MUST NEVER be misclassified as split views.
    groups: [
      { id: 'fld-alpha', name: 'Alpha', collapsed: false },
      { id: 'fld-beta', name: 'Beta', collapsed: false },
      { id: 'fld-gamma', name: 'Gamma', collapsed: true }
    ],
    tabs: [...essentials, ...pinnedInFolders, ...todayTabs, ...emptyPlaceholders],
    activeZenSpace: ws
  }

  assert.equal(snapshot.tabs.length, 42)
  const parsed = parseZenSession(snapshot, { palette: ['#3b82f6'], now: NOW })
  assert.equal(parsed.essentials, 7)
  assert.equal(parsed.profiles[0].favorites.length, 7)
  assert.equal(parsed.spaces.length, 1)

  const [space] = parsed.spaces
  // Empty gradientColors + non-zero opacity -> deterministic fallback color while preserving opacity.
  assert.equal(space.color, '#3b82f6')
  assert.equal(space.themeOpacity, 0.5)
  // Groups must NOT be treated as splits.
  assert.equal(space.splits, undefined)
  assert.equal(parsed.stats.splits, 0)

  const rootFolders = space.pinned.filter((n) => n.kind === 'folder')
  assert.equal(rootFolders.length, 3)
  // prevSiblingInfo places Alpha at start, then Beta after Alpha, then Gamma after Beta.
  assert.deepEqual(
    rootFolders.map((f) => f.name),
    ['Alpha', 'Beta', 'Gamma']
  )
  // Folder metadata preserved cleanly.
  const alphaMeta = space.folderMeta?.find((m) => m.zenId === 'fld-alpha')
  assert.equal(alphaMeta?.userIcon, 'folder-star')
  assert.equal(alphaMeta?.saveOnWindowClose, true)
  assert.deepEqual(alphaMeta?.prevSiblingInfo, { type: 'start' })

  const countPinnedTabs = (nodes: PinnedNode[]): number =>
    nodes.reduce((acc, n) => acc + (n.kind === 'folder' ? countPinnedTabs(n.children) : n.kind === 'tab' ? 1 : 0), 0)
  assert.equal(countPinnedTabs(space.pinned), 26)
  assert.equal(space.today.length, 6)

  assert.deepEqual(parsed.stats, {
    totalTabs: 42,
    imported: 39,
    skipped: 3,
    emptyPlaceholders: 3,
    glanceTabs: 0,
    unimportableTabs: 0,
    splits: 0
  })
})

test('parseZenSession parses real splitViewData while ignoring folder groups', () => {
  const ws = '{ws-split}'
  const withSplits = {
    spaces: [{ uuid: ws, name: 'Split Space', containerTabId: 0 }],
    groups: [{ id: 'grp-1', name: 'NotASplit' }],
    tabs: [
      { entries: [page('https://left.example.com/', 'Left')], index: 1, zenWorkspace: ws, zenSyncId: 'sync-left', lastAccessed: 200 },
      { entries: [page('https://right.example.com/', 'Right')], index: 1, zenWorkspace: ws, zenSyncId: 'sync-right', lastAccessed: 190 },
      { entries: [page('https://top.example.com/', 'Top')], index: 1, zenWorkspace: ws, zenSyncId: 'sync-top', lastAccessed: 180 },
      { entries: [page('https://bottom.example.com/', 'Bottom')], index: 1, zenWorkspace: ws, zenSyncId: 'sync-bottom', lastAccessed: 170 }
    ],
    splitViewData: [
      { id: 'sv-1', gridType: 'vsep', tabs: ['sync-left', 'sync-right'], sizes: [0.4, 0.6] },
      { id: 'sv-2', gridType: 'hsep', tabs: ['sync-top', 'sync-bottom'] }
    ]
  }
  const parsed = parseZenSession(withSplits, { now: NOW })
  const [space] = parsed.spaces
  assert.equal(parsed.stats.splits, 2)
  assert.equal(space.splits?.length, 2)
  assert.equal(space.splits?.[0].dir, 'row')
  assert.equal(space.splits?.[0].itemIds.length, 2)
  assert.deepEqual(space.splits?.[0].sizes, [0.4, 0.6])
  assert.equal(space.splits?.[1].dir, 'column')
  assert.equal(space.splits?.[1].itemIds.length, 2)
  // Resolved IDs match actual imported Today tab IDs.
  const todayIds = new Set(space.today.map((t) => t.id))
  for (const sp of space.splits ?? []) {
    for (const id of sp.itemIds) assert.ok(todayIds.has(id))
  }
})

test('customKeys.json parsing skips {} entries, maps accel -> Mod and key_openAddons -> openExtensionsManager, and applies only non-conflicting runtime commands', () => {
  const raw = {
    key_openAddons: { key: 'a', modifiers: ['accel', 'shift'] },
    key_empty_1: {},
    key_empty_2: {},
    'zen-toggle-sidebar': { key: 'B', modifiers: 'accel,alt' },
    key_find: { key: 'F', modifiers: ['accel'] }, // already default for find -> skipped
    key_reload: { key: 'T', modifiers: ['accel'] }, // conflicts with newTab's Ctrl+T -> skipped
    key_unknown_action: { key: 'Z', modifiers: ['accel', 'alt'] }
  }
  const parsedWin = parseZenCustomKeys(raw, false)
  assert.equal(parsedWin.skippedEmpty, 2)
  assert.equal(parsedWin.skippedInvalid, 0)

  const addonsKey = parsedWin.keys.find((k) => k.zenId === 'key_openAddons')
  assert.ok(addonsKey)
  assert.equal(addonsKey.commandId, 'openExtensionsManager')
  assert.equal(addonsKey.shortcut, 'Mod+Shift+A')
  assert.equal(addonsKey.platformShortcut, 'Ctrl+Shift+A')

  const parsedMac = parseZenCustomKeys(raw, true)
  assert.equal(parsedMac.keys.find((k) => k.zenId === 'key_openAddons')?.platformShortcut, 'Cmd+Shift+A')

  // Default runtime BINDINGS: non-conflicting toggleSidebar applies, redundant defaults (find -> Ctrl+F, openExtensionsManager -> Ctrl+Shift+A)
  // and cross-command conflict (reload -> Ctrl+T) are skipped.
  const appliedDefault = applyZenCustomKeys({}, parsedWin.keys, false)
  assert.deepEqual(appliedDefault.shortcuts.toggleSidebar, ['Ctrl+Alt+B'])
  assert.equal(appliedDefault.shortcuts.find, undefined)
  assert.equal(appliedDefault.shortcuts.reload, undefined)
  assert.equal(appliedDefault.applied, 1)

  // Custom non-default shortcut for key_openAddons applies when openExtensionsManager exists in runtime BINDINGS,
  // and is skipped if openExtensionsManager is absent from available commands.
  const customAddons = parseZenCustomKeys({ key_openAddons: { key: 'e', modifiers: ['accel', 'alt'] } }, false)
  const appliedCustom = applyZenCustomKeys({}, customAddons.keys, false)
  assert.deepEqual(appliedCustom.shortcuts.openExtensionsManager, ['Ctrl+Alt+E'])
  assert.equal(appliedCustom.applied, 1)

  const appliedWithoutCmd = applyZenCustomKeys({}, customAddons.keys, false, ['toggleSidebar'])
  assert.equal(appliedWithoutCmd.applied, 0)
  assert.equal(appliedWithoutCmd.skipped, 1)
})

test('extensions.json filters out built-in Mozilla/system addons and disabled extensions and emits migration hints', () => {
  const raw = {
    addons: [
      { id: 'formautofill@mozilla.org', type: 'extension', active: true, location: 'app-builtin', version: '1.0.1', defaultLocale: { name: 'Form Autofill' } },
      { id: 'default-theme@mozilla.org', type: 'theme', active: true, location: 'app-builtin', version: '1.3', defaultLocale: { name: 'System Theme' } },
      { id: 'disabled@example.org', type: 'extension', active: false, userDisabled: true, location: 'app-profile', version: '2.0', defaultLocale: { name: 'Disabled Ext' } },
      { id: 'addon@darkreader.org', type: 'extension', active: true, userDisabled: false, location: 'app-profile', version: '4.9.90', defaultLocale: { name: 'Dark Reader', description: 'Dark mode for every website' } },
      { id: 'uBlock0@raymondhill.net', type: 'extension', active: true, userDisabled: false, location: 'app-profile', version: '1.60.0', defaultLocale: { name: 'uBlock Origin' } }
    ]
  }
  const parsed = parseZenExtensions(raw)
  assert.equal(parsed.skippedSystem, 2)
  assert.equal(parsed.skippedDisabled, 1)
  assert.equal(parsed.extensions.length, 2)
  const darkReader = parsed.extensions.find((e) => e.id === 'addon@darkreader.org')
  assert.equal(darkReader?.kind, 'bends-css')
  assert.match(darkReader?.suggestion ?? '', /Bends CSS/i)
  const ublock = parsed.extensions.find((e) => e.id === 'uBlock0@raymondhill.net')
  assert.equal(ublock?.kind, 'chromium-equivalent')
})

test('readZenSafePrefs reads safe UI prefs from prefs.js and default search engine from search.json.mozlz4', () => {
  const dir = makeTempDir('yarc-zen-prefs-')
  writeFileSync(
    join(dir, 'prefs.js'),
    'user_pref("browser.tabs.loadInBackground", false);\nuser_pref("zen.view.compact.enable-at-startup", true);\nuser_pref("services.sync.username", "secret@example.com");\n'
  )
  writeFileSync(
    join(dir, 'search.json.mozlz4'),
    literalsOnly(JSON.stringify({ metaData: { defaultEngineId: 'ddg@search.mozilla.org' } }))
  )
  const safe = readZenSafePrefs(dir)
  assert.equal(safe.loadTabsInBackground, false)
  assert.equal(safe.compactMode, true)
  assert.equal(safe.searchEngine, 'duckduckgo')
  assert.equal(safe.rawSearchEngineId, 'ddg@search.mozilla.org')
  assert.equal(safe.readCount, 3)
  assert.equal(safe.skippedCount, 0)
})
