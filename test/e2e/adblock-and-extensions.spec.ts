import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  extensionDir,
  hits,
  inActiveTab,
  openTab,
  overlay,
  overlayKind,
  pageWithUrl,
  sidebar,
  space,
  state,
  restart,
  useApp,
  userData
} from './app'

useApp()

const adblockReady = () => app.evaluate(() => !!(globalThis as any).arcBrowser.adblock.engine)
const ADS = ['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js']

/** The page in front asks for two ad scripts; this returns once both requests have ended, blocked or not. */
const pageLoadsAds = () =>
  inActiveTab(
    `Promise.all(${JSON.stringify(ADS)}.map((src) => new Promise((ended) => {
      const script = document.createElement('script'); script.src = src; script.onload = script.onerror = ended; document.head.append(script)
    })))`
  )

test('ad requests on a page are blocked, and blocking can be turned off for one site and back on', async () => {
  await expect.poll(adblockReady).toBe(true)
  const id = await openTab('/ads')

  await pageLoadsAds()
  expect((await state()).live[id]).toMatchObject({ blocked: 2, shielded: true })
  await inActiveTab('window.beforeReload = true')

  await dispatch({ type: 'adblockToggleSite' })

  expect((await state()).settings.adblockAllowlist).toContain('127.0.0.1')
  await expect.poll(async () => (await state()).live[id]?.shielded).toBe(false)
  await expect.poll(() => inActiveTab('window.beforeReload ?? false'), { message: 'the page reloaded' }).toBe(false)
  await pageLoadsAds()
  expect((await state()).live[id].blocked).toBe(0)

  await dispatch({ type: 'adblockToggleSite' })

  expect((await state()).settings.adblockAllowlist).not.toContain('127.0.0.1')
  await expect.poll(async () => (await state()).live[id]?.shielded).toBe(true)
})

test('the shield’s popover lists what was blocked and turns blocking off everywhere', async () => {
  await expect.poll(adblockReady).toBe(true)
  const id = await openTab('/ads-popover')
  await pageLoadsAds()
  expect((await state()).live[id].blocked).toBe(2)

  await dispatch({ type: 'adblockPopover', anchor: { x: 10, y: 10, width: 28, height: 24 } })

  const popover = await overlay()
  await expect(popover.locator('.adblock-host', { hasText: 'doubleclick.net' })).toBeVisible()
  await expect(popover.locator('.adblock-host', { hasText: 'googlesyndication.com' })).toBeVisible()

  await popover.locator('.popover-row', { hasText: 'Turn off everywhere' }).click()

  await expect.poll(async () => (await state()).settings.adblock).toBe(false)
  expect(await overlayKind()).toBe('none')
  await expect((await sidebar()).locator('.top-url-pill .shield, .urlbar .shield')).toHaveCount(0)
  await dispatch({ type: 'settings', patch: { adblock: true } })
})

test('the shield in Peek allows ads on the Peek’s site with one click and leaves Peek open', async () => {
  await expect.poll(adblockReady).toBe(true)
  await openTab('/peek-owner')
  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.openPeek(browser.space.profileId, url)
  }, `${base}/peeked`)
  await expect.poll(async () => (await state()).peek?.loading).toBe(false)

  await dispatch({ type: 'adblockPopover', anchor: { x: 10, y: 10, width: 28, height: 24 } })

  await expect.poll(async () => (await state()).settings.adblockAllowlist).toContain('127.0.0.1')
  expect((await state()).peek?.url).toBe(`${base}/peeked`)
  expect(await overlayKind()).toBe('peek')
})

// Shaped like Ghostery's: helpers declared at top level, keeping state on the function, wrapping Function.prototype.toString.
const SCRIPTLET = `class Helper {}
function wrapToString() {
  if (wrapToString.native) return
  wrapToString.native = Function.prototype.toString
  Function.prototype.toString = new Proxy(wrapToString.native, { apply: (_, self) => wrapToString.native.call(self) })
}
wrapToString()
window.scriptlets = (window.scriptlets ?? 0) + 1`

