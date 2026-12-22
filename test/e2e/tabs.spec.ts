import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PinnedFolder } from '../../src/shared/types'
import {
  activeTabId,
  answerSaveDialogWith,
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  downloadsGoToNewFolder,
  inActiveTab,
  openTab,
  overlay,
  pageWithUrl,
  restart,
  scratchFolder,
  serveFeed,
  sidebar,
  space,
  state,
  useApp,
  userData
} from './app'

useApp()

test('a link that opens in a new window opens as a new tab below existing Today tabs', async () => {
  await openTab('/one')

  await (await pageWithUrl('/one')).locator('#blank').click()

  await expect.poll(async () => (await space()).today.map((t) => t.url)).toEqual([`${base}/one`, `${base}/child-of-one`])
  await expect.poll(async () => (await space()).activeItemId).toBe((await space()).today[1].id)
})

test('a pinned tab remembers its address, and closing it goes back there', async () => {
  const id = await openTab('/one')
  await dispatch({ type: 'togglePin', id })
  await (await pageWithUrl('/one')).locator('#same').click()
  await expect.poll(async () => (await state()).live[id]?.url).toBe(`${base}/next-one`)
  await expect((await sidebar()).locator('.row .slash')).toHaveCount(1)

  await dispatch({ type: 'close', id })

  const pinned = (await space()).pinned.find((node) => node.id === id)
  expect(pinned?.kind === 'tab' && pinned.url).toBe(`${base}/one`)
  expect((await state()).live[id]).toBeUndefined()
})

test("a live folder fills itself from a site's feed, follows it on refresh, and takes its tabs with it when deleted", async () => {
  const folder = async () => (await space()).pinned.find((node): node is PinnedFolder => node.kind === 'folder' && !!node.live)
  const posts = async () => (await folder())?.children.map((child) => (child.kind === 'tab' ? child.savedTitle : child.kind))
  serveFeed(['a', 'b'])

  await dispatch({ type: 'saveLiveFolder', name: '', source: { kind: 'feed', url: `${base}/blog` } })

  await expect.poll(posts).toEqual(['Post a', 'Post b'])
  expect((await folder())?.name).toBe('127.0.0.1')
  await expect((await sidebar()).locator('.row', { hasText: 'Post b' })).toBeVisible()

  const firstPost = (await folder())!.children[0]
  serveFeed(['c', 'a'])
  await dispatch({ type: 'refreshLiveFolder', id: (await folder())!.id })

  await expect.poll(posts).toEqual(['Post c', 'Post a'])
  expect((await folder())!.children[1].id, 'a post still in the feed keeps its tab').toBe(firstPost.id)

  await dispatch({ type: 'deleteFolder', id: (await folder())!.id })

  expect(await folder()).toBeUndefined()
  expect((await space()).pinned.some((node) => node.id === firstPost.id)).toBe(false)
})

