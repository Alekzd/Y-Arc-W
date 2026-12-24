import { app, BrowserWindow, crashReporter, dialog, type Session } from 'electron'
import { writeSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Browser } from './browser'
import { askForClientCertificates } from './core/client-certificates'
import { showAuthDialog, showPromptDialog } from './core/modal-dialog'
import { onJsPrompt } from './core/page-ipc'
import { Extensions } from './net/extensions'
import { urlArg } from './core/launch-args'
import { startLog } from './core/log'
import { installAppMenu, installDockMenu } from './features/menus'
import { profileDir } from './core/profile-dir'
import { Profiles } from './core/profiles'
import { registerUiScheme, serveUi } from './core/ui-origin'
import { browserUserAgent, userAgentFor } from './core/useragent'

// Another program could start YARC with a DevTools port and read every page and cookie.
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe'].some((s) => app.commandLine.hasSwitch(s))) {
  console.error('YARC does not allow remote debugging')
  process.exit(1)
}

// Chromium offers pages FedCM, but Electron has no sign-in prompt for it: Google's library asks it, gets "dismissed" and never opens its popup.
app.commandLine.appendSwitch('disable-blink-features', 'FedCm')
// Prevent Chromium from auto-entering Picture-in-Picture on YouTube Shorts / video tabs without explicit user action.
app.commandLine.appendSwitch('disable-features', 'AutoPictureInPictureForVideoPlayback')

if (process.env.YARC_USER_DATA) app.setPath('userData', process.env.YARC_USER_DATA)
else app.setPath('userData', profileDir(app.getPath('appData'), app.isPackaged ? 'YARC Work' : 'YARC Work (dev)'))
startLog(join(app.isPackaged && !process.env.YARC_USER_DATA ? app.getPath('logs') : join(app.getPath('userData'), 'logs'), 'main.log'))
// Electron's crash dialog waits for a click that never comes in a test run.
if (process.env.YARC_TEST)
  process.on('uncaughtException', (err) => {
    // Not console.error: on macOS a write to a pipe is asynchronous, and app.exit ends the process before it goes out.
    writeSync(2, `Uncaught exception: ${err.stack ?? err}\n`)
    app.exit(1)
  })
// CI's e2e job only: macOS on the runners leaves no crash report, so the app writes its own (kept on disk, never uploaded).
if (process.env.YARC_CRASH_DUMPS) {
  app.setPath('crashDumps', process.env.YARC_CRASH_DUMPS)
  crashReporter.start({ uploadToServer: false })
}

app.userAgentFallback = browserUserAgent(app.userAgentFallback)
registerUiScheme()
askForClientCertificates()
app.setAboutPanelOptions({
  applicationName: 'YARC Work',
  applicationVersion: app.getVersion(),
  copyright: 'Copyright © 2026 YARC contributors. GPL-3.0-or-later.',
  credits: "Forked from YARC (GPL-3.0-or-later). Not affiliated with The Browser Company or Zen Browser. 'Arc' is a trademark of The Browser Company."
})
app.on('web-contents-created', (_e, wc) => {
  // A <webview> could carry its own preload and preferences.
  wc.on('will-attach-webview', (e) => e.preventDefault())
  wc.on('did-start-navigation', (e) => {
    if (!e.isMainFrame || e.isSameDocument) return
    const ua = userAgentFor(e.url, wc.session.getUserAgent())
    if (wc.getUserAgent() !== ua) wc.setUserAgent(ua)
  })
})

const allowedCerts = new WeakMap<Session, Set<string>>()
const pendingCertPrompts = new WeakMap<Session, Map<string, Array<(allow: boolean) => void>>>()

app.on('certificate-error', (event, wc, url, error, cert, callback, isMainFrame) => {
  const origin = URL.parse(url)?.origin ?? url
  const key = `${origin}|${cert?.fingerprint ?? ''}|${error}`
  const ses = wc.session
  if (allowedCerts.get(ses)?.has(key)) {
    event.preventDefault()
    callback(true)
    return
  }
  if (!isMainFrame) {
    callback(false)
    return
  }
  if (process.env.YARC_TEST === '1') {
    callback(false)
    return
  }
  event.preventDefault()
  let pendingMap = pendingCertPrompts.get(ses)
  if (!pendingMap) {
    pendingMap = new Map()
    pendingCertPrompts.set(ses, pendingMap)
  }
  const existing = pendingMap.get(key)
  if (existing) {
    existing.push(callback)
    return
  }
  const waiters: Array<(allow: boolean) => void> = [callback]
  pendingMap.set(key, waiters)
  const finish = (allow: boolean): void => {
    pendingMap.delete(key)
    if (allow) {
      let set = allowedCerts.get(ses)
      if (!set) {
        set = new Set()
        allowedCerts.set(ses, set)
      }
      set.add(key)
    }
    for (const cb of waiters) cb(allow)
  }
  const host = URL.parse(url)?.hostname?.toLowerCase() ?? ''
  const parent = !wc.isDestroyed() ? BrowserWindow.fromWebContents(wc) : null
  const issuer = cert?.issuerName || 'Unknown issuer'
  const opts = {
    type: 'warning' as const,
    title: 'Certificate Error',
    message: `Your connection to ${host || url} is not private`,
    detail: `Error: ${error}\nIssuer: ${issuer}`,
    buttons: ['Go Back', 'Proceed Anyway (Unsafe)'],
    defaultId: 0,
    cancelId: 0
  }
  const prompt = parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts)
  void prompt.then(
    ({ response }) => finish(response === 1),
    () => finish(false)
  )
})