/** Opens a page that never finishes loading, for which ad blocking has twelve copies of SCRIPTLET and then one that throws, as if its lists had them. */
async function openPageWithScriptlets(): Promise<void> {
  await expect.poll(adblockReady).toBe(true)
  await app.evaluate((_electron, scriptlet) => {
    const engine = (globalThis as any).arcBrowser.adblock.engine
    const original = engine.getCosmeticsFilters
    engine.getCosmeticsFilters = function (request: { url: string; getInjectionRules: boolean }) {
      const result = original.call(this, request)
      if (!request.url.includes('/still-loading') || !request.getInjectionRules) return result
      return { ...result, scripts: [...Array(12).fill(scriptlet), 'throw new Error("scriptlet")'] }
    }
  }, SCRIPTLET)
  await dispatch({ type: 'open', url: `${base}/still-loading`, where: 'tab' })
  await expect.poll(() => inActiveTab('typeof window.seenByPage'), { message: 'the page’s own script ran' }).toBe('number')
}

test('ad block scriptlets run before the page’s own scripts, each in its own scope, and one that throws is caught', async () => {
  await openPageWithScriptlets()

  expect(await inActiveTab('window.seenByPage')).toBe(12)
  expect(await inActiveTab('window.scriptlets')).toBe(12)
  expect(await inActiveTab('Function.prototype.toString.call(alert)')).toContain('[native code]')
  const log = readFileSync(join(userData, 'logs', 'main.log'), 'utf8')
  expect(log).not.toContain('Script failed to execute')
  expect(log).not.toContain('MaxListenersExceededWarning')
})

/** The id of the profile of the space in front, started, so an extension loaded now gets YARC's APIs. */
async function profileInFront(): Promise<string> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  return profileId
}

/** Loads an extension made of `files` into the profile in front and gives its id once YARC lists it. */
async function installExtension(files: Record<string, unknown>): Promise<string> {
  const profileId = await profileInFront()
  const id: string = await app.evaluate(
    async (_electron, [profile, dir]) => (await (globalThis as any).arcBrowser.profiles.get(profile).session.extensions.loadExtension(dir)).id,
    [profileId, extensionDir(files)]
  )
  await expect.poll(async () => (await state()).extensions[profileId]?.map((extension) => extension.id)).toContain(id)
  return id
}

/** Loads an extension made of `files` and gives the first line its service worker logs that starts with `prefix`. */
async function installAndHear(files: Record<string, unknown>, prefix: string): Promise<string> {
  const profileId = await profileInFront()
  return app.evaluate(
    async (_electron, { profile, dir, wanted }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const heard = new Promise<string>((resolve) =>
        profileSession.serviceWorkers.on('console-message', (_event: unknown, details: { message: string }) => details.message.startsWith(wanted) && resolve(details.message))
      )
      await profileSession.extensions.loadExtension(dir)
      return heard
    },
    { profile: profileId, dir: extensionDir(files), wanted: prefix }
  )
}

const popupExtension = (name: string, popup = 'popup') => ({ 'manifest.json': { manifest_version: 3, name, version: '1.0', action: { default_popup: 'popup.html' } }, 'popup.html': popup })
const pin = async (extensionId: string) => dispatch({ type: 'extensionPin', profileId: (await space()).profileId, extensionId, pinned: true })
const actionButton = (page: Page, extensionId: string) => page.locator(`button[is="browser-action"][id="${extensionId}"]`)
async function pinsInFront(): Promise<string[]> {
  const { profileId } = await space()
  return (await state()).profiles.find((profile) => profile.id === profileId)?.pinnedExtensions ?? []
}
const puzzleButton = (page: Page) => page.getByRole('button', { name: 'Extensions', exact: true })

