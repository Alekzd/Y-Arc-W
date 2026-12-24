import type { Shortcuts } from './keymap'
import type { LinkRoute } from './link-routes'
import type { SitePermissionRow } from './permissions'
import type { Side } from './split'
import type { ImportSummary, OnboardingScreen } from './onboarding'
import type { TourProgress } from './tour'
import type { HistorySyncStatus, SyncLocation } from './sync'
import type { BendEditorTab, BendsPanel } from './bend-views'
import type { BookmarkNode, BookmarkSection, ChromeStyle } from './bookmarks'
import type { ChromeGradientKind, ResolvedChromeTheme, SeaPhase, SpaceChromeTheme } from './chrome-theme'
import type { ClusterActivitySnapshot } from './cli-presets'
import type { WorkCanvasMeta } from './work'

export type ID = string

/** What AI apps may do in a space; unset is nothing. `act`: also open, navigate, click and type, asking before anything that sends data (src/shared/agent.ts). */
export type AgentAccess = 'read' | 'act'

export interface TabItem {
  id: ID
  url: string
  title: string
  favicon?: string
  /** Home URL for favorites and pinned tabs; unset for Today tabs. */
  savedUrl?: string
  savedTitle?: string
  /** Epoch ms; drives auto-archive and MRU. */
  lastActive: number
}

export interface PinnedTab extends TabItem {
  kind: 'tab'
}

export interface PinnedFolder {
  kind: 'folder'
  id: ID
  name: string
  open: boolean
  children: PinnedNode[]
  /** Set on a live folder, whose children come from it (src/main/features/live-folders.ts). */
  live?: LiveSource
  /** Why the last refresh failed; cleared by the next one that works. */
  liveError?: string
}

/** `query` uses GitHub's own search syntax, e.g. `is:pr is:open author:@me`. */
export type LiveSource = { kind: 'github'; query: string } | { kind: 'feed'; url: string }

/** Its contents are files in its profile's folder (src/main/features/canvas-store.ts), not in state.json. */
export interface PinnedCanvas {
  kind: 'canvas'
  /** Also the name of its folder under Profiles/<profile>/Canvases/. */
  id: ID
  name: string
  lastActive: number
  /** The What's New board until the user keeps it: closing it deletes it. */
  temporary?: boolean
}

export type PinnedNode = PinnedTab | PinnedFolder | PinnedCanvas

export interface Profile {
  id: ID
  name: string
  favorites: TabItem[]
  pinnedExtensions?: string[]
  /** Random ID naming this profile's history in the sync folder, the same on every device that syncs it. */
  syncKey?: string
  /** Whether this profile's history syncs while sync is on; unset means it does. */
  syncHistory?: boolean
  /** Horizontal bookmark bar items for this profile. */
  bookmarks?: BookmarkNode[]
  /** Secondary "Other Bookmarks" folder items shown at the right edge of the bookmark bar. */
  otherBookmarks?: BookmarkNode[]
  /** Per-profile auto-archive override in hours; undefined inherits global setting, 0 = never. */
  archiveAfterHours?: number
  /** Per-origin saved page zoom factor (omitted when 1.0). */
  siteZoom?: Record<string, number>
}

export interface CustomSiteSearch {
  keyword: string
  name: string
  urlTemplate: string
}

export interface ThemePackSummary {
  id: string
  version: string
  name: string
  defaultMods?: string[]
  preview?: { kind: ChromeGradientKind; angle: number; stops: string[] }
}

export interface SplitPane {
  itemId: ID
}

export interface SplitGroup {
  dir: 'row' | 'column'
  children: SplitNode[]
  /** One per child, summing to 1. */
  sizes: number[]
}

export type SplitNode = SplitPane | SplitGroup

/** 2-4 tabs shown together. */
export interface Split {
  id: ID
  root: SplitGroup
}

export interface Space {
  id: ID
  name: string
  emoji?: string
  color: string
  /** Where the sidebar's gradient ends; unset is `color` alone. */
  color2?: string
  /** Sidebar text appearance over the theme color; unset follows the system. */
  appearance?: 'light' | 'dark'
  /** Unset is the colour; the Sea draws its own light look. */
  background?: 'sea'
  /** Multi-stop gradient, grain, glass, and backdrop overrides; unset uses legacy `color`/`color2`. */
  chromeTheme?: SpaceChromeTheme
  /** Time-of-day phase when `background === 'sea'`; unset defaults to `'sunrise'`. */
  seaPhase?: SeaPhase
  profileId: ID
  pinned: PinnedNode[]
  /** Newest first. */
  today: TabItem[]
  splits: Split[]
  activeItemId?: ID
  /** What AI apps may do here over MCP (src/main/features/agent.ts); unset is nothing. Not synced: it is this computer's choice. */
  agentAccess?: AgentAccess
}

