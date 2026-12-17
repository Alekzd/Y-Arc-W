// MV3 chrome.userScripts runtime for one profile's extensions.
// Electron does not expose Chromium's native userScripts API (gated behind Chrome's extensions UI pref),
// so this module implements registration, persistence, isolated-world serving, and runtime messaging
// over IPC with src/preload/extension-user-scripts.ts.
import { webContents, type Extension, type ServiceWorkerMain, type Session, type WebContents } from 'electron'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { PAGE_IPC } from '../../shared/ipc'
import { originOf } from '../../shared/url'
import { writeFileAtomic } from '../core/atomic-file'
import { handlePage, onPage } from '../core/page-ipc'
import { extensionRequestsUserScripts, type ExtensionGrants } from './extension-grants'
import { matchesPattern, matchesUserScriptUrl, worldIdForExtension } from './user-scripts-match'

const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_SCRIPTS_PER_EXT = 200
const MSG_TIMEOUT_MS = 30_000
const DENIED_ERROR = "The 'userScripts' API is only available for users with the 'Allow User Scripts' toggle enabled."

export type RunAt = 'document_start' | 'document_end' | 'document_idle'
export type ExecutionWorld = 'MAIN' | 'USER_SCRIPT'

export interface ScriptSource {
  code?: string
  file?: string
}

export interface RegisteredUserScript {
  id: string
  matches: string[]
  excludeMatches?: string[]
  includeGlobs?: string[]
  excludeGlobs?: string[]
  js: ScriptSource[]
  allFrames?: boolean
  runAt?: RunAt
  world?: ExecutionWorld
  worldId?: string
}

export interface WorldProperties {
  worldId?: string
  csp?: string
  messaging?: boolean
}

export interface FrameUserScriptPayload {
  extId: string
  scriptId: string
  world: ExecutionWorld
  worldNum: number
  runAt: RunAt
  securityOrigin: string
  csp: string
  messaging: boolean
  sources: { code: string; url: string }[]
}

interface SavedExtensionUserScripts {
  scripts: RegisteredUserScript[]
  worlds: Record<string, WorldProperties>
}

interface ActivePort {
  portId: string
  extId: string
  tabWc: WebContents
  worker?: ServiceWorkerMain
}

interface PendingMessage {
  resolve: (value: { value?: unknown; error?: string }) => void
  timer: ReturnType<typeof setTimeout>
}

const bySession = new WeakMap<Session, UserScripts>()
let ipcListening = false

export function userScriptsFor(session: Session): UserScripts | undefined {
  return bySession.get(session)
}

function extensionIdOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  const m = /^chrome-extension:\/\/([a-p]{32})(?:\/|$)/i.exec(url)
  return m?.[1]?.toLowerCase()
}

function sanitizeRunAt(val: unknown): RunAt {
  if (val === 'document_start' || val === 'document_end' || val === 'document_idle') return val
  return 'document_idle'
}

function sanitizeWorld(val: unknown): ExecutionWorld {
  return val === 'MAIN' ? 'MAIN' : 'USER_SCRIPT'
}

function sanitizeStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined
  return val.filter((x): x is string => typeof x === 'string' && x.length > 0)
}

function sanitizeSources(val: unknown): ScriptSource[] | undefined {
  if (!Array.isArray(val) || val.length === 0) return undefined
  const out: ScriptSource[] = []
  for (const item of val) {
    if (!item || typeof item !== 'object') return undefined
    const s = item as Record<string, unknown>
    if (typeof s.code === 'string') out.push({ code: s.code })
    else if (typeof s.file === 'string' && s.file.trim()) out.push({ file: s.file.trim() })
    else return undefined
  }
  return out
}

function sanitizeScript(raw: unknown): RegisteredUserScript {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid user script definition')
  const o = raw as Record<string, unknown>
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  if (!id || id.startsWith('_')) throw new Error('User script id must be a non-empty string not starting with "_"')
  const matches = sanitizeStringArray(o.matches)
  if (!matches || matches.length === 0) throw new Error(`User script "${id}" must specify at least one match pattern`)
  const js = sanitizeSources(o.js)
  if (!js) throw new Error(`User script "${id}" must specify at least one js source`)
  const out: RegisteredUserScript = {
    id,
    matches,
    js,
    allFrames: Boolean(o.allFrames),
    runAt: sanitizeRunAt(o.runAt),
    world: sanitizeWorld(o.world)
  }
  const excludeMatches = sanitizeStringArray(o.excludeMatches)
  if (excludeMatches?.length) out.excludeMatches = excludeMatches
  const includeGlobs = sanitizeStringArray(o.includeGlobs)
  if (includeGlobs?.length) out.includeGlobs = includeGlobs
  const excludeGlobs = sanitizeStringArray(o.excludeGlobs)
  if (excludeGlobs?.length) out.excludeGlobs = excludeGlobs
  if (typeof o.worldId === 'string' && o.worldId.length > 0 && !o.worldId.startsWith('_')) out.worldId = o.worldId
  return out
}

