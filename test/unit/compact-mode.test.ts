import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { BOOKMARK_BAR_HEIGHT, TOP_TOOLBAR_HEIGHT, topChromeHeight } from '../../src/shared/bookmarks.ts'
import {
  SIDEBAR_OVERLAY_SHADOW_PAD,
  TOP_TOOLBAR_REVEAL_SHADOW_PAD,
  compactOverlayBounds,
  isSidebarAutoHidden,
  isTopToolbarAutoHidden,
  normalizeCompactModePolicy
} from '../../src/shared/sidebar-geometry.ts'
import {
  applyCompactPolicy,
  applyView,
  captureView,
  isViewCompact,
  newView,
  setViewCompact,
  stateForView,
  viewFromState
} from '../../src/main/features/window-state.ts'
import type { CompactModePolicy, PersistedState, TabItem } from '../../src/shared/types.ts'

const tab = (id: string): TabItem => ({ id, url: `https://${id}.example`, title: id, lastActive: 0 })

function makeState(policy?: CompactModePolicy, topToolbar = true): PersistedState {
  return {
    version: 1,
    profiles: [{ id: 'p', name: 'Default', favorites: [] }],
    spaces: [
      { id: 'home', name: 'Home', color: '#fff', profileId: 'p', pinned: [], today: [tab('t1')], splits: [] },
      { id: 'work', name: 'Work', color: '#000', profileId: 'p', pinned: [], today: [tab('t2')], splits: [] }
    ],
    activeSpaceId: 'home',
    settings: {
      sidebarVisible: true,
      sidebarWidth: 260,
      sidebarRight: false,
      topToolbar,
      bookmarkBar: false,
      compactModePolicy: policy
    } as PersistedState['settings'],
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

describe('compact mode policy helpers', () => {
  test('defaults unset policy to sidebar', () => {
    assert.equal(normalizeCompactModePolicy(undefined), 'sidebar')
    assert.equal(normalizeCompactModePolicy('sidebar'), 'sidebar')
    assert.equal(normalizeCompactModePolicy('top'), 'top')
    assert.equal(normalizeCompactModePolicy('both'), 'both')
  })

  test('isSidebarAutoHidden and isTopToolbarAutoHidden decouple policy from reveal state', () => {
    const policies: CompactModePolicy[] = ['sidebar', 'top', 'both']
    for (const policy of policies) {
      assert.equal(isSidebarAutoHidden({ compactModePolicy: policy }, false), false)
      assert.equal(isTopToolbarAutoHidden({ topToolbar: true, compactModePolicy: policy }, false), false)
      assert.equal(isTopToolbarAutoHidden({ topToolbar: false, compactModePolicy: policy }, true), false)
    }

    assert.equal(isSidebarAutoHidden({ compactModePolicy: undefined }, true), true)
    assert.equal(isTopToolbarAutoHidden({ topToolbar: true, compactModePolicy: undefined }, true), false)

    assert.equal(isSidebarAutoHidden({ compactModePolicy: 'sidebar' }, true), true)
    assert.equal(isTopToolbarAutoHidden({ topToolbar: true, compactModePolicy: 'sidebar' }, true), false)

    assert.equal(isSidebarAutoHidden({ compactModePolicy: 'top' }, true), false)
    assert.equal(isTopToolbarAutoHidden({ topToolbar: true, compactModePolicy: 'top' }, true), true)

    assert.equal(isSidebarAutoHidden({ compactModePolicy: 'both' }, true), true)
    assert.equal(isTopToolbarAutoHidden({ topToolbar: true, compactModePolicy: 'both' }, true), true)
  })
})

describe('topChromeHeight across compact policies and reveal states', () => {
  test('preserves height when compact is off across all 3 policies', () => {
    for (const compactModePolicy of ['sidebar', 'top', 'both'] as const) {
      assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: false, compactModePolicy }, 0, false), TOP_TOOLBAR_HEIGHT)
      assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: false, compactModePolicy }, 40, false), TOP_TOOLBAR_HEIGHT)
      assert.equal(
        topChromeHeight({ topToolbar: true, bookmarkBar: true, compactModePolicy }, 0, false),
        TOP_TOOLBAR_HEIGHT + BOOKMARK_BAR_HEIGHT
      )
    }
  })

  test('keeps top toolbar height under sidebar policy when collapsed', () => {
    assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: false, compactModePolicy: 'sidebar' }, 0, true), TOP_TOOLBAR_HEIGHT)
    assert.equal(
      topChromeHeight({ topToolbar: true, bookmarkBar: true, compactModePolicy: 'sidebar' }, 40, true),
      TOP_TOOLBAR_HEIGHT + BOOKMARK_BAR_HEIGHT
    )
  })

  test('drops top toolbar height under top and both policies without changing when revealed', () => {
    for (const compactModePolicy of ['top', 'both'] as const) {
      const hiddenMac = topChromeHeight({ topToolbar: true, bookmarkBar: false, compactModePolicy }, 0, true)
      const hiddenWin = topChromeHeight({ topToolbar: true, bookmarkBar: false, compactModePolicy }, 40, true)
      // Same height whether hidden or floating-revealed (no WebContentsView reflow jitter).
      assert.equal(hiddenMac, 0)
      assert.equal(hiddenWin, 0)

      // Bookmark bar also auto-hides alongside the top toolbar under top/both compact policies.
      assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: true, compactModePolicy }, 0, true), 0)
      assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: true, compactModePolicy }, 40, true), 0)
    }
  })
})

