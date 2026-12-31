import { expect, test } from '@playwright/test'
import { app, base, dispatch, inActiveTab, openTab, otherSite, sidebar, space, state, useSharedApp } from './app'

useSharedApp()

test('collapsed folder keeps open live tab visible after switching away and tucks it back once unloaded (Zen 1:1)', async () => {
  const favId = await openTab('/essential-yt')
  await dispatch({ type: 'addFavorite', id: favId })

  const folderTabId = await openTab('/sheet-doc')
  await dispatch({ type: 'togglePin', id: folderTabId })
  await dispatch({ type: 'newFolder', name: 'EX + SH' })

  const sp = await space()
  const createdFolder = sp.pinned.find((n) => n.kind === 'folder' && n.name === 'EX + SH')
  expect(createdFolder).toBeTruthy()
  const folderId = createdFolder!.id

  // Move pinned tab into folder, activate it so it is live, collapse the folder, then switch to Essential favorite
  await dispatch({ type: 'move', id: folderTabId, to: { section: 'pinned', folderId, index: 0 } })
  await dispatch({ type: 'activate', id: folderTabId })
  await expect.poll(async () => Boolean((await state()).live[folderTabId])).toBe(true)

  await dispatch({ type: 'toggleFolder', id: folderId })
  await expect.poll(async () => {
    const f = (await space()).pinned.find((n) => n.id === folderId)
    return f?.kind === 'folder' ? f.open : undefined
  }).toBe(false)

  // Switch focus away to the Essential favorite
  await dispatch({ type: 'activate', id: favId })
  await expect.poll(async () => (await space()).activeItemId).toBe(favId)

  const sb = await sidebar()
  const folderEl = sb.locator('.row.folder', { hasText: 'EX + SH' })
  const peekingRow = sb.locator('.children.peeking .row', { hasText: 'Page sheet-doc' })

  // Zen 1:1: folder stays collapsed with folderActive peeking state AND open non-active tab stays visible underneath!
  await expect(folderEl).toHaveAttribute('data-peeking', 'true')
  await expect(folderEl).toHaveAttribute('aria-expanded', 'false')
  await expect(peekingRow).toBeVisible()

  // Unload open tabs in folder -> tab immediately tucks back into collapsed folder and peeking ends
  await dispatch({ type: 'unloadFolder', id: folderId })
  await expect.poll(async () => Boolean((await state()).live[folderTabId])).toBe(false)
  await expect(sb.locator('.children.peeking')).toHaveCount(0)
  await expect(folderEl).not.toHaveAttribute('data-peeking', 'true')
})

test('Alt+Click on a web link opens Zen Glance (Peek) without navigating the source tab', async () => {
  const id = await openTab('/glance-host')
  const targetUrl = `${otherSite()}/glance-target`
  await inActiveTab(`document.body.insertAdjacentHTML('beforeend', '<a id="glance-link" href="${targetUrl}">Glance</a>')`)

  await app.evaluate(
    async (_electron, tabId) => {
      const browser = (globalThis as any).arcBrowser
      const contents = browser.live.get(tabId).wc
      const rect = await contents.executeJavaScript(`JSON.parse(JSON.stringify(document.querySelector('#glance-link').getBoundingClientRect()))`)
      const at = { x: Math.round(rect.x + 6), y: Math.round(rect.y + 6) }
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1, modifiers: ['alt'] })
    },
    id
  )

  await expect.poll(async () => (await state()).peek?.url).toBe(targetUrl)
  expect((await state()).live[id]?.url).toBe(`${base}/glance-host`)

  await dispatch({ type: 'peek', op: 'close' })
  await expect.poll(async () => (await state()).peek).toBeUndefined()
})

test('switchSpaceRelative wraps around from last space to first space', async () => {
  await dispatch({ type: 'createSpace', name: 'Space Two', color: '#4477aa' })
  const initialSpaces = (await state()).spaces
  expect(initialSpaces.length).toBeGreaterThanOrEqual(2)
  const firstId = initialSpaces[0].id
  const lastId = initialSpaces[initialSpaces.length - 1].id

  await dispatch({ type: 'switchSpace', id: lastId })
  await expect.poll(async () => (await state()).activeSpaceId).toBe(lastId)

  await dispatch({ type: 'switchSpaceRelative', delta: 1 })
  await expect.poll(async () => (await state()).activeSpaceId).toBe(firstId)

  await dispatch({ type: 'switchSpaceRelative', delta: -1 })
  await expect.poll(async () => (await state()).activeSpaceId).toBe(lastId)
})
