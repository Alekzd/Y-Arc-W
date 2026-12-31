import { expect, test } from '@playwright/test'
import { app, base, dispatch, inActiveTab, mod, openTab, overlayKind, sidebar, space, state, useSharedApp } from './app'

useSharedApp()

const dockedLayout = async () => (await state()).layout.devtools?.[0]
const dockedDevtoolsUrl = (id: string): Promise<string> =>
  app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    return browser.devtools.viewOf(browser.live.get(tabId))?.webContents.getURL() ?? ''
  }, id)
const detachedOpen = () => app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.isDevToolsOpened())

/** Opens the Developer Tools of the tab `id` docked beside it, and waits until they have loaded. */
async function dockDevtools(id: string): Promise<void> {
  await dispatch({ type: 'devtools', id })
  await expect.poll(async () => (await dockedDevtoolsUrl(id)).startsWith('devtools:'), { message: 'the Developer Tools loaded' }).toBe(true)
}

test('the Developer Tools command docks them beside the page, they leave and come back with their tab, and the command closes them', async () => {
  const id = await openTab('/devtools-docked')

  await dispatch({ type: 'devtools' })
  const bar = (await sidebar()).locator('.devtools-bar')
  await expect(bar).toBeVisible()
  await expect.poll(async () => (await dockedDevtoolsUrl(id)).startsWith('devtools:')).toBe(true)
  const { content, devtools } = (await state()).layout
  expect(content.x + content.width).toBeLessThan(devtools![0].bar.x)
  expect(await detachedOpen(), 'they are not also in a window of their own').toBe(false)

  await openTab('/devtools-second')
  await expect(bar).toHaveCount(0)
  expect(await dockedLayout()).toBeUndefined()

  await dispatch({ type: 'activate', id })
  await expect(bar).toBeVisible()
  expect(await dockedLayout()).toMatchObject({ id })

  await dispatch({ type: 'devtools' })
  await expect(bar).toHaveCount(0)
  expect(await dockedDevtoolsUrl(id)).toBe('')
})

test('Pop Out moves docked Developer Tools to their own window, and the Developer Tools command closes them there', async () => {
  const id = await openTab('/devtools-pop-out')
  await dockDevtools(id)
  const bar = (await sidebar()).locator('.devtools-bar')

  await bar.getByTitle('Open in a separate window').click()
  await expect(bar).toHaveCount(0)
  await expect.poll(detachedOpen).toBe(true)

  await dispatch({ type: 'devtools' })
  await expect.poll(detachedOpen).toBe(false)
})

test('closing a tab closes its docked Developer Tools', async () => {
  const id = await openTab('/devtools-closed-tab')
  await dockDevtools(id)
  const devtoolsId: number = await app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    return browser.devtools.viewOf(browser.live.get(tabId)).webContents.id
  }, id)

  await dispatch({ type: 'close', id })

  await expect.poll(() => app.evaluate(({ webContents }, devtools) => !webContents.fromId(devtools) || webContents.fromId(devtools)!.isDestroyed(), devtoolsId)).toBe(true)
})

const pressInDockedDevtools = (keyCode: string, modifiers: string[]) =>
  app.evaluate(
    (_electron, [key, held]) => {
      const browser = (globalThis as any).arcBrowser
      browser.devtools.viewOf(browser.activeTab()).webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held })
    },
    [keyCode, modifiers] as const
  )

test('in docked Developer Tools, the find shortcut is their own search, F12 closes them, and YARC shortcuts work', async () => {
  const id = await openTab('/devtools-keys')
  await dockDevtools(id)

  await pressInDockedDevtools('F', [mod])
  // Keys reach main in order: once F12 has closed the Developer Tools, the find shortcut before it has been handled.
  await pressInDockedDevtools('F12', [])
  await expect.poll(dockedLayout).toBeUndefined()
  expect(await overlayKind()).toBe('none')

  await dockDevtools(id)
  await pressInDockedDevtools('T', [mod])
  await expect.poll(overlayKind).toBe('command')
})

test('dragging the edge of docked Developer Tools resizes them', async () => {
  await dispatch({ type: 'settings', patch: { devtoolsWidth: 320 } })
  await dockDevtools(await openTab('/devtools-resize'))
  const ui = await sidebar()
  await expect.poll(async () => (await ui.locator('.devtools-bar').boundingBox())?.width).toBe(320)
  const edge = (await ui.locator('.devtools-resize').boundingBox())!

  await ui.mouse.move(edge.x + edge.width / 2, edge.y + 200)
  await ui.mouse.down()
  await ui.mouse.move(edge.x + edge.width / 2 + 30, edge.y + 200, { steps: 5 })
  await ui.mouse.up()

  await expect.poll(async () => (await dockedLayout())?.bar.width).toBe(290)
  await expect.poll(async () => (await ui.locator('.devtools-bar').boundingBox())?.width).toBe(290)
})

