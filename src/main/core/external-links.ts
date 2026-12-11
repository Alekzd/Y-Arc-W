import { BrowserWindow, dialog, shell, type Session, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { externalLinkInfo } from './external-link-info'

const alwaysAllowed = new WeakMap<Session, Set<string>>()
/** A page can't stack dialogs by launching links in a loop. */
const asking = new Set<number>()
const cancelledAt = new Map<string, number>()
const CANCEL_QUIET_MS = 30_000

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
  if (info.blocked) return console.warn('[external] refused', info.scheme)
  if (from.isDestroyed()) return
  const session = from.session
  const key = `${info.origin}|${info.scheme}`
  if (!alwaysAllowed.get(session)?.has(key)) {
    if (asking.has(from.id)) return
    if (!userActivated && Date.now() - (cancelledAt.get(key) ?? 0) < CANCEL_QUIET_MS) return
    const win = BrowserWindow.fromWebContents(from) ?? BrowserWindow.getFocusedWindow()
    const options = {
      type: 'question' as const,
      title: 'YARC',
      // Plain buttons; Windows would otherwise draw custom labels as big "command links".
      noLink: true,
      buttons: [`Open ${info.app}`, 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: `Open ${info.app}?`,
      detail: `${info.site || 'This page'} wants to open this link in another app:\n${url.length > 160 ? `${url.slice(0, 160)}…` : url}`,
      checkboxLabel: info.site ? `Always allow ${info.site} to open ${info.scheme}: links` : undefined
    }
    const id = from.id
    asking.add(id)
    let answer: Electron.MessageBoxReturnValue
    try {
      answer = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
    } finally {
      asking.delete(id)
    }
    const { response, checkboxChecked } = answer
    if (response !== 0) {
      cancelledAt.set(key, Date.now())
      return
    }
    if (checkboxChecked && info.origin) {
      let allowed = alwaysAllowed.get(session)
      if (!allowed) {
        allowed = new Set<string>()
        alwaysAllowed.set(session, allowed)
      }
      allowed.add(key)
    }
  }
  await shell.openExternal(url).catch((err: unknown) => console.warn('[external] no app for', info.scheme, err))
}
