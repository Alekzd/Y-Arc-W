import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractBestIcoEntry, isAuthLoginHost, isIcoBuffer, rankFaviconUrls, sniffImageMime } from '../../src/main/core/favicon-ico.ts'
import { buildFaviconIndex, lookupStateFavicon } from '../../src/main/features/favicon-index.ts'
import type { PersistedState } from '../../src/shared/types.ts'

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

test('extractBestIcoEntry falls back to a smaller BMP entry when the highest-scored BMP exceeds maxBmpBytes', () => {
  const bmp64 = Buffer.alloc(17_000, 0xcc)
  const bmp32 = Buffer.alloc(4_200, 0xdd)
  const ico = buildIco([
    { width: 64, height: 64, payload: bmp64 },
    { width: 32, height: 32, payload: bmp32 }
  ])
  const best = extractBestIcoEntry(ico, 16_000)
  assert.ok(best)
  assert.equal(best.kind, 'ico')
  assert.equal(best.width, 32)
  assert.equal(best.data.length, 6 + 16 + bmp32.length)
})

test('sniffImageMime identifies PNG, ICO, JPEG, GIF, WebP, and SVG regardless of declared Content-Type', () => {
  assert.equal(sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png')
  assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), 'image/jpeg')
  assert.equal(sniffImageMime(Buffer.from('GIF89a\x01\x00')), 'image/gif')
  assert.equal(sniffImageMime(Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ')), 'image/webp')
  assert.equal(sniffImageMime(Buffer.from('<?xml version="1.0"?><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>')), 'image/svg+xml')
  assert.equal(sniffImageMime(Buffer.from('<!doctype html><html><body>Login</body></html>')), undefined)
})

test('rankFaviconUrls prioritizes crisp SVG/PNG icons over root /favicon.ico and deduplicates', () => {
  const ranked = rankFaviconUrls(
    [
      'https://app.example/favicon.ico',
      'https://app.example/assets/logo-32x32.png',
      'https://app.example/assets/logo.svg',
      'https://app.example/assets/logo.svg',
      'https://app.example/apple-touch-icon.png'
    ],
    'https://app.example/dashboard'
  )
  assert.equal(ranked.length, 4)
  assert.equal(ranked[0], 'https://app.example/assets/logo.svg')
  assert.equal(ranked[1], 'https://app.example/assets/logo-32x32.png')
  assert.equal(ranked[ranked.length - 1], 'https://app.example/favicon.ico')
})

test('isAuthLoginHost flags SSO identity hosts without blocking real Microsoft 365/SharePoint/Entra app hosts', () => {
  assert.equal(isAuthLoginHost('https://login.microsoftonline.com/common/oauth2'), true)
  assert.equal(isAuthLoginHost('https://accounts.google.com/v3/signin'), true)
  assert.equal(isAuthLoginHost('https://corp.okta.com/login'), true)
  assert.equal(isAuthLoginHost('https://sts.company.vn/adfs/ls'), true)
  assert.equal(isAuthLoginHost('https://entra.microsoft.com/#home'), false)
  assert.equal(isAuthLoginHost('https://tapdoandongduong-admin.sharepoint.com/_layouts/15/online/AdminHome.aspx'), false)
  assert.equal(isAuthLoginHost('https://orgddba616a.crm5.dynamics.com/main.aspx'), false)
})

test('buildFaviconIndex resolves favicons across bookmarks, favorites, tabs, and archive preferring cached data URIs', () => {
  const richIcon = `data:image/png;base64,${'A'.repeat(420)}`
  const tinyPlaceholder = `data:image/png;base64,${'B'.repeat(120)}`
  const state = {
    spaces: [
      {
        id: 's1',
        name: 'Work',
        color: '#333',
        profileId: 'p1',
        pinned: [
          { kind: 'tab', id: 't1', title: 'App', url: 'https://crm.example/app', savedUrl: 'https://crm.example/app', favicon: tinyPlaceholder, lastActive: 1 }
        ],
        today: []
      }
    ],
    profiles: [
      {
        id: 'p1',
        name: 'Main',
        favorites: [],
        bookmarks: [{ kind: 'link', id: 'b1', title: 'CRM', url: 'https://crm.example/home', favicon: richIcon }],
        otherBookmarks: [{ kind: 'link', id: 'b2', title: 'Portal', url: 'https://portal.example/', favicon: 'data:image/svg+xml;base64,PHN2Zz48Y2lyY2xlLz48L3N2Zz4=' }]
      }
    ],
    archive: [{ id: 'a1', title: 'Old', url: 'https://crm.example/old', favicon: 'https://crm.example/favicon.ico', archivedAt: 1, spaceId: 's1' }]
  } as unknown as PersistedState

  const idx = buildFaviconIndex(state)
  assert.equal(lookupStateFavicon(idx, 'https://crm.example/any-path'), richIcon)
  assert.equal(lookupStateFavicon(idx, 'https://portal.example/reports'), 'data:image/svg+xml;base64,PHN2Zz48Y2lyY2xlLz48L3N2Zz4=')
  assert.equal(lookupStateFavicon(idx, 'https://unknown.example/'), undefined)
})
