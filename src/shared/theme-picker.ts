import type { ChromeStyle } from './bookmarks.ts'
import {
  DEFAULT_BACKDROP,
  DEFAULT_FALLBACK_COLOR,
  DEFAULT_GLASS_OPACITY,
  DEFAULT_GRADIENT_ANGLE,
  DEFAULT_GRAIN_OPACITY,
  DEFAULT_LIGHTNESS,
  THEME_PACK_ID_RE,
  normalizeHexColor,
  validateSpaceChromeTheme,
  type ChromeBackdrop,
  type ChromeGradientKind,
  type SpaceChromeTheme
} from './chrome-theme.ts'
import type { Space } from './types.ts'

export type HarmonyMode = 'complementary' | 'analogous' | 'triadic'
export const HARMONY_MODES: readonly HarmonyMode[] = ['complementary', 'analogous', 'triadic']

export interface ThemeDot {
  id: string
  color: string
  x: number
  y: number
}

export interface ThemePickerDraft {
  chromeStyle: ChromeStyle
  appearance: '' | 'light' | 'dark'
  gradientKind: ChromeGradientKind
  dots: ThemeDot[]
  angle: number
  intensity: number
  lightness: number
  glassOpacity: number
  backdrop: ChromeBackdrop
  packId?: string
}

export const ZEN_QUICK_SWATCHES: readonly string[] = [
  '#000000',
  '#141418',
  '#b85d6c',
  '#c47d4e',
  '#3e8f6b',
  '#357d8a',
  '#4f70b8',
  '#6c63b8',
  '#9460a8'
]

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0.5
}

