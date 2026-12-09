import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { activeVisibleTabIds, hasActiveTabInNodes } from '../../src/shared/tree.ts'
import type { PinnedFolder, PinnedTab, Space } from '../../src/shared/types.ts'

const root = join(import.meta.dirname, '..', '..')
const readSrc = (rel: string): string => readFileSync(join(root, 'src', rel), 'utf8')

function tab(id: string): PinnedTab {
  return { kind: 'tab', id, url: `https://${id}.example`, savedUrl: `https://${id}.example`, title: id, lastActive: 1 }
}

function folder(id: string, children: PinnedFolder['children'], open = false): PinnedFolder {
  return { kind: 'folder', id, name: id, open, children }
}

describe('Collapsed folder keeps active tab visible (Zen-style peek)', () => {
  test('activeVisibleTabIds returns active tab and active split panes only', () => {
    const empty: Pick<Space, 'activeItemId' | 'splits'> = { activeItemId: undefined, splits: [] }
    assert.deepEqual([...activeVisibleTabIds(empty)], [])

    const single: Pick<Space, 'activeItemId' | 'splits'> = {
      activeItemId: 't1',
      splits: [{ id: 's1', root: { dir: 'row', children: [{ itemId: 't2' }, { itemId: 't3' }], sizes: [0.5, 0.5] } }]
    }
    assert.deepEqual([...activeVisibleTabIds(single)], ['t1'])

    const inSplit: Pick<Space, 'activeItemId' | 'splits'> = {
      activeItemId: 't2',
      splits: [{ id: 's1', root: { dir: 'row', children: [{ itemId: 't2' }, { itemId: 't3' }], sizes: [0.5, 0.5] } }]
    }
    assert.deepEqual([...activeVisibleTabIds(inSplit)].sort(), ['t2', 't3'])
  })

  test('hasActiveTabInNodes detects direct and nested active tabs in collapsed folders', () => {
    const tree = [folder('outer', [tab('t1'), folder('inner', [tab('t2'), tab('t3')], false)], false), folder('other', [tab('t4')], false)]

    assert.equal(hasActiveTabInNodes(tree[0].children, new Set(['t2'])), true)
    assert.equal(hasActiveTabInNodes(tree[1].children, new Set(['t2'])), false)
    assert.equal(hasActiveTabInNodes(tree[0].children, new Set(['t4'])), false)
    assert.equal(hasActiveTabInNodes(tree[0].children, new Set()), false)
  })

  test('Sidebar FolderRow peeks active children with folderActive icon when collapsed', () => {
    const tree = readSrc('renderer/src/sidebar-tree.tsx')
    const icons = readSrc('renderer/src/icons.tsx')

    assert.match(icons, /\bfolderActive:\s*\(/)
    assert.match(tree, /const peeking = hasActive && \(!node\.open \|\| !!activeOnly\)/)
    assert.match(tree, /peeking \? 'folderActive' : 'folder'/)
    assert.match(tree, /className="children peeking"/)
    assert.match(tree, /<PinnedList nodes=\{node\.children\} ctx=\{ctx\} onDrop=\{onDrop\} folderId=\{node\.id\} activeOnly \/>/)
  })
})
