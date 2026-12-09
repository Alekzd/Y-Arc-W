import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BOOKMARK_BAR_HEIGHT,
  TOP_TOOLBAR_HEIGHT,
  findBookmark,
  hasBookmarkUrl,
  insertBookmark,
  moveBookmark,
  normalizeBookmarkUrl,
  removeBookmark,
  topChromeHeight,
  updateBookmark,
  type BookmarkFolder,
  type BookmarkLink,
  type BookmarkNode
} from '../../src/shared/bookmarks.ts'
import { validSettingsPatch } from '../../src/shared/settings.ts'
import type { Settings } from '../../src/shared/types.ts'

test('topChromeHeight computes strip height for topToolbar and bookmarkBar combinations', () => {
  assert.equal(TOP_TOOLBAR_HEIGHT, 40)
  assert.equal(BOOKMARK_BAR_HEIGHT, 30)
  assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: true }, 40), 70)
  assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: true }, 0), 70)
  assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: false }, 40), 40)
  assert.equal(topChromeHeight({ topToolbar: true, bookmarkBar: false }, 0), 40)
  assert.equal(topChromeHeight({ topToolbar: false, bookmarkBar: true }, 40), 70)
  assert.equal(topChromeHeight({ topToolbar: false, bookmarkBar: true }, 32), 62)
  assert.equal(topChromeHeight({ topToolbar: false, bookmarkBar: true }, 0), 38)
  assert.equal(topChromeHeight({ topToolbar: false, bookmarkBar: false }, 40), 0)
  assert.equal(topChromeHeight({ topToolbar: false, bookmarkBar: false }, 0), 0)
})

test('normalizeBookmarkUrl accepts http/https and rejects unsafe or empty URLs', () => {
  assert.equal(normalizeBookmarkUrl('https://example.com/docs?q=1'), 'https://example.com/docs?q=1')
  assert.equal(normalizeBookmarkUrl('  http://localhost:3000  '), 'http://localhost:3000/')
  assert.equal(normalizeBookmarkUrl('javascript:alert(1)'), '')
  assert.equal(normalizeBookmarkUrl('file:///C:/Users/test/index.html'), '')
  assert.equal(normalizeBookmarkUrl('data:text/html,<h1>hi</h1>'), '')
  assert.equal(normalizeBookmarkUrl(''), '')
  assert.equal(normalizeBookmarkUrl('   '), '')
  assert.equal(normalizeBookmarkUrl('not a url'), '')
})

test('insertBookmark, findBookmark, hasBookmarkUrl, updateBookmark, moveBookmark, and removeBookmark manage the tree', () => {
  const nodes: BookmarkNode[] = []
  const link1: BookmarkLink = { kind: 'link', id: 'l1', title: 'Example', url: 'https://example.com/' }
  const folder1: BookmarkFolder = { kind: 'folder', id: 'f1', title: 'Work', children: [] }
  const nestedLink: BookmarkLink = { kind: 'link', id: 'l2', title: 'Docs', url: 'https://docs.example.com/guide' }

  assert.equal(insertBookmark(nodes, link1), true)
  assert.equal(insertBookmark(nodes, folder1), true)
  assert.equal(insertBookmark(nodes, nestedLink, 'f1'), true)
  assert.equal(insertBookmark(nodes, { kind: 'link', id: 'bad', title: 'X', url: 'https://x.com/' }, 'missing'), false)
  assert.equal(insertBookmark(nodes, { kind: 'link', id: 'bad2', title: 'X', url: 'https://x.com/' }, 'l1'), false)

  assert.equal(findBookmark(nodes, 'l1')?.index, 0)
  const hit = findBookmark(nodes, 'l2')
  assert.ok(hit)
  assert.equal(hit.node.id, 'l2')
  assert.equal(hit.parent, folder1.children)
  assert.equal(hit.index, 0)
  assert.equal(findBookmark(nodes, 'unknown'), undefined)

  const other: BookmarkNode[] = [{ kind: 'link', id: 'o1', title: 'Other', url: 'https://other.example.org/' }]
  assert.equal(hasBookmarkUrl(nodes, other, 'https://example.com'), true)
  assert.equal(hasBookmarkUrl(nodes, other, 'https://docs.example.com/guide'), true)
  assert.equal(hasBookmarkUrl(nodes, other, 'https://other.example.org/'), true)
  assert.equal(hasBookmarkUrl(nodes, other, 'https://missing.example.org/'), false)
  assert.equal(hasBookmarkUrl(nodes, other, 'javascript:alert(1)'), false)

  assert.equal(updateBookmark(nodes, 'l2', { title: '  Updated Docs  ', url: 'https://docs.example.com/v2' })?.title, 'Updated Docs')
  assert.equal(nestedLink.url, 'https://docs.example.com/v2')
  assert.equal(updateBookmark(nodes, 'l2', { title: '   ', url: 'javascript:alert(1)' })?.title, 'Updated Docs')
  assert.equal(nestedLink.url, 'https://docs.example.com/v2')
  assert.equal(updateBookmark(nodes, 'f1', { title: 'Engineering' })?.title, 'Engineering')
  assert.equal(updateBookmark(nodes, 'missing', { title: 'Nope' }), undefined)

  const link3: BookmarkLink = { kind: 'link', id: 'l3', title: 'Three', url: 'https://three.example/' }
  assert.equal(insertBookmark(nodes, link3), true)
  assert.deepEqual(nodes.map((n) => n.id), ['l1', 'f1', 'l3'])
  assert.equal(moveBookmark(nodes, 'l3', 0), true)
  assert.deepEqual(nodes.map((n) => n.id), ['l3', 'l1', 'f1'])
  assert.equal(moveBookmark(nodes, 'l3', 99), true)
  assert.deepEqual(nodes.map((n) => n.id), ['l1', 'f1', 'l3'])
  assert.equal(moveBookmark(nodes, 'l3', -5), true)
  assert.deepEqual(nodes.map((n) => n.id), ['l3', 'l1', 'f1'])
  assert.equal(moveBookmark(nodes, 'missing', 0), false)

  assert.equal(removeBookmark(nodes, 'l2')?.id, 'l2')
  assert.equal(folder1.children.length, 0)
  assert.equal(removeBookmark(nodes, 'l3')?.id, 'l3')
  assert.deepEqual(nodes.map((n) => n.id), ['l1', 'f1'])
  assert.equal(removeBookmark(nodes, 'missing'), undefined)
})

test('validSettingsPatch accepts topToolbar, bookmarkBar, and valid chromeStyle values', () => {
  const current = {
    theme: 'dark',
    topToolbar: true,
    bookmarkBar: true,
    chromeStyle: 'charcoal'
  } as unknown as Settings

  assert.deepEqual(
    validSettingsPatch(current, { topToolbar: false, bookmarkBar: false, chromeStyle: 'space' }, true),
    { topToolbar: false, bookmarkBar: false, chromeStyle: 'space' }
  )
  assert.deepEqual(validSettingsPatch(current, { chromeStyle: 'charcoal' }, false), { chromeStyle: 'charcoal' })
  assert.deepEqual(validSettingsPatch(current, { chromeStyle: 'neon', topToolbar: 'yes', bookmarkBar: 1 }, true), {})
})
