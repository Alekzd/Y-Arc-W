export type MouseNavSource = 'app-command' | 'mouse-nav' | 'native-swipe' | 'wheel-swipe' | 'keyboard'
export type MouseNavDir = 'back' | 'forward'

export interface MouseNavEvent {
  source: MouseNavSource
  dir: MouseNavDir
  fromUrl?: string
  currentUrl?: string
  occurredAt?: number
  now?: number
}

interface NavRecord {
  source: MouseNavSource
  dir: MouseNavDir
  at: number
}

const SAME_SOURCE_BOUNCE_MS = 80
const CROSS_SOURCE_DEDUPE_MS = 500
const KEY_ECHO_MS = 100

function normUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  return URL.parse(url)?.href ?? url
}

/**
 * A single gesture can reach the window as a native command and the page as a
 * wheel, key or mouse event. Compare their input times even if renderer IPC stalls.
 */
export class MouseNavDedupe {
  private last: NavRecord | undefined

  accept(ev: MouseNavEvent): boolean {
    const now = ev.now ?? Date.now()
    const from = normUrl(ev.fromUrl)
    const cur = normUrl(ev.currentUrl)
    if (ev.source === 'mouse-nav' && from && cur && from !== cur) return false
    // A stalled renderer can deliver mouseup after a newer navigation, even at the same URL.
    const at = ev.occurredAt ?? now
    const prev = this.last
    if (prev && at < prev.at - SAME_SOURCE_BOUNCE_MS) return false
    if (prev && prev.dir === ev.dir) {
      const elapsed = at - prev.at
      if (prev.source !== ev.source) {
        const keyboard = ev.source === 'keyboard' || prev.source === 'keyboard'
        if (elapsed < (keyboard ? KEY_ECHO_MS : CROSS_SOURCE_DEDUPE_MS)) return false
      } else if (ev.source !== 'keyboard' && elapsed < SAME_SOURCE_BOUNCE_MS) {
        return false
      }
    }
    this.last = { source: ev.source, dir: ev.dir, at }
    return true
  }
}
