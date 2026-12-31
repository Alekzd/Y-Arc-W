import { clipboard, Menu, type MenuItemConstructorOptions, type Session } from 'electron'
import {
  BOOKMARK_BAR_HEIGHT,
  TOP_TOOLBAR_HEIGHT,
  findBookmark,
  findBookmarkByUrl,
  insertBookmark,
  moveBookmark,
  normalizeBookmarkUrl,
  removeBookmark,
  topChromeHeight,
  updateBookmark,
  type BookmarkFolder,
  type BookmarkLink,
  type BookmarkNode,
  type BookmarkSection
} from '../../shared/bookmarks'
import { findItem, profileOfItem, walkPinned } from '../../shared/tree'
import { originOf } from '../../shared/url'
import type { ID, Rect } from '../../shared/types'
import type { Browser } from '../browser'
import { newId } from '../core/store'
import { isAuthLoginHost, rankFaviconUrls } from '../core/favicon-ico'
import { faviconData } from '../core/tab'
import { liveSource } from '../net/outbound'

const FAVICON_BACKFILL_CONCURRENCY = 4
const FAVICON_FETCH_TIMEOUT_MS = 4000
const FAVICON_HTML_MAX_BYTES = 64 * 1024
const ORIGIN_CACHE_MAX = 500
const MAX_AUTO_BACKFILL_ORIGINS = 40
const NEGATIVE_TTL_MS = 30 * 60_000
const BLOCKED_METADATA_HOSTS = new Set(['169.254.169.254', '169.254.170.2', 'metadata.google.internal', 'fd00:ec2::254'])

function isHttpUrl(raw: string): boolean {
  const protocol = URL.parse(raw)?.protocol
  return protocol === 'http:' || protocol === 'https:'
}

function normalizedHost(raw: string): string {
  const parsed = URL.parse(raw)
  if (!parsed) return ''
  return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

function isBlockedMetadataHost(raw: string): boolean {
  const host = normalizedHost(raw)
  return !host || BLOCKED_METADATA_HOSTS.has(host)
}

function isLoopbackHost(raw: string): boolean {
  const host = normalizedHost(raw)
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || host === '::1' || host === '0:0:0:0:0:0:0:1'
}

function isAllowedRemoteUrl(raw: string): boolean {
  return isHttpUrl(raw) && !isBlockedMetadataHost(raw)
}

function readAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i')
  const match = re.exec(tag)
  const raw = match?.[1] ?? match?.[2] ?? match?.[3]
  return raw?.replaceAll('&amp;', '&').trim()
}

function extractIconLinks(html: string, baseUrl: string): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (hrefRaw: string | undefined): void => {
    if (!hrefRaw) return
    if (/^data:image\//i.test(hrefRaw)) {
      if (!seen.has(hrefRaw)) {
        seen.add(hrefRaw)
        candidates.push(hrefRaw)
      }
      return
    }
    const resolved = URL.parse(hrefRaw, baseUrl)
    if (!resolved || (resolved.protocol !== 'http:' && resolved.protocol !== 'https:')) return
    if (seen.has(resolved.href)) return
    seen.add(resolved.href)
    candidates.push(resolved.href)
  }
  const linkRe = /<link\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = linkRe.exec(html)) !== null) {
    const tag = match[0]
    const relRaw = readAttr(tag, 'rel')
    const hrefRaw = readAttr(tag, 'href')
    if (!relRaw || !hrefRaw) continue
    const tokens = relRaw.toLowerCase().split(/\s+/).filter(Boolean)
    const isIcon = tokens.includes('icon')
    const isAppleTouch = tokens.includes('apple-touch-icon') || tokens.includes('apple-touch-icon-precomposed')
    if (!isIcon && !isAppleTouch) continue
    add(hrefRaw)
  }
  const metaRe = /<meta\b[^>]*>/gi
  while ((match = metaRe.exec(html)) !== null) {
    const tag = match[0]
    const nameRaw = readAttr(tag, 'name')?.toLowerCase()
    if (nameRaw === 'msapplication-tileimage') add(readAttr(tag, 'content'))
  }
  return rankFaviconUrls(candidates, baseUrl)
}

