// The only place a view gets the ui.js preload: it loads one of YARC's own pages and can't leave it.
import { BrowserWindow, WebContentsView, type BrowserWindowConstructorOptions, type WebContents } from 'electron'
import { join } from 'node:path'
import { guardUi, uiOrigin, uiPageUrl } from './ui-origin'

export type RendererPage = 'index' | 'overlay' | 'little' | 'prompt' | 'float' | 'canvas' | 'work' | 'agent-bar' | 'downloads' | 'download-toast' | 'external-prompt'

function uiWebPreferences() {
  return {
    preload: join(__dirname, '../preload/ui.js'),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    additionalArguments: [`--yarc-ui-origin=${uiOrigin()}`]
  }
}

function lockZoom(wc: WebContents): void {
  wc.setZoomMode('disabled')
  void wc.setVisualZoomLevelLimits(1, 1).catch(() => {})
}

function load(wc: WebContents, page: RendererPage, query?: Record<string, string>): void {
  guardUi(wc)
  lockZoom(wc)
  wc.on('dom-ready', () => lockZoom(wc))
  void wc.loadURL(uiPageUrl(page, query))
}

export function uiView(page: RendererPage, query?: Record<string, string>): WebContentsView {
  const view = new WebContentsView({ webPreferences: uiWebPreferences() })
  load(view.webContents, page, query)
  return view
}

export function uiWindow(page: RendererPage, options: Omit<BrowserWindowConstructorOptions, 'webPreferences'>): BrowserWindow {
  const win = new BrowserWindow({ ...options, webPreferences: uiWebPreferences() })
  load(win.webContents, page)
  return win
}
