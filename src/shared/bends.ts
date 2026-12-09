import { withoutNetwork } from './bend-network.ts'
import { filterUrl, inverseMatrix, lookMatrix } from './bend-wash.ts'
import { cleanMatch, routeFor } from './link-routes.ts'

export type ZapMode = 'hide' | 'blur' | 'dim'
export type BendCase = 'none' | 'lowercase' | 'uppercase' | 'capitalize'
export type RunAt = 'start' | 'ready' | 'idle'

export const ZAP_MODES: readonly ZapMode[] = ['hide', 'blur', 'dim']
export const BEND_CASES: readonly BendCase[] = ['none', 'lowercase', 'uppercase', 'capitalize']
export const RUN_AT: readonly RunAt[] = ['start', 'ready', 'idle']
export const EVERY_SITE = '*'
export const ANY_HOST = '*'
export const ZOOM = { min: 30, max: 300, step: 10 }

export interface BendWash {
  main: string
  second: string
  amount: number
  flip: boolean
  sparePhotos: boolean
  follow?: boolean
}

export interface BendFont {
  family: string
  fallbacks: string[]
}

export interface BendLook {
  appearance?: 'light' | 'dark'
  wash?: BendWash
  brightness?: number
  contrast?: number
  font?: BendFont
  zoom?: number
  case?: BendCase
}

export interface ZapAnchors {
  role?: string
  tag?: string
  text?: string
}

export interface BendZap {
  selector: string
  mode: ZapMode
  label?: string
  anchors?: ZapAnchors
}

export interface BendScript {
  code: string
  runAt: RunAt
  on: boolean
}

export interface BendWhen {
  spaces: string[]
  appearance: 'any' | 'light' | 'dark'
  frames: boolean
  incognito: boolean
}

export interface Bend {
  bend: 1
  id: string
  name: string
  by: string
  on: boolean
  sites: string[]
  when: BendWhen
  look: BendLook
  zaps: BendZap[]
  css: string
  script?: BendScript
  from?: { arc?: string; wheel?: Record<string, unknown> }
  network: string[]
  order: number
}

export const LARGEST_CODE = 512_000
export const MOST_ZAPS = 500

const MAX = { name: 120, sites: 50, site: 300, zaps: MOST_ZAPS, selector: 2000, label: 120, code: LARGEST_CODE, hosts: 20, spaces: 100 }
const ID = /^[\w-]{1,64}$/
const HEX = /^#[0-9a-f]{6}$/i
const FONT_NAME = /^[\w .'-]{1,80}$/
const GENERIC_FONTS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded'])

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '')
const texts = (value: unknown, max: number, each: number): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === 'string').map((item) => item.slice(0, each)).slice(0, max) : [])
const between = (value: unknown, min: number, max: number): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined)
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined => allowed.find((option) => option === value)

export function validSelector(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const selector = input.trim()
  if (!selector || selector.length > MAX.selector || /[\n\r\f]/.test(selector)) return undefined
  let quote = ''
  let escaped = false
  const open: string[] = []
  for (const character of selector) {
    if (escaped) escaped = false
    else if (character === '\\') escaped = true
    else if (quote) {
      if (character === quote) quote = ''
    } else if (character === '"' || character === "'") quote = character
    else if (character === '[' || character === '(') open.push(character === '[' ? ']' : ')')
    else if (character === ']' || character === ')') {
      if (open.pop() !== character) return undefined
    } else if ('{};@</'.includes(character)) return undefined
  }
  return quote || escaped || open.length ? undefined : selector
}

export function cleanSite(input: string): string {
  return input.trim() === EVERY_SITE ? EVERY_SITE : cleanMatch(input)
}

export function cleanHost(input: string): string {
  const host = cleanMatch(input).split('/')[0]
  return input.trim() === ANY_HOST ? ANY_HOST : /^[a-z0-9.-]+(:\d+)?$/.test(host) ? host : ''
}

function validWash(raw: unknown): BendWash | undefined {
  if (!isRecord(raw)) return undefined
  const main = text(raw.main, 7)
  const second = text(raw.second, 7)
  if (!HEX.test(main) || !HEX.test(second)) return undefined
  return { main: main.toLowerCase(), second: second.toLowerCase(), amount: between(raw.amount, 0, 1) ?? 0.5, flip: raw.flip === true, sparePhotos: raw.sparePhotos !== false, ...(raw.follow === true ? { follow: true } : {}) }
}

