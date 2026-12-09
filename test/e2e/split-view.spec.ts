import { expect, test, type Page } from '@playwright/test'
import { app, base, dispatch, openTab, overlay, sidebar, space, state, useApp } from './app'

useApp()

test('split view shows two pages side by side, and closing it shows one again', async () => {
  await openTab('/left')
  await dispatch({ type: 'open', url: `${base}/right`, where: 'split' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  const views = (await state()).layout.views
  expect(views[0].rect.x + views[0].rect.width).toBeLessThan(views[1].rect.x)

  await dispatch({ type: 'unsplit' })

  await expect.poll(async () => (await state()).layout.views.length).toBe(1)
})

/** Fires an HTML drag event on the sidebar row titled `title` (a real mouse drag can't be held from here). */
const dragRow = (page: Page, title: string, type: string, fractionX = 0.5, fractionY = 0.5) =>
  page.evaluate(
    ({ title, type, fractionX, fractionY }) => {
      // A dropped tab can already be part of another row (a split) when dragend fires; dragend reaches the sidebar either way.
      const row = [...document.querySelectorAll('.row')].find((candidate) => candidate.querySelector('.title')?.textContent === title) ?? (type === 'dragend' ? document.querySelector('.sidebar') : null)!
      const pageGlobals = window as unknown as { transfer?: DataTransfer }
      if (type === 'dragstart') pageGlobals.transfer = new DataTransfer()
      const rect = row.getBoundingClientRect()
      row.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: rect.left + rect.width * fractionX, clientY: rect.top + rect.height * fractionY, dataTransfer: pageGlobals.transfer }))
    },
    { title, type, fractionX, fractionY }
  )

/** Fires a drag event over the page area's drop layer, once it is there, at a fraction of its size. */
const dragOverPage = (page: Page, type: 'dragover' | 'drop', fractionX: number, fractionY: number) =>
  page.evaluate(
    ({ type, fractionX, fractionY }) => {
      const dropLayer = document.querySelector('.split-drop')
      const rect = dropLayer?.getBoundingClientRect()
      if (rect) dropLayer!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: rect.left + rect.width * fractionX, clientY: rect.top + rect.height * fractionY, dataTransfer: new DataTransfer() }))
    },
    { type, fractionX, fractionY }
  )

const dropLayerShown = () =>
  app.evaluate(() => {
    const mainWindow = (globalThis as any).arcBrowser.window
    return mainWindow.win.contentView.children.includes(mainWindow.overlay)
  })

const splitLayouts = async () => {
  const snapshot = await state()
  const current = snapshot.spaces.find((candidate) => candidate.id === snapshot.activeSpaceId)!
  const items = [...current.today, ...snapshot.profiles.flatMap((profile) => profile.favorites)]
  const shape = (node: any): string =>
    node.itemId ? items.find((item) => item.id === node.itemId)!.url.split('/').pop()! : `${node.dir}(${node.children.map(shape).join(', ')})`
  return current.splits.map((split) => shape(split.root))
}

/** Opens a tab for each name, and waits until the sidebar shows each by its page's title, which the drags find rows by. */
async function openTabsInSidebar(names: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const name of names) ids.push(await openTab(`/${name}`))
  for (const name of names) await expect((await sidebar()).locator('.row .title', { hasText: `Page ${name}` })).toBeVisible()
  return ids
}

test('dragging sidebar tabs onto the page and onto a split row builds a split, and a drag let go elsewhere changes nothing', async () => {
  const [, dragB] = await openTabsInSidebar(['drag-a', 'drag-b', 'drag-c'])
  await dispatch({ type: 'activate', id: dragB })
  const ui = await sidebar()

  await dragRow(ui, 'Page drag-a', 'dragstart')
  await expect.poll(dropLayerShown).toBe(true)
  await dragRow(ui, 'Page drag-a', 'dragend')
  await expect.poll(dropLayerShown).toBe(false)
  expect(await splitLayouts()).toEqual([])

  await dragRow(ui, 'Page drag-a', 'dragstart')
  await expect.poll(dropLayerShown).toBe(true)
  const page = await overlay()
  // A dragged tab keeps sending dragover while it is held; the drop layer answers once it has heard what is dragged.
  await expect
    .poll(async () => {
      await dragOverPage(page, 'dragover', 0.1, 0.5)
      return page.locator('.split-drop-zone.left').isVisible()
    })
    .toBe(true)

  await dragOverPage(page, 'drop', 0.1, 0.5)
  await dragRow(ui, 'Page drag-a', 'dragend')

  await expect.poll(splitLayouts).toEqual(['row(drag-a, drag-b)'])
  await expect.poll(dropLayerShown, 'the drop layer is gone').toBe(false)

  await expect(ui.locator('.split-row')).toBeVisible()
  await dragRow(ui, 'Page drag-c', 'dragstart')
  // The split is one sidebar row, a half per tab: over the middle of drag-a's half, right of its center, the tab joins right of drag-a.
  await expect
    .poll(async () => {
      await dragRow(ui, 'Page drag-a', 'dragover', 0.4, 0.5)
      return ui.locator('.split-preview').isVisible()
    })
    .toBe(true)

  await dragRow(ui, 'Page drag-a', 'drop', 0.4, 0.5)
  await dragRow(ui, 'Page drag-c', 'dragend')

  await expect.poll(splitLayouts).toEqual(['row(drag-a, drag-c, drag-b)'])
  await expect.poll(dropLayerShown, 'the drop layer is gone').toBe(false)
})