describe('compactOverlayBounds for floating reveal overlays', () => {
  const size = { width: 1280, height: 800 }
  const pad = 8

  test('returns undefined when neither sidebar nor top toolbar is revealed', () => {
    assert.equal(
      compactOverlayBounds(
        size,
        { sidebarWidth: 260, sidebarRight: false, topToolbar: true, compactModePolicy: 'both' },
        { sidebarRevealed: false, topToolbarRevealed: false },
        TOP_TOOLBAR_HEIGHT,
        pad
      ),
      undefined
    )
  })

  test('positions floating top toolbar at top edge without covering page content', () => {
    const rect = compactOverlayBounds(
      size,
      { sidebarWidth: 260, sidebarRight: false, topToolbar: true, compactModePolicy: 'top' },
      { sidebarRevealed: false, topToolbarRevealed: true },
      TOP_TOOLBAR_HEIGHT,
      pad
    )
    assert.deepEqual(rect, { x: 0, y: 0, width: 1280, height: TOP_TOOLBAR_HEIGHT + TOP_TOOLBAR_REVEAL_SHADOW_PAD })
  })

  test('positions floating sidebar below docked top toolbar for sidebar policy and at y=0 for both policy', () => {
    const sidebarOnlyPolicyRect = compactOverlayBounds(
      size,
      { sidebarWidth: 260, sidebarRight: false, topToolbar: true, compactModePolicy: 'sidebar' },
      { sidebarRevealed: true, topToolbarRevealed: false },
      TOP_TOOLBAR_HEIGHT,
      SIDEBAR_OVERLAY_SHADOW_PAD
    )
    assert.deepEqual(sidebarOnlyPolicyRect, {
      x: 0,
      y: TOP_TOOLBAR_HEIGHT,
      width: 260 + SIDEBAR_OVERLAY_SHADOW_PAD,
      height: 800 - TOP_TOOLBAR_HEIGHT
    })

    const bookmarkOnlyDockedTop = topChromeHeight({ topToolbar: false, bookmarkBar: true, compactModePolicy: 'sidebar' }, 0, true)
    const bookmarkBarOnlyRect = compactOverlayBounds(
      size,
      { sidebarWidth: 260, sidebarRight: false, topToolbar: false, compactModePolicy: 'sidebar' },
      { sidebarRevealed: true, topToolbarRevealed: false },
      TOP_TOOLBAR_HEIGHT + BOOKMARK_BAR_HEIGHT,
      SIDEBAR_OVERLAY_SHADOW_PAD,
      bookmarkOnlyDockedTop
    )
    assert.deepEqual(bookmarkBarOnlyRect, {
      x: 0,
      y: bookmarkOnlyDockedTop,
      width: 260 + SIDEBAR_OVERLAY_SHADOW_PAD,
      height: 800 - bookmarkOnlyDockedTop
    })

    const bothPolicyRect = compactOverlayBounds(
      size,
      { sidebarWidth: 260, sidebarRight: true, topToolbar: true, compactModePolicy: 'both' },
      { sidebarRevealed: true, topToolbarRevealed: false },
      TOP_TOOLBAR_HEIGHT,
      SIDEBAR_OVERLAY_SHADOW_PAD
    )
    assert.deepEqual(bothPolicyRect, {
      x: 1280 - (260 + SIDEBAR_OVERLAY_SHADOW_PAD),
      y: 0,
      width: 260 + SIDEBAR_OVERLAY_SHADOW_PAD,
      height: 800
    })
  })

  test('expands overlay to full window when both bars are revealed or tab drag is active', () => {
    assert.deepEqual(
      compactOverlayBounds(
        size,
        { sidebarWidth: 260, sidebarRight: false, topToolbar: true, compactModePolicy: 'both' },
        { sidebarRevealed: true, topToolbarRevealed: true },
        TOP_TOOLBAR_HEIGHT,
        pad
      ),
      { x: 0, y: 0, width: 1280, height: 800 }
    )
    assert.deepEqual(
      compactOverlayBounds(
        size,
        { sidebarWidth: 260, sidebarRight: false, topToolbar: true, compactModePolicy: 'top' },
        { sidebarRevealed: false, topToolbarRevealed: true, tabDrag: true },
        TOP_TOOLBAR_HEIGHT,
        pad
      ),
      { x: 0, y: 0, width: 1280, height: 800 }
    )
  })
})