function wrap01(value: number): number {
  if (!Number.isFinite(value)) return 0.5
  const mod = value % 1
  return mod < 0 ? mod + 1 : mod
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function hslToHex(hDeg: number, s: number, l: number): string {
  const h = ((hDeg % 360) + 360) % 360
  const sat = clamp(s, 0, 1)
  const lig = clamp(l, 0, 1)
  const c = (1 - Math.abs(2 * lig - 1)) * sat
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = lig - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) {
    r = c
    g = x
  } else if (h < 120) {
    r = x
    g = c
  } else if (h < 180) {
    g = c
    b = x
  } else if (h < 240) {
    g = x
    b = c
  } else if (h < 300) {
    r = x
    b = c
  } else {
    r = c
    b = x
  }
  const toHex = (channel: number) =>
    Math.round(clamp((channel + m) * 255, 0, 255))
      .toString(16)
      .padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const n = parseInt(hex.slice(1), 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return { h: h * 60, s, l }
}

export function colorFromCanvasPoint(x: number, y: number, darkMode = false): string {
  const cx = clamp01(x)
  const cy = clamp01(y)
  const hue = cx * 360
  if (darkMode) {
    const blackFade = cy > 0.76 ? 1 - (cy - 0.76) / 0.24 : 1
    const saturation = (0.52 - Math.abs(cy - 0.4) * 0.14) * blackFade
    const lightness = 0.62 - cy * 0.62
    return hslToHex(hue, saturation, lightness)
  }
  const saturation = 0.54 - Math.abs(cy - 0.45) * 0.16
  const lightness = 0.84 - cy * 0.72
  return hslToHex(hue, saturation, lightness)
}

export function pointFromHexColor(hex: string, darkMode = false): { x: number; y: number } {
  const normalized = normalizeHexColor(hex)
  if (!normalized) return { x: 0.5, y: 0.5 }
  const { h, l } = hexToHsl(normalized)
  const y = darkMode ? (0.62 - l) / 0.62 : (0.84 - l) / 0.72
  return {
    x: round(clamp01(h / 360)),
    y: round(clamp01(y))
  }
}

function nextDotId(existing: readonly ThemeDot[], preferred: number): string {
  const used = new Set(existing.map((dot) => dot.id))
  let index = preferred
  while (used.has(`dot-${index}`)) index++
  return `dot-${index}`
}

export function applyHarmony(dots: ThemeDot[], mode: HarmonyMode, darkMode = false): ThemeDot[] {
  if (dots.length === 0) return []
  const baseX = clamp01(dots[0].x)
  const baseY = clamp01(dots[0].y)
  const anchor: ThemeDot = {
    id: dots[0].id,
    x: round(baseX),
    y: round(baseY),
    color: normalizeHexColor(dots[0].color) ?? colorFromCanvasPoint(baseX, baseY, darkMode)
  }

  let offsets: { dx: number; y: number }[]
  if (mode === 'complementary') {
    const compY = clamp(baseY < 0.5 ? baseY + 0.18 : baseY - 0.18, 0.12, 0.88)
    offsets =
      dots.length >= 3
        ? [
            { dx: 0.5, y: baseY },
            { dx: 0.5, y: compY }
          ]
        : [{ dx: 0.5, y: baseY }]
  } else if (mode === 'analogous') {
    offsets =
      dots.length === 2
        ? [{ dx: 1 / 12, y: baseY }]
        : [
            { dx: 1 / 12, y: clamp(baseY - 0.06, 0.08, 0.92) },
            { dx: 11 / 12, y: clamp(baseY + 0.06, 0.08, 0.92) }
          ]
  } else {
    offsets = [
      { dx: 1 / 3, y: baseY },
      { dx: 2 / 3, y: baseY }
    ]
  }

  const result: ThemeDot[] = [anchor]
  for (let i = 0; i < offsets.length; i++) {
    const existing = dots[i + 1]
    const x = round(wrap01(baseX + offsets[i].dx))
    const y = round(clamp01(offsets[i].y))
    result.push({
      id: existing?.id ?? nextDotId(result, i + 2),
      x,
      y,
      color: colorFromCanvasPoint(x, y, darkMode)
    })
  }
  return result
}

export function intensityToGrainContrast(intensity: number): { grain: number; contrast: number } {
  const t = clamp01(intensity)
  return {
    grain: round(0.6 * t),
    contrast: round(0.9 + 0.2 * t)
  }
}

export function grainContrastToIntensity(grain?: number, contrast?: number): number {
  const hasGrain = typeof grain === 'number' && Number.isFinite(grain)
  const hasContrast = typeof contrast === 'number' && Number.isFinite(contrast)
  if (hasGrain && hasContrast) {
    const fromGrain = grain / 0.6
    const fromContrast = (contrast - 0.9) / 0.2
    return round(clamp01((fromGrain + fromContrast) / 2))
  }
  if (hasGrain) return round(clamp01(grain / 0.6))
  if (hasContrast) return round(clamp01((contrast - 0.9) / 0.2))
  return round(clamp01(DEFAULT_GRAIN_OPACITY / 0.6))
}

function normalizeDots(dots: readonly ThemeDot[], darkMode = false): ThemeDot[] {
  const source = dots.length > 0 ? dots.slice(0, 3) : [{ id: 'dot-1', color: DEFAULT_FALLBACK_COLOR, ...pointFromHexColor(DEFAULT_FALLBACK_COLOR, darkMode) }]
  return source.map((dot, idx) => {
    const x = round(clamp01(dot.x))
    const y = round(clamp01(dot.y))
    return {
      id: dot.id || `dot-${idx + 1}`,
      x,
      y,
      color: normalizeHexColor(dot.color) ?? colorFromCanvasPoint(x, y, darkMode)
    }
  })
}

export function draftToChromeTheme(draft: ThemePickerDraft): SpaceChromeTheme {
  const dots = normalizeDots(draft.dots, draft.appearance === 'dark')
  const angle = round(clamp(Number.isFinite(draft.angle) ? draft.angle : DEFAULT_GRADIENT_ANGLE, 0, 360), 1)
  const { grain, contrast } = intensityToGrainContrast(draft.intensity)
  const lightness = round(clamp(Number.isFinite(draft.lightness) ? draft.lightness : DEFAULT_LIGHTNESS, -0.5, 0.5))
  const glassOpacity = round(clamp(Number.isFinite(draft.glassOpacity) ? draft.glassOpacity : DEFAULT_GLASS_OPACITY, 0.2, 1))
  const backdrop: ChromeBackdrop = draft.backdrop === 'mica' || draft.backdrop === 'acrylic' ? draft.backdrop : DEFAULT_BACKDROP

  const rad = (angle * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)

  const fallbackColor = dots[0]?.color ?? DEFAULT_FALLBACK_COLOR
  const gradient =
    dots.length <= 1
      ? {
          kind: 'solid' as const,
          stops: [{ color: fallbackColor, pos: 0 }]
        }
      : {
          kind: (draft.gradientKind === 'solid' ? 'linear' : draft.gradientKind) as ChromeGradientKind,
          angle,
          stops: dots
            .map((dot) => ({
              color: dot.color,
              pos: round(clamp01((dot.x - 0.5) * cos + (dot.y - 0.5) * sin + 0.5))
            }))
            .sort((a, b) => a.pos - b.pos)
        }

  return {
    ...(draft.packId && THEME_PACK_ID_RE.test(draft.packId) ? { packId: draft.packId } : {}),
    gradient,
    grain,
    contrast,
    lightness,
    glassOpacity,
    backdrop,
    resolvedFallback: fallbackColor,
    picker: {
      dots: dots.map((dot) => ({ x: dot.x, y: dot.y }))
    }
  }
}

export function chromeThemeToDraft(
  space: Pick<Space, 'color' | 'color2' | 'appearance' | 'chromeTheme'>,
  chromeStyle: ChromeStyle,
  darkMode = false
): ThemePickerDraft {
  const effectiveDark = space.appearance ? space.appearance === 'dark' : darkMode
  const theme = space.chromeTheme ? validateSpaceChromeTheme(space.chromeTheme) : undefined
  const angle = theme?.gradient?.angle ?? DEFAULT_GRADIENT_ANGLE
  const stops = theme?.gradient?.stops ?? []
  const pickerDots = theme?.picker?.dots

  let dots: ThemeDot[]
  if (pickerDots && pickerDots.length > 0) {
    if (stops.length === pickerDots.length) {
      if (pickerDots.length === 1) {
        dots = [{ id: 'dot-1', x: pickerDots[0].x, y: pickerDots[0].y, color: stops[0].color }]
      } else {
        const rad = (angle * Math.PI) / 180
        const cos = Math.cos(rad)
        const sin = Math.sin(rad)
        const orderedStops = [...stops].sort((a, b) => a.pos - b.pos)
        const ranked = pickerDots
          .map((d, idx) => ({ idx, proj: (d.x - 0.5) * cos + (d.y - 0.5) * sin }))
          .sort((a, b) => a.proj - b.proj)
        const colors = new Array<string>(pickerDots.length)
        ranked.forEach((entry, rank) => {
          colors[entry.idx] = orderedStops[rank].color
        })
        dots = pickerDots.map((d, idx) => ({
          id: `dot-${idx + 1}`,
          x: d.x,
          y: d.y,
          color: colors[idx]
        }))
      }
    } else {
      dots = pickerDots.map((d, idx) => ({
        id: `dot-${idx + 1}`,
        x: d.x,
        y: d.y,
        color: stops[idx]?.color ?? colorFromCanvasPoint(d.x, d.y, effectiveDark)
      }))
    }
  } else if (stops.length > 0) {
    const sampled =
      stops.length <= 3 ? stops : [stops[0], stops[Math.floor(stops.length / 2)], stops[stops.length - 1]]
    dots = sampled.map((stop, idx) => ({
      id: `dot-${idx + 1}`,
      color: stop.color,
      ...pointFromHexColor(stop.color, effectiveDark)
    }))
  } else {
    const primary = normalizeHexColor(space.color) ?? DEFAULT_FALLBACK_COLOR
    const secondary = normalizeHexColor(space.color2)
    dots = secondary
      ? [
          { id: 'dot-1', color: primary, ...pointFromHexColor(primary, effectiveDark) },
          { id: 'dot-2', color: secondary, ...pointFromHexColor(secondary, effectiveDark) }
        ]
      : [{ id: 'dot-1', color: primary, ...pointFromHexColor(primary, effectiveDark) }]
  }

  const gradientKind: ChromeGradientKind =
    theme?.gradient?.kind ?? (dots.length > 1 ? 'linear' : 'solid')

  return {
    chromeStyle,
    appearance: space.appearance ?? '',
    gradientKind,
    dots: normalizeDots(dots, effectiveDark),
    angle,
    intensity: grainContrastToIntensity(theme?.grain, theme?.contrast),
    lightness: theme?.lightness ?? DEFAULT_LIGHTNESS,
    glassOpacity: theme?.glassOpacity ?? DEFAULT_GLASS_OPACITY,
    backdrop: theme?.backdrop ?? DEFAULT_BACKDROP,
    ...(theme?.packId ? { packId: theme.packId } : {})
  }
}