const newCanvas = (name: string): Promise<string> =>
  app.evaluate((_electron, canvasName) => {
    const browser = (globalThis as any).arcBrowser
    const id = browser.canvases.create(browser.space, canvasName).id
    browser.changed()
    return id
  }, name)

test('a canvas row lives in the unified Work section, highlights while active, ignores web-tab drag hints, and reorders on canvas drag', async () => {
  await openTabsInSidebar(['canvas-drag'])
  const ui = await sidebar()
  const canvasSection = ui.locator('.work-section')
  const canvasRow = canvasSection.locator('.row.canvas', { hasText: 'Drop target' })
  const canvasId = await newCanvas('Drop target')
  const secondId = await newCanvas('Second canvas')
  await expect(canvasRow).toBeVisible()
  await expect(canvasRow).toHaveClass('row canvas')

  await dispatch({ type: 'activate', id: canvasId })
  await expect(canvasRow).toContainClass('active')

  // Dragging a web tab over a pure Canvas row must not show canvas drop indicators
  await dragRow(ui, 'Page canvas-drag', 'dragstart')
  await dragRow(ui, 'Drop target', 'dragover', 0.5, 0.2)
  await expect(canvasRow).not.toContainClass('drop-before')
  await dragRow(ui, 'Page canvas-drag', 'dragend')

  // Dragging another pure Canvas over Drop target shows before/after indicators and reorders
  await dragRow(ui, 'Second canvas', 'dragstart')
  await dragRow(ui, 'Drop target', 'dragover', 0.5, 0.2)
  await expect(canvasRow).toContainClass('drop-before')
  await dragRow(ui, 'Drop target', 'dragover', 0.5, 0.8)
  await expect(canvasRow).toContainClass('drop-after')
  await dragRow(ui, 'Drop target', 'dragover', 0.5, 0.2)
  await dragRow(ui, 'Drop target', 'drop', 0.5, 0.2)
  await dragRow(ui, 'Second canvas', 'dragend')
  await expect(canvasRow).not.toContainClass('drop-before')

  await expect.poll(async () => {
    const titles = await canvasSection.locator('.row.canvas .title').allTextContents()
    return titles
  }).toEqual(['Second canvas', 'Drop target'])
  expect(secondId).not.toBe(canvasId)
})

/** Opens /bar-a and /bar-b in a split, bar-a on the left. */
async function splitOfTwo(): Promise<{ left: string; right: string }> {
  const left = await openTab('/bar-a')
  const right = await openTab('/bar-b')
  await dispatch({ type: 'activate', id: left })
  await dispatch({ type: 'placeInSplit', id: right, target: left, side: 'right' })
  return { left, right }
}

test('a split is one sidebar row with a half for each tab that focuses its pane, and each pane has a bar whose close button closes just that tab', async () => {
  const { left, right } = await splitOfTwo()
  const ui = await sidebar()

  await expect(ui.locator('.split-row .half .title')).toHaveText(['Page bar-a', 'Page bar-b'])
  await expect(ui.locator('.row:not(.split-row) .title', { hasText: /^Page bar-/ })).toHaveCount(0)
  await expect(ui.locator('.pane-bar')).toHaveCount(2)
  const views = (await state()).layout.views
  expect(views.map((view) => view.rect.y - view.bar!.y)).toEqual([32, 32])

  await dispatch({ type: 'activate', id: right })
  await expect(ui.locator('.split-row .half .title')).toHaveText(['Page bar-a', 'Page bar-b'])
  await ui.locator('.split-row .half').first().click()
  await expect.poll(async () => (await space()).activeItemId).toBe(left)

  await expect(ui.locator('.pane-bar')).toHaveCount(2)
  await ui.locator('.pane-bar').nth(1).getByTitle('Close tab').click()

  await expect.poll(async () => (await space()).today.some((tab) => tab.id === right)).toBe(false)
  expect((await space()).today.some((tab) => tab.id === left)).toBe(true)
  expect((await space()).splits).toEqual([])
  await expect(ui.locator('.pane-bar')).toHaveCount(0)
})