// electron-chrome-extensions only fills `chrome`; extensions written against `browser.*` (1Password
// reads browser.windows when its background starts) need the same APIs there.
test('extensions get the chrome.* APIs on browser.* too', async () => {
  const logged = await installAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'browser namespace', version: '1.0', background: { service_worker: 'bg.js', type: 'module' } },
      'bg.js': 'console.log(`browser.windows: ${typeof browser.windows}, browser.tabs.query: ${typeof browser.tabs.query}`)'
    },
    'browser.'
  )

  expect(logged).toBe('browser.windows: object, browser.tabs.query: function')
})

// Electron has no declarativeNetRequest: YARC's own one makes MV3 blockers (uBlock Origin Lite) block.
test('an extension’s request rules block and redirect what a page loads', async () => {
  const blockScript = (id: number, urlFilter: string) => ({ id, action: { type: 'block' }, condition: { urlFilter, resourceTypes: ['script'] } })
  // Redirects need the site's permission, which this extension only asks for at runtime.
  const redirectScript = { id: 2, action: { type: 'redirect', redirect: { url: `${base}/dnr-redirected.js` } }, condition: { urlFilter: '/dnr-redirect.js', resourceTypes: ['script'] } }
  const ready = await installAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'dnr blocker',
        version: '1.0',
        permissions: ['declarativeNetRequest'],
        optional_host_permissions: ['<all_urls>'],
        background: { service_worker: 'bg.js' },
        declarative_net_request: { rule_resources: [{ id: 'on', enabled: true, path: 'on.json' }, { id: 'off', enabled: false, path: 'off.json' }] }
      },
      'on.json': [blockScript(1, '/dnr-static.js')],
      'off.json': [blockScript(1, '/dnr-kept.js')],
      'bg.js': `chrome.permissions.request({ origins: ['<all_urls>'] })
        .then(() => chrome.declarativeNetRequest.updateDynamicRules({ addRules: ${JSON.stringify([blockScript(1, '||127.0.0.1^*/dnr-dynamic.js'), redirectScript])} }))
        .then(() => chrome.declarativeNetRequest.getEnabledRulesets())
        .then((ids) => console.log('dnr ready: ' + ids.join(',')))`
    },
    'dnr ready'
  )
  expect(ready, 'only the rule set the manifest turns on').toBe('dnr ready: on')

  await openTab('/dnr-page')

  const scripts = ['/dnr-static.js', '/dnr-dynamic.js', '/dnr-redirect.js', '/dnr-redirected.js', '/dnr-kept.js']
  expect(scripts.filter((script) => hits.includes(script))).toEqual(['/dnr-redirected.js', '/dnr-kept.js'])
})

test('a profile from before pins starts with every extension it has pinned', async () => {
  const installed = 'abcdefghijklmnopabcdefghijklmnop'
  const profileId = await profileInFront()
  const profileFolder = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.profiles.dir(id) as string, profileId)
  mkdirSync(join(profileFolder, 'Extensions', installed, '1.0'), { recursive: true })
  await app.evaluate((_electron, id) => {
    const store = (globalThis as any).arcBrowser.store
    delete store.profile(id).pinnedExtensions
    store.flush()
  }, profileId)

  await restart()
  await profileInFront()

  expect((await state()).profiles.find((profile) => profile.id === profileId)?.pinnedExtensions).toEqual([installed])
})

test('an extension pinned from the puzzle button’s list shows in the address field until it is unpinned, and the puzzle button stays', async () => {
  const pinned = await installExtension(popupExtension('pinned'))
  const unpinned = await installExtension(popupExtension('unpinned'))
  const ui = await sidebar()
  await puzzleButton(ui).click()
  const row = (await overlay()).locator(`.popover-row[data-id="${pinned}"]`)

  await row.getByRole('button', { name: 'Pin', exact: true }).click()
  await expect(actionButton(ui, pinned)).toBeVisible()
  await expect(actionButton(ui, unpinned)).toHaveCount(0)
  await expect(puzzleButton(ui)).toBeVisible()

  await row.getByRole('button', { name: 'Unpin' }).click()
  await expect(actionButton(ui, pinned)).toHaveCount(0)
  await expect(puzzleButton(ui)).toBeVisible()
})