test('closing a Today tab archives it, and it can be reopened', async () => {
  const id = await openTab('/left')

  await dispatch({ type: 'close', id })

  expect((await space()).today.some((tab) => tab.id === id)).toBe(false)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.store.state.archive[0].url)).toBe(`${base}/left`)

  await dispatch({ type: 'reopenClosed' })

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/left`)
})

test('find in page counts the matches', async () => {
  await openTab('/findpage')

  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  await (await overlay()).locator('.findbar input').fill('findme')

  await expect((await overlay()).locator('.findbar .count')).toHaveText(/\/3$/)
})

test('letting go of Ctrl after a few Ctrl+Tabs selects the tab the switcher shows', async () => {
  // Chromium drops a view's key-ups after a key-down the browser handled: once the overlay had
  // handled a Ctrl+Tab, releasing Ctrl never arrived and the switcher stayed open.
  // A page still loading takes the keyboard when it finishes, which would close the switcher: openTab waits for each.
  for (const path of ['/switch-a', '/switch-b', '/switch-c']) await openTab(path)
  const key = (view: 'page' | 'overlay', type: 'keyDown' | 'keyUp', keyCode: string, modifiers: string[]) =>
    app.evaluate(
      (_electron, [view, type, keyCode, modifiers]) => {
        const browser = (globalThis as any).arcBrowser
        const wc = view === 'page' ? browser.activeTab().wc : browser.window.overlay.webContents
        wc.sendInputEvent({ type, keyCode, modifiers })
      },
      [view, type, keyCode, modifiers] as const
    )
  const switcher = () => app.evaluate(() => (globalThis as any).arcBrowser.cur.switcher as { order: string[]; index: number } | undefined)

  await key('page', 'keyDown', 'Tab', ['control'])
  await expect.poll(async () => (await switcher())?.index).toBe(1)
  // The overlay has the keyboard now: the next Tab is the one it handles.
  await key('overlay', 'keyDown', 'Tab', ['control'])
  await expect.poll(async () => (await switcher())?.index).toBe(2)
  const { order, index } = (await switcher())!
  await key('overlay', 'keyUp', 'Control', [])

  await expect.poll(switcher).toBeUndefined()
  expect((await space()).activeItemId).toBe(order[index])
})

test('a finished download can be dragged out of the Downloads panel as its file', async () => {
  const folder = await downloadsGoToNewFolder()
  await openTab('/download-from-here')
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), `${base}/report.txt`)
  await expect.poll(async () => (await state()).downloads[0]?.state).toBe('completed')
  const file = (await state()).downloads[0].path
  expect(file).toBe(join(folder, 'report.txt'))
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: 'report.txt' })
  await expect(row).toHaveAttribute('draggable', 'true')
  // A test can't make a real drag out of the window, so keep the one main starts.
  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.overlay.webContents.startDrag = (item: Electron.Item) => {
      ;(globalThis as any).dragged = { file: item.file, icon: typeof item.icon !== 'string' && !item.icon.isEmpty() }
    }
  })

  // Main ignores a drag until the file's icon, fetched when the download finished, is ready: so drag until it starts one.
  await expect
    .poll(async () => {
      await row.dispatchEvent('dragstart')
      return app.evaluate(() => (globalThis as any).dragged)
    })
    .toEqual({ file, icon: true })
})

test('a target=_blank download link finishes downloading without leaving a blank tab open', async () => {
  const folder = await downloadsGoToNewFolder()
  const openerHtml = `<!doctype html><title>Opener</title><a id="dl" href="${base}/report.txt" target="_blank">Download</a>`
  const openerId = await openTab(`data:text/html,${encodeURIComponent(openerHtml)}`)
  const page = await pageWithUrl('data:text/html')

  await page.locator('#dl').click()

  await expect.poll(async () => (await state()).downloads[0]?.state).toBe('completed')
  expect((await state()).downloads[0]?.path).toBe(join(folder, 'report.txt'))
  await expect.poll(async () => (await space()).today.map((t) => t.id)).toEqual([openerId])
  await expect.poll(activeTabId).toBe(openerId)
  expect((await state()).archive).toHaveLength(0)
})

test('a page is not offered the sign-in prompt YARC cannot show, so sign-in buttons open their popup instead', async () => {
  await openTab('/sign-in')
  expect(await inActiveTab('typeof IdentityCredential')).toBe('undefined')
})

test('a page cannot make itself an area that drags the window', async () => {
  // Like Linear's web app: a page-sized `-webkit-app-region: drag` would otherwise swallow
  // every click over the page, including on the overlay panels above it.
  const html = '<div id="d" style="-webkit-app-region: drag !important; position: fixed; inset: 0">drag me</div>'

  await dispatch({ type: 'open', url: `data:text/html,${encodeURIComponent(html)}`, where: 'tab' })

  const page = await pageWithUrl('data:text/html')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.getElementById('d')!).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
})

test('Whole Page captures the full length of a page, past what is on screen', async () => {
  await openTab(`data:text/html,${encodeURIComponent('<!doctype html><title>Long page</title><body style="margin:0"><div style="height:3000px;background:linear-gradient(red,blue)"></div>')}`)

  const size = await app.evaluate(async ({ clipboard, nativeImage }) => {
    const browser = (globalThis as any).arcBrowser
    const tab = browser.activeTab()
    clipboard.clear()
    await browser.canvases.capture(tab, { x: 0, y: 0, width: 10, height: 10 }, 'copy', true)
    const png = await (await clipboard.read())[0].getType('image/png')
    return { image: nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize(), view: tab.view.getBounds(), attached: tab.wc.debugger.isAttached() }
  })

  expect(size.image.height).toBeGreaterThan(size.view.height)
  expect(size.image.height / size.image.width).toBeGreaterThan(2)
  expect(size.attached, 'the debugger it borrows is let go').toBe(false)
})

test('the menu of a page offers to print it, saves it to a file and shows its source in a new tab, which it still shows after a restart', async () => {
  await openTab('/page-menu')
  const page = await pageWithUrl('/page-menu')
  const savedTo = join(scratchFolder(), 'page.html')
  await answerSaveDialogWith(savedTo)
  await captureNextMenu('saveMenu')
  await page.mouse.click(600, 400, { button: 'right' })
  expect(await capturedMenuLabels('saveMenu')).toEqual(expect.arrayContaining(['Save Page As…', 'Print…', 'View Page Source']))

  await chooseFromCapturedMenu('saveMenu', 'Save Page As…')

  await expect.poll(() => existsSync(savedTo) && readFileSync(savedTo, 'utf8')).toContain('page-menu')

  await captureNextMenu('sourceMenu')
  await page.mouse.click(600, 400, { button: 'right' })
  await capturedMenuLabels('sourceMenu')

  await chooseFromCapturedMenu('sourceMenu', 'View Page Source')

  const sourceTab = async () => {
    const { live } = await state()
    return (await space()).today.find((tab) => live[tab.id]?.title === `view-source:${base.replace('http://', '')}/page-menu` && live[tab.id]?.loading === false)
  }
  await expect.poll(sourceTab, { message: 'a new tab has loaded the page’s source' }).toBeTruthy()
  expect((await sourceTab())!.url, 'the tab keeps the source’s address once Chromium reports the navigation').toBe(`view-source:${base}/page-menu`)

  await restart()

  expect((await space()).today.map((tab) => tab.url)).toContain(`view-source:${base}/page-menu`)
})

test('a pinned tab (root and inside a folder) unloads on close (-) then deletes on remove (x) and can be reopened', async () => {
  const rootId = await openTab('/pinned-root')
  await dispatch({ type: 'togglePin', id: rootId })

  const nestedId = await openTab('/pinned-nested')
  await dispatch({ type: 'togglePin', id: nestedId })

  await dispatch({ type: 'newFolder', name: 'Pinned Folder' })
  const folderNode = (await space()).pinned.find(
    (node): node is PinnedFolder => node.kind === 'folder' && node.name === 'Pinned Folder'
  )
  expect(folderNode).toBeTruthy()
  const folderId = folderNode!.id

  await dispatch({ type: 'move', id: nestedId, to: { section: 'pinned', folderId, index: 0 } })

  const ui = await sidebar()
  const rootRow = ui.locator('.row', { hasText: 'Page pinned-root' })
  const nestedRow = ui.locator('.row', { hasText: 'Page pinned-nested' })
  await expect(rootRow).toBeVisible()
  await expect(nestedRow).toBeVisible()

  // Live root pinned tab shows '-' (pinned-close-btn) -> unloads & switches to '×' (pinned-remove-btn.is-delete)
  await expect(rootRow.locator('[data-testid="pinned-close-btn"]')).toHaveCount(1)
  await rootRow.hover()
  await rootRow.locator('[data-testid="pinned-close-btn"]').click()

  await expect.poll(async () => (await state()).live[rootId]).toBeUndefined()
  expect((await space()).pinned.some((node) => node.id === rootId)).toBe(true)
  await expect(rootRow.locator('[data-testid="pinned-remove-btn"].is-delete')).toHaveCount(1)

  // Clicking '×' removes root pinned tab from space.pinned
  await rootRow.hover()
  await rootRow.locator('[data-testid="pinned-remove-btn"]').click()
  await expect.poll(async () => (await space()).pinned.some((node) => node.id === rootId)).toBe(false)
  await expect(rootRow).toHaveCount(0)

  // Live nested folder pinned tab shows '-' -> unloads & switches to '×' -> removes from folder children
  await expect(nestedRow.locator('[data-testid="pinned-close-btn"]')).toHaveCount(1)
  await nestedRow.hover()
  await nestedRow.locator('[data-testid="pinned-close-btn"]').click()

  await expect.poll(async () => (await state()).live[nestedId]).toBeUndefined()
  const folderAfterUnload = (await space()).pinned.find(
    (node): node is PinnedFolder => node.kind === 'folder' && node.id === folderId
  )
  expect(folderAfterUnload?.children.some((child) => child.id === nestedId)).toBe(true)
  await expect(nestedRow.locator('[data-testid="pinned-remove-btn"].is-delete')).toHaveCount(1)

  await nestedRow.hover()
  await nestedRow.locator('[data-testid="pinned-remove-btn"]').click()
  await expect.poll(async () => {
    const folderNow = (await space()).pinned.find(
      (node): node is PinnedFolder => node.kind === 'folder' && node.id === folderId
    )
    return folderNow?.children.some((child) => child.id === nestedId) ?? false
  }).toBe(false)
  await expect(nestedRow).toHaveCount(0)

  // Both removed pinned tabs are archived and restorable via reopenClosed
  await dispatch({ type: 'reopenClosed' })
  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toContain(`${base}/pinned-nested`)
  await dispatch({ type: 'reopenClosed' })
  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toContain(`${base}/pinned-root`)
})

const pageColorAt = (tabId: string) => () =>
  app.evaluate(async (_electron, targetId) => {
    const tab = (globalThis as any).arcBrowser.live.get(targetId)
    if (!tab) return 'no tab'
    try {
      const image = await tab.wc.capturePage({ x: 250, y: 250, width: 4, height: 4 })
      const bitmap = image.toBitmap()
      return [bitmap[2], bitmap[1], bitmap[0]]
    } catch (error) {
      return String(error)
    }
  }, tabId)

test('in dark mode, a page with no background of its own still paints white', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const id = await openTab('/dark-plain')
  await expect.poll(pageColorAt(id)).toEqual([255, 255, 255])
})

test('in dark mode, a site-opened blank popup written with document.write paints white', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const openerId = await openTab('/dark-opener')
  const page = await pageWithUrl('/dark-opener')
  await page.evaluate(() => {
    const popup = window.open('')
    if (!popup) throw new Error('popup blocked')
    popup.document.write('<body>written</body>')
    popup.document.close()
  })
  await expect.poll(activeTabId).not.toBe(openerId)
  const popupId = await activeTabId()
  await expect.poll(pageColorAt(popupId)).toEqual([255, 255, 255])
})

test('in dark mode, an unstyled page that is still loading already shows white', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  await dispatch({ type: 'open', url: `${base}/streaming-unstyled`, where: 'tab' })
  const id = await activeTabId()
  await expect.poll(async () => (await state()).live[id]?.title).toBe('Streaming')
  await expect.poll(pageColorAt(id)).toEqual([255, 255, 255])
  expect((await state()).live[id]?.loading).toBe(true)
})

test('a page that fails to load leaves only its site in the log, in an incognito window too', async () => {
  const log = () => readFileSync(join(userData, 'logs', 'main.log'), 'utf8')
  // Chromium refuses port 1 at once, so the load fails without a server.
  await dispatch({ type: 'open', url: 'http://127.0.0.1:1/account(b)?token=from-a-tab', where: 'tab' })
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openIncognito(url), "http://127.0.0.1:1/it's-private?q=from-incognito")

  await expect.poll(() => log().match(/Failed to load URL: http:\/\/127\.0\.0\.1:1 with/g)?.length ?? 0).toBe(2)
  expect(log()).not.toMatch(/account|from-a-tab|private|from-incognito/)
})