function validFont(raw: unknown): BendFont | undefined {
  if (!isRecord(raw) || typeof raw.family !== 'string' || !FONT_NAME.test(raw.family)) return undefined
  return { family: raw.family, fallbacks: texts(raw.fallbacks, 8, 80).filter((name) => FONT_NAME.test(name)) }
}

function validLook(raw: unknown): BendLook {
  if (!isRecord(raw)) return {}
  const look: BendLook = {}
  const appearance = oneOf(raw.appearance, ['light', 'dark'] as const)
  if (appearance) look.appearance = appearance
  const wash = validWash(raw.wash)
  if (wash) look.wash = wash
  const brightness = between(raw.brightness, 0.5, 1.5)
  if (brightness !== undefined && brightness !== 1) look.brightness = brightness
  const contrast = between(raw.contrast, 0.5, 1.5)
  if (contrast !== undefined && contrast !== 1) look.contrast = contrast
  const font = validFont(raw.font)
  if (font) look.font = font
  const zoom = between(raw.zoom, ZOOM.min, ZOOM.max)
  if (zoom !== undefined && Math.round(zoom) !== 100) look.zoom = Math.round(zoom)
  const letterCase = oneOf(raw.case, BEND_CASES)
  if (letterCase && letterCase !== 'none') look.case = letterCase
  return look
}

function validZap(raw: unknown): BendZap[] {
  if (!isRecord(raw)) return []
  const selector = validSelector(raw.selector)
  if (!selector) return []
  const zap: BendZap = { selector, mode: oneOf(raw.mode, ZAP_MODES) ?? 'hide' }
  const label = text(raw.label, MAX.label).trim()
  if (label) zap.label = label
  if (isRecord(raw.anchors)) {
    const anchors: ZapAnchors = {}
    for (const key of ['role', 'tag', 'text'] as const) if (text(raw.anchors[key], 80)) anchors[key] = text(raw.anchors[key], 80)
    if (Object.keys(anchors).length) zap.anchors = anchors
  }
  return [zap]
}

function validScript(raw: unknown): BendScript | undefined {
  if (!isRecord(raw) || typeof raw.code !== 'string' || !raw.code.trim() || raw.code.length > MAX.code) return undefined
  return { code: raw.code, runAt: oneOf(raw.runAt, RUN_AT) ?? 'ready', on: raw.on !== false }
}

function validWhen(raw: unknown): BendWhen {
  const when = isRecord(raw) ? raw : {}
  return {
    spaces: texts(when.spaces, MAX.spaces, 64).filter((id) => ID.test(id)),
    appearance: oneOf(when.appearance, ['any', 'light', 'dark'] as const) ?? 'any',
    frames: when.frames === true,
    incognito: when.incognito === true
  }
}

function validFrom(raw: unknown): Bend['from'] {
  if (!isRecord(raw) || typeof raw.arc !== 'string' || !ID.test(raw.arc)) return undefined
  const wheel = isRecord(raw.wheel) && JSON.stringify(raw.wheel).length < 2000 ? { wheel: raw.wheel } : {}
  return { arc: raw.arc, ...wheel }
}

export function validBend(raw: unknown): Bend | undefined {
  if (!isRecord(raw) || raw.bend !== 1 || typeof raw.id !== 'string' || !ID.test(raw.id)) return undefined
  const sites = [...new Set(texts(raw.sites, MAX.sites, MAX.site).map(cleanSite).filter(Boolean))]
  const css = typeof raw.css === 'string' && raw.css.length <= MAX.code ? raw.css : ''
  const script = validScript(raw.script)
  const from = validFrom(raw.from)
  return {
    bend: 1,
    id: raw.id,
    name: text(raw.name, MAX.name).trim() || sites[0] || 'Untitled Bend',
    by: text(raw.by, MAX.name).trim(),
    on: raw.on !== false,
    sites,
    when: validWhen(raw.when),
    look: validLook(raw.look),
    zaps: (Array.isArray(raw.zaps) ? raw.zaps : []).slice(0, MAX.zaps).flatMap(validZap),
    css,
    ...(script ? { script } : {}),
    ...(from ? { from } : {}),
    network: [...new Set(texts(raw.network, MAX.hosts, MAX.site).map(cleanHost).filter(Boolean))],
    order: between(raw.order, -1e9, 1e9) ?? 0
  }
}

