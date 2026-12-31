import { expect, test, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { app, dispatch, overlay, pageWithUrl, sidebar, space, useApp } from './app'

useApp()

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

test('Ctrl/Cmd+Click and middle-click keep focus in background; Teams/Office/Zoom iframe & redirect protocol links open safely while dangerous schemes stay blocked', async () => {
  test.setTimeout(120_000)

  const pageErrors: string[] = []
  const attachErrors = (page: Page) => {
    page.on('pageerror', (err) => pageErrors.push(err.message))
  }
  attachErrors(await sidebar())
  attachErrors(await overlay())

  const initialWin = await app.evaluate(() => {
    const b = (globalThis as unknown as { arcBrowser: { window: { win: { id: number } }; wins: unknown[] } }).arcBrowser
    return { id: b.window.win.id, count: b.wins.length }
  })
  expect(initialWin.count).toBe(1)

  // Only stub the OS handoff. The actual prompt, keyboard handling and IPC run in Electron.
  type TestMain = typeof globalThis & { launches: string[]; arcBrowser: { window: { externalPrompt: { visible: boolean } } } }
  await app.evaluate(({ shell }) => {
    const main = globalThis as TestMain
    main.launches = []
    shell.openExternal = async (url) => { main.launches.push(url) }
  })
  const status = () => app.evaluate(() => {
    const main = globalThis as TestMain
    return { launched: main.launches, visible: main.arcBrowser.window.externalPrompt.visible }
  })
  const launched: string[] = []
  const longLink = 'msteams:/l/chat?message=' + 'a'.repeat(225) + '&end=visible'

  const realClick = (tabId: string, selector: string) =>
    app.evaluate(
      async (_electron, [id, sel]: readonly [string, string]) => {
        const b = (globalThis as unknown as {
          arcBrowser: { live: Map<string, { wc: { executeJavaScript(s: string): Promise<{ x: number; y: number }>; sendInputEvent(ev: unknown): void } }> }
        }).arcBrowser
        const wc = b.live.get(id)!.wc
        const rect = await wc.executeJavaScript(`JSON.parse(JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect()))`)
        const at = { x: Math.round(rect.x + 4), y: Math.round(rect.y + 4) }
        for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
      },
      [tabId, selector] as const
    )

  const server = createServer((req, res) => {
    if (req.url === '/hub') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(`<!doctype html><html><head><title>Link & Protocol Hub</title></head><body>
        <a id="plain-link" href="/dest-1">Plain Link</a>
        <a id="blank-link" href="/dest-2" target="_blank">Blank Link</a>
        <a id="js-link" href="/dest-3" onclick="event.preventDefault(); window.open('/dest-3', '_blank')">JS Open Link</a>
        <a id="middle-link" href="/dest-4">Middle Link</a>
        <a id="fg-blank" href="/dest-5" target="_blank">Foreground Blank</a>
        <a id="teams-direct" href="msteams:/l/meetup-join/19%3ameeting_direct">Teams Direct</a>
        <button id="teams-iframe" onclick="const f=document.createElement('iframe');f.style.display='none';f.src='msteams:/l/chat/0/0?users=a@b.com';document.body.appendChild(f)">Teams Iframe</button>
        <button id="excel-iframe" onclick="const f=document.createElement('iframe');f.style.display='none';f.src='ms-excel:ofe|u|https://contoso.sharepoint.com/sites/hr/book.xlsx';document.body.appendChild(f)">Excel Iframe</button>
        <a id="zoom-redirect" href="/zoom-launcher">Zoom 302</a>
        <button id="slack-btn" onclick="const f=document.createElement('iframe');f.style.display='none';f.src='slack://channel?team=T1&id=C1';document.body.appendChild(f)">Slack</button>
        <button id="bad-msdt" onclick="const f=document.createElement('iframe');f.style.display='none';f.src='ms-msdt:/id%20PCWDiagnostic';document.body.appendChild(f)">Bad MSDT</button>
        <button id="bad-office" onclick="const f=document.createElement('iframe');f.style.display='none';f.src='ms-excel:ofe|u|file:///C:/Windows/System32/cmd.exe';document.body.appendChild(f)">Bad Office</button>
        <button id="bad-ps" onclick="const f=document.createElement('iframe');f.style.display='none';f.src='powershell:-enc%20AAA';document.body.appendChild(f)">Bad PowerShell</button>
      </body></html>`)
      return
    }
    if (req.url === '/zoom-launcher') {
      res.statusCode = 302
      res.setHeader('Location', 'zoommtg://zoom.us/join?confno=123456')
      res.end()
      return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<!doctype html><html><head><title>Dest ${req.url}</title></head><body><h1>${req.url}</h1></body></html>`)
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const origin = `http://127.0.0.1:${port}`
  const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'

  try {
    await dispatch({ type: 'open', url: `${origin}/hub`, where: 'tab' })
    const hubPage = await pageWithUrl('/hub')
    attachErrors(hubPage)
    const hubId = (await space()).activeItemId!
    expect(hubId).toBeTruthy()

    // 1. Ctrl/Cmd+Click on normal link -> opens background tab, activeItemId stays on hub
    await hubPage.locator('#plain-link').click({ modifiers: [modKey] })
    await expect.poll(async () => (await space()).today.map((t) => t.url)).toContain(`${origin}/dest-1`)
    expect((await space()).activeItemId).toBe(hubId)

    // 2. Ctrl/Cmd+Click on target="_blank" link -> opens background tab, activeItemId stays on hub
    await hubPage.locator('#blank-link').click({ modifiers: [modKey] })
    await expect.poll(async () => (await space()).today.map((t) => t.url)).toContain(`${origin}/dest-2`)
    expect((await space()).activeItemId).toBe(hubId)

    // 3. Ctrl/Cmd+Click on JS window.open('_blank') SPA link -> opens background tab, activeItemId stays on hub
    await hubPage.locator('#js-link').click({ modifiers: [modKey] })
    await expect.poll(async () => (await space()).today.map((t) => t.url)).toContain(`${origin}/dest-3`)
    expect((await space()).activeItemId).toBe(hubId)

    // 4. Middle-click on normal link -> opens background tab, activeItemId stays on hub
    await hubPage.locator('#middle-link').click({ button: 'middle' })
    await expect.poll(async () => (await space()).today.map((t) => t.url)).toContain(`${origin}/dest-4`)
    expect((await space()).activeItemId).toBe(hubId)

    const requestFrom = (page: Page, url: string) => page.evaluate((link) => { window.open(link) }, url)
    await dispatch({ type: 'settings', patch: { sidebarRight: false, chromeStyle: 'charcoal', theme: 'dark' } })
    await realClick(hubId, '#teams-direct')
    const prompt = await pageWithUrl('external-prompt.html')
    attachErrors(prompt)
    const sheet = prompt.getByTestId('external-prompt-sheet')
    const open = sheet.getByTestId('external-prompt-open')
    const remember = sheet.getByTestId('external-prompt-remember')
    const show = async (name: string, side: 'left' | 'right' = 'right') => {
      await expect(sheet).toHaveAttribute('data-open', 'true')
      await expect(sheet).toHaveAttribute('data-side', side)
      await expect(sheet.getByRole('heading')).toHaveText(`Open ${name}?`)
      await expect(remember).not.toBeChecked()
    }
    const closed = async (url?: string) => {
      if (url) launched.push(url)
      await expect.poll(status).toEqual({ launched, visible: false })
      await expect(sheet).toHaveCount(0)
    }

    await show('Microsoft Teams', 'left')
    await expect(sheet).toHaveCSS('width', '432px')
    await expect(prompt.locator('html')).toHaveAttribute('data-appearance', 'dark')
    // A second tab in the same window cannot replace the pending decision.
    await requestFrom(await pageWithUrl('/dest-4'), 'zoommtg://zoom.us/join?confno=123456')
    await dispatch({ type: 'settings', patch: { sidebarRight: true, theme: 'light' } })
    await expect(sheet).toHaveAttribute('data-side', 'right')
    await expect(prompt.locator('html')).toHaveAttribute('data-appearance', 'light')
    await expect(sheet.getByRole('heading')).toHaveText('Open Microsoft Teams?')
    await expect(open).toBeEnabled()
    await prompt.keyboard.press('Shift+Tab')
    await expect(open).toBeFocused()
    await prompt.keyboard.press('Tab')
    await expect(sheet.getByRole('button', { name: 'Cancel' }).first()).toBeFocused()
    await open.click()
    await closed('msteams:/l/meetup-join/19%3ameeting_direct')

    await realClick(hubId, '#teams-iframe')
    await show('Microsoft Teams')
    await expect(open).toBeEnabled()
    await expect(sheet).toBeFocused()
    await prompt.keyboard.press('Enter')
    await closed('msteams:/l/chat/0/0?users=a@b.com')

    await realClick(hubId, '#excel-iframe')
    await show('Microsoft Excel')
    await open.click()
    await closed('ms-excel:ofe|u|https://contoso.sharepoint.com/sites/hr/book.xlsx')

    await realClick(hubId, '#zoom-redirect')
    await show('Zoom')
    await open.click()
    await closed('zoommtg://zoom.us/join?confno=123456')

    // A blocked prompt would hold the window lock and prevent Slack from appearing.
    for (const selector of ['#bad-msdt', '#bad-office', '#bad-ps']) await realClick(hubId, selector)
    await realClick(hubId, '#slack-btn')
    await show('Slack')
    expect(await status()).toEqual({ launched, visible: true })
    await remember.check()
    await open.click()
    const slack = 'slack://channel?team=T1&id=C1'
    await closed(slack)
    await realClick(hubId, '#slack-btn')
    await closed(slack)

    // Same origin, fresh tab: neither user activation nor the 1.5s per-tab throttle applies.
    const background = await pageWithUrl('/dest-1')
    await requestFrom(background, slack)
    await show('Slack')
    await prompt.keyboard.press('Escape')
    await closed()
    const otherTab = await pageWithUrl('/dest-2')
    await requestFrom(otherTab, slack)
    await requestFrom(otherTab, longLink)
    expect(await status()).toEqual({ launched, visible: false })

    // A fresh click can still ask. Verify expansion and a second cancellation via the button.
    await hubPage.locator('#teams-direct').evaluate((a, href) => a.setAttribute('href', href), longLink)
    await realClick(hubId, '#teams-direct')
    await show('Microsoft Teams')
    const link = sheet.getByTestId('external-prompt-url')
    const viewHeight = () => prompt.evaluate(() => window.innerHeight)
    const collapsed = await viewHeight()
    await sheet.getByRole('button', { name: 'Show full link' }).click()
    await expect(link).toHaveText(longLink)
    await expect.poll(viewHeight).toBeGreaterThan(collapsed)
    await sheet.getByTestId('external-prompt-cancel').click()
    await closed()
    await requestFrom(await pageWithUrl('/dest-3'), longLink)
    expect(await status()).toEqual({ launched, visible: false })

    // 6. Normal left-click on target="_blank" (no Ctrl/Cmd) STILL activates the new foreground tab
    await realClick(hubId, '#fg-blank')
    await expect.poll(async () => (await space()).today.map((t) => t.url)).toContain(`${origin}/dest-5`)
    await expect.poll(async () => {
      const sp = await space()
      return sp.today.find((t) => t.id === sp.activeItemId)?.url
    }).toBe(`${origin}/dest-5`)

    // Confirm same single window & zero page errors
    const finalWin = await app.evaluate(() => {
      const b = (globalThis as unknown as { arcBrowser: { window: { win: { id: number } }; wins: unknown[] } }).arcBrowser
      return { id: b.window.win.id, count: b.wins.length }
    })
    expect(finalWin).toEqual(initialWin)
    expect(pageErrors).toEqual([])
  } finally {
    await closeServer(server)
  }
})
