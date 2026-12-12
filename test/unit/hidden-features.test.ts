import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { Action } from '../../src/shared/actions.ts'
import { lookCss } from '../../src/shared/bends.ts'
import { BINDINGS, canRemap, commandForInput, effectiveKeymap, usedBy, type KeyInput } from '../../src/shared/keymap.ts'
import { validSettingsPatch } from '../../src/shared/settings.ts'
import {
  clampBoundsToWorkArea,
  computeUnmaximizedDragAnchor,
  computeWindowDragBounds,
  hitChromeContextMenuTarget,
  resolveSystemContextMenuClientPoint
} from '../../src/shared/sidebar-geometry.ts'
import { containsNode, findFolder } from '../../src/shared/tree.ts'
import type { PinnedFolder, Settings, Space } from '../../src/shared/types.ts'

const readSrc = (rel: string) => readFileSync(join(import.meta.dirname, '../../src', rel), 'utf8')

const press = (code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  type: 'keyDown',
  code,
  key: '',
  control: false,
  meta: false,
  alt: false,
  shift: false,
  ...mods
})

describe('openExtensionsManager command and keymap', () => {
  test('registers openExtensionsManager with Mod+Shift+A without conflicts', () => {
    const binding = BINDINGS.find((b) => b.id === 'openExtensionsManager')
    assert.ok(binding, 'openExtensionsManager binding exists')
    assert.deepEqual(binding.mac, ['Cmd+Shift+A'])
    assert.deepEqual(binding.other, ['Ctrl+Shift+A'])
    assert.equal(binding.palette, true)
    assert.equal(canRemap('openExtensionsManager'), true)

    assert.equal(usedBy('Cmd+Shift+A', 'openExtensionsManager', true), undefined)
    assert.equal(usedBy('Ctrl+Shift+A', 'openExtensionsManager', false), undefined)
    assert.equal(commandForInput(press('KeyA', { meta: true, shift: true }), true), 'openExtensionsManager')
    assert.equal(commandForInput(press('KeyA', { control: true, shift: true }), false), 'openExtensionsManager')
    assert.deepEqual(effectiveKeymap(true).get('openExtensionsManager'), ['Cmd+Shift+A'])
    assert.deepEqual(effectiveKeymap(false).get('openExtensionsManager'), ['Ctrl+Shift+A'])
  })

  test('wires openExtensionsManager in commands.ts to Settings Extensions section', () => {
    const commands = readSrc('main/features/commands.ts')
    assert.match(commands, /openExtensionsManager:\s*\{\s*type:\s*'overlay',\s*mode:\s*\{\s*kind:\s*'settings',\s*section:\s*'extensions'\s*\}\s*\}/)
    assert.match(commands, /extensions:\s*\{\s*type:\s*'extensionsStore'\s*\}/)
  })
})

