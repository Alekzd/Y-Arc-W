import type { ChromeStyle } from './bookmarks.ts'
import type { Space } from './types.ts'

export type ChromeBackdrop = 'none' | 'mica' | 'acrylic'
export type ChromeGradientKind = 'solid' | 'linear' | 'radial'
export type SeaPhase = 'sunrise' | 'dawn' | 'night'

export interface ChromeGradientStop {
  color: string
  pos: number
}

export interface ChromeGradient {
  kind: ChromeGradientKind
  angle?: number
  stops: ChromeGradientStop[]
}

export interface SpaceChromeTheme {
  packId?: string
  gradient?: ChromeGradient
  lightness?: number
  contrast?: number
  grain?: number
  glassOpacity?: number
  backdrop?: ChromeBackdrop
  resolvedFallback?: string
  picker?: { dots: { x: number; y: number }[] }
}

export interface ThemePackV1 {
  schemaVersion: 1
  id: string
  version: string
  name: string
  theme: SpaceChromeTheme
  defaultMods?: string[]
}

export interface CuratedChromeTheme {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly color2: string
  readonly appearance: 'light' | 'dark'
  readonly chromeStyle: ChromeStyle
  readonly chromeTheme: SpaceChromeTheme
}

export interface AppliedCuratedChromeTheme {
  color: string
  color2: string
  appearance: 'light' | 'dark'
  chromeStyle: ChromeStyle
  chromeTheme: SpaceChromeTheme
}

export interface ResolvedChromeTheme {
  gradientCss: string
  fallbackColor: string
  grainOpacity: number
  glassOpacity: number
  lightness: number
  contrast: number
  backdrop: ChromeBackdrop
  appearance: 'light' | 'dark'
  cssVars: {
    '--space-gradient': string
    '--space-grain-opacity': string
    '--space-glass-opacity': string
    '--space-lightness': string
    '--space-contrast': string
    '--sg-angle': string
    '--sg-c0': string
    '--sg-c1': string
    '--sg-c2': string
    '--sg-p0': string
    '--sg-p1': string
    '--sg-p2': string
  }
}

const CHROME_BACKDROPS = ['none', 'mica', 'acrylic'] as const satisfies readonly ChromeBackdrop[]
const CHROME_GRADIENT_KINDS = ['solid', 'linear', 'radial'] as const satisfies readonly ChromeGradientKind[]
const SEA_PHASES = ['sunrise', 'dawn', 'night'] as const satisfies readonly SeaPhase[]
const NUMERIC_BOUNDS: readonly [key: 'lightness' | 'contrast' | 'grain' | 'glassOpacity', min: number, max: number][] = [
  ['lightness', -0.5, 0.5],
  ['contrast', 0.5, 1.5],
  ['grain', 0, 1],
  ['glassOpacity', 0.2, 1]
]

export const DEFAULT_GRAIN_OPACITY = 0.22
export const DEFAULT_GLASS_OPACITY = 1
export const DEFAULT_LIGHTNESS = 0
export const DEFAULT_CONTRAST = 1
export const DEFAULT_GRADIENT_ANGLE = 160
export const DEFAULT_BACKDROP: ChromeBackdrop = 'none'
export const DEFAULT_FALLBACK_COLOR = '#7c6cf2'

export const MIN_GRADIENT_STOPS = 1
export const MAX_GRADIENT_STOPS = 6

export const THEME_PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const HEX_COLOR = /^#[0-9a-f]{6}$/i
const SAFE_ID = /^[a-zA-Z0-9._-]{1,128}$/
const SAFE_VERSION = /^[a-zA-Z0-9._+-]{1,64}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const LEGACY_GRADIENT_CSS = 'linear-gradient(160deg, var(--bg) 0%, var(--bg-2) 100%)'
const DARK_CHARCOAL_HEX = '#09090b'
const LIGHT_CHARCOAL_HEX = '#ebecf0'
const LIGHT_TEXT_HEX = '#1d1b22'
const DARK_TEXT_HEX = '#f1eff6'
const MIN_TEXT_CONTRAST = 4.5

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasPrototypePollution(value: unknown, seen = new Set<unknown>()): boolean {
  if (!value || typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    return value.some((item) => hasPrototypePollution(item, seen))
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true
    const child = (value as Record<string, unknown>)[key]
    if (hasPrototypePollution(child, seen)) return true
  }
  return false
}

function isSafeHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value)
}

export function normalizeHexColor(value: unknown): string | undefined {
  return isSafeHexColor(value) ? value.toLowerCase() : undefined
}

export function validateSeaPhase(raw: unknown): SeaPhase | undefined {
  if (typeof raw !== 'string') return undefined
  return (SEA_PHASES as readonly string[]).includes(raw) ? (raw as SeaPhase) : undefined
}

export function validateSpaceChromeTheme(raw: unknown): SpaceChromeTheme | undefined {
  if (!isPlainRecord(raw) || hasPrototypePollution(raw)) return undefined

  const out: SpaceChromeTheme = {}

  if (raw.packId !== undefined) {
    if (typeof raw.packId !== 'string' || !THEME_PACK_ID_RE.test(raw.packId)) return undefined
    out.packId = raw.packId
  }

  if (raw.gradient !== undefined) {
    if (!isPlainRecord(raw.gradient)) return undefined
    const kind = raw.gradient.kind
    if (typeof kind !== 'string' || !(CHROME_GRADIENT_KINDS as readonly string[]).includes(kind)) return undefined
    const rawStops = raw.gradient.stops
    if (!Array.isArray(rawStops) || rawStops.length < MIN_GRADIENT_STOPS) return undefined

    const stops: ChromeGradientStop[] = []
    for (const item of rawStops.slice(0, MAX_GRADIENT_STOPS)) {
      if (!isPlainRecord(item)) return undefined
      const color = normalizeHexColor(item.color)
      if (!color) return undefined
      if (typeof item.pos !== 'number' || !Number.isFinite(item.pos)) return undefined
      stops.push({ color, pos: round(clamp(item.pos, 0, 1)) })
    }

    const gradient: ChromeGradient = {
      kind: kind as ChromeGradientKind,
      stops
    }

    if (raw.gradient.angle !== undefined) {
      if (typeof raw.gradient.angle !== 'number' || !Number.isFinite(raw.gradient.angle)) return undefined
      gradient.angle = round(clamp(raw.gradient.angle, 0, 360), 1)
    }

    out.gradient = gradient
  }

  for (const [key, min, max] of NUMERIC_BOUNDS) {
    const val = raw[key]
    if (val !== undefined) {
      if (typeof val !== 'number' || !Number.isFinite(val)) return undefined
      out[key] = round(clamp(val, min, max))
    }
  }

  if (raw.backdrop !== undefined) {
    if (typeof raw.backdrop !== 'string' || !(CHROME_BACKDROPS as readonly string[]).includes(raw.backdrop)) return undefined
    out.backdrop = raw.backdrop as ChromeBackdrop
  }

  if (raw.resolvedFallback !== undefined) {
    const fallback = normalizeHexColor(raw.resolvedFallback)
    if (!fallback) return undefined
    out.resolvedFallback = fallback
  }

  if (raw.picker !== undefined) {
    if (!isPlainRecord(raw.picker) || !Array.isArray(raw.picker.dots)) return undefined
    const dots: { x: number; y: number }[] = []
    for (const item of raw.picker.dots.slice(0, 3)) {
      if (!isPlainRecord(item)) return undefined
      if (typeof item.x !== 'number' || !Number.isFinite(item.x)) return undefined
      if (typeof item.y !== 'number' || !Number.isFinite(item.y)) return undefined
      dots.push({ x: round(clamp(item.x, 0, 1)), y: round(clamp(item.y, 0, 1)) })
    }
    out.picker = { dots }
  }

  return Object.keys(out).length > 0 ? out : undefined
}

