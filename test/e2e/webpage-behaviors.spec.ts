import { expect, test } from '@playwright/test'
import {
  activeTabId,
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  dispatch,
  inActiveTab,
  mod,
  openTab,
  otherSite,
  overlay,
  overlayKind,
  pressInActiveTab,
  sidebar,
  space,
  state,
  useApp
} from './app'

useApp()

const zoomOf = async (id: string) => (await state()).live[id]?.zoom

const wheelInActiveTab = (deltaY: number, modifiers: string[] = [], deltaX = 0) =>
  app.evaluate(
    (_electron, [dx, dy, held]) => {
      const wc = (globalThis as any).arcBrowser.activeTab().wc
      wc.sendInputEvent({ type: 'mouseWheel', x: 160, y: 160, deltaX: dx, deltaY: dy, wheelTicksX: dx ? Math.sign(dx) : 0, wheelTicksY: dy ? Math.sign(dy) : 0, modifiers: held })
    },
    [deltaX, deltaY, modifiers] as const
  )

const rightClickSelectorInTab = (tabId: string, selector: string) =>
  app.evaluate(
    async (_electron, [id, sel]) => {
      const wc = (globalThis as any).arcBrowser.live.get(id).wc
      const rect = await wc.executeJavaScript(`JSON.parse(JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect()))`)
      const at = { x: Math.round(rect.x + Math.min(20, Math.max(4, rect.width / 2))), y: Math.round(rect.y + Math.min(20, Math.max(4, rect.height / 2))) }
      for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'right', clickCount: 1 })
    },
    [tabId, selector] as const
  )

test('Ctrl + Scroll Wheel zooms web pages by standard steps, shows sidebar zoom pill to reset, and respects preventDefault', async () => {
  const id = await openTab('/zoom-wheel')
  await expect.poll(() => zoomOf(id)).toBe(1)

  // Real Ctrl+Wheel up zooms in to 110% (one step, never double-stepped)
  await wheelInActiveTab(120, ['control'])
  await expect.poll(() => zoomOf(id)).toBeCloseTo(1.1, 2)

  // TopToolbar shows 110% zoom pill by default
  const bar = await sidebar()
  const topPill = bar.locator('.top-url-zoom')
  await expect(topPill).toBeVisible()
  await expect(topPill).toHaveText('110%')

  // Second Ctrl+Wheel up -> 125%
  await wheelInActiveTab(120, ['control'])
  await expect.poll(() => zoomOf(id)).toBeCloseTo(1.25, 2)
  await expect(topPill).toHaveText('125%')

  // Switch to Single Toolbar (hide top toolbar) -> Sidebar URL bar shows 125% zoom pill
  await dispatch({ type: 'settings', patch: { topToolbar: false } })
  const sidePill = bar.locator('.urlbar-zoom')
  await expect(sidePill).toBeVisible()
  await expect(sidePill).toHaveText('125%')

  // Ctrl+Wheel down -> 110%
  await wheelInActiveTab(-120, ['control'])
  await expect.poll(() => zoomOf(id)).toBeCloseTo(1.1, 2)
  await expect(sidePill).toHaveText('110%')

  // Clicking the sidebar zoom pill resets to 100% and hides the pill
  await sidePill.click()
  await expect.poll(() => zoomOf(id)).toBe(1)
  await expect(sidePill).toHaveCount(0)

  // A page calling preventDefault() on Ctrl+Wheel (like Maps/Figma) keeps its custom zoom
  await inActiveTab(`
    window.__customWheelCount = 0;
    window.addEventListener('wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        window.__customWheelCount += 1;
      }
    }, { passive: false });
  `)
  await wheelInActiveTab(120, ['control'])
  await expect.poll(() => inActiveTab<number>('window.__customWheelCount')).toBeGreaterThan(0)
  // Wait past the 120ms fallback window to prove prevented wheel cancels zoom-changed fallback
  await inActiveTab('new Promise((r) => setTimeout(r, 150))')
  expect(await zoomOf(id)).toBe(1)
})

test('Per-origin zoom persists to another tab on the same origin while leaving other origins at 100%', async () => {
  const tab1 = await openTab('/origin-a')
  await dispatch({ type: 'zoom', delta: 1 })
  await dispatch({ type: 'zoom', delta: 1 })
  await expect.poll(() => zoomOf(tab1)).toBeCloseTo(1.25, 2)

  const tab2 = await openTab('/origin-a-second')
  await expect.poll(() => zoomOf(tab2)).toBeCloseTo(1.25, 2)

  const other = await openTab(`${otherSite()}/origin-b`)
  await expect.poll(() => zoomOf(other)).toBe(1)
})

