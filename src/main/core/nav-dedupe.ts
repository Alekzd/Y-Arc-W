export type MouseNavSource = 'app-command' | 'mouse-nav'
export type MouseNavDir = 'back' | 'forward'

export interface MouseNavEvent {
  source: MouseNavSource
  dir: MouseNavDir
  fromUrl?: string
  currentUrl?: string
  now?: number
}

interface NavRecord {
  source: MouseNavSource
  dir: MouseNavDir
  at: number
  fromUrl?: string
}

const SAME_SOURCE_BOUNCE_MS = 80
const CROSS_SOURCE_DEDUPE_MS = 500

function normUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  return URL.parse(url)?.href ?? url
}

/**
 * Deduplicates mouse back/forward navigation across Windows WM_APPCOMMAND (`app-command`)
 * and renderer `mouseup` side-button (`mouse-nav`) events, including when a heavy SPA
 * blocks the renderer main thread past a short fixed timer window.
 */
export class MouseNavDedupe {
  private last: NavRecord | undefined

  accept(ev: MouseNavEvent): boolean {
    const now = ev.now ?? Date.now()
    const from = normUrl(ev.fromUrl)
    const cur = normUrl(ev.currentUrl)
    if (ev.source === 'mouse-nav' && from && cur && from !== cur) return false
    const prev = this.last
    if (prev && prev.dir === ev.dir) {
      const elapsed = now - prev.at
      if (prev.source !== ev.source) {
        if (elapsed < CROSS_SOURCE_DEDUPE_MS) return false
        if (from && prev.fromUrl && from === prev.fromUrl) return false
      } else if (elapsed < SAME_SOURCE_BOUNCE_MS) {
        return false
      }
    }
    this.last = { source: ev.source, dir: ev.dir, at: now, fromUrl: from ?? cur }
    return true
  }
}
