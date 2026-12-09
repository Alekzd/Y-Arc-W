import { expect, test } from '@playwright/test'
import { release } from 'node:os'
import {
  activeTabId,
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  closeOverlay,
  dispatch,
  inActiveTab,
  mod,
  openTab,
  overlay,
  overlayKind,
  pressInActiveTab,
  sidebar,
  space,
  state,
  useApp
} from './app'

useApp()

/** macOS 26 (Darwin 25) spaces the window buttons 23pt apart instead of 20. */
const trafficLightsWidth = Number(release().split('.')[0]) >= 25 ? 60 : 54

const trafficLights = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.getWindowButtonPosition())
const trafficLightsAtRight = () => app.evaluate((_electron, width) => (globalThis as any).arcBrowser.window.size().width - 13 - width, trafficLightsWidth)

// Chromium sends mouse moves at the real cursor when a window shows or its views change, which hide a peeking sidebar and end a drag:
// keep the window above or below the cursor (a corner of 1024×768 can still be under it).
async function moveWindowOffThePointer(): Promise<void> {
  const height = await app.evaluate(({ screen }) => {
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    const [above, below] = [cursor.y - area.y, area.y + area.height - cursor.y - 1]
    const windowHeight = Math.min(520, Math.max(above, below))
    ;(globalThis as any).arcBrowser.window.win.setBounds({ x: area.x, y: above > below ? cursor.y - windowHeight : cursor.y + 1, width: 800, height: windowHeight })
    return windowHeight
  })
  await expect.poll(async () => (await state()).layout.content.height, { message: 'the window has moved' }).toBeLessThan(height)
}

async function revealHiddenSidebar(): Promise<void> {
  await dispatch({ type: 'settings', patch: { sidebarVisible: false } })
  await dispatch({ type: 'sidebarReveal', show: true })
}

async function dragSidebarEdge(offsetX: number): Promise<void> {
  await moveWindowOffThePointer()
  const ui = await sidebar()
  const box = (await ui.locator('.sidebar-resize').boundingBox())!
  const pointerX = box.x + box.width / 2
  const pointerY = box.y + 200
  await ui.mouse.move(pointerX, pointerY)
  await ui.mouse.down()
  await ui.mouse.move(pointerX + offsetX, pointerY, { steps: 5 })
  await ui.mouse.up()
}

const sidebarShown = async () => (await state()).settings.sidebarVisible

async function chooseFromSidebarMenu(...path: string[]): Promise<void> {
  await app.evaluate(() => delete (globalThis as any).sidebarMenu)
  await captureNextMenu('sidebarMenu')
  await (await sidebar()).locator('.sidebar').dispatchEvent('contextmenu')
  await capturedMenuLabels('sidebarMenu')
  await app.evaluate((_electron, labels) => {
    let items: Electron.MenuItem[] = (globalThis as any).sidebarMenu.items
    for (const label of labels.slice(0, -1)) items = items.find((item) => item.label === label)!.submenu!.items
    items.find((item) => item.label === labels[labels.length - 1])!.click()
  }, path)
}

test('on Windows and Linux, pages start below the native window buttons, the strip above them drags the window, and the menu button opens Settings', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: macOS has the traffic lights and the menu bar instead')
  const ui = await sidebar()
  const nativeButtonsHeight = 40

  await dispatch({ type: 'settings', patch: { topToolbar: false, bookmarkBar: false } })
  await expect.poll(async () => (await state()).layout.content.y).toBe(nativeButtonsHeight)
  await expect.poll(() => ui.evaluate(() => (navigator as any).windowControlsOverlay?.visible)).toBe(true)
  await expect(ui.locator('.caption-strip')).toBeVisible()
  await expect(ui.locator('.caption-strip')).toHaveCSS('-webkit-app-region', 'drag')
  await expect(ui.locator('.caption-strip')).toHaveCSS('height', `${nativeButtonsHeight}px`)
  await expect(ui.locator('.win-controls')).toHaveCount(0)

  await captureNextMenu('appMenu')
  await ui.getByRole('button', { name: 'Menu', exact: true }).click()
  await capturedMenuLabels('appMenu')
  await chooseFromCapturedMenu('appMenu', 'Settings…')

  await expect.poll(overlayKind).toBe('settings')
})

