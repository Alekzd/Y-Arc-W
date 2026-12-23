import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractBestIcoEntry, isIcoBuffer } from '../../src/main/core/favicon-ico.ts'

function buildIco(entries: Array<{ width: number; height: number; payload: Buffer }>): Buffer {
  const headerSize = 6
  const dirSize = entries.length * 16
  let offset = headerSize + dirSize
  const total = offset + entries.reduce((sum, e) => sum + e.payload.length, 0)
  const buf = Buffer.alloc(total)
  buf.writeUInt16LE(0, 0)
  buf.writeUInt16LE(1, 2)
  buf.writeUInt16LE(entries.length, 4)
  entries.forEach((entry, i) => {
    const base = headerSize + i * 16
    buf[base] = entry.width === 256 ? 0 : entry.width
    buf[base + 1] = entry.height === 256 ? 0 : entry.height
    buf.writeUInt16LE(1, base + 4)
    buf.writeUInt16LE(32, base + 6)
    buf.writeUInt32LE(entry.payload.length, base + 8)
    buf.writeUInt32LE(offset, base + 12)
    entry.payload.copy(buf, offset)
    offset += entry.payload.length
  })
  return buf
}

test('extractBestIcoEntry prefers embedded 32x32 PNG frame from large multi-res ICO', () => {
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const bmp256 = Buffer.alloc(24_000, 0x22)
  const png32 = Buffer.concat([pngMagic, Buffer.alloc(120, 0x55)])
  const png16 = Buffer.concat([pngMagic, Buffer.alloc(80, 0x11)])
  const ico = buildIco([
    { width: 256, height: 256, payload: bmp256 },
    { width: 16, height: 16, payload: png16 },
    { width: 32, height: 32, payload: png32 }
  ])

  assert.equal(ico.length > 16_000, true)
  assert.equal(isIcoBuffer(ico), true)

  const best = extractBestIcoEntry(ico)
  assert.ok(best)
  assert.equal(best.kind, 'png')
  assert.equal(best.width, 32)
  assert.equal(best.height, 32)
  assert.deepEqual(best.data, png32)
})

test('extractBestIcoEntry shrinks multi-res BMP ICO into a single-entry ICO under 16KB', () => {
  const bmp256 = Buffer.alloc(22_000, 0xaa)
  const bmp32 = Buffer.alloc(1_200, 0xbb)
  const ico = buildIco([
    { width: 256, height: 256, payload: bmp256 },
    { width: 32, height: 32, payload: bmp32 }
  ])

  assert.equal(ico.length > 16_000, true)
  const best = extractBestIcoEntry(ico)
  assert.ok(best)
  assert.equal(best.kind, 'ico')
  assert.equal(best.width, 32)
  assert.equal(best.data.length, 6 + 16 + bmp32.length)
  assert.equal(best.data.readUInt16LE(4), 1)
  assert.equal(best.data.readUInt32LE(6 + 12), 22)
  assert.deepEqual(best.data.subarray(22), bmp32)
})

test('extractBestIcoEntry safely rejects malformed or out-of-bounds ICO buffers', () => {
  assert.equal(isIcoBuffer(Buffer.from('not an ico')), false)
  assert.equal(extractBestIcoEntry(Buffer.from('not an ico')), undefined)

  // Header claims 1 entry with out-of-bounds offset
  const bad = Buffer.alloc(6 + 16)
  bad.writeUInt16LE(0, 0)
  bad.writeUInt16LE(1, 2)
  bad.writeUInt16LE(1, 4)
  bad[6] = 32
  bad[7] = 32
  bad.writeUInt32LE(500, 6 + 8)
  bad.writeUInt32LE(9999, 6 + 12)
  assert.equal(extractBestIcoEntry(bad), undefined)
})
