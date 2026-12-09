import { expect, test } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dispatch, overlay, overlayKind, sidebar, state, useApp } from './app'

useApp()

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