const badgeInMain = (extensionId: string): Promise<string | undefined> =>
  app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    return browser.extensions.byProfile.get(browser.store.activeSpace.profileId).library.api.browserAction.actionMap.get(id)?.text
  }, extensionId)

/** What the sidebar knows about an extension's button, for a failure message: main held the badge on the 1 in 15 Ubuntu runs where the button drew none. */
const sidebarReport = (ui: Page, extensionId: string) =>
  ui.evaluate((id) => {
    const cached = (globalThis as any).browserAction.getAction(id)
    const button = document.querySelector(`button[is="browser-action"][id="${id}"]`)
    return JSON.stringify({ button: button?.outerHTML ?? null, cachedText: cached ? (cached.text ?? null) : 'no action', visibility: document.visibilityState })
  }, extensionId)

test('a pinned extension’s button shows its badge', async () => {
  const id = await installExtension({
    'manifest.json': { manifest_version: 3, name: 'badged', version: '1.0', action: { default_popup: 'popup.html' }, background: { service_worker: 'bg.js' } },
    'bg.js': "chrome.action.setBadgeText({ text: '7' })",
    'popup.html': 'popup'
  })
  await expect.poll(() => badgeInMain(id), { message: 'the extension set its badge' }).toBe('7')

  await pin(id)

  const ui = await sidebar()
  await expect(actionButton(ui, id).locator('.badge'))
    .toHaveText('7')
    .catch(async (error: Error) => {
      throw new Error(`${error.message}\n${await sidebarReport(ui, id)}`)
    })
})

test('the puzzle button of a profile without extensions offers to get some', async () => {
  await puzzleButton(await sidebar()).click()

  await expect.poll(overlayKind).toBe('extensions')
  await expect((await overlay()).getByRole('button', { name: 'Get extensions' })).toBeVisible()
})

test('a pinned extension shows in a space whose profile started after the sidebar', async () => {
  await sidebar()
  await dispatch({ type: 'createSpace', name: 'Late', emoji: '🐢', color: '#3fa7d6', profileId: 'new' })
  await openTab('/late-profile')
  const id = await installExtension(popupExtension('late profile'))

  await pin(id)

  await expect(actionButton(await sidebar(), id)).toBeVisible()
})

test('an incognito window has no puzzle button', async () => {
  const main = await sidebar()
  await expect(puzzleButton(main)).toBeVisible()

  await app.evaluate((_electron, url) => void (globalThis as any).arcBrowser.openIncognito(url), `${base}/incognito-page`)

  const sidebars = () => app.windows().filter((page) => page.url().endsWith('index.html'))
  await expect.poll(() => sidebars().length).toBe(2)
  const incognito = sidebars().find((page) => page !== main)!
  await expect(incognito.locator('.top-url-pill')).toBeVisible()
  await expect(puzzleButton(incognito)).toHaveCount(0)
})

/** Closes the popup kept before, and keeps the next extension popup that opens in main, for `placedPopup`. */
const keepNextPopup = () =>
  app.evaluate(() => {
    const globals = globalThis as any
    globals.popup?.destroy()
    globals.popup = undefined
    const browser = globals.arcBrowser
    browser.extensions.byProfile.get(browser.store.activeSpace.profileId).library.once('browser-action-popup-created', (popup: unknown) => (globals.popup = popup))
  })

type Bounds = { x: number; y: number; width: number; height: number }

