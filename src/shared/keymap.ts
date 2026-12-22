// Bindings are matched on physical key codes so Option/AltGr layouts keep working.

export type CommandId =
  | 'newTab'
  | 'editUrl'
  | 'toggleSidebar'
  | 'toggleTopToolbar'
  | 'toggleBookmarkBar'
  | 'bookmarkCurrent'
  | 'copyUrl'
  | 'copyUrlMarkdown'
  | 'littleArc'
  | 'newWindow'
  | 'newIncognitoWindow'
  | 'closeTab'
  | 'reopenClosed'
  | 'togglePin'
  | 'resetToSaved'
  | 'muteTab'
  | 'unloadTab'
  | 'clearToday'
  | 'tidyToday'
  | 'undoTidyToday'
  | 'showStart'
  | 'nextTab'
  | 'prevTab'
  | 'switcherNext'
  | 'switcherPrev'
  | 'nextSpace'
  | 'prevSpace'
  | `space${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | `tab${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | 'splitAdd'
  | 'splitClose'
  | 'splitSeparate'
  | 'flipSplit'
  | 'find'
  | 'findNext'
  | 'findPrev'
  | 'history'
  | 'downloads'
  | 'library'
  | 'devtools'
  | 'devtoolsConsole'
  | 'toggleFullscreen'
  | 'print'
  | 'savePage'
  | 'viewSource'
  | 'openFile'
  | 'reload'
  | 'hardReload'
  | 'stop'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'back'
  | 'forward'
  | 'settings'
  | 'shortcutsSettings'
  | 'trafficControl'
  | 'historySync'
  | 'agentSettings'
  | 'newSpace'
  | 'editSpace'
  | 'themePicker'
  | 'newFolder'
  | 'newLiveFolder'
  | 'duplicate'
  | 'openInChrome'
  | 'importArc'
  | 'importZen'
  | 'importChrome'
  | 'exportBookmarks'
  | 'exportEverything'
  | 'extensions'
  | 'openExtensionsManager'
  | 'focusPage'
  | 'setDefaultBrowser'
  | 'checkForUpdates'
  | 'installUpdate'
  | 'whatsNew'
  | 'tour'
  | 'floatingPlayerDemo'
  | 'newCanvas'
  | 'newWorkCanvas'
  | 'capture'
  | 'bendSite'
  | 'zapSomething'
  | 'allBends'
  | 'reloadWithoutBends'

export interface Binding {
  id: CommandId
  title: string
  mac: string[]
  other: string[]
  /** Show in the command bar's action list. */
  palette?: boolean
  alias?: string
}

const both = (...keys: string[]) => ({ mac: keys.map((k) => k.replace('Mod', 'Cmd')), other: keys.map((k) => k.replace('Mod', 'Ctrl')) })

const numbered = (prefix: 'space' | 'tab', title: string, mac: string, other: string): Binding[] =>
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
    id: `${prefix}${n}` as CommandId,
    title: `${title} ${n}`,
    mac: [`${mac}+${n}`],
    other: [`${other}+${n}`]
  }))