export function validateThemePackV1(raw: unknown): ThemePackV1 | undefined {
  if (!isPlainRecord(raw) || hasPrototypePollution(raw)) return undefined
  if (raw.schemaVersion !== 1) return undefined
  if (typeof raw.id !== 'string' || !THEME_PACK_ID_RE.test(raw.id)) return undefined
  if (typeof raw.version !== 'string' || !SAFE_VERSION.test(raw.version)) return undefined
  if (typeof raw.name !== 'string') return undefined
  const name = raw.name.trim()
  if (name.length === 0 || name.length > 120) return undefined

  const theme = validateSpaceChromeTheme(raw.theme)
  if (!theme) return undefined

  const pack: ThemePackV1 = {
    schemaVersion: 1,
    id: raw.id,
    version: raw.version,
    name,
    theme
  }

  if (raw.defaultMods !== undefined) {
    if (!Array.isArray(raw.defaultMods) || raw.defaultMods.length > 32) return undefined
    const mods: string[] = []
    for (const mod of raw.defaultMods) {
      if (typeof mod !== 'string' || !SAFE_ID.test(mod)) return undefined
      mods.push(mod)
    }
    pack.defaultMods = mods
  }

  return pack
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((c) => Math.round(clamp(c, 0, 255)).toString(16).padStart(2, '0')).join('')}`
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(hexA: string, hexB: string): number {
  const a = relativeLuminance(hexA)
  const b = relativeLuminance(hexB)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

function adjustHexColor(hex: string, lightness: number, contrast: number): string {
  const [r, g, b] = hexToRgb(hex)
  const shift = lightness * 255
  const adjust = (channel: number) => clamp((channel - 128) * contrast + 128 + shift, 0, 255)
  return rgbToHex(adjust(r), adjust(g), adjust(b))
}

function blendHex(hex: string, target: [number, number, number], ratio: number): string {
  const [r, g, b] = hexToRgb(hex)
  const t = clamp(ratio, 0, 1)
  return rgbToHex(r + (target[0] - r) * t, g + (target[1] - g) * t, b + (target[2] - b) * t)
}

function ensureContrastForAppearance(hex: string, appearance: 'light' | 'dark'): string {
  const fg = appearance === 'dark' ? DARK_TEXT_HEX : LIGHT_TEXT_HEX
  if (contrastRatio(hex, fg) >= MIN_TEXT_CONTRAST) return hex
  const target: [number, number, number] = appearance === 'dark' ? [18, 17, 22] : [244, 242, 251]
  let low = 0
  let high = 1
  let best = blendHex(hex, target, 1)
  for (let i = 0; i < 8; i++) {
    const mid = (low + high) / 2
    const candidate = blendHex(hex, target, mid)
    if (contrastRatio(candidate, fg) >= MIN_TEXT_CONTRAST) {
      best = candidate
      high = mid
    } else {
      low = mid
    }
  }
  return best
}

function formatStopColor(hex: string, glassOpacity: number): string {
  if (glassOpacity >= 0.999) return hex
  const [r, g, b] = hexToRgb(hex)
  return `rgb(${r} ${g} ${b} / ${round(glassOpacity)})`
}

function averageHex(hexes: string[]): string {
  if (hexes.length === 0) return DEFAULT_FALLBACK_COLOR
  let r = 0
  let g = 0
  let b = 0
  for (const hex of hexes) {
    const [cr, cg, cb] = hexToRgb(hex)
    r += cr
    g += cg
    b += cb
  }
  return rgbToHex(r / hexes.length, g / hexes.length, b / hexes.length)
}

function smoothStopPositions(stops: readonly ChromeGradientStop[]): number[] {
  const n = stops.length
  if (n <= 1) return [0]
  return stops.map((stop, idx) => {
    if (idx === 0) return 0
    if (idx === n - 1) return 1
    const even = idx / (n - 1)
    return round(clamp(stop.pos * 0.35 + even * 0.65, 0.14, 0.86))
  })
}

function harmonizeGradientHexes(hexes: string[]): string[] {
  if (hexes.length <= 1) return hexes
  const meanRgb = hexToRgb(averageHex(hexes))
  return hexes.map((hex) => blendHex(hex, meanRgb, 0.18))
}

function sampleTransitionStops(
  safeHexes: readonly string[],
  positions: readonly number[],
  glassOpacity: number
): { c0: string; c1: string; c2: string; p0: string; p1: string; p2: string } {
  if (safeHexes.length <= 1) {
    const color = formatStopColor(safeHexes[0] ?? DARK_CHARCOAL_HEX, glassOpacity)
    return { c0: color, c1: color, c2: color, p0: '0%', p1: '50%', p2: '100%' }
  }
  if (safeHexes.length === 2) {
    const midHex = blendHex(safeHexes[0], hexToRgb(safeHexes[1]), 0.5)
    return {
      c0: formatStopColor(safeHexes[0], glassOpacity),
      c1: formatStopColor(midHex, glassOpacity),
      c2: formatStopColor(safeHexes[1], glassOpacity),
      p0: `${Math.round((positions[0] ?? 0) * 100)}%`,
      p1: '50%',
      p2: `${Math.round((positions[1] ?? 1) * 100)}%`
    }
  }
  const midIdx = Math.floor(safeHexes.length / 2)
  const lastIdx = safeHexes.length - 1
  return {
    c0: formatStopColor(safeHexes[0], glassOpacity),
    c1: formatStopColor(safeHexes[midIdx], glassOpacity),
    c2: formatStopColor(safeHexes[lastIdx], glassOpacity),
    p0: `${Math.round((positions[0] ?? 0) * 100)}%`,
    p1: `${Math.round((positions[midIdx] ?? 0.5) * 100)}%`,
    p2: `${Math.round((positions[lastIdx] ?? 1) * 100)}%`
  }
}

export function threePointPreset(baseHex: string): ChromeGradient {
  const safe = normalizeHexColor(baseHex) ?? DEFAULT_FALLBACK_COLOR
  if (relativeLuminance(safe) < 0.015) {
    return {
      kind: 'linear',
      angle: DEFAULT_GRADIENT_ANGLE,
      stops: [
        { color: '#0c0c0f', pos: 0 },
        { color: '#050507', pos: 0.5 },
        { color: '#000000', pos: 1 }
      ]
    }
  }
  const highlight = blendHex(safe, [255, 255, 255], 0.12)
  const deep = blendHex(safe, [12, 12, 18], 0.22)
  return {
    kind: 'linear',
    angle: DEFAULT_GRADIENT_ANGLE,
    stops: [
      { color: highlight, pos: 0 },
      { color: safe, pos: 0.5 },
      { color: deep, pos: 1 }
    ]
  }
}

export function resolveSpaceChromeTheme(
  space: Pick<Space, 'color' | 'color2' | 'appearance' | 'background' | 'chromeTheme'>,
  chromeStyle: ChromeStyle = 'charcoal',
  systemDark = false
): ResolvedChromeTheme {
  const fallbackColor = normalizeHexColor(space.color) ?? DEFAULT_FALLBACK_COLOR
  const defaultAppearance: 'light' | 'dark' =
    chromeStyle === 'charcoal'
      ? systemDark
        ? 'dark'
        : 'light'
      : space.background === 'sea'
        ? 'light'
        : (space.appearance ?? (systemDark ? 'dark' : 'light'))

  const validated = chromeStyle === 'space' && space.chromeTheme ? validateSpaceChromeTheme(space.chromeTheme) : undefined
  const grainOpacity = validated?.grain ?? DEFAULT_GRAIN_OPACITY
  const glassOpacity = validated?.glassOpacity ?? DEFAULT_GLASS_OPACITY
  const lightness = validated?.lightness ?? DEFAULT_LIGHTNESS
  const contrast = validated?.contrast ?? DEFAULT_CONTRAST
  const backdrop = validated?.backdrop ?? DEFAULT_BACKDROP

  let appearance = defaultAppearance
  let gradientCss = LEGACY_GRADIENT_CSS
  let resolvedFallback = validated?.resolvedFallback ?? fallbackColor
  let sgAngle = `${DEFAULT_GRADIENT_ANGLE}deg`
  const defaultTint =
    chromeStyle === 'charcoal'
      ? appearance === 'dark'
        ? DARK_CHARCOAL_HEX
        : LIGHT_CHARCOAL_HEX
      : appearance === 'dark'
        ? blendHex(fallbackColor, [12, 12, 16], 0.82)
        : blendHex(fallbackColor, [244, 242, 251], 0.76)
  const defaultTint2 =
    chromeStyle === 'charcoal'
      ? defaultTint
      : appearance === 'dark'
        ? blendHex(normalizeHexColor(space.color2) ?? fallbackColor, [8, 8, 11], 0.78)
        : blendHex(normalizeHexColor(space.color2) ?? fallbackColor, [232, 228, 246], 0.68)
  let sgStops = {
    c0: defaultTint,
    c1: blendHex(defaultTint, hexToRgb(defaultTint2), 0.5),
    c2: defaultTint2,
    p0: '0%',
    p1: '50%',
    p2: '100%'
  }

  if (validated?.gradient) {
    const orderedStops = [...validated.gradient.stops].sort((a, b) => a.pos - b.pos)
    const adjustedHexes = orderedStops.map((stop) => adjustHexColor(stop.color, lightness, contrast))
    const harmonizedHexes = harmonizeGradientHexes(adjustedHexes)
    const avgHex = averageHex(harmonizedHexes)

    if (!space.appearance && space.background !== 'sea') {
      const lightContrast = contrastRatio(avgHex, LIGHT_TEXT_HEX)
      const darkContrast = contrastRatio(avgHex, DARK_TEXT_HEX)
      appearance = darkContrast > lightContrast ? 'dark' : 'light'
    }

    const safeHexes = harmonizedHexes.map((hex) => ensureContrastForAppearance(hex, appearance))
    const smoothedPositions = smoothStopPositions(orderedStops)
    resolvedFallback = validated.resolvedFallback ?? safeHexes[0] ?? fallbackColor

    const stopAlpha =
      glassOpacity >= 0.999
        ? backdrop === 'mica'
          ? appearance === 'dark'
            ? 0.88
            : 0.78
          : backdrop === 'acrylic'
            ? appearance === 'dark'
              ? 0.78
              : 0.62
            : glassOpacity
        : glassOpacity

    if (validated.gradient.kind === 'solid') {
      gradientCss = formatStopColor(safeHexes[0], stopAlpha)
      sgStops = sampleTransitionStops([safeHexes[0]], [0], stopAlpha)
    } else {
      const stopList =
        safeHexes.length === 1
          ? `${formatStopColor(safeHexes[0], stopAlpha)} 0%, ${formatStopColor(safeHexes[0], stopAlpha)} 100%`
          : safeHexes.map((hex, idx) => `${formatStopColor(hex, stopAlpha)} ${Math.round(smoothedPositions[idx] * 100)}%`).join(', ')
      sgStops = sampleTransitionStops(safeHexes, smoothedPositions, stopAlpha)
      if (validated.gradient.kind === 'radial') {
        gradientCss = `radial-gradient(circle at 50% 50% in oklab, ${stopList})`
      } else {
        const angle = validated.gradient.angle ?? DEFAULT_GRADIENT_ANGLE
        sgAngle = `${angle}deg`
        gradientCss = `linear-gradient(${angle}deg in oklab, ${stopList})`
      }
    }
  }

  const cssVars = {
    '--space-gradient': gradientCss,
    '--space-grain-opacity': String(grainOpacity),
    '--space-glass-opacity': String(glassOpacity),
    '--space-lightness': String(lightness),
    '--space-contrast': String(contrast),
    '--sg-angle': sgAngle,
    '--sg-c0': sgStops.c0,
    '--sg-c1': sgStops.c1,
    '--sg-c2': sgStops.c2,
    '--sg-p0': sgStops.p0,
    '--sg-p1': sgStops.p1,
    '--sg-p2': sgStops.p2
  }

  return {
    gradientCss,
    fallbackColor: resolvedFallback,
    grainOpacity,
    glassOpacity,
    lightness,
    contrast,
    backdrop,
    appearance,
    cssVars
  }
}

export const CURATED_CHROME_THEMES: readonly CuratedChromeTheme[] = [
  {
    id: 'obsidian-charcoal',
    name: 'Obsidian Charcoal',
    color: '#0b0b0e',
    color2: '#000000',
    appearance: 'dark',
    chromeStyle: 'charcoal',
    chromeTheme: {
      packId: 'obsidian-charcoal',
      gradient: {
        kind: 'linear',
        angle: 160,
        stops: [
          { color: '#0e0e12', pos: 0 },
          { color: '#060608', pos: 0.52 },
          { color: '#000000', pos: 1 }
        ]
      },
      grain: 0.06,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#060608'
    }
  },
  {
    id: 'midnight-indigo',
    name: 'Midnight Indigo',
    color: '#221f42',
    color2: '#0e1022',
    appearance: 'dark',
    chromeStyle: 'space',
    chromeTheme: {
      packId: 'midnight-indigo',
      gradient: {
        kind: 'linear',
        angle: 160,
        stops: [
          { color: '#292352', pos: 0 },
          { color: '#1a1938', pos: 0.52 },
          { color: '#0e1022', pos: 1 }
        ]
      },
      grain: 0.18,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#1a1938'
    }
  },
  {
    id: 'emerald-forest',
    name: 'Emerald Forest',
    color: '#143831',
    color2: '#0a1b1e',
    appearance: 'dark',
    chromeStyle: 'space',
    chromeTheme: {
      packId: 'emerald-forest',
      gradient: {
        kind: 'linear',
        angle: 160,
        stops: [
          { color: '#174037', pos: 0 },
          { color: '#102d2a', pos: 0.5 },
          { color: '#0a1b1e', pos: 1 }
        ]
      },
      grain: 0.2,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#102d2a'
    }
  },
  {
    id: 'sunset-amber',
    name: 'Sunset Amber',
    color: '#572a1c',
    color2: '#1f1220',
    appearance: 'dark',
    chromeStyle: 'space',
    chromeTheme: {
      packId: 'sunset-amber',
      gradient: {
        kind: 'linear',
        angle: 150,
        stops: [
          { color: '#612e1e', pos: 0 },
          { color: '#411e28', pos: 0.52 },
          { color: '#1f1220', pos: 1 }
        ]
      },
      grain: 0.22,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#411e28'
    }
  },
  {
    id: 'nordic-slate',
    name: 'Nordic Slate',
    color: '#222f40',
    color2: '#111822',
    appearance: 'dark',
    chromeStyle: 'space',
    chromeTheme: {
      packId: 'nordic-slate',
      gradient: {
        kind: 'linear',
        angle: 160,
        stops: [
          { color: '#27364a', pos: 0 },
          { color: '#1c2736', pos: 0.5 },
          { color: '#111822', pos: 1 }
        ]
      },
      grain: 0.14,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#1c2736'
    }
  },
  {
    id: 'rose-quartz',
    name: 'Rose Quartz',
    color: '#4c293b',
    color2: '#1f121d',
    appearance: 'dark',
    chromeStyle: 'space',
    chromeTheme: {
      packId: 'rose-quartz',
      gradient: {
        kind: 'linear',
        angle: 160,
        stops: [
          { color: '#542e41', pos: 0 },
          { color: '#391f2f', pos: 0.52 },
          { color: '#1f121d', pos: 1 }
        ]
      },
      grain: 0.16,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#391f2f'
    }
  },
  {
    id: 'deep-ocean',
    name: 'Deep Ocean',
    color: '#113447',
    color2: '#081624',
    appearance: 'dark',
    chromeStyle: 'space',
    chromeTheme: {
      packId: 'deep-ocean',
      gradient: {
        kind: 'linear',
        angle: 160,
        stops: [
          { color: '#133d52', pos: 0 },
          { color: '#0e293d', pos: 0.52 },
          { color: '#081624', pos: 1 }
        ]
      },
      grain: 0.18,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#0e293d'
    }
  },
  {
    id: 'paper-light',
    name: 'Paper Light',
    color: '#f4efe6',
    color2: '#e1d9cb',
    appearance: 'light',
    chromeStyle: 'space',
    chromeTheme: {
      packId: 'paper-light',
      gradient: {
        kind: 'linear',
        angle: 160,
        stops: [
          { color: '#f7f3eb', pos: 0 },
          { color: '#ede7dc', pos: 0.52 },
          { color: '#e1d9cb', pos: 1 }
        ]
      },
      grain: 0.08,
      glassOpacity: 1,
      lightness: 0,
      contrast: 1,
      backdrop: 'none',
      resolvedFallback: '#ede7dc'
    }
  }
]

export function applyCuratedChromeTheme(presetId: string): AppliedCuratedChromeTheme | undefined {
  const preset = CURATED_CHROME_THEMES.find((item) => item.id === presetId)
  if (!preset) return undefined
  const validated = validateSpaceChromeTheme(preset.chromeTheme)
  if (!validated) return undefined
  const color = normalizeHexColor(preset.color) ?? DEFAULT_FALLBACK_COLOR
  const color2 = normalizeHexColor(preset.color2) ?? ''
  return {
    color,
    color2,
    appearance: preset.appearance,
    chromeStyle: preset.chromeStyle,
    chromeTheme: validated
  }
}

export function slugifyThemePackId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-_]+$/, '')
    .slice(0, 64)
  return THEME_PACK_ID_RE.test(slug) ? slug : 'space-theme'
}

export function buildSpaceThemePackV1(input: {
  name: string
  color: string
  color2?: string
  chromeTheme?: SpaceChromeTheme
  defaultMods?: readonly string[]
}): ThemePackV1 | undefined {
  const packName = input.name.trim().slice(0, 120) || 'Space Theme'
  const validatedTheme = input.chromeTheme ? validateSpaceChromeTheme(input.chromeTheme) : undefined
  const packId = slugifyThemePackId(validatedTheme?.packId ?? packName)
  const primary = normalizeHexColor(input.color) ?? DEFAULT_FALLBACK_COLOR
  const secondary = normalizeHexColor(input.color2)

  const theme: SpaceChromeTheme = validatedTheme
    ? { ...validatedTheme, packId }
    : {
        packId,
        gradient: secondary
          ? {
              kind: 'linear',
              angle: DEFAULT_GRADIENT_ANGLE,
              stops: [
                { color: primary, pos: 0 },
                { color: secondary, pos: 1 }
              ]
            }
          : {
              kind: 'solid',
              stops: [{ color: primary, pos: 0 }]
            },
        resolvedFallback: primary
      }

  const mods = input.defaultMods?.filter((mod) => typeof mod === 'string' && SAFE_ID.test(mod)).slice(0, 32)
  return validateThemePackV1({
    schemaVersion: 1,
    id: packId,
    version: '1.0.0',
    name: packName,
    theme,
    ...(mods && mods.length > 0 ? { defaultMods: mods } : {})
  })
}
