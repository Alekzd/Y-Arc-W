import { cleanAmbientSite } from './bends.ts'
import { CHROME_MODS, isChromeModId } from './ipc-types.ts'
import { validShortcuts } from './keymap.ts'
import { validRoutes } from './link-routes.ts'
import { validCustomSiteSearches } from './site-search.ts'
import type { Profile, Settings } from './types.ts'
import { SEARCH_ENGINES } from './url.ts'

export const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
] as const satisfies readonly { value: Settings['theme']; label: string }[]

export const CHROME_STYLES = [
  { value: 'charcoal', label: 'Dark Charcoal' },
  { value: 'space', label: 'Space Color' }
] as const satisfies readonly { value: NonNullable<Settings['chromeStyle']>; label: string }[]

export { CHROME_MODS as CHROME_MOD_ALLOWLIST }
export const MAX_AMBIENT_WEB_SITES = 100
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export function validChromeMods(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) return undefined
  const seen = new Set<string>()
  const clean: string[] = []
  for (const mod of value) {
    if (isChromeModId(mod) && !seen.has(mod)) {
      seen.add(mod)
      clean.push(mod)
    }
  }
  return clean
}

export function validAmbientWebSites(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) return undefined
  const seen = new Set<string>()
  const clean: string[] = []
  for (const raw of value) {
    if (CONTROL_CHARS.test(raw) || /[:/?#]/.test(raw)) continue
    const site = cleanAmbientSite(raw.trim().toLowerCase().replace(/^www\./, ''))
    if (!site || site.length > 253 || seen.has(site)) continue
    seen.add(site)
    clean.push(site)
    if (clean.length >= MAX_AMBIENT_WEB_SITES) break
  }
  return clean
}

export function effectiveArchiveHours(
  profile: Pick<Profile, 'archiveAfterHours'> | undefined,
  settings: Pick<Settings, 'archiveAfterHours'>
): number {
  const raw = profile?.archiveAfterHours ?? settings.archiveAfterHours
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
}

const ENUMS: Partial<Record<keyof Settings, readonly string[]>> = {
  theme: THEMES.map((theme) => theme.value),
  chromeStyle: CHROME_STYLES.map((style) => style.value),
  searchEngine: Object.keys(SEARCH_ENGINES)
}

export function validSettingsPatch(current: Settings, patch: unknown, mac: boolean): Partial<Settings> {
  const clean: Record<string, unknown> = {}
  if (!patch || typeof patch !== 'object') return clean
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'enabledChromeMods') {
      const mods = validChromeMods(value)
      if (mods) clean[key] = mods
      continue
    }
    if (key === 'ambientWebSites') {
      const sites = validAmbientWebSites(value)
      if (sites) clean[key] = sites
      continue
    }
    if (key === 'customSiteSearches') {
      const searches = validCustomSiteSearches(value)
      if (searches) clean[key] = searches
      continue
    }
    if (key === 'routePeekLinks') {
      if (typeof value === 'boolean') clean[key] = value
      continue
    }
    if (key === 'compactModePolicy') {
      if (value === 'sidebar' || value === 'top' || value === 'both') clean[key] = value
      continue
    }
    if (!Object.hasOwn(current, key)) continue
    const now = (current as unknown as Record<string, unknown>)[key]
    if (key === 'shortcuts') {
      const shortcuts = validShortcuts(value, mac)
      if (shortcuts) clean[key] = shortcuts
      continue
    }
    if (key === 'linkRoutes') {
      const routes = validRoutes(value)
      if (routes) clean[key] = routes
      continue
    }
    if (Array.isArray(now)) {
      if (Array.isArray(value) && value.every((v) => typeof v === 'string')) clean[key] = value
      continue
    }
    if (typeof value !== typeof now) continue
    if (typeof value === 'number' && !Number.isFinite(value)) continue
    if (key === 'agentPort' && !(Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535)) continue
    const allowed = ENUMS[key as keyof Settings]
    if (allowed && !allowed.includes(value as string)) continue
    clean[key] = value
  }
  return clean as Partial<Settings>
}
