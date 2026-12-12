import type { IpcMainEvent, IpcMainInvokeEvent, Session, WebContents, WebFrameMain } from 'electron'
import { join } from 'node:path'
import type { RunAt, ZapAnchors } from '../../shared/bends'
import { PAGE_IPC } from '../../shared/ipc'
import { handlePage, onPage } from './page-ipc'
import { emulateColorScheme } from './page-devtools'

const PRELOAD = join(__dirname, '../preload/bends.js')
// Electron uses world 999 and YARC's own page scripts 1099, 1847 and 1848.
const WORLDS = { first: 3000, count: 1000 }
const SOURCE = 'yarc-bend:'
const PROBE_TIMEOUT_MS = 1500
const EXTENSION_STORES = /(^|\.)chromewebstore\.google\.com$|^chrome\.google\.com$|^microsoftedge\.microsoft\.com$/

export interface BendScriptRun {
  id: string
  code: string
  runAt: RunAt
}

export interface PageBends {
  css: string
  scripts: BendScriptRun[]
  zoom?: number
  scheme?: 'light' | 'dark'
}

export interface BendAsk {
  page: WebContents
  url: string
  newPage: boolean
}

export interface ScriptReport {
  id: string
  ok: boolean
  ms: number
  error?: string
}

export interface ConsoleLine {
  level: 'log' | 'warning' | 'error'
  text: string
}

export interface BendHost {
  bendsFor(ask: BendAsk): { bends?: PageBends; watchPaths: boolean }
  scriptRan(page: WebContents, report: ScriptReport): void
  scriptSaid(page: WebContents, bendId: string, line: ConsoleLine): void
}

export interface ZapProbe {
  selectors: string[]
  anchors: (ZapAnchors | null)[]
}

export interface ZapProbed {
  counts: number[]
  found: ({ x: number; y: number } | null)[]
}

let host: BendHost | undefined
const worlds = new Map<string, number>()
const freedWorlds: number[] = []
let worldsMade = 0
const served = new WeakMap<WebContents, Set<string>>()
const watched = new WeakSet<WebContents>()
const listening = new WeakSet<WebContents>()
const zoomedHosts = new WeakMap<Session, Set<string>>()
let fallbackZoom: ((page: WebContents, url: string) => number | undefined) | undefined

export function setFallbackZoom(lookup: (page: WebContents, url: string) => number | undefined): void {
  fallbackZoom = lookup
}

export function hasBendZoom(page: WebContents, url: string): boolean {
  const site = URL.parse(url)?.host ?? ''
  return !!site && !!zoomedHosts.get(page.session)?.has(site)
}
const probes = new Map<number, { frame: WebFrameMain; done: (probed: ZapProbed | undefined) => void }>()
let lastProbe = 0

export function bendable(url: string): boolean {
  const address = URL.parse(url)
  return !!address && (address.protocol === 'https:' || address.protocol === 'http:') && !EXTENSION_STORES.test(address.hostname)
}

const withoutFragment = (url: string): string => url.split('#')[0]

// No two Bends ever share a world, so a script doesn't run while every world has an owner.
function worldOf(bendId: string): number | undefined {
  const owned = worlds.get(bendId)
  if (owned !== undefined) return owned
  const world = freedWorlds.pop() ?? (worldsMade < WORLDS.count ? WORLDS.first + worldsMade++ : undefined)
  if (world !== undefined) worlds.set(bendId, world)
  return world
}

// A script only starts in a new document, where the world it is handed is new too.
export function releaseWorld(bendId: string): void {
  const world = worlds.get(bendId)
  if (world === undefined) return
  worlds.delete(bendId)
  freedWorlds.push(world)
}

export const scriptSource = (bendId: string): string => `${SOURCE}${bendId}/script.js`

function setZoom(page: WebContents, url: string, percent: number | undefined): void {
  const site = URL.parse(url)?.host ?? ''
  const zoomed = zoomedHosts.get(page.session) ?? new Set<string>()
  zoomedHosts.set(page.session, zoomed)
  if (percent) {
    zoomed.add(site)
    if (Math.abs(page.getZoomFactor() - percent / 100) > 0.001) page.setZoomFactor(percent / 100)
  } else if (zoomed.delete(site)) {
    const saved = fallbackZoom?.(page, url)
    page.setZoomFactor(saved ?? 1)
  }
}

