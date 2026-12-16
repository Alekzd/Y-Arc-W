import type { CustomSiteSearch } from './types'

export interface SiteSearch {
  name: string
  keyword: string
  /** `%s` is the query. */
  url: string
  favicon: string
}

export const MAX_CUSTOM_SITE_SEARCHES = 100
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** Prefix matches go to the first one. */
export const SITE_SEARCHES: SiteSearch[] = [
  { name: 'Amazon', keyword: 'amazon.com', url: 'https://www.amazon.com/s?k=%s', favicon: 'https://www.amazon.com/favicon.ico' },
  { name: 'Apple Music', keyword: 'music.apple.com', url: 'https://music.apple.com/us/search?term=%s', favicon: 'https://music.apple.com/favicon.ico' },
  { name: 'Asana', keyword: 'asana.com', url: 'https://app.asana.com/0/search?q=%s', favicon: 'https://asana.com/favicon.ico' },
  { name: 'Brave', keyword: 'search.brave.com', url: 'https://search.brave.com/search?q=%s', favicon: 'https://search.brave.com/favicon.ico' },
  {
    name: 'Dropbox',
    keyword: 'dropbox.com',
    url: 'https://www.dropbox.com/search/personal?&query=%s',
    favicon: 'https://cfl.dropboxstatic.com/static/metaserver/static/images/favicon-vfl8lUR9B.ico'
  },
  { name: 'DuckDuckGo', keyword: 'duckduckgo.com', url: 'https://duckduckgo.com/?q=%s', favicon: 'https://duckduckgo.com/favicon.ico' },
  { name: 'Ecosia', keyword: 'ecosia.org', url: 'https://www.ecosia.org/search?q=%s', favicon: 'https://www.ecosia.org/favicon.ico' },
  { name: 'Figma', keyword: 'figma.com', url: 'https://www.figma.com/files/search?q=%s', favicon: 'https://static.figma.com/app/icon/1/favicon.png' },
  { name: 'GitHub', keyword: 'github.com', url: 'https://github.com/search?q=%s', favicon: 'https://github.com/favicon.ico' },
  { name: 'Gmail', keyword: 'mail.google.com', url: 'https://mail.google.com/mail/ca/u/0/#apps/%s', favicon: 'https://mail.google.com/favicon.ico' },
  { name: 'Google', keyword: 'google.com', url: 'https://www.google.com/search?q=%s', favicon: 'https://www.google.com/favicon.ico' },
  {
    name: 'Google Calendar',
    keyword: 'calendar.google.com',
    url: 'https://calendar.google.com/calendar/u/0/r/search?q=%s',
    favicon: 'https://calendar.google.com/googlecalendar/images/favicons_2020q4/calendar_14.ico'
  },
  {
    name: 'Google Docs',
    keyword: 'docs.google.com',
    url: 'https://docs.google.com/document/u/0/?q=%s',
    favicon: 'https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico'
  },
  { name: 'Google Drive', keyword: 'drive.google.com', url: 'https://drive.google.com/drive/search?q=%s', favicon: 'https://drive.google.com/favicon.ico' },
  {
    name: 'Google Maps',
    keyword: 'maps.google.com',
    url: 'https://www.google.com/maps/search/%s',
    favicon: 'https://www.google.com/images/branding/product/ico/maps15_bnuw3a_32dp.ico'
  },
  { name: 'LinkedIn', keyword: 'linkedin.com', url: 'https://linkedin.com/search/results/all/?keywords=%s', favicon: 'https://www.linkedin.com/favicon.ico' },
  { name: 'Microsoft Bing', keyword: 'bing.com', url: 'https://www.bing.com/search?q=%s', favicon: 'https://www.bing.com/favicon.ico' },
  { name: 'Perplexity', keyword: 'perplexity.ai', url: 'https://www.perplexity.ai/search?q=%s', favicon: 'https://www.perplexity.ai/favicon.ico' },
  { name: 'PrivacyWall', keyword: 'privacywall.org', url: 'https://www.privacywall.org/search/secure/?q=%s', favicon: 'https://www.privacywall.org/favicon.ico' },
  { name: 'Qwant', keyword: 'qwant.com', url: 'https://www.qwant.com/?q=%s', favicon: 'https://www.qwant.com/favicon.ico' },
  { name: 'Reddit', keyword: 'reddit.com', url: 'https://www.reddit.com/search/?q=%s', favicon: 'https://reddit.com/favicon.ico' },
  { name: 'SoundCloud', keyword: 'soundcloud.com', url: 'https://soundcloud.com/search?q=%s', favicon: 'https://soundcloud.com/favicon.ico' },
  { name: 'Spotify', keyword: 'spotify.com', url: 'https://open.spotify.com/search/%s', favicon: 'https://www.scdn.co/i/_global/favicon.ico' },
  { name: 'Wikipedia', keyword: 'wikipedia.org', url: 'https://wikipedia.org/w/index.php?search=%s', favicon: 'https://en.wikipedia.org/favicon.ico' },
  { name: 'X', keyword: 'x.com', url: 'https://x.com/search?q=%s', favicon: 'https://x.com/favicon.ico' },
  { name: 'X', keyword: 'twitter.com', url: 'https://twitter.com/search?q=%s', favicon: 'https://x.com/favicon.ico' },
  { name: 'YouTube', keyword: 'youtube.com', url: 'https://www.youtube.com/results?search_query=%s', favicon: 'https://www.youtube.com/favicon.ico' }
]