function resolveExtensionFile(ext: Extension, relFile: string): string | undefined {
  const cleaned = relFile.replace(/^\/+/, '')
  const root = resolve(ext.path)
  const full = resolve(root, cleaned)
  if (!full.startsWith(root + sep)) return undefined
  return full
}

export class UserScripts {
  private readonly session: Session
  private readonly dir: string
  private readonly grants: ExtensionGrants
  private readonly isActiveTab: (wc: WebContents) => boolean
  private readonly data = new Map<string, SavedExtensionUserScripts>()
  private readonly loading = new Map<string, Promise<void>>()
  private readonly fileCache = new Map<string, string>()
  private readonly workers = new WeakSet<ServiceWorkerMain>()
  private readonly activeWorkers = new Map<string, ServiceWorkerMain>()
  private readonly ports = new Map<string, ActivePort>()
  private readonly pendingMsgs = new Map<string, PendingMessage>()
  private readonly watchedTabs = new WeakSet<WebContents>()
  private msgSeq = 0

  constructor(
    session: Session,
    dir: string,
    grants: ExtensionGrants,
    isActiveTab: (wc: WebContents) => boolean
  ) {
    this.session = session
    this.dir = dir
    this.grants = grants
    this.isActiveTab = isActiveTab
    bySession.set(session, this)
    listenOnIpc()
    session.extensions.on('extension-loaded', (_e, ext) => void this.loadExtension(ext))
    session.extensions.on('extension-unloaded', (_e, ext) => this.unloadExtension(ext.id))
    session.serviceWorkers.on('running-status-changed', ({ runningStatus, versionId }) => {
      if (runningStatus !== 'starting' && runningStatus !== 'running') return
      const worker = session.serviceWorkers.getWorkerFromVersionID(versionId)
      if (worker) this.wireWorker(worker)
    })
  }

  private wireWorker(worker: ServiceWorkerMain): void {
    const id = extensionIdOf(worker.scope)
    if (!id) return
    this.activeWorkers.set(id, worker)
    if (this.workers.has(worker)) return
    this.workers.add(worker)
    worker.ipc.handle(PAGE_IPC.userScripts, (_e, method: string, arg: unknown) => this.call(id, method, arg))
    worker.ipc.on(PAGE_IPC.userScriptsPort, (_e, msg: unknown) => this.handleWorkerPortMessage(id, msg))
    const ext = this.extensionById(id)
    if (ext && extensionRequestsUserScripts(ext) && !worker.isDestroyed()) {
      try {
        worker.send(PAGE_IPC.userScriptsEvent, { type: 'allowed', allowed: this.grants.isUserScriptsAllowed(ext) })
      } catch {}
    }
  }

  private extensionById(extId: string): Extension | undefined {
    return this.session.extensions.getExtension(extId) ?? undefined
  }

  private loadExtension(ext: Extension): Promise<void> {
    if (!extensionRequestsUserScripts(ext)) return Promise.resolve()
    const existing = this.loading.get(ext.id)
    if (existing) return existing
    const p = (async () => {
      try {
        const raw = await readFile(join(this.dir, `${ext.id}.json`), 'utf8')
        const parsed = JSON.parse(raw) as Partial<SavedExtensionUserScripts>
        const scripts = Array.isArray(parsed.scripts) ? parsed.scripts.map((s) => sanitizeScript(s)) : []
        const worlds = parsed.worlds && typeof parsed.worlds === 'object' ? parsed.worlds : {}
        if (!this.data.has(ext.id)) this.data.set(ext.id, { scripts, worlds })
      } catch {
        if (!this.data.has(ext.id)) this.data.set(ext.id, { scripts: [], worlds: {} })
      } finally {
        this.loading.delete(ext.id)
      }
    })()
    this.loading.set(ext.id, p)
    return p
  }