function listenToScripts(page: WebContents): void {
  if (listening.has(page)) return
  listening.add(page)
  page.on('console-message', (details) => {
    if (!details.sourceId.startsWith(SOURCE)) return
    const bendId = details.sourceId.slice(SOURCE.length).split('/')[0]
    const level = details.level === 'error' ? 'error' : details.level === 'warning' ? 'warning' : 'log'
    if (served.get(page)?.has(bendId)) host?.scriptSaid(page, bendId, { level, text: details.message.slice(0, 2000) })
  })
}

function watchPaths(page: WebContents): void {
  if (watched.has(page)) return
  watched.add(page)
  page.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) refreshBends(page)
  })
}

// No preload of YARC's runs in a frame inside a page, so nothing honest asks from there.
function answer(event: IpcMainEvent | IpcMainInvokeEvent, claimed: unknown, firstOfPage: boolean): { css: string; scripts: (BendScriptRun & { world: number; source: string })[] } | null {
  const frame = event.senderFrame
  const page = event.sender
  if (!host || !frame || frame !== page.mainFrame || typeof claimed !== 'string' || withoutFragment(frame.url) !== withoutFragment(claimed)) return null
  const url = frame.url
  if (!bendable(url)) {
    emulateColorScheme(page, undefined)
    return null
  }
  const { bends, watchPaths: partOfSite } = host.bendsFor({ page, url, newPage: firstOfPage })
  if (partOfSite) watchPaths(page)
  setZoom(page, url, bends?.zoom)
  emulateColorScheme(page, bends?.scheme)
  served.set(page, new Set(bends?.scripts.map((script) => script.id)))
  if (!bends) return null
  if (bends.scripts.length) listenToScripts(page)
  const scripts = bends.scripts.flatMap((script) => {
    const world = worldOf(script.id)
    return world === undefined ? [] : [{ ...script, world, source: scriptSource(script.id) }]
  })
  return { css: bends.css, scripts }
}

function isReport(report: unknown): report is ScriptReport {
  const given = report as Partial<ScriptReport> | null
  return typeof given?.id === 'string' && typeof given.ok === 'boolean' && Number.isFinite(given.ms)
}

function isProbed(probed: unknown): probed is ZapProbed {
  const given = probed as Partial<ZapProbed> | null
  return Array.isArray(given?.counts) && Array.isArray(given.found)
}

export function serveBends(bendHost: BendHost): void {
  if (host) return
  host = bendHost
  onPage(PAGE_IPC.bends, (event, claimed) => {
    event.returnValue = answer(event, claimed, true)
  })
  handlePage(PAGE_IPC.bends, (event, claimed) => answer(event, claimed, false))
  onPage(PAGE_IPC.bendRan, (event, report) => {
    if (!event.senderFrame || !isReport(report) || !served.get(event.sender)?.has(report.id)) return
    const error = typeof report.error === 'string' ? report.error.slice(0, 500) : undefined
    bendHost.scriptRan(event.sender, { id: report.id, ok: report.ok, ms: Math.max(0, Math.round(Number(report.ms))), error })
  })
  onPage(PAGE_IPC.bendsProbed, (event, request, probed) => {
    const probe = probes.get(Number(request))
    if (!probe || probe.frame !== event.senderFrame) return
    probes.delete(Number(request))
    if (!isProbed(probed)) return probe.done(undefined)
    const point = (place: unknown) => {
      const at = place as { x?: unknown; y?: unknown } | null
      return at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: Number(at.x), y: Number(at.y) } : null
    }
    probe.done({ counts: probed.counts.map((count) => Math.max(0, Math.floor(Number(count)) || 0)), found: probed.found.map(point) })
  })
}

export function bendPages(session: Session): void {
  session.registerPreloadScript({ type: 'frame', filePath: PRELOAD })
}

export function refreshBends(page: WebContents): void {
  if (page.isDestroyed()) return
  try {
    page.mainFrame.send(PAGE_IPC.bendsChanged)
  } catch {}
}

export function probeZaps(page: WebContents, probe: ZapProbe): Promise<ZapProbed | undefined> {
  if (page.isDestroyed() || !bendable(page.mainFrame.url)) return Promise.resolve(undefined)
  const request = ++lastProbe
  const frame = page.mainFrame
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      probes.delete(request)
      resolve(undefined)
    }, PROBE_TIMEOUT_MS)
    probes.set(request, {
      frame,
      done: (probed) => {
        clearTimeout(timeout)
        resolve(probed)
      }
    })
    try {
      frame.send(PAGE_IPC.bendsProbe, request, probe)
    } catch {
      probes.get(request)?.done(undefined)
      probes.delete(request)
    }
  })
}