function collectFolderLinks(nodes: BookmarkNode[]): BookmarkLink[] {
  const links: BookmarkLink[] = []
  for (const node of nodes) {
    if (node.kind === 'link') links.push(node)
    else links.push(...collectFolderLinks(node.children))
  }
  return links
}

export class Bookmarks {
  private readonly originCache = new Map<string, { favicon: string | null; expiresAt?: number }>()
  private readonly inFlight = new Set<ID>()

  constructor(private browser: Browser) {}

  private cacheKey(profileId: ID, origin: string): string {
    return `${profileId}\0${origin}`
  }

  private getOriginCache(profileId: ID, origin: string, now = Date.now()): string | null | undefined {
    const key = this.cacheKey(profileId, origin)
    const entry = this.originCache.get(key)
    if (!entry) return undefined
    if (entry.expiresAt !== undefined && now >= entry.expiresAt) {
      this.originCache.delete(key)
      return undefined
    }
    return entry.favicon
  }

  private setOriginCache(profileId: ID, origin: string, favicon: string | null): void {
    const key = this.cacheKey(profileId, origin)
    if (this.originCache.has(key)) {
      this.originCache.delete(key)
    } else if (this.originCache.size >= ORIGIN_CACHE_MAX) {
      const oldest = this.originCache.keys().next().value
      if (oldest !== undefined) this.originCache.delete(oldest)
    }
    this.originCache.set(key, favicon === null ? { favicon: null, expiresAt: Date.now() + NEGATIVE_TTL_MS } : { favicon })
  }

  updateFaviconForUrl(profileId: ID, pageUrl: string, favicon: string): boolean {
    if (!favicon) return false
    const cleanUrl = normalizeBookmarkUrl(pageUrl)
    if (!cleanUrl) return false
    const profile = this.browser.store.profile(profileId)
    if (!profile) return false
    const pageOrigin = originOf(cleanUrl)
    if (pageOrigin) this.setOriginCache(profileId, pageOrigin, favicon)
    let changed = false

    const needsIcon = (existing: string | undefined): boolean =>
      !existing || !/^data:image\//i.test(existing) || (existing.length < 350 && favicon.length > existing.length)
    const walk = (nodes: BookmarkNode[] | undefined): void => {
      if (!nodes) return
      for (const node of nodes) {
        if (node.kind === 'folder') {
          walk(node.children)
          continue
        }
        const nodeUrl = normalizeBookmarkUrl(node.url)
        if (!nodeUrl) continue
        const exactMatch = nodeUrl === cleanUrl
        const originMatch = needsIcon(node.favicon) && pageOrigin !== '' && originOf(nodeUrl) === pageOrigin
        if ((exactMatch || originMatch) && node.favicon !== favicon) {
          node.favicon = favicon
          changed = true
        }
      }
    }

    walk(profile.bookmarks)
    walk(profile.otherBookmarks)
    if (pageOrigin && !isAuthLoginHost(cleanUrl)) {
      const hydrateTab = (item: { url?: string; savedUrl?: string; favicon?: string }): void => {
        if (!needsIcon(item.favicon) || item.favicon === favicon) return
        const targetOrigin = originOf(item.savedUrl || item.url || '')
        if (targetOrigin === pageOrigin) {
          item.favicon = favicon
          changed = true
        }
      }
      for (const fav of profile.favorites) hydrateTab(fav)
      for (const space of this.browser.state.spaces) {
        if (space.profileId !== profileId) continue
        for (const node of walkPinned(space.pinned)) {
          if (node.kind === 'tab') hydrateTab(node)
        }
        for (const tab of space.today) hydrateTab(tab)
      }
      for (const archived of this.browser.state.archive) {
        const space = this.browser.store.space(archived.spaceId)
        if (!space || space.profileId === profileId) hydrateTab(archived)
      }
    }
    return changed
  }

