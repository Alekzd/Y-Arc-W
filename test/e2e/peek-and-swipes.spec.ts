import { expect, test } from '@playwright/test'
import {
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  inActiveTab,
  openTab,
  otherSite,
  overlay,
  pageWithUrl,
  pressInActiveTab,
  sidebar,
  space,
  state,
  useApp
} from './app'

useApp()

/** A real click: Playwright's waits for a navigation the app may cancel. `tabId` 'peek' is the open Peek's page. */
const clickInPage = (tabId: string, selector: string, options: { button?: 'left' | 'right'; modifiers?: string[] } = {}) =>
  app.evaluate(
    async (_electron, [id, selector, button, modifiers]) => {
      const browser = (globalThis as any).arcBrowser
      const contents = id === 'peek' ? browser.cur.peek.tab.wc : browser.live.get(id).wc
      const rect = await contents.executeJavaScript(`JSON.parse(JSON.stringify(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()))`)
      const at = { x: Math.round(rect.x + 4), y: Math.round(rect.y + 4) }
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, ...at, button, clickCount: 1, modifiers })
    },
    [tabId, selector, options.button ?? 'left', options.modifiers ?? []] as const
  )

const peekUrl = async () => (await state()).peek?.url

test('a link from a pinned tab to another site opens in Peek, and the tab stays on its page; links in Peek offer a new tab, not Peek again, and Escape closes it', async () => {
  const id = await openTab('/peekhome')
  await dispatch({ type: 'togglePin', id })
  await inActiveTab(`document.body.insertAdjacentHTML('beforeend', '<a id="away" href="${otherSite()}/elsewhere">away</a>')`)

  await clickInPage(id, '#away')

  await expect.poll(peekUrl).toBe(`${otherSite()}/elsewhere`)
  expect((await state()).live[id], 'the tab did not start to leave').toMatchObject({ url: `${base}/peekhome`, loading: false })
  const buttons = (await overlay()).locator('.peek-buttons')
  for (const title of ['Close (Esc)', /^Open as a tab/, 'Open in split view']) await expect(buttons.getByTitle(title)).toBeVisible()

  await pageWithUrl('/elsewhere')
  await captureNextMenu('peekLinkMenu')
  await clickInPage('peek', '#same', { button: 'right' })

  const labels = await capturedMenuLabels('peekLinkMenu')
  expect(labels).toContain('Open Link in New Tab')
  expect(labels).not.toContain('Open Link in Peek')

  await app.evaluate(() => (globalThis as any).arcBrowser.cur.peek.tab.wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }))

  await expect.poll(peekUrl).toBeUndefined()
})

test('shift-clicking a link opens it in Peek instead of in the tab, Open as a Tab moves it to a new tab in front, and Open Link in Peek in the menu of a link opens Peek again', async () => {
  const id = await openTab('/shiftpeek')
  let tabCount = (await space()).today.length

  await clickInPage(id, '#same', { modifiers: ['shift'] })

  await expect.poll(peekUrl).toBe(`${base}/next-shiftpeek`)
  expect((await space()).today.length).toBe(tabCount)
  expect((await state()).live[id]).toMatchObject({ url: `${base}/shiftpeek`, loading: false })

  await (await overlay()).getByTitle(/^Open as a tab/).click()

  await expect.poll(async () => (await space()).today.at(-1)?.url).toBe(`${base}/next-shiftpeek`)
  const current = await space()
  expect(current.activeItemId).toBe(current.today.at(-1)!.id)
  expect(await peekUrl()).toBeUndefined()

  const opened = current.today.at(-1)!.id
  tabCount = current.today.length
  await captureNextMenu('tabLinkMenu')
  await clickInPage(opened, '#blank', { button: 'right' })
  expect(await capturedMenuLabels('tabLinkMenu')).toContain('Open Link in Peek')

  await chooseFromCapturedMenu('tabLinkMenu', 'Open Link in Peek')

  await expect.poll(peekUrl).toBe(`${base}/child-of-next-shiftpeek`)
  expect((await space()).today.length).toBe(tabCount)
})