const selectedInElementsPanel = () =>
  app.evaluate(async () => {
    const browser = (globalThis as any).arcBrowser
    const devtools = browser.devtools.viewOf(browser.activeTab())?.webContents
    if (!devtools?.getURL().startsWith('devtools:')) return ''
    return devtools.executeJavaScript(`(() => {
      const roots = [document]
      for (const root of roots) {
        const selected = root.querySelector('.elements-tree-outline li.selected')
        if (selected) return selected.textContent
        for (const element of root.querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot)
      }
      return ''
    })()`)
  })

/** Puts a square in a corner of the page in front, and gives the point in its middle. */
const squareInCorner = (corner: 'left' | 'right', id: string) =>
  inActiveTab<{ x: number; y: number }>(`(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="${id}" style="position:fixed;top:0;${corner}:0;width:80px;height:80px"></div>')
    return { x: ${corner === 'left' ? '40' : 'innerWidth - 40'}, y: 40 }
  })()`)

const inspectAt = (point: { x: number; y: number }) =>
  app.evaluate((_electron, { x, y }) => {
    const browser = (globalThis as any).arcBrowser
    browser.inspect(browser.activeTab(), x, y)
  }, point)

test('Inspect docks Developer Tools and selects the element under the pointer', async () => {
  await openTab('/devtools-inspect')
  const point = await squareInCorner('left', 'left-corner')

  await inspectAt(point)

  await expect((await sidebar()).locator('.devtools-bar')).toBeVisible()
  await expect.poll(selectedInElementsPanel).toContain('left-corner')
})

test('Inspect selects the element under the pointer even where the Developer Tools it docks then cover it', async () => {
  await openTab('/devtools-inspect-right-edge')
  const point = await squareInCorner('right', 'right-corner')

  await inspectAt(point)

  await expect.poll(selectedInElementsPanel).toContain('right-corner')
})

/** Opens /devtools-split-left with /devtools-split-right beside it, each with its Developer Tools docked. */
async function splitWithDevtools(): Promise<{ leftId: string; rightId: string }> {
  const leftId = await openTab('/devtools-split-left')
  await dispatch({ type: 'open', url: `${base}/devtools-split-right`, where: 'split' })
  const rightId = (await space()).today.find((tab) => tab.url.endsWith('/devtools-split-right'))!.id
  for (const id of [leftId, rightId]) await dockDevtools(id)
  return { leftId, rightId }
}

test('in split view, each pane docks its own Developer Tools beside it, which stay when focus moves and close one pane at a time', async () => {
  const { leftId, rightId } = await splitWithDevtools()

  const { views, devtools } = (await state()).layout
  const paneOf = (id: string) => views.find((view) => view.id === id)!.rect
  const barOf = (id: string) => devtools!.find((docked) => docked.id === id)!.bar
  expect(paneOf(leftId).x + paneOf(leftId).width).toBeLessThan(barOf(leftId).x)
  expect(barOf(leftId).x + barOf(leftId).width).toBeLessThan(paneOf(rightId).x)
  expect(paneOf(rightId).x + paneOf(rightId).width).toBeLessThan(barOf(rightId).x)
  const devtoolsIds = await app.evaluate((_electron, ids) => {
    const browser = (globalThis as any).arcBrowser
    return ids.map((id) => browser.devtools.viewOf(browser.live.get(id)).webContents.id)
  }, [leftId, rightId])
  expect(devtoolsIds[0]).not.toBe(devtoolsIds[1])

  await dispatch({ type: 'activate', id: leftId })
  expect((await space()).activeItemId).toBe(leftId)
  const after = (await state()).layout
  expect(after.devtools).toEqual(devtools)
  expect(after.views).toEqual(views)

  await dispatch({ type: 'devtools', id: rightId })

  expect((await state()).layout.devtools?.map((docked) => docked.id)).toEqual([leftId])
})

test('Peek covers docked Developer Tools instead of squeezing beside them', async () => {
  await dockDevtools(await openTab('/devtools-peek'))
  const { content, devtools } = (await state()).layout
  const docked = devtools![0]

  await app.evaluate((_electron, [profileId, url]) => (globalThis as any).arcBrowser.openPeek(profileId, url), [(await space()).profileId, `${base}/devtools-peeked`] as const)

  await expect.poll(async () => (await state()).peek?.url).toBe(`${base}/devtools-peeked`)
  const shown = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return { overlay: browser.window.overlay.getBounds(), card: browser.cur.peek.tab.view.getBounds() }
  })
  expect(shown.overlay.x).toBe(content.x)
  expect(shown.overlay.x + shown.overlay.width).toBe(docked.bar.x + docked.bar.width)
  expect(shown.card.x + shown.card.width).toBeGreaterThan(docked.bar.x)
})

test('a second window that selects the tab takes its Developer Tools, and the first keeps no empty bar', async () => {
  const id = await openTab('/devtools-two-windows')
  await dockDevtools(id)

  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  // A window that comes to the front takes back the pages it shares, so select the tab once the new one is in front.
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === (globalThis as any).arcBrowser.wins[1].main.win)).toBe(true)

  await app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[1], () => browser.activate(tabId))
  }, id)

  const barsPerWindow = () => app.evaluate(() => (globalThis as any).arcBrowser.wins.map((appWindow: any) => (appWindow.layout.devtools ?? []).length))
  await expect.poll(barsPerWindow).toEqual([0, 1])
})