  hasMissingFavicons(profileId: ID): boolean {
    const now = Date.now()
    const targets = this.collectFaviconTargets(profileId, false)
    return targets.some((target) => this.getOriginCache(profileId, target.origin, now) === undefined)
  }

  async backfillFavicons(profileId: ID, force = false): Promise<number> {
    if (this.browser.incognito || this.inFlight.has(profileId)) return 0
    const profile = this.browser.store.profile(profileId)
    if (!profile) return 0
    this.inFlight.add(profileId)
    try {
      const targets = this.collectFaviconTargets(profileId, force)
      if (!targets.length) return 0

      const byOrigin = new Map<string, { sampleUrl: string; storedIconUrl?: string; nodes: { favicon?: string }[] }>()
      for (const target of targets) {
        const group = byOrigin.get(target.origin)
        if (group) {
          group.nodes.push(target.node)
          if (!group.storedIconUrl && target.storedIconUrl) group.storedIconUrl = target.storedIconUrl
        } else {
          byOrigin.set(target.origin, { sampleUrl: target.url, storedIconUrl: target.storedIconUrl, nodes: [target.node] })
        }
      }

      const resolvedByOrigin = new Map<string, string | null>()
      const pendingOrigins: { origin: string; sampleUrl: string; storedIconUrl?: string }[] = []
      const now = Date.now()

      for (const [origin, group] of byOrigin) {
        const cached = force ? undefined : this.getOriginCache(profileId, origin, now)
        if (cached !== undefined) {
          resolvedByOrigin.set(origin, cached)
        } else {
          pendingOrigins.push({ origin, sampleUrl: group.sampleUrl, storedIconUrl: group.storedIconUrl })
        }
      }

      const batch = force ? pendingOrigins : pendingOrigins.slice(0, MAX_AUTO_BACKFILL_ORIGINS)
      if (batch.length > 0) {
        const session = this.browser.profiles.get(profileId).session
        let nextIndex = 0
        const worker = async (): Promise<void> => {
          while (nextIndex < batch.length) {
            const current = batch[nextIndex++]
            if (!current) break
            const icon = await this.fetchOriginFavicon(session, current.origin, current.sampleUrl, force, current.storedIconUrl)
            const cached = icon ?? null
            this.setOriginCache(profileId, current.origin, cached)
            resolvedByOrigin.set(current.origin, cached)
          }
        }
        await Promise.all(
          Array.from({ length: Math.min(FAVICON_BACKFILL_CONCURRENCY, batch.length) }, () => worker())
        )
      }

      let updated = 0
      for (const [origin, group] of byOrigin) {
        const icon = resolvedByOrigin.get(origin)
        if (!icon) continue
        for (const node of group.nodes) {
          if (node.favicon !== icon) {
            node.favicon = icon
            updated++
          }
        }
      }

      if (updated > 0) {
        this.browser.changed()
      }
      return updated
    } finally {
      this.inFlight.delete(profileId)
    }
  }