test('Shift + Scroll Wheel does not trigger back navigation swipe', async () => {
  const id = await openTab('/shift-wheel-start')
  await inActiveTab(`document.getElementById('same').click()`)
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}/next-shift-wheel-start`, loading: false })

  // Send horizontal/vertical Shift+Wheel events: page must remain on /next-shift-wheel-start
  await wheelInActiveTab(-120, ['shift'], 120)
  await wheelInActiveTab(-120, ['shift'], 120)
  await expect.poll(async () => (await state()).live[id]?.url).toBe(`${base}/next-shift-wheel-start`)
})

test('FindBar supports Aa match-case toggle and recalls the previous query on reopen', async () => {
  await openTab('/find-case')
  await inActiveTab(`document.body.insertAdjacentHTML('beforeend', '<p>Alpha alpha ALPHA</p>')`)

  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const ov = await overlay()
  const input = ov.locator('.findbar input')
  await expect(input).toBeVisible()
  await input.fill('Alpha')

  // Case-insensitive by default -> matches Alpha, alpha, ALPHA (3 matches)
  await expect(ov.locator('.findbar .count')).toHaveText('1/3')

  // Enable Match Case (Aa) -> only 1 exact match
  const caseBtn = ov.locator('.findbar .find-case')
  await expect(caseBtn).toHaveAttribute('aria-pressed', 'false')
  await caseBtn.click()
  await expect(caseBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(ov.locator('.findbar .count')).toHaveText('1/1')

  // Disable Match Case (Aa) -> back to 3 matches, Enter steps to 2/3
  await caseBtn.click()
  await expect(caseBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(ov.locator('.findbar .count')).toHaveText('1/3')
  await input.press('Enter')
  await expect(ov.locator('.findbar .count')).toHaveText('2/3')

  // Re-enable Match Case -> 1/1, then close and reopen FindBar -> recalls query "Alpha" and Match Case state
  await caseBtn.click()
  await expect(ov.locator('.findbar .count')).toHaveText('1/1')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  await expect(input).toHaveValue('Alpha')
  await expect(caseBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(ov.locator('.findbar .count')).toHaveText('1/1')
})

test('View Source shortcut opens view-source tab, Escape stops a loading tab, and F11 toggles fullscreen', async () => {
  const id = await openTab('/source-target')

  // Ctrl+U (or Cmd+Alt+U on macOS) opens view-source: tab
  const viewSourceMods = process.platform === 'darwin' ? ['meta', 'alt'] : ['control']
  await pressInActiveTab('U', viewSourceMods)
  await expect.poll(async () => {
    const current = await state()
    const active = await activeTabId()
    return current.live[active]?.url ?? ''
  }).toBe(`view-source:${base}/source-target`)

  // F11 toggles window fullscreen
  const isFull = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isFullScreen())
  expect(await isFull()).toBe(false)
  await pressInActiveTab('F11', process.platform === 'darwin' ? ['meta', 'control'] : [])
  await expect.poll(isFull).toBe(true)
  await pressInActiveTab('F11', process.platform === 'darwin' ? ['meta', 'control'] : [])
  await expect.poll(isFull).toBe(false)

  // Escape stops a loading tab
  await dispatch({ type: 'open', url: `${base}/still-loading`, where: 'tab' })
  const loadingId = await activeTabId()
  await expect.poll(async () => (await state()).live[loadingId]?.loading).toBe(true)
  await pressInActiveTab('Escape', [])
  await expect.poll(async () => (await state()).live[loadingId]?.loading).toBe(false)
  expect(id).toBeTruthy()
})

test('Context menus expose link new-window/save, video media controls, and iframe actions', async () => {
  // Link context menu
  const linkTab = await openTab('/ctx-link')
  await captureNextMenu('linkMenu')
  await rightClickSelectorInTab(linkTab, '#same')
  const linkLabels = await capturedMenuLabels('linkMenu')
  expect(linkLabels).toContain('Open Link in New Window')
  expect(linkLabels).toContain('Save Link As…')

  // Video context menu
  const videoTab = await openTab('/video-page')
  await captureNextMenu('videoMenu')
  await rightClickSelectorInTab(videoTab, '#v')
  const videoLabels = await capturedMenuLabels('videoMenu')
  expect(videoLabels.some((label) => label === 'Play' || label === 'Pause')).toBe(true)
  expect(videoLabels.some((label) => label === 'Mute' || label === 'Unmute')).toBe(true)
  expect(videoLabels).toContain('Loop')
  expect(videoLabels).toContain('Picture in Picture')

  // Iframe context menu
  const frameTab = await openTab('/with-frames')
  await captureNextMenu('frameMenu')
  await rightClickSelectorInTab(frameTab, '#own-site')
  const frameLabels = await capturedMenuLabels('frameMenu')
  expect(frameLabels).toContain('Reload Frame')
  expect(frameLabels).toContain('View Frame Source')
})

test('Hovering a link emits update-target-url and shows the in-page status bubble', async () => {
  const id = await openTab('/hover-target')

  const hasStatusHost = () =>
    app.evaluate((_electron, tabId) => {
      const wc = (globalThis as any).arcBrowser.live.get(tabId).wc
      return wc.executeJavaScript(
        `Array.from(document.documentElement.children).some((el) => el.tagName === 'DIV' && el.style.zIndex === '2147483647')`
      )
    }, id)

  // Move mouse over the #same link in the active tab
  await app.evaluate(async (_electron, tabId) => {
    const wc = (globalThis as any).arcBrowser.live.get(tabId).wc
    const rect = await wc.executeJavaScript(`JSON.parse(JSON.stringify(document.querySelector('#same').getBoundingClientRect()))`)
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(rect.x + 8), y: Math.round(rect.y + 6) })
  }, id)

  await expect.poll(hasStatusHost).toBe(true)

  // Move mouse away to empty area -> bubble host removed
  await app.evaluate((_electron, tabId) => {
    const wc = (globalThis as any).arcBrowser.live.get(tabId).wc
    wc.sendInputEvent({ type: 'mouseMove', x: 5, y: 400 })
  }, id)

  await expect.poll(hasStatusHost).toBe(false)
  expect(mod).toBeTruthy()
})

test('Web apps can intercept Ctrl+K and Ctrl+U via keydown preventDefault without browser stealing them', async () => {
  await openTab('/shortcut-app')
  await inActiveTab(`
    window.__intercepted = [];
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyK' || e.code === 'KeyU')) {
        e.preventDefault();
        window.__intercepted.push(e.code);
      }
    });
  `)

  await pressInActiveTab('K', ['control'])
  await expect.poll(() => inActiveTab<string[]>('window.__intercepted')).toEqual(['KeyK'])
  await inActiveTab('new Promise((r) => setTimeout(r, 150))')
  expect(await overlayKind()).toBe('none')

  const viewSourceMods = process.platform === 'darwin' ? ['meta', 'alt'] : ['control']
  await pressInActiveTab('U', viewSourceMods)
  if (process.platform !== 'darwin') {
    await expect.poll(() => inActiveTab<string[]>('window.__intercepted')).toEqual(['KeyK', 'KeyU'])
  }
  await inActiveTab('new Promise((r) => setTimeout(r, 150))')
  const current = await state()
  const active = await activeTabId()
  expect(current.live[active]?.url).toBe(`${base}/shortcut-app`)
})

test('window.prompt() bridges synchronously to main modal and returns typed text or null', async () => {
  await openTab('/prompt-test')

  await app.evaluate(() => {
    ;(globalThis as any).__yarcMockPrompt = (info: { message: string; defaultValue: string }) => `echo:${info.message}|${info.defaultValue}`
  })
  const answered = await inActiveTab<string | null>(`window.prompt('Enter token', 'abc')`)
  expect(answered).toBe('echo:Enter token|abc')

  await app.evaluate(() => {
    ;(globalThis as any).__yarcMockPrompt = () => null
  })
  const canceled = await inActiveTab<string | null>(`window.prompt('Cancel me', 'x')`)
  expect(canceled).toBeNull()
})

test('beforeunload confirmation keeps tab open on Cancel and closes tab on Leave', async () => {
  const id = await openTab('/unsaved-form')
  // Activate user gesture so Chromium allows beforeunload prompt
  await inActiveTab(`
    document.body.insertAdjacentHTML('beforeend', '<button id="dirty">dirty</button>');
    window.addEventListener('beforeunload', (e) => {
      e.preventDefault();
      e.returnValue = '';
    });
  `)
  await app.evaluate(async (_e, tabId) => {
    const wc = (globalThis as any).arcBrowser.live.get(tabId).wc
    const rect = await wc.executeJavaScript(`JSON.parse(JSON.stringify(document.getElementById('dirty').getBoundingClientRect()))`)
    const at = { x: Math.round(rect.x + 4), y: Math.round(rect.y + 4) }
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
  }, id)

  // Mock will-prevent-unload dialog to return Cancel (button index 1)
  await app.evaluate(({ dialog }) => {
    ;(globalThis as any).__yarcTestBeforeUnload = true
    ;(globalThis as any).__origMsgBoxSync = dialog.showMessageBoxSync
    dialog.showMessageBoxSync = (() => 1) as typeof dialog.showMessageBoxSync
  })

  await dispatch({ type: 'close', id })
  expect((await space()).today.some((t) => t.id === id)).toBe(true)
  expect((await state()).live[id]?.url).toBe(`${base}/unsaved-form`)

  // Now mock dialog to return Leave (button index 0) -> tab closes cleanly
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync
  })

  await dispatch({ type: 'close', id })
  await expect.poll(async () => (await space()).today.some((t) => t.id === id)).toBe(false)

  await app.evaluate(({ dialog }) => {
    delete (globalThis as any).__yarcTestBeforeUnload
    if ((globalThis as any).__origMsgBoxSync) dialog.showMessageBoxSync = (globalThis as any).__origMsgBoxSync
  })
})

test('Ctrl+K and Ctrl+Wheel work inside an iframe, stopPropagation without preventDefault does not block shortcuts, and remapped viewSource works', async () => {
  const id = await openTab('/with-frames')

  // Focus inside iframe and press Ctrl+K -> fallback opens command bar
  await app.evaluate(async (_e, tabId) => {
    const wc = (globalThis as any).arcBrowser.live.get(tabId).wc
    const rect = await wc.executeJavaScript(`JSON.parse(JSON.stringify(document.getElementById('own-site').getBoundingClientRect()))`)
    const at = { x: Math.round(rect.x + 12), y: Math.round(rect.y + 12) }
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
  }, id)
  await pressInActiveTab('K', ['control'])
  await expect.poll(overlayKind).toBe('command')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })

  // Ctrl+Wheel over the iframe zooms via zoom-changed fallback
  await app.evaluate(async (_e, tabId) => {
    const wc = (globalThis as any).arcBrowser.live.get(tabId).wc
    const rect = await wc.executeJavaScript(`JSON.parse(JSON.stringify(document.getElementById('own-site').getBoundingClientRect()))`)
    wc.sendInputEvent({
      type: 'mouseWheel',
      x: Math.round(rect.x + 12),
      y: Math.round(rect.y + 12),
      deltaX: 0,
      deltaY: 120,
      wheelTicksX: 0,
      wheelTicksY: 1,
      modifiers: ['control']
    })
  }, id)
  await expect.poll(() => zoomOf(id)).toBeCloseTo(1.1, 2)
  await dispatch({ type: 'zoom', delta: 0 })

  // Component calling stopPropagation() WITHOUT preventDefault() does not block capture-phase shortcut forwarding
  await openTab('/stop-prop')
  await inActiveTab(`
    document.body.insertAdjacentHTML('beforeend', '<input id="box" autofocus>');
    const box = document.getElementById('box');
    box.addEventListener('keydown', (e) => { e.stopPropagation(); });
    box.focus();
  `)
  const viewSourceMods = process.platform === 'darwin' ? ['meta', 'alt'] : ['control']
  await pressInActiveTab('U', viewSourceMods)
  await expect.poll(async () => {
    const current = await state()
    const active = await activeTabId()
    return current.live[active]?.url ?? ''
  }).toBe(`view-source:${base}/stop-prop`)

  // Remapping viewSource to F8 works immediately on web pages
  await openTab('/remap-source')
  await dispatch({ type: 'settings', patch: { shortcuts: { viewSource: ['F8'] } } })
  await pressInActiveTab('F8', [])
  await expect.poll(async () => {
    const current = await state()
    const active = await activeTabId()
    return current.live[active]?.url ?? ''
  }).toBe(`view-source:${base}/remap-source`)
})

test('Stalled renderer (>200ms wheel or keydown handler) never double-zooms or double-toggles Ctrl+M', async () => {
  const id = await openTab('/busy-handler')
  await inActiveTab(`
    window.addEventListener('wheel', () => {
      const end = performance.now() + 200;
      while (performance.now() < end) {}
    }, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.code === 'KeyM') {
        const end = performance.now() + 200;
        while (performance.now() < end) {}
      }
    });
  `)

  // Single Ctrl+Wheel notch with 200ms stall must zoom once to 1.1, never double-zoom to 1.25
  await wheelInActiveTab(120, ['control'])
  await expect.poll(() => zoomOf(id)).toBeCloseTo(1.1, 2)
  await inActiveTab('new Promise((r) => setTimeout(r, 260))')
  expect(await zoomOf(id)).toBeCloseTo(1.1, 2)

  // Single Ctrl+M with 200ms stall on Windows/Linux must mute once, never double-toggle back to unmuted
  if (process.platform !== 'darwin') {
    await pressInActiveTab('M', ['control'])
    await expect.poll(async () => (await state()).live[id]?.muted).toBe(true)
    await inActiveTab('new Promise((r) => setTimeout(r, 260))')
    expect((await state()).live[id]?.muted).toBe(true)
  }
})

test('Single mouse back click on a stalled SPA (app-command + mouseup button 3) steps back once, never twice', async () => {
  const id = await openTab('/spa-first')
  await inActiveTab(`
    document.body.insertAdjacentHTML('beforeend', '<button id="go2">Go 2</button><button id="go3">Go 3</button>');
    document.getElementById('go2').addEventListener('click', () => history.pushState({ step: 2 }, '', '/spa-second'));
    document.getElementById('go3').addEventListener('click', () => history.pushState({ step: 3 }, '', '/spa-product'));
    window.addEventListener('popstate', () => {
      const end = performance.now() + 250;
      while (performance.now() < end) {}
    });
  `)
  const clickEl = async (selector: string) => {
    const pt = await inActiveTab<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    await app.evaluate((_electron, at) => {
      const wc = (globalThis as any).arcBrowser.activeTab().wc
      for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
    }, pt)
  }
  await clickEl('#go2')
  await expect.poll(async () => (await state()).live[id]?.url).toBe(`${base}/spa-second`)
  await clickEl('#go3')
  await expect.poll(async () => (await state()).live[id]?.url).toBe(`${base}/spa-product`)

  // Simulate one Windows XButton1 click producing both app-command and a delayed mouse-nav IPC (after the 250ms SPA stall)
  await app.evaluate(({ ipcMain }, staleUrl) => {
    const browser = (globalThis as any).arcBrowser
    const wc = browser.activeTab().wc
    browser.window.win.emit('app-command', {}, 'browser-backward')
    setTimeout(() => {
      if (!wc.isDestroyed()) ipcMain.emit('yarc:mouse-nav', { sender: wc, senderFrame: wc.mainFrame }, { dir: 'back', fromUrl: staleUrl })
    }, 300)
  }, `${base}/spa-product`)

  await expect.poll(async () => (await state()).live[id]?.url).toBe(`${base}/spa-second`)
  await inActiveTab('new Promise((r) => setTimeout(r, 400))')
  expect((await state()).live[id]?.url).toBe(`${base}/spa-second`)
})

test('Ctrl/Cmd+F respects page preventDefault() (Excel Online / Sheets) and opens FindBar on normal pages', async () => {
  const mod = process.platform === 'darwin' ? 'meta' : 'control'
  await openTab('/excel-find')
  await inActiveTab(`
    window.__excelFind = 0;
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
        e.preventDefault();
        window.__excelFind++;
      }
    });
  `)
  await pressInActiveTab('F', [mod])
  await expect.poll(() => inActiveTab<number>('window.__excelFind')).toBe(1)
  await inActiveTab('new Promise((r) => setTimeout(r, 200))')
  expect(await overlayKind()).toBe('none')

  // On a regular page without preventDefault(), Ctrl/Cmd+F opens YARC FindBar
  await openTab('/normal-find')
  await pressInActiveTab('F', [mod])
  await expect.poll(overlayKind).toBe('find')
  await dispatch({ type: 'stopFind' })
})

test('Dedicated TopToolbar Downloads button opens a standalone Downloads tab and bottom-left Archive/Library button is removed', async () => {
  const ui = await sidebar()
  await expect(ui.locator('.bottombar button[title="Library"]')).toHaveCount(0)
  const dlBtn = ui.locator('.top-toolbar-downloads')
  await expect(dlBtn).toBeVisible()

  await dlBtn.click()
  await expect.poll(async () => (await space()).today.some((t) => t.url === 'yarc://downloads')).toBe(true)
  const dlTab = (await space()).today.find((t) => t.url === 'yarc://downloads')!
  await expect.poll(async () => (await space()).activeItemId).toBe(dlTab.id)
  expect(await overlayKind()).toBe('none')

  // Clicking again reuses the existing Downloads tab instead of duplicating it
  await dlBtn.click()
  await expect.poll(async () => (await space()).today.filter((t) => t.url === 'yarc://downloads').length).toBe(1)
})
