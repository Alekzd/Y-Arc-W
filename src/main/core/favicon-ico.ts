const ICO_HEADER_SIZE = 6
const ICO_ENTRY_SIZE = 16
const ICO_MAX_ENTRIES = 64
const DEFAULT_MAX_BMP_BYTES = 32_768
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff])
const GIF87_MAGIC = Buffer.from('GIF87a', 'ascii')
const GIF89_MAGIC = Buffer.from('GIF89a', 'ascii')
const RIFF_MAGIC = Buffer.from('RIFF', 'ascii')
const WEBP_MAGIC = Buffer.from('WEBP', 'ascii')

const AUTH_EXACT_HOSTS = new Set([
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
  'login.windows.net',
  'accounts.google.com',
  'appleid.apple.com',
  'idmsa.apple.com'
])

const AUTH_HOST_PATTERNS = [
  /(?:^|\.)auth0\.com$/i,
  /(?:^|\.)okta(?:preview)?\.com$/i,
  /(?:^|\.)onelogin\.com$/i,
  /(?:^|\.)duosecurity\.com$/i,
  /(?:^|\.)pingidentity\.com$/i,
  /^(?:sts|adfs|sso|idp|login)\./i
]

export interface ExtractedIcoEntry {
  kind: 'png' | 'ico'
  data: Buffer
  width: number
  height: number
}

export function isIcoBuffer(buf: Buffer): boolean {
  if (buf.length < ICO_HEADER_SIZE + ICO_ENTRY_SIZE) return false
  return buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1 && buf.readUInt16LE(4) >= 1
}

