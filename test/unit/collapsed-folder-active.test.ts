import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { activeVisibleTabIds, folderPeekVisibleIds, hasActiveTabInNodes } from '../../src/shared/tree.ts'
import type { PinnedFolder, PinnedTab, Space } from '../../src/shared/types.ts'

const root = join(import.meta.dirname, '..', '..')
const readSrc = (rel: string): string => readFileSync(join(root, 'src', rel), 'utf8')

function tab(id: string): PinnedTab {
  return { kind: 'tab', id, url: `https://${id}.example`, savedUrl: `https://${id}.example`, title: id, lastActive: 1 }
}

function folder(id: string, children: PinnedFolder['children'], open = false): PinnedFolder {
  return { kind: 'folder', id, name: id, open, children }
}

describe('Collapsed folder keeps open and active tabs visible (Zen 1:1 peek)', () => {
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

  test('folderPeekVisibleIds keeps live non-active tabs peeking after switching away and hides them once unloaded', () => {
    const switchedAway: Pick<Space, 'activeItemId' | 'splits'> = { activeItemId: 'yt-essential', splits: [] }
    const withLoaded = folderPeekVisibleIds(switchedAway, { 'folder-tab': { url: 'https://sheet.example' } })
    assert.equal(withLoaded.has('yt-essential'), true)
    assert.equal(withLoaded.has('folder-tab'), true)

    const withSet = folderPeekVisibleIds(switchedAway, new Set(['folder-tab-a', 'folder-tab-b']))
    assert.equal(withSet.has('folder-tab-a'), true)
    assert.equal(withSet.has('folder-tab-b'), true)

    // Unloading removes the tab from live -> immediately hidden back inside collapsed folder
    const afterUnload = folderPeekVisibleIds(switchedAway, {})
    assert.equal(afterUnload.has('folder-tab'), false)
    assert.equal(afterUnload.has('yt-essential'), true)
  })

  test('hasActiveTabInNodes detects direct and nested live/active tabs in collapsed folders', () => {
    const tree = [folder('outer', [tab('t1'), folder('inner', [tab('t2'), tab('t3')], false)], false), folder('other', [tab('t4')], false)]

    const peekIds = folderPeekVisibleIds({ activeItemId: 'outside-tab', splits: [] }, { t2: { url: 'https://t2.example' } })
    assert.equal(hasActiveTabInNodes(tree[0].children, peekIds), true)
    assert.equal(hasActiveTabInNodes(tree[1].children, peekIds), false)
    assert.equal(hasActiveTabInNodes(tree[0].children, new Set(['t4'])), false)
    assert.equal(hasActiveTabInNodes(tree[0].children, new Set()), false)
  })

  test('Sidebar FolderRow peeks live and active children with 3-state folder icons when collapsed', () => {
    const tree = readSrc('renderer/src/sidebar-tree.tsx')
    const icons = readSrc('renderer/src/icons.tsx')

    assert.match(icons, /\bfolder:\s*</)
    assert.match(icons, /\bfolderOpen:\s*\(/)
    assert.match(icons, /\bfolderActive:\s*\(/)
    assert.match(tree, /\bfolderPeekVisibleIds\(ctx\.space, ctx\.state\.live\)/)
    assert.match(tree, /const peeking = hasLiveOrActive && \(!node\.open \|\| !!activeOnly\)/)
    assert.match(tree, /peeking \? 'folderActive' : node\.open \? 'folderOpen' : 'folder'/)
    assert.match(tree, /className="children peeking"/)
    assert.match(tree, /<PinnedList nodes=\{node\.children\} ctx=\{ctx\} onDrop=\{onDrop\} folderId=\{node\.id\} activeOnly \/>/)
  })
})