test('on macOS, pages start just below the top of the window, with no Windows-style window buttons and no menu button, as the menu bar has the menus', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the traffic lights sit over the sidebar, and the menu bar has the menus')
  const ui = await sidebar()

  expect((await state()).layout.content.y).toBe(8)
  expect(await ui.evaluate(() => (navigator as any).windowControlsOverlay?.visible ?? false)).toBe(false)
  await expect(ui.getByRole('button', { name: 'Back', exact: true })).toBeVisible()
  await expect(ui.getByRole('button', { name: 'Menu', exact: true })).toHaveCount(0)
})

test('on macOS, the traffic lights sit at the outer top corner of the sidebar, on either side, also while it peeks', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the traffic lights')
  expect(await trafficLights()).toEqual({ x: 13, y: 16 })

  await dispatch({ type: 'settings', patch: { sidebarRight: true } })

  expect(await trafficLights()).toEqual({ x: await trafficLightsAtRight(), y: 16 })

  for (const sidebarRight of [false, true]) {
    await dispatch({ type: 'settings', patch: { sidebarVisible: false, sidebarRight } })

    await dispatch({ type: 'overlay', mode: { kind: 'sidebar' } })

    expect(await trafficLights()).toEqual({ x: sidebarRight ? await trafficLightsAtRight() : 13, y: 20 })
    await closeOverlay()
  }
})

test('on macOS, moving the sidebar to the right moves the traffic lights in every window', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the traffic lights')
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  const offsetsFromRightCorner = () =>
    app.evaluate((_electron, width) => {
      const wins = (globalThis as any).arcBrowser.wins
      return wins.map((mainWindow: any) => mainWindow.main.win.getWindowButtonPosition().x - (mainWindow.main.size().width - 13 - width))
    }, trafficLightsWidth)

  await dispatch({ type: 'settings', patch: { sidebarRight: true } })

  await expect.poll(offsetsFromRightCorner).toEqual([0, 0])
})

test('Ctrl/Cmd+S hides the sidebar, the page grows into its place, and Ctrl/Cmd+S shows the sidebar again', async () => {
  await openTab('/sidebar-keys')
  const before = (await state()).layout.content

  await pressInActiveTab('S', [mod])

  await expect.poll(sidebarShown).toBe(false)
  expect((await state()).layout.content.width).toBeGreaterThan(before.width)

  await pressInActiveTab('S', [mod])

  await expect.poll(sidebarShown).toBe(true)
})

test("a shortcut changed in Settings by pressing new keys runs its command with them, and only its old keys reach the page", async () => {
  await openTab('/new-keys')
  await inActiveTab(`window.keys = []; addEventListener('keydown', (event) => keys.push(event.code))`)
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'shortcuts' } })
  const keys = (await overlay()).locator('.set-shortcut', { hasText: 'Toggle Sidebar' }).getByTitle('Change shortcut')
  await keys.click()
  await expect(keys).toHaveText('Press keys…')

  await app.evaluate((_electron, modifiers) => {
    const wc = (globalThis as any).arcBrowser.window.overlay.webContents
    wc.focus()
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Y', modifiers })
  }, [mod, 'shift'])

  await expect.poll(async () => (await state()).settings.shortcuts.toggleSidebar).toEqual([mod === 'meta' ? 'Cmd+Shift+Y' : 'Ctrl+Shift+Y'])
  await closeOverlay()

  await pressInActiveTab('S', [mod])

  await expect.poll(() => inActiveTab('keys.join()')).toBe('KeyS')
  expect(await sidebarShown()).toBe(true)

  await pressInActiveTab('Y', [mod, 'shift'])
  await expect.poll(sidebarShown).toBe(false)
  // Keys reach a page in the order they were sent: once A has arrived, Y would have too.
  await pressInActiveTab('A', [])
  await expect.poll(() => inActiveTab('keys.join()')).toBe('KeyS,KeyA')
})

test('dragging the edge of the sidebar resizes the sidebar and the page, down to 200 pixels at the narrowest', async () => {
  const before = (await state()).settings.sidebarWidth

  await dragSidebarEdge(60)

  await expect.poll(async () => (await state()).settings.sidebarWidth).toBe(before + 60)
  await expect.poll(async () => (await state()).layout.content.x).toBe(before + 60)
  await expect.poll(async () => (await (await sidebar()).locator('.sidebar').boundingBox())?.width).toBe(before + 60)

  await dragSidebarEdge(-1000)

  await expect.poll(async () => (await state()).settings.sidebarWidth).toBe(200)
})

