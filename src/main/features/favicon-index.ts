import type { BookmarkNode } from '../../shared/bookmarks'
import { spaceItems } from '../../shared/tree.ts'
import type { PersistedState } from '../../shared/types'

const FAVICON_INDEX_TTL_MS = 3_000

export interface FaviconIndex {
  byUrl: Map<string, string>
  byOrigin: Map<string, string>
  byHost: Map<string, string>
}

const cache = new WeakMap<PersistedState, { at: number; index: FaviconIndex }>()

function isDataFavicon(favicon: string): boolean {
  return /^data:image\//i.test(favicon)
}

function shouldReplace(existing: string | undefined, next: string): boolean {
  if (!existing) return true
  // Prefer cached data: URLs over raw http(s):// URLs, and richer icons over tiny <350-char placeholders.
  const existingData = isDataFavicon(existing)
  const nextData = isDataFavicon(next)
  if (!existingData && nextData) return true
  if (existingData && !nextData) return false
  return existing.length < 350 && next.length > existing.length
}

function normalizeLookupUrl(rawUrl: string): { clean: string; origin: string; host: string } | undefined {
  const parsed = URL.parse(rawUrl)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return undefined
  const clean = `${parsed.origin}${parsed.pathname.replace(/\/$/, '') || '/'}${parsed.search}`
  return { clean, origin: parsed.origin, host: parsed.host.toLowerCase() }
}

/** Builds a short-lived lookup map of cached favicons across tabs, favorites, bookmarks, and archive (no network I/O). */
export function buildFaviconIndex(state: PersistedState): FaviconIndex {
  const now = Date.now()
  const hit = cache.get(state)
  if (hit && now - hit.at < FAVICON_INDEX_TTL_MS) return hit.index

  const index: FaviconIndex = { byUrl: new Map(), byOrigin: new Map(), byHost: new Map() }
  const record = (url: string | undefined, favicon: string | undefined) => {
    if (!url || !favicon) return
    const norm = normalizeLookupUrl(url)
    if (!norm) return
    if (shouldReplace(index.byUrl.get(norm.clean), favicon)) index.byUrl.set(norm.clean, favicon)
    if (shouldReplace(index.byOrigin.get(norm.origin), favicon)) index.byOrigin.set(norm.origin, favicon)
    if (shouldReplace(index.byHost.get(norm.host), favicon)) index.byHost.set(norm.host, favicon)
  }

  for (const space of state.spaces) {
    for (const item of spaceItems(state, space)) {
      record(item.url, item.favicon)
      if (item.savedUrl && item.savedUrl !== item.url) record(item.savedUrl, item.favicon)
    }
  }
  const walkBookmarks = (nodes: BookmarkNode[] | undefined) => {
    if (!nodes) return
    for (const node of nodes) {
      if (node.kind === 'folder') walkBookmarks(node.children)
      else record(node.url, node.favicon)
    }
  }
  for (const profile of state.profiles) {
    for (const fav of profile.favorites) {
      record(fav.url, fav.favicon)
      if (fav.savedUrl && fav.savedUrl !== fav.url) record(fav.savedUrl, fav.favicon)
    }
    walkBookmarks(profile.bookmarks)
    walkBookmarks(profile.otherBookmarks)
  }
  for (const item of state.archive) record(item.url, item.favicon)

  cache.set(state, { at: now, index })
  return index
}

export function lookupStateFavicon(index: FaviconIndex, url: string | undefined): string | undefined {
  if (!url) return undefined
  const norm = normalizeLookupUrl(url)
  if (!norm) return undefined
  return index.byUrl.get(norm.clean) ?? index.byOrigin.get(norm.origin) ?? index.byHost.get(norm.host)
}