export function newBend(id: string, site: string, order: number): Bend {
  return { bend: 1, id, name: site === EVERY_SITE ? 'Every site' : site || 'New Bend', by: '', on: true, sites: site ? [site] : [], when: { spaces: [], appearance: 'any', frames: false, incognito: false }, look: {}, zaps: [], css: '', network: [ANY_HOST], order }
}

export function matchesSite(sites: readonly string[], url: string): boolean {
  if (!/^https?:/i.test(url)) return false
  return sites.includes(EVERY_SITE) || !!routeFor(sites.map((match) => ({ match, spaceId: '' })), url)
}

export const siteHost = (site: string): string => (site === EVERY_SITE ? EVERY_SITE : site.split('/')[0])

export function hostChain(host: string): string[] {
  const labels = host.toLowerCase().replace(/^www\./, '').split('.')
  return labels.map((_label, index) => labels.slice(index).join('.'))
}

export interface PageContext {
  url: string
  spaceId?: string
  dark: boolean
  incognito: boolean
  topFrame: boolean
}

export function appliesTo(bend: Bend, page: PageContext): boolean {
  const { when } = bend
  if (!bend.on || (page.incognito && !when.incognito) || (!page.topFrame && !when.frames)) return false
  if (when.spaces.length && !page.incognito && !(page.spaceId && when.spaces.includes(page.spaceId))) return false
  if (when.appearance !== 'any' && (when.appearance === 'dark') !== page.dark) return false
  return matchesSite(bend.sites, page.url)
}

export const inOrder = (bends: readonly Bend[]): Bend[] => [...bends].sort((one, other) => one.order - other.order || one.id.localeCompare(other.id))

export function mergedLook(bends: readonly Bend[]): BendLook {
  return Object.assign({}, ...bends.map((bend) => bend.look)) as BendLook
}

const ZAP_RULES: Record<ZapMode, (selector: string) => string> = {
  hide: (selector) => `${selector} { display: none !important; }`,
  blur: (selector) => `${selector} { filter: blur(8px) !important; } :is(${selector}):hover { filter: none !important; }`,
  dim: (selector) => `${selector} { opacity: 0.25 !important; } :is(${selector}):hover { opacity: 1 !important; }`
}

export const zapCss = (zaps: readonly BendZap[]): string => zaps.map((zap) => ZAP_RULES[zap.mode](zap.selector)).join('\n')

// Icon fonts draw their pictures as letters: a new family or case would turn them into text.
const NOT_ICONS = ':not(i, svg, svg *, [class*="icon" i], [class*="glyph" i], [class*="symbol" i], [class^="fa-"], [class*=" fa-"], .fa, .fas, .far, .fab, .material-icons)'
const SPARED = 'img, video, canvas'

const fontName = (name: string): string => (GENERIC_FONTS.has(name) ? name : `"${name}"`)

export interface SpaceColors {
  color: string
  color2?: string
  dark: boolean
}

export function lookCss(look: BendLook, space?: SpaceColors): string {
  const rules: string[] = []
  const follows = look.wash?.follow && space ? { ...look.wash, main: space.color, second: space.color2 ?? space.color } : look.wash
  const matrix = lookMatrix({ ...look, wash: follows })
  if (matrix) {
    rules.push(`:root { filter: ${filterUrl(matrix)} !important; }`)
    const inverse = look.wash?.sparePhotos ? inverseMatrix(matrix) : undefined
    if (inverse) rules.push(`:is(${SPARED}) { filter: ${filterUrl(inverse)} !important; }`)
  }
  if (look.font) rules.push(`${NOT_ICONS} { font-family: ${[look.font.family, ...look.font.fallbacks].map(fontName).join(', ')} !important; }`)
  if (look.case && look.case !== 'none') rules.push(`${NOT_ICONS} { text-transform: ${look.case} !important; }`)
  return rules.join('\n')
}