export const BINDINGS: Binding[] = [
  { id: 'newTab', title: 'New Tab', ...both('Mod+T'), palette: false },
  { id: 'editUrl', title: 'Edit URL', mac: ['Cmd+L'], other: ['Ctrl+L', 'Alt+D', 'Ctrl+K', 'Ctrl+E', 'F6'] },
  { id: 'toggleSidebar', title: 'Toggle Sidebar', ...both('Mod+S', 'Mod+Alt+C'), palette: true, alias: 'Compact Mode' },
  { id: 'toggleTopToolbar', title: 'Toggle Top Toolbar', mac: [], other: [], palette: true },
  { id: 'toggleBookmarkBar', title: 'Toggle Bookmark Bar', ...both('Mod+Shift+B'), palette: true },
  { id: 'bookmarkCurrent', title: 'Bookmark Current Page', ...both('Mod+Alt+D'), palette: true },
  { id: 'copyUrl', title: 'Copy URL', ...both('Mod+Shift+C'), palette: true },
  { id: 'copyUrlMarkdown', title: 'Copy URL as Markdown', ...both('Mod+Shift+Alt+C'), palette: true },
  { id: 'littleArc', title: 'New Little Window', ...both('Mod+Alt+N'), palette: true },
  { id: 'newWindow', title: 'New Window', ...both('Mod+N'), palette: true },
  { id: 'newIncognitoWindow', title: 'New Incognito Window', ...both('Mod+Shift+N'), palette: true },
  { id: 'closeTab', title: 'Close Tab', mac: ['Cmd+W'], other: ['Ctrl+W', 'Ctrl+F4'], palette: true },
  { id: 'reopenClosed', title: 'Reopen Closed Tab', ...both('Mod+Shift+T'), palette: true },
  { id: 'togglePin', title: 'Pin / Unpin Tab', ...both('Mod+D'), palette: true },
  { id: 'resetToSaved', title: 'Back to Pinned URL', ...both(), palette: true },
  { id: 'muteTab', title: 'Mute / Unmute Tab', mac: ['Cmd+Shift+M'], other: ['Ctrl+M', 'Ctrl+Shift+M'], palette: true },
  { id: 'unloadTab', title: 'Unload Tab', mac: [], other: [], palette: true },
  { id: 'clearToday', title: 'Clear Unpinned Tabs', ...both('Mod+Shift+K'), palette: true },
  { id: 'tidyToday', title: 'Tidy Today Tabs', mac: [], other: [], palette: true, alias: 'Sort Today Tabs by Domain' },
  { id: 'undoTidyToday', title: 'Undo Tidy Today Tabs', mac: [], other: [], palette: true },
  { id: 'showStart', title: 'Go to Start Page', mac: ['Cmd+Shift+H'], other: ['Alt+Home'], palette: true },
  { id: 'nextTab', title: 'Next Tab', ...both('Mod+Alt+Down', 'Ctrl+PageDown') },
  { id: 'prevTab', title: 'Previous Tab', ...both('Mod+Alt+Up', 'Ctrl+PageUp') },
  { id: 'switcherNext', title: 'Recent Tab Switcher', mac: ['Ctrl+Tab'], other: ['Ctrl+Tab'] },
  { id: 'switcherPrev', title: 'Recent Tab Switcher (back)', mac: ['Ctrl+Shift+Tab'], other: ['Ctrl+Shift+Tab'] },
  { id: 'nextSpace', title: 'Next Space', ...both('Mod+Alt+Right'), palette: true },
  { id: 'prevSpace', title: 'Previous Space', ...both('Mod+Alt+Left'), palette: true },
  ...numbered('space', 'Switch to Space', 'Ctrl', 'Alt'),
  ...numbered('tab', 'Go to Tab', 'Cmd', 'Ctrl'),
  { id: 'splitAdd', title: 'Add Split View', mac: ['Ctrl+Shift+Equal'], other: ['Ctrl+Shift+Equal'], palette: true },
  { id: 'splitClose', title: 'Close Split View', mac: ['Ctrl+Shift+Minus'], other: ['Ctrl+Shift+Minus'], palette: true },
  { id: 'splitSeparate', title: 'Separate Active Tab from Split', ...both(), palette: true },
  { id: 'flipSplit', title: 'Flip Split Orientation', mac: [], other: [], palette: true },
  { id: 'find', title: 'Find in Page', ...both('Mod+F'), palette: true },
  { id: 'findNext', title: 'Find Next', ...both('Mod+G', 'F3') },
  { id: 'findPrev', title: 'Find Previous', ...both('Mod+Shift+G', 'Shift+F3') },
  { id: 'history', title: 'Show History', mac: ['Cmd+Y'], other: ['Ctrl+H'], palette: true },
  { id: 'downloads', title: 'Show Downloads', mac: ['Cmd+Shift+J'], other: ['Ctrl+J'], palette: true },
  { id: 'library', title: 'Open Library', mac: ['Cmd+Shift+L'], other: ['Ctrl+Shift+L'], palette: true, alias: 'Archive' },
  { id: 'devtools', title: 'Developer Tools', mac: ['Cmd+Alt+I', 'F12'], other: ['Ctrl+Shift+I', 'F12'], palette: true },
  { id: 'devtoolsConsole', title: 'Developer Console', mac: ['Cmd+Alt+J'], other: ['Ctrl+Shift+J'], palette: true },
  { id: 'toggleFullscreen', title: 'Toggle Fullscreen', mac: ['Cmd+Ctrl+F'], other: ['F11'], palette: true },
  { id: 'print', title: 'Print Page', ...both('Mod+P'), palette: true },
  { id: 'savePage', title: 'Save Page As…', ...both('Mod+Alt+S'), palette: true },
  { id: 'viewSource', title: 'View Page Source', mac: ['Cmd+Alt+U'], other: ['Ctrl+U'], palette: true },
  { id: 'openFile', title: 'Open Local File…', ...both('Mod+O'), palette: true },
  { id: 'reload', title: 'Reload Page', ...both('Mod+R', 'F5'), palette: true },
  { id: 'hardReload', title: 'Hard Reload', ...both('Mod+Shift+R', 'Ctrl+F5'), palette: true },
  { id: 'stop', title: 'Stop Loading', mac: ['Cmd+Period'], other: [] },
  { id: 'zoomIn', title: 'Zoom In', mac: ['Cmd+Equal', 'Cmd+Shift+Equal', 'Cmd+NumpadAdd'], other: ['Ctrl+Equal', 'Ctrl+NumpadAdd'], palette: true },
  { id: 'zoomOut', title: 'Zoom Out', ...both('Mod+Minus', 'Mod+NumpadSubtract'), palette: true },
  { id: 'zoomReset', title: 'Actual Size', ...both('Mod+Digit0', 'Mod+Numpad0'), palette: true },
  { id: 'back', title: 'Back', mac: ['Cmd+BracketLeft'], other: ['Alt+Left', 'Ctrl+BracketLeft'] },
  { id: 'forward', title: 'Forward', mac: ['Cmd+BracketRight'], other: ['Alt+Right', 'Ctrl+BracketRight'] },
  { id: 'settings', title: 'Settings', ...both('Mod+Comma'), palette: true },
  { id: 'shortcutsSettings', title: 'Keyboard Shortcuts', mac: [], other: [], palette: true, alias: 'Shortcuts, Keybindings' },
  { id: 'trafficControl', title: 'Traffic Control Settings', mac: [], other: [], palette: true },
  { id: 'historySync', title: 'History Sync Settings', mac: [], other: [], palette: true },
  { id: 'agentSettings', title: 'AI Apps Settings', mac: [], other: [], palette: true },
  { id: 'newSpace', title: 'New Space', mac: [], other: [], palette: true },
  { id: 'editSpace', title: 'Edit Space', mac: [], other: [], palette: true },
  {
    id: 'themePicker',
    title: 'Theme Colors',
    mac: [],
    other: [],
    palette: true,
    alias: 'Colors, Gradient, Appearance'
  },
  { id: 'newFolder', title: 'New Folder', ...both('Mod+Alt+Shift+N'), palette: true },
  { id: 'newLiveFolder', title: 'New Live Folder (GitHub Pull Requests or a Feed)', mac: [], other: [], palette: true },
  { id: 'duplicate', title: 'Duplicate Tab', ...both('Mod+Shift+D'), palette: true },
  { id: 'openInChrome', title: 'Open in Chrome', ...both('Mod+Alt+O'), palette: true },
  { id: 'importArc', title: 'Import from Arc', mac: [], other: [], palette: true },
  { id: 'importZen', title: 'Import from Zen', mac: [], other: [], palette: true },
  { id: 'importChrome', title: 'Import History & Bookmarks from Chrome', mac: [], other: [], palette: true },
  { id: 'exportBookmarks', title: 'Export Spaces as Bookmarks', mac: [], other: [], palette: true },
  { id: 'exportEverything', title: 'Export Everything', mac: [], other: [], palette: true },
  { id: 'extensions', title: 'Get Extensions (Chrome Web Store)', mac: [], other: [], palette: true },
  { id: 'openExtensionsManager', title: 'Extensions Manager', ...both('Mod+Shift+A'), palette: true, alias: 'Manage Extensions' },
  { id: 'focusPage', title: 'Focus Page', mac: [], other: [] },
  { id: 'setDefaultBrowser', title: 'Make YARC the Default Browser', mac: [], other: [], palette: true },
  { id: 'checkForUpdates', title: 'Check for Updates…', mac: [], other: [] },
  // Listed only while an update is waiting, under the title Updater.actionTitle() gives it.
  { id: 'installUpdate', title: 'Install Update', mac: [], other: [] },
  { id: 'whatsNew', title: "What's New in YARC", mac: [], other: [], palette: true },
  { id: 'tour', title: 'Take the YARC Tour', mac: [], other: [], palette: true },
  { id: 'floatingPlayerDemo', title: 'Try the Floating Player', mac: [], other: [], palette: true },
  { id: 'newCanvas', title: 'New Canvas', ...both('Mod+Alt+Shift+C'), palette: true },
  { id: 'newWorkCanvas', title: 'New Work Canvas', ...both('Mod+Alt+Shift+W'), palette: true },
  { id: 'capture', title: 'Capture to Canvas', ...both('Mod+Shift+2'), palette: true },
  { id: 'bendSite', title: 'Bend This Site', mac: [], other: [], palette: true, alias: 'Boost This Site' },
  { id: 'zapSomething', title: 'Zap Something', mac: [], other: [], palette: true, alias: 'Boost: Zap an Element' },
  { id: 'allBends', title: 'All Bends', mac: [], other: [], palette: true, alias: 'Boosts' },
  { id: 'reloadWithoutBends', title: 'Reload Without Bends', mac: [], other: [], palette: true, alias: 'Reload Without Boosts' }
]