describe('window-state compact mode tracking across windows and policies', () => {
  test('applyCompactPolicy toggles sidebarVisible for sidebar/both and keeps sidebarVisible true for top', () => {
    const sidebarSettings = { sidebarVisible: true, compactModePolicy: 'sidebar' as const }
    applyCompactPolicy(sidebarSettings, true)
    assert.equal(sidebarSettings.sidebarVisible, false)
    applyCompactPolicy(sidebarSettings, false)
    assert.equal(sidebarSettings.sidebarVisible, true)

    const topSettings = { sidebarVisible: true, compactModePolicy: 'top' as const }
    applyCompactPolicy(topSettings, true)
    assert.equal(topSettings.sidebarVisible, true)

    const bothSettings = { sidebarVisible: true, compactModePolicy: 'both' as const }
    applyCompactPolicy(bothSettings, true)
    assert.equal(bothSettings.sidebarVisible, false)
  })

  test('tracks per-window compactActive independently when compactModePolicy is top', () => {
    const state = makeState('top', true)
    const first = viewFromState(state, 'w1')
    const second = newView('w2', 'work')

    applyView(state, second)
    setViewCompact(second, true)
    applyCompactPolicy(state.settings, true)
    captureView(state, second, true)

    assert.equal(state.settings.sidebarVisible, true)
    assert.equal(isViewCompact(second, state.settings), true)
    assert.equal(isViewCompact(first, state.settings), false)

    applyView(state, first)
    assert.equal(state.settings.sidebarVisible, true)
    assert.equal(isViewCompact(first, state.settings), false)

    const snapshotSecond = stateForView(state, second)
    assert.equal(snapshotSecond.settings.sidebarVisible, true)
    assert.equal(isTopToolbarAutoHidden(snapshotSecond.settings, isViewCompact(second, snapshotSecond.settings)), true)
    assert.equal(isTopToolbarAutoHidden(state.settings, isViewCompact(first, state.settings)), false)
  })
})
