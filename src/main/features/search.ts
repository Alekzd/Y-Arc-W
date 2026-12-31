import { GET_STARTED_SECTION, stillToStart } from '../../shared/get-started'
import { BINDINGS, commandTitle } from '../../shared/keymap'
import { spaceCanvases, spaceItems, tabTitle } from '../../shared/tree'
import type { ArchivedTab, SearchResult } from '../../shared/types'
import { matchCustomSiteQuery } from '../../shared/site-search'
import { SEARCH_ENGINES, toUrl } from '../../shared/url'
import type { Browser } from '../browser'
import { searchSuggestions } from '../net/outbound'
import { buildFaviconIndex, lookupStateFavicon } from './favicon-index'
import { arrange, historyCandidates, rank, type Candidate } from './search-rank'

export function search(browser: Browser, raw: string): SearchResult[] {
  const query = raw.trim()
  const state = browser.store.state
  const active = browser.store.activeSpace
  const live = browser.live
  const profileHistory = browser.profiles.get(active.profileId).history
  const faviconIndex = buildFaviconIndex(state)
  const resolveFavicon = (targetUrl: string | undefined, existing?: string): string | undefined => {
    if (existing && /^data:image\//i.test(existing)) return existing
    return lookupStateFavicon(faviconIndex, targetUrl) ?? profileHistory.faviconFor(targetUrl) ?? existing
  }

  // Only the active space: other spaces usually run other profiles, so a result never pulls you into one.
  const tabs: Candidate[] = []
  for (const item of spaceItems(state, active)) {
    const title = tabTitle(item, live.get(item.id)?.wc.getTitle())
    const url = item.url
    const isFav = state.profiles.some((p) => p.favorites.includes(item))
    const result: SearchResult = {
      kind: isFav ? 'favorite' : item.savedUrl ? 'pinned' : 'tab',
      id: `tab:${item.id}`,
      title,
      subtitle: url,
      url,
      favicon: resolveFavicon(url, live.get(item.id)?.favicon ?? item.favicon),
      target: item.id,
      spaceId: active.id
    }
    tabs.push({ source: 'tab', result, loaded: live.has(item.id) })
  }
  if (!query) {
    const weight = (t: Candidate) => (t.source === 'tab' && t.loaded ? 1 : 0)
    return [...getStarted(browser), ...[...tabs].sort((a, b) => weight(b) - weight(a)).slice(0, 8).map((t) => t.result)]
  }

  if (query.startsWith('@')) {
    const cmdQuery = query.slice(1).trim()
    const commands: Candidate[] = []
    for (const b of BINDINGS) {
      if (!b.palette) continue
      if (b.title) commands.push({ source: 'command', alias: b.alias, result: { kind: 'command', id: `cmd:${b.id}`, title: b.title, target: b.id } })
    }
    for (const space of state.spaces) {
      const title = `Switch to ${space.emoji ?? ''} ${space.name}`.replace(/\s+/g, ' ')
      commands.push({ source: 'command', result: { kind: 'command', id: `space:${space.id}`, title, target: `space:${space.id}` } })
    }
    if (!cmdQuery) return commands.map((c) => c.result)
    return rank(commands, cmdQuery).map((c) => c.result)
  }

  const url = toUrl(query)
  const customHit = !url ? matchCustomSiteQuery(query, state.settings.customSiteSearches) : undefined
  const typed: SearchResult = url
    ? { kind: 'url', id: `url:${url}`, title: url, subtitle: 'Open URL', url, favicon: resolveFavicon(url) }
    : customHit?.direct
      ? {
          kind: 'url',
          id: `site-shortcut:${customHit.site.keyword}`,
          title: customHit.site.name,
          subtitle: `Open shortcut · ${customHit.url}`,
          url: customHit.url,
          favicon: resolveFavicon(customHit.url, customHit.site.favicon)
        }
      : customHit
        ? {
            kind: 'suggestion',
            id: `site-search:${customHit.site.keyword}`,
            title: customHit.query,
            subtitle: `Search ${customHit.site.name}`,
            url: customHit.url,
            favicon: resolveFavicon(customHit.url, customHit.site.favicon)
          }
        : {
            kind: 'suggestion',
            id: `search:${query}`,
            title: query,
            subtitle: `Search ${SEARCH_ENGINES[state.settings.searchEngine].name}`,
            url: query
          }

  const canvases: Candidate[] = spaceCanvases(active).map((canvas) => ({
    source: 'canvas',
    result: { kind: 'canvas', id: `canvas:${canvas.id}`, title: canvas.name, subtitle: 'Canvas', target: canvas.id, spaceId: active.id }
  }))

  const workCanvases: Candidate[] = browser.work.listCanvases(active.profileId, active.id).map((canvas) => ({
    source: 'canvas',
    result: { kind: 'work', id: `work:${canvas.id}`, title: canvas.title, subtitle: 'Work Canvas', target: canvas.id, spaceId: active.id }
  }))

  const history = historyCandidates(browser.profiles.get(active.profileId).history.search(query), query).map((candidate) => {
    if (candidate.result.kind !== 'history') return candidate
    const favicon = resolveFavicon(candidate.result.url)
    return favicon ? { ...candidate, result: { ...candidate.result, favicon } } : candidate
  })

  const fromHereOrNowhere = (archived: ArchivedTab) => archived.spaceId === active.id || !browser.store.space(archived.spaceId)
  const archive: Candidate[] = state.archive
    .filter(fromHereOrNowhere)
    .map((a): Candidate => ({
      source: 'archive',
      result: { kind: 'archive', id: `arch:${a.id}`, title: a.title, subtitle: `Archived · ${a.url}`, url: a.url, favicon: resolveFavicon(a.url, a.favicon), target: a.id }
    }))

  const openUrls = new Set([typed.url, ...tabs.map((t) => t.result.url)])
  const elsewhere = [...history, ...archive].filter((c) => !c.result.url || !openUrls.has(c.result.url))
  return arrange(query, typed, [...tabs, ...canvases, ...workCanvases, ...elsewhere])
}

export async function suggest(browser: Browser, query: string): Promise<string[]> {
  const q = query.trim()
  if (!q || q.startsWith('@') || toUrl(q) || matchCustomSiteQuery(q, browser.store.state.settings.customSiteSearches)) return []
  // Incognito asks through its own in-memory session, never the default one.
  return searchSuggestions(browser.store.state.settings.searchEngine, q, browser.incognito ? browser.profiles.get(browser.space.profileId).session : undefined)
}

function getStarted(browser: Browser): SearchResult[] {
  if (browser.incognito) return []
  const state = browser.store.state
  const toStart = stillToStart(state.getStartedUsed ?? [], { isDefaultBrowser: browser.defaultBrowser.isYarc, spaceCount: state.spaces.length })
  return toStart.map((id) => ({ kind: 'command', id: `cmd:${id}`, title: commandTitle(id), target: id, section: GET_STARTED_SECTION }))
}