  private collectFaviconTargets(
    profileId: ID,
    force: boolean
  ): { node: { favicon?: string }; url: string; origin: string; storedIconUrl?: string }[] {
    const profile = this.browser.store.profile(profileId)
    if (!profile) return []
    const targets: { node: { favicon?: string }; url: string; origin: string; storedIconUrl?: string }[] = []

    const maybeAdd = (node: { favicon?: string }, rawUrl: string | undefined): void => {
      const hasCachedData = typeof node.favicon === 'string' && /^data:image\//i.test(node.favicon)
      if (!force && hasCachedData) return
      if (!rawUrl) return
      const url = normalizeBookmarkUrl(rawUrl)
      if (!url || !isAllowedRemoteUrl(url)) return
      const origin = originOf(url)
      if (!origin || !isAllowedRemoteUrl(origin)) return
      const storedIconUrl =
        typeof node.favicon === 'string' && /^https?:/i.test(node.favicon) && isAllowedRemoteUrl(node.favicon)
          ? node.favicon
          : undefined
      targets.push({ node, url, origin, storedIconUrl })
    }

    const walkBookmarks = (nodes: BookmarkNode[] | undefined): void => {
      if (!nodes) return
      for (const node of nodes) {
        if (node.kind === 'link') maybeAdd(node, node.url)
        else walkBookmarks(node.children)
      }
    }

    walkBookmarks(profile.bookmarks)
    walkBookmarks(profile.otherBookmarks)
    for (const fav of profile.favorites) {
      maybeAdd(fav, fav.savedUrl || fav.url)
    }
    for (const space of this.browser.state.spaces) {
      if (space.profileId !== profileId) continue
      for (const node of walkPinned(space.pinned)) {
        if (node.kind === 'tab') maybeAdd(node, node.savedUrl || node.url)
      }
      for (const tab of space.today) {
        maybeAdd(tab, tab.url)
      }
    }
    for (const archived of this.browser.state.archive) {
      const space = this.browser.store.space(archived.spaceId)
      if (!space || space.profileId === profileId) maybeAdd(archived, archived.url)
    }
    return targets
  }

  private async fetchOriginFavicon(
    session: Session,
    origin: string,
    pageUrl: string,
    force = false,
    storedIconUrl?: string
  ): Promise<string | undefined> {
    if (!isAllowedRemoteUrl(origin) || !isAllowedRemoteUrl(pageUrl)) return undefined
    const allowLoopback = isLoopbackHost(pageUrl)

    // 1. If a raw http(s):// icon URL was already captured/imported, cache that exact URL first.
    if (storedIconUrl) {
      const cachedStored = await this.fetchFaviconWithTimeout(session, storedIconUrl, allowLoopback, pageUrl, force)
      if (cachedStored) return cachedStored
    }

    // 2. Prefer explicit HTML <link rel="icon"> candidates over root /favicon.ico (which is often a 404 or tiny placeholder).
    const htmlHead = await this.fetchHtmlHead(session, pageUrl)
    if (htmlHead && (originOf(htmlHead.finalUrl) === origin || !isAuthLoginHost(htmlHead.finalUrl))) {
      const candidates = extractIconLinks(htmlHead.html, htmlHead.finalUrl).filter(
        (candidateUrl) => /^data:image\//i.test(candidateUrl) || (isAllowedRemoteUrl(candidateUrl) && (allowLoopback || !isLoopbackHost(candidateUrl)))
      )
      for (const candidateUrl of candidates.slice(0, 6)) {
        const icon = await this.fetchFaviconWithTimeout(session, candidateUrl, allowLoopback, htmlHead.finalUrl, force)
        if (icon) return icon
      }
    }

    // 3. Fallback to origin /favicon.ico (faviconData itself blocks cross-origin SSO login redirects).
    return await this.fetchFaviconWithTimeout(session, `${origin}/favicon.ico`, allowLoopback, pageUrl, force)
  }

  private async fetchFaviconWithTimeout(
    session: Session,
    iconUrl: string,
    allowLoopback: boolean,
    referrer?: string,
    bypassCache = false
  ): Promise<string | undefined> {
    if (!/^data:image\//i.test(iconUrl)) {
      if (!isAllowedRemoteUrl(iconUrl)) return undefined
      if (!allowLoopback && isLoopbackHost(iconUrl)) return undefined
    }
    return await faviconData(session, iconUrl, AbortSignal.timeout(FAVICON_FETCH_TIMEOUT_MS), { referrer, bypassCache })
  }

