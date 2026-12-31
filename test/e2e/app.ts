// Shared by every e2e spec: the local web server, the built app and helpers to drive it. Run `pnpm build` first; `pnpm test:e2e` does.
// The rules these tests follow are in docs/testing.md.
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Action } from '../../src/shared/actions'
import type { AppState } from '../../src/shared/types'
import { screenOfThisWorker } from './screen'

export let app: ElectronApplication
export let base = ''
export let userData = ''
/** Every path the server was asked for during this test, in order. */
export const hits: string[] = []
let server: Server
let feedPosts: string[] = []
const downloads = new Map<string, string>()
const launchedApps: ElectronApplication[] = []
const profileFolders: string[] = []

export const serveDownload = (name: string, body: string) => downloads.set(`/${name}`, body)

/** The posts /feed.xml lists from now on. */
export const serveFeed = (posts: string[]) => {
  feedPosts = posts
}

/** `base` under another name: the same server, but another site to the browser. */
export const otherSite = () => base.replace('127.0.0.1', 'localhost')

const page = (name: string) =>
  `<!doctype html><title>Page ${name}</title><h1>${name}</h1>` +
  `<a id="blank" href="/child-of-${name}" target="_blank">open child</a>` +
  `<a id="same" href="/next-${name}">same tab</a><p>findme findme findme</p>`

/** A video that plays by itself: a canvas animation, with a quiet tone where the machine has audio. */
const VIDEO_PAGE = `<!doctype html><title>Video page</title><video id="v" style="width:640px;height:360px"></video><script>
const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360; const paint = canvas.getContext('2d')
;(function draw(time) { paint.fillStyle = 'hsl(' + ((time / 20) % 360) + ' 60% 40%)'; paint.fillRect(0, 0, 640, 360); requestAnimationFrame(draw) })(0)
const tracks = canvas.captureStream(30).getVideoTracks()
try { const audio = new AudioContext(); const tone = audio.createOscillator(); const stream = audio.createMediaStreamDestination(); const gain = audio.createGain(); gain.gain.value = 0.01; tone.connect(gain).connect(stream); tone.start(); tracks.push(...stream.stream.getAudioTracks()) } catch {}
const video = document.getElementById('v'); video.srcObject = new MediaStream(tracks); video.play()
</script>`

/** How long /slow-redirect-elsewhere waits before it redirects: longer than the agent's own wait for a page. */
export const SLOW_REDIRECT_MS = 11_000