  private unloadExtension(extId: string): void {
    this.loading.delete(extId)
    this.data.delete(extId)
    this.activeWorkers.delete(extId)
    for (const key of [...this.fileCache.keys()]) {
      if (key.startsWith(`${extId}:`)) this.fileCache.delete(key)
    }
    this.disconnectPortsForExtension(extId)
  }

  async forget(extId: string): Promise<void> {
    this.unloadExtension(extId)
    await rm(join(this.dir, `${extId}.json`), { force: true }).catch(() => {})
  }

  setAllowed(extId: string, allowed: boolean): void {
    this.grants.setUserScriptsAllowed(extId, allowed)
    if (!allowed) this.disconnectPortsForExtension(extId)
    const worker = this.activeWorkers.get(extId)
    if (worker && !worker.isDestroyed()) {
      try {
        worker.send(PAGE_IPC.userScriptsEvent, { type: 'allowed', allowed })
      } catch {}
    }
    const extOrigin = `chrome-extension://${extId}`
    for (const wc of webContents.getAllWebContents()) {
      if (wc.isDestroyed() || wc.session !== this.session) continue
      if (originOf(wc.getURL()) === extOrigin) {
        try {
          wc.send(PAGE_IPC.userScriptsEvent, { type: 'allowed', allowed })
        } catch {}
      }
    }
  }

  isAllowedSync(extId: string): boolean {
    const ext = this.extensionById(extId)
    return !!ext && this.grants.isUserScriptsAllowed(ext)
  }

  private entry(extId: string): SavedExtensionUserScripts {
    let e = this.data.get(extId)
    if (!e) {
      e = { scripts: [], worlds: {} }
      this.data.set(extId, e)
    }
    return e
  }

  private async save(extId: string): Promise<void> {
    const state = this.entry(extId)
    try {
      await mkdir(this.dir, { recursive: true })
      writeFileAtomic(join(this.dir, `${extId}.json`), JSON.stringify(state))
    } catch (err) {
      console.warn('[user-scripts] could not save', extId, err)
    }
  }

