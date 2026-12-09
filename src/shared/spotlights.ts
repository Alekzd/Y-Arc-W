// Keyed by id, not version: a spotlight ships in its feature's PR, before the version is known.
import type { CommandId } from './keymap'

export interface SpotlightAction {
  label: string
  command: CommandId
}

export interface Spotlight {
  /** Stable forever: profiles remember it as seen. Also names its picture. */
  id: string
  title: string
  text: string
  actions?: SpotlightAction[]
}

/** Newest first. */
export const SPOTLIGHTS: Spotlight[] = [
  {
    id: 'sea',
    title: 'The Sea, and a start page',
    text:
      'Give a space the Sea as its background: slow waves under a frosted sidebar. When no tab is open, a start page waits there ' +
      'with a search field and a few things worth knowing; hide those for good if you only want the search. New installs start on the Sea.',
    actions: [{ label: 'Edit Space', command: 'editSpace' }]
  },
  {
    id: 'ai-apps',
    title: 'Let AI apps use your tabs',
    text:
      'Claude Code, Cursor, Codex and other AI apps can now read and use the tabs of the spaces you choose, over MCP, on this computer only. ' +
      'They ask before going to a new site after reading, typing a password, or sending most forms. Pause one from the bar at the top, point at part of a page and tell it what to do there. Off until you turn it on.',
    actions: [{ label: 'Set Up AI Apps', command: 'agentSettings' }]
  },
  {
    id: 'bends',
    title: 'Bend any site your way',
    text:
      'A Bend changes one site and keeps it that way: hide the parts in your way with a click, wash the page in your own colours, ' +
      'pick its font and text size, or add your own styles. Start from the Bend button in the address field. ' +
      'Boosts you made in Arc come over from Settings, under Import & Export.',
    actions: [
      { label: 'Bend This Site', command: 'bendSite' },
      { label: 'All Bends', command: 'allBends' }
    ]
  },
  {
    id: 'spaces-sync',
    title: 'Your spaces follow you',
    text:
      'Spaces, their pinned tabs and folders, favorites and settings now sync between your computers, sealed with your sync password like your history. ' +
      'The first time, YARC asks which spaces on each computer are the same and puts them together. Today tabs and canvases stay on each computer.',
    actions: [{ label: 'Set Up Sync', command: 'historySync' }]
  },
  {
    id: 'history-sync',
    title: 'Your history syncs, and stays yours',
    text:
      'History now syncs between your computers, encrypted with a password only you know before it leaves this one. ' +
      'Keep the files in iCloud Drive, in a folder you already sync, or bring your own server: any WebDAV address works, ' +
      'such as Nextcloud or a NAS. There is no YARC account and no YARC server.',
    actions: [{ label: 'Set Up Sync', command: 'historySync' }]
  },
  {
    id: 'canvas-notes',
    title: 'Take notes on a canvas',
    text:
      'Press N on a canvas and click for a note: a card that wraps what you write. Start a line with - for a list, [ ] for a checkbox ' +
      'you can tick, or # for a heading. Drag the side of any text to set its width, and ⌘-click (Ctrl-click on Windows) a link to peek at it.',
    actions: [{ label: 'New Canvas', command: 'newCanvas' }]
  },
  {
    id: 'live-folders',
    title: 'Folders that fill themselves',
    text:
      'A live folder in your sidebar keeps up with your open pull requests, the ones waiting for your review, a repository’s, ' +
      'or any RSS or Atom feed. YARC asks GitHub with the space’s own login, so nothing passes through anyone else.',
    actions: [{ label: 'New Live Folder', command: 'newLiveFolder' }]
  },
  {
    id: 'traffic-control',
    title: 'Links from other apps land in the right space',
    text:
      'Tell Traffic Control which space a site belongs to: github.com to Work, a shared doc to your side project. ' +
      'Links you click in Slack, Mail or any other app then open as a tab right there, not wherever you happen to be.',
    actions: [{ label: 'Set Up Rules', command: 'trafficControl' }]
  },
  {
    id: 'nothing-collected',
    title: 'YARC collects nothing',
    text:
      'No telemetry, no usage counts, no account and no YARC server: the short-lived daily install count is gone again. ' +
      'YARC’s own requests are only update checks, ad-blocking lists, search suggestions and extension updates.'
  },
  {
    id: 'canvases',
    title: 'Collect bits of the web on a canvas',
    text:
      'Capture part of any page with ⌘⇧2 (Ctrl+Shift+2 on Windows) and send it to a canvas in your sidebar: a board for moodboards, ' +
      'research and plans. Add text, shapes, arrows and drawings, and open any capture’s page again from its card.',
    actions: [{ label: 'New Canvas', command: 'newCanvas' }]
  },
  {
    id: 'floating-player',
    title: 'Videos keep playing when you leave their tab',
    text:
      'Switch away from a playing video and it floats in a small player in front of all your apps. Drag it anywhere, resize it, ' +
      'or double-click it to go back to the tab. Music and other sound get a card at the bottom of the sidebar.',
    actions: [
      { label: 'Try It', command: 'floatingPlayerDemo' },
      { label: 'Settings', command: 'settings' }
    ]
  }
]

const RECENT_SPOTLIGHTS = 3

export function unseenSpotlights(catalogue: Spotlight[], seen: readonly string[] | undefined): string[] {
  return catalogue.filter((s) => !seen?.includes(s.id)).map((s) => s.id)
}

export function recentSpotlights(catalogue: Spotlight[], count = RECENT_SPOTLIGHTS): string[] {
  return catalogue.slice(0, count).map((s) => s.id)
}

export function spotlight(id: string, catalogue = SPOTLIGHTS): Spotlight | undefined {
  return catalogue.find((s) => s.id === id)
}