/** Where the popup `keepNextPopup` kept is, and the window and the button it opened from, in screen coordinates. */
async function placedPopup(fromOverlay: boolean): Promise<{ popup: Bounds; window: Bounds; button: Bounds }> {
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).popup), { message: 'the popup opened' }).toBe(true)
  return app.evaluate((_electron, inOverlay) => {
    const globals = globalThis as any
    const popup = globals.popup
    // Under Playwright Electron never emits preferred-size-changed, which the popup waits for: size and place it as the library then would.
    popup.setSize({ width: 300, height: 200 })
    popup.updatePosition()
    const window = globals.arcBrowser.window
    const view = inOverlay ? window.overlay.getBounds() : { x: 0, y: 0 }
    const content = window.win.getContentBounds()
    const anchor = popup.anchorRect
    return { popup: popup.browserWindow.getBounds(), window: window.win.getBounds(), button: { ...anchor, x: content.x + view.x + anchor.x, y: content.y + view.y + anchor.y } }
  }, fromOverlay)
}

const insideWindow = ({ popup, window }: { popup: Bounds; window: Bounds }) => popup.x >= window.x && popup.x + popup.width <= window.x + window.width

/** Hides the sidebar on `side` and slides it out, as the pointer at the window's edge does. */
async function revealHiddenSidebar(side: 'left' | 'right'): Promise<Page> {
  // The revealed sidebar slides away once the real pointer, which a test can't move, is elsewhere: keep it out.
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.syncPointerWatch = () => {}
    browser.cur.pointerWatching = false
    browser.cur.main.watchPointer(undefined)
  })
  await dispatch({ type: 'settings', patch: { sidebarVisible: false, sidebarRight: side === 'right' } })
  await dispatch({ type: 'sidebarReveal', show: true })
  return overlay()
}

test('an extension opened from the puzzle button’s list opens inside the window, with the sidebar on the left, on the right, and hidden on the right', async () => {
  await dispatch({ type: 'settings', patch: { topToolbar: false } })
  const id = await installExtension(popupExtension('popover open'))
  await openTab('/popover-open')
  const ui = await sidebar()
  await expect(ui.locator('.urlbar')).toBeVisible()
  const width = await ui.evaluate(() => window.innerWidth)
  const openFromList = async (list: Page) => {
    await keepNextPopup()
    await list.locator(`.popover-row[data-id="${id}"] button[is="browser-action"]`).click()
    expect(insideWindow(await placedPopup(false))).toBe(true)
  }

  for (const side of ['left', 'right'] as const) {
    await dispatch({ type: 'settings', patch: { sidebarRight: side === 'right' } })
    await expect.poll(async () => (await puzzleButton(ui).boundingBox())!.x > width / 2).toBe(side === 'right')
    await puzzleButton(ui).click()
    await expect.poll(overlayKind).toBe('extensions')
    await openFromList(await overlay())
    await expect.poll(overlayKind, 'the list closed').toBe('none')
  }

  await app.evaluate(() => {
    const globals = globalThis as any
    globals.popup?.destroy()
    globals.popup = undefined
    globals.arcBrowser.window.win.focus()
  })
  const revealed = await revealHiddenSidebar('right')
  await puzzleButton(revealed).click()
  await expect.poll(overlayKind).toBe('extensions')
  const card = (await revealed.locator('.popover').boundingBox())!
  expect(card.x, 'the list opens beside the hidden sidebar').toBeGreaterThan((await revealed.evaluate(() => window.innerWidth)) / 2)
  await openFromList(revealed)
})

/** The next native menu YARC pops up is not shown; where it would have been is kept, for `poppedMenuPlace`. */
const keepNextMenuPlace = () =>
  app.evaluate(({ Menu }) => {
    ;(globalThis as any).menuPlace = undefined
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (options?: Electron.PopupOptions) {
      ;(globalThis as any).menuPlace = { x: options?.x, y: options?.y, windowId: options?.window?.id }
      Menu.prototype.popup = popup
    }
  })