/** Sniffs image MIME type from raw file magic bytes (rescues octet-stream/extensionless & mislabeled PNG-in-ICO responses). */
export function sniffImageMime(buf: Buffer): string | undefined {
  if (buf.length < 4) return undefined
  if (buf.length >= PNG_MAGIC.length && buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return 'image/png'
  if (isIcoBuffer(buf)) return 'image/x-icon'
  if (buf.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) return 'image/jpeg'
  if (buf.length >= 6 && (buf.subarray(0, 6).equals(GIF87_MAGIC) || buf.subarray(0, 6).equals(GIF89_MAGIC))) return 'image/gif'
  if (buf.length >= 12 && buf.subarray(0, 4).equals(RIFF_MAGIC) && buf.subarray(8, 12).equals(WEBP_MAGIC)) return 'image/webp'
  const head = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart()
  if (/^(?:<\?xml\b[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg\b/i.test(head)) return 'image/svg+xml'
  return undefined
}

/** True for known SSO/identity-provider login hosts whose generic favicon must not overwrite an application's own icon. */
export function isAuthLoginHost(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) return false
  if (AUTH_EXACT_HOSTS.has(host)) return true
  return AUTH_HOST_PATTERNS.some((re) => re.test(host))
}

function faviconUrlScore(rawUrl: string, pageOrigin: string): number {
  if (/^data:image\/svg\+xml/i.test(rawUrl)) return 95
  if (/^data:image\//i.test(rawUrl)) return 85
  const parsed = URL.parse(rawUrl)
  if (!parsed) return -10
  const path = parsed.pathname.toLowerCase()
  let score = 50
  if (path.endsWith('.svg')) score += 55
  else if (path.endsWith('.png')) score += 35
  else if (path.endsWith('.webp')) score += 30
  else if (path.endsWith('.ico')) score += 15
  else if (path.endsWith('.jpg') || path.endsWith('.jpeg') || path.endsWith('.gif')) score += 10
  if (path === '/favicon.ico') score -= 20
  if (/apple-touch-icon/i.test(path)) score -= 8
  if (/(?:32x32|48x48|64x64|favicon-32|icon-32)/i.test(rawUrl)) score += 15
  else if (/(?:16x16|favicon-16)/i.test(rawUrl)) score -= 5
  if (pageOrigin && parsed.origin === pageOrigin) score += 4
  return score
}

/** Deduplicates and sorts candidate favicon URLs so crisp SVG/PNG icons beat legacy root /favicon.ico placeholders. */
export function rankFaviconUrls(urls: readonly string[], pageUrl?: string): string[] {
  const pageOrigin = pageUrl ? (URL.parse(pageUrl)?.origin ?? '') : ''
  const seen = new Set<string>()
  const unique: { url: string; score: number; index: number }[] = []
  for (let i = 0; i < urls.length; i++) {
    const trimmed = urls[i]?.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    unique.push({ url: trimmed, score: faviconUrlScore(trimmed, pageOrigin), index: i })
  }
  unique.sort((a, b) => b.score - a.score || a.index - b.index)
  return unique.map((u) => u.url)
}

function entryScore(width: number, height: number, isPng: boolean): number {
  const size = Math.max(width, height)
  if (size <= 1) return -1
  let sizeScore: number
  if (size === 32) sizeScore = 100
  else if (size === 48) sizeScore = 92
  else if (size === 64) sizeScore = 88
  else if (size === 24) sizeScore = 80
  else if (size === 16) sizeScore = 72
  else if (size <= 128) sizeScore = 64
  else if (size <= 256) sizeScore = 56
  else sizeScore = 30
  return sizeScore + (isPng ? 20 : 0)
}

/**
 * Extracts the best icon frame from a multi-resolution Windows ICO container.
 * - Prefers embedded PNG frames (Vista+ ICOs) so Electron's nativeImage can decode & resize them cleanly.
 * - Falls back to rebuilding a minimal 1-entry ICO for BMP/DIB frames that fit within `maxBmpBytes`.
 */
export function extractBestIcoEntry(buf: Buffer, maxBmpBytes = DEFAULT_MAX_BMP_BYTES): ExtractedIcoEntry | undefined {
  if (!isIcoBuffer(buf)) return undefined
  const count = buf.readUInt16LE(4)
  if (count === 0 || count > ICO_MAX_ENTRIES) return undefined
  const dirEnd = ICO_HEADER_SIZE + count * ICO_ENTRY_SIZE
  if (dirEnd > buf.length) return undefined

  let best: { index: number; width: number; height: number; offset: number; size: number; isPng: boolean; score: number } | undefined

  for (let i = 0; i < count; i++) {
    const base = ICO_HEADER_SIZE + i * ICO_ENTRY_SIZE
    const width = buf[base] === 0 ? 256 : buf[base]
    const height = buf[base + 1] === 0 ? 256 : buf[base + 1]
    const size = buf.readUInt32LE(base + 8)
    const offset = buf.readUInt32LE(base + 12)
    if (size < 16 || offset < dirEnd || offset + size > buf.length) continue
    const isPng = size >= PNG_MAGIC.length && buf.subarray(offset, offset + PNG_MAGIC.length).equals(PNG_MAGIC)
    // Skip oversized BMP frames that would exceed FAVICON_MAX so smaller 32x32/16x16 BMP frames are selected instead of failing.
    if (!isPng && ICO_HEADER_SIZE + ICO_ENTRY_SIZE + size > maxBmpBytes) continue
    const score = entryScore(width, height, isPng)
    if (score < 0) continue
    if (!best || score > best.score) {
      best = { index: i, width, height, offset, size, isPng, score }
    }
  }

  if (!best) return undefined
  const payload = buf.subarray(best.offset, best.offset + best.size)
  if (best.isPng) {
    return { kind: 'png', data: Buffer.from(payload), width: best.width, height: best.height }
  }

  // Rebuild a minimal 1-entry ICO containing only the chosen BMP/DIB frame.
  const out = Buffer.allocUnsafe(ICO_HEADER_SIZE + ICO_ENTRY_SIZE + best.size)
  out.writeUInt16LE(0, 0)
  out.writeUInt16LE(1, 2)
  out.writeUInt16LE(1, 4)
  const entryStart = ICO_HEADER_SIZE + best.index * ICO_ENTRY_SIZE
  buf.copy(out, ICO_HEADER_SIZE, entryStart, entryStart + ICO_ENTRY_SIZE)
  out.writeUInt32LE(ICO_HEADER_SIZE + ICO_ENTRY_SIZE, ICO_HEADER_SIZE + 12)
  payload.copy(out, ICO_HEADER_SIZE + ICO_ENTRY_SIZE)
  return { kind: 'ico', data: out, width: best.width, height: best.height }
}
