import type { AgentNote } from './agent'
import type { BendOp } from './bend-views'
import type { Side, SplitPreset } from './split'
import type { CloudDrive } from './sync'
import type { TourStep } from './tour'
import type { BookmarkSection, ChromeStyle } from './bookmarks'
import type { SeaPhase, SpaceChromeTheme } from './chrome-theme'
import type { WindowDragPhase } from './sidebar-geometry'
import type { ID, LiveSource, OverlayMode, Rect, Settings, Space, SplitAt } from './types'

/** `index` is within the target list. */
export type DropTarget =
  | { section: 'favorites'; index: number }
  | { section: 'pinned'; folderId?: ID; index: number }
  | { section: 'canvas'; index: number }
  | { section: 'today'; index: number }

export type Action =
  | { type: 'activate'; id: ID }
  | { type: 'close'; id: ID }
  | { type: 'removePinned'; id: ID }
  | { type: 'open'; url: string; where?: 'tab' | 'current' | 'split' | 'background' | 'little'; splitAt?: SplitAt }
  | { type: 'reopenClosed' }
  | { type: 'togglePin'; id: ID }
  | { type: 'addFavorite'; id: ID }
  | { type: 'resetToSaved'; id: ID }
  | { type: 'duplicate'; id: ID }
  | { type: 'rename'; id: ID; title: string }
  | { type: 'move'; id: ID; to: DropTarget }
  | { type: 'moveToSpace'; id: ID; spaceId: ID }
  | { type: 'clearToday' }
  | { type: 'tidyToday' }
  | { type: 'undoTidyToday' }
  | { type: 'showStart' }
  | { type: 'unload'; id: ID }
  | { type: 'unloadFolder'; id: ID }
  | { type: 'mute'; id: ID }
  | { type: 'media'; id: ID; op: 'back' | 'toggle' | 'float' | 'dismiss' }
  /** Navigation acts on tab `id` (a split pane's bar), else the active tab. */
  | { type: 'back'; id?: ID }
  | { type: 'forward'; id?: ID }
  | { type: 'reload'; hard?: boolean; id?: ID }
  | { type: 'stop'; id?: ID }
  | { type: 'copyUrl'; markdown?: boolean; id?: ID }
  | { type: 'zoom'; delta: 1 | -1 | 0 }
  | { type: 'devtools'; id?: ID }
  | { type: 'devtoolsConsole'; id?: ID }
  | { type: 'devtoolsPopOut'; id?: ID }
  | { type: 'toggleFullscreen' }
  | { type: 'print'; id?: ID }
  | { type: 'savePage'; id?: ID }
  | { type: 'viewSource'; id?: ID }
  | { type: 'openFile' }
  | { type: 'newFolder'; name?: string; parentId?: ID }
  | { type: 'newTabInFolder'; folderId: ID }
  | { type: 'toggleFolder'; id: ID }
  | { type: 'renameFolder'; id: ID; name: string }
  /** A live folder goes with its tabs; any other folder leaves them in its place. */
  | { type: 'deleteFolder'; id: ID }
  /** No `id` = a new live folder at the top of Pinned. */
  | { type: 'saveLiveFolder'; id?: ID; name: string; source: LiveSource }
  | { type: 'refreshLiveFolder'; id: ID }
  | { type: 'switchSpace'; id: ID }
  | { type: 'switchSpaceRelative'; delta: 1 | -1 }
  | { type: 'createSpace'; name: string; emoji?: string; color: string; color2?: string; appearance?: Space['appearance']; background?: Space['background']; chromeTheme?: SpaceChromeTheme; seaPhase?: SeaPhase; chromeStyle?: ChromeStyle; profileId?: ID | 'new'; profileName?: string }
  /** `color2: ''` goes back to one color, `appearance: ''` to following YARC's own, `chromeTheme: null` resets custom theme, `seaPhase: ''` resets Sea phase. */
  | { type: 'updateSpace'; id: ID; name?: string; emoji?: string; color?: string; color2?: string; appearance?: Space['appearance'] | ''; background?: Space['background'] | ''; chromeTheme?: SpaceChromeTheme | null; seaPhase?: SeaPhase | ''; chromeStyle?: ChromeStyle; profileId?: ID; agentAccess?: Space['agentAccess'] | '' }
  /** Shown until the space editor closes; saved only by `updateSpace`/`createSpace`. No `spaceId` = the space being created. */
  | { type: 'previewSpaceColors'; spaceId?: ID; color: string; color2?: string; chromeTheme?: SpaceChromeTheme | null; seaPhase?: SeaPhase | ''; background?: Space['background'] | ''; appearance?: Space['appearance'] | ''; chromeStyle?: ChromeStyle }
  | { type: 'deleteSpace'; id: ID }
  | { type: 'reorderSpace'; id: ID; toIndex: number }
  | { type: 'renameProfile'; id: ID; name: string }
  | { type: 'setProfileArchive'; id: ID; hours?: number | null }
  /** `at`: next to a given pane instead of at the right of the split. */
  | { type: 'splitWith'; id: ID; at?: SplitAt }
  | { type: 'applySplitPreset'; itemIds: ID[]; preset: SplitPreset }
  | { type: 'splitSelected'; ids: ID[] }
  | { type: 'unsplit'; id?: ID }
  /** `path`: child indexes from the split's root to the group. */
  | { type: 'resizeSplit'; splitId: ID; path: number[]; sizes: number[] }
  | { type: 'placeInSplit'; id: ID; target: ID; side: Side }
  /** At window point x, y. */
  | { type: 'splitMenu'; id: ID; x: number; y: number }
  | { type: 'moveInSplit'; id: ID; delta: -1 | 1 }
  | { type: 'swapInSplit'; a: ID; b: ID }
  | { type: 'focusPage' }
  /** The command bar opens a tab on `side` of pane `id`. */
  | { type: 'addSplit'; id: ID; side: Side }
  | { type: 'separateFromSplit'; id: ID }
  | { type: 'flipSplit'; id: ID }
  /** Starts with an `id`, ends without one. */
  | { type: 'tabDrag'; id?: ID }
  | { type: 'toggleSidebar' }
  | { type: 'sidebarReveal'; show: boolean }
  | { type: 'sidebarPin' }
  | { type: 'sidebarUnpin' }
  | { type: 'overlay'; mode: OverlayMode; refocus?: boolean }
  /** After the welcome's waves sank. `tour`: Show Me Around. */
  | { type: 'finishOnboarding'; tour: boolean }
  | { type: 'endTour' }
  /** On the practice tab; `step`: the card to start on (See it → on the start surface). */
  | { type: 'startTour'; step?: TourStep }
  /** The tour card's Skip this one and Back. */
  | { type: 'moveTourCard'; to: 'next' | 'back' }
  | { type: 'settings'; patch: Partial<Settings> }
  /** While Settings records a shortcut, key presses reach it instead of running commands. */
  | { type: 'recordShortcut'; on: boolean }
  | { type: 'littleArc'; url?: string }
  | { type: 'peek'; op: 'close' | 'expand' | 'split' }
  | { type: 'openInChrome'; id?: ID }
  | { type: 'find'; query: string; forward?: boolean; findNext?: boolean; matchCase?: boolean; reset?: boolean }
  | { type: 'stopFind' }
  | { type: 'openDownloads' }
  | { type: 'downloadOpen'; id: ID; reveal?: boolean }
  | { type: 'downloadOp'; id: ID; op: 'pause' | 'resume' | 'cancel' }
  | { type: 'downloadRemove'; id: ID }
  | { type: 'downloadRetry'; id: ID }
  | { type: 'downloadsClear' }
  | { type: 'archiveRestore'; id: ID }
  | { type: 'archiveClear' }
  /** `keepOverlay`: from the welcome screen, which stays open for its other steps. */
  | { type: 'import'; source: 'arc' | 'zen' | 'chrome' | 'bookmarks'; path?: string; keepOverlay?: boolean }
  | { type: 'exportBookmarks' }
  | { type: 'exportEverything' }
  | { type: 'importChoices'; ids: string[] }
  | { type: 'command'; id: string; keepOverlay?: boolean }
  | { type: 'relaunchUpdate' }
  // history sync
  | { type: 'syncPickFolder' }
  | { type: 'syncICloud' }
  | { type: 'syncNearby' }
  | { type: 'syncCloud'; drive: CloudDrive }
  /** Sets up a WebDAV server, or signs in to it again when it refused the password. */
  | { type: 'syncServer'; url: string; username: string; password: string }
  /** Signs in to the cloud drive again after it signed YARC out. */
  | { type: 'syncSignIn' }
  /** `create`: start a new sync with this password, in place of the one already kept there, or when nearby sync found no computer to join. */
  | { type: 'syncConnect'; password: string; create?: boolean }
  | { type: 'syncChangePassword'; password: string }
  | { type: 'syncCancel' }
  | { type: 'syncProfile'; id: ID; on: boolean }
  /** This computer's space → the synced space it is; spaces left out are added as they are. */
  | { type: 'syncLinkSpaces'; links: Record<ID, ID> }
  | { type: 'syncNow' }
  /** What this computer is called in the other computers' history. */
  | { type: 'syncDeviceName'; name: string }
  | { type: 'syncOff' }
  | { type: 'itemMenu'; id: ID; selectedIds?: ID[] }
  | { type: 'folderMenu'; id: ID }
  | { type: 'spaceMenu'; id: ID }
  | { type: 'sidebarMenu' }
  | { type: 'topToolbarMenu' }
  /** In window coordinates. */
  | { type: 'appMenu'; x: number; y: number }
  | { type: 'extensionsStore' }
  | { type: 'removeExtension'; profileId: ID; id: string }
  | { type: 'extensionOptions'; profileId: ID; id: string }
  | { type: 'adblockToggleSite'; id?: ID }
  /** `anchor`: the shield, in the coordinates of the view that sent it. */
  | { type: 'adblockPopover'; anchor: Rect }
  | { type: 'adblockOff' }
  /** No `sourceId` = cancel. `systemAudio` is Windows only. */
  | { type: 'sharePick'; id: string; sourceId?: string; systemAudio?: boolean }
  /** `reset` forgets the answer so the site asks again. */
  | { type: 'sitePermission'; profileId: ID; origin: string; key: string; setting: 'allow' | 'block' | 'reset' }
  | { type: 'extensionPin'; profileId: ID; extensionId: string; pinned: boolean }
  | { type: 'extensionUserScripts'; profileId: ID; extensionId: string; allowed: boolean }
  /** `anchor`: the puzzle button, in the coordinates of the view that sent it. */
  | { type: 'extensionsPopover'; profileId: ID; anchor: Rect }
  | { type: 'createCanvas'; name?: string; initialPrompt?: string }
  | { type: 'renameCanvas'; id: ID; name: string }
  | { type: 'deleteCanvas'; id: ID }
  | { type: 'canvasMenu'; id: ID }
  | { type: 'hideWhatsNew' }
  | { type: 'agentNewToken' }
  | { type: 'agentCopyCommand' }
  | { type: 'agentNote'; itemId: ID; text: string; pick?: AgentNote['pick'] }
  /** The canvas made for a big feature (docs/whats-new-canvas.md). */
  | { type: 'openBoard'; spotlight: string }
  /** `rect` is in overlay page coordinates. */
  | { type: 'capture'; rect: Rect; to: CaptureTo; whole?: boolean }
  | ({ type: 'bend' } & BendOp)
  | { type: 'bookmarkAdd'; profileId: ID; title: string; url: string; favicon?: string; section?: BookmarkSection; folderId?: ID }
  | { type: 'bookmarkAddFolder'; profileId: ID; title: string; section?: BookmarkSection; folderId?: ID }
  | { type: 'bookmarkUpdate'; profileId: ID; id: ID; title?: string; url?: string }
  | { type: 'bookmarkDelete'; profileId: ID; id: ID }
  | { type: 'bookmarkMove'; profileId: ID; id: ID; toIndex: number; section?: BookmarkSection }
  | { type: 'bookmarkToggleCurrent' }
  | { type: 'bookmarkMenu'; profileId: ID; id: ID; section: BookmarkSection }
  | { type: 'bookmarkBarMenu'; profileId: ID }
  | { type: 'bookmarksPopover'; profileId: ID; section: BookmarkSection | 'overflow'; folderId?: ID; overflowFrom?: number; anchor: Rect }
  | { type: 'workCreate'; title?: string; spaceId?: ID; initialPrompt?: string }
  | { type: 'workOpen'; id: ID }
  | { type: 'workRename'; id: ID; title: string }
  | { type: 'workDuplicate'; id: ID }
  | { type: 'workDelete'; id: ID }
  | { type: 'workDeleteMany'; ids: ID[] }
  | { type: 'workMenu'; id: ID }
  | { type: 'workToggleSplit'; canvasId?: ID }
  | { type: 'workResizeSplit'; canvasId: ID; ratio: number }
  | { type: 'windowDrag'; phase: WindowDragPhase; clientX?: number; clientY?: number; right?: boolean }

export type CaptureTo = ID | 'new' | 'copy' | 'save'