async function startServer(): Promise<void> {
  server = createServer((req, res) => {
    hits.push(req.url ?? '')
    if (req.url === '/never-loads') return
    const redirectElsewhere = () => res.writeHead(302, { Location: `${otherSite()}/agent-redirected` }).end()
    if (req.url === '/agent-slow-page') return void setTimeout(() => res.end('<!doctype html><title>slow</title><p>agent-slow-page'), 3000)
    if (req.url === '/slow-back-page') {
      res.setHeader('content-type', 'text/html')
      res.setHeader('cache-control', 'no-store')
      return void setTimeout(() => res.end(page('slow-back-page')), 1000)
    }
    if (req.url === '/redirect-elsewhere') return redirectElsewhere()
    if (req.url === '/slow-redirect-elsewhere') return void setTimeout(redirectElsewhere, SLOW_REDIRECT_MS)
    if (req.url === '/feed.xml') {
      res.setHeader('content-type', 'application/rss+xml')
      return res.end(`<rss><channel>${feedPosts.map((post) => `<item><title>Post ${post}</title><link>${base}/post-${post}</link></item>`).join('')}</channel></rss>`)
    }
    const offered = downloads.get(req.url ?? '')
    if (offered !== undefined) {
      res.setHeader('content-disposition', `attachment; filename="${req.url!.slice(1)}"`)
      return res.end(offered)
    }
    if (req.url === '/report.txt') {
      res.setHeader('content-disposition', 'attachment; filename="report.txt"')
      return res.end('quarterly numbers')
    }
    res.setHeader('content-type', 'text/html')
    if (req.url === '/with-frames') return res.end(`<!doctype html><title>Frames</title><h1>frames</h1><iframe id="other-site" src="${otherSite()}/framed"></iframe><iframe id="own-site" src="/framed"></iframe>`)
    if (req.url === '/agent-new-tab')
      return res.end(
        `<!doctype html><title>New tab</title><a href="${otherSite()}/agent-new-tab-landed" target="_blank">elsewhere</a><form method="post" action="${otherSite()}/agent-new-tab-posted" target="_blank"><input name="q" aria-label="Query"></form>`
      )
    if (req.url === '/blog') return res.end('<!doctype html><title>Blog</title><link rel="alternate" type="application/rss+xml" href="/feed.xml">')
    if (req.url === '/streaming-unstyled') {
      res.setHeader('content-type', 'text/html')
      res.write('<!doctype html><title>Streaming</title><body>' + '<p>still loading</p>'.repeat(50))
      return
    }
    if (req.url === '/still-loading') return res.end('<!doctype html><title>Still loading</title><script>window.seenByPage = window.scriptlets ?? 0</script><img src="/never-loads">')
    if (req.url === '/dnr-page') return res.end('<!doctype html><title>dnr</title><script src="/dnr-static.js"></script><script src="/dnr-dynamic.js"></script><script src="/dnr-redirect.js"></script><script src="/dnr-kept.js"></script>')
    res.end(req.url === '/video-page' ? VIDEO_PAGE : page((req.url ?? '/').slice(1) || 'home'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function newUserData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-e2e-'))
  profileFolders.push(dir)
  // Fresh, so the app doesn't download the real filter lists. The name is AdBlock's cache file in browser.ts.
  mkdirSync(join(dir, 'adblock'))
  writeFileSync(join(dir, 'adblock', 'lists.bin'), ElectronBlocker.parse('||doubleclick.net^\n||googlesyndication.com^').serialize())
  return dir
}

// Pages and search suggestions from the internet make results differ from run to run, and Chromium's spell-check dictionary download
// has crashed the app while saving (SpellcheckHunspellDictionary, Linux CI). Only the test's own server answers.
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'

async function launch(env: Record<string, string> = {}, profileFolder = userData, showWithin = 10_000): Promise<ElectronApplication> {
  // YARC_EXE runs the suite against a packaged app (e.g. release/win-unpacked/YARC.exe).
  const exe = process.env.YARC_EXE
  const screen = await screenOfThisWorker()
  const { WAYLAND_DISPLAY: _onlyX, ...parentEnv } = process.env
  const launched = await electron.launch({
    ...(exe ? { executablePath: exe, args: [OFFLINE] } : { args: ['out/main/index.js', OFFLINE] }),
    // Playwright otherwise adds --no-sandbox on Linux, and service-worker preloads (extension APIs) don't run without the sandbox.
    chromiumSandbox: true,
    env: { ...(screen ? { ...parentEnv, DISPLAY: screen } : process.env), YARC_USER_DATA: profileFolder, YARC_TEST: '1', ...env }
  })
  runEvaluateOnTheEventLoop(launched)
  launchedApps.push(launched)
  keepOutputOf(launched)
  await launched.firstWindow()
  await expect.poll(() => launched.evaluate(() => !!(globalThis as { arcBrowser?: unknown }).arcBrowser), { timeout: showWithin }).toBe(true)
  // The window shows on ready-to-show, and Chromium then sends a mouse move at the real cursor, which can end a test's drag or hover.
  await expect.poll(() => launched.evaluate(() => (globalThis as any).arcBrowser.window.win.isVisible()), { message: 'the window has shown', timeout: showWithin }).toBe(true)
  return launched
}

// Playwright runs evaluate through Node's inspector, which can interrupt main in the middle of synchronous code: a test's
// dispatch then ran inside a save that was half done. Starting from the event loop, it runs between tasks like a real IPC message does.
function runEvaluateOnTheEventLoop(launched: ElectronApplication): void {
  const evaluate = launched.evaluate.bind(launched) as (code: unknown, arg: unknown) => Promise<unknown>
  ;(launched as { evaluate: unknown }).evaluate = (code: (...args: unknown[]) => unknown, arg?: unknown) =>
    evaluate(
      async (electron: unknown, [source, given]: [string, unknown]) => {
        await new Promise((resolve) => setImmediate(resolve))
        return (0, eval)(`(${source})`)(electron, given)
      },
      [code.toString(), arg]
    )
}

const KEPT_OUTPUT_LINES = 300
let appOutput: string[] = []

function keepOutputOf(launched: ElectronApplication): void {
  const keep = (text: string) => {
    appOutput.push(...text.trimEnd().split('\n'))
    appOutput = appOutput.slice(-KEPT_OUTPUT_LINES)
  }
  const appProcess = launched.process()
  appProcess.stdout?.on('data', (chunk: Buffer) => keep(chunk.toString()))
  appProcess.stderr?.on('data', (chunk: Buffer) => keep(chunk.toString()))
  appProcess.on('exit', (code, signal) => keep(`[app exited: code ${code}, signal ${signal}]`))
}

/** What a failed test left on screen: the panel, the window's focus and the tabs, for a failure that happens once in hundreds of runs. */
async function whereTheAppIs(): Promise<string> {
  const asked = app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const snapshot = browser.snapshot()
    const current = snapshot.spaces.find((candidate: { id: string }) => candidate.id === snapshot.activeSpaceId)
    const tab = (item: { id: string; url?: string; title?: string }) => ({ id: item.id, url: item.url, title: snapshot.live[item.id]?.title ?? item.title, loading: snapshot.live[item.id]?.loading })
    return JSON.stringify(
      {
        overlay: browser.window.overlayMode,
        windowFocused: browser.window.win.isFocused(),
        windows: browser.wins.length,
        activeItemId: current?.activeItemId,
        today: current?.today.map(tab),
        pinned: current?.pinned.map(tab)
      },
      null,
      2
    )
  })
  return Promise.race([asked, new Promise<string>((_resolve, reject) => setTimeout(() => reject(new Error('no answer in 5 s')), 5000))])
}

/** Playwright's global setup. The first launches on a fresh CI machine read Electron and its libraries from disk: four at once took over 10 s to show a window (Ubuntu CI), so one launch goes first. */
export async function warmUp(): Promise<void> {
  await launch({}, newUserData(), 60_000)
  await closeEverything()
}

async function closeEverything(): Promise<void> {
  await Promise.all(launchedApps.splice(0).map((launched) => launched.close().catch(() => undefined)))
  // Windows can hold a file in a just-closed profile for a moment; a folder left behind in the temp dir harms nothing.
  for (const dir of profileFolders.splice(0))
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch {}
}

/** Gives every test in the calling spec file a new app on a new profile; the file shares one web server. */
export function useApp(env: Record<string, string> = {}): void {
  test.beforeAll(startServer)
  test.beforeEach(async () => {
    hits.length = 0
    feedPosts = []
    downloads.clear()
    appOutput = []
    userData = newUserData()
    app = await launch(env)
  })
  // Playwright reports any error from the app's main process as a navigation, so a failure shows what the app itself said.
  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) {
      const where = await whereTheAppIs().catch((error: Error) => `the app didn't answer: ${error.message}`)
      // The console report cuts an attachment at 300 characters, and the console is all CI shows.
      console.error(`\n── ${testInfo.title}: what the app printed ──\n${appOutput.join('\n')}\n── where the app was ──\n${where}\n`)
      await testInfo.attach('app output', { body: appOutput.join('\n'), contentType: 'text/plain' })
      await testInfo.attach('app state', { body: where, contentType: 'text/plain' })
    }
    await closeEverything()
  })
  test.afterAll(() => {
    server?.closeAllConnections()
    server?.close()
  })
}