export interface ArchivedTab {
  id: ID
  url: string
  title: string
  favicon?: string
  spaceId: ID
  archivedAt: number
}

export type SearchEngine = 'google' | 'duckduckgo' | 'bing' | 'kagi' | 'brave'

export const SIDEBAR_WIDTH = { min: 200, max: 480 }

export type SettingsSection = 'general' | 'traffic' | 'profiles' | 'sync' | 'sites' | 'import' | 'extensions' | 'shortcuts' | 'agents' | 'about'

export interface Settings {
  sidebarVisible: boolean
  sidebarWidth: number
  devtoolsWidth: number
  sidebarRight: boolean
  /** 0 = never. */
  archiveAfterHours: number
  searchEngine: SearchEngine
  littleArcForExternalLinks: boolean
  /** Checked before `littleArcForExternalLinks`; the first match wins. */
  linkRoutes: LinkRoute[]
  /** 0 = never. */
  littleCloseAfterHours: number
  /** Empty = profile of the active space. */
  littleArcProfileId: ID | ''
  /** Links from pinned tabs and favorites to other sites open in Peek instead of replacing the page. */
  peekPinnedLinks: boolean
  theme: 'system' | 'light' | 'dark'
  adblock: boolean
  adblockAllowlist: string[]
  autoUpdate: boolean
  floatVideos: boolean
  shortcuts: Shortcuts
  /** History sync through `syncLocation` (see src/main/sync). */
  syncHistory: boolean
  syncLocation?: SyncLocation
  /** While sync is on, spaces, pinned tabs, favorites and some settings sync too (src/main/sync/sidebar.ts). */
  syncSpaces: boolean
  /** Settings → Sync no longer says how to add the other computer. */
  syncReminderHidden: boolean
  /** AI apps can reach YARC's MCP server on 127.0.0.1:`agentPort` (src/main/features/agent.ts). */
  agentControl: boolean
  agentPort: number
  /** A window without a tab shows only the search field, not the good parts and links. */
  startSurfaceHidden: boolean
  /** Unified horizontal top toolbar above the web viewport (navigation, URL pill, zoom, bookmarks star, extensions). */
  topToolbar?: boolean
  /** Horizontal bookmark bar directly below the top toolbar. */
  bookmarkBar?: boolean
  /** Compact mode hide target when chrome is collapsed: sidebar, top toolbar, or both. */
  compactModePolicy?: CompactModePolicy
  /** Enabled built-in Chrome micro-mod IDs (compact-sidebar, superpins-grid, ghost-tabs, floating-findbar). */
  enabledChromeMods?: string[]
  /** Opt-in site hostnames/patterns receiving Space-tinted Ambient Web CSS before user Bends. */
  ambientWebSites?: string[]
  /** User-defined Command Bar site search shortcuts (keyword + http(s) URL template with %s). */
  customSiteSearches?: CustomSiteSearch[]
  /** Apply Traffic Control link routes when opening/promoting Peek links. */
  routePeekLinks?: boolean
  /** Window frame theme surface: neutral dark charcoal or space-tinted gradient. */
  chromeStyle?: ChromeStyle
}

export type CompactModePolicy = 'sidebar' | 'top' | 'both'

export interface PersistedState {
  version: 1
  profiles: Profile[]
  spaces: Space[]
  /** The current window's space. `Space.activeItemId`, `Space.splits` and `Settings.sidebarVisible` are also the current window's. */
  activeSpaceId: ID
  settings: Settings
  archive: ArchivedTab[]
  littleArc: LittleArcMemory
  /** So the next newer version shows What's New. */
  lastSeenVersion?: string
  seenSpotlights?: string[]
  /** Get-started suggestions the empty command bar no longer shows, because they were used. */
  getStartedUsed?: string[]
  /** The newest version whose changes the What's New board showed, or its pill was hidden for. */
  whatsNewSeenVersion?: string
  waitingUpdate?: WaitingUpdate
  /** The last focused one last. */
  windows: WindowView[]
}

/** The canvas made for a big feature (docs/whats-new-canvas.md), as the What's New pill lists it. */
export interface FeatureBoard {
  spotlight: string
  title: string
}

/** Survives a restart that didn't install the update; stale once a version other than `from` runs. */
export interface WaitingUpdate {
  from: string
  /** When this version first had an update ready, in ms since the epoch. */
  since: number
  /** When the relaunch card last opened by itself. */
  askedAt?: number
}

/** What one main window shows; the sidebar's contents are shared by all windows. */
export interface WindowView {
  id: ID
  activeSpaceId: ID
  /** Space id → tab id. */
  selected: Record<ID, ID>
  splits: Record<ID, Split[]>
  sidebarVisible: boolean
  /** Normal (un-maximized) bounds. */
  bounds?: Rect
  maximized?: boolean
}