  private async fetchHtmlHead(session: Session, pageUrl: string): Promise<{ html: string; finalUrl: string } | undefined> {
    if (!isAllowedRemoteUrl(pageUrl)) return undefined
    try {
      const res = await liveSource(session, pageUrl, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', FAVICON_FETCH_TIMEOUT_MS)
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        return undefined
      }
      const finalUrl = res.url || pageUrl
      if (!isAllowedRemoteUrl(finalUrl) || (!isLoopbackHost(pageUrl) && isLoopbackHost(finalUrl))) {
        await res.body?.cancel().catch(() => {})
        return undefined
      }
      const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (contentType && !contentType.includes('html') && !contentType.includes('xml') && contentType !== 'text/plain') {
        await res.body?.cancel().catch(() => {})
        return undefined
      }
      if (!res.body) return undefined
      const reader = res.body.getReader()
      const chunks: Buffer[] = []
      let total = 0
      try {
        while (total < FAVICON_HTML_MAX_BYTES) {
          const { done, value } = await reader.read()
          if (done || !value) break
          const remaining = FAVICON_HTML_MAX_BYTES - total
          if (value.byteLength > remaining) {
            chunks.push(Buffer.from(value.buffer, value.byteOffset, remaining))
            total += remaining
            break
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
          total += value.byteLength
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      return { html: Buffer.concat(chunks).toString('utf8'), finalUrl }
    } catch {
      return undefined
    }
  }

  private list(profileId: ID, section: BookmarkSection = 'bar', create = false): BookmarkNode[] | undefined {
    const profile = this.browser.store.profile(profileId)
    if (!profile) return undefined
    const key = section === 'other' ? 'otherBookmarks' : 'bookmarks'
    if (create && !profile[key]) profile[key] = []
    return profile[key]
  }

  private currentPage(): { url: string; title: string; favicon?: string; profileId: ID } | undefined {
    const space = this.browser.space
    const tab = this.browser.activeTab()
    const itemId = tab?.itemId ?? space.activeItemId
    const item = itemId ? findItem(this.browser.state, itemId)?.item : undefined
    const url = normalizeBookmarkUrl((tab ? tab.wc.getURL() : item?.url) ?? '')
    if (!url) return undefined
    const title = (tab?.wc.getTitle() || item?.title || '').trim() || url
    const favicon = tab?.favicon || item?.favicon
    const profileId = tab?.profileId ?? (itemId ? profileOfItem(this.browser.state, itemId) : undefined) ?? space.profileId
    return { url, title, favicon, profileId }
  }

  add(profileId: ID, title: string, url: string, favicon?: string, section: BookmarkSection = 'bar', folderId?: ID): void {
    const cleanUrl = normalizeBookmarkUrl(url)
    if (!cleanUrl) {
      this.browser.toast('Open a web page to bookmark it')
      return
    }
    const nodes = this.list(profileId, section, true)
    if (!nodes) return
    const resolvedFavicon = favicon ?? (this.getOriginCache(profileId, originOf(cleanUrl)) ?? undefined)
    const item: BookmarkLink = {
      kind: 'link',
      id: newId(),
      title: title.trim() || cleanUrl,
      url: cleanUrl,
      ...(resolvedFavicon ? { favicon: resolvedFavicon } : {})
    }
    if (!insertBookmark(nodes, item, folderId)) return
    this.browser.changed()
    this.browser.toast('Bookmarked')
    if (!resolvedFavicon) void this.backfillFavicons(profileId)
  }

  addFolder(profileId: ID, title: string, section: BookmarkSection = 'bar', folderId?: ID): void {
    const nodes = this.list(profileId, section, true)
    if (!nodes) return
    const folder: BookmarkFolder = {
      kind: 'folder',
      id: newId(),
      title: title.trim() || 'New Folder',
      children: []
    }
    if (!insertBookmark(nodes, folder, folderId)) return
    this.browser.changed()
  }

  update(profileId: ID, id: ID, patch: { title?: string; url?: string }): void {
    const profile = this.browser.store.profile(profileId)
    if (!profile) return
    const updated =
      (profile.bookmarks && updateBookmark(profile.bookmarks, id, patch)) ||
      (profile.otherBookmarks && updateBookmark(profile.otherBookmarks, id, patch))
    if (updated) this.browser.changed()
  }

  delete(profileId: ID, id: ID): void {
    const profile = this.browser.store.profile(profileId)
    if (!profile) return
    const removed =
      (profile.bookmarks && removeBookmark(profile.bookmarks, id)) ||
      (profile.otherBookmarks && removeBookmark(profile.otherBookmarks, id))
    if (removed) this.browser.changed()
  }

  move(profileId: ID, id: ID, toIndex: number, section: BookmarkSection = 'bar'): void {
    const nodes = this.list(profileId, section, true)
    if (!nodes) return
    if (moveBookmark(nodes, id, toIndex)) {
      this.browser.changed()
      return
    }
    const hit = findBookmark(nodes, id)
    if (hit && moveBookmark(hit.parent, id, toIndex)) {
      this.browser.changed()
      return
    }
    const otherNodes = this.list(profileId, section === 'other' ? 'bar' : 'other')
    const moved = otherNodes && removeBookmark(otherNodes, id)
    if (moved) {
      const clamped = Math.max(0, Math.min(toIndex, nodes.length))
      nodes.splice(clamped, 0, moved)
      this.browser.changed()
    }
  }

  toggleCurrent(): void {
    const page = this.currentPage()
    if (!page) {
      this.browser.toast('Open a web page to bookmark it')
      return
    }
    const profile = this.browser.store.profile(page.profileId)
    if (!profile) return
    const inBar = profile.bookmarks ? findBookmarkByUrl(profile.bookmarks, page.url) : undefined
    const inOther = !inBar && profile.otherBookmarks ? findBookmarkByUrl(profile.otherBookmarks, page.url) : undefined
    const existing = inBar ?? inOther
    if (existing) {
      if (inBar && profile.bookmarks) removeBookmark(profile.bookmarks, existing.id)
      else if (inOther && profile.otherBookmarks) removeBookmark(profile.otherBookmarks, existing.id)
      this.browser.changed()
      this.browser.toast('Removed from bookmarks')
      return
    }
    this.add(page.profileId, page.title, page.url, page.favicon, 'bar')
  }

  openPopover(profileId: ID, section: BookmarkSection | 'overflow', anchor: Rect, folderId?: ID, overflowFrom?: number): void {
    this.browser.setOverlay({ kind: 'bookmarks-popover', profileId, section, folderId, overflowFrom, anchor })
  }

  itemMenu(profileId: ID, id: ID, section: BookmarkSection): void {
    const profile = this.browser.store.profile(profileId)
    if (!profile) return
    const primary = section === 'other' ? profile.otherBookmarks : profile.bookmarks
    const secondary = section === 'other' ? profile.bookmarks : profile.otherBookmarks
    const inPrimary = primary ? findBookmark(primary, id) : undefined
    const inSecondary = !inPrimary && secondary ? findBookmark(secondary, id) : undefined
    const hit = inPrimary ?? inSecondary
    if (!hit) return
    const actualSection: BookmarkSection = inPrimary ? section : section === 'other' ? 'bar' : 'other'
    const { node } = hit
    const items: MenuItemConstructorOptions[] = []
    if (node.kind === 'link') {
      const targetSection: BookmarkSection = actualSection === 'other' ? 'bar' : 'other'
      items.push(
        { label: 'Open', click: () => this.browser.tabs.open(node.url, 'current') },
        { label: 'Open in New Tab', click: () => this.browser.tabs.open(node.url, 'tab') },
        { label: 'Open in Split View', click: () => this.browser.tabs.open(node.url, 'split') },
        { label: 'Open in Peek', click: () => this.browser.openPeek(profileId, node.url) },
        { label: 'Open in Little Window', click: () => this.browser.openLittle(node.url, profileId) },
        { type: 'separator' },
        { label: 'Copy URL', click: () => clipboard.writeText(node.url) },
        {
          label: targetSection === 'bar' ? 'Move to Bookmark Bar' : 'Move to Other Bookmarks',
          click: () => {
            const dest = this.list(profileId, targetSection, true)
            this.move(profileId, id, dest?.length ?? 0, targetSection)
          }
        },
        { type: 'separator' }
      )
    } else {
      const links = collectFolderLinks(node.children)
      items.push(
        {
          label: 'Open All in New Tabs',
          enabled: links.length > 0,
          click: () => {
            links.forEach((link, idx) => this.browser.tabs.open(link.url, idx === 0 ? 'tab' : 'background'))
          }
        },
        { type: 'separator' }
      )
    }
    items.push(
      { label: 'Edit', click: () => this.openEditor(profileId, node, actualSection) },
      { label: 'Delete', click: () => this.delete(profileId, id) }
    )
    const window = this.browser.cur
    if (window.topToolbarRevealed) this.browser.setTopToolbarHold('topToolbarMenuOpen', true)
    Menu.buildFromTemplate(items).popup({
      window: this.browser.window.win,
      callback: () => this.browser.inWin(window, () => this.browser.setTopToolbarHold('topToolbarMenuOpen', false))
    })
  }

  barMenu(profileId: ID): void {
    const window = this.browser.cur
    if (window.topToolbarRevealed) this.browser.setTopToolbarHold('topToolbarMenuOpen', true)
    const page = this.currentPage()
    const profile = this.browser.store.profile(profileId)
    const alreadyBookmarked = !!(
      page &&
      profile &&
      ((profile.bookmarks && findBookmarkByUrl(profile.bookmarks, page.url)) ||
        (profile.otherBookmarks && findBookmarkByUrl(profile.otherBookmarks, page.url)))
    )
    Menu.buildFromTemplate([
      {
        label: alreadyBookmarked ? 'Page Already Bookmarked' : 'Bookmark Current Page',
        enabled: !alreadyBookmarked,
        click: () => {
          const current = this.currentPage()
          if (!current) {
            this.browser.toast('Open a web page to bookmark it')
            return
          }
          this.add(profileId, current.title, current.url, current.favicon, 'bar')
        }
      },
      { label: 'New Folder', click: () => this.addFolder(profileId, 'New Folder', 'bar') },
      { label: 'Refresh Bookmark Icons', click: () => void this.backfillFavicons(profileId, true) },
      { type: 'separator' },
      { label: 'Hide Bookmark Bar', click: () => void this.browser.dispatch({ type: 'settings', patch: { bookmarkBar: false } }) }
    ]).popup({
      window: this.browser.window.win,
      callback: () => this.browser.inWin(window, () => this.browser.setTopToolbarHold('topToolbarMenuOpen', false))
    })
  }

  private openEditor(profileId: ID, node: BookmarkNode, section: BookmarkSection): void {
    const settings = this.browser.state.settings
    const baseTop = topChromeHeight(settings, this.browser.window.captionHeight()) || TOP_TOOLBAR_HEIGHT
    const top = baseTop + (settings.bookmarkBar && this.browser.cur.topToolbarRevealed ? BOOKMARK_BAR_HEIGHT : 0)
    const width = this.browser.window.size().width
    const anchor: Rect = { x: Math.max(16, Math.round(width / 2) - 80), y: top, width: 160, height: 4 }
    this.browser.setOverlay({
      kind: 'bookmark-editor',
      profileId,
      bookmarkId: node.id,
      section,
      initialTitle: node.title,
      initialUrl: node.kind === 'link' ? node.url : undefined,
      anchor
    })
  }
}
