import type { SearchEngine } from './types'

export const SEARCH_ENGINES: Record<SearchEngine, { name: string; url: string }> = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  kagi: { name: 'Kagi', url: 'https://kagi.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' }
}

export function searchUrl(query: string, engine: SearchEngine): string {
  return SEARCH_ENGINES[engine].url.replace('%s', encodeURIComponent(query))
}

export function isYouTubeUrl(url: string): boolean {
  const parsed = URL.parse(url)
  return !!parsed && /^https?:$/.test(parsed.protocol) && /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(parsed.hostname)
}

export function isShortFormVideoUrl(url: string): boolean {
  const parsed = URL.parse(url)
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return false
  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname.toLowerCase()
  if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(host) && path.startsWith('/shorts')) return true
  if (/(^|\.)tiktok\.com$/.test(host)) return true
  if (/(^|\.)instagram\.com$/.test(host) && (path.startsWith('/reel') || path.startsWith('/reels'))) return true
  if (/(^|\.)(facebook\.com|fb\.watch)$/.test(host) && (host.endsWith('fb.watch') || path.startsWith('/reel'))) return true
  if (/(^|\.)google\.[a-z.]+$/.test(host) && path.startsWith('/search')) return true
  return false
}

export const DOWNLOADS_URL = 'yarc://downloads'

export function isDownloadsUrl(url: string | undefined): boolean {
  return !!url && /^(?:chrome|yarc):\/\/downloads(?:\/|\?|$)/i.test(url.trim())
}

const SCHEME = /^(https?|file|about|chrome|chrome-extension|yarc|view-source|data|blob|mailto):/i
const LOCAL = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i
const DOMAIN = /^([a-z0-9-]+\.)+[a-z][a-z0-9-]{1,62}(:\d+)?([/?#].*)?$/i

export function originOf(url: string): string {
  return URL.parse(url)?.origin ?? ''
}

export function toUrl(input: string): string | undefined {
  const text = input.trim()
  if (!text || /\s/.test(text)) return undefined
  if (SCHEME.test(text)) return text
  if (LOCAL.test(text)) return `http://${text}`
  if (DOMAIN.test(text)) return `https://${text}`
  return undefined
}

export function resolveInput(input: string, engine: SearchEngine): string {
  return toUrl(input) ?? searchUrl(input.trim(), engine)
}

const TRACKING = /^(utm_\w+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_[ce]id|igsh(id)?|twclid|ttclid|li_fat_id|yclid|_hsenc|_hsmi|mkt_tok|srsltid|ref_src)$/i
const TRACKING_ON: [host: RegExp, key: RegExp][] = [
  [/(^|\.)(youtube\.com|youtu\.be|spotify\.com)$/, /^si$/],
  [/(^|\.)(x\.com|twitter\.com)$/, /^[st]$/]
]

/** Filters the raw query so the parameters that stay keep their exact encoding. */
export function withoutTracking(url: string): string {
  const u = URL.parse(url)
  if (!u) return url
  const onHost = TRACKING_ON.find(([host]) => host.test(u.hostname))?.[1]
  const params = u.search.slice(1).split('&')
  const kept = params.filter((p) => {
    const key = p.split('=')[0]
    return !TRACKING.test(key) && !onHost?.test(key)
  })
  if (kept.length === params.length) return url
  u.search = kept.join('&')
  return u.href
}

export function hostOf(url: string): string {
  return URL.parse(url)?.hostname.replace(/^www\./, '') ?? ''
}

const VIEW_SOURCE = 'view-source:'

/** The address a tab keeps once it navigated: Chromium reports a page's source by the page's own address. */
export function addressAfterNavigation(kept: string, reported: string): string {
  return kept.startsWith(VIEW_SOURCE) && !reported.startsWith(VIEW_SOURCE) ? VIEW_SOURCE + reported : reported
}