export const commandTitle = (id: CommandId): string => BINDINGS.find((b) => b.id === id)?.title ?? id

/** Per command, replaces the platform's default keys; [] leaves it without a shortcut. */
export type Shortcuts = Partial<Record<CommandId, string[]>>

// The numbered ones come as a family of nine; the switcher finishes on the modifier's keyup.
const FIXED = /^(space|tab)\d$|^switcher|^installUpdate$|^focusPage$/
export const canRemap = (id: CommandId): boolean => !FIXED.test(id)

export const RESERVED: Record<'mac' | 'other', Record<string, string>> = {
  mac: { 'Cmd+Q': 'Quit', 'Cmd+H': 'Hide YARC', 'Cmd+Alt+H': 'Hide Others', 'Cmd+M': 'Minimize', 'Cmd+Tab': 'Switch Apps', 'Cmd+Space': 'Spotlight', 'Cmd+C': 'Copy', 'Cmd+X': 'Cut', 'Cmd+V': 'Paste', 'Cmd+A': 'Select All', 'Cmd+Z': 'Undo', 'Cmd+Shift+Z': 'Redo' },
  other: { 'Alt+F4': 'Close Window', 'Alt+Tab': 'Switch Apps', 'Ctrl+C': 'Copy', 'Ctrl+X': 'Cut', 'Ctrl+V': 'Paste', 'Ctrl+A': 'Select All', 'Ctrl+Z': 'Undo', 'Ctrl+Y': 'Redo' }
}

