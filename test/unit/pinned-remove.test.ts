import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Tabs } from '../../src/main/features/tabs.ts'
import type { Browser } from '../../src/main/browser.ts'
import type { ID, PersistedState, PinnedFolder, PinnedTab, Space, TabItem } from '../../src/shared/types.ts'

function pinnedTab(id: ID, url = `https://${id}.example/`): PinnedTab {
  return { kind: 'tab', id, url, savedUrl: url, title: `Title ${id}`, lastActive: 100 }
}

function todayTab(id: ID, url = `https://${id}.example/`): TabItem {
  return { id, url, title: `Today ${id}`, lastActive: 200 }
}

function folder(id: ID, name: string, children: PinnedTab[]): PinnedFolder {
  return { kind: 'folder', id, name, open: true, children }
}

function makeMockBrowser(space: Space, favorites: TabItem[] = []) {
  const state: PersistedState = {
    version: 1,
    profiles: [{ id: 'p1', name: 'Default', favorites }],
    spaces: [space],
    activeSpaceId: space.id,
    settings: {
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
      theme: 'system',
      syncHistory: false,
      syncSpaces: true,
      syncReminderHidden: false,
      agentControl: false,
      agentPort: 47821,
      startSurfaceHidden: false
    },
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }

  const calls = {
    dropLive: [] as ID[],
    clearSplitForTab: [] as ID[],
    activate: [] as ID[],
    relayout: 0,
    changed: 0
  }

  const live = new Map<ID, unknown>()

  const browser = {
    state,
    space,
    live,
    store: {
      space: (id: ID) => state.spaces.find((s) => s.id === id)
    },
    workPages: {
      clearSplitForTab: (id: ID) => {
        calls.clearSplitForTab.push(id)
        return undefined
      }
    },
    dropLive: (id: ID) => {
      calls.dropLive.push(id)
      live.delete(id)
    },
    activate: (id: ID) => {
      calls.activate.push(id)
      space.activeItemId = id
    },
    relayout: () => {
      calls.relayout += 1
    },
    changed: () => {
      calls.changed += 1
    }
  } as unknown as Browser

  return { state, calls, live, browser }
}

describe('Tabs.removePinned', () => {
  test('removes a root pinned tab, archives it, cleans up state, and calls relayout', () => {
    const p1 = pinnedTab('pin-1', 'https://root-one.example/')
    const p2 = pinnedTab('pin-2', 'https://root-two.example/')
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [p1, p2],
      today: [],
      splits: []
    }
    const { state, calls, live, browser } = makeMockBrowser(space)
    live.set('pin-1', {})
    const tabs = new Tabs(browser)
    tabs.mru = ['pin-1', 'pin-2']

    tabs.removePinned('pin-1')

    assert.deepEqual(
      space.pinned.map((n) => n.id),
      ['pin-2']
    )
    assert.equal(state.archive.length, 1)
    assert.equal(state.archive[0].url, 'https://root-one.example/')
    assert.equal(state.archive[0].spaceId, 's1')
    assert.deepEqual(calls.clearSplitForTab, ['pin-1'])
    assert.deepEqual(calls.dropLive, ['pin-1'])
    assert.deepEqual(tabs.mru, ['pin-2'])
    assert.equal(calls.relayout, 1)
    assert.deepEqual(calls.activate, [])
  })

  test('removes a nested pinned tab inside a folder while preserving the folder and siblings', () => {
    const childA = pinnedTab('child-a', 'https://a.example/')
    const childB = pinnedTab('child-b', 'https://b.example/')
    const f1 = folder('folder-1', 'Docs', [childA, childB])
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [f1],
      today: [],
      splits: []
    }
    const { state, calls, browser } = makeMockBrowser(space)
    const tabs = new Tabs(browser)

    tabs.removePinned('child-a')

    assert.equal(space.pinned.length, 1)
    assert.equal(space.pinned[0].kind, 'folder')
    assert.deepEqual(
      (space.pinned[0] as PinnedFolder).children.map((c) => c.id),
      ['child-b']
    )
    assert.equal(state.archive.length, 1)
    assert.equal(state.archive[0].url, 'https://a.example/')
    assert.equal(calls.relayout, 1)
  })

  test('activates next available tab if the removed pinned tab was active', () => {
    const p1 = pinnedTab('pin-1', 'https://active.example/')
    const t1 = todayTab('today-1', 'https://today.example/')
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [p1],
      today: [t1],
      splits: [],
      activeItemId: 'pin-1'
    }
    const { calls, live, browser } = makeMockBrowser(space)
    live.set('today-1', {})
    const tabs = new Tabs(browser)
    tabs.mru = ['pin-1', 'today-1']

    tabs.removePinned('pin-1')

    assert.equal(space.pinned.length, 0)
    assert.deepEqual(calls.activate, ['today-1'])
    assert.equal(space.activeItemId, 'today-1')
  })

  test('is a no-op for Today tabs, Favorites, folders, and nonexistent IDs', () => {
    const fav = todayTab('fav-1', 'https://fav.example/')
    const p1 = pinnedTab('pin-1')
    const f1 = folder('folder-1', 'Folder', [p1])
    const t1 = todayTab('today-1')
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [f1],
      today: [t1],
      splits: []
    }
    const { state, calls, browser } = makeMockBrowser(space, [fav])
    const tabs = new Tabs(browser)

    tabs.removePinned('today-1')
    tabs.removePinned('fav-1')
    tabs.removePinned('folder-1')
    tabs.removePinned('does-not-exist')

    assert.equal(space.today.length, 1)
    assert.equal(state.profiles[0].favorites.length, 1)
    assert.equal((space.pinned[0] as PinnedFolder).children.length, 1)
    assert.equal(state.archive.length, 0)
    assert.equal(calls.relayout, 0)
    assert.equal(calls.dropLive.length, 0)
    assert.equal(calls.activate.length, 0)
  })
})
