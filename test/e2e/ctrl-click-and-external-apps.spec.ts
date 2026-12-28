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

  // Stub dialog.showMessageBox and shell.openExternal to inspect prompts & launches deterministically.
  await app.evaluate(({ dialog, shell }) => {
    const g = globalThis as unknown as {
      __extStub?: {
        prompts: Array<{ message: string; detail: string; checkboxLabel?: string }>
        launched: string[]
        nextResponse: number
        nextChecked: boolean
      }
    }
    const stub = {
      prompts: [] as Array<{ message: string; detail: string; checkboxLabel?: string }>,
      launched: [] as string[],
      nextResponse: 0,
      nextChecked: false
    }
    g.__extStub = stub
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = (args.length > 1 ? args[1] : args[0]) as { message?: string; detail?: string; checkboxLabel?: string }
      stub.prompts.push({
        message: opts.message ?? '',
        detail: opts.detail ?? '',
        checkboxLabel: opts.checkboxLabel
      })
      const response = stub.nextResponse
      const checkboxChecked = stub.nextChecked
      stub.nextResponse = 0
      stub.nextChecked = false
      return { response, checkboxChecked }
    }) as typeof dialog.showMessageBox
    shell.openExternal = (async (url: string) => {
      stub.launched.push(url)
    }) as typeof shell.openExternal
  })

  const readStub = () =>
    app.evaluate(() => {
      const s = (globalThis as unknown as {
        __extStub: { prompts: Array<{ message: string; detail: string; checkboxLabel?: string }>; launched: string[] }
      }).__extStub
      return { prompts: [...s.prompts], launched: [...s.launched] }
    })

  const resetStub = () =>
    app.evaluate(() => {
      const s = (globalThis as unknown as {
        __extStub: { prompts: unknown[]; launched: unknown[]; nextResponse: number; nextChecked: boolean }
      }).__extStub
      s.prompts.length = 0
      s.launched.length = 0
      s.nextResponse = 0
      s.nextChecked = false
    })

  const setNextDialog = (response: number, checked = false) =>
    app.evaluate(
      (_e, [r, c]: readonly [number, boolean]) => {
        const s = (globalThis as unknown as { __extStub: { nextResponse: number; nextChecked: boolean } }).__extStub
        s.nextResponse = r
        s.nextChecked = c
      },
      [response, checked] as const
    )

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

    // 5. External app links on the same hub tab (all tested in 1 persistent window):
    // 5a. Direct msteams: anchor click (use realClick: will-navigate intentionally cancels navigation)
    await realClick(hubId, '#teams-direct')
    await expect.poll(async () => (await readStub()).launched).toEqual(['msteams:/l/meetup-join/19%3ameeting_direct'])
    expect((await readStub()).prompts[0].message).toBe('Open Microsoft Teams?')

    // 5b. Hidden iframe Teams launch (will-frame-navigate)
    await resetStub()
    await realClick(hubId, '#teams-iframe')
    await expect.poll(async () => (await readStub()).launched).toEqual(['msteams:/l/chat/0/0?users=a@b.com'])
    expect((await readStub()).prompts[0].message).toBe('Open Microsoft Teams?')

    // 5c. Hidden iframe Office 365 ms-excel:ofe|u|https://... launch
    await resetStub()
    await realClick(hubId, '#excel-iframe')
    await expect.poll(async () => (await readStub()).launched).toEqual(['ms-excel:ofe|u|https://contoso.sharepoint.com/sites/hr/book.xlsx'])
    expect((await readStub()).prompts[0].message).toBe('Open Microsoft Excel?')

    // 5d. HTTP 302 redirect to zoommtg:// (will-redirect)
    await resetStub()
    await realClick(hubId, '#zoom-redirect')
    await expect.poll(async () => (await readStub()).launched).toEqual(['zoommtg://zoom.us/join?confno=123456'])
    expect((await readStub()).prompts[0].message).toBe('Open Zoom?')

    // 5e. Security hard-blocks: ms-msdt, Office file:// URI, and powershell: must NEVER prompt or launch
    await resetStub()
    await realClick(hubId, '#bad-msdt')
    await realClick(hubId, '#bad-office')
    await realClick(hubId, '#bad-ps')
    // Trigger a safe Slack click with "Always allow" checked right after -> proves the earlier 3 dangerous ones were skipped (0 prompts/launches for them)
    await setNextDialog(0, true)
    await realClick(hubId, '#slack-btn')
    await expect.poll(async () => (await readStub()).launched).toEqual(['slack://channel?team=T1&id=C1'])
    expect((await readStub()).prompts).toHaveLength(1)
    expect((await readStub()).prompts[0].message).toBe('Open Slack?')

    // 5f. Always-allow skips prompt on next user click
    await resetStub()
    await realClick(hubId, '#slack-btn')
    await expect.poll(async () => (await readStub()).launched).toEqual(['slack://channel?team=T1&id=C1'])
    expect((await readStub()).prompts).toHaveLength(0)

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
