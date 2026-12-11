import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { PageSwipe } from '../../src/main/features/page-swipe.ts'
import { Tabs } from '../../src/main/features/tabs.ts'
import type { Browser } from '../../src/main/browser.ts'
import { newSplitRoot, placePane, swapPanes } from '../../src/shared/split.ts'
import { visibleSpaceItems } from '../../src/shared/tree.ts'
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
      calls.changed += 1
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

  test('moveToSpace keeps replacement active in source space instead of switching to moved tab', () => {
    const t1 = todayTab('t1')
    const t2 = todayTab('t2')
    const s1: Space = { id: 's1', name: 'Source', color: '#336699', profileId: 'p1', pinned: [], today: [t1, t2], splits: [], activeItemId: 't1' }
    const s2: Space = { id: 's2', name: 'Target', color: '#663399', profileId: 'p1', pinned: [], today: [], splits: [] }
    const { calls, live, browser } = makeMockBrowser([s1, s2])
    live.set('t1', { wc: { getURL: () => t1.url } })
    live.set('t2', { wc: { getURL: () => t2.url } })
    const tabs = new Tabs(browser)
    tabs.mru = ['t1', 't2']

    tabs.moveToSpace('t1', 's2')

    assert.deepEqual(s1.today.map((t) => t.id), ['t2'])
    assert.deepEqual(s2.today.map((t) => t.id), ['t1'])
    assert.deepEqual(calls.activate, ['t2'])
    assert.equal(s1.activeItemId, 't2')
  })

  test('visibleSpaceItems excludes collapsed non-live tabs and includes split partners inside collapsed folders', () => {
    const t1 = pinnedTab('t1')
    const t2 = pinnedTab('t2')
    const t3 = pinnedTab('t3')
    const outside = todayTab('outside')
    const collapsed = folder('f1', 'Collapsed', [t1, t2, t3], false)
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#336699',
      profileId: 'p1',
      pinned: [collapsed],
      today: [outside],
      splits: [{ id: 'sp1', root: newSplitRoot('t1', 't2', 'right') }],
      activeItemId: 't1'
    }

    const { state } = makeMockBrowser([space])
    const visible = visibleSpaceItems(state, space, new Set(['t1'])).map((i) => i.id)
    assert.deepEqual(visible, ['t1', 't2', 'outside'])
  })

  test('swapPanes swaps leaf itemIds while preserving split direction and sizes', () => {
    const two = newSplitRoot('A', 'B', 'right')
    const swappedTwo = swapPanes(two, 'A', 'B')
    assert.deepEqual(swappedTwo, { dir: 'row', children: [{ itemId: 'B' }, { itemId: 'A' }], sizes: [0.5, 0.5] })

    const three = placePane(two, 'B', 'C', 'bottom')!
    const swappedThree = swapPanes(three, 'A', 'C')
    assert.ok(swappedThree)
    assert.equal(swappedThree.dir, 'row')
    assert.deepEqual(swappedThree.sizes, three.sizes)
    assert.deepEqual(swappedThree.children[0], { itemId: 'C' })
    const rightCol = swappedThree.children[1]
    assert.ok('children' in rightCol)
    assert.equal(rightCol.dir, 'column')
    assert.deepEqual(rightCol.children, [{ itemId: 'B' }, { itemId: 'A' }])
  })

  test('PageSwipe.hide finishes settle animation and restores bounds before invoking onDone, and boundsFor tracks layout updates', async () => {
    const events: string[] = []
    let bounds = { x: 260, y: 0, width: 1000, height: 800 }
    const sent: unknown[] = []
    const view = {
      getBounds: () => ({ ...bounds }),
      setBounds: (next: typeof bounds) => {
        bounds = { ...next }
        events.push(`bounds:${next.x}`)
      }
    }
    const wc = {} as never
    const swipe = new PageSwipe((page) =>
      page === wc
        ? {
            tab: { wc, view, destroyed: false } as never,
            window: {
              open: true,
              main: {
                isShown: () => true,
                ui: {
                  send: (_ch: string, payload: unknown) => {
                    sent.push(payload)
                    if (payload === null) events.push('overlay:clear')
                  }
                }
              }
            } as never,
            relayout: () => events.push('relayout')
          }
        : undefined
    )

    assert.equal(swipe.show(wc, 'back', 80, 1), true)
    assert.equal(bounds.x, 340)

    const adjusted = swipe.boundsFor(view as never, { x: 300, y: 0, width: 960, height: 800 })
    assert.equal(adjusted.x, 380)

    let doneAt = -1
    const animated = swipe.hide(wc, {
      durationMs: 30,
      onDone: () => {
        doneAt = events.length
        events.push('onDone')
      }
    })
    assert.equal(animated, true)
    assert.equal(doneAt, -1, 'onDone must wait until settle animation finishes')

    await new Promise((resolve) => setTimeout(resolve, 90))
    assert.ok(doneAt >= 0, 'onDone must fire once animation completes')
    assert.equal(bounds.x, 300, 'view must return to updated base x before onDone')
    assert.equal(sent.at(-1), null, 'swipe overlay must clear before onDone')
    assert.ok(events.indexOf('overlay:clear') < events.indexOf('onDone'))
    assert.ok(events.lastIndexOf('bounds:300') < events.indexOf('onDone'))
  })
})
