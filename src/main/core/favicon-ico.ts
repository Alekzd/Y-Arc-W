const ICO_HEADER_SIZE = 6
const ICO_ENTRY_SIZE = 16
const ICO_MAX_ENTRIES = 64
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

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
 * - Falls back to rebuilding a minimal 1-entry ICO for BMP/DIB frames so large multi-size ICOs shrink under FAVICON_MAX.
 */
export function extractBestIcoEntry(buf: Buffer): ExtractedIcoEntry | undefined {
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
