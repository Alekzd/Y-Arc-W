import type { ID } from './types.ts'

export type ClearBrowsingDataKind = 'cache' | 'cookies' | 'siteData' | 'history'

export interface ClearBrowsingDataRequest {
  profileId: ID
  cache: boolean
  cookies: boolean
  siteData: boolean
  history: boolean
  /** Optional strict http(s) origin (e.g. "https://example.com") to scope clearing to a single site. */
  origin?: string
}

export interface ClearBrowsingDataResult {
  ok: boolean
  cleared: ClearBrowsingDataKind[]
  error?: string
}

export type ClearDataType = 'cache' | 'cookies' | 'fileSystems' | 'indexedDB' | 'localStorage' | 'serviceWorkers' | 'webSQL'

/**
 * Normalizes an optional site origin for scoped clearing.
 * - `undefined` / blank string -> `undefined` (whole profile)
 * - valid `http:` / `https:` URL without credentials -> canonical `origin`
 * - anything else (non-string, `file:`, `chrome-extension:`, credentials, malformed) -> `null` (invalid)
 */
export function normalizeClearOrigin(raw: unknown): string | undefined | null {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const parsed = URL.parse(trimmed)
  if (!parsed) return null
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!parsed.hostname || parsed.username || parsed.password) return null
  return parsed.origin
}

const LOCAL_HOST_RE = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?([/?#].*)?$/i
const DOMAIN_HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(:\d+)?([/?#].*)?$/i

/**
 * Parses a user-typed website or full http(s) URL into a canonical `http(s)` origin.
 * Accepts bare domains (`github.com`), localhost/IP (`localhost:3000`), or full URLs.
 * Returns `undefined` for empty input, or `null` for invalid/disallowed schemes.
 */
export function parseClearSiteInput(raw: unknown): string | undefined | null {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (/\s/.test(trimmed)) return null
  if (LOCAL_HOST_RE.test(trimmed)) return normalizeClearOrigin(`http://${trimmed}`)
  if (DOMAIN_HOST_RE.test(trimmed)) return normalizeClearOrigin(`https://${trimmed}`)
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return normalizeClearOrigin(trimmed)
  return null
}

/** Matches a Chromium cookie domain (with or without leading dot) against a target hostname. */
export function cookieMatchesHost(cookieDomain: string | undefined, hostname: string): boolean {
  const target = hostname.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
  if (!target || typeof cookieDomain !== 'string') return false
  const normalized = cookieDomain.trim().toLowerCase().replace(/^\.+/, '').replace(/\.$/, '').replace(/^\[|\]$/g, '')
  if (!normalized) return false
  return target === normalized || target.endsWith(`.${normalized}`)
}

export function buildClearDataTypes(req: Pick<ClearBrowsingDataRequest, 'cache' | 'cookies' | 'siteData'>): ClearDataType[] {
  const types: ClearDataType[] = []
  if (req.cache) types.push('cache')
  if (req.cookies) types.push('cookies')
  if (req.siteData) types.push('localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL')
  return types
}

export function validateClearBrowsingDataRequest(
  raw: unknown,
  validProfileIds: ReadonlySet<ID>
): { ok: true; value: ClearBrowsingDataRequest } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid clear browsing data request.' }
  }
  const input = raw as Record<string, unknown>
  const profileId = typeof input.profileId === 'string' ? input.profileId.trim() : ''
  if (!profileId || !validProfileIds.has(profileId)) {
    return { ok: false, error: 'Unknown profile selected.' }
  }
  if (
    typeof input.cache !== 'boolean' ||
    typeof input.cookies !== 'boolean' ||
    typeof input.siteData !== 'boolean' ||
    typeof input.history !== 'boolean'
  ) {
    return { ok: false, error: 'Each data type option must be a boolean.' }
  }
  const origin = normalizeClearOrigin(input.origin)
  if (origin === null) {
    return { ok: false, error: 'Site scope must be a valid http(s) origin.' }
  }
  if (!input.cache && !input.cookies && !input.siteData && !input.history) {
    return { ok: false, error: 'Select at least one data type to clear.' }
  }
  if (origin && input.history) {
    return { ok: false, error: 'History can only be cleared for an entire profile.' }
  }
  return {
    ok: true,
    value: {
      profileId,
      cache: input.cache,
      cookies: input.cookies,
      siteData: input.siteData,
      history: input.history,
      ...(origin ? { origin } : undefined)
    }
  }
}

export function formatClearedSummary(cleared: readonly ClearBrowsingDataKind[], targetLabel: string): string {
  const labels: Record<ClearBrowsingDataKind, string> = {
    cache: 'cache',
    cookies: 'cookies',
    siteData: 'site storage',
    history: 'history'
  }
  const list = cleared.map((kind) => labels[kind]).join(', ')
  return `Cleared ${list} for ${targetLabel}.`
}
