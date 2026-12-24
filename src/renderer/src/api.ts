import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Action } from '../../shared/actions'
import { resolveSpaceChromeTheme, type ResolvedChromeTheme } from '../../shared/chrome-theme'
import { TOAST_MS, type ArcApi } from '../../shared/ipc'
import { applyChromeMods } from '../../shared/ipc-types'
import { SIDEBAR_CSS_LENGTHS } from '../../shared/sidebar-geometry'
import { bindingLabel, type CommandId, type Shortcuts } from '../../shared/keymap'
import { appearanceOf } from '../../shared/sea'
import { findItem } from '../../shared/tree'
import type { AppState, OverlayMode, Space } from '../../shared/types'

declare global {
  interface Window {
    arc: ArcApi
  }
}

export const arc = window.arc
export const isMac = arc.platform === 'darwin'
document.documentElement.dataset.platform = arc.platform
for (const [name, pixels] of Object.entries(SIDEBAR_CSS_LENGTHS)) document.documentElement.style.setProperty(name, `${pixels}px`)
export const dispatch = (a: Action) => void arc.dispatch(a)
export const openMenu = (action: Action) => (event: { preventDefault(): void }) => {
  event.preventDefault()
  dispatch(action)
}

let shortcuts: Shortcuts = {}
export const shortcutLabel = (id: CommandId): string => bindingLabel(id, isMac, shortcuts)

function useIpcValue<T>(
  subscribe: (cb: (value: T) => void) => () => void,
  fetch: () => Promise<T | undefined>,
  onValue: (value: T) => void,
  onCleanup?: () => void
): void {
  const handlersRef = useRef({ onValue, onCleanup })
  handlersRef.current = { onValue, onCleanup }
  useEffect(() => {
    let alive = true
    let pushed = false
    const off = subscribe((value) => {
      pushed = true
      handlersRef.current.onValue(value)
    })
    void fetch().then((value) => {
      if (!alive || pushed || value === undefined) return
      handlersRef.current.onValue(value)
    })
    return () => {
      alive = false
      handlersRef.current.onCleanup?.()
      off()
    }
  }, [])
}

export function useAppState(): AppState | undefined {
  const [state, setState] = useState<AppState>()
  useIpcValue(
    (cb) => arc.onState(cb),
    () => arc.getState(),
    (s) => {
      shortcuts = s.settings.shortcuts
      setState(s)
    }
  )
  return state
}

/** `opened` increments when the overlay kind changes or when CommandBar / FindBar re-opens (e.g. Ctrl+T <-> Ctrl+L, repeat Ctrl+F), without remounting stateful panels like ThemePicker or Settings on re-emit. */
export function useOverlayMode(): { mode: OverlayMode; opened: number } {
  const [current, setCurrent] = useState<{ mode: OverlayMode; opened: number }>({ mode: { kind: 'none' }, opened: 0 })
  useIpcValue(
    (cb) => arc.onOverlay(cb),
    () => arc.getOverlay(),
    (mode) =>
      setCurrent((c) => ({
        mode,
        opened: c.opened + Number(mode.kind !== c.mode.kind || mode.kind === 'command' || mode.kind === 'find')
      }))
  )
  return current
}

export function useToast(): string | undefined {
  const [text, setText] = useState<string>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useIpcValue(
    (cb) => arc.onToast(cb),
    () => arc.getToast(),
    (sent) => {
      if (!sent) return
      setText(sent)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setText(undefined), TOAST_MS)
    },
    () => clearTimeout(timer.current)
  )
  return text
}

export function useRafValue<T>(commit: (value: T) => void) {
  const raf = useRef<number>(undefined)
  const pending = useRef<{ value: T }>(undefined)
  const commitRef = useRef(commit)
  commitRef.current = commit
  const cancel = useCallback(() => {
    if (raf.current !== undefined) {
      cancelAnimationFrame(raf.current)
      raf.current = undefined
    }
    pending.current = undefined
  }, [])
  const flush = useCallback(() => {
    if (raf.current !== undefined) {
      cancelAnimationFrame(raf.current)
      raf.current = undefined
    }
    if (pending.current) {
      const { value } = pending.current
      pending.current = undefined
      commitRef.current(value)
    }
  }, [])
  const schedule = useCallback((value: T) => {
    pending.current = { value }
    if (raf.current === undefined) {
      raf.current = requestAnimationFrame(() => {
        raf.current = undefined
        if (!pending.current) return
        const { value: next } = pending.current
        pending.current = undefined
        commitRef.current(next)
      })
    }
  }, [])
  useEffect(() => cancel, [cancel])
  return { schedule, flush, cancel }
}

export function useChromeMods(enabled?: readonly string[]): void {
  const key = enabled?.join('\0') ?? ''
  const lastKey = useRef<string>(undefined)
  useEffect(() => {
    if (lastKey.current === key) return
    lastKey.current = key
    applyChromeMods(enabled)
  }, [key])
}

export function activeSpace(state: AppState): Space {
  return state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0]
}

