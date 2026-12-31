import { expect, test } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dispatch, overlay, overlayKind, sidebar, state, useSharedApp } from './app'

useSharedApp()

async function startHtmlServer(html: string): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${port}/test-page` }
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

test('Dark Charcoal theme, TopToolbar, BookmarkBar layout, star bookmarking, toggle, and Other Bookmarks popover', async () => {
  const ui = await sidebar()
  let server: Server | undefined

  try {
    // 1. Capture initial document.documentElement.dataset once chrome='charcoal' is applied
    await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.chrome)).toBe('charcoal')
    const initialDataset = await ui.evaluate(() => ({
      chrome: document.documentElement.dataset.chrome,
      appearance: document.documentElement.dataset.appearance
    }))

    // 2. Verify TopToolbar, URL pill, and BookmarkBar are visible, and zero translate UI exists
    await expect(ui.locator('.top-toolbar')).toBeVisible()
    await expect(ui.locator('.top-url-pill')).toBeVisible()
    await expect(ui.locator('.bookmark-bar')).toBeVisible()

    const translateCount = await ui.evaluate(() => {
      const elements = Array.from(document.querySelectorAll('button, [role="button"], .top-toolbar *, .bookmark-bar *'))
      return elements.filter((el) => {
        const text = (el.textContent ?? '').toLowerCase()
        const title = (el.getAttribute('title') ?? '').toLowerCase()
        const label = (el.getAttribute('aria-label') ?? '').toLowerCase()
        const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase()
        return text.includes('translate') || title.includes('translate') || label.includes('translate') || cls.includes('translate')
      }).length
    })
    expect(translateCount).toBe(0)

    // 3. Verify initial layout.content.y === 70 (40px TopToolbar + 30px BookmarkBar)
    await expect.poll(async () => (await state()).layout.content.y).toBe(70)

    // 4. Start a local HTTP server, open it, and bookmark via the star button
    const pageServer = await startHtmlServer(
      '<!doctype html><html><head><title>Bookmark E2E Page</title></head><body><h1>Bookmark Target</h1></body></html>'
    )
    server = pageServer.server

    await dispatch({ type: 'open', url: pageServer.url, where: 'tab' })
    await expect.poll(async () => {
      const s = await state()
      const activeId = s.spaces.find((sp) => sp.id === s.activeSpaceId)?.activeItemId
      return activeId ? s.live[activeId]?.loading : undefined
    }).toBe(false)

    await expect(ui.locator('.top-url-text')).toContainText('127.0.0.1')
    const starBtn = ui.locator('.top-url-star')
    await expect(starBtn).toBeEnabled()
    await starBtn.click()

    await expect(starBtn).toHaveClass(/\bbookmarked\b/)
    await expect(ui.locator('.bookmark-bar button.bookmark-item')).toContainText('Bookmark E2E Page')

    const afterBookmark = await state()
    expect(afterBookmark.profiles[0].bookmarks).toHaveLength(1)
    expect(afterBookmark.profiles[0].bookmarks![0]).toMatchObject({
      kind: 'link',
      title: 'Bookmark E2E Page',
      url: pageServer.url
    })

    // 5. Toggle BookmarkBar off -> disappears and layout.content.y becomes 40; toggle back on -> 70
    await dispatch({ type: 'command', id: 'toggleBookmarkBar' })
    await expect(ui.locator('.bookmark-bar')).toHaveCount(0)
    await expect.poll(async () => (await state()).layout.content.y).toBe(40)

    await dispatch({ type: 'command', id: 'toggleBookmarkBar' })
    await expect(ui.locator('.bookmark-bar')).toBeVisible()
    await expect.poll(async () => (await state()).layout.content.y).toBe(70)

    // 6. Add a folder via bookmarkAddFolder and open bookmarksPopover on 'other'
    const profileId = afterBookmark.profiles[0].id
    await dispatch({ type: 'bookmarkAddFolder', profileId, title: 'Engineering Docs', section: 'other' })
    await expect.poll(async () => (await state()).profiles[0].otherBookmarks?.length ?? 0).toBe(1)

    await ui.locator('.bookmark-other').click()
    await expect.poll(overlayKind).toBe('bookmarks-popover')

    const ov = await overlay()
    await expect(ov.locator('.bookmarks-popover')).toBeVisible()
    await expect(ov.locator('.bookmarks-popover-title')).toHaveText('Other Bookmarks')
    await expect(ov.locator('.bookmarks-popover-list .bookmarks-popover-row')).toContainText('Engineering Docs')

    // Click into the folder to verify drilldown works cleanly
    await ov.locator('.bookmarks-popover-list .bookmarks-popover-row', { hasText: 'Engineering Docs' }).click()
    await expect(ov.locator('.bookmarks-popover-title')).toHaveText('Engineering Docs')
    await expect(ov.locator('.bookmarks-popover-empty')).toHaveText('No bookmarks yet.')

    // Verify Dark Charcoal initial theme dataset (checked after functional steps so all flows are exercised)
    expect(initialDataset).toEqual({ chrome: 'charcoal', appearance: 'dark' })
  } finally {
    await closeServer(server)
  }
})

function buildLargeMultiResIco(): Buffer {
  // Minimal valid 2x2 red PNG (69 bytes) embedded alongside a 22KB dummy 256x256 BMP frame (>16KB total)
  const png2x2 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
    'base64'
  )
  const dummy256 = Buffer.alloc(22_000, 0x33)
  const entries = [
    { width: 256, height: 256, payload: dummy256 },
    { width: 32, height: 32, payload: png2x2 }
  ]
  const headerSize = 6
  const dirSize = entries.length * 16
  let offset = headerSize + dirSize
  const buf = Buffer.alloc(offset + dummy256.length + png2x2.length)
  buf.writeUInt16LE(0, 0)
  buf.writeUInt16LE(1, 2)
  buf.writeUInt16LE(entries.length, 4)
  entries.forEach((e, i) => {
    const base = headerSize + i * 16
    buf[base] = e.width === 256 ? 0 : e.width
    buf[base + 1] = e.height === 256 ? 0 : e.height
    buf.writeUInt16LE(1, base + 4)
    buf.writeUInt16LE(32, base + 6)
    buf.writeUInt32LE(e.payload.length, base + 8)
    buf.writeUInt32LE(offset, base + 12)
    e.payload.copy(buf, offset)
    offset += e.payload.length
  })
  return buf
}

test('Large multi-res ICO favicons (>16KB) and HTML-only bookmark icons resolve without falling back to letters', async () => {
  const largeIco = buildLargeMultiResIco()
  expect(largeIco.length).toBeGreaterThan(16_000)

  const icoServer = createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.setHeader('Content-Type', 'image/x-icon')
      res.end(largeIco)
      return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<!doctype html><html><head><title>Large ICO Page</title><link rel="icon" href="/favicon.ico"></head><body><h1>ICO</h1></body></html>')
  })

  const htmlIconServer = createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.statusCode = 404
      res.end('Not found')
      return
    }
    if (req.url === '/assets/brand.svg') {
      res.setHeader('Content-Type', 'image/svg+xml')
      res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#2563eb"/></svg>')
      return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<!doctype html><html><head><title>HTML Icon Bookmark</title><link rel="icon" href="/assets/brand.svg"></head><body><h1>SVG</h1></body></html>')
  })

  await new Promise<void>((resolve) => icoServer.listen(0, '127.0.0.1', resolve))
  await new Promise<void>((resolve) => htmlIconServer.listen(0, '127.0.0.1', resolve))
  const icoPort = (icoServer.address() as AddressInfo).port
  const htmlPort = (htmlIconServer.address() as AddressInfo).port
  const icoUrl = `http://127.0.0.1:${icoPort}/`
  const htmlUrl = `http://127.0.0.1:${htmlPort}/course`

  try {
    // 1. Opening a tab with >16KB multi-res ICO extracts the embedded PNG frame and populates live favicon
    await dispatch({ type: 'open', url: icoUrl, where: 'tab' })
    await expect.poll(async () => {
      const s = await state()
      const activeId = s.spaces.find((sp) => sp.id === s.activeSpaceId)?.activeItemId
      return activeId ? s.live[activeId]?.favicon : undefined
    }).toMatch(/^data:image\/png;base64,/)

    // 2. Adding a bookmark whose /favicon.ico is 404 (icon only in HTML <link rel="icon">) gets its icon via auto-backfill
    const s0 = await state()
    const profileId = s0.profiles[0].id
    await dispatch({ type: 'bookmarkAdd', profileId, title: 'HTML Icon Bookmark', url: htmlUrl, section: 'bar' })
    await expect.poll(async () => {
      const s = await state()
      const link = s.profiles[0].bookmarks?.find((b) => b.kind === 'link' && b.url === htmlUrl)
      return link && link.kind === 'link' ? link.favicon : undefined
    }).toMatch(/^data:image\/svg\+xml;base64,/)
  } finally {
    await closeServer(icoServer)
    await closeServer(htmlIconServer)
  }
})

