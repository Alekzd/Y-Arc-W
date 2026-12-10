import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Tabs } from '../../src/main/features/tabs.ts'
import type { Browser } from '../../src/main/browser.ts'
import type { ID, PersistedState, PinnedFolder, PinnedTab, Space, TabItem } from '../../src/shared/types.ts'

function pinnedTab(id: ID, url = `https://${id}.example/`, savedUrl = url): PinnedTab {
  return { kind: 'tab', id, url, savedUrl, title: `Title ${id}`, lastActive: 100 }
}

function todayTab(id: ID, url = `https://${id}.example/`): TabItem {
  return { id, url, title: `Today ${id}`, lastActive: 200 }
}

function folder(id: ID, name: string, children: PinnedFolder['children'], open = false): PinnedFolder {
  return { kind: 'folder', id, name, open, children }
}

function makeMockBrowser(spaces: Space[], favorites: TabItem[] = []) {
  const state: PersistedState = {
    version: 1,
    profiles: [{ id: 'p1', name: 'Default', favorites }],
    spaces,
    activeSpaceId: spaces[0].id,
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
    activate: [] as ID[],
    toast: [] as string[],
    relayout: 0,
    changed: 0
  }

  const live = new Map<ID, { wc: { getURL: () => string } }>()

  const browser = {
    state,
    get space() {
      return state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0]
    },
    live,
    store: {
      space: (id: ID) => state.spaces.find((s) => s.id === id)
    },
    workPages: {
      clearSplitForTab: () => undefined
    },
    dropLive: (id: ID) => {
      calls.dropLive.push(id)
      live.delete(id)
    },
    activate: (id: ID) => {
      calls.activate.push(id)
      const owner = state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0]
      owner.activeItemId = id
    },
    relayout: () => {
      calls.relayout += 1
    },
    changed: () => {
      calls.changed += 1
    },
    toast: (text: string) => {
      calls.toast.push(text)
    },
    tourEvent: () => {}
  } as unknown as Browser

  return { state, calls, live, browser }
}

describe('Zen 1:1 Tabs behaviors', () => {
  test('unloadFolder recursively unloads all live tabs in nested folders, resets savedUrl, and activates next MRU tab', () => {
    const t1 = pinnedTab('t1', 'https://t1.example/subpage', 'https://t1.example/')
    const t2 = pinnedTab('t2', 'https://t2.example/deep', 'https://t2.example/')
    const t3 = pinnedTab('t3', 'https://t3.example/')
    const outside = todayTab('outside', 'https://outside.example/')
    const nested = folder('inner', 'Inner', [t2, t3], false)
    const rootFolder = folder('outer', 'Outer', [t1, nested], false)
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [rootFolder],
      today: [outside],
      splits: [],
      activeItemId: 't2'
    }
    const { calls, live, browser } = makeMockBrowser([space])
    live.set('t1', { wc: { getURL: () => t1.url } })
    live.set('t2', { wc: { getURL: () => t2.url } })
    live.set('outside', { wc: { getURL: () => outside.url } })

    const tabs = new Tabs(browser)
    tabs.mru = ['t2', 't1', 'outside']

    tabs.unloadFolder('outer')

    assert.deepEqual(calls.dropLive.sort(), ['t1', 't2'])
    assert.equal(live.has('t1'), false)
    assert.equal(live.has('t2'), false)
    assert.equal(live.has('outside'), true)
    assert.equal(t1.url, 'https://t1.example/')
    assert.equal(t2.url, 'https://t2.example/')
    assert.deepEqual(calls.activate, ['outside'])
    assert.equal(space.activeItemId, 'outside')
    assert.deepEqual(calls.toast, ['Unloaded 2 tabs'])
    assert.equal(calls.changed, 1)
  })

  test('unload activates split partner or next live tab instead of leaving view stale', () => {
    const t1 = todayTab('t1')
    const t2 = todayTab('t2')
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [],
      today: [t1, t2],
      splits: [{ id: 'sp1', root: { dir: 'row', children: [{ itemId: 't1' }, { itemId: 't2' }], sizes: [0.5, 0.5] } }],
      activeItemId: 't1'
    }
    const { calls, live, browser } = makeMockBrowser([space])
    live.set('t1', { wc: { getURL: () => t1.url } })
    live.set('t2', { wc: { getURL: () => t2.url } })
    const tabs = new Tabs(browser)
    tabs.mru = ['t1', 't2']

    tabs.unload('t1')

    assert.deepEqual(calls.dropLive, ['t1'])
    assert.equal(space.today.length, 2)
    assert.deepEqual(calls.activate, ['t2'])
    assert.equal(space.activeItemId, 't2')
  })

  test('newTabInFolder opens folder, inserts pinned tab, and activates it', () => {
    const f1 = folder('f1', 'Docs', [], false)
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [f1],
      today: [],
      splits: []
    }
    const { calls, browser } = makeMockBrowser([space])
    const tabs = new Tabs(browser)

    tabs.newTabInFolder('f1')

    assert.equal(f1.open, true)
    assert.equal(f1.children.length, 1)
    const created = f1.children[0]
    assert.equal(created.kind, 'tab')
    assert.deepEqual(calls.activate, [created.id])
  })

  test('togglePin captures live URL into savedUrl on pin and toasts on unpin', () => {
    const t1 = todayTab('t1', 'https://initial.example/')
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [],
      today: [t1],
      splits: [],
      activeItemId: 't1'
    }
    const { calls, live, browser } = makeMockBrowser([space])
    live.set('t1', { wc: { getURL: () => 'https://navigated.example/path' } })
    const tabs = new Tabs(browser)

    tabs.togglePin('t1')
    assert.equal(space.today.length, 0)
    assert.equal(space.pinned.length, 1)
    const pinned = space.pinned[0] as PinnedTab
    assert.equal(pinned.url, 'https://navigated.example/path')
    assert.equal(pinned.savedUrl, 'https://navigated.example/path')
    assert.equal(calls.toast.at(-1), 'Pinned tab')

    tabs.togglePin('t1')
    assert.equal(space.pinned.length, 0)
    assert.equal(space.today.length, 1)
    assert.equal(calls.toast.at(-1), 'Unpinned tab')
  })
})