export function activeTab(state: AppState, space = activeSpace(state)) {
  const activeId = space.activeItemId
  const live = state.peek ?? (activeId ? state.live[activeId] : undefined)
  const item = activeId ? findItem(state, activeId)?.item : undefined
  return {
    item,
    live,
    url: live?.url ?? item?.url ?? '',
    title: live?.title ?? item?.title ?? ''
  }
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')
let spaceAppearance: Space['appearance']

function applyAppearance(): void {
  const next = spaceAppearance ?? (systemDark.matches ? 'dark' : 'light')
  if (document.documentElement.dataset.appearance !== next) {
    document.documentElement.dataset.appearance = next
  }
}
applyAppearance()
systemDark.addEventListener('change', applyAppearance)

function applyResolvedChromeTheme(resolved: ResolvedChromeTheme, hasCustomTheme: boolean, isMultistop: boolean): void {
  const rootStyle = document.documentElement.style
  for (const [key, value] of Object.entries(resolved.cssVars)) rootStyle.setProperty(key, value)
  if (document.documentElement.dataset.backdrop !== resolved.backdrop) {
    document.documentElement.dataset.backdrop = resolved.backdrop
  }
  document.body.classList.toggle('has-custom-theme', hasCustomTheme)
  document.body.classList.toggle('has-radial-theme', hasCustomTheme && resolved.gradientCss.startsWith('radial-gradient'))
  document.body.classList.toggle('has-multistop-theme', hasCustomTheme && isMultistop)
}

export function useChromeTheme(state: AppState | undefined): { space: Space | undefined; charcoal: boolean } {
  const [isSystemDark, setIsSystemDark] = useState(systemDark.matches)
  const space = state ? activeSpace(state) : undefined
  const chromeStyle = state?.settings.chromeStyle ?? 'charcoal'
  const charcoal = chromeStyle === 'charcoal'
  const themeAppearance = state?.settings.theme === 'light' ? 'light' : state?.settings.theme === 'dark' ? 'dark' : undefined
  const effectiveDark = themeAppearance ? themeAppearance === 'dark' : isSystemDark
  const resolved = state && space ? (state.resolvedChromeTheme ?? resolveSpaceChromeTheme(space, chromeStyle, effectiveDark)) : undefined
  const appearance = charcoal
    ? themeAppearance
    : space
      ? (appearanceOf(space) ?? state?.resolvedChromeTheme?.appearance ?? resolved?.appearance)
      : undefined
  const hasCustomTheme = !charcoal && !!space?.chromeTheme?.gradient
  const isMultistop =
    hasCustomTheme &&
    space?.chromeTheme?.gradient?.kind !== 'solid' &&
    (space?.chromeTheme?.gradient?.stops.length ?? 0) > 3
  const themeKey = useMemo(() => {
    if (!resolved || !space) return ''
    const isRadial = hasCustomTheme && resolved.gradientCss.startsWith('radial-gradient')
    const vars = Object.entries(resolved.cssVars).map(([k, v]) => `${k}:${v}`).join(';')
    return `${resolved.backdrop}|${hasCustomTheme ? 1 : 0}|${isRadial ? 1 : 0}|${isMultistop ? 1 : 0}|${vars}`
  }, [resolved, space, hasCustomTheme, isMultistop])
  const lastThemeKey = useRef('')

  useEffect(() => {
    const onChange = () => setIsSystemDark(systemDark.matches)
    systemDark.addEventListener('change', onChange)
    return () => systemDark.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    if (document.documentElement.dataset.chrome !== chromeStyle) {
      document.documentElement.dataset.chrome = chromeStyle
    }
  }, [chromeStyle])
  useEffect(() => {
    if (!space?.color) return
    document.documentElement.style.setProperty('--space', space.color)
    document.documentElement.style.setProperty('--space-2', space.color2 ?? space.color)
  }, [space?.color, space?.color2])
  useEffect(() => {
    const seaSpace = !charcoal && space?.background === 'sea'
    if (document.body.classList.contains('sea-space') !== seaSpace) {
      document.body.classList.toggle('sea-space', seaSpace)
    }
  }, [space?.background, charcoal])
  useEffect(() => {
    spaceAppearance = appearance
    applyAppearance()
  }, [appearance])
  useEffect(() => {
    if (!themeKey || !resolved || !space || lastThemeKey.current === themeKey) return
    lastThemeKey.current = themeKey
    applyResolvedChromeTheme(resolved, hasCustomTheme, isMultistop)
  }, [themeKey])
  return { space, charcoal }
}

export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ')
}

const SVG_DRAWABLE_RE = /<(?:path|rect|circle|polygon|ellipse|line|polyline|text|image|use)(?=[\s/>])/i

export function faviconFor(favicon?: string): string | undefined {
  if (!favicon) return undefined
  const trimmed = favicon.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('chrome://')) return undefined
  if (lower.startsWith('data:image/')) {
    const commaIdx = trimmed.indexOf(',')
    if (commaIdx === -1) return undefined
    const meta = lower.slice(0, commaIdx)
    const payload = trimmed.slice(commaIdx + 1).trim()
    if (!payload) return undefined
    const isBase64 = meta.includes(';base64')
    if (isBase64 && payload.replace(/=+$/, '').length === 0) return undefined
    if (meta.startsWith('data:image/svg+xml')) {
      let svg: string
      if (isBase64) {
        try {
          svg = atob(payload)
        } catch {
          return undefined
        }
      } else {
        try {
          svg = decodeURIComponent(payload)
        } catch {
          svg = payload
        }
      }
      if (!SVG_DRAWABLE_RE.test(svg)) return undefined
    }
  }
  return favicon
}

export function displayHost(url: string): string {
  const normalized = url.startsWith('blob:') ? url.slice(5) : url
  const u = URL.parse(normalized)
  if (!u || u.protocol === 'about:') return url
  return u.hostname.replace(/^www\./, '') || url
}
