import type { ThemePackV1 } from './chrome-theme.ts'

export const CHROME_MODS = ['compact-sidebar', 'superpins-grid', 'ghost-tabs', 'floating-findbar'] as const
export type ChromeModId = (typeof CHROME_MODS)[number]

const CHROME_MOD_SET: ReadonlySet<string> = new Set(CHROME_MODS)

export function isChromeModId(value: unknown): value is ChromeModId {
  return typeof value === 'string' && CHROME_MOD_SET.has(value)
}

export function sanitizeChromeMods(enabled?: readonly string[]): ChromeModId[] {
  if (!Array.isArray(enabled)) return []
  const seen = new Set<ChromeModId>()
  for (const mod of enabled) {
    if (isChromeModId(mod)) seen.add(mod)
  }
  return [...seen]
}

export interface ChromeModTarget {
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
}

export function applyChromeMods(
  enabled?: readonly string[],
  root: ChromeModTarget | null = typeof document !== 'undefined' ? document.documentElement : null
): void {
  if (!root) return
  const active = new Set(sanitizeChromeMods(enabled))
  for (const mod of CHROME_MODS) {
    const attr = `data-chrome-mod-${mod}`
    if (active.has(mod)) root.setAttribute(attr, 'on')
    else root.removeAttribute(attr)
  }
}

export type ThemePackImportResult = { ok: true; pack: ThemePackV1 } | { ok: false; error: string }
export type ThemePackApplyResult = { ok: true; pack: ThemePackV1 } | { ok: false; error: string }

export interface HistoryRow {
  url: string
  title: string
  time: number
  visitCount: number
  /** The device that made the visit: an id from `historyDevices`, '' for this computer. */
  device: string
  favicon?: string
}

/** A computer whose visits are in a profile's history. `id` is '' for this one. */
export interface HistoryDevice {
  id: string
  name: string
  platform: 'mac' | 'windows' | 'linux' | 'unknown'
}

export interface LittleState {
  url: string
  title: string
  favicon?: string
  loading: boolean
  barColor: string
  profileName: string
  /** The space "Open in" moves the page to. */
  spaceName: string
  /** Other spaces with this profile exist, so "Open in…" has a menu. */
  moreSpaces: boolean
}