async function poppedMenuPlace(): Promise<{ x: number; y: number; windowId: number }> {
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).menuPlace), { message: 'the menu popped up' }).toBe(true)
  return app.evaluate(() => (globalThis as any).menuPlace)
}

test('an extension’s right-click menu opens in the window it was clicked in, and can unpin it', async () => {
  const id = await installExtension(popupExtension('menu window'))
  await pin(id)
  const first = await sidebar()
  await expect(actionButton(first, id)).toBeVisible()
  const currentWindowId = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.id as number)
  const firstWindowId = await currentWindowId()
  await dispatch({ type: 'command', id: 'newWindow' })
  await expect.poll(currentWindowId, 'the new window is the current one').not.toBe(firstWindowId)
  await keepNextMenuPlace()

  await actionButton(first, id).click({ button: 'right' })
  expect((await poppedMenuPlace()).windowId).toBe(firstWindowId)

  await captureNextMenu('extensionMenu')
  await actionButton(first, id).click({ button: 'right' })
  expect(await capturedMenuLabels('extensionMenu')).toContain('Unpin')
  await chooseFromCapturedMenu('extensionMenu', 'Unpin')
  expect(await pinsInFront()).not.toContain(id)
})

/** The pinned extension's button in the sidebar on `side`, shown or hidden and slid out. */
async function pinnedButtonIn(extensionId: string, side: 'left' | 'right', shown: boolean): Promise<Locator> {
  if (shown) await dispatch({ type: 'settings', patch: { sidebarRight: side === 'right' } })
  const page = shown ? await sidebar() : await revealHiddenSidebar(side)
  const button = actionButton(page, extensionId)
  await expect(button).toHaveAttribute('alignment', side === 'right' ? 'bottom left' : 'bottom right')
  return button
}

test('an extension’s right-click menu and popup open under its button, from the sidebar shown or hidden on either side', async () => {
  await dispatch({ type: 'settings', patch: { topToolbar: false } })
  await expect((await sidebar()).locator('.urlbar')).toBeVisible()
  await openTab('/popup-anchor')
  const id = await installExtension(popupExtension('placed'))
  await pin(id)
  const layouts = [
    { side: 'left', shown: true },
    { side: 'right', shown: true },
    { side: 'right', shown: false },
    { side: 'left', shown: false }
  ] as const

  for (const { side, shown } of layouts) {
    const button = await pinnedButtonIn(id, side, shown)
    await button.evaluate((node) => Promise.all(node.closest('.sidebar')!.getAnimations().map((animation) => animation.finished)))
    await keepNextMenuPlace()

    await button.click({ button: 'right' })
    const menu = await poppedMenuPlace()
    const box = (await button.boundingBox())!
    const view = shown ? { x: 0, y: 0 } : await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())
    expect(menu.x, `menu, sidebar ${shown ? 'shown' : 'hidden'} on the ${side}`).toBeGreaterThanOrEqual(Math.floor(view.x + box.x))
    expect(menu.x).toBeLessThanOrEqual(view.x + box.x + box.width)
    expect(Math.abs(menu.y - (view.y + box.y + box.height))).toBeLessThanOrEqual(8)

    await keepNextPopup()
    await button.click()
    const placed = await placedPopup(!shown)
    const buttonCenter = placed.button.x + placed.button.width / 2
    expect(placed.popup.x, `popup, sidebar ${shown ? 'shown' : 'hidden'} on the ${side}`).toBeLessThanOrEqual(buttonCenter)
    expect(placed.popup.x + placed.popup.width).toBeGreaterThanOrEqual(buttonCenter)
    expect(Math.abs(placed.popup.y - (placed.button.y + placed.button.height))).toBeLessThan(40)
    await app.evaluate(() => {
      const g = globalThis as any
      g.popup?.destroy()
      g.popup = undefined
      g.arcBrowser.window.win.focus()
    })
  }
})