/**
 * One app for the whole spec file: a single window stays open while its tests run in order, as the steps of one end-to-end case.
 * Use it for a long flow split into named tests; a failed step skips the rest. Everything else keeps using useApp().
 */
export function useSharedApp(env: Record<string, string> = {}): void {
  test.describe.configure({ mode: 'serial' })
  test.beforeAll(async () => {
    await startServer()
    hits.length = 0
    feedPosts = []
    downloads.clear()
    appOutput = []
    userData = newUserData()
    app = await launch(env)
  })
  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return
    const where = await whereTheAppIs().catch((error: Error) => `the app didn't answer: ${error.message}`)
    await testInfo.attach('app output', { body: appOutput.join('\n'), contentType: 'text/plain' })
    await testInfo.attach('app state', { body: where, contentType: 'text/plain' })
  })
  test.afterAll(async () => {
    await closeEverything()
    server?.closeAllConnections()
    server?.close()
  })
}

/** A second YARC with its own profile, as on another computer. It is closed after the test. */
export const launchAnotherComputer = (env: Record<string, string> = {}): Promise<ElectronApplication> => launch(env, newUserData())

/** Quits and starts the app again on the same profile. */
export async function restart(env: Record<string, string> = {}): Promise<void> {
  await app.close()
  app = await launch(env)
}