/** A browser profile found on this computer that the tour can import. `name` is empty when it's the browser's only profile. */
export interface ImportChoice {
  id: string
  browser: string
  name: string
  detail: string
  ticked: boolean
}

export interface ReleaseNotes {
  version: string
  changes: string[]
  /** GitHub logins of the outside contributors whose PRs this version has. */
  thanks: string[]
}

export interface LittleArcMemory {
  /** Absent = a size that suits the screen. */
  size?: { width: number; height: number }
  profileByHost: Record<string, ID>
}

export interface LiveInfo {
  wcId: number
  url: string
  title: string
  favicon?: string
  loading: boolean
  audible: boolean
  muted: boolean
  /** May be silent; false once paused or ended. */
  playing: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  /** Ads/trackers blocked on the current page. */
  blocked: number
  /** Globally enabled and the site isn't allowlisted. */
  shielded: boolean
  /** The color along the top of the page, for its bar in a split view. */
  barColor?: string
  bends: number
  bendsAttention: boolean
  /** An AI app read or acted on this tab in the last 30 seconds. */
  agent?: boolean
}

export interface DownloadItemInfo {
  id: ID
  filename: string
  path: string
  url: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  active?: boolean
  paused?: boolean
  canResume?: boolean
  error?: string
  missing?: boolean
  received: number
  total: number
  startedAt: number
}

export interface ExtensionInfo {
  id: string
  name: string
  icon?: string
  optionsUrl?: string
  requestsUserScripts?: boolean
  userScriptsAllowed?: boolean
}

export interface AppState extends PersistedState {
  live: Record<ID, LiveInfo>
  downloads: DownloadItemInfo[]
  extensions: Record<ID, ExtensionInfo[]>
  incognito: boolean
  platform: NodeJS.Platform
  maximized: boolean
  fullscreen: boolean
  /** True while the collapsed sidebar is temporarily shown over the page. */
  sidebarReveal: boolean
  /** While set, the page area shows split drop zones. */
  tabDrag?: ID
  /** The command bar is open to make a new tab, so the sidebar highlights "New Tab". */
  newTabOpen: boolean
  /** The window is in front and its start surface shows, so the sea's waves move. */
  seaMoving: boolean
  peek?: LiveInfo
  /** `elsewhere`: live in another window, shown here as a still. `bar`: a split pane's bar above the page. */
  layout: { content: Rect; views: { id: ID; rect: Rect; bar?: Rect; elsewhere?: boolean }[]; splitId?: ID; devtools?: { id: ID; bar: Rect; rect: Rect }[] }
  update: UpdateStatus
  /** While changes wait that the user hasn't looked at: the sidebar's What's New pill. Nothing opens by itself. */
  whatsNew?: { boards: FeatureBoard[] }
  sitePermissions: Record<ID, SitePermissionRow[]>
  /** Only while the shield's popover is open: what was blocked on its tab's page, most first. */
  blockedHosts: { host: string; count: number }[]
  /** The blocker every window shares; an incognito window's settings are a copy. */
  adblockOn: boolean
  /** Only on the tour's and the welcome's import step; undefined while still looking. */
  importChoices?: ImportChoice[]
  /** Only while the welcome shows: what its import brought, and which app opens links. */
  lastImport?: ImportSummary
  defaultBrowser?: DefaultBrowserState
  /** `waiting`: hidden under the welcome. `arriving`: just after it, sliding in once. */
  sidebarEntrance?: 'waiting' | 'arriving'
  /** While the practice tour runs. */
  tour?: TourProgress
  /** Tabs playing out of sight. `cards`: oldest first. `videos`: cards whose video can float again. */
  media: { cards: ID[]; floating?: ID; videos: ID[] }
  historySync: HistorySyncStatus
  bends?: BendsPanel
  /** AI apps that called a tool in the last minute. */
  agentClients: string[]
  /** The user paused AI apps: their next call waits. */
  agentPaused: boolean
  agentBarVisible: boolean
  /** True while the top toolbar is temporarily revealed over content in Compact Mode. */
  topToolbarRevealed?: boolean
  /** Only while Settings is open. */
  agentConnect?: AgentConnect
  /** Work Canvases belonging to the active space (backed by work.sqlite). */
  workCanvases?: WorkCanvasMeta[]
  /** Work Canvas IDs that currently have an active CLI run. */
  runningWorkCanvasIds?: ID[]
  /** Live cluster-bus and CLI-runner AGY presence snapshot. */
  clusterActivity?: ClusterActivitySnapshot
  /** Optional pre-resolved chrome theme for the active space. */
  resolvedChromeTheme?: ResolvedChromeTheme
  /** Installed Chrome Theme Packs available in this app data directory. */
  themePacks?: ThemePackSummary[]
}