function arcPaletteCss(space: SpaceColors): string {
  const base = space.dark ? '#1b1a20' : '#f4f2fb'
  const ink = space.dark ? '#f1eff6' : '#1d1b22'
  const tint = (share: number) => `color-mix(in oklab, ${space.color} ${share}%, ${base})`
  const palette: Record<string, string> = {
    '--arc-palette-background': tint(26),
    '--arc-palette-backgroundExtra': tint(14),
    '--arc-palette-foregroundPrimary': `color-mix(in oklab, ${space.color} ${space.dark ? 70 : 85}%, ${ink})`,
    '--arc-palette-foregroundSecondary': `color-mix(in oklab, ${space.color} 55%, ${ink})`,
    '--arc-palette-foregroundTertiary': tint(55),
    '--arc-palette-title': ink,
    '--arc-palette-subtitle': `color-mix(in oklab, ${ink} 62%, ${base})`,
    '--arc-palette-cutoutColor': tint(26),
    '--arc-palette-hover': tint(36),
    '--arc-palette-focus': tint(46),
    '--arc-palette-minContrastColor': tint(26),
    '--arc-palette-maxContrastColor': ink,
    '--arc-background-gradient-color0': tint(26),
    '--arc-background-gradient-color1': `color-mix(in oklab, ${space.color2 ?? space.color} 40%, ${base})`
  }
  return `:root { ${Object.entries(palette).map(([name, value]) => `${name}: ${value};`).join(' ')} }`
}

function ownCss(bend: Pick<Bend, 'css' | 'network'>): string {
  return bend.network.includes(ANY_HOST) ? bend.css : withoutNetwork(bend.css, bend.network).css
}

const AMBIENT_SITE_RE = /^(\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

export function cleanAmbientSite(input: string): string {
  const trimmed = input.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutScheme = trimmed.replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '')
  return AMBIENT_SITE_RE.test(withoutScheme) ? withoutScheme : ''
}

export function matchesAmbientSite(sites: readonly string[] | undefined, url: string): boolean {
  if (!Array.isArray(sites) || !sites.length) return false
  const parsed = URL.parse(url)
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return false
  const host = parsed.hostname.toLowerCase()
  const bareHost = host.replace(/^www\./, '')
  for (const raw of sites) {
    if (typeof raw !== 'string') continue
    const pattern = cleanAmbientSite(raw)
    if (!pattern) continue
    if (pattern.startsWith('*.')) {
      const domain = pattern.slice(2)
      if (host === domain || host.endsWith(`.${domain}`)) return true
    } else if (host === pattern || bareHost === pattern) {
      return true
    }
  }
  return false
}

export function ambientPackCss(colors: SpaceColors, dark: boolean): string {
  if (!HEX.test(colors.color)) return ''
  const primary = colors.color.toLowerCase()
  const secondary = colors.color2 && HEX.test(colors.color2) ? colors.color2.toLowerCase() : primary
  const base = dark ? '#1b1a20' : '#f4f2fb'
  const tintPct = dark ? 14 : 10
  return [
    `:root { --yarc-ambient-accent: ${primary}; --yarc-ambient-accent-2: ${secondary}; --yarc-ambient-surface: color-mix(in oklab, ${primary} ${tintPct}%, ${base}); --yarc-ambient-selection: color-mix(in oklab, ${primary} 28%, transparent); accent-color: ${primary}; }`,
    `::selection { background-color: color-mix(in oklab, ${primary} 28%, transparent); }`,
    `html { scrollbar-color: color-mix(in oklab, ${primary} 45%, ${base}) transparent; }`
  ].join('\n')
}

export function pageCss(bends: readonly Bend[], space?: SpaceColors, ambientCss?: string): string {
  const styles = bends.map(ownCss).filter((css) => css.trim())
  const palette = space && styles.some((css) => css.includes('--arc-')) ? [arcPaletteCss(space)] : []
  return [ambientCss?.trim(), zapCss(bends.flatMap((bend) => bend.zaps)), lookCss(mergedLook(bends), space), ...palette, ...styles].filter(Boolean).join('\n')
}

export const NOTHING_YET = 'nothing yet'