/** Opens /`name` and follows its link to /next-`name`, so the tab can go back; gives the tab's id. */
async function tabThatCanGoBack(name: string): Promise<string> {
  const id = await openTab(`/${name}`)
  await clickInPage(id, '#same')
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}/next-${name}`, loading: false })
  return id
}

const urlOf = async (id: string) => (await state()).live[id]?.url

test('a burst of precise wheel events goes back and forward once with native scroll ends', async () => {
  const id = await tabThatCanGoBack('native-swipe')
  await clickInPage(id, '#same')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-next-native-swipe`)
  await waitPastMomentum()
  await wheelBurst(32)
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-native-swipe`)
  await waitPastMomentum()
  await wheelBurst(-32)
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-next-native-swipe`)
})

// Keep Electron's actual gestureScrollBegin/End sequence, including ends arriving before renderer IPC.
const wheelBurst = (deltaX: number, deltaY = 0) =>
  app.evaluate(async (_electron, delta) => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    for (let i = 0; i < 10; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, ...delta, hasPreciseScrollingDeltas: true, canScroll: true })
      await new Promise((resolve) => setTimeout(resolve, 12))
    }
  }, { deltaX, deltaY })

const emitOnWindow = (eventName: string, argument: string) =>
  app.evaluate((_electron, [name, sent]) => (globalThis as any).arcBrowser.window.win.emit(name, {}, sent), [eventName, argument] as const)

test('a three-finger swipe and the back and forward buttons of a mouse go back and forward', async () => {
  const id = await tabThatCanGoBack('swipe')

  await emitOnWindow('swipe', 'left')
  await expect.poll(() => urlOf(id)).toBe(`${base}/swipe`)

  await emitOnWindow('swipe', 'right')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-swipe`)

  await emitOnWindow('app-command', 'browser-backward')
  await expect.poll(() => urlOf(id)).toBe(`${base}/swipe`)

  await emitOnWindow('app-command', 'browser-forward')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-swipe`)
})

const pageX = (id: string): Promise<number> => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).view.getBounds().x, id)
const slidBy = async (id: string, restingX: number) => Math.abs((await pageX(id)) - restingX)

/** The tab is on its page, done loading, and not slid aside. */
const restsOn = async (id: string, url: string, restingX: number) =>
  expect({ ...(await state()).live[id], x: await pageX(id) }).toMatchObject({ url, loading: false, x: restingX })

// A page takes wheel events in its first moments for the leftover momentum of the swipe that brought it there, and ignores them.
const waitPastMomentum = () =>
  expect
    .poll(() => inActiveTab<boolean>(`(() => { const loaded = performance.getEntriesByType('navigation')[0].loadEventEnd; return loaded > 0 && performance.now() - loaded > 200 })()`))
    .toBe(true)

/**
 * Puts two fingers on the tab's page and moves them sideways `moves` times by `deltaX`. Resolves once the page has had every move
 * and told main about it. Chromium's wheel deltas point the other way from the page's: a positive one scrolls left, toward the previous page.
 */
async function slideFingers(id: string, deltaX: number, moves: number): Promise<void> {
  await inActiveTab(
    `window.travelled = 0; if (!window.countsWheels) addEventListener('wheel', (event) => { travelled += Math.abs(event.deltaX) }, { passive: true }); window.countsWheels = true`
  )
  await app.evaluate(
    (_electron, [tabId, delta, count]) => {
      const contents = (globalThis as any).arcBrowser.live.get(tabId).wc
      // sendInputEvent ends the scroll gesture after every wheel event: keep the fingers down by hiding those ends until they lift.
      const emit = contents.emit
      contents.emit = (event: string, ...args: any[]) => (event === 'input-event' && args[1]?.type === 'gestureScrollEnd') || emit.call(contents, event, ...args)
      for (let sent = 0; sent < count; sent++)
        contents.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: delta, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
    },
    [id, deltaX, moves] as const
  )
  await expect.poll(() => inActiveTab<number>('travelled')).toBe(Math.abs(deltaX) * moves)
  // The page reports a swipe from a timer and then a frame after each wheel event; its messages reach main before this answer does.
  await app.evaluate(
    (_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).wc.mainFrame.executeJavaScript('new Promise((done) => setTimeout(() => requestAnimationFrame(() => done(true))))'),
    id
  )
}

