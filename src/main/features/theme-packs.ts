import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  DEFAULT_FALLBACK_COLOR,
  DEFAULT_GRADIENT_ANGLE,
  THEME_PACK_ID_RE,
  normalizeHexColor,
  slugifyThemePackId,
  validateSpaceChromeTheme,
  validateThemePackV1,
  type SpaceChromeTheme,
  type ThemePackV1
} from '../../shared/chrome-theme.ts'
import { isChromeModId, sanitizeChromeMods, type ThemePackImportResult } from '../../shared/ipc-types.ts'
import type { Space, ThemePackSummary } from '../../shared/types'

export { THEME_PACK_ID_RE }
export const MAX_THEME_PACK_BYTES = 64 * 1024
export const MAX_THEME_PACKS = 200

export function isValidThemePackId(id: unknown): id is string {
  return typeof id === 'string' && THEME_PACK_ID_RE.test(id)
}

function parseAndValidateThemePack(rawJson: string): ThemePackImportResult {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { ok: false, error: 'Theme pack JSON is empty' }
  }
  if (Buffer.byteLength(rawJson, 'utf8') > MAX_THEME_PACK_BYTES) {
    return { ok: false, error: `Theme pack exceeds maximum size of ${MAX_THEME_PACK_BYTES} bytes` }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { ok: false, error: 'Malformed JSON' }
  }

  const pack = validateThemePackV1(parsed)
  if (!pack || !isValidThemePackId(pack.id)) {
    return { ok: false, error: 'Theme pack failed schema or security validation' }
  }

  if (pack.defaultMods !== undefined) {
    const invalid = pack.defaultMods.find((mod) => !isChromeModId(mod))
    if (invalid) return { ok: false, error: `Invalid Chrome mod ID: ${invalid}` }
    pack.defaultMods = sanitizeChromeMods(pack.defaultMods)
  }

  return { ok: true, pack }
}

export class ThemePackStore {
  private readonly rootDir: string
  private summariesCache?: ThemePackSummary[]

  constructor(dir: string) {
    this.rootDir = resolve(dir)
  }

  private pathFor(id: string): string | undefined {
    if (!isValidThemePackId(id)) return undefined
    const filePath = resolve(this.rootDir, `${id}.json`)
    if (dirname(filePath) !== this.rootDir) return undefined
    return filePath
  }

  private writeAtomic(targetPath: string, content: string): void {
    mkdirSync(this.rootDir, { recursive: true })
    const tmpPath = `${targetPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    try {
      writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      renameSync(tmpPath, targetPath)
    } catch (error) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath)
      } catch {}
      throw error
    }
  }

  get(id: string): ThemePackV1 | undefined {
    const filePath = this.pathFor(id)
    if (!filePath) return undefined
    try {
      const st = lstatSync(filePath)
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_THEME_PACK_BYTES) return undefined
      const raw = readFileSync(filePath, 'utf8')
      const result = parseAndValidateThemePack(raw)
      if (!result.ok || result.pack.id !== id) return undefined
      return result.pack
    } catch {
      return undefined
    }
  }

  list(): ThemePackV1[] {
    if (!existsSync(this.rootDir)) return []
    let entries: string[]
    try {
      entries = readdirSync(this.rootDir)
    } catch {
      return []
    }
    const packs: ThemePackV1[] = []
    for (const entry of entries) {
      if (packs.length >= MAX_THEME_PACKS) break
      if (!entry.endsWith('.json')) continue
      const id = entry.slice(0, -'.json'.length)
      const pack = this.get(id)
      if (pack) packs.push(pack)
    }
    return packs.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  }

  listSummaries(): ThemePackSummary[] {
    if (this.summariesCache) return this.summariesCache
    this.summariesCache = this.list().map((pack) => {
      const grad = pack.theme.gradient
      const preview = grad
        ? {
            kind: grad.kind,
            angle: grad.angle ?? DEFAULT_GRADIENT_ANGLE,
            stops: grad.stops.map((stop) => stop.color)
          }
        : pack.theme.resolvedFallback
          ? {
              kind: 'solid' as const,
              angle: DEFAULT_GRADIENT_ANGLE,
              stops: [pack.theme.resolvedFallback]
            }
          : undefined
      return {
        id: pack.id,
        version: pack.version,
        name: pack.name,
        ...(pack.defaultMods?.length ? { defaultMods: pack.defaultMods } : {}),
        ...(preview ? { preview } : {})
      }
    })
    return this.summariesCache
  }

  importJson(rawJson: string): ThemePackImportResult {
    const validated = parseAndValidateThemePack(rawJson)
    if (!validated.ok) return validated
    const filePath = this.pathFor(validated.pack.id)
    if (!filePath) return { ok: false, error: 'Invalid theme pack path' }
    if (!existsSync(filePath) && this.listSummaries().length >= MAX_THEME_PACKS) {
      return { ok: false, error: `Maximum of ${MAX_THEME_PACKS} theme packs reached` }
    }
    try {
      this.writeAtomic(filePath, `${JSON.stringify(validated.pack, null, 2)}\n`)
      this.summariesCache = undefined
      return validated
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to persist theme pack'
      return { ok: false, error: message }
    }
  }

  exportJson(id: string): string | undefined {
    const pack = this.get(id)
    return pack ? JSON.stringify(pack, null, 2) : undefined
  }

  exportSpaceAsPack(
    space: Pick<Space, 'id' | 'name' | 'color' | 'color2' | 'chromeTheme'>,
    name?: string,
    defaultMods?: readonly string[]
  ): ThemePackV1 {
    const packName = (name ?? space.name).trim().slice(0, 120) || 'Untitled Pack'
    const packId = slugifyThemePackId(packName || space.id)
    const validatedTheme = space.chromeTheme ? validateSpaceChromeTheme(space.chromeTheme) : undefined
    const primary = normalizeHexColor(space.color) ?? DEFAULT_FALLBACK_COLOR
    const secondary = normalizeHexColor(space.color2)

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

    const mods = sanitizeChromeMods(defaultMods)
    return {
      schemaVersion: 1,
      id: packId,
      version: '1.0.0',
      name: packName,
      theme,
      ...(mods.length ? { defaultMods: mods } : {})
    }
  }

  delete(id: string): boolean {
    const filePath = this.pathFor(id)
    if (!filePath || !existsSync(filePath)) return false
    try {
      unlinkSync(filePath)
      this.summariesCache = undefined
      return true
    } catch {
      return false
    }
  }
}
