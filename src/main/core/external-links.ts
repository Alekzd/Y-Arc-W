import { BrowserWindow, dialog, shell, type Session, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { externalLinkInfo } from './external-link-info'
import type { ExternalPromptView } from './external-prompt-view'

const alwaysAllowed = new WeakMap<Session, Set<string>>()
const promptHosts = new WeakMap<BrowserWindow, ExternalPromptView>()
/** A page can't stack dialogs by launching links in a loop or spawning popups. */
const askingTabs = new Set<number>()
const askingWindows = new Set<number>()
const cancelledAt = new Map<string, number>()
const cancelledScopeAt = new Map<string, number>()
const lastPromptAt = new Map<number, number>()
const CANCEL_QUIET_MS = 30_000
const PROMPT_COOLDOWN_MS = 1500

export function registerExternalPromptHost(win: BrowserWindow, view: ExternalPromptView): void {
  promptHosts.set(win, view)
}

export function unregisterExternalPromptHost(win: BrowserWindow): void {
  promptHosts.delete(win)
}

async function askExternalLink(win: BrowserWindow | null, info: ReturnType<typeof externalLinkInfo>, userActivated: boolean) {
  const host = win && promptHosts.get(win)
  if (host) {
    const { app, scheme, site, displayUrl, allowRemember } = info
    return host.ask({ app, scheme, site, displayUrl, allowRemember, userActivated })
  }
  const callerLabel = info.site || 'An unknown or sandboxed page'
  const preview = info.displayUrl.length > 160 ? `${info.displayUrl.slice(0, 160)}...` : info.displayUrl
  const options = {
    type: 'question' as const,
    title: 'YARC',
    // Plain buttons; Windows would otherwise draw custom labels as big "command links".
    noLink: true,
    buttons: [`Open ${info.app}`, 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `Open ${info.app}?`,
    detail: `${callerLabel} wants to open this link in another app:\n${preview}`,
    checkboxLabel: info.allowRemember && info.site ? `Always allow ${info.site} to open ${info.scheme}: links` : undefined
  }
  const { response, checkboxChecked } = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  return { open: response === 0, remember: checkboxChecked }
}

export interface OpenedForEditing {
  shownInFolder: boolean
  problem: string
}

// On Windows a .js file's default action is Windows Script Host, which runs it with the user's whole account.
export function openForEditing(file: string): Promise<OpenedForEditing> {
  if (!/\.js$/i.test(file)) return shell.openPath(file).then((problem) => ({ shownInFolder: false, problem }))
  if (process.platform !== 'darwin') {
    shell.showItemInFolder(file)
    return Promise.resolve({ shownInFolder: true, problem: '' })
  }
  return new Promise((resolve) => execFile('open', ['-t', file], (failed) => resolve({ shownInFolder: false, problem: failed?.message ?? '' })))
}

export async function openExternalLink(from: WebContents, url: string, userActivated = false, initiatorUrl?: string): Promise<void> {
  const sourceUrl = initiatorUrl || (from.isDestroyed() ? '' : from.getURL())
  const info = externalLinkInfo(url, sourceUrl)
  if (info.blocked) return console.warn('[external] refused', info.scheme || 'invalid')
  if (from.isDestroyed()) return
  const session = from.session
  const key = `${info.origin}|${info.scheme}`
  const scopeKey = info.origin || `wc:${from.id}`
  const now = Date.now()

  // Always-allow only skips the confirmation prompt when backed by a real user gesture, preventing silent drive-by launches.
  const canAutoOpen = userActivated && info.allowRemember && Boolean(alwaysAllowed.get(session)?.has(key))
  if (!canAutoOpen) {
    const win = BrowserWindow.fromWebContents(from) ?? BrowserWindow.getFocusedWindow()
    const winId = win?.id
    if (askingTabs.has(from.id) || (winId !== undefined && askingWindows.has(winId))) return
    if (!userActivated) {
      if (now - (cancelledAt.get(key) ?? 0) < CANCEL_QUIET_MS) return
      if (now - (cancelledScopeAt.get(scopeKey) ?? 0) < CANCEL_QUIET_MS) return
      if (now - (lastPromptAt.get(from.id) ?? 0) < PROMPT_COOLDOWN_MS) return
    }
    const id = from.id
    askingTabs.add(id)
    if (winId !== undefined) askingWindows.add(winId)
    lastPromptAt.set(id, Date.now())
    let answer: Awaited<ReturnType<typeof askExternalLink>>
    try {
      answer = await askExternalLink(win, info, userActivated)
    } finally {
      askingTabs.delete(id)
      if (winId !== undefined) askingWindows.delete(winId)
    }
    if (!answer.open) {
      const cancelledNow = Date.now()
      cancelledAt.set(key, cancelledNow)
      cancelledScopeAt.set(scopeKey, cancelledNow)
      return
    }
    if (answer.remember && info.allowRemember && info.origin) {
      let allowed = alwaysAllowed.get(session)
      if (!allowed) {
        allowed = new Set<string>()
        alwaysAllowed.set(session, allowed)
      }
      allowed.add(key)
    }
  }
  // Percent-encode raw ASCII spaces only when present so handlers on Windows never split arguments on whitespace.
  const launchUrl = url.includes(' ') ? url.replace(/ /g, '%20') : url
  await shell.openExternal(launchUrl).catch((err: unknown) => console.warn('[external] no app for', info.scheme, err))
}