test("a favorite shows at the top of the sidebar and belongs to the space's profile, and switching to it ends a rename started by a double-click, leaving the row clickable", async () => {
  // The double-click's second click used to give the keyboard to the page, which doesn't blur the
  // sidebar's field: after a tab switch the rename stayed open and swallowed clicks on its row.
  const favorite = await openTab('/fav-target')
  await dispatch({ type: 'addFavorite', id: favorite })
  const { profileId } = await space()
  const profile = (await state()).profiles.find((candidate) => candidate.id === profileId)!
  expect(profile.favorites.map((kept) => kept.id)).toEqual([favorite])
  const ui = await sidebar()
  await expect(ui.locator('.favorites .favorite')).toHaveCount(1)
  const tab = await openTab('/rename-me')
  const row = ui.locator('.row', { hasText: 'Page rename-me' })
  await expect(row).toBeVisible()
  const box = (await row.boundingBox())!
  await app.evaluate((_electron, at) => {
    const wc = (globalThis as any).arcBrowser.window.ui
    for (const clickCount of [1, 2]) for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'left', clickCount })
  }, { x: Math.round(box.x + 60), y: Math.round(box.y + box.height / 2) })
  await expect(ui.locator('input.rename')).toBeFocused()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.ui.isFocused())).toBe(true)

  // Cmd/Ctrl+1, typed in the sidebar, selects the first favorite.
  await app.evaluate((_electron, modifiers) => (globalThis as any).arcBrowser.window.ui.sendInputEvent({ type: 'keyDown', keyCode: '1', modifiers }), [mod])

  await expect.poll(activeTabId).toBe(favorite)
  await expect(ui.locator('input.rename')).toHaveCount(0)
  await row.click()
  await expect.poll(activeTabId).toBe(tab)
  // The sidebar's messages arrive in order: the click's came after anything the rename sent.
  expect((await space()).today.find((item) => item.id === tab)!.savedTitle, 'the untouched rename saved nothing').toBeUndefined()
})

test('a peeking sidebar stays out while the pointer is near it, slides back once it moves over the page, and hides when the window loses focus', async () => {
  await openTab('/peek-away')
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  const moveIn = (target: 'overlay' | 'page', pointX: number) =>
    app.evaluate(
      (_electron, [targetView, pagePointX]) => {
        const browser = (globalThis as any).arcBrowser
        const wc = targetView === 'overlay' ? browser.window.overlay.webContents : browser.activeTab().wc
        wc.sendInputEvent({ type: 'mouseMove', x: pagePointX, y: 200 })
      },
      [target, pointX] as const
    )
  await inActiveTab(`window.moves = 0; addEventListener('mousemove', () => moves++)`)
  await moveIn('overlay', 40)

  // Just past the sidebar's edge, over the page, is still near it: no timer to hide it.
  await moveIn('page', 10)
  // Main sees a mouse move before the page does.
  await expect.poll(() => inActiveTab('moves')).toBeGreaterThan(0)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.cur.sidebarRevealHide)).toBeUndefined()
  expect(await overlayKind()).toBe('sidebar')

  await moveIn('page', 600)
  await expect.poll(overlayKind).toBe('none')

  await revealHiddenSidebar()
  expect(await overlayKind()).toBe('sidebar')

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.emit('blur'))

  await expect.poll(overlayKind).toBe('none')
  expect((await state()).sidebarReveal).toBe(false)
})

test('with the sidebar on the right, the peeking sidebar stays on the right while a tab is dragged from it', async () => {
  await openTab('/right-drag')
  await dispatch({ type: 'settings', patch: { sidebarRight: true } })
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating .row .title', { hasText: 'Page right-drag' })).toBeVisible()
  const gapAtRight = () =>
    floating.evaluate(() => {
      const box = document.querySelector('.sidebar.floating')!.getBoundingClientRect()
      return Math.round(innerWidth - box.right)
    })
  await expect.poll(gapAtRight).toBe(4)

  await floating.evaluate(() => {
    const row = [...document.querySelectorAll('.row')].find((candidate) => candidate.querySelector('.title')?.textContent === 'Page right-drag')!
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }))
  })
  await expect(floating.locator('.split-drop')).toBeVisible()
  const windowWidth = await app.evaluate(() => (globalThis as any).arcBrowser.window.size().width)
  await expect.poll(() => floating.evaluate(() => innerWidth), { message: 'the overlay covers the window' }).toBe(windowWidth)
  await expect.poll(gapAtRight).toBe(4)
})