const EMPTY_SHORTCUTS: Shortcuts = {}
type KeymapCacheEntry = { entries: [string, unknown][]; map: Map<CommandId, string[]> }
const macKeymapCache = new WeakMap<Shortcuts, KeymapCacheEntry>()
const otherKeymapCache = new WeakMap<Shortcuts, KeymapCacheEntry>()

function sameShortcutsShape(shortcuts: Shortcuts, entries: [string, unknown][]): boolean {
  let count = 0
  for (const k in shortcuts) {
    if (!Object.hasOwn(shortcuts, k)) continue
    if (count >= entries.length || entries[count][0] !== k || entries[count][1] !== (shortcuts as Record<string, unknown>)[k]) return false
    count++
  }
  return count === entries.length
}

export function effectiveKeymap(mac: boolean, shortcuts: Shortcuts = EMPTY_SHORTCUTS): Map<CommandId, string[]> {
  const cacheByPlatform = mac ? macKeymapCache : otherKeymapCache
  const cached = cacheByPlatform.get(shortcuts)
  if (cached && sameShortcutsShape(shortcuts, cached.entries)) return cached.map
  const entries = Object.entries(shortcuts)
  const claimed = new Set(entries.flatMap(([, keys]) => keys ?? []).map(canon))
  const free = (keys: string[]) => (claimed.size ? keys.filter((k) => !claimed.has(canon(k))) : keys)
  const map = new Map(BINDINGS.map((b) => [b.id, shortcuts[b.id] ?? free(mac ? b.mac : b.other)]))
  cacheByPlatform.set(shortcuts, { entries, map })
  return map
}