/** A pinned extension whose popup page is `popup`, on an open page, with main counting the clicks on its button that it has handled. */
async function pinnedExtensionCountingClicks(popup: string): Promise<string> {
  const id = await installExtension(popupExtension('clicked', popup))
  await pin(id)
  await openTab('/popup-clicks')
  await app.evaluate(() => {
    const globals = globalThis as any
    const library = globals.arcBrowser.extensions.byProfile.get(globals.arcBrowser.store.activeSpace.profileId).library
    globals.browserActions = library.api.browserAction
    globals.clicksHandled = 0
    globals.popupsCreated = 0
    library.on('browser-action-popup-created', () => globals.popupsCreated++)
    const activateClick = globals.browserActions.activateClick
    globals.browserActions.activateClick = function (details: unknown) {
      activateClick.call(this, details)
      globals.clicksHandled++
    }
  })
  return id
}

/** Clicks the extension's button and, once main has handled the click, says whether its popup is open and how many popups opened so far. */
async function clickAndSeePopup(extensionId: string): Promise<{ open: boolean; finishedLoading: boolean; created: number }> {
  const handled = await app.evaluate(() => (globalThis as any).clicksHandled)
  await actionButton(await sidebar(), extensionId).click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).clicksHandled)).toBe(handled + 1)
  return app.evaluate(() => {
    const globals = globalThis as any
    const popup = globals.browserActions.popup
    return { open: !!popup && !popup.isDestroyed(), finishedLoading: !!popup?.finishedLoading, created: globals.popupsCreated }
  })
}

const popupStillLoading = () => `<img src="${base}/never-loads">`

test('an extension popup still loading stays open on a second click, closes on the third, and opens again on the fourth', async () => {
  const id = await pinnedExtensionCountingClicks(popupStillLoading())

  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 1 })
  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 1 })
  expect((await clickAndSeePopup(id)).open).toBe(false)
  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 2 })
})

test('an extension popup that has loaded closes on the next click', async () => {
  const id = await pinnedExtensionCountingClicks('popup')
  expect((await clickAndSeePopup(id)).open).toBe(true)
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)

  expect((await clickAndSeePopup(id)).open).toBe(false)
})

test('Remove in Settings uninstalls an extension once the question is confirmed, and drops its pin', async () => {
  const id = await installExtension({ 'manifest.json': { manifest_version: 3, name: 'removable', version: '1.0', action: {} } })
  await pin(id)
  const ui = await sidebar()
  await expect(actionButton(ui, id)).toBeVisible()
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })
  const settings = await overlay()
  const row = settings.locator('.set-ext', { hasText: 'removable' })
  settings.once('dialog', (question) => void question.accept())

  await row.getByRole('button', { name: 'Remove' }).click()

  await expect(row).toHaveCount(0)
  expect(Object.values((await state()).extensions).flat().map((extension) => extension.id)).not.toContain(id)
  await expect.poll(pinsInFront).not.toContain(id)
  await expect(actionButton(ui, id)).toHaveCount(0)
})

test('Options in Settings opens an extension’s options page in a tab, beside its whole name with the id in its tooltip, and an extension without one has no such button', async () => {
  const id = await installExtension({ 'manifest.json': { manifest_version: 3, name: 'configurable download manager', version: '1.0', options_ui: { page: 'options.html' } }, 'options.html': 'its options' })
  await installExtension({ 'manifest.json': { manifest_version: 3, name: 'plain', version: '1.0' } })
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })
  const settings = await overlay()
  await expect(settings.locator('.set-ext', { hasText: 'plain' }).getByRole('button', { name: 'Remove' })).toBeVisible()
  await expect(settings.locator('.set-ext', { hasText: 'plain' }).getByRole('button', { name: 'Options' })).toHaveCount(0)

  const configurable = settings.locator('.set-ext', { hasText: 'configurable' })
  expect(await configurable.locator('.set-row-title').evaluate((title) => title.scrollWidth <= title.clientWidth)).toBe(true)
  await expect(configurable.locator('.set-ext-id')).toHaveAttribute('title', `configurable download manager\n${id}`)

  await configurable.getByRole('button', { name: 'Options' }).click()

  await expect((await pageWithUrl(`chrome-extension://${id}/options.html`)).locator('body')).toHaveText('its options')
  await expect.poll(overlayKind).toBe('none')
})

