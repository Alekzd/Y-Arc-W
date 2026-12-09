import { isTopToolbarAutoHidden } from './sidebar-geometry.ts'
import type { ID, Settings } from './types.ts'

export const TOP_TOOLBAR_HEIGHT = 40
export const BOOKMARK_BAR_HEIGHT = 30

export type ChromeStyle = 'charcoal' | 'space'
export type BookmarkSection = 'bar' | 'other'

export interface BookmarkLink {
  kind: 'link'
  id: ID
  title: string
  url: string
  favicon?: string
}

export interface BookmarkFolder {
  kind: 'folder'
  id: ID
  title: string
  children: BookmarkNode[]
}

export type BookmarkNode = BookmarkLink | BookmarkFolder

/** Whether the horizontal bookmark bar is visible in main chrome (auto-hides alongside TopToolbar in Compact Mode). */
export function isBookmarkBarVisible(
  settings: Pick<Settings, 'topToolbar' | 'bookmarkBar' | 'compactModePolicy'> & { sidebarVisible?: boolean },
  compactActive?: boolean
): boolean {
  const active = compactActive ?? settings.sidebarVisible === false
  return !!settings.bookmarkBar && !isTopToolbarAutoHidden(settings, active)
}

/** Total top chrome strip height above web pages (0 means fall back to default YARC captionHeight). */
export function topChromeHeight(
  settings: Pick<Settings, 'topToolbar' | 'bookmarkBar' | 'compactModePolicy'> & { sidebarVisible?: boolean },
  captionHeight: number,
  compactActive?: boolean
): number {
  const active = compactActive ?? settings.sidebarVisible === false
  if (isTopToolbarAutoHidden(settings, active)) return 0
  const bar = isBookmarkBarVisible(settings, active) ? BOOKMARK_BAR_HEIGHT : 0
  if (settings.topToolbar) return TOP_TOOLBAR_HEIGHT + bar
  return bar > 0 ? Math.max(8, captionHeight) + bar : 0
}

export function normalizeBookmarkUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const parsed = URL.parse(trimmed)
  return parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.href : ''
}

export function findBookmark(nodes: BookmarkNode[], id: ID): { node: BookmarkNode; parent: BookmarkNode[]; index: number } | undefined {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.id === id) return { node, parent: nodes, index: i }
    if (node.kind === 'folder') {
      const hit = findBookmark(node.children, id)
      if (hit) return hit
    }
  }
  return undefined
}

export function findBookmarkByUrl(nodes: BookmarkNode[], url: string): BookmarkLink | undefined {
  const target = normalizeBookmarkUrl(url)
  if (!target) return undefined
  for (const node of nodes) {
    if (node.kind === 'link' && normalizeBookmarkUrl(node.url) === target) return node
    if (node.kind === 'folder') {
      const hit = findBookmarkByUrl(node.children, target)
      if (hit) return hit
    }
  }
  return undefined
}

export function hasBookmarkUrl(bar: BookmarkNode[] | undefined, other: BookmarkNode[] | undefined, url: string): boolean {
  return !!(findBookmarkByUrl(bar ?? [], url) || findBookmarkByUrl(other ?? [], url))
}

export function insertBookmark(nodes: BookmarkNode[], item: BookmarkNode, folderId?: ID): boolean {
  if (!folderId) {
    nodes.push(item)
    return true
  }
  const hit = findBookmark(nodes, folderId)
  if (!hit || hit.node.kind !== 'folder') return false
  hit.node.children.push(item)
  return true
}

export function removeBookmark(nodes: BookmarkNode[], id: ID): BookmarkNode | undefined {
  const hit = findBookmark(nodes, id)
  if (!hit) return undefined
  return hit.parent.splice(hit.index, 1)[0]
}

export function updateBookmark(nodes: BookmarkNode[], id: ID, patch: { title?: string; url?: string }): BookmarkNode | undefined {
  const hit = findBookmark(nodes, id)
  if (!hit) return undefined
  if (patch.title !== undefined) {
    const title = patch.title.trim()
    if (title) hit.node.title = title
  }
  if (hit.node.kind === 'link' && patch.url !== undefined) {
    const url = normalizeBookmarkUrl(patch.url)
    if (url) hit.node.url = url
  }
  return hit.node
}

export function moveBookmark(nodes: BookmarkNode[], id: ID, toIndex: number): boolean {
  const fromIndex = nodes.findIndex((n) => n.id === id)
  if (fromIndex < 0) return false
  const [item] = nodes.splice(fromIndex, 1)
  const clamped = Math.max(0, Math.min(toIndex, nodes.length))
  nodes.splice(clamped, 0, item)
  return true
}

export function countBookmarkLinks(nodes: BookmarkNode[]): number {
  let count = 0
  for (const node of nodes) {
    if (node.kind === 'link') count++
    else count += countBookmarkLinks(node.children)
  }
  return count
}

export function cloneBookmarkNodes(nodes: BookmarkNode[], nextId: () => ID): BookmarkNode[] {
  return nodes.map((node) =>
    node.kind === 'folder'
      ? { kind: 'folder', id: nextId(), title: node.title, children: cloneBookmarkNodes(node.children, nextId) }
      : { kind: 'link', id: nextId(), title: node.title, url: node.url, ...(node.favicon ? { favicon: node.favicon } : {}) }
  )
}

/** Merges incoming bookmarks into target, skipping duplicate URLs and merging same-named folders. Returns newly added link count. */
export function mergeBookmarkNodes(target: BookmarkNode[], incoming: BookmarkNode[]): number {
  const seenUrls = new Set<string>()
  const collect = (list: BookmarkNode[]): void => {
    for (const node of list) {
      if (node.kind === 'link') {
        const norm = normalizeBookmarkUrl(node.url)
        if (norm) seenUrls.add(norm)
      } else {
        collect(node.children)
      }
    }
  }
  collect(target)

  const mergeInto = (dest: BookmarkNode[], src: BookmarkNode[]): number => {
    let added = 0
    for (const node of src) {
      if (node.kind === 'link') {
        const norm = normalizeBookmarkUrl(node.url)
        if (!norm || seenUrls.has(norm)) continue
        seenUrls.add(norm)
        dest.push({ ...node, url: norm })
        added++
      } else {
        const existing = dest.find(
          (candidate): candidate is BookmarkFolder =>
            candidate.kind === 'folder' && candidate.title.trim().toLowerCase() === node.title.trim().toLowerCase()
        )
        if (existing) {
          added += mergeInto(existing.children, node.children)
        } else {
          const children: BookmarkNode[] = []
          const childAdded = mergeInto(children, node.children)
          if (childAdded > 0 || node.children.length === 0) {
            dest.push({ kind: 'folder', id: node.id, title: node.title, children })
            added += childAdded
          }
        }
      }
    }
    return added
  }

  return mergeInto(target, incoming)
}