export function usedBy(accel: string, id: CommandId, mac: boolean, shortcuts: Shortcuts = {}): CommandId | undefined {
  for (const [other, keys] of effectiveKeymap(mac, shortcuts)) if (other !== id && keys.some((k) => canon(k) === accel)) return other
  return undefined
}

/** Gives `id` only `accel`, taking it from the command that had it. */
export function assign(shortcuts: Shortcuts, id: CommandId, accel: string, mac: boolean): Shortcuts {
  const next: Shortcuts = { ...shortcuts, [id]: [accel] }
  const other = usedBy(accel, id, mac, shortcuts)
  const theirs = other && shortcuts[other]
  if (theirs) next[other] = theirs.filter((k) => k !== accel)
  return next
}

export function whyNot(accel: string, mac: boolean): string | undefined {
  const p = parse(accel)
  const reserved = RESERVED[mac ? 'mac' : 'other'][accel]
  if (reserved) return `${accelLabel(accel, mac)} is ${reserved}, which ${mac ? 'macOS' : 'the system'} keeps.`
  if (!mac && p.meta) return 'The system keeps the Windows key for itself.'
  if (/^F\d+$/.test(p.code) || (mac ? p.meta || p.control : p.control || p.alt)) return undefined
  return `Add ${mac ? '⌘ or ⌃' : 'Ctrl or Alt'}, so the shortcut doesn't catch typing.`
}

export function validShortcuts(value: unknown, mac: boolean): Shortcuts | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const clean: Shortcuts = {}
  for (const [id, keys] of Object.entries(value)) {
    if (!BINDINGS.some((b) => b.id === id) || !canRemap(id as CommandId) || !Array.isArray(keys)) continue
    clean[id as CommandId] = keys.filter((k) => typeof k === 'string' && ACCEL.test(k) && !whyNot(canon(k), mac)).map(canon)
  }
  return clean
}

const ACCEL = /^((Ctrl|Cmd|Alt|Shift)\+){0,4}[A-Za-z0-9]{1,20}$/