export function cleanSiteKeyword(keyword: string): string {
  return keyword.trim().toLowerCase()
}

export function hasQueryPlaceholder(urlTemplate: string): boolean {
  return urlTemplate.includes('%s')
}

export function validateCustomSiteSearch(
  entry: unknown,
  existingKeywords?: ReadonlySet<string>
): { ok: true; value: CustomSiteSearch } | { ok: false; error: string } {
  if (!entry || typeof entry !== 'object') return { ok: false, error: 'Invalid entry' }
  const raw = entry as Record<string, unknown>
  if (typeof raw.keyword !== 'string' || typeof raw.name !== 'string' || typeof raw.urlTemplate !== 'string') {
    return { ok: false, error: 'Keyword, name, and URL template are required' }
  }
  if (CONTROL_CHARS.test(raw.keyword) || CONTROL_CHARS.test(raw.name) || CONTROL_CHARS.test(raw.urlTemplate)) {
    return { ok: false, error: 'Control characters are not allowed' }
  }
  const keyword = cleanSiteKeyword(raw.keyword)
  if (!keyword || keyword.length > 64 || /\s/.test(keyword)) {
    return { ok: false, error: 'Keyword must be 1–64 non-whitespace characters' }
  }
  if (existingKeywords?.has(keyword)) {
    return { ok: false, error: `Duplicate keyword "${keyword}"` }
  }
  const name = raw.name.trim()
  if (!name || name.length > 80) {
    return { ok: false, error: 'Name is required (max 80 characters)' }
  }
  const urlTemplate = raw.urlTemplate.trim()
  if (!urlTemplate || /\s/.test(urlTemplate)) {
    return { ok: false, error: 'URL cannot be empty or contain spaces' }
  }
  if (!/^https?:\/\//i.test(urlTemplate)) {
    return { ok: false, error: 'URL must start with http:// or https://' }
  }
  if (hasQueryPlaceholder(urlTemplate)) {
    const parsedA = URL.parse(urlTemplate.replaceAll('%s', 'alpha'))
    const parsedB = URL.parse(urlTemplate.replaceAll('%s', 'beta'))
    if (
      !parsedA ||
      !parsedB ||
      (parsedA.protocol !== 'http:' && parsedA.protocol !== 'https:') ||
      !parsedA.hostname ||
      parsedA.username ||
      parsedA.password ||
      parsedA.origin !== parsedB.origin
    ) {
      return { ok: false, error: 'URL template must be a valid http(s) URL with %s outside the origin and no credentials' }
    }
  } else {
    const parsed = URL.parse(urlTemplate)
    if (
      !parsed ||
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      return { ok: false, error: 'URL must be a valid http(s) address with no credentials' }
    }
  }
  return { ok: true, value: { keyword, name, urlTemplate } }
}