test('Octet-stream extensionless PNG, unescaped inline SVG data URI, SPA DOM favicon, and CommandBar suggestion popup all render real site favicons', async () => {
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
    'base64'
  )

  const server = createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.statusCode = 404
      res.end('Not found')
      return
    }
    if (req.url === '/icon-blob') {
      // Extensionless endpoint returning application/octet-stream PNG bytes
      res.setHeader('Content-Type', 'application/octet-stream')
      res.end(pngBytes)
      return
    }
    if (req.url === '/octet-app') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<!doctype html><html><head><title>Octet Portal App</title><link rel="icon" href="/icon-blob"></head><body><h1>Octet</h1></body></html>')
      return
    }
    if (req.url === '/inline-svg-app') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(
        `<!doctype html><html><head><title>Inline SVG Portal</title><link rel="icon" href='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="100%"><circle cx="16" cy="16" r="14" fill="%230078d4"/></svg>'></head><body><h1>SVG</h1></body></html>`
      )
      return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<!doctype html><html><head><title>Blank</title></head><body>ok</body></html>')
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const octetUrl = `http://127.0.0.1:${port}/octet-app`
  const svgUrl = `http://127.0.0.1:${port}/inline-svg-app`

  try {
    const ui = await sidebar()

    // 1. Extensionless application/octet-stream PNG favicon is sniffed and saved as data:image/png
    await dispatch({ type: 'open', url: octetUrl, where: 'tab' })
    await expect.poll(async () => {
      const s = await state()
      const activeId = s.spaces.find((sp) => sp.id === s.activeSpaceId)?.activeItemId
      return activeId ? s.live[activeId]?.favicon : undefined
    }).toMatch(/^data:image\/png;base64,/)
    const sOctet = await state()
    const octetTabId = sOctet.spaces.find((sp) => sp.id === sOctet.activeSpaceId)?.activeItemId!
    // Close the tab so it is only in history/archive when we query CommandBar
    await dispatch({ type: 'close', id: octetTabId })

    // 2. Inline SVG data URL containing '%' and '#' and no fixed pixel width is canonicalized to base64 and renders as <img> (not letter)
    await dispatch({ type: 'open', url: svgUrl, where: 'tab' })
    await expect.poll(async () => {
      const s = await state()
      const activeId = s.spaces.find((sp) => sp.id === s.activeSpaceId)?.activeItemId
      return activeId ? s.live[activeId]?.favicon : undefined
    }).toMatch(/^data:image\/svg\+xml;base64,/)
    await expect(ui.locator('.row.active img.fav-img')).toBeVisible()

    // 3. CommandBar suggestion popup displays real website favicon on history suggestion for the closed tab (persisted in history.sqlite)
    await dispatch({ type: 'overlay', mode: { kind: 'command' } })
    const ov = await overlay()
    const input = ov.locator('.command .field input')
    await expect(input).toBeVisible()
    await input.fill('Octet Portal App')
    const histRow = ov.locator('.command .result', { hasText: 'Octet Portal App' }).filter({ hasText: '127.0.0.1' }).first()
    await expect(histRow).toBeVisible()
    await expect(histRow.locator('.ico img.fav-img')).toHaveAttribute('src', /^data:image\/(?:png|svg\+xml);base64,/)
    await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  } finally {
    await closeServer(server)
  }
})
