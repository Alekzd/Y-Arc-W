import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { approvalNeeded, siteOf, type AgentAnswer, type AgentApproval, type AgentGrants } from '../../shared/agent'
import { guardRequests, isGuarded, unguard, type GuardedRequest } from '../core/page-control'

/** Requests this soon after the app's click or keystroke count as the app's. */
const INPUT_ECHO_MS = 1500
/** A page load starting this soon after the app's input is the app's, and so is each redirect until it stops loading: an allowed site's redirector must not carry what the app read on to a new one. */
const NAVIGATION_ECHO_MS = 10_000
const ANSWER_WAIT_MS = 120_000
const EVERYTHING_FOR_MS = 30 * 60_000

export class AgentApprovals {
  private grants: AgentGrants = { sites: new Set(), everythingUntil: 0 }
  private readonly visited = new Set<string>()
  private hasRead = false
  private readonly asking: { approval: AgentApproval; resolve: (allowed: boolean) => void }[] = []
  private lastInput = new WeakMap<WebContents, number>()
  private readonly guarded = new Set<WebContents>()
  private typed = new WeakSet<WebContents>()
  private appLoading = new WeakSet<WebContents>()
  private autoReadPages = new WeakSet<WebContents>()
  private readonly loadsTracked = new WeakSet<WebContents>()
  /** A question about a page's request names the app that acted there last, not the one that first did. */
  private readonly lastApp = new WeakMap<WebContents, string>()
  /** A guard that finishes setting up after the session ended is lifted again. */
  private session = 0
  private readonly changed: () => void

  constructor(changed: () => void) {
    this.changed = changed
  }

  /** Changes when the session ends: work started before it must not go on. */
  get epoch(): number {
    return this.session
  }

  get current(): AgentApproval | undefined {
    return this.asking[0]?.approval
  }

  read(): void {
    this.hasRead = true
  }

  inputSent(page: WebContents): void {
    this.lastInput.set(page, Date.now())
  }

  /** What the app typed stays in the page, which can send it whenever it likes: its requests are checked until it navigates away. */
  typedInto(page: WebContents): void {
    if (this.typed.has(page)) return
    this.typed.add(page)
    const forget = (_event: unknown, _url: string, _code: number, _status: string) => {
      this.typed.delete(page)
      page.removeListener('did-navigate', forget)
    }
    page.on('did-navigate', forget)
  }

  reset(): void {
    this.session++
    this.asking.splice(0).forEach(({ resolve }) => resolve(false))
    this.grants = { sites: new Set(), everythingUntil: 0 }
    this.visited.clear()
    this.hasRead = false
    this.lastInput = new WeakMap()
    this.typed = new WeakSet()
    this.appLoading = new WeakSet()
    this.autoReadPages = new WeakSet()
    for (const page of this.guarded) unguard(page)
    this.guarded.clear()
    this.changed()
  }

  answer(id: string, answer: AgentAnswer): void {
    const index = this.asking.findIndex((entry) => entry.approval.id === id)
    if (index < 0) return
    const [{ approval, resolve }] = this.asking.splice(index, 1)
    if (answer === 'site' && approval.site) this.grants.sites.add(approval.site)
    if (answer === 'everything') this.grants.everythingUntil = Date.now() + EVERYTHING_FOR_MS
    resolve(answer !== 'deny')
    this.changed()
  }

  async allow(request: Omit<GuardedRequest, 'canCarryData'> & { secretField?: boolean; autoRead?: boolean }, client: string): Promise<boolean> {
    const site = siteOf(request.url)
    const action = approvalNeeded(request, { grants: this.grants, visited: this.visited, hasRead: this.hasRead, now: Date.now() })
    const allowed = !action || (await this.ask({ id: randomUUID(), client, action, site }))
    if (allowed && request.navigation && site && !request.autoRead) this.visited.add(site)
    return allowed
  }

  private sinceInput(page: WebContents): number {
    return Date.now() - (this.lastInput.get(page) ?? 0)
  }

  /** The app whose input is behind what the page does now, if any: a tab it opens is the app's too. */
  actingIn(page: WebContents): string | undefined {
    if (!isGuarded(page) || !(this.typed.has(page) || this.sinceInput(page) < INPUT_ECHO_MS)) return undefined
    return this.lastApp.get(page)
  }

  /** Holds the page's requests; those right after the app's input are checked like its own. */
  async guard(page: WebContents, client: string, options?: { autoRead?: boolean }): Promise<boolean> {
    this.lastApp.set(page, client)
    if (options?.autoRead) this.autoReadPages.add(page)
    else this.autoReadPages.delete(page)
    if (isGuarded(page)) return true
    const session = this.session
    const since = () => this.sinceInput(page)
    this.trackLoads(page, since)
    const theApps = (request: GuardedRequest) =>
      this.typed.has(page) || since() < INPUT_ECHO_MS || (request.navigation && (since() < NAVIGATION_ECHO_MS || this.appLoading.has(page)))
    const watching = await guardRequests(page, (request) => {
      if (!(request.canCarryData && theApps(request))) return Promise.resolve(true)
      const guardedRequest = this.autoReadPages.has(page) ? { ...request, autoRead: true } : request
      return this.allow(guardedRequest, this.lastApp.get(page) ?? client)
    })
    // A guard set up across a reset stays (the next reset lifts it) rather than being lifted under a call that already relies on it; the reset forgot what the app did, so it holds nothing until the app acts again.
    if (watching && !this.guarded.has(page)) {
      this.guarded.add(page)
      page.once('destroyed', () => this.guarded.delete(page))
    }
    return watching && session === this.session && isGuarded(page)
  }

  private trackLoads(page: WebContents, sinceInput: () => number): void {
    if (this.loadsTracked.has(page)) return
    this.loadsTracked.add(page)
    page.on('did-start-loading', () => {
      if (sinceInput() < NAVIGATION_ECHO_MS) this.appLoading.add(page)
    })
    page.on('did-stop-loading', () => this.appLoading.delete(page))
  }

  private ask(approval: AgentApproval): Promise<boolean> {
    return new Promise((resolve) => {
      this.asking.push({ approval, resolve })
      setTimeout(() => this.answer(approval.id, 'deny'), ANSWER_WAIT_MS)
      this.changed()
    })
  }
}