const liftFingers = (id: string) =>
  app.evaluate((_electron, tabId) => {
    const contents = (globalThis as any).arcBrowser.live.get(tabId).wc
    delete contents.emit
    contents.emit('input-event', { preventDefault() {} }, { type: 'gestureScrollEnd' })
  }, id)

test('a short two-finger swipe slides the page and lets it back, and one let go past 70 points goes back, or forward the other way', async () => {
  const id = await tabThatCanGoBack('swipe-short')
  const restingX = await pageX(id)
  await waitPastMomentum()

  await slideFingers(id, 30, 3)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(20)
  await liftFingers(id)

  await expect.poll(() => pageX(id)).toBe(restingX)
  await restsOn(id, `${base}/next-swipe-short`, restingX)

  await slideFingers(id, 30, 8)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(70)
  await liftFingers(id)

  await expect.poll(() => urlOf(id)).toBe(`${base}/swipe-short`)
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}/swipe-short`, loading: false })
  await expect.poll(() => pageX(id)).toBe(restingX)
  await waitPastMomentum()

  await slideFingers(id, -30, 8)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(70)
  await liftFingers(id)

  await expect.poll(() => urlOf(id)).toBe(`${base}/next-swipe-short`)
})

test('a two-finger swipe does nothing while the macOS setting for it is off', async () => {
  test.skip(process.platform !== 'darwin', 'only macOS has the setting')
  const id = await tabThatCanGoBack('swipe-setting')
  const restingX = await pageX(id)
  await app.evaluate(({ systemPreferences }) => {
    systemPreferences.isSwipeTrackingFromScrollEventsEnabled = () => false
  })
  await waitPastMomentum()

  await slideFingers(id, 30, 8)
  await liftFingers(id)

  await restsOn(id, `${base}/next-swipe-setting`, restingX)
})

test('a two-finger swipe on a page that scrolls sideways scrolls the page instead of going back', async () => {
  const id = await tabThatCanGoBack('swipe-scroller')
  const restingX = await pageX(id)
  await waitPastMomentum()
  // Chromium scrolls for wheel events off the page's thread: wait until a frame has carried the wider page there.
  await inActiveTab('document.body.style.width = "5000px"; scrollTo(2000, 0); new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted)))')

  await slideFingers(id, 30, 8)
  await liftFingers(id)

  await expect.poll(() => inActiveTab<number>('scrollX')).toBeLessThan(2000)
  await restsOn(id, `${base}/next-swipe-scroller`, restingX)
})

test('a long two-finger swipe never commits before fingers lift, cancels when pulled back, and commits only on release', async () => {
  const id = await tabThatCanGoBack('swipe-hold')
  const restingX = await pageX(id)
  await waitPastMomentum()

  // Drag 480px (> old 400px FORCE_PX) WITHOUT lifting fingers -> must stay suspended and NOT navigate
  await slideFingers(id, 40, 12)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(70)
  await expect.poll(() => slidBy(id, restingX)).toBeLessThanOrEqual(110)
  await new Promise((r) => setTimeout(r, 250))
  expect(await urlOf(id)).toBe(`${base}/next-swipe-hold`)

  // Pull back 360px (net dx = 120 < 200) WITHOUT lifting, then lift -> cancels cleanly without navigating
  await slideFingers(id, -40, 9)
  await liftFingers(id)
  await expect.poll(() => pageX(id)).toBe(restingX)
  await restsOn(id, `${base}/next-swipe-hold`, restingX)
  await waitPastMomentum()

  // Drag 480px again without lifting -> still held on current URL -> lift -> commits goBack cleanly
  await slideFingers(id, 40, 12)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(70)
  expect(await urlOf(id)).toBe(`${base}/next-swipe-hold`)
  await liftFingers(id)
  await expect.poll(() => urlOf(id)).toBe(`${base}/swipe-hold`)
  await expect.poll(() => pageX(id)).toBe(restingX)
})

test('committed two-finger back swipe finishes its settle animation immediately before a slow page finishes loading', async () => {
  const id = await tabThatCanGoBack('slow-back-page')
  const restingX = await pageX(id)
  await waitPastMomentum()

  await slideFingers(id, 40, 12)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(70)

  const releasedAt = Date.now()
  await liftFingers(id)

  // Animation must settle back to restingX cleanly (~110ms) WITHOUT waiting for the 1000ms server response.
  await expect.poll(() => pageX(id), { timeout: 600 }).toBe(restingX)
  const settledMs = Date.now() - releasedAt
  expect(settledMs).toBeLessThan(600)
  // The slow destination has not finished loading yet when the animation ends.
  expect((await state()).live[id]?.url).toBe(`${base}/next-slow-back-page`)

  // Afterwards, navigation finishes cleanly onto /slow-back-page without disturbing restingX.
  await expect.poll(() => urlOf(id), { timeout: 5000 }).toBe(`${base}/slow-back-page`)
  await expect.poll(async () => (await state()).live[id], { timeout: 5000 }).toMatchObject({ url: `${base}/slow-back-page`, loading: false })
  expect(await pageX(id)).toBe(restingX)
})

test('a Windows history command during swipe settle cannot repeat the same back step', async () => {
  const id = await tabThatCanGoBack('overlap')
  await clickInPage(id, '#same')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-next-overlap`)
  await waitPastMomentum()
  await slideFingers(id, 40, 8)
  await liftFingers(id)
  await emitOnWindow('app-command', 'browser-backward')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-overlap`)
  await waitPastMomentum()
  expect(await urlOf(id)).toBe(`${base}/next-overlap`)
})

test('leaving a tab during swipe settle cancels its pending back step', async () => {
  const other = await openTab('/other')
  const id = await tabThatCanGoBack('leave')
  await waitPastMomentum()
  await slideFingers(id, 40, 8)
  await liftFingers(id)
  await dispatch({ type: 'activate', id: other })
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(await urlOf(id)).toBe(`${base}/next-leave`)
})

test('a page that owns horizontal scrolling can cancel a wheel at the window or contain overscroll', async () => {
  const id = await tabThatCanGoBack('contained')
  const x = await pageX(id)
  await waitPastMomentum()
  await inActiveTab('document.documentElement.style.overscrollBehaviorX = "contain"')
  await wheelBurst(32)
  await new Promise((resolve) => setTimeout(resolve, 400))
  await restsOn(id, `${base}/next-contained`, x)
  await inActiveTab('document.documentElement.style.overscrollBehaviorX = "auto"; window.addEventListener("wheel", e => e.preventDefault(), { passive: false })')
  await wheelBurst(32)
  await new Promise((resolve) => setTimeout(resolve, 400))
  await restsOn(id, `${base}/next-contained`, x)
})

test('Back traverses a child first, then closes it to its actual opener even after visiting another tab', async () => {
  const parent = await openTab('/owner')
  await clickInPage(parent, '#blank')
  await expect.poll(async () => (await space()).activeItemId).not.toBe(parent)
  const child = (await space()).activeItemId!
  await expect.poll(() => urlOf(child)).toBe(`${base}/child-of-owner`)
  await clickInPage(child, '#same')
  await expect.poll(() => urlOf(child)).toBe(`${base}/next-child-of-owner`)
  const ui = await sidebar()
  const back = ui.locator('.top-toolbar-nav [title="Back"]')
  await back.click()
  await expect.poll(() => urlOf(child)).toBe(`${base}/child-of-owner`)
  await ui.locator('.top-toolbar-nav [title="Forward"]').click()
  await expect.poll(() => urlOf(child)).toBe(`${base}/next-child-of-owner`)
  await back.click()
  await expect.poll(() => urlOf(child)).toBe(`${base}/child-of-owner`)
  await openTab('/unrelated')
  await dispatch({ type: 'activate', id: child })
  await back.click()
  await expect.poll(async () => (await space()).activeItemId).toBe(parent)
  expect((await space()).today.some((t) => t.id === child)).toBe(false)
  await expect(back).toBeDisabled()
})

test('Back protects pinned children, missing parents and unsaved edits', async () => {
  const parent = await openTab('/form-owner')
  await clickInPage(parent, '#blank')
  await expect.poll(async () => (await space()).activeItemId).not.toBe(parent)
  const child = (await space()).activeItemId!
  await expect.poll(async () => (await state()).live[child]?.canGoBack).toBe(true)
  await dispatch({ type: 'togglePin', id: child })
  expect((await state()).live[child]?.canGoBack).toBe(false)
  await dispatch({ type: 'back' })
  expect((await space()).activeItemId).toBe(child)
  await dispatch({ type: 'togglePin', id: child })
  await inActiveTab(`document.body.insertAdjacentHTML('beforeend', '<button id="dirty">edit</button>')
    window.onbeforeunload = (event) => { event.preventDefault(); event.returnValue = '' }`)
  await clickInPage(child, '#dirty')
  await app.evaluate(({ dialog }) => {
    ;(globalThis as any).__yarcTestBeforeUnload = true
    dialog.showMessageBoxSync = () => {
      ;(globalThis as any).prompted = true
      return 1
    }
  })
  await dispatch({ type: 'back' })
  expect(await app.evaluate(() => (globalThis as any).prompted)).toBe(true)
  expect((await space()).activeItemId).toBe(child)
  await inActiveTab('window.onbeforeunload = null')
  expect((await state()).live[child]?.canGoBack).toBe(true)
  await dispatch({ type: 'close', id: parent })
  expect((await state()).live[child]?.canGoBack).toBe(false)
  await dispatch({ type: 'back' })
  expect((await space()).activeItemId).toBe(child)
})

test('a wheel swipe can return a context-menu child to its opener and Alt+arrows traverse the parent', async () => {
  const parent = await tabThatCanGoBack('menu-owner')
  await captureNextMenu('childMenu')
  await clickInPage(parent, '#same', { button: 'right' })
  await chooseFromCapturedMenu('childMenu', 'Open Link in New Tab')
  const child = (await space()).today.at(-1)!.id
  await dispatch({ type: 'activate', id: child })
  await expect.poll(async () => (await state()).live[child]?.canGoBack).toBe(true)
  await waitPastMomentum()
  await wheelBurst(32)
  await expect.poll(async () => (await space()).activeItemId).toBe(parent)
  if (process.platform === 'darwin') return
  await pressInActiveTab('Left', ['alt'])
  await expect.poll(() => urlOf(parent)).toBe(`${base}/menu-owner`)
  await pressInActiveTab('Right', ['alt'])
  await expect.poll(() => urlOf(parent)).toBe(`${base}/next-menu-owner`)
})

test('a same-URL SPA ignores a delayed side-button echo, repeated keydown and IPC from an inactive tab', async () => {
  const id = await openTab('/same-url-history')
  await inActiveTab(`history.replaceState(0, '', location.href)
    document.body.insertAdjacentHTML('beforeend','<button id="next">Next</button>')
    document.querySelector('#next').onclick = () => history.pushState(history.state + 1, '', location.href)`)
  for (let i = 1; i <= 3; i++) {
    await clickInPage(id, '#next')
    await expect.poll(() => inActiveTab('history.state')).toBe(i)
  }
  const time = await app.evaluate(() => {
    const at = Date.now()
    ;(globalThis as any).arcBrowser.window.win.emit('app-command', {}, 'browser-backward')
    return at
  })
  await expect.poll(() => inActiveTab('history.state')).toBe(2)
  const mouseUp = (at?: number) => app.evaluate(({ ipcMain }, args) => {
    const wc = (globalThis as any).arcBrowser.live.get(args.id).wc
    ipcMain.emit('yarc:mouse-nav', { sender: wc, senderFrame: wc.mainFrame }, { dir: 'back', fromUrl: wc.getURL(), occurredAt: args.at })
  }, { id, at })
  await new Promise((resolve) => setTimeout(resolve, 550))
  await mouseUp(time)
  if (process.platform !== 'darwin') {
    await app.evaluate(() => {
      const wc = (globalThis as any).arcBrowser.activeTab().wc
      wc.emit('before-input-event', { preventDefault() {} }, {
        type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', alt: true, shift: false, control: false, meta: false, isAutoRepeat: true
      })
    })
  }
  await openTab('/elsewhere')
  await mouseUp()
  await dispatch({ type: 'activate', id })
  expect(await inActiveTab('history.state')).toBe(2)
  await dispatch({ type: 'forward' })
  await expect.poll(() => inActiveTab('history.state')).toBe(3)
})

test('Zen-matched touchpad swipe commits fast short flicks, works right after vertical scroll, tolerates diagonal wobble and overflow-x:hidden wrappers, and aborts pull-back twitch while ignoring notched tilt wheels', async () => {
  const id = await tabThatCanGoBack('zen-swipe')
  await clickInPage(id, '#same')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-next-zen-swipe`)
  await waitPastMomentum()

  // 1. Fast short Zen-like flick: 5 x 18px = 90px over ~48ms (~1875 px/s) -> velocity + distance commits (< 137.5px static threshold)
  await app.evaluate(async () => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    for (let i = 0; i < 5; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 18, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
      await new Promise((r) => setTimeout(r, 12))
    }
  })
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-zen-swipe`)
  await waitPastMomentum()

  // 2. Vertical scroll followed 55ms later by horizontal back swipe (used to be swallowed by 200ms vertical lockout)
  await app.evaluate(async () => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    for (let i = 0; i < 4; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY: -40, hasPreciseScrollingDeltas: true, canScroll: true })
      await new Promise((r) => setTimeout(r, 10))
    }
    await new Promise((r) => setTimeout(r, 55))
    for (let i = 0; i < 6; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 22, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
      await new Promise((r) => setTimeout(r, 12))
    }
  })
  await expect.poll(() => urlOf(id)).toBe(`${base}/zen-swipe`)
  await waitPastMomentum()

  // 3. Notched discrete mouse tilt-wheel must NOT navigate, while Windows high-res fractional WM_MOUSEHWHEEL DOES navigate forward
  await app.evaluate(async () => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    for (let i = 0; i < 3; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: -120, deltaY: 0, wheelTicksX: -1, hasPreciseScrollingDeltas: false, canScroll: true })
      await new Promise((r) => setTimeout(r, 15))
    }
  })
  await new Promise((r) => setTimeout(r, 250))
  expect(await urlOf(id)).toBe(`${base}/zen-swipe`)

  await app.evaluate(async () => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    for (let i = 0; i < 6; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: -24, deltaY: 0, wheelTicksX: -0.2, hasPreciseScrollingDeltas: false, canScroll: true })
      await new Promise((r) => setTimeout(r, 12))
    }
  })
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-zen-swipe`)
  await waitPastMomentum()

  // 4. Non-scrolling overflow-x:hidden + overscroll-behavior:contain wrapper (common in Tailwind apps) must NOT block swipe
  await inActiveTab(`
    document.body.innerHTML = '<div id="wrap" style="width:100vw;height:100vh;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain"><div style="height:2000px">ok</div></div>'
  `)
  await app.evaluate(async () => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    for (let i = 0; i < 6; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 24, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
      await new Promise((r) => setTimeout(r, 12))
    }
  })
  await expect.poll(() => urlOf(id)).toBe(`${base}/zen-swipe`)
  await waitPastMomentum()

  // 5. Initial opposite 1px wobble on a slightly overflowing page + natural diagonal (~35 deg) swipe still navigates forward
  await inActiveTab(`
    document.body.style.margin = '0';
    document.body.style.width = (window.innerWidth + 40) + 'px';
    window.scrollTo(9999, 0);
  `)
  await app.evaluate(async () => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    // Tiny opposite wobble (+1px) followed by natural diagonal forward swipe (-26x, -18y -> ~35 deg)
    wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 1, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
    await new Promise((r) => setTimeout(r, 12))
    for (let i = 0; i < 6; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: -26, deltaY: -18, hasPreciseScrollingDeltas: true, canScroll: true })
      await new Promise((r) => setTimeout(r, 12))
    }
  })
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-zen-swipe`)
  await waitPastMomentum()

  // 6. Zen twitch-back rule: swiping past threshold then actively pulling back right before lift aborts navigation
  await app.evaluate(async () => {
    const wc = (globalThis as any).arcBrowser.activeTab().wc
    for (let i = 0; i < 8; i++) {
      wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 30, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
      await new Promise((r) => setTimeout(r, 12))
    }
    // Pull back immediately before lifting (net dx still > 180px, but velocity is negative -> Zen aborts!)
    wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: -25, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
  })
  await new Promise((r) => setTimeout(r, 300))
  expect(await urlOf(id)).toBe(`${base}/next-zen-swipe`)
})
