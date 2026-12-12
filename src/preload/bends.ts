import { ipcRenderer, webFrame } from 'electron'
import type { ZapAnchors } from '../shared/bends'
import { PAGE_IPC } from '../shared/ipc'

interface FrameBends {
  css: string
  scripts: { id: string; world: number; code: string; runAt: 'start' | 'ready' | 'idle'; source: string }[]
}

let insertedStyle: string | undefined
const waiting = new Map<string, () => void>()

function restyle(css: string): void {
  const next = css ? webFrame.insertCSS(css, { cssOrigin: 'user' }) : undefined
  if (insertedStyle) webFrame.removeInsertedCSS(insertedStyle)
  insertedStyle = next
}

function run(script: FrameBends['scripts'][number]): void {
  const started = performance.now()
  const report = (ok: boolean, error?: unknown) => ipcRenderer.send(PAGE_IPC.bendRan, { id: script.id, ok, ms: performance.now() - started, error: error === undefined ? undefined : String(error) })
  webFrame.setIsolatedWorldInfo(script.world, { name: `Bend ${script.id}` })
  webFrame.executeJavaScriptInIsolatedWorld(script.world, [{ code: script.code, url: script.source }]).then(() => report(true), (error) => report(false, error))
}

function schedule(script: FrameBends['scripts'][number]): void {
  let calledOff = false
  const start = () => {
    waiting.delete(script.id)
    if (!calledOff) run(script)
  }
  const whenIdle = () => (window.requestIdleCallback ?? setTimeout)(start)
  waiting.set(script.id, () => (calledOff = true))
  if (script.runAt === 'start') start()
  else if (script.runAt === 'ready') document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', start, { once: true }) : start()
  else document.readyState === 'complete' ? whenIdle() : window.addEventListener('load', whenIdle, { once: true })
}

function callOffAllBut(served: FrameBends['scripts']): void {
  for (const [id, callOff] of waiting) if (!served.some((script) => script.id === id)) callOff()
}

const ask = (): Promise<FrameBends | null> => ipcRenderer.invoke(PAGE_IPC.bends, location.href)

function take(bends: FrameBends | null, firstAnswer: boolean): void {
  restyle(bends?.css ?? '')
  if (firstAnswer) for (const script of bends?.scripts ?? []) schedule(script)
  else callOffAllBut(bends?.scripts ?? [])
}

function anchored(anchors: ZapAnchors | null): { x: number; y: number } | null {
  if (!anchors || (!anchors.role && !anchors.tag)) return null
  const wanted = anchors.text?.trim().toLowerCase()
  const candidates = document.querySelectorAll(anchors.role ? `[role="${CSS.escape(anchors.role)}"]` : CSS.escape(anchors.tag ?? ''))
  for (const element of candidates) {
    if (wanted && !(element.textContent ?? '').trim().toLowerCase().startsWith(wanted)) continue
    const box = element.getBoundingClientRect()
    if (box.width > 0 && box.height > 0) return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  }
  return null
}

function countOf(selector: unknown): number {
  try {
    return document.querySelectorAll(String(selector)).length
  } catch {
    return 0
  }
}

function probe(asked: { selectors?: unknown; anchors?: unknown }): { counts: number[]; found: ({ x: number; y: number } | null)[] } {
  const selectors = Array.isArray(asked?.selectors) ? asked.selectors : []
  const anchors = Array.isArray(asked?.anchors) ? asked.anchors : []
  const counts = selectors.map(countOf)
  return { counts, found: counts.map((count, index) => (count ? null : anchored(anchors[index] ?? null))) }
}

function installPromptBridge(bridgeKey: string): void {
  const keyLiteral = JSON.stringify(bridgeKey)
  const code = `(() => {
    const fn = window[${keyLiteral}];
    try { delete window[${keyLiteral}]; } catch {}
    if (typeof fn === 'function') {
      window.prompt = function prompt(message = '', defaultValue = '') {
        return fn(message, defaultValue);
      };
    }
  })()`
  void webFrame.executeJavaScriptInIsolatedWorld(0, [{ code }]).catch(() => {})
}

const promptGlobals = globalThis as Record<string, unknown>
if (typeof promptGlobals.__yarcPromptBridgeKey === 'string') {
  installPromptBridge(promptGlobals.__yarcPromptBridgeKey)
  delete promptGlobals.__yarcPromptBridgeKey
} else {
  promptGlobals.__yarcInstallPrompt = installPromptBridge
}

// Electron runs a preload in a page's top frame only (frames would need nodeIntegrationInSubFrames); main refuses any other frame too.
if (window === window.top && (location.protocol === 'https:' || location.protocol === 'http:')) {
  take(ipcRenderer.sendSync(PAGE_IPC.bends, location.href), true)
  ipcRenderer.on(PAGE_IPC.bendsChanged, () => void ask().then((bends) => take(bends, false)))
  ipcRenderer.on(PAGE_IPC.bendsProbe, (_event, request, asked) => ipcRenderer.send(PAGE_IPC.bendsProbed, request, probe(asked)))
}