const count = (amount: number, one: string): string => `${amount} ${one}${amount === 1 ? '' : 's'}`
const hasLook = (look: BendLook): boolean => Object.keys(look).length > 0

export function bendParts(bend: Bend): string {
  const parts = [hasLook(bend.look) && 'look', bend.zaps.length > 0 && count(bend.zaps.length, 'zap'), bend.css.trim() && 'styles', bend.script && 'script'].filter(Boolean)
  return parts.join(', ') || NOTHING_YET
}

export function bendSites(bend: Pick<Bend, 'sites'>): string {
  if (bend.sites.includes(EVERY_SITE)) return 'Every site'
  if (!bend.sites.length) return 'No site'
  return bend.sites.length === 1 ? bend.sites[0] : `${bend.sites[0]} and ${bend.sites.length - 1} more`
}

export const lineCount = (code: string): number => (code.trim() ? code.trimEnd().split('\n').length : 0)

export const FONTS: readonly BendFont[] = [
  { family: 'Helvetica Neue', fallbacks: ['Arial', 'Liberation Sans', 'sans-serif'] },
  { family: 'Helvetica', fallbacks: ['Arial', 'Liberation Sans', 'sans-serif'] },
  { family: 'Arial', fallbacks: ['Liberation Sans', 'sans-serif'] },
  { family: 'Avenir', fallbacks: ['Segoe UI', 'Nunito', 'sans-serif'] },
  { family: 'Avenir Next', fallbacks: ['Segoe UI', 'Nunito', 'sans-serif'] },
  { family: 'Futura', fallbacks: ['Century Gothic', 'URW Gothic', 'sans-serif'] },
  { family: 'Gill Sans', fallbacks: ['Gill Sans MT', 'Trebuchet MS', 'sans-serif'] },
  { family: 'Optima', fallbacks: ['Candara', 'Segoe UI', 'sans-serif'] },
  { family: 'Verdana', fallbacks: ['DejaVu Sans', 'sans-serif'] },
  { family: 'Trebuchet MS', fallbacks: ['Ubuntu', 'sans-serif'] },
  { family: 'DIN Alternate', fallbacks: ['Bahnschrift', 'DIN', 'sans-serif'] },
  { family: 'SF Pro Rounded', fallbacks: ['ui-rounded', 'Segoe UI', 'Nunito', 'sans-serif'] },
  { family: 'Charter', fallbacks: ['Cambria', 'Georgia', 'serif'] },
  { family: 'Georgia', fallbacks: ['Cambria', 'DejaVu Serif', 'serif'] },
  { family: 'Palatino', fallbacks: ['Palatino Linotype', 'Book Antiqua', 'serif'] },
  { family: 'Baskerville', fallbacks: ['Baskerville Old Face', 'Georgia', 'serif'] },
  { family: 'Didot', fallbacks: ['Bodoni MT', 'Georgia', 'serif'] },
  { family: 'Times New Roman', fallbacks: ['Liberation Serif', 'serif'] },
  { family: 'New York', fallbacks: ['Cambria', 'Georgia', 'serif'] },
  { family: 'American Typewriter', fallbacks: ['Rockwell', 'Courier New', 'serif'] },
  { family: 'Menlo', fallbacks: ['Consolas', 'DejaVu Sans Mono', 'monospace'] },
  { family: 'SF Mono', fallbacks: ['Consolas', 'DejaVu Sans Mono', 'monospace'] },
  { family: 'Courier New', fallbacks: ['Liberation Mono', 'monospace'] },
  { family: 'Chalkboard', fallbacks: ['Comic Sans MS', 'Comic Neue', 'cursive'] },
  { family: 'Chalkboard SE', fallbacks: ['Comic Sans MS', 'Comic Neue', 'cursive'] },
  { family: 'Marker Felt', fallbacks: ['Comic Sans MS', 'cursive'] },
  { family: 'Papyrus', fallbacks: ['fantasy'] }
]

export function fontWithFallbacks(family: string): BendFont | undefined {
  if (!FONT_NAME.test(family)) return undefined
  return FONTS.find((font) => font.family.toLowerCase() === family.toLowerCase()) ?? { family, fallbacks: ['system-ui', 'sans-serif'] }
}