  async call(extId: string, method: string, arg: unknown): Promise<{ value?: unknown; error?: string }> {
    const ext = this.extensionById(extId)
    if (!ext || !extensionRequestsUserScripts(ext)) {
      return { error: 'userScripts permission is required in manifest.json' }
    }
    const inflight = this.loading.get(extId)
    if (inflight) await inflight
    if (method === 'isAllowed') return { value: this.grants.isUserScriptsAllowed(ext) }
    if (!this.grants.isUserScriptsAllowed(ext)) return { error: DENIED_ERROR }
    try {
      const store = this.entry(extId)
      switch (method) {
        case 'getScripts': {
          const filter = arg as { ids?: unknown } | undefined
          const ids = sanitizeStringArray(filter?.ids)
          const list = ids ? store.scripts.filter((s) => ids.includes(s.id)) : store.scripts
          return { value: list.map((s) => ({ ...s })) }
        }
        case 'register': {
          if (!Array.isArray(arg)) throw new Error('scripts must be an array')
          const incoming = arg.map((s) => sanitizeScript(s))
          const existing = new Set(store.scripts.map((s) => s.id))
          for (const s of incoming) {
            if (existing.has(s.id)) throw new Error(`Duplicate script ID '${s.id}'`)
            existing.add(s.id)
          }
          if (store.scripts.length + incoming.length > MAX_SCRIPTS_PER_EXT) {
            throw new Error(`Exceeded maximum of ${MAX_SCRIPTS_PER_EXT} user scripts`)
          }
          store.scripts.push(...incoming)
          await this.save(extId)
          return { value: undefined }
        }
        case 'update': {
          if (!Array.isArray(arg)) throw new Error('scripts must be an array')
          for (const raw of arg) {
            if (!raw || typeof raw !== 'object') throw new Error('Invalid script update')
            const patch = raw as Record<string, unknown>
            const id = typeof patch.id === 'string' ? patch.id.trim() : ''
            const idx = store.scripts.findIndex((s) => s.id === id)
            if (idx === -1) throw new Error(`Nonexistent script ID '${id}'`)
            const prev = store.scripts[idx]
            const merged = sanitizeScript({ ...prev, ...patch, id })
            store.scripts[idx] = merged
          }
          await this.save(extId)
          return { value: undefined }
        }
        case 'unregister': {
          const filter = arg as { ids?: unknown } | undefined
          const ids = sanitizeStringArray(filter?.ids)
          if (!ids) {
            store.scripts = []
          } else {
            const set = new Set(ids)
            store.scripts = store.scripts.filter((s) => !set.has(s.id))
          }
          await this.save(extId)
          return { value: undefined }
        }
        case 'configureWorld': {
          const cfg = (arg && typeof arg === 'object' ? arg : {}) as Record<string, unknown>
          const worldId = typeof cfg.worldId === 'string' ? cfg.worldId : ''
          if (worldId.startsWith('_')) throw new Error('worldId cannot start with "_"')
          const next: WorldProperties = {
            ...(worldId ? { worldId } : {}),
            ...(typeof cfg.csp === 'string' ? { csp: cfg.csp } : {}),
            ...(typeof cfg.messaging === 'boolean' ? { messaging: cfg.messaging } : {})
          }
          store.worlds[worldId] = next
          await this.save(extId)
          return { value: undefined }
        }
        case 'getWorldConfigurations': {
          return { value: Object.values(store.worlds).map((w) => ({ ...w })) }
        }
        case 'resetWorldConfiguration': {
          const worldId = typeof arg === 'string' ? arg : ''
          delete store.worlds[worldId]
          await this.save(extId)
          return { value: undefined }
        }
        default:
          return { error: `Unknown userScripts method: ${method}` }
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }

  private hasHostAccess(ext: Extension, url: string): boolean {
    const manifestHosts = [
      ...(Array.isArray(ext.manifest.host_permissions) ? ext.manifest.host_permissions : []),
      ...(Array.isArray(ext.manifest.permissions) ? ext.manifest.permissions.filter((p: unknown) => typeof p === 'string' && (p === '<all_urls>' || p.includes('://'))) : [])
    ]
    const granted = this.grants.get(ext.id)?.origins ?? []
    return [...manifestHosts, ...granted].some((p) => typeof p === 'string' && matchesPattern(p, url))
  }

  private readScriptFile(ext: Extension, relFile: string): string | undefined {
    const key = `${ext.id}:${relFile}`
    const cached = this.fileCache.get(key)
    if (cached !== undefined) return cached
    const full = resolveExtensionFile(ext, relFile)
    if (!full) return undefined
    try {
      const text = readFileSync(full, 'utf8')
      if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) return undefined
      this.fileCache.set(key, text)
      return text
    } catch {
      return undefined
    }
  }

  scriptsForFrame(url: string, isTopFrame: boolean): FrameUserScriptPayload[] {
    if (!url.startsWith('http://') && !url.startsWith('https://')) return []
    const out: FrameUserScriptPayload[] = []
    for (const [extId, store] of this.data) {
      if (!store.scripts.length) continue
      const ext = this.extensionById(extId)
      if (!ext || !this.grants.isUserScriptsAllowed(ext)) continue
      if (!this.hasHostAccess(ext, url)) continue
      for (const script of store.scripts) {
        if (!isTopFrame && !script.allFrames) continue
        if (!matchesUserScriptUrl(script, url)) continue
        const sources: { code: string; url: string }[] = []
        for (let i = 0; i < script.js.length; i++) {
          const src = script.js[i]
          if (src.code !== undefined) {
            sources.push({ code: src.code, url: `${ext.url}user-script/${encodeURIComponent(script.id)}-${i}.js` })
          } else if (src.file) {
            const text = this.readScriptFile(ext, src.file)
            if (text !== undefined) {
              sources.push({ code: text, url: `${ext.url}${src.file.replace(/^\/+/, '')}` })
            }
          }
        }
        if (!sources.length) continue
        const worldKey = script.worldId ?? ''
        const worldCfg = store.worlds[worldKey] ?? store.worlds[''] ?? {}
        const world = script.world ?? 'USER_SCRIPT'
        out.push({
          extId,
          scriptId: script.id,
          world,
          worldNum: world === 'MAIN' ? 0 : worldIdForExtension(extId, worldKey),
          runAt: script.runAt ?? 'document_idle',
          securityOrigin: ext.url.replace(/\/$/, ''),
          csp: worldCfg.csp ?? "script-src 'self'; object-src 'self'",
          messaging: Boolean(worldCfg.messaging),
          sources
        })
      }
    }
    return out
  }

  private async ensureWorker(extId: string): Promise<ServiceWorkerMain | undefined> {
    const existing = this.activeWorkers.get(extId)
    if (existing && !existing.isDestroyed()) return existing
    const ext = this.extensionById(extId)
    if (!ext) return undefined
    try {
      const worker = await this.session.serviceWorkers.startWorkerForScope(ext.url)
      this.wireWorker(worker)
      return worker
    } catch {
      return undefined
    }
  }

  private senderInfo(extId: string, wc: WebContents, frameId: number): Record<string, unknown> {
    const url = wc.isDestroyed() ? '' : wc.getURL()
    return {
      id: extId,
      url,
      origin: originOf(url),
      frameId,
      tab: {
        id: wc.id,
        url,
        title: wc.isDestroyed() ? '' : wc.getTitle(),
        active: !wc.isDestroyed() && this.isActiveTab(wc),
        incognito: false,
        status: !wc.isDestroyed() && wc.isLoading() ? 'loading' : 'complete'
      }
    }
  }

  private watchTabCleanup(wc: WebContents): void {
    if (this.watchedTabs.has(wc)) return
    this.watchedTabs.add(wc)
    const cleanup = () => this.disconnectPortsForTab(wc)
    wc.once('destroyed', cleanup)
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) cleanup()
    })
  }

  private disconnectPortsForTab(wc: WebContents): void {
    for (const [key, port] of [...this.ports]) {
      if (port.tabWc !== wc) continue
      this.ports.delete(key)
      if (port.worker && !port.worker.isDestroyed()) {
        try {
          port.worker.send(PAGE_IPC.userScriptsEvent, { type: 'portDisconnect', portId: key })
        } catch {}
      }
    }
  }

  private disconnectPortsForExtension(extId: string): void {
    for (const [key, port] of [...this.ports]) {
      if (port.extId !== extId) continue
      this.ports.delete(key)
      if (!port.tabWc.isDestroyed()) {
        try {
          port.tabWc.send(PAGE_IPC.userScriptsPort, { op: 'disconnect', portId: port.portId })
        } catch {}
      }
    }
  }

  async handlePagePortMessage(wc: WebContents, frameId: number, raw: unknown): Promise<{ value?: unknown; error?: string } | void> {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as Record<string, unknown>
    const op = typeof msg.op === 'string' ? msg.op : ''
    const extId = typeof msg.extId === 'string' ? msg.extId : ''
    const portId = typeof msg.portId === 'string' ? msg.portId : ''
    const ext = extId ? this.extensionById(extId) : undefined
    if (!ext || !this.grants.isUserScriptsAllowed(ext)) return { error: DENIED_ERROR }
    const key = `${wc.id}:${portId}`

    if (op === 'connect') {
      if (!portId) return
      const name = typeof msg.name === 'string' ? msg.name : ''
      this.watchTabCleanup(wc)
      const worker = await this.ensureWorker(extId)
      if (!worker || worker.isDestroyed() || wc.isDestroyed()) {
        if (!wc.isDestroyed()) wc.send(PAGE_IPC.userScriptsPort, { op: 'disconnect', portId })
        return
      }
      this.ports.set(key, { portId, extId, tabWc: wc, worker })
      const sender = this.senderInfo(extId, wc, frameId)
      try {
        worker.send(PAGE_IPC.userScriptsEvent, { type: 'portConnect', portId: key, name, sender })
      } catch {
        this.ports.delete(key)
        if (!wc.isDestroyed()) wc.send(PAGE_IPC.userScriptsPort, { op: 'disconnect', portId })
      }
      return
    }
    if (op === 'post') {
      const port = this.ports.get(key)
      if (!port || port.extId !== extId) return
      if (!port.worker || port.worker.isDestroyed()) {
        this.ports.delete(key)
        if (!wc.isDestroyed()) wc.send(PAGE_IPC.userScriptsPort, { op: 'disconnect', portId })
        return
      }
      try {
        port.worker.send(PAGE_IPC.userScriptsEvent, { type: 'portMessage', portId: key, msg: msg.msg })
      } catch {}
      return
    }
    if (op === 'disconnect') {
      const port = this.ports.get(key)
      if (!port || port.extId !== extId) return
      this.ports.delete(key)
      if (port.worker && !port.worker.isDestroyed()) {
        try {
          port.worker.send(PAGE_IPC.userScriptsEvent, { type: 'portDisconnect', portId: key })
        } catch {}
      }
      return
    }
    if (op === 'sendMessage') {
      const worker = await this.ensureWorker(extId)
      if (!worker || worker.isDestroyed()) return { error: 'Could not establish connection. Receiving end does not exist.' }
      const reqId = `usm_${++this.msgSeq}`
      const sender = this.senderInfo(extId, wc, frameId)
      return new Promise((resolvePromise) => {
        const timer = setTimeout(() => {
          this.pendingMsgs.delete(reqId)
          resolvePromise({ value: undefined })
        }, MSG_TIMEOUT_MS)
        this.pendingMsgs.set(reqId, { resolve: resolvePromise, timer })
        try {
          worker.send(PAGE_IPC.userScriptsEvent, { type: 'message', reqId, msg: msg.msg, sender })
        } catch (err) {
          clearTimeout(timer)
          this.pendingMsgs.delete(reqId)
          resolvePromise({ error: err instanceof Error ? err.message : String(err) })
        }
      })
    }
  }

  private handleWorkerPortMessage(extId: string, raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as Record<string, unknown>
    const op = typeof msg.op === 'string' ? msg.op : ''
    if (op === 'post') {
      const key = typeof msg.portId === 'string' ? msg.portId : ''
      const port = this.ports.get(key)
      if (!port || port.extId !== extId || port.tabWc.isDestroyed()) return
      try {
        port.tabWc.send(PAGE_IPC.userScriptsPort, { op: 'message', portId: port.portId, extId, msg: msg.msg })
      } catch {}
      return
    }
    if (op === 'disconnect') {
      const key = typeof msg.portId === 'string' ? msg.portId : ''
      const port = this.ports.get(key)
      if (!port || port.extId !== extId) return
      this.ports.delete(key)
      if (!port.tabWc.isDestroyed()) {
        try {
          port.tabWc.send(PAGE_IPC.userScriptsPort, { op: 'disconnect', portId: port.portId, extId })
        } catch {}
      }
      return
    }
    if (op === 'reply') {
      const reqId = typeof msg.reqId === 'string' ? msg.reqId : ''
      const pending = this.pendingMsgs.get(reqId)
      if (!pending) return
      this.pendingMsgs.delete(reqId)
      clearTimeout(pending.timer)
      pending.resolve(typeof msg.error === 'string' ? { error: msg.error } : { value: msg.value })
    }
  }
}

