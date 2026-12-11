import { app, safeStorage, session, type OnBeforeSendHeadersListenerDetails, type Session, type WebContents } from 'electron'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from './atomic-file'
import { History } from './history'
import { bendPages } from './page-bends'
import { PermissionQueue, type MediaType } from './permission-queue'
import { SessionCookies, type Cipher } from './session-cookies'
import { SiteDecisions } from './site-permissions'
import { swipeToNavigate } from './swipe-nav'
import { servePractice } from './ui-origin'
import { CHROME_IDENTITY_URLS, clientHintsFor, userAgentFor } from './useragent'
import { buildClearDataTypes, type ClearBrowsingDataKind, type ClearBrowsingDataRequest, type ClearBrowsingDataResult } from '../../shared/browsing-data'
import { PERMISSION_KEYS, permissionOrigin } from '../../shared/permissions'
import type { ID } from '../../shared/types'
import { originOf } from '../../shared/url'

export function credentialStorage() {
  return safeStorage
}

export interface ProfileRuntime {
  id: ID
  session: Session
  history: History
}

/** display-capture: a page can only ask after a click, and the screen picker it opens is the user's consent (share-picker.ts). */
const AUTO_GRANT = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'speaker-selection', 'display-capture'])
const PROMPT = new Set(['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'clipboard-read', 'idle-detection', 'hid', 'serial', 'usb', 'window-management'])

/** Reported "granted" until blocked: Electron's check can't say "ask", and Meet reads "denied" as blocked and never requests. */
const ASK_ON_REQUEST = new Set(['media'])

function crossOrigin(url: string, embedding: string | undefined): boolean {
  if (!embedding) return false
  return originOf(url) !== originOf(embedding)
}

/** Not on macOS: the Keychain would ask for the login password after every update (docs/electron-notes.md section 8). */
function cookieCipher(): Cipher | undefined {
  if (process.platform === 'darwin' || !safeStorage.isEncryptionAvailable()) return undefined
  return { encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) }
}

export class Profiles {
  private runtimes = new Map<ID, ProfileRuntime>()
  readonly permissionQueue: PermissionQueue
  private siteDecisions = new Map<ID, SiteDecisions>()
  private watched = new WeakSet<WebContents>()
  private sessionCookies = new Map<ID, SessionCookies>()
  private spellChecked = new WeakSet<Session>()
  /** Opened on their own too: history sync reads every profile's history without starting its session. */
  private histories = new Map<ID, History>()

  constructor(
    private onCreated: (rt: ProfileRuntime) => void,
    private incognito = false,
    onPermissionsChanged: () => void = () => {}
  ) {
    this.permissionQueue = new PermissionQueue((id) => this.decisions(id), onPermissionsChanged)
  }

  static partition(id: ID): string {
    return `persist:profile-${id}`
  }

  dir(id: ID): string {
    return join(app.getPath('userData'), 'Profiles', id)
  }

  decisions(id: ID): SiteDecisions {
    let d = this.siteDecisions.get(id)
    if (d) return d
    if (this.incognito) d = new SiteDecisions()
    else {
      const file = this.permissionsFile(id)
      let stored: unknown
      try {
        stored = JSON.parse(readFileSync(file, 'utf8'))
      } catch {}
      d = new SiteDecisions(stored, (data) => {
        try {
          mkdirSync(this.dir(id), { recursive: true, mode: 0o700 })
          writeFileAtomic(file, JSON.stringify(data))
        } catch (err) {
          console.error('Saving site permissions failed', err)
        }
      })
    }
    this.siteDecisions.set(id, d)
    return d
  }

  /** False for a setting the settings page can't make. */
  setSitePermission(profileId: ID, origin: string, key: string, setting: 'allow' | 'block' | 'reset'): boolean {
    if (typeof origin !== 'string' || typeof key !== 'string') return false
    if (permissionOrigin(origin) !== origin || !(PERMISSION_KEYS as readonly string[]).includes(key)) return false
    if (setting !== 'allow' && setting !== 'block' && setting !== 'reset') return false
    const decisions = this.decisions(profileId)
    if (setting === 'reset') decisions.reset(origin, key)
    else decisions.set(origin, key, setting)
    this.permissionQueue.settle()
    return true
  }

  private permissionsFile(id: ID): string {
    return join(this.dir(id), 'permissions.json')
  }

  /** Before its pages load. */
  async restoreSessionCookies(ids: ID[]): Promise<void> {
    if (this.incognito) return
    await Promise.all(ids.map((id) => this.keepSessionCookies(id).restore()))
  }

  private keepSessionCookies(id: ID): SessionCookies {
    let kept = this.sessionCookies.get(id)
    if (!kept) {
      kept = new SessionCookies(this.sessionOf(id), join(this.dir(id), 'session-cookies.json'), cookieCipher())
      this.sessionCookies.set(id, kept)
    }
    return kept
  }

  // The languages are chosen in the tick that makes the session: Chromium crashes when they change as a new profile's dictionary download ends.
  private sessionOf(id: ID): Session {
    const ses = session.fromPartition(this.incognito ? `incognito-${id}` : Profiles.partition(id))
    if (!this.spellChecked.has(ses)) {
      this.spellChecked.add(ses)
      ses.setSpellCheckerLanguages(app.getPreferredSystemLanguages().slice(0, 3).filter((language) => ses.availableSpellCheckerLanguages.includes(language)))
    }
    return ses
  }

  get(id: ID): ProfileRuntime {
    let rt = this.runtimes.get(id)
    if (rt) return rt
    const ses = this.sessionOf(id)
    if (!this.incognito) this.keepSessionCookies(id)
    ses.setUserAgent(app.userAgentFallback)
    listenBeforeSendHeaders(ses)
    swipeToNavigate(ses)
    bendPages(ses)
    servePractice(ses)
    this.permissions(ses, id)
    rt = { id, session: ses, history: this.history(id) }
    this.runtimes.set(id, rt)
    this.onCreated(rt)
    return rt
  }

  history(id: ID): History {
    let opened = this.histories.get(id)
    if (!opened) {
      opened = new History(this.incognito ? undefined : this.dir(id))
      this.histories.set(id, opened)
    }
    return opened
  }

  all(): ProfileRuntime[] {
    return [...this.runtimes.values()]
  }

  async clearBrowsingData(req: ClearBrowsingDataRequest): Promise<ClearBrowsingDataResult> {
    const cleared: ClearBrowsingDataKind[] = []
    try {
      const ses = this.runtimes.get(req.profileId)?.session ?? this.sessionOf(req.profileId)
      const dataTypes = buildClearDataTypes(req)
      if (dataTypes.length > 0) {
        if (req.origin) {
          await ses.clearData({
            dataTypes,
            origins: [req.origin],
            originMatchingMode: 'origin-in-all-contexts'
          })
        } else {
          // Keep installed Chrome extensions' own storage intact when clearing web browsing data.
          const excludeOrigins = ses.extensions.getAllExtensions().map((ext) => `chrome-extension://${ext.id}`)
          await ses.clearData(excludeOrigins.length > 0 ? { dataTypes, excludeOrigins } : { dataTypes })
          if (req.cache) await ses.clearCodeCaches({}).catch(() => {})
        }
        if (req.cache) cleared.push('cache')
        if (req.cookies) {
          if (!this.incognito) {
            this.keepSessionCookies(req.profileId).clear(req.origin ? new URL(req.origin).hostname : undefined)
          }
          cleared.push('cookies')
        }
        if (req.siteData) cleared.push('siteData')
      }
      if (req.history && !req.origin) {
        this.history(req.profileId).clear()
        cleared.push('history')
      }
      return { ok: true, cleared }
    } catch (err) {
      return {
        ok: false,
        cleared,
        error: err instanceof Error ? err.message : 'Failed to clear browsing data.'
      }
    }
  }

  /** Its folders go at the next launch (purgeDeleted), when no session has them open. */
  async remove(id: ID): Promise<void> {
    this.siteDecisions.delete(id)
    this.histories.get(id)?.close()
    this.histories.delete(id)
    const rt = this.runtimes.get(id)
    this.runtimes.delete(id)
    if (this.incognito) return void (await rt?.session.clearData())
    rmSync(this.permissionsFile(id), { force: true })
    this.sessionCookies.get(id)?.forget()
    if (!this.sessionCookies.has(id)) {
      rmSync(join(this.dir(id), 'session-cookies.json'), { force: true })
    }
    this.sessionCookies.delete(id)
    Profiles.markDeleted(id)
    await (rt?.session ?? session.fromPartition(Profiles.partition(id))).clearData()
  }

  private static deletedFile(): string {
    return join(app.getPath('userData'), 'Profiles', 'deleted.json')
  }

  private static markDeleted(id: ID): void {
    const file = Profiles.deletedFile()
    let ids: string[] = []
    try {
      const stored: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(stored)) ids = stored.filter((x): x is string => typeof x === 'string')
    } catch {}
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(file, JSON.stringify([...new Set([...ids, id])]), { mode: 0o600 })
    } catch (err) {
      console.error('[profiles] could not note the deleted profile', err)
    }
  }

  /** At launch, before any session. */
  static purgeDeleted(): void {
    const file = Profiles.deletedFile()
    let ids: unknown
    try {
      ids = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return
    }
    const userData = app.getPath('userData')
    const remaining: string[] = []
    for (const id of Array.isArray(ids) ? ids : []) {
      if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) continue
      try {
        rmSync(join(userData, 'Partitions', `profile-${id}`), { recursive: true, force: true })
        rmSync(join(userData, 'Profiles', id), { recursive: true, force: true })
      } catch {
        remaining.push(id)
      }
    }
    try {
      if (remaining.length > 0) writeFileSync(file, JSON.stringify(remaining), { mode: 0o600 })
      else rmSync(file, { force: true })
    } catch {}
  }

  closeAll(): void {
    for (const history of this.histories.values()) history.close()
    for (const kept of this.sessionCookies.values()) kept.save()
  }

  private permissions(ses: Session, profileId: ID): void {
    // A frame's permission is the top-level page's: the prompt names the site the user is on (a frame still needs the page's `allow`).
    ses.setPermissionCheckHandler((wc, permission, origin, details) => {
      if (AUTO_GRANT.has(permission)) return true
      if (permission === 'notifications' && crossOrigin(origin, (details as { embeddingOrigin?: string }).embeddingOrigin)) return false
      const top = permissionOrigin(wc && !details.isMainFrame ? wc.getURL() : origin)
      if (!top) return false
      const type = (details as { mediaType?: string }).mediaType
      const media = type === 'video' || type === 'audio' ? [type as MediaType] : undefined
      return this.permissionQueue.decided(profileId, top, permission, media) ?? ASK_ON_REQUEST.has(permission)
    })
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (AUTO_GRANT.has(permission)) return callback(true)
      if (!PROMPT.has(permission) || !wc) return callback(false)
      // Meet inside Gmail would otherwise ask on every launch.
      if (permission === 'notifications' && !details.isMainFrame && crossOrigin(details.requestingUrl, wc.getURL())) return callback(false)
      const top = permissionOrigin(details.isMainFrame ? details.requestingUrl : wc.getURL())
      if (!top) return callback(false)
      const requested = (details as { mediaTypes?: string[] }).mediaTypes ?? []
      const mediaTypes = requested.filter((t): t is MediaType => t === 'video' || t === 'audio')
      this.cancelRequestsOnLeave(wc)
      this.permissionQueue.request({ profileId, wcId: wc.id, origin: top, permission, mediaTypes: permission === 'media' ? mediaTypes : undefined }, callback)
    })
  }

  private cancelRequestsOnLeave(wc: WebContents): void {
    if (this.watched.has(wc)) return
    this.watched.add(wc)
    const id = wc.id
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.permissionQueue.cancel(id)
    })
    wc.once('destroyed', () => this.permissionQueue.cancel(id))
  }
}

type HeaderRewrite = (details: OnBeforeSendHeadersListenerDetails, headers: Record<string, string>) => Record<string, string> | undefined

/** A session has one onBeforeSendHeaders listener: Chrome's identity for the sites that want it, plus extensions' header rules while they have any (they cost every request a trip to main). */
export function listenBeforeSendHeaders(ses: Session, extensions?: HeaderRewrite): void {
  const urls = extensions ? ['<all_urls>'] : CHROME_IDENTITY_URLS
  ses.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
    // Chrome sends its client hints before its other headers.
    const hints = clientHintsFor(details.url, process.versions.chrome, process.platform)
    const headers = { ...hints, ...details.requestHeaders, 'User-Agent': userAgentFor(details.url, app.userAgentFallback) }
    callback({ requestHeaders: extensions?.(details, headers) ?? headers })
  })
}
