import { expect, test, type Page } from '@playwright/test'
import { existsSync, unlinkSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { app, downloadsGoToNewFolder, openTab, overlay, pageWithUrl, sidebar, state, useApp } from './app'

useApp()

interface StubCalls {
  opened: string[]
  revealed: string[]
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

test('Full download lifecycle, popup notifications, Downloads tab controls, and error cases in a single persistent window', async () => {
  test.setTimeout(120_000)

  const pageErrors: { source: string; message: string }[] = []
  const consoleErrors: { source: string; message: string }[] = []
  const watchedPages = new WeakSet<Page>()
  const attachErrorListeners = (page: Page, source: string) => {
    if (watchedPages.has(page)) return
    watchedPages.add(page)
    page.on('pageerror', (err) => pageErrors.push({ source, message: err.message }))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push({ source, message: msg.text() })
    })
  }

  const ui = await sidebar()
  const ov = await overlay()
  attachErrorListeners(ui, 'index.html')
  attachErrorListeners(ov, 'overlay.html')

  // Capture the single main BrowserWindow id so we prove the entire test runs inside 1 persistent window without restarts.
  const initialWindowId = await app.evaluate(() => {
    const b = (globalThis as unknown as { arcBrowser: { window: { win: { id: number } }; wins: unknown[] } }).arcBrowser
    return { id: b.window.win.id, count: b.wins.length }
  })
  expect(initialWindowId.count).toBe(1)

  // Isolate downloads to a dedicated temp folder and stub Electron shell.openPath / shell.showItemInFolder.
  const dlDir = await downloadsGoToNewFolder()
  await app.evaluate(({ shell }) => {
    const g = globalThis as {
      __dlShellStub?: { opened: string[]; revealed: string[]; nextOpenError: string }
    }
    const stub = { opened: [] as string[], revealed: [] as string[], nextOpenError: '' }
    g.__dlShellStub = stub
    shell.openPath = async (p: string) => {
      stub.opened.push(p)
      const err = stub.nextOpenError
      stub.nextOpenError = ''
      return err
    }
    shell.showItemInFolder = (p: string) => {
      stub.revealed.push(p)
    }
  })

  const getShellCalls = (): Promise<StubCalls> =>
    app.evaluate(() => {
      const s = (globalThis as unknown as { __dlShellStub: { opened: string[]; revealed: string[] } }).__dlShellStub
      return { opened: [...s.opened], revealed: [...s.revealed] }
    })

  const setNextOpenError = (err: string) =>
    app.evaluate((_e, msg: string) => {
      ;(globalThis as unknown as { __dlShellStub: { nextOpenError: string } }).__dlShellStub.nextOpenError = msg
    }, err)

  const openSlowResponses: ServerResponse[] = []
  let flakyAttempts = 0
  let midstreamAttempts = 0
  const server = createServer((req, res) => {
    if (req.url === '/page') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<!doctype html><html><head><title>Download Test Hub</title></head><body><h1>Hub</h1></body></html>')
      return
    }
    if (req.url === '/report.xlsx') {
      const body = Buffer.from('excel-demo-content-1234567890')
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', 'attachment; filename="Bang_cham_cong_T12.xlsx"')
      res.setHeader('Content-Length', String(body.length))
      res.end(body)
      return
    }
    if (req.url === '/slow-archive.zip') {
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', 'attachment; filename="slow-archive.zip"')
      res.setHeader('Content-Length', String(2 * 1024 * 1024))
      res.write(Buffer.alloc(32 * 1024, 0x41))
      openSlowResponses.push(res)
      req.on('close', () => {
        const idx = openSlowResponses.indexOf(res)
        if (idx >= 0) openSlowResponses.splice(idx, 1)
      })
      return
    }
    if (req.url === '/flaky-report.txt') {
      flakyAttempts++
      if (flakyAttempts === 1) {
        // Return HTTP 500 on first attempt to trigger a real Chromium interrupted download error.
        res.statusCode = 500
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end('Internal Server Error')
        return
      }
      const body = Buffer.from('recovered-after-retry-ok')
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', 'attachment; filename="flaky-report.txt"')
      res.setHeader('Content-Length', String(body.length))
      res.end(body)
      return
    }
    if (req.url === '/midstream-drop.bin') {
      midstreamAttempts++
      if (midstreamAttempts === 1) {
        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Content-Disposition', 'attachment; filename="midstream-drop.bin"')
        res.setHeader('Content-Length', '50000')
        res.write(Buffer.alloc(128, 0x42))
        res.socket?.destroy()
        return
      }
      const body = Buffer.from('resumed-midstream-ok')
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', 'attachment; filename="midstream-drop.bin"')
      res.setHeader('Content-Length', String(body.length))
      res.end(body)
      return
    }
    res.statusCode = 404
    res.end('not found')
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const hubOrigin = `http://127.0.0.1:${port}`

  try {
    // 1. Navigate inside the single window and trigger a completed download.
    await openTab('/page')
    await app.evaluate((_e, url: string) => {
      const b = (globalThis as unknown as { arcBrowser: { activeTab(): { wc: { downloadURL(u: string): void } } | undefined } }).arcBrowser
      b.activeTab()!.wc.downloadURL(url)
    }, `${hubOrigin}/report.xlsx`)

    await expect
      .poll(async () => {
        const dl = (await state()).downloads.find((d) => d.filename === 'Bang_cham_cong_T12.xlsx')
        return dl?.state
      })
      .toBe('completed')

    const firstDownload = (await state()).downloads.find((d) => d.filename === 'Bang_cham_cong_T12.xlsx')!
    expect(firstDownload.path.startsWith(dlDir)).toBe(true)
    expect(existsSync(firstDownload.path)).toBe(true)

    // 2. Verify interactive download notification popup renders above WebContentsView with Open / Show in folder / Downloads.
    const toastPage = await pageWithUrl('download-toast.html')
    attachErrorListeners(toastPage, 'download-toast.html')
    const toastCard = toastPage.locator('.dl-toast-card', { hasText: 'Bang_cham_cong_T12.xlsx' })
    await expect(toastCard).toBeVisible()
    await expect(toastCard).toContainText('Download complete')

    // Click Show in folder & Open directly on the floating notification popup.
    await toastCard.getByRole('button', { name: 'Show in folder' }).click()
    await expect.poll(async () => (await getShellCalls()).revealed).toEqual([firstDownload.path])

    await toastCard.getByRole('button', { name: 'Open', exact: true }).click()
    await expect.poll(async () => (await getShellCalls()).opened).toEqual([firstDownload.path])

    // 3. Open the standalone Downloads tab directly from the notification popup's "Downloads" button.
    await toastCard.getByRole('button', { name: 'Downloads', exact: true }).click()
    const dlPage = await pageWithUrl('downloads.html')
    attachErrorListeners(dlPage, 'downloads.html')

    // Verify Downloads tab is interactive (all IPC actions work: Open, Show in folder, Search).
    const firstCard = dlPage.locator('.dl-card', { hasText: 'Bang_cham_cong_T12.xlsx' })
    await expect(firstCard).toBeVisible()

    await firstCard.getByRole('button', { name: 'Open', exact: true }).click()
    await expect.poll(async () => (await getShellCalls()).opened.length).toBe(2)

    await firstCard.getByRole('button', { name: 'Show in folder', exact: true }).click()
    await expect.poll(async () => (await getShellCalls()).revealed.length).toBe(2)

    // Search filter inside Downloads tab
    const searchInput = dlPage.getByPlaceholder('Search downloads')
    await searchInput.fill('nonexistent-file-xyz')
    await expect(dlPage.locator('.dl-empty')).toContainText('No downloads match your search')
    await searchInput.fill('Bang_cham_cong')
    await expect(firstCard).toBeVisible()
    await searchInput.fill('')

    // 4. Error Case A: OS shell.openPath returns an error -> card shows inline error AND alert popup appears.
    await setNextOpenError('No application associated with .xlsx')
    await firstCard.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(firstCard.locator('.dl-status.error')).toContainText('No application associated with .xlsx')
    await expect(toastPage.locator('.dl-toast-card.is-error[role="alert"]')).toContainText('No application associated with .xlsx')

    // 5. Error Case B: File deleted from disk before clicking Open -> marks missing + shows error inline & popup.
    unlinkSync(firstDownload.path)
    await firstCard.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(firstCard.locator('.dl-status.error')).toContainText('File no longer exists')
    await expect(firstCard).toHaveClass(/\bmuted\b/)
    await expect(toastPage.locator('.dl-toast-card.is-error[role="alert"]')).toContainText('File no longer exists')

    // 6. Live progressing download -> Pause -> Cancel -> verify Cancelled state & popup inside the same window.
    await app.evaluate((_e, url: string) => {
      const b = (globalThis as unknown as { arcBrowser: { profiles: { get(id: string): { session: { downloadURL(u: string): void } } }; space: { profileId: string } } }).arcBrowser
      b.profiles.get(b.space.profileId).session.downloadURL(url)
    }, `${hubOrigin}/slow-archive.zip`)

    const slowCard = dlPage.locator('.dl-card', { hasText: 'slow-archive.zip' })
    await expect(slowCard).toBeVisible()
    await expect(slowCard.getByRole('button', { name: 'Pause' })).toBeVisible()

    await slowCard.getByRole('button', { name: 'Pause' }).click()
    await expect(slowCard).toContainText('Paused')
    await expect(slowCard.getByRole('button', { name: 'Resume' })).toBeVisible()

    await slowCard.getByRole('button', { name: 'Cancel' }).click()
    await expect(slowCard).toContainText('Cancelled')
    await expect(toastPage.locator('.dl-toast-card', { hasText: 'slow-archive.zip' })).toContainText('Download cancelled')

    // 7. Error Case C: Mid-stream TCP drop -> interrupted alert in Downloads tab & popup -> click Resume directly on popup -> recovers and completes.
    await app.evaluate((_e, url: string) => {
      const b = (globalThis as unknown as { arcBrowser: { profiles: { get(id: string): { session: { downloadURL(u: string): void } } }; space: { profileId: string } } }).arcBrowser
      b.profiles.get(b.space.profileId).session.downloadURL(url)
    }, `${hubOrigin}/midstream-drop.bin`)

    const droppedCard = dlPage.locator('.dl-card', { hasText: 'midstream-drop.bin' })
    await expect(droppedCard).toHaveAttribute('data-state', 'interrupted')
    await expect(droppedCard.locator('.dl-status.error')).toContainText(/Download (interrupted|failed)/)
    const droppedToast = toastPage.locator('.dl-toast-card.is-error[role="alert"]', { hasText: 'midstream-drop.bin' })
    await expect(droppedToast).toContainText(/Download (interrupted|failed)/)
    await droppedToast.getByRole('button', { name: 'Resume' }).click()
    await expect(droppedCard).toHaveAttribute('data-state', 'completed')
    await expect(toastPage.locator('.dl-toast-card.is-done', { hasText: 'midstream-drop.bin' })).toContainText('Download complete')

    // 8. Error Case D: HTTP 500 error -> interrupted alert -> Cancel -> Retry from Downloads tab (via session.downloadURL) -> recovers and completes.
    await app.evaluate((_e, url: string) => {
      const b = (globalThis as unknown as { arcBrowser: { profiles: { get(id: string): { session: { downloadURL(u: string): void } } }; space: { profileId: string } } }).arcBrowser
      b.profiles.get(b.space.profileId).session.downloadURL(url)
    }, `${hubOrigin}/flaky-report.txt`)

    const failedCard = dlPage.locator('.dl-card', { hasText: 'flaky-report.txt' }).first()
    await expect(failedCard).toHaveAttribute('data-state', 'interrupted')
    await expect(failedCard.locator('.dl-status.error')).toContainText(/Download (interrupted|failed)/)
    await expect(toastPage.locator('.dl-toast-card.is-error[role="alert"]', { hasText: 'flaky-report.txt' })).toContainText(
      /Download (interrupted|failed)/
    )

    if (await failedCard.getByRole('button', { name: 'Cancel' }).isVisible()) {
      await failedCard.getByRole('button', { name: 'Cancel' }).click()
      await expect(failedCard).toHaveAttribute('data-state', 'cancelled')
    }

    // Click Retry right inside Downloads tab (no active web tab needed — uses session.downloadURL).
    await failedCard.getByRole('button', { name: 'Retry' }).click()
    const recoveredCard = dlPage.locator('.dl-card[data-state="completed"]', { hasText: 'flaky-report.txt' })
    await expect(recoveredCard).toBeVisible()
    await expect(toastPage.locator('.dl-toast-card.is-done', { hasText: 'flaky-report.txt' })).toContainText('Download complete')

    // 9. Dismiss a popup card with its close button, then test individual Remove & Clear all inside Downloads tab.
    const toastCardsBeforeDismiss = await toastPage.locator('.dl-toast-card').count()
    expect(toastCardsBeforeDismiss).toBeGreaterThan(0)
    await toastPage.locator('.dl-toast-close').first().click()
    await expect(toastPage.locator('.dl-toast-card')).toHaveCount(toastCardsBeforeDismiss - 1)

    const countBeforeRemove = await dlPage.locator('.dl-card').count()
    expect(countBeforeRemove).toBeGreaterThanOrEqual(5)
    await dlPage.locator('.dl-card[data-state="cancelled"]', { hasText: 'flaky-report.txt' }).getByRole('button', { name: /Remove flaky-report\.txt/ }).click()
    await expect(dlPage.locator('.dl-card')).toHaveCount(countBeforeRemove - 1)

    await dlPage.getByRole('button', { name: 'Clear all' }).click()
    await expect(dlPage.locator('.dl-card')).toHaveCount(0)
    await expect(dlPage.locator('.dl-empty')).toContainText('Files you download appear here')
    await expect(dlPage.getByRole('button', { name: 'Clear all' })).toBeDisabled()
    await expect(toastPage.locator('.dl-toast-card')).toHaveCount(0)

    // 9. Prove the entire end-to-end journey ran inside the exact same single persistent window with 0 errors.
    const finalWindow = await app.evaluate(() => {
      const b = (globalThis as unknown as { arcBrowser: { window: { win: { id: number } }; wins: unknown[] } }).arcBrowser
      return { id: b.window.win.id, count: b.wins.length }
    })
    expect(finalWindow).toEqual(initialWindowId)
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
  } finally {
    for (const res of openSlowResponses) res.destroy()
    await closeServer(server)
  }
})