export function validCustomSiteSearches(value: unknown): CustomSiteSearch[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_CUSTOM_SITE_SEARCHES) return undefined
  const seen = new Set<string>()
  const clean: CustomSiteSearch[] = []
  for (const item of value) {
    const result = validateCustomSiteSearch(item, seen)
    if (!result.ok) return undefined
    seen.add(result.value.keyword)
    clean.push(result.value)
  }
  return clean
}

export function siteSearchOrigin(site: Pick<SiteSearch, 'keyword' | 'url'>): string {
  return URL.parse(site.url.replaceAll('%s', 'query'))?.origin ?? `https://${site.keyword}`
}

function toSiteSearch(entry: CustomSiteSearch): SiteSearch {
  return {
    name: entry.name,
    keyword: entry.keyword,
    url: entry.urlTemplate,
    favicon: `${siteSearchOrigin({ keyword: entry.keyword, url: entry.urlTemplate })}/favicon.ico`
  }
}

export function allSiteSearches(custom: readonly CustomSiteSearch[] = []): SiteSearch[] {
  if (!custom.length) return SITE_SEARCHES
  const seen = new Set<string>()
  const customSites: SiteSearch[] = []
  for (const entry of custom) {
    const res = validateCustomSiteSearch(entry, seen)
    if (!res.ok) continue
    seen.add(res.value.keyword)
    customSites.push(toSiteSearch(res.value))
  }
  return [...customSites, ...SITE_SEARCHES.filter((s) => !seen.has(s.keyword))]
}

/** A keyword it starts ("you" → youtube.com), else a name it starts; one letter only matches a whole name ("x"). */
export function matchSiteSearch(input: string, custom?: readonly CustomSiteSearch[]): SiteSearch | undefined {
  const text = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '')
  if (!text) return undefined
  if (custom?.some((c) => cleanSiteKeyword(c.keyword) === text && !hasQueryPlaceholder(c.urlTemplate))) return undefined
  const sites = (custom?.length ? allSiteSearches(custom) : SITE_SEARCHES).filter((s) => hasQueryPlaceholder(s.url))
  const exact = sites.find((s) => s.keyword === text || s.name.toLowerCase() === text)
  if (exact || text.length < 2) return exact
  return sites.find((s) => s.keyword.startsWith(text)) ?? sites.find((s) => s.name.toLowerCase().startsWith(text))
}

/** Matches `<custom-keyword> <query>` (for `%s` templates) or exact `<custom-keyword>` (for direct URL shortcuts). */
export function matchCustomSiteQuery(
  input: string,
  custom: readonly CustomSiteSearch[] = []
): { site: SiteSearch; query: string; url: string; direct?: boolean } | undefined {
  if (!custom.length) return undefined
  const trimmed = input.trim()
  if (!trimmed) return undefined
  if (!/\s/.test(trimmed)) {
    const key = cleanSiteKeyword(trimmed)
    const entry = custom.find((c) => cleanSiteKeyword(c.keyword) === key)
    const res = entry ? validateCustomSiteSearch(entry) : undefined
    if (!res?.ok || hasQueryPlaceholder(res.value.urlTemplate)) return undefined
    const site = toSiteSearch(res.value)
    return { site, query: '', url: res.value.urlTemplate, direct: true }
  }
  const match = /^(\S+)\s+([\s\S]+)$/.exec(trimmed)
  if (!match) return undefined
  const key = cleanSiteKeyword(match[1])
  const terms = match[2].trim()
  if (!key || !terms) return undefined
  const entry = custom.find((c) => cleanSiteKeyword(c.keyword) === key)
  const res = entry ? validateCustomSiteSearch(entry) : undefined
  if (!res?.ok || !hasQueryPlaceholder(res.value.urlTemplate)) return undefined
  const site = toSiteSearch(res.value)
  return { site, query: terms, url: siteSearchUrl(site, terms) }
}

export function siteSearchUrl(site: SiteSearch, query: string): string {
  return site.url.replaceAll('%s', encodeURIComponent(query.trim()))
}
