import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { WorkService } from '../../src/main/features/work.ts'
import { reorderSpaceCanvas, spaceCanvases } from '../../src/shared/tree.ts'
import type { PinnedCanvas, PinnedFolder, PinnedTab, Space } from '../../src/shared/types.ts'

const root = join(import.meta.dirname, '..', '..')
const readSrc = (rel: string): string => readFileSync(join(root, 'src', rel), 'utf8')

function makeTab(id: string, title = id): PinnedTab {
  return { kind: 'tab', id, url: `https://${id}.example`, savedUrl: `https://${id}.example`, title, lastActive: 1 }
}

function makeCanvas(id: string, name = id): PinnedCanvas {
  return { kind: 'canvas', id, name, lastActive: 1 }
}

describe('Unified Work & Interactive Board section wiring', () => {
  test('Sidebar unifies Interactive Boards and Agent Workspaces with distinct mode icons and 2-mode creator', () => {
    const sidebar = readSrc('renderer/src/Sidebar.tsx')
    const tree = readSrc('renderer/src/sidebar-tree.tsx')
    const icons = readSrc('renderer/src/icons.tsx')

    assert.match(sidebar, /className="work-section"/)
    assert.match(sidebar, /mode:\s*\{\s*kind:\s*'canvas-create'\s*\}/)
    assert.match(sidebar, /useCollapsibleSection\('yarc:sidebar:work-collapsed'/)
    assert.match(sidebar, /<Icon name="boardChat" size=\{16\} \/>/)
    assert.match(sidebar, /<Icon name="agentFlow" size=\{16\} \/>/)

    assert.match(tree, /if \('kind' in node && node\.kind === 'canvas'\) return null/)
    assert.match(tree, /dispatch\(\{ type: 'deleteCanvas', id: node\.id \}\)/)
    assert.match(icons, /\bboardChat:\s*\(/)
    assert.match(icons, /\bagentFlow:\s*\(/)
  })

  test('TopToolbar, CommandBar, Menus, StartSurface, and Keymap distinguish Canvas vs Work', () => {
    const toolbar = readSrc('renderer/src/TopToolbar.tsx')
    const commandBar = readSrc('renderer/src/panels/CommandBar.tsx')
    const menus = readSrc('main/features/menus.ts')
    const startSurface = readSrc('renderer/src/StartSurface.tsx')
    const keymap = readSrc('shared/keymap.ts')

    assert.match(toolbar, /!urlParts && activeWork \? 'work' : !urlParts && activeCanvas \? 'canvas'/)
    assert.match(toolbar, /Canvas: \$\{activeCanvas\.name\}/)
    assert.match(toolbar, /Split Work Canvas with recent tab/)

    assert.match(commandBar, /work:\s*'work'/)
    assert.match(commandBar, /Open Work Canvas/)

    assert.match(menus, /Send Selection to Work Canvas/)
    assert.match(menus, /Send Page to Work Canvas/)
    assert.match(menus, /Send Link to Work Canvas/)
    assert.match(menus, /label:\s*'New Canvas Board'/)
    assert.match(menus, /label:\s*'New Work Canvas'/)

    assert.match(startSurface, /New Work Canvas/)
    assert.match(startSurface, /New Canvas/)
    assert.match(keymap, /id:\s*'newCanvas'[\s\S]*?Mod\+Alt\+Shift\+C/)
    assert.match(keymap, /id:\s*'newWorkCanvas'[\s\S]*?Mod\+Alt\+Shift\+W/)
  })
})

describe('reorderSpaceCanvas & Tabs canvas isolation', () => {
  test('reorders canvases inside canvas section and extracts legacy folder canvases', () => {
    const folder: PinnedFolder = {
      kind: 'folder',
      id: 'f1',
      name: 'Legacy',
      open: true,
      children: [makeTab('t2'), makeCanvas('c2', 'Legacy Canvas')]
    }
    const space: Space = {
      id: 's1',
      name: 'Main',
      color: '#111111',
      profileId: 'p1',
      pinned: [makeTab('t1'), makeCanvas('c1', 'First'), folder, makeCanvas('c3', 'Third')],
      today: [],
      splits: []
    }

    // Move c3 before c1
    assert.equal(reorderSpaceCanvas(space, 'c3', 0), true)
    assert.deepEqual(
      spaceCanvases(space).map((c) => c.id),
      ['c3', 'c1', 'c2']
    )

    // Move legacy folder canvas c2 to index 1 -> extracted to root space.pinned
    assert.equal(reorderSpaceCanvas(space, 'c2', 1), true)
    assert.deepEqual(
      spaceCanvases(space).map((c) => c.id),
      ['c3', 'c2', 'c1']
    )
    assert.equal(folder.children.some((node) => node.kind === 'canvas'), false)
    assert.equal(reorderSpaceCanvas(space, 't1', 0), false)
  })

  test('Tabs.ts enforces canvas-only section drops and delegates work canvas space moves', () => {
    const tabsSrc = readSrc('main/features/tabs.ts')
    assert.match(tabsSrc, /if \(isCanvas\) \{\s*if \(to\.section !== 'canvas'\) return/)
    assert.match(tabsSrc, /if \(to\.section === 'canvas'\) return/)
    assert.match(tabsSrc, /if \(workMeta\) return this\.browser\.workPages\.moveToSpace\(id, spaceId\)/)
  })
})

describe('WorkService moveCanvas & duplicateCanvas', () => {
  test('moves a Work Canvas within the same profile and across profiles preserving nodes, edges, and T3 binding', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-work-move-'))
    const service = new WorkService((profileId) => join(dir, profileId))
    try {
      const created = service.createCanvas('p1', 's1', 'Roadmap')
      const n1 = service.upsertNode('p1', created.id, {
        kind: 'card',
        title: 'Card 1',
        data: { kind: 'card', summary: 'Summary 1', fields: [] }
      })
      const n2 = service.upsertNode('p1', created.id, {
        kind: 'live_page',
        title: 'Docs',
        data: { kind: 'live_page', url: 'https://example.com', caption: 'Docs' }
      })
      service.connectNodes('p1', created.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: 'ref' })
      service.setT3Binding('p1', created.id, { projectId: 'proj-1', model: 'gemini-4-neon' })

      // Same profile move s1 -> s2
      const sameProfileMoved = service.moveCanvas('p1', 'p1', created.id, 's2')
      assert.equal(sameProfileMoved?.spaceId, 's2')
      assert.equal(service.listCanvases('p1', 's1').length, 0)
      assert.equal(service.listCanvases('p1', 's2').length, 1)

      // Cross-profile move p1/s2 -> p2/s3
      const crossMoved = service.moveCanvas('p1', 'p2', created.id, 's3')
      assert.equal(crossMoved?.spaceId, 's3')
      assert.equal(crossMoved?.profileId, 'p2')
      assert.equal(service.listCanvases('p1', 's2').length, 0)

      const movedSnap = service.getCanvas('p2', created.id)
      assert.ok(movedSnap)
      assert.equal(movedSnap.nodes.length, 2)
      assert.equal(movedSnap.edges.length, 1)
      assert.equal(service.getT3Binding('p2', created.id)?.projectId, 'proj-1')
    } finally {
      service.closeAll()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('duplicates a Work Canvas with fresh node/edge IDs and clears T3 binding', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-work-dup-'))
    const service = new WorkService((profileId) => join(dir, profileId))
    try {
      const orig = service.createCanvas('p1', 's1', 'Research')
      const n1 = service.upsertNode('p1', orig.id, {
        kind: 'card',
        title: 'A',
        data: { kind: 'card', summary: 'Alpha', fields: [] }
      })
      const n2 = service.upsertNode('p1', orig.id, {
        kind: 'card',
        title: 'B',
        data: { kind: 'card', summary: 'Beta', fields: [] }
      })
      service.connectNodes('p1', orig.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: 'links' })
      service.setT3Binding('p1', orig.id, { projectId: 'proj-1', threadId: 't-1' })

      const copy = service.duplicateCanvas('p1', orig.id)
      assert.ok(copy)
      assert.notEqual(copy.id, orig.id)
      assert.equal(copy.title, 'Research (Copy)')

      const copySnap = service.getCanvas('p1', copy.id)
      assert.ok(copySnap)
      assert.equal(copySnap.nodes.length, 2)
      assert.equal(copySnap.edges.length, 1)
      assert.ok(copySnap.nodes.every((n) => n.id !== n1.id && n.id !== n2.id))
      assert.ok(copySnap.nodes.some((n) => n.id === copySnap.edges[0].sourceNodeId))
      assert.ok(copySnap.nodes.some((n) => n.id === copySnap.edges[0].targetNodeId))
      assert.equal(service.getT3Binding('p1', copy.id), null)
    } finally {
      service.closeAll()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