test('MV3 chrome.userScripts registers, runs eval in USER_SCRIPT world with messaging, routes chrome://extensions/?id=, and respects the Settings toggle', async () => {
  const id = await installExtension({
    'manifest.json': {
      manifest_version: 3,
      name: 'PreMiD-like UserScripts Ext',
      version: '1.0',
      permissions: ['userScripts', 'tabs'],
      host_permissions: ['<all_urls>'],
      background: { service_worker: 'bg.js' }
    },
    'bg.js': `
      chrome.runtime.onUserScriptConnect.addListener((port) => {
        if (port.name !== 'userScriptBridge' || !port.sender?.tab?.id) return;
        port.postMessage({ code: "const v = String((0, eval)('40 + 2')); const apply = () => document.documentElement.setAttribute('data-us-eval', v); document.documentElement ? apply() : document.addEventListener('DOMContentLoaded', apply, { once: true });" });
      });
      (async () => {
        await chrome.userScripts.configureWorld({
          messaging: true,
          csp: "script-src 'self' 'unsafe-eval' 'unsafe-inline'; object-src 'self'"
        });
        await chrome.userScripts.register([{
          id: 'executer',
          matches: ['<all_urls>'],
          runAt: 'document_start',
          world: 'USER_SCRIPT',
          js: [{ file: 'bridge.js' }]
        }]);
      })();
    `,
    'bridge.js': `
      const port = chrome.runtime.connect({ name: 'userScriptBridge' });
      port.onMessage.addListener((msg) => {
        if (msg && msg.code) (0, eval)(msg.code);
      });
    `
  })

  // Wait for service worker to finish registering its userScript
  await expect
    .poll(() =>
      app.evaluate((_electron, [extId, testUrl]) => {
        const browser = (globalThis as any).arcBrowser
        const profileId = browser.space.profileId
        const prof = browser.extensions.byProfile.get(profileId)
        return Boolean(prof?.userScripts?.scriptsForFrame(testUrl, true).some((s: any) => s.extId === extId && s.scriptId === 'executer'))
      }, [id, `${base}/us-page-1`] as const)
    )
    .toBe(true)

  // Open a web page and verify USER_SCRIPT world executed bridge.js, connected to SW, and ran eval()
  await openTab('/us-page-1')
  const page1 = await pageWithUrl(`${base}/us-page-1`)
  await expect.poll(() => page1.evaluate(() => document.documentElement.getAttribute('data-us-eval'))).toBe('42')

  // Opening chrome://extensions/?id=<id> routes directly to YARC Settings -> Extensions and highlights the extension
  await dispatch({ type: 'open', url: `chrome://extensions/?id=${id}`, where: 'tab' })
  await expect.poll(overlayKind).toBe('settings')
  const settings = await overlay()
  const row = settings.locator('.set-ext.highlighted', { hasText: 'PreMiD-like UserScripts Ext' })
  await expect(row).toBeVisible()
  const toggle = row.getByTestId('ext-user-scripts-toggle')
  await expect(toggle).toHaveText('User Scripts: On')

  // Turning off User Scripts stops injection on newly opened tabs
  await toggle.click()
  await expect(toggle).toHaveText('User Scripts: Off')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await openTab('/us-page-2')
  const page2 = await pageWithUrl(`${base}/us-page-2`)
  await expect(page2.locator('h1')).toBeVisible()
  expect(await page2.evaluate(() => document.documentElement.getAttribute('data-us-eval'))).toBeNull()
})