describe('Pinned folder nesting, Live Folder guards, and menus', () => {
  test('newFolder action supports optional parentId and spaces.ts rejects live parents and guards cycles', () => {
    const actionWithParent: Action = { type: 'newFolder', name: 'Sub', parentId: 'folder-1' }
    assert.equal(actionWithParent.parentId, 'folder-1')

    const spaces = readSrc('main/features/spaces.ts')
    assert.match(spaces, /createFolder\(space: Space, name\?: string, parentId\?: ID\)/)
    assert.match(spaces, /findNormalFolder\(space\.pinned, parentId\)/)
    assert.match(spaces, /if \(node\.live\) continue/)
    assert.match(spaces, /containsNode\(parent, id\)/)

    const commands = readSrc('main/features/commands.ts')
    assert.match(commands, /case 'newFolder':\s*return void browser\.spaces\.createFolder\(space, action\.name, action\.parentId\)/)
  })

  test('tree helpers locate nested normal folders and detect containment', () => {
    const child: PinnedFolder = { kind: 'folder', id: 'f-child', name: 'Child', open: true, children: [] }
    const parent: PinnedFolder = { kind: 'folder', id: 'f-parent', name: 'Parent', open: true, children: [child] }
    const live: PinnedFolder = { kind: 'folder', id: 'f-live', name: 'PRs', open: true, children: [], live: { kind: 'github', query: 'is:pr' } }
    const space: Space = { id: 's1', name: 'Work', color: '#7c6cf2', profileId: 'p1', pinned: [parent, live], today: [], splits: [] }

    assert.equal(findFolder(space, 'f-child')?.name, 'Child')
    assert.equal(containsNode(parent, 'f-child'), true)
    assert.equal(containsNode(child, 'f-parent'), false)
  })

  test('menus.ts exposes folder creation, Move to Folder, tab actions, and blank-sidebar toggles', () => {
    const menus = readSrc('main/features/menus.ts')
    assert.match(menus, /label:\s*'New Subfolder'/)
    assert.match(menus, /label:\s*'New Folder'/)
    assert.match(menus, /label:\s*'New Live Folder…'/)
    assert.match(menus, /label:\s*'Move to Folder'/)
    assert.match(menus, /label:\s*'Root \(Pinned\)'/)
    assert.match(menus, /label:\s*'Open in Little Window'/)
    assert.match(menus, /label:\s*'Preview in Peek'/)
    assert.match(menus, /label:\s*'Add Split View'/)
    assert.match(menus, /label:\s*'Toggle Sidebar'/)
    assert.match(menus, /label:\s*'Toggle Top Toolbar'/)
  })

  test('menus.ts gates Open in Little Window behind WEB_LINK.test(url) and avoids dead containsNode tautology', () => {
    const menus = readSrc('main/features/menus.ts')
    assert.match(menus, /WEB_LINK\.test\(url\)\s*\?\s*\[[\s\S]*?label:\s*'Open in Little Window'[\s\S]*?label:\s*'Preview in Peek'/)
    assert.doesNotMatch(menus, /containsNode\(/)
  })
})

describe('Unloaded tab state, Bends, Sea, and quick-win discoverability', () => {
  test('sidebar-tree marks unloaded tabs as Unloaded without claiming Slept', () => {
    const tree = readSrc('renderer/src/sidebar-tree.tsx')
    const css = readSrc('renderer/src/sidebar-tree.css')
    assert.match(tree, /\(Unloaded\)/)
    assert.doesNotMatch(tree, /Slept/)
    assert.match(css, /\.row\.unloaded/)
    assert.match(css, /\.split-row \.half\.unloaded/)
  })

  test('Sidebar exposes Pinned actions, Edit Space, and View Archive', () => {
    const sidebar = readSrc('renderer/src/Sidebar.tsx')
    assert.match(sidebar, /\+ Folder/)
    assert.match(sidebar, /New Live Folder…/)
    assert.match(sidebar, /kind:\s*'canvas-create'/)
    assert.match(sidebar, /Edit Space…/)
    assert.match(sidebar, /View Archive/)
  })

  test('BendLook always renders Space colours switch and lookCss follows Space colours', () => {
    const bendLook = readSrc('renderer/src/panels/BendLook.tsx')
    assert.doesNotMatch(bendLook, /\{wash\.follow && <Switch/)
    assert.match(bendLook, /label="Use the Space’s colours"/)

    const css = lookCss(
      { wash: { main: '#000000', second: '#ffffff', amount: 0.5, flip: false, sparePhotos: true, follow: true } },
      { color: '#2f6b52', color2: '#d9a441', dark: false }
    )
    assert.match(css, /:root \{ filter:/)
  })

  test('BendsPopover and TopToolbar expose Zap, unified Bends, Site Permissions, and Capture', () => {
    const popover = readSrc('renderer/src/panels/BendsPopover.tsx')
    assert.match(popover, /Zap an element/)
    assert.match(popover, /op:\s*'zapSomething'/)

    const toolbar = readSrc('renderer/src/TopToolbar.tsx')
    assert.match(toolbar, /aria-label="Bends"/)
    assert.match(toolbar, /Bend this site/)
    assert.match(toolbar, /Permissions for this site/)
    assert.match(toolbar, /section:\s*'sites'/)
    assert.match(toolbar, /Capture…/)
    assert.match(toolbar, /id:\s*'capture'/)
  })

  test('Settings and SpaceEditor expose Start Page cards toggle, Theme Colors trigger, Traffic Control link, and Profiles Auto-archive label', () => {
    const current = { startSurfaceHidden: true, chromeStyle: 'charcoal' } as unknown as Settings
    assert.deepEqual(validSettingsPatch(current, { startSurfaceHidden: false }, true), { startSurfaceHidden: false })
    assert.deepEqual(validSettingsPatch(current, { startSurfaceHidden: 'yes' }, true), {})

    const settings = readSrc('renderer/src/panels/Settings.tsx')
    assert.match(settings, /Show Start Page cards/)
    assert.match(settings, /startSurfaceHidden/)
    assert.match(settings, /Theme Colors/)
    assert.match(settings, /Auto-archive/)
    assert.match(settings, /Import Arc Boosts…/)

    const editor = readSrc('renderer/src/panels/SpaceEditor.tsx')
    assert.doesNotMatch(editor, /Theme Colors/)
    assert.doesNotMatch(editor, /kind:\s*'theme-picker'/)

    const sidebar = readSrc('renderer/src/Sidebar.tsx')
    assert.match(sidebar, /data-testid="sidebar-theme-btn"/)
    assert.match(sidebar, /kind:\s*'theme-picker'/)
  })
})

describe('Blank-space context menu hit-testing, DPI resolution, and chrome wiring', () => {
  const contentBounds = { x: 200, y: 100, width: 1200, height: 800 }
  const rects = {
    sidebar: { x: 0, y: 40, width: 260, height: 760 },
    topToolbar: { x: 0, y: 0, width: 1200, height: 40 },
    bookmarkBar: { x: 260, y: 40, width: 932, height: 30 }
  }

  test('resolves physical points via screenToDipPoint on 150% DPI displays', () => {
    const client = resolveSystemContextMenuClientPoint({
      rawPoint: { x: 450, y: 750 },
      convertedDipPoint: { x: 300, y: 500 },
      cursorDipPoint: { x: 300, y: 500 },
      contentBounds
    })
    assert.deepEqual(client, { x: 100, y: 400 })
    assert.equal(hitChromeContextMenuTarget(rects, client), 'sidebar')
  })

  test('avoids double-scaling when Electron already passes DIP coordinates', () => {
    const client = resolveSystemContextMenuClientPoint({
      rawPoint: { x: 300, y: 500 },
      convertedDipPoint: { x: 200, y: 333 },
      cursorDipPoint: { x: 300, y: 500 },
      contentBounds
    })
    assert.deepEqual(client, { x: 100, y: 400 })
    assert.equal(hitChromeContextMenuTarget(rects, client), 'sidebar')
  })

  test('falls back to cursorDipPoint when multi-monitor conversion diverges inside content bounds', () => {
    const client = resolveSystemContextMenuClientPoint({
      rawPoint: { x: 1920, y: 900 },
      convertedDipPoint: { x: 1280, y: 600 },
      cursorDipPoint: { x: 500, y: 155 },
      contentBounds
    })
    assert.deepEqual(client, { x: 300, y: 55 })
    assert.equal(hitChromeContextMenuTarget(rects, client), 'bookmarkBar')
  })

  test('returns undefined for keyboard-triggered (-1, -1) system context menu', () => {
    const client = resolveSystemContextMenuClientPoint({
      rawPoint: { x: -1, y: -1 },
      convertedDipPoint: { x: -1, y: -1 },
      cursorDipPoint: { x: 300, y: 500 },
      contentBounds
    })
    assert.equal(client, undefined)
    assert.equal(hitChromeContextMenuTarget(rects, client), undefined)
  })

  test('hits topToolbar and returns undefined outside chrome regions', () => {
    assert.equal(hitChromeContextMenuTarget(rects, { x: 400, y: 20 }), 'topToolbar')
    assert.equal(hitChromeContextMenuTarget(rects, { x: 500, y: 300 }), undefined)
  })

  test('wires unified no-drag + useBlankWindowDrag across Sidebar, TopToolbar, BookmarkBar, and StartSurface with context menu, DnD, and deep black window background', () => {
    const sidebarCss = readSrc('renderer/src/sidebar.css')
    assert.match(sidebarCss, /\.sidebar\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/)
    assert.match(sidebarCss, /\.topbar\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/)
    assert.match(sidebarCss, /\.scroll::-webkit-scrollbar,\s*\.scroll::-webkit-scrollbar-thumb\s*\{\s*-webkit-app-region:\s*no-drag;/)

    const topChromeCss = readSrc('renderer/src/top-chrome.css')
    assert.match(topChromeCss, /\.top-toolbar\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/)
    assert.match(topChromeCss, /\.bookmark-bar\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/)

    const sidebarTreeCss = readSrc('renderer/src/sidebar-tree.css')
    assert.match(sidebarTreeCss, /\.today-drop-zone\.drop-into/)

    const blankDragHook = readSrc('renderer/src/useBlankWindowDrag.ts')
    assert.match(blankDragHook, /type:\s*'windowDrag'/)
    assert.match(blankDragHook, /window\.addEventListener\('pointermove'/)
    assert.match(blankDragHook, /window\.addEventListener\('pointerup'/)

    const sidebarTsx = readSrc('renderer/src/Sidebar.tsx')
    assert.match(sidebarTsx, /event\.preventDefault\(\)\s*dispatch\(\{\s*type:\s*'sidebarMenu'\s*\}\)/)
    assert.match(sidebarTsx, /useBlankWindowDrag\(/)
    assert.match(sidebarTsx, /today-drop-zone/)
    assert.match(sidebarTsx, /readDroppedTargets/)

    const topToolbarTsx = readSrc('renderer/src/TopToolbar.tsx')
    assert.match(topToolbarTsx, /useBlankWindowDrag\(/)
    assert.match(topToolbarTsx, /topToolbarMenu/)

    const bookmarkBarTsx = readSrc('renderer/src/BookmarkBar.tsx')
    assert.match(bookmarkBarTsx, /useBlankWindowDrag\(/)
    assert.match(bookmarkBarTsx, /bookmarkBarMenu/)

    const startSurface = readSrc('renderer/src/StartSurface.tsx')
    assert.match(startSurface, /useBlankWindowDrag\(/)
    assert.match(startSurface, /onContextMenu=/)
    assert.match(startSurface, /dispatch\(\{\s*type:\s*'sidebarMenu'\s*\}\)/)

    const menus = readSrc('main/features/menus.ts')
    assert.match(menus, /label:\s*'Toggle Sidebar',\s*type:\s*'checkbox',\s*checked:\s*!!settings\.sidebarVisible/)
    assert.match(menus, /label:\s*'Toggle Top Toolbar',\s*type:\s*'checkbox',\s*checked:\s*!!settings\.topToolbar/)

    const win = readSrc('main/core/window.ts')
    assert.match(win, /#09090b/)
    assert.doesNotMatch(win, /#1f1e24/)
    assert.match(win, /process\.platform === 'win32' \|\| process\.platform === 'linux'/)
    assert.match(win, /handleWindowDrag\(/)
    assert.match(win, /startNativeWindowsDrag\(/)
    assert.match(win, /WM_ENTERSIZEMOVE/)
    assert.match(win, /WM_EXITSIZEMOVE/)
    assert.match(win, /startWindowDragPolling\(/)
    assert.match(win, /isDraggingWindow\(/)

    const win32Drag = readSrc('main/core/win32-drag.ts')
    assert.match(win32Drag, /WM_SYSCOMMAND\s*=\s*0x0112/)
    assert.match(win32Drag, /SC_DRAGMOVE\s*=\s*0xf012/)
    assert.match(win32Drag, /ReleaseCapture\(\)/)
    assert.match(win32Drag, /PostMessageW\(/)
    assert.match(win32Drag, /GetAsyncKeyState/)
  })
})

describe('Blank-space window drag geometry helpers', () => {
  test('computeUnmaximizedDragAnchor computes clamped left/right and proportional Y offsets', () => {
    const leftAnchor = computeUnmaximizedDragAnchor({
      beforeBounds: { x: 0, y: 0, width: 1920, height: 1080 },
      restoredBounds: { x: 100, y: 100, width: 1200, height: 800 },
      clientX: 120,
      clientY: 420,
      right: false
    })
    assert.deepEqual(leftAnchor, { dx: 120, dy: 420 })

    const rightAnchor = computeUnmaximizedDragAnchor({
      beforeBounds: { x: 0, y: 0, width: 1920, height: 1080 },
      restoredBounds: { x: 100, y: 100, width: 1200, height: 800 },
      clientX: 1800,
      clientY: 960,
      right: true
    })
    // Right distance = max(16, 1920 - 1800) = 120 -> dx = 1200 - 120 = 1080
    // clientY (960) > restoredBounds.height - 24 (776) -> proportional: round(960 / 1080 * 800) = 711
    assert.deepEqual(rightAnchor, { dx: 1080, dy: 711 })

    const clamped = computeUnmaximizedDragAnchor({
      beforeBounds: { x: 0, y: 0, width: 1920, height: 1080 },
      restoredBounds: { x: 100, y: 100, width: 520, height: 360 },
      clientX: 4,
      clientY: 4,
      right: false
    })
    assert.deepEqual(clamped, { dx: 16, dy: 16 })
  })

  test('computeWindowDragBounds tracks 1:1 multi-step client delta when OS cursor is static and locks to OS cursor once moved', () => {
    const drag = {
      dx: 100,
      dy: 200,
      width: 1100,
      height: 750,
      startCursorX: 500,
      startCursorY: 500,
      osCursorActive: false,
      startBoundsX: 400,
      startBoundsY: 300,
      startClientX: 80,
      startClientY: 140
    }

    let state = { ...drag }
    for (let step = 1; step <= 5; step++) {
      const next = computeWindowDragBounds(state, { x: 500, y: 500 }, { x: 80 + step * 12, y: 140 + step * 8 })
      assert.equal(next.osCursorActive, false)
      assert.deepEqual(next.bounds, { x: 400 + step * 12, y: 300 + step * 8, width: 1100, height: 750 })
      state = { ...state, osCursorActive: next.osCursorActive }
    }

    const liveStep = computeWindowDragBounds(state, { x: 560, y: 540 }, { x: 999, y: 999 })
    assert.equal(liveStep.osCursorActive, true)
    assert.deepEqual(liveStep.bounds, { x: 460, y: 340, width: 1100, height: 750 })

    const returnToStart = computeWindowDragBounds({ ...state, osCursorActive: true }, { x: 500, y: 500 }, { x: 999, y: 999 })
    assert.equal(returnToStart.osCursorActive, true)
    assert.deepEqual(returnToStart.bounds, { x: 400, y: 300, width: 1100, height: 750 })
  })

  test('clampBoundsToWorkArea prevents off-screen teleport above or outside workArea', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    assert.deepEqual(clampBoundsToWorkArea({ x: -2000, y: -3318, width: 1440, height: 920 }, workArea), {
      x: -1376,
      y: 0,
      width: 1440,
      height: 920
    })
    assert.deepEqual(clampBoundsToWorkArea({ x: 5000, y: 2000, width: 1000, height: 700 }, workArea), {
      x: 1856,
      y: 976,
      width: 1000,
      height: 700
    })
  })
})