test('a tab dragged inside the peeking sidebar drops in the sidebar, not on the split zones', async () => {
  const favoriteTab = await openTab('/peek-fav')
  const tube = await openTab('/peek-tube')
  await dispatch({ type: 'addFavorite', id: favoriteTab })
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating .row .title', { hasText: 'Page peek-tube' })).toBeVisible()
  // Start dragging the tab: the overlay grows over the whole window for the split zones.
  await floating.evaluate(() => {
    const pageGlobals = window as any
    pageGlobals.dragged = [...document.querySelectorAll('.row')].find((row) => row.querySelector('.title')?.textContent === 'Page peek-tube')
    pageGlobals.transfer = new DataTransfer()
    pageGlobals.dragged.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.transfer }))
  })
  await expect(floating.locator('.split-drop')).toBeVisible()

  // Drop on the favorites, at whatever is on top there, as a real drag would hit it.
  const droppedOnSidebar = await floating.evaluate(() => {
    const pageGlobals = window as any
    const rect = document.querySelector('.favorites')!.getBoundingClientRect()
    const dropX = rect.right - 6
    const dropY = rect.top + rect.height / 2
    const target = document.elementFromPoint(dropX, dropY)!
    for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: pageGlobals.transfer }))
    pageGlobals.dragged.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.transfer }))
    return !!target.closest('.sidebar')
  })

  expect(droppedOnSidebar).toBe(true)
  await expect.poll(async () => (await state()).profiles[0].favorites.map((favorite) => favorite.id)).toContain(tube)
  expect((await space()).splits).toHaveLength(0)
})

test("the sidebar's menu moves the sidebar to the right, changes the appearance and starts a new space", async () => {
  await chooseFromSidebarMenu('Sidebar on the Right')
  await expect.poll(async () => (await state()).settings.sidebarRight).toBe(true)

  await chooseFromSidebarMenu('Appearance', 'Dark')
  await expect.poll(async () => (await state()).settings.theme).toBe('dark')

  await chooseFromSidebarMenu('New Space…')

  await expect.poll(overlayKind).toBe('space-editor')
})

test("right-clicking a tab in the sidebar shows the tab's menu, not the sidebar's", async () => {
  await openTab('/sidebar-menu')
  const ui = await sidebar()
  // The native menu can't be driven by a test: keep every menu that pops up instead.
  await app.evaluate(({ Menu }) => {
    const shown: string[][] = ((globalThis as any).shownMenus = [])
    Menu.prototype.popup = function (this: Electron.Menu) {
      shown.push(this.items.map((item) => item.label))
    }
  })
  const shownMenus = (): Promise<string[][]> => app.evaluate(() => (globalThis as any).shownMenus)

  await ui.locator('.row', { hasText: 'Page sidebar-menu' }).click({ button: 'right' })

  await expect.poll(async () => (await shownMenus()).length).toBeGreaterThan(0)
  // Messages from one page arrive in order: once this one is handled, every menu the right-click asked for has opened.
  await ui.evaluate(() => (window as any).arc.dispatch({ type: 'overlay', mode: { kind: 'none' } }))
  const menus = await shownMenus()
  expect(menus).toHaveLength(1)
  expect(menus[0]).not.toContain('New Space…')
})

test('a toast shows in the sidebar beside the page, on either side; with the sidebar hidden, above the page until it goes away by itself, or on an open panel, leaving it open', async () => {
  await openTab('/toast-page')
  const ui = await sidebar()
  const toast = ui.locator('.notices .toast', { hasText: 'Copied URL' })
  for (const side of ['left', 'right'] as const) {
    await dispatch({ type: 'settings', patch: { sidebarRight: side === 'right' } })
    await expect(ui.locator(side === 'right' ? '.sidebar.right' : '.sidebar:not(.right)')).toBeVisible()

    await dispatch({ type: 'copyUrl' })

    await expect(toast).toBeVisible()
    const box = (await toast.boundingBox())!
    const page = (await state()).layout.content
    expect(box.x + box.width <= page.x || box.x >= page.x + page.width, `with the sidebar on the ${side}`).toBe(true)
  }

  await dispatch({ type: 'settings', patch: { sidebarVisible: false } })
  await dispatch({ type: 'copyUrl' })

  await expect.poll(overlayKind).toBe('notice')
  await expect((await overlay()).getByText('Copied URL')).toBeVisible()
  await expect.poll(overlayKind).toBe('none')

  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'history' } })
  const panels = await overlay()
  await expect(panels.locator('.panel.library')).toBeVisible()

  await dispatch({ type: 'copyUrl' })

  await expect(panels.locator('.overlay-notices .toast', { hasText: 'Copied URL' })).toBeVisible()
  expect(await overlayKind()).toBe('library')
})

