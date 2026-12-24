import { expect, test } from '@playwright/test'
import { app, base, dispatch, inActiveTab, openTab, sidebar, state, useApp } from './app'

useApp()

const cameraAndMicrophone = () => inActiveTab<string[]>(`Promise.all(['camera', 'microphone'].map((name) => navigator.permissions.query({ name }).then((permission) => permission.state)))`)

test('a site finds camera and microphone allowed, so sites like Meet ask for them, and denied once they are blocked for it', async () => {
  await openTab('/media')

  expect(await cameraAndMicrophone()).toEqual(['granted', 'granted'])

  // Blocking is remembered per profile, site and device (SiteDecisions).
  await app.evaluate((_electron, origin) => {
    const browser = (globalThis as any).arcBrowser
    const decisions = browser.profiles.decisions(browser.space.profileId)
    for (const key of ['media:video', 'media:audio']) decisions.set(origin, key, 'block')
  }, base)

  expect(await cameraAndMicrophone()).toEqual(['denied', 'denied'])
})

const isPlaying = (id: string) => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).playing as boolean, id)
const inTab = <T>(id: string, code: string) => app.evaluate((_electron, [tabId, source]) => (globalThis as any).arcBrowser.live.get(tabId).wc.executeJavaScript(source), [id, code] as const) as Promise<T>

/** A tab whose video plays and has painted: a hidden tab paints no canvas, so a stream left before its first frame never gets one, and a video without a frame doesn't float. */
async function playingVideo(): Promise<string> {
  const id = await openTab('/video-page')
  await expect.poll(() => isPlaying(id)).toBe(true)
  await expect.poll(() => inTab(id, '(video => video.readyState >= 2 && video.videoWidth > 0)(document.getElementById("v"))')).toBe(true)
  return id
}

/** What the app and the page know about the video, for a failure message: CI keeps no logs of the app. */
const mediaReport = (id: string) =>
  app.evaluate(async (_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    const tab = browser.live.get(tabId)
    const video = '(video => video && { paused: video.paused, readyState: video.readyState, videoWidth: video.videoWidth, popover: video.matches(":popover-open"), hidden: document.hidden })(document.getElementById("v"))'
    const page = tab && !tab.destroyed ? await tab.wc.executeJavaScript(video).catch((error: Error) => error.message) : 'no live tab'
    return JSON.stringify({ media: browser.media.state, floatVideos: browser.state.settings.floatVideos, onScreen: browser.media.onScreen.has(tabId), playerTab: browser.media.floating.tabId, playing: tab?.playing, audible: tab?.wc.isCurrentlyAudible(), page })
  }, id)

async function untilFloating(id: string): Promise<void> {
  try {
    await expect.poll(async () => (await state()).media.floating).toBe(id)
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await mediaReport(id)}`)
  }
}

/** A video that floats because its tab was left. */
async function floatingVideo(): Promise<string> {
  const video = await playingVideo()
  await openTab('/after-video')
  await untilFloating(video)
  return video
}

const floatingPlayer = () =>
  app.evaluate(({ BaseWindow }) => {
    const player = BaseWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'Floating Player' && candidate.isVisible())
    return player ? { onTop: player.isAlwaysOnTop(), resizable: player.isResizable() } : null
  })

test('a playing video floats above other windows when you leave its tab, and goes back into its page, still playing, when you return', async () => {
  const video = await playingVideo()

  await openTab('/after-video')

  await untilFloating(video)
  expect(await floatingPlayer()).toEqual({ onTop: true, resizable: true })
  await dispatch({ type: 'activate', id: video })
  await expect.poll(async () => (await state()).media.floating).toBeUndefined()
  expect(await floatingPlayer()).toBeNull()
  expect(await isPlaying(video)).toBe(true)
})

test("the floating player's – keeps the video playing as a card in the sidebar, whose button floats it again until its tab is closed", async () => {
  const video = await floatingVideo()

  await app.evaluate(() => (globalThis as any).arcBrowser.media.minimizeFloating())

  expect((await state()).media).toEqual({ cards: [video], floating: undefined, videos: [video] })
  expect(await isPlaying(video)).toBe(true)
  const card = (await sidebar()).locator('.media-card')
  await expect(card).toHaveCount(1)
  await card.hover()
  await card.getByRole('button', { name: 'Float the Video' }).click()
  await untilFloating(video)
  await expect(card).toHaveCount(0)

  await dispatch({ type: 'close', id: video })

  await expect.poll(async () => (await state()).media.floating).toBeUndefined()
  expect(await floatingPlayer()).toBeNull()
})

test('a video paused before you leave its tab gets no player and no card', async () => {
  const video = await playingVideo()
  await inTab(video, 'document.getElementById("v").pause()')
  await expect.poll(() => isPlaying(video)).toBe(false)
  // Chromium reports the tab audible for a moment after the pause, and an audible tab gets a card.
  await expect.poll(() => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.isCurrentlyAudible(), video)).toBe(false)

  // A silent tab that plays nothing is let go the moment it leaves the screen, which happens while the new tab opens.
  await openTab('/after-paused-video')

  expect((await state()).media).toEqual({ cards: [], floating: undefined, videos: [] })
})

test('YouTube keeps playing in the background and floats only on request', async () => {
  await openTab('/home')
  await app.evaluate((_electron, origin) => {
    const session = (globalThis as any).arcBrowser.activeTab().wc.session
    session.protocol.handle('https', () => fetch(origin + '/video-page'))
  }, base)
  const video = await openTab('https://www.youtube.com/watch?v=local')
  await expect.poll(() => isPlaying(video)).toBe(true)
  await openTab('/after-video')
  await expect.poll(async () => (await state()).media.cards).toContain(video)
  expect(await floatingPlayer()).toBeNull()
  expect(await isPlaying(video)).toBe(true)

  await dispatch({ type: 'activate', id: video })
  const button = (await sidebar()).getByRole('button', { name: 'Picture in Picture', exact: true })
  await button.click()
  await untilFloating(video)
  await button.click()
  await expect.poll(() => floatingPlayer()).toBeNull()
  expect(await isPlaying(video)).toBe(true)
  await button.click()
  await untilFloating(video)
  await openTab('/another-tab')
  expect(await floatingPlayer()).not.toBeNull()
  await app.evaluate(() => (globalThis as any).arcBrowser.media.floating.window.close())
  await expect.poll(() => floatingPlayer()).toBeNull()
  expect(await isPlaying(video)).toBe(true)
  await dispatch({ type: 'activate', id: video })
  expect(await inTab(video, 'document.querySelector("video").paused')).toBe(false)

  // YouTube Shorts must also never auto-float when switching tabs.
  const shorts = await openTab('https://www.youtube.com/shorts/local-short')
  await expect.poll(() => isPlaying(shorts)).toBe(true)
  await openTab('/after-shorts')
  await expect.poll(async () => (await state()).media.cards).toContain(shorts)
  expect(await floatingPlayer()).toBeNull()
})
