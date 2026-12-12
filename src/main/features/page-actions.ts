import { app, clipboard, dialog, type BrowserWindow, type WebContents } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Action } from '../../shared/actions'
import { withoutTracking } from '../../shared/url'
import { stepZoomFactor, zoomFactorToPercent } from '../../shared/zoom'

export type PageAction = Extract<Action, { type: 'back' | 'forward' | 'reload' | 'stop' | 'zoom' | 'copyUrl' | 'devtools' | 'find' }>

export function runPageAction(wc: WebContents, a: PageAction): string | undefined {
  switch (a.type) {
    case 'back':
      return void (wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack())
    case 'forward':
      return void (wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward())
    case 'reload':
      return void (a.hard ? wc.reloadIgnoringCache() : wc.reload())
    case 'stop':
      return void wc.stop()
    case 'zoom': {
      const next = stepZoomFactor(wc.getZoomFactor(), a.delta)
      wc.setZoomFactor(next)
      return `${zoomFactorToPercent(next)}%`
    }
    case 'copyUrl': {
      const url = withoutTracking(wc.getURL())
      clipboard.writeText(a.markdown ? `[${wc.getTitle()}](${url})` : url)
      return a.markdown ? 'Copied URL as Markdown' : 'Copied URL'
    }
    case 'devtools':
      return void (wc.isDevToolsOpened() ? wc.closeDevTools() : wc.openDevTools({ mode: 'detach' }))
    case 'find':
      if (!a.query) return void wc.stopFindInPage('clearSelection')
      if (a.reset) wc.stopFindInPage('clearSelection')
      return void wc.findInPage(a.query, { forward: a.forward ?? true, findNext: a.findNext ?? false, matchCase: !!a.matchCase })
  }
}

export async function savePageAs(wc: WebContents, win: BrowserWindow, onError?: (msg: string) => void): Promise<void> {
  if (wc.isDestroyed()) return
  const rawTitle = (wc.getTitle() || 'page').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'page'
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: join(app.getPath('downloads'), `${rawTitle}.html`),
    filters: [
      { name: 'Webpage, Complete', extensions: ['html'] },
      { name: 'Webpage, HTML Only', extensions: ['htm'] }
    ]
  })
  if (canceled || !filePath) return
  if (wc.isDestroyed()) {
    onError?.('Could not save page')
    return
  }
  const type: 'HTMLComplete' | 'HTMLOnly' = filePath.toLowerCase().endsWith('.htm') ? 'HTMLOnly' : 'HTMLComplete'
  try {
    await wc.savePage(filePath, type)
  } catch {
    onError?.('Could not save page')
  }
}

export async function openLocalFile(win: BrowserWindow): Promise<string[]> {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections']
  })
  if (canceled || !filePaths.length) return []
  return filePaths.map((p) => pathToFileURL(p).href)
}