/** The token stays in main: Copy Command puts it on the clipboard from there. */
export interface AgentConnect {
  listening: boolean
  error?: string
  address: string
}

/** 'available': Linux, or a Mac that can't replace its app, downloads it by hand. */
export type UpdateStatus =
  | { state: 'none' }
  | { state: 'downloading'; version: string }
  | { state: 'ready'; version: string; /** Every version since the running one, newest first. */ notes?: ReleaseNotes[] }
  | { state: 'available'; version: string }

export interface SplitAt {
  target: ID
  side: Side
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface ShareSource {
  id: string
  name: string
  screen: boolean
  /** A data: URL. */
  thumbnail: string
}

export interface CommandBarPlace {
  x: number
  y: number
  width: number
}

export type OverlayMode =
  | { kind: 'none' }
  | {
      kind: 'command'
      initial?: string
      editCurrent?: boolean
      target?: 'tab' | 'split' | 'current'
      splitAt?: SplitAt
      place?: CommandBarPlace
    }
  | { kind: 'find' }
  | { kind: 'share-picker'; id: string; site: string; sources: ShareSource[]; systemAudio: boolean }
  /** A short message over the top of the page that doesn't take the keyboard. */
  | { kind: 'notice'; text: string }
  | { kind: 'settings'; section?: SettingsSection; extensionId?: string }
  | { kind: 'library'; tab?: 'archive' | 'history' | 'downloads' | 'spaces' | 'bends' }
  | { kind: 'bends'; anchor: Rect }
  | { kind: 'bend-editor'; bendId: ID; tab: BendEditorTab; picking?: boolean; repick?: string; height?: number }
  | { kind: 'bend-import' }
  | { kind: 'bend-review' }
  | { kind: 'space-editor'; spaceId?: ID }
  | { kind: 'theme-picker'; spaceId?: ID }
  | { kind: 'canvas-create' }
  /** No `folderId` = a new one. */
  | { kind: 'live-folder'; folderId?: ID }
  | { kind: 'sidebar' }
  /** `anchor`: the puzzle button, in window coordinates. */
  | { kind: 'extensions'; profileId: ID; anchor: Rect }
  /** `anchor`: the shield button, in window coordinates. */
  | { kind: 'adblock'; itemId: ID; anchor: Rect }
  /** `anchor`: a bookmark folder, overflow chevron, or Other Bookmarks button in window coordinates. */
  | { kind: 'bookmarks-popover'; profileId: ID; section: BookmarkSection | 'overflow'; folderId?: ID; overflowFrom?: number; anchor: Rect }
  /** Inline add/edit bookmark popover anchored to the bookmark bar or star button. */
  | { kind: 'bookmark-editor'; profileId: ID; bookmarkId?: ID; section: BookmarkSection; folderId?: ID; initialTitle?: string; initialUrl?: string; anchor: Rect }
  | { kind: 'switcher'; order: ID[]; index: number }
  /** The overlay draws the dimmed backdrop and Peek's buttons beside `card`. */
  | { kind: 'peek'; card: Rect }
  | { kind: 'split-drop' }
  | { kind: 'tour' }
  /** The welcome on a new profile, over the whole window. */
  | { kind: 'onboarding'; screen: OnboardingScreen }
  /** Spotlight cards first, then the releases since the user's last version, newest first. */
  | { kind: 'whats-new'; releases: ReleaseNotes[]; spotlights: string[]; /** The spotlights with a board to try the feature on (src/main/features/whats-new-boards.ts). */ boards: string[] }
  | { kind: 'update' }
  /** `page`: where the active page sits in the overlay, which covers the content area. */
  | { kind: 'capture'; page: Rect }
  /** `page`: in overlay pixels. `readable`: its space is shared with AI apps, so a click can point at an element. */
  | { kind: 'agent-note'; itemId: ID; page: Rect; readable: boolean }

export interface SearchResult {
  /** `pastSearch`: something searched for before, found in history; its `url` is the query. */
  kind: 'tab' | 'favorite' | 'pinned' | 'history' | 'pastSearch' | 'suggestion' | 'url' | 'command' | 'archive' | 'canvas' | 'work'
  id: string
  title: string
  subtitle?: string
  url?: string
  favicon?: string
  /** For tabs and canvases: the item to activate. For commands: the command id. */
  target?: string
  spaceId?: ID
  /** A heading the command bar shows above the first result of a group. */
  section?: string
}

/** `name`: the app that opens web links now, as the system calls it; empty when it doesn't say. */
export interface DefaultBrowserState {
  name: string
  isYarc: boolean
}