/** A folder holding an unpacked extension's files; objects are written as JSON. */
export function extensionDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-ext-'))
  profileFolders.push(dir)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content))
  return dir
}

/** A new empty folder that is removed after the test. */
export function scratchFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-scratch-'))
  profileFolders.push(dir)
  return dir
}

export const state = (): Promise<AppState> => app.evaluate(() => (globalThis as any).arcBrowser.snapshot())
/** Runs an action in main and waits until main has handled it. What follows from it later (a page loading, a file written) still needs a wait. */
export const dispatch = (action: Action) => app.evaluate((_electron, sent) => (globalThis as any).arcBrowser.dispatch(sent), action)
export const space = async () => {
  const current = await state()
  return current.spaces.find((candidate) => candidate.id === current.activeSpaceId)!
}

export const activeTabId = async (): Promise<string> => (await space()).activeItemId!

/** Opens `base + path` in a new tab, waits until it has loaded, and gives the tab's id. */
export async function openTab(path: string): Promise<string> {
  await dispatch({ type: 'open', url: path.includes(':') ? path : `${base}${path}`, where: 'tab' })
  const id = await activeTabId()
  await expect.poll(async () => (await state()).live[id]?.loading, { message: `${path} finished loading` }).toBe(false)
  return id
}

/** Runs `code` in the main frame of the tab in front, from main, and gives its result. */
export const inActiveTab = <T>(code: string): Promise<T> => app.evaluate((_electron, source) => (globalThis as any).arcBrowser.activeTab().wc.mainFrame.executeJavaScript(source), code)

export const overlayKind = (): Promise<string> => app.evaluate(() => (globalThis as any).arcBrowser.window.overlayMode.kind)
export const closeOverlay = () => dispatch({ type: 'overlay', mode: { kind: 'none' } })

export const sidebar = () => pageWithUrl('index.html')
export const overlay = () => pageWithUrl('overlay.html')

export async function openCommandBar(): Promise<Page> {
  await closeOverlay()
  await dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })
  const bar = await overlay()
  // Until the overlay hears the last bar closed, that bar's input stays on the page with what was typed into it.
  await expect(bar.locator('.command input')).toHaveValue('')
  return bar
}

/** The next native menu YARC pops up is kept in main as `globalThis[name]` instead of shown. */
export const captureNextMenu = (name: string) =>
  app.evaluate(({ Menu }, name) => {
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (this: Electron.Menu) {
      ;(globalThis as any)[name] = this
      Menu.prototype.popup = popup
    }
  }, name)

/** The labels of the menu `captureNextMenu(name)` kept, once it has popped up. */
export async function capturedMenuLabels(name: string): Promise<string[]> {
  const labels = () => app.evaluate((_electron, name) => (globalThis as any)[name]?.items.map((item: Electron.MenuItem) => item.label) ?? [], name)
  await expect.poll(async () => (await labels()).length, { message: `the ${name} menu popped up` }).toBeGreaterThan(0)
  return labels()
}

/** Clicks the item with `label` in the menu `captureNextMenu(name)` kept. */
export const chooseFromCapturedMenu = (name: string, label: string) =>
  app.evaluate((_electron, [name, wanted]) => (globalThis as any)[name].items.find((item: Electron.MenuItem) => item.label === wanted).click(), [name, label] as const)

/** The save dialog answers `path` at once, as if the user picked it. */
export const answerSaveDialogWith = (path: string) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: chosen })) as typeof dialog.showSaveDialog
  }, path)

/** Downloads go to a new folder, which is given back. */
export async function downloadsGoToNewFolder(): Promise<string> {
  const folder = scratchFolder()
  await app.evaluate(({ app }, dir) => app.setPath('downloads', dir), folder)
  return folder
}

export async function pageWithUrl(fragment: string): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(
      () => {
        found = app.windows().find((window) => window.url().includes(fragment))
        return !!found
      },
      { message: `a page whose address has ${fragment}`, timeout: 15_000 }
    )
    .toBe(true)
  return found!
}

// Playwright's synthetic keys skip Electron's before-input-event, so send real input events.
export const pressInActiveTab = (keyCode: string, modifiers: string[]) =>
  app.evaluate((_electron, [key, held]) => (globalThis as any).arcBrowser.activeTab().wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held }), [
    keyCode,
    modifiers
  ] as const)
export const mod = process.platform === 'darwin' ? 'meta' : 'control'
