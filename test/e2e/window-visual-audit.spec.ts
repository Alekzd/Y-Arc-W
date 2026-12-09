import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { app, base, dispatch, extensionDir, openCommandBar, openTab, overlay, overlayKind, pageWithUrl, sidebar, space, state, useApp, userData } from './app'

useApp()

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

async function postMcp(port: number, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  const token = readFileSync(join(userData, 'agent-token'), 'utf8')
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
          ...headers
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

async function assertChromeGeometry(label: string) {
  const ui = await sidebar()
  const metrics = await ui.evaluate(() => {
    const winW = window.innerWidth
    const winH = window.innerHeight
    const toolbar = document.querySelector('.top-toolbar')?.getBoundingClientRect()
    const spacer = document.querySelector('.top-toolbar-caption-spacer')?.getBoundingClientRect()
    const extBtn = document.querySelector('.top-toolbar .extensions-button')?.getBoundingClientRect()
    const menuBtn = document.querySelector('.top-toolbar button[title="Menu"]')?.getBoundingClientRect()
    const urlPill = document.querySelector('.top-url-pill')?.getBoundingClientRect()
    const bmBar = document.querySelector('.bookmark-bar')?.getBoundingClientRect()
    return {
      winW,
      winH,
      toolbar: toolbar ? { top: toolbar.top, bottom: toolbar.bottom, right: toolbar.right } : null,
      spacer: spacer ? { left: spacer.left, right: spacer.right, width: spacer.width } : null,
      extBtn: extBtn ? { left: extBtn.left, right: extBtn.right, width: extBtn.width } : null,
      menuBtn: menuBtn ? { left: menuBtn.left, right: menuBtn.right, width: menuBtn.width } : null,
      urlPill: urlPill ? { left: urlPill.left, right: urlPill.right, width: urlPill.width } : null,
      bmBar: bmBar ? { top: bmBar.top, bottom: bmBar.bottom, left: bmBar.left, right: bmBar.right } : null
    }
  })

  const s = await state()
  const content = s.layout.content
  expect(content.x, `${label}: content.x >= 0`).toBeGreaterThanOrEqual(0)
  expect(content.y, `${label}: content.y >= 0`).toBeGreaterThanOrEqual(0)
  expect(content.x + content.width, `${label}: content fits width`).toBeLessThanOrEqual(metrics.winW + 1)
  expect(content.y + content.height, `${label}: content fits height`).toBeLessThanOrEqual(metrics.winH + 1)

  if (metrics.toolbar) {
    expect(metrics.toolbar.bottom, `${label}: TopToolbar height = 40`).toBeCloseTo(40, 0)
    if (metrics.urlPill) {
      expect(metrics.urlPill.width, `${label}: URL pill stays readable`).toBeGreaterThanOrEqual(75)
    }
    if (metrics.spacer && metrics.menuBtn) {
      expect(metrics.menuBtn.right, `${label}: Menu button does not overlap caption buttons`).toBeLessThanOrEqual(metrics.spacer.left + 1)
    }
    if (metrics.spacer && metrics.extBtn) {
      expect(metrics.extBtn.right, `${label}: Extensions button does not overlap caption buttons`).toBeLessThanOrEqual(metrics.spacer.left + 1)
    }
  }
  if (metrics.bmBar && metrics.toolbar) {
    expect(metrics.bmBar.top, `${label}: BookmarkBar sits cleanly below TopToolbar`).toBeGreaterThanOrEqual(metrics.toolbar.bottom - 1)
    expect(content.y, `${label}: content starts at or below BookmarkBar`).toBeGreaterThanOrEqual(metrics.bmBar.bottom - 1)
  }
}

test('window lifecycle (maximize/unmaximize/minimize/restore/narrow/fullscreen), floating sidebar, split view, extension popup, and MCP monitor', async ({}, testInfo) => {
  const ui = await sidebar()
  const uiErrors: string[] = []
  const uiConsoleErrors: string[] = []
  ui.on('pageerror', (err) => uiErrors.push(err.message))
  ui.on('console', (msg) => {
    if (msg.type() === 'error') uiConsoleErrors.push(msg.text())
  })

  // Open 2 tabs and populate bookmarks for overflow checks
  const tab1 = await openTab('/alpha')
  const tab2 = await openTab('/beta')
  const sp = await space()
  for (let i = 1; i <= 8; i++) {
    await dispatch({ type: 'bookmarkAdd', profileId: sp.profileId, title: `Link Item ${i}`, url: `${base}/bm-${i}`, section: 'bar' })
  }

  // 1. Normal window geometry and zoom indicator regression check (never 0% at default 100% zoom)
  await assertChromeGeometry('normal')
  const liveZoom = await state().then((s) => s.live[tab2]?.zoom)
  expect(liveZoom, 'Default tab zoom factor must be 1 (not zoomLevel 0)').toBeCloseTo(1, 2)
  await expect(ui.locator('.top-url-zoom')).toHaveCount(0)

  // Zoom in -> badge appears with 110%; click badge -> resets to 100% and badge disappears
  await dispatch({ type: 'zoom', delta: 1 })
  await expect(ui.locator('.top-url-zoom')).toBeVisible()
  await expect(ui.locator('.top-url-zoom')).toHaveText('110%')
  await ui.locator('.top-url-zoom').click()
  await expect(ui.locator('.top-url-zoom')).toHaveCount(0)
  await expect.poll(async () => (await state()).live[tab2]?.zoom).toBeCloseTo(1, 2)

  // 2. Narrow window (540x480) — verify TopToolbar does not overflow under Windows caption buttons
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(540, 480)
  })
  await expect.poll(() => ui.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(550)
  await expect.poll(async () => (await state()).layout.content.width).toBeLessThan(540)
  await assertChromeGeometry('narrow-540x480')

  // 3. Maximize -> verify layout & chrome
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.maximize()
  })
  await expect.poll(async () => (await state()).maximized).toBe(true)
  await expect.poll(() => ui.evaluate(() => window.innerWidth)).toBeGreaterThan(800)
  await assertChromeGeometry('maximized')

  // 4. Unmaximize -> restore size
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.unmaximize()
    win.setContentSize(1180, 760)
  })
  await expect.poll(async () => (await state()).maximized).toBe(false)
  await expect.poll(() => ui.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1160)
  await assertChromeGeometry('unmaximized-1180x760')

  // 5. Minimize -> Restore -> verify views did NOT collapse to 100x100 and restore cleanly
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.minimize()
  })
  await new Promise((r) => setTimeout(r, 150))
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.restore()
  })
  await expect.poll(async () => (await state()).layout.content.width).toBeGreaterThan(700)
  await assertChromeGeometry('after-minimize-restore')

  // 6. Floating Sidebar (hidden + hover reveal) — overlay must start at y=40 so TopToolbar stays clickable!
  await dispatch({ type: 'toggleSidebar' })
  await expect.poll(async () => (await state()).settings.sidebarVisible).toBe(false)
  await dispatch({ type: 'sidebarReveal', show: true })
  await expect.poll(overlayKind).toBe('sidebar')
  const overlayBoundsLeft = await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())
  expect(overlayBoundsLeft.y).toBe(40)
  expect(overlayBoundsLeft.x).toBe(0)

  // Right sidebar floating reveal check
  await dispatch({ type: 'sidebarReveal', show: false })
  await dispatch({ type: 'settings', patch: { sidebarRight: true } })
  await dispatch({ type: 'sidebarReveal', show: true })
  await expect.poll(overlayKind).toBe('sidebar')
  const ov = await overlay()
  await expect(ov.locator('.sidebar.floating.right')).toBeVisible()
  const overlayBoundsRight = await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())
  expect(overlayBoundsRight.y).toBe(40)
  expect(overlayBoundsRight.x).toBeGreaterThan(500)
  await dispatch({ type: 'sidebarReveal', show: false })
  await dispatch({ type: 'settings', patch: { sidebarRight: false } })
  await dispatch({ type: 'toggleSidebar' })
  await expect.poll(async () => (await state()).settings.sidebarVisible).toBe(true)

  // 7. Transient popovers: repeated open/close toggles + auto-close on window resize
  const extBtn = ui.locator('.top-toolbar .extensions-button')
  for (let i = 0; i < 3; i++) {
    await extBtn.click()
    await expect.poll(overlayKind).toBe('extensions')
    await ov.locator('.scrim').dispatchEvent('mousedown')
    await expect.poll(overlayKind).toBe('none')
  }
  const otherBmBtn = ui.locator('.bookmark-other')
  for (let i = 0; i < 2; i++) {
    await otherBmBtn.click()
    await expect.poll(overlayKind).toBe('bookmarks-popover')
    await ov.locator('.scrim').dispatchEvent('mousedown')
    await expect.poll(overlayKind).toBe('none')
  }
  const bendBtn = ui.locator('.top-toolbar .bend-button')
  for (let i = 0; i < 2; i++) {
    await bendBtn.click()
    await expect.poll(overlayKind).toBe('bends')
    await ov.locator('.scrim').dispatchEvent('mousedown')
    await expect.poll(overlayKind).toBe('none')
  }
  await extBtn.click()
  await expect.poll(overlayKind).toBe('extensions')
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(1120, 740)
  })
  await expect.poll(overlayKind).toBe('none')

  // 7b. TopToolbar Adblock Shield opens adblockPopover cleanly and auto-closes on window resize
  const shieldBtn = ui.locator('.top-toolbar .shield')
  await expect(shieldBtn).toBeVisible()
  await shieldBtn.click()
  await expect.poll(overlayKind).toBe('adblock')
  await expect(ov.locator('.popover')).toBeVisible()
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(1160, 750)
  })
  await expect.poll(overlayKind).toBe('none')

  // 7b2. Dead updater removal check in Settings and CommandBar
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  await expect.poll(overlayKind).toBe('settings')
  await expect(ov.locator('.settings')).toBeVisible()
  await expect(ov.getByText('Check for updates automatically')).toHaveCount(0)
  await ov.locator('.set-head button[title="Close"]').click()
  await expect.poll(overlayKind).toBe('none')

  const bar = await openCommandBar()
  await bar.locator('.command input').fill('update')
  await expect(bar.locator('.result').first()).toBeVisible()
  const cmdTitles = await bar.locator('.result .title').allTextContents()
  const updateCmdMatches = cmdTitles.filter((t) => /update/i.test(t))
  expect(new Set(updateCmdMatches).size).toBe(updateCmdMatches.length)
  expect(updateCmdMatches.length).toBeLessThanOrEqual(1)
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await expect.poll(overlayKind).toBe('none')

  // 7c. Directional Space switching classes (space-enter-next / space-enter-prev) auto-clear cleanly
  await dispatch({ type: 'createSpace', name: 'Audit Space 2', emoji: '🧭', color: '#3fa7d6', profileId: sp.profileId })
  await expect.poll(async () => (await space()).id).not.toBe(sp.id)
  const sp2 = await space()
  await expect(ui.locator('.space-name')).toContainText('Audit Space 2')

  await ui.evaluate(() => {
    ;(globalThis as any).__seenSpaceEnterClasses = []
    const root = document.querySelector('.scroll')
    if (!root) return
    const observer = new MutationObserver(() => {
      const view = root.querySelector('.space-view')
      if (!view) return
      for (const cls of ['space-enter-next', 'space-enter-prev']) {
        if (view.classList.contains(cls)) (globalThis as any).__seenSpaceEnterClasses.push(cls)
      }
    })
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
    ;(globalThis as any).__spaceObserver = observer
  })

  await dispatch({ type: 'switchSpace', id: sp.id })
  await expect(ui.locator('.space-name')).toContainText(sp.name)
  await expect
    .poll(() =>
      ui.locator('.space-view').evaluate((el) => el.classList.contains('space-enter-next') || el.classList.contains('space-enter-prev'))
    )
    .toBe(false)

  await dispatch({ type: 'switchSpace', id: sp2.id })
  await expect(ui.locator('.space-name')).toContainText('Audit Space 2')
  await expect
    .poll(() =>
      ui.locator('.space-view').evaluate((el) => el.classList.contains('space-enter-next') || el.classList.contains('space-enter-prev'))
    )
    .toBe(false)

  await dispatch({ type: 'switchSpace', id: sp.id })
  await expect(ui.locator('.space-name')).toContainText(sp.name)
  await expect
    .poll(() =>
      ui.locator('.space-view').evaluate((el) => el.classList.contains('space-enter-next') || el.classList.contains('space-enter-prev'))
    )
    .toBe(false)

  const seenSpaceClasses = await ui.evaluate(() => {
    ;(globalThis as any).__spaceObserver?.disconnect()
    return (globalThis as any).__seenSpaceEnterClasses as string[]
  })
  expect(seenSpaceClasses).toContain('space-enter-prev')
  expect(seenSpaceClasses).toContain('space-enter-next')

  // 8. Split View contrast check (2 panes visible, pane-bar readable)
  await dispatch({ type: 'activate', id: tab1 })
  await dispatch({ type: 'splitWith', id: tab2 })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  await expect(ui.locator('.pane-bar')).toHaveCount(2)
  await assertChromeGeometry('split-view')

  // 9. Real fixed-size MV3 Extension Popup (Proton Pass 600x430 + tabs.getCurrent() check + repeated open/close stress)
  const extFolder = extensionDir({
    'manifest.json': {
      manifest_version: 3,
      name: 'Proton Style Popup',
      version: '1.0',
      action: { default_title: 'Open Popup', default_popup: 'popup.html', default_icon: 'icon.png' },
      icons: { '16': 'icon.png', '32': 'icon.png' }
    },
    'popup.html': `<!doctype html>
      <html>
        <head>
          <style>
            :root { --popup-width: 600px; --popup-height: 430px; }
            html, body { margin: 0; width: var(--popup-width) !important; height: var(--popup-height) !important; background: #191927; color: #fff; }
          </style>
        </head>
        <body>
          <h1>Proton Style Ready</h1>
          <script src="popup.js"></script>
        </body>
      </html>`,
    'popup.js': `(async () => {
      const tab = await chrome.tabs.getCurrent();
      window.__getCurrentResult = tab === undefined ? 'undefined' : 'tab';
      if (tab !== undefined) {
        document.documentElement.style.setProperty('--popup-width', '100%');
        document.documentElement.style.setProperty('--popup-height', '100%');
      }
    })();`
  })
  writeFileSync(
    join(extFolder, 'icon.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAEUlEQVR42mNk+M9QzwAEjAwA9TsBAf1mXqkAAAAASUVORK5CYII=', 'base64')
  )
  const loadedExtId = await app.evaluate(
    async (_electron, { profileId, folder }) => {
      const browser = (globalThis as any).arcBrowser
      const rt = browser.profiles.get(profileId)
      const ext = await rt.session.extensions.loadExtension(folder)
      browser.setExtensionPin(profileId, ext.id, true)
      return ext.id as string
    },
    { profileId: sp.profileId, folder: extFolder }
  )

  const pinnedBtn = ui.locator(`.top-toolbar button[is="browser-action"][id="${loadedExtId}"]`)
  await expect(pinnedBtn).toBeVisible()
  await expect(pinnedBtn).toHaveAttribute('alignment', 'bottom left')

  const readPopupState = () =>
    app.evaluate(async (electron) => {
      const mainWin = (globalThis as any).arcBrowser.window.win
      const popupWin = electron.BrowserWindow.getAllWindows().find((w) => w !== mainWin && !w.isDestroyed())
      if (!popupWin) return null
      const getCurrentResult = await popupWin.webContents.executeJavaScript('window.__getCurrentResult || null').catch(() => null)
      return {
        bounds: popupWin.getBounds(),
        workArea: electron.screen.getDisplayMatching(mainWin.getContentBounds()).workArea,
        getCurrentResult
      }
    })

  // Repeated open / blur-toggle-close stress cycles (verifies full 600x430 size, onscreen clamping, tabs.getCurrent() === undefined, and zero blur-reopen race)
  for (let cycle = 0; cycle < 3; cycle++) {
    await pinnedBtn.click()
    await expect.poll(readPopupState, { message: `cycle ${cycle}: popup opened` }).not.toBeNull()
    await new Promise((r) => setTimeout(r, 250))

    const popupCheck = await readPopupState()
    expect(popupCheck, `cycle ${cycle}: popup still open`).not.toBeNull()
    expect(popupCheck!.getCurrentResult, `cycle ${cycle}: chrome.tabs.getCurrent() must return undefined in popup`).toBe('undefined')
    expect(popupCheck!.bounds.width, `cycle ${cycle}: Popup must keep full 600px width`).toBeGreaterThanOrEqual(550)
    expect(popupCheck!.bounds.height, `cycle ${cycle}: Popup must keep full 430px height`).toBeGreaterThanOrEqual(400)
    expect(popupCheck!.bounds.x, `cycle ${cycle}: Popup left edge inside workArea`).toBeGreaterThanOrEqual(popupCheck!.workArea.x)
    expect(
      popupCheck!.bounds.x + popupCheck!.bounds.width,
      `cycle ${cycle}: Popup right edge inside workArea`
    ).toBeLessThanOrEqual(popupCheck!.workArea.x + popupCheck!.workArea.width)
    expect(
      popupCheck!.bounds.y + popupCheck!.bounds.height,
      `cycle ${cycle}: Popup bottom edge inside workArea`
    ).toBeLessThanOrEqual(popupCheck!.workArea.y + popupCheck!.workArea.height)

    // Simulate real OS mousedown focusing main window (blurring & closing popup) followed immediately by click on the toolbar button
    await app.evaluate(() => {
      ;(globalThis as any).arcBrowser.window.win.focus()
    })
    await new Promise((r) => setTimeout(r, 25))
    await pinnedBtn.click()
    await new Promise((r) => setTimeout(r, 200))
    expect(await readPopupState(), `cycle ${cycle}: second click must close popup without re-opening`).toBeNull()
  }

  // 10. Live MCP check (enable agentControl -> verify HTTP MCP endpoint responds cleanly)
  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
  await dispatch({ type: 'updateSpace', id: sp.id, agentAccess: 'act' })
  await expect.poll(async () => (await state()).settings.agentControl).toBe(true)

  const init = await postMcp(port, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'visual-audit', version: '1.0' } }
  })
  expect(init.status).toBe(200)
  const sessionId = String(init.headers['mcp-session-id'] ?? '')
  expect(sessionId).not.toBe('')

  const spacesCall = await postMcp(
    port,
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_spaces', arguments: {} } },
    { 'mcp-session-id': sessionId }
  )
  expect(spacesCall.status).toBe(200)
  expect(spacesCall.body).toContain(sp.id)

  // 11. Work Canvas proof screenshots (dark charcoal, split view, light mode)
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(1180, 760)
  })
  await ui.locator('.work-section .work-section-add').click()
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const workMeta = (await state()).workCanvases![0]
  const workPage = await pageWithUrl(`work.html?id=${workMeta.id}`)
  await expect(workPage.locator('[data-testid="work-composer"]')).toBeVisible()

  await workPage.evaluate(async () => {
    await window.arc.workUpsertNode({
      kind: 'objective',
      title: 'Visual Audit Objective',
      position: { x: 80, y: 120 },
      data: {
        kind: 'objective',
        prompt: 'Verify Dark Charcoal, Split View, and Light Mode rendering.',
        presetId: 'agy-1',
        status: 'idle',
        logs: ['Audit initialized']
      }
    })
    await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Geometry Summary',
      position: { x: 500, y: 140 },
      data: {
        kind: 'card',
        badge: 'PASS',
        summary: 'TopToolbar, WorkComposer, and Live AGY Presence bar verified.',
        fields: [{ label: 'Viewport', value: '1180x760' }]
      }
    })
  })
  await expect(workPage.locator('.work-node-objective')).toBeVisible()
  await expect(workPage.locator('.work-node-card')).toBeVisible()
  await workPage.locator('.work-toolbar-btn', { hasText: 'Auto Layout' }).click()
  await new Promise((r) => setTimeout(r, 350))

  const screenshotDir = process.env.YARC_VISUAL_AUDIT_DIR || testInfo.outputPath('visual-audit')
  const saveWindowScreenshot = async (fileName: string) => {
    try {
      mkdirSync(screenshotDir, { recursive: true })
      await workPage.screenshot({ path: join(screenshotDir, fileName) })
    } catch {
      // Do not fail test if screenshot directory cannot be written
    }
  }

  await saveWindowScreenshot('work-canvas-dark.png')

  await workPage.locator('[data-testid="work-split-toggle"]').click()
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  await new Promise((r) => setTimeout(r, 350))
  await saveWindowScreenshot('work-canvas-split.png')

  await workPage.locator('[data-testid="work-split-toggle"]').click()
  await expect.poll(async () => (await state()).layout.views.length).toBe(1)

  await dispatch({ type: 'settings', patch: { theme: 'light', chromeStyle: 'charcoal' } })
  await expect.poll(() => workPage.evaluate(() => document.documentElement.dataset.appearance)).toBe('light')
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.appearance)).toBe('light')
  await new Promise((r) => setTimeout(r, 250))
  await saveWindowScreenshot('work-canvas-light.png')

  await dispatch({ type: 'settings', patch: { theme: 'dark', chromeStyle: 'charcoal' } })

  // Clean up overlay/errors
  expect(uiErrors).toEqual([])
  expect(uiConsoleErrors).toEqual([])
  await expect(overlay()).toBeDefined()
})