export interface KeyInput {
  type: string
  code: string
  key: string
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

type Keys = Pick<KeyInput, 'code' | 'control' | 'meta' | 'alt' | 'shift'>

/** The accelerator for a key press, in canonical modifier order; not `done` while only modifiers are down. */
export function pressed(k: Keys): { accel: string; done: boolean } {
  const done = !/^(Shift|Control|Alt|Meta|OS)(Left|Right)?$/.test(k.code)
  const token = /^Key([A-Z])$/.exec(k.code)?.[1] ?? /^Digit(\d)$/.exec(k.code)?.[1] ?? /^Arrow(\w+)$/.exec(k.code)?.[1] ?? k.code
  return { accel: [k.control && 'Ctrl', k.meta && 'Cmd', k.alt && 'Alt', k.shift && 'Shift', done && token].filter(Boolean).join('+'), done }
}

const canon = (accel: string): string => pressed(parse(accel)).accel

const CODE_ALIASES: Record<string, string> = {
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown'
}

function tokenToCode(token: string): string {
  if (/^[A-Z]$/.test(token)) return `Key${token}`
  if (/^[0-9]$/.test(token)) return `Digit${token}`
  return CODE_ALIASES[token] ?? token
}

function parse(accel: string): Keys {
  const parts = accel.split('+')
  const code = tokenToCode(parts[parts.length - 1])
  const mods = new Set(parts.slice(0, -1))
  return { control: mods.has('Ctrl'), meta: mods.has('Cmd'), alt: mods.has('Alt'), shift: mods.has('Shift'), code }
}

const cache = new Map<string, Keys>()

export function matches(input: KeyInput, accel: string): boolean {
  let p = cache.get(accel)
  if (!p) cache.set(accel, (p = parse(accel)))
  return (
    input.code === p.code &&
    input.control === p.control &&
    input.meta === p.meta &&
    input.alt === p.alt &&
    input.shift === p.shift
  )
}

/** On Windows/Linux, AltGr arrives as Ctrl+Alt; when it types a character (ñ, €) it's text, not a shortcut. */
function isAltGrCharacter(input: KeyInput): boolean {
  if (!input.control || !input.alt || [...input.key].length !== 1) return false
  const base = /^Key([A-Z])$/.exec(input.code)?.[1] ?? /^Digit(\d)$/.exec(input.code)?.[1]
  return input.key.toUpperCase() !== base
}

export function commandForInput(input: KeyInput, mac: boolean, shortcuts: Shortcuts = {}): CommandId | undefined {
  if (input.type !== 'keyDown') return undefined
  if (!mac && isAltGrCharacter(input)) return undefined
  for (const [id, keys] of effectiveKeymap(mac, shortcuts)) {
    for (const accel of keys) if (matches(input, accel)) return id
  }
  return undefined
}

const PAGE_OVERRIDEABLE_BY_CMD: Partial<Record<CommandId, readonly string[]>> = {
  find: ['Ctrl+F', 'Cmd+F'],
  findNext: ['Ctrl+G', 'Cmd+G', 'F3'],
  findPrev: ['Ctrl+Shift+G', 'Cmd+Shift+G', 'Shift+F3'],
  editUrl: ['Ctrl+K', 'Ctrl+E', 'F6'],
  muteTab: ['Ctrl+M'],
  print: ['Ctrl+P', 'Cmd+P'],
  openFile: ['Ctrl+O', 'Cmd+O'],
  viewSource: ['Ctrl+U', 'Cmd+Alt+U'],
  savePage: ['Ctrl+Alt+S', 'Cmd+Alt+S']
}

/** Shortcuts web apps commonly intercept via keydown preventDefault (Docs, Notion, Slack, VS Code Web, Figma, Meet). */
export function isPageOverrideableInput(cmd: CommandId, input: KeyInput): boolean {
  const keys = PAGE_OVERRIDEABLE_BY_CMD[cmd]
  return !!keys && keys.some((accel) => matches(input, accel))
}

const KEY_SYMBOLS: Record<string, string> = { Equal: '=', Minus: '-', Comma: ',', Left: '←', Right: '→', Up: '↑', Down: '↓', BracketLeft: '[', BracketRight: ']', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`' }
const MAC_SYMBOLS: Record<string, string> = { ...KEY_SYMBOLS, Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' }

export function accelLabel(accel: string, mac: boolean): string {
  const pretty = mac ? MAC_SYMBOLS : KEY_SYMBOLS
  return accel
    .split('+')
    .map((p) => pretty[p] ?? p.replace(/^Digit/, ''))
    .join(mac ? '' : '+')
}

export function bindingLabel(id: CommandId, mac: boolean, shortcuts: Shortcuts = {}): string {
  const accel = effectiveKeymap(mac, shortcuts).get(id)?.[0]
  return accel ? accelLabel(accel, mac) : ''
}