function listenOnIpc(): void {
  if (ipcListening) return
  ipcListening = true

  handlePage(PAGE_IPC.userScripts, (e, method, arg) => {
    const id = extensionIdOf(e.senderFrame?.origin)
    const us = bySession.get(e.sender.session)
    return id && us ? us.call(id, String(method), arg) : { error: 'userScripts is only available to extensions.' }
  })

  onPage(PAGE_IPC.userScripts, (e, method) => {
    const id = extensionIdOf(e.senderFrame?.origin)
    const us = bySession.get(e.sender.session)
    if (method === 'isAllowedSync') {
      e.returnValue = Boolean(id && us && us.isAllowedSync(id))
    } else {
      e.returnValue = false
    }
  })

  onPage(PAGE_IPC.userScriptsFrame, (e, url, isTop) => {
    const us = bySession.get(e.sender.session)
    if (!us || typeof url !== 'string') {
      e.returnValue = []
      return
    }
    e.returnValue = us.scriptsForFrame(url, Boolean(isTop))
  })

  onPage(PAGE_IPC.userScriptsPort, (e, payload) => {
    const us = bySession.get(e.sender.session)
    if (!us || !e.senderFrame || e.senderFrame.isDestroyed()) return
    const frameId = e.senderFrame === e.sender.mainFrame ? 0 : e.senderFrame.routingId
    void us.handlePagePortMessage(e.sender, frameId, payload)
  })

  handlePage(PAGE_IPC.userScriptsPort, (e, payload) => {
    const us = bySession.get(e.sender.session)
    if (!us || !e.senderFrame || e.senderFrame.isDestroyed()) return { error: 'No userScripts host' }
    const frameId = e.senderFrame === e.sender.mainFrame ? 0 : e.senderFrame.routingId
    return us.handlePagePortMessage(e.sender, frameId, payload)
  })
}