app.on('login', (event, wc, _details, authInfo, callback) => {
  event.preventDefault()
  const parent = wc && !wc.isDestroyed() ? (BrowserWindow.fromWebContents(wc) ?? undefined) : undefined
  void showAuthDialog(parent, {
    host: authInfo.host,
    realm: authInfo.realm,
    isProxy: authInfo.isProxy
  }).then(
    (creds) => {
      if (creds) callback(creds.username, creds.password)
      else callback()
    },
    () => callback()
  )
})

onJsPrompt(async (wc, message, defaultValue) => {
  const url = wc.isDestroyed() ? '' : wc.getURL()
  const origin = URL.parse(url)?.origin || url
  const parent = !wc.isDestroyed() ? (BrowserWindow.fromWebContents(wc) ?? undefined) : undefined
  return showPromptDialog(parent, { origin, message, defaultValue })
})
if (process.platform === 'win32') app.setAppUserModelId('local.yarc.work')

type LaunchTask = 'newTab' | 'newWindow' | 'littleArc' | 'incognito'
const LAUNCH_TASKS: readonly [flag: string, task: LaunchTask, title: string, description: string][] = [
  ['--new-tab', 'newTab', 'New Tab', 'Open the command bar in YARC Work'],
  ['--new-window', 'newWindow', 'New Window', 'Open another YARC Work window'],
  ['--little-arc', 'littleArc', 'New Little Window', 'Open a small window for a quick lookup'],
  ['--incognito', 'incognito', 'New Incognito Window', 'Browse without saving history, cookies or site data']
]
const taskArg = (argv: string[]): LaunchTask | undefined => LAUNCH_TASKS.find(([flag]) => argv.includes(flag))?.[1]

function runTask(browser: Browser, task: LaunchTask): void {
  if (task === 'littleArc') return void browser.openLittle()
  if (task === 'incognito') return void browser.openIncognito()
  if (task === 'newWindow') return browser.openNewWindow()
  browser.focusWindow()
  browser.runCommand('newTab')
}

function installJumpList(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return
  app.setUserTasks(
    LAUNCH_TASKS.map(([arguments_, , title, description]) => ({
      program: process.execPath,
      arguments: arguments_,
      iconPath: process.execPath,
      iconIndex: 0,
      title,
      description
    }))
  )
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let browser: Browser | undefined
  const pendingUrls = [urlArg(process.argv, process.cwd())].filter((u) => u !== undefined)
  let pendingTask: LaunchTask | undefined = taskArg(process.argv)
  const openUrl = (url: string): void => {
    if (browser) browser.openExternalUrl(url)
    else pendingUrls.push(url)
  }

  app.on('second-instance', (_e, argv, cwd) => {
    const url = urlArg(argv, cwd)
    const task = taskArg(argv)
    if (url) openUrl(url)
    else if (!browser) pendingTask = task ?? pendingTask
    else if (task) runTask(browser, task)
    else browser.focusWindow()
  })

  app.on('open-url', (e, url) => {
    e.preventDefault()
    openUrl(url)
  })

  app.on('open-file', (e, path) => {
    e.preventDefault()
    openUrl(pathToFileURL(path).href)
  })

  app.whenReady().then(async () => {
    Profiles.purgeDeleted()
    serveUi()
    Extensions.prepareUiSession()
    const b = new Browser()
    await b.restoreSessions()
    browser = b
    if (process.env.YARC_TEST) Object.assign(globalThis, { arcBrowser: browser })
    installAppMenu(browser)
    installDockMenu(browser)
    browser.start()
    setImmediate(installJumpList)
    if (pendingUrls.length) for (const url of pendingUrls.splice(0)) browser.openExternalUrl(url)
    else if (pendingTask) runTask(browser, pendingTask)
    pendingTask = undefined

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) browser?.openWindow()
      else browser?.focusWindow()
    })
  })

  app.on('before-quit', () => browser?.shutdown())
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