test('a toast sent while the sidebar is loading shows once it has loaded', async () => {
  const ui = await sidebar()
  const reloaded = ui.waitForEvent('load')

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.window.ui.reload()
    browser.toast('Sent while loading')
  })

  await reloaded
  await expect(ui.locator('.notices .toast', { hasText: 'Sent while loading' })).toBeVisible()
})

test('right-clicking blank space in sidebar (docked left, docked right, floating) and StartSurface opens the sidebar menu and its actions work', async () => {
  const ui = await sidebar()
  const clickMenuItem = async (...labels: string[]) => {
    await app.evaluate((_electron, path) => {
      let items: Electron.MenuItem[] = (globalThis as any).sidebarBlankMenu.items
      for (const label of path.slice(0, -1)) items = items.find((item) => item.label === label)!.submenu!.items
      items.find((item) => item.label === path[path.length - 1])!.click()
    }, labels)
  }

  const rightClickBlankSidebar = async (host: Awaited<ReturnType<typeof sidebar>>) => {
    await app.evaluate(() => delete (globalThis as any).sidebarBlankMenu)
    await captureNextMenu('sidebarBlankMenu')
    const scroll = host.locator('.sidebar .scroll')
    await expect(scroll).toBeVisible()
    const box = (await scroll.boundingBox())!
    // Click near the bottom of .scroll (the blank area below + New Tab)
    await host.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height - 20), { button: 'right' })
    const labels = await capturedMenuLabels('sidebarBlankMenu')
    expect(labels).toContain('New Folder')
    expect(labels).toContain('Edit Space…')
    expect(labels).toContain('Theme Colors')
    expect(labels).toContain('Toggle Top Toolbar')
    expect(labels).toContain('Toggle Bookmark Bar')
    expect(labels).toContain('Sidebar on the Right')
    return labels
  }

  // 1. Docked left sidebar blank area: no-drag for context menu & DnD + programmatic window drag & double-click maximize
  await expect
    .poll(() => ui.evaluate(() => getComputedStyle(document.querySelector('.sidebar .scroll')!).getPropertyValue('-webkit-app-region')))
    .toBe('no-drag')
  for (const selector of ['.sidebar .space-name', '.sidebar .bottombar', '.sidebar .spaces', '.sidebar .newtab']) {
    await expect
      .poll(() => ui.evaluate((sel) => getComputedStyle(document.querySelector(sel)!).getPropertyValue('-webkit-app-region'), selector))
      .toBe('no-drag')
  }
  await rightClickBlankSidebar(ui)
  await clickMenuItem('New Folder')
  await expect.poll(async () => (await space()).pinned.some((node) => node.kind === 'folder')).toBe(true)

  // Verify blank-zone drag-and-drop: pinned tab -> Today blank drop zone, and external URL -> new tab
  const pinDropId = await openTab('/pin-drop-blank')
  await dispatch({ type: 'togglePin', id: pinDropId })
  await expect.poll(async () => (await space()).pinned.some((node) => node.id === pinDropId)).toBe(true)
  await expect(ui.locator('.sidebar .row .title', { hasText: 'Page pin-drop-blank' })).toBeVisible()
  await ui.evaluate(() => {
    const pageGlobals = window as any
    const row = [...document.querySelectorAll('.sidebar .row')].find((candidate) => candidate.querySelector('.title')?.textContent === 'Page pin-drop-blank')!
    const zone = document.querySelector('[data-testid="sidebar-blank-drop-zone"]')!
    const rect = zone.getBoundingClientRect()
    const dropX = rect.left + rect.width / 2
    const dropY = rect.bottom - 12
    pageGlobals.blankTransfer = new DataTransfer()
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.blankTransfer }))
    const target = document.elementFromPoint(dropX, dropY) ?? zone
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: pageGlobals.blankTransfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: pageGlobals.blankTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.blankTransfer }))
  })
  await expect.poll(async () => (await space()).today.some((item) => item.id === pinDropId)).toBe(true)
  await expect.poll(async () => (await space()).pinned.some((node) => node.id === pinDropId)).toBe(false)

  // Drop Today tab onto .pinned-header to pin it back into Pinned
  await ui.evaluate(() => {
    const pageGlobals = window as any
    const row = [...document.querySelectorAll('.sidebar .row')].find((candidate) => candidate.querySelector('.title')?.textContent === 'Page pin-drop-blank')!
    const header = document.querySelector('.sidebar .pinned-header')!
    const rect = header.getBoundingClientRect()
    const dropX = rect.left + 20
    const dropY = rect.top + rect.height / 2
    pageGlobals.pinHeaderTransfer = new DataTransfer()
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.pinHeaderTransfer }))
    header.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: pageGlobals.pinHeaderTransfer }))
    header.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: pageGlobals.pinHeaderTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.pinHeaderTransfer }))
  })
  await expect.poll(async () => (await space()).pinned.some((node) => node.id === pinDropId)).toBe(true)
  await dispatch({ type: 'togglePin', id: pinDropId })
  await expect.poll(async () => (await space()).today.some((item) => item.id === pinDropId)).toBe(true)

  const droppedUrl = `${base}/dropped-blank-url`
  await ui.evaluate((url) => {
    const zone = document.querySelector('[data-testid="sidebar-blank-drop-zone"]')!
    const rect = zone.getBoundingClientRect()
    const dropX = rect.left + rect.width / 2
    const dropY = rect.bottom - 12
    const transfer = new DataTransfer()
    transfer.setData('text/uri-list', url)
    const target = document.elementFromPoint(dropX, dropY) ?? zone
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: transfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: transfer }))
  }, droppedUrl)
  await expect.poll(async () => (await space()).today.some((item) => item.url === droppedUrl)).toBe(true)

  // Verify blank-zone left-drag (multi-step, zero compounding), maximized drag (stays inside workArea), and double-click maximize
  const beforeDragBounds = await app.evaluate(({ screen }) => {
    const win = (globalThis as any).arcBrowser.window.win
    if (win.isMaximized()) win.unmaximize()
    const area = screen.getPrimaryDisplay().workArea
    win.setBounds({ x: area.x + 80, y: area.y + 60, width: 960, height: 680 })
    return win.getBounds()
  })
  const blankZoneBox = (await ui.locator('.sidebar .scroll').boundingBox())!
  const blankDragX = Math.round(blankZoneBox.x + blankZoneBox.width / 2)
  const blankDragY = Math.round(blankZoneBox.y + blankZoneBox.height - 24)
  await ui.mouse.move(blankDragX, blankDragY)
  await ui.mouse.down()
  await ui.mouse.move(blankDragX + 60, blankDragY + 40, { steps: 5 })
  await ui.mouse.up()
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds()))
    .toEqual({
      x: beforeDragBounds.x + 60,
      y: beforeDragBounds.y + 40,
      width: beforeDragBounds.width,
      height: beforeDragBounds.height
    })

  // Verify maximized window drag unmaximizes cleanly inside workArea without teleporting off-screen
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.maximize())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isMaximized())).toBe(true)
  const maximizedScrollBox = (await ui.locator('.sidebar .scroll').boundingBox())!
  const maxDragX = Math.round(maximizedScrollBox.x + maximizedScrollBox.width / 2)
  const maxDragY = Math.round(maximizedScrollBox.y + maximizedScrollBox.height - 24)
  await ui.mouse.move(maxDragX, maxDragY)
  await ui.mouse.down()
  await ui.mouse.move(maxDragX + 40, maxDragY + 20, { steps: 4 })
  await ui.mouse.up()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isMaximized())).toBe(false)
  const afterMaxDrag = await app.evaluate(({ screen }) => {
    const win = (globalThis as any).arcBrowser.window.win
    const cursor = screen.getCursorScreenPoint()
    const workArea = screen.getDisplayNearestPoint(cursor).workArea
    return { bounds: win.getBounds(), workArea }
  })
  expect(afterMaxDrag.bounds.y).toBeGreaterThanOrEqual(afterMaxDrag.workArea.y)
  expect(afterMaxDrag.bounds.x).toBeGreaterThanOrEqual(afterMaxDrag.workArea.x - afterMaxDrag.bounds.width + 64)

  await app.evaluate((_electron, bounds) => {
    ;(globalThis as any).arcBrowser.window.win.setBounds(bounds)
  }, beforeDragBounds)
  await ui.mouse.dblclick(blankDragX, blankDragY)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isMaximized())).toBe(true)
  const maxZoneBox = (await ui.locator('.sidebar .scroll').boundingBox())!
  await ui.mouse.dblclick(Math.round(maxZoneBox.x + maxZoneBox.width / 2), Math.round(maxZoneBox.y + maxZoneBox.height - 24))
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isMaximized())).toBe(false)
  await app.evaluate((_electron, bounds) => {
    ;(globalThis as any).arcBrowser.window.win.setBounds(bounds)
  }, beforeDragBounds)

  // Verify TopToolbar and BookmarkBar blank spaces ALSO support BOTH right-click context menu AND left-drag window move
  await expect
    .poll(() => ui.evaluate(() => getComputedStyle(document.querySelector('.top-toolbar')!).getPropertyValue('-webkit-app-region')))
    .toBe('no-drag')
  await expect
    .poll(() => ui.evaluate(() => getComputedStyle(document.querySelector('.bookmark-bar')!).getPropertyValue('-webkit-app-region')))
    .toBe('no-drag')

  const toolbarLeadBox = (await ui.locator('.top-toolbar-lead').boundingBox())!
  const tbDragX = Math.round(toolbarLeadBox.x + toolbarLeadBox.width - 12)
  const tbDragY = Math.round(toolbarLeadBox.y + toolbarLeadBox.height / 2)
  await app.evaluate(() => delete (globalThis as any).topBarCtxMenu)
  await captureNextMenu('topBarCtxMenu')
  await ui.mouse.click(tbDragX, tbDragY, { button: 'right' })
  expect(await capturedMenuLabels('topBarCtxMenu')).toContain('Toggle Top Toolbar')

  const beforeTbDrag = await app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds())
  await ui.mouse.move(tbDragX, tbDragY)
  await ui.mouse.down()
  await ui.mouse.move(tbDragX + 45, tbDragY + 25, { steps: 4 })
  await ui.mouse.up()
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds()))
    .toEqual({
      x: beforeTbDrag.x + 45,
      y: beforeTbDrag.y + 25,
      width: beforeTbDrag.width,
      height: beforeTbDrag.height
    })

  const bmBarBox = (await ui.locator('.bookmark-bar-track').boundingBox())!
  const bmDragX = Math.round(bmBarBox.x + bmBarBox.width - 18)
  const bmDragY = Math.round(bmBarBox.y + bmBarBox.height / 2)
  await app.evaluate(() => delete (globalThis as any).bmBarCtxMenu)
  await captureNextMenu('bmBarCtxMenu')
  await ui.mouse.click(bmDragX, bmDragY, { button: 'right' })
  expect(await capturedMenuLabels('bmBarCtxMenu')).toContain('Bookmark Current Page')

  const beforeBmDrag = await app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds())
  await ui.mouse.move(bmDragX, bmDragY)
  await ui.mouse.down()
  await ui.mouse.move(bmDragX - 45, bmDragY - 25, { steps: 4 })
  await ui.mouse.up()
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds()))
    .toEqual({
      x: beforeBmDrag.x - 45,
      y: beforeBmDrag.y - 25,
      width: beforeBmDrag.width,
      height: beforeBmDrag.height
    })
  await app.evaluate((_electron, bounds) => {
    ;(globalThis as any).arcBrowser.window.win.setBounds(bounds)
  }, beforeDragBounds)

  // Verify system-context-menu handler triggers sidebar menu on docked blank space
  await app.evaluate(() => delete (globalThis as any).sidebarBlankMenu)
  await captureNextMenu('sidebarBlankMenu')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const win = browser.window.win
    const bounds = win.getContentBounds()
    win.emit('system-context-menu', { preventDefault() {} }, { x: bounds.x + 40, y: bounds.y + bounds.height - 80 })
  })
  const sysLabels = await capturedMenuLabels('sidebarBlankMenu')
  expect(sysLabels).toContain('Theme Colors')

  const initialTopToolbar = !!(await state()).settings.topToolbar
  await rightClickBlankSidebar(ui)
  await clickMenuItem('Toggle Top Toolbar')
  await expect.poll(async () => !!(await state()).settings.topToolbar).toBe(!initialTopToolbar)

  const initialBookmarkBar = !!(await state()).settings.bookmarkBar
  await rightClickBlankSidebar(ui)
  await clickMenuItem('Toggle Bookmark Bar')
  await expect.poll(async () => !!(await state()).settings.bookmarkBar).toBe(!initialBookmarkBar)

  await rightClickBlankSidebar(ui)
  await clickMenuItem('Edit Space…')
  await expect.poll(overlayKind).toBe('space-editor')
  await closeOverlay()

  await rightClickBlankSidebar(ui)
  await clickMenuItem('Theme Colors')
  await expect.poll(overlayKind).toBe('theme-picker')
  await closeOverlay()

  await rightClickBlankSidebar(ui)
  await clickMenuItem('Appearance', 'Dark')
  await expect.poll(async () => (await state()).settings.theme).toBe('dark')

  // 2. Move sidebar to the right via menu and verify no-drag + right-click on docked right blank area
  await rightClickBlankSidebar(ui)
  await clickMenuItem('Sidebar on the Right')
  await expect.poll(async () => (await state()).settings.sidebarRight).toBe(true)
  await expect(ui.locator('.sidebar.right')).toBeVisible()
  await expect
    .poll(() => ui.evaluate(() => getComputedStyle(document.querySelector('.sidebar.right .scroll')!).getPropertyValue('-webkit-app-region')))
    .toBe('no-drag')

  await rightClickBlankSidebar(ui)
  await clickMenuItem('Sidebar on the Left')
  await expect.poll(async () => (await state()).settings.sidebarRight).toBe(false)

  // 3. Floating / Compact Mode sidebar blank area right-click (no window drag in floating mode)
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating')).toBeVisible()
  await expect
    .poll(() => floating.evaluate(() => getComputedStyle(document.querySelector('.sidebar.floating .scroll')!).getPropertyValue('-webkit-app-region')))
    .toBe('no-drag')
  const floatingWindowBefore = await app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds())
  const floatingScrollBox = (await floating.locator('.sidebar.floating .scroll').boundingBox())!
  const floatBlankX = Math.round(floatingScrollBox.x + floatingScrollBox.width / 2)
  const floatBlankY = Math.round(floatingScrollBox.y + floatingScrollBox.height - 20)
  await floating.mouse.move(floatBlankX, floatBlankY)
  await floating.mouse.down()
  await floating.mouse.move(floatBlankX + 50, floatBlankY + 30)
  await floating.mouse.up()
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds())).toEqual(floatingWindowBefore)
  await rightClickBlankSidebar(floating)
  await clickMenuItem('Theme Colors')
  await expect.poll(overlayKind).toBe('theme-picker')
  await closeOverlay()
  await dispatch({ type: 'settings', patch: { sidebarVisible: true } })

  // 4. Blank StartSurface area right-click + left-drag window move (when no web tab is active)
  await dispatch({ type: 'showStart' })
  await expect(ui.locator('.start-surface')).toBeVisible()
  await app.evaluate(() => delete (globalThis as any).sidebarBlankMenu)
  await captureNextMenu('sidebarBlankMenu')
  const startBox = (await ui.locator('.start-surface').boundingBox())!
  const startBlankX = Math.round(startBox.x + startBox.width - 20)
  const startBlankY = Math.round(startBox.y + startBox.height - 20)
  await ui.mouse.click(startBlankX, startBlankY, { button: 'right' })
  const startLabels = await capturedMenuLabels('sidebarBlankMenu')
  expect(startLabels).toContain('New Space…')
  expect(startLabels).toContain('Theme Colors')

  const beforeStartDrag = await app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds())
  await ui.mouse.move(startBlankX, startBlankY)
  await ui.mouse.down()
  await ui.mouse.move(startBlankX - 40, startBlankY - 25, { steps: 4 })
  await ui.mouse.up()
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.win.getBounds()))
    .toEqual({
      x: beforeStartDrag.x - 40,
      y: beforeStartDrag.y - 25,
      width: beforeStartDrag.width,
      height: beforeStartDrag.height
    })
  await app.evaluate((_electron, bounds) => {
    ;(globalThis as any).arcBrowser.window.win.setBounds(bounds)
  }, beforeStartDrag)
})
