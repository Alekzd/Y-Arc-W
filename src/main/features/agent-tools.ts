import type { LoadURLOptions, PostBody, Session, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { actableItem, AGENT_KEYS, type AxNode, AGENT_TOUCH_MS, agentSpaces, agentTabs, findInPage, historyReadable, isWebUrl, pageText, pageTree, readableItem, untrusted } from '../../shared/agent'
import type { ID } from '../../shared/types'
import { isWorkWorkerId } from '../../shared/work'
import { clickAt, isGuarded, isSecretField, pressKey, scrollBy, typeInto } from '../core/page-control'
import { accessibilityTree, elementChain, selectorsFor, viewportShot, type InspectedNode } from '../core/page-devtools'
import { objectSchema, type AgentContent, type AgentTool } from '../net/agent-server'
import type { Browser } from '../browser'
import type { AgentApprovals } from './agent-approvals'
import { AgentBends, BEND_TOOLS } from './agent-bends'
import { AgentWork, waitWorkerLoaded as loaded, WORK_TOOLS } from './work-tools'

const LOAD_WAIT_MS = 15_000
const SETTLE_MS = 400
const WAIT_FOR_MAX_MS = 30_000
const tabId = { tab_id: { type: 'string', description: 'A tab id from list_tabs.' } }
const ref = { ref: { type: 'number', description: 'A ref from read_page or find.' } }

export const AGENT_TOOLS: AgentTool[] = [
  { name: 'list_spaces', description: 'The YARC spaces the user lets you into: id, name, profile, access (read, or act: open, navigate, click and type too), and which one is in front.', inputSchema: objectSchema({}) },
  { name: 'list_tabs', description: 'Tabs in those spaces (pinned, with their folder, and Today): id, url, title, whether loaded and selected.', inputSchema: objectSchema({ space_id: { type: 'string', description: 'Only this space.' } }) },
  {
    name: 'read_page',
    description: "A tab's page as a compact accessibility tree (interactive elements carry a ref), or its visible text. A sleeping tab is loaded first.",
    inputSchema: objectSchema({ ...tabId, mode: { type: 'string', enum: ['tree', 'text'] }, max_chars: { type: 'number', description: 'Default 20000.' } }, ['tab_id'])
  },
  {
    name: 'inspect',
    description:
      'What a Bend needs to name an element: selectors for the element at a ref (with how many elements on the page each matches), and the element and its ancestors with their tag, id, classes, background and colour, innermost first. A colour that won’t change is often painted by an ancestor.',
    inputSchema: objectSchema({ ...tabId, ...ref, levels: { type: 'number', description: 'Ancestors to include, default 6.' } }, ['tab_id', 'ref'])
  },
  { name: 'find', description: 'Elements of a tab whose role or text contains every word of the query.', inputSchema: objectSchema({ ...tabId, query: { type: 'string' } }, ['tab_id', 'query']) },
  { name: 'screenshot', description: "A PNG of what the tab's page shows, one pixel per CSS pixel. Only for a tab on screen in a YARC window.", inputSchema: objectSchema(tabId, ['tab_id']) },
  { name: 'search_history', description: 'Pages visited before, from the profiles whose every space you may read. Matches title or URL.', inputSchema: objectSchema({ query: { type: 'string' }, limit: { type: 'number', description: 'Default 30.' } }, ['query']) },
  {
    name: 'open_tab',
    description: 'Opens an http(s) URL as a new Today tab in a space you may act in and shows it. Going to a new site after you read something can wait for the user’s yes.',
    inputSchema: objectSchema({ url: { type: 'string' }, space_id: { type: 'string', description: 'Default: the first space you may act in.' } }, ['url'])
  },
  {
    name: 'navigate',
    description: 'Loads an http(s) URL in a tab, or goes back, forward or reloads.',
    inputSchema: objectSchema({ ...tabId, url: { type: 'string' }, go: { type: 'string', enum: ['back', 'forward', 'reload'] } }, ['tab_id'])
  },
  { name: 'click', description: 'Clicks an element by ref, or a point in screenshot pixels.', inputSchema: objectSchema({ ...tabId, ...ref, x: { type: 'number' }, y: { type: 'number' } }, ['tab_id']) },
  { name: 'type', description: 'Types text into the field with this ref. A password or card field waits for the user’s yes.', inputSchema: objectSchema({ ...tabId, ...ref, text: { type: 'string' } }, ['tab_id', 'ref', 'text']) },
  { name: 'press_key', description: `Presses one key in the tab: ${Object.keys(AGENT_KEYS).join(', ')}. No shortcuts.`, inputSchema: objectSchema({ ...tabId, key: { type: 'string', enum: Object.keys(AGENT_KEYS) } }, ['tab_id', 'key']) },
  { name: 'scroll', description: 'Scrolls the page up or down by about a screen.', inputSchema: objectSchema({ ...tabId, direction: { type: 'string', enum: ['up', 'down'] } }, ['tab_id', 'direction']) },
  {
    name: 'wait_for',
    description: 'Waits until the tab stops loading and, if given, its text contains `text`. At most 30 s.',
    inputSchema: objectSchema({ ...tabId, text: { type: 'string' }, timeout_ms: { type: 'number' } }, ['tab_id'])
  },
  ...BEND_TOOLS,
  ...WORK_TOOLS
]

const ACTS = ['open_tab', 'navigate', 'click', 'type', 'press_key', 'scroll']
const NO_READ_TAINT = new Set([
  'list_spaces',
  'work_list_canvases',
  'work_create_canvas',
  'work_upsert_node',
  'work_connect_nodes',
  'work_auto_layout',
  'work_close_worker'
])

const text = (value: string): AgentContent[] => [{ type: 'text', text: value }]
const fromPages = (value: string): AgentContent[] => text(untrusted(value, randomUUID()))
const gone = (id: ID, acting: boolean) => new Error(`No tab ${id} in a space you may ${acting ? 'act' : 'read'} in any more. Use list_tabs.`)

/** The load's error, if it failed; another navigation taking over (a redirect by script) isn't a failure. */
async function load(page: WebContents, url: string, options?: LoadURLOptions): Promise<string | undefined> {
  const aborted = -3
  const outcome = page.loadURL(url, options).then(
    () => undefined,
    (err: { errno?: number; message?: string }) => (err.errno === aborted ? undefined : String(err.message ?? err))
  )
  return Promise.race([outcome, sleep(LOAD_WAIT_MS).then(() => `still loading after ${LOAD_WAIT_MS / 1000} seconds`)])
}

export class AgentTools {
  private readonly browser: Browser
  private readonly approvals: AgentApprovals
  private readonly touched = new Map<ID, number>()
  private readonly bends: AgentBends
  private readonly work: AgentWork<Session, WebContents>

  constructor(browser: Browser, approvals: AgentApprovals) {
    this.browser = browser
    this.approvals = approvals
    this.bends = new AgentBends(browser)
    this.work = new AgentWork(browser, approvals)
  }

  actedOn(id: ID): boolean {
    return Date.now() - (this.touched.get(id) ?? 0) < AGENT_TOUCH_MS
  }

  /** `live`: the call's app still waits and AI apps are still on; checked again after every wait, before anything happens in a page. */
  async run(name: string, args: Record<string, unknown>, client: string, live: () => boolean = () => true): Promise<AgentContent[]> {
    const result = WORK_TOOLS.some((tool) => tool.name === name)
      ? await this.work.run(name, args, client, live)
      : BEND_TOOLS.some((tool) => tool.name === name)
        ? this.bends.run(name, args)
        : ACTS.includes(name)
          ? await this.act(name, args, client, live)
          : await this.read(name, args, live)
    if (!NO_READ_TAINT.has(name)) this.approvals.read()
    return result
  }

  private async read(name: string, args: Record<string, unknown>, live: () => boolean): Promise<AgentContent[]> {
    const state = this.browser.state
    if (name === 'list_spaces') {
      const spaces = agentSpaces(state).map((space) => ({ id: space.id, name: space.name, profile: state.profiles.find((profile) => profile.id === space.profileId)?.name, access: space.agentAccess, active: space.id === state.activeSpaceId }))
      return text(spaces.length ? JSON.stringify(spaces, null, 1) : 'The user hasn’t let you into any space. They can allow it per space in YARC’s Settings → AI Apps.')
    }
    if (name === 'list_tabs') {
      const spaces = agentSpaces(state).filter((space) => !args.space_id || space.id === args.space_id)
      const isLive = (id: ID) => this.browser.live.get(id)?.destroyed === false
      const rows = spaces.map((space) => ({ space: { id: space.id, name: space.name, access: space.agentAccess }, tabs: agentTabs(state, space).map((tab) => ({ ...tab, loaded: isLive(tab.id), selected: space.activeItemId === tab.id })) }))
      return fromPages(JSON.stringify(rows, null, 1))
    }
    if (name === 'search_history') {
      const limit = Math.min(Number(args.limit) || 30, 200)
      const profiles = state.profiles.filter((profile) => historyReadable(state, profile.id))
      if (!profiles.length) return text('History is only offered for a profile whose every space you may read, and there is none.')
      const rows = profiles.flatMap((profile) => this.browser.profiles.history(profile.id).search(String(args.query ?? ''), limit).map((entry) => ({ url: entry.url, title: entry.title, visits: entry.visitCount, last: new Date(entry.lastVisit).toISOString() })))
      return fromPages(JSON.stringify(rows.slice(0, limit), null, 1))
    }
    const id = String(args.tab_id ?? '')
    const until = Date.now() + Math.min(Number(args.timeout_ms) || 10_000, WAIT_FOR_MAX_MS)
    const page = await this.page(id, false, name === 'wait_for' ? until - Date.now() : LOAD_WAIT_MS)
    this.still(id, false, page, live)
    // Each read is checked again once it's done: sharing may have stopped while the page was being read.
    const checked = <T>(result: T): T => {
      this.still(id, false, page, live)
      return result
    }
    if (name === 'screenshot') {
      if (isWorkWorkerId(id)) {
        throw new Error('screenshot requires a visible tab; use read_page or find on background workers.')
      }
      if (!this.browser.wins.some((window) => window.open && window.main.isShown(this.browser.live.get(id)!.view)))
        throw new Error('A screenshot needs the tab on screen in a YARC window, and this one isn’t. read_page works on any tab.')
      return checked([{ type: 'image', data: (await viewportShot(page)).toString('base64'), mimeType: 'image/png' }])
    }
    if (name === 'wait_for') return this.waitFor(id, page, String(args.text ?? ''), until, live)
    if (name === 'inspect') return checked(await this.inspect(page, Number(args.ref), Math.min(Math.max(Number(args.levels) || 6, 1), 20)))
    const nodes = checked(await accessibilityTree(page))
    if (name === 'find') return fromPages(findInPage(nodes, String(args.query ?? '')))
    const maxChars = Math.max(Number(args.max_chars) || 20_000, 500)
    const body = args.mode === 'text' ? pageText(nodes, maxChars) : pageTree(nodes, maxChars)
    return fromPages(`${page.getURL()}\n${page.getTitle()}\n\n${body}`)
  }

  private async act(name: string, args: Record<string, unknown>, client: string, live: () => boolean): Promise<AgentContent[]> {
    if (name === 'open_tab') return this.openTab(String(args.url ?? ''), args.space_id ? String(args.space_id) : undefined, client, live)
    const id = String(args.tab_id ?? '')
    const isWorker = isWorkWorkerId(id)
    const page = await this.page(id, true)
    this.still(id, true, page, live)
    if (!isWorker) this.show(id)
    if (!(await this.approvals.guard(page, client, isWorker ? { autoRead: true } : undefined)))
      throw new Error('YARC can’t watch this tab’s requests (its DevTools may be open), so it won’t act in it.')
    this.still(id, true, page, live)
    if (name === 'navigate') {
      const url = String(args.url ?? '')
      if (url) {
        if (!isWebUrl(url)) throw new Error('Only http and https URLs.')
        if (!(await this.approvals.allow({ url, method: 'GET', navigation: true, ...(isWorker ? { autoRead: true } : {}) }, client)))
          throw new Error('The user didn’t allow that.')
        this.stillGuarded(id, page, live)
        this.approvals.inputSent(page)
        const failed = await load(page, url)
        if (failed) throw new Error(`${url} didn’t load: ${failed}`)
      } else {
        this.approvals.inputSent(page)
        if (args.go === 'back') page.navigationHistory.goBack()
        else if (args.go === 'forward') page.navigationHistory.goForward()
        else page.reload()
      }
    } else if (name === 'scroll') await scrollBy(page, args.direction === 'up' ? -600 : 600)
    else {
      const target = args.ref !== undefined ? Number(args.ref) : { x: Number(args.x), y: Number(args.y) }
      if (name === 'type' && (await isSecretField(page, Number(args.ref))) && !(await this.approvals.allow({ url: page.getURL(), method: 'GET', navigation: false, secretField: true }, client)))
        throw new Error('The user didn’t allow typing there.')
      this.stillGuarded(id, page, live)
      this.approvals.inputSent(page)
      if (name === 'type') this.approvals.typedInto(page)
      if (name === 'click') await clickAt(page, target)
      if (name === 'type') await typeInto(page, Number(args.ref), String(args.text ?? ''))
      if (name === 'press_key') await pressKey(page, String(args.key ?? ''))
    }
    await sleep(SETTLE_MS)
    await loaded(page)
    this.still(id, false, page, live)
    return fromPages(`Done. The tab is at ${page.getURL()}, “${page.getTitle()}”. Read it again to see what changed.`)
  }

  private async openTab(url: string, spaceId: string | undefined, client: string, live: () => boolean): Promise<AgentContent[]> {
    if (!isWebUrl(url)) throw new Error('Only http and https URLs.')
    const space = agentSpaces(this.browser.state).find((candidate) => candidate.agentAccess === 'act' && (!spaceId || candidate.id === spaceId))
    if (!space) throw new Error('No space you may act in. The user can allow it per space in YARC’s Settings → AI Apps.')
    if (!(await this.approvals.allow({ url, method: 'GET', navigation: true }, client))) throw new Error('The user didn’t allow that.')
    if (!live() || !agentSpaces(this.browser.state).some((candidate) => candidate.id === space.id && candidate.agentAccess === 'act')) throw new Error('That space no longer allows acting.')
    const item = this.browser.tabs.newTab('about:blank', { spaceId: space.id, activate: false })
    const page = await this.page(item.id, true)
    this.still(item.id, true, page, live)
    this.show(item.id)
    if (!(await this.approvals.guard(page, client))) throw new Error(`YARC can’t watch the requests of tab ${item.id} it opened, so it won’t load ${url} in it.`)
    this.still(item.id, true, page, live)
    this.approvals.inputSent(page)
    const failed = await load(page, url)
    if (failed) throw new Error(`Opened tab ${item.id}, but ${url} didn’t load: ${failed}`)
    await sleep(SETTLE_MS)
    await loaded(page)
    this.still(item.id, false, page, live)
    return fromPages(`Opened tab ${item.id} in ${space.name}: ${page.getURL()}, “${page.getTitle()}”.`)
  }

  /** A tab or window the app's input opens comes here instead, held from its first request like open_tab's. */
  openedByApp(openerId: ID, opener: WebContents, url: string, postBody?: PostBody): boolean {
    const client = this.approvals.actingIn(opener)
    if (!client) return false
    void this.openHeld(openerId, url, client, postBody).catch(() => {})
    return true
  }

  private async openHeld(openerId: ID, url: string, client: string, postBody?: PostBody): Promise<void> {
    if (!isWebUrl(url) || !actableItem(this.browser.state, openerId)) return
    // A form's POST is asked about by the guard, once, as sending data.
    const epoch = this.approvals.epoch
    const stillAllowed = () => epoch === this.approvals.epoch && actableItem(this.browser.state, openerId)
    if (!postBody && !(await this.approvals.allow({ url, method: 'GET', navigation: true }, client))) return
    const opener = stillAllowed()
    if (!opener) return
    const item = this.browser.tabs.newTab('about:blank', { spaceId: opener.space.id, activate: false })
    const page = await this.page(item.id, true).catch(() => undefined)
    if (page && stillAllowed()) this.show(item.id)
    if (!page || !stillAllowed() || !(await this.approvals.guard(page, client)) || !stillAllowed()) return this.browser.tabs.close(item.id)
    this.approvals.inputSent(page)
    const contentType = postBody && `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}`
    await load(page, url, postBody && { postData: postBody.data, extraHeaders: contentType })
  }

  private async inspect(page: WebContents, target: number, levels: number): Promise<AgentContent[]> {
    const [selectors, chain] = await Promise.all([selectorsFor(page, target).catch(() => []), elementChain(page, target, levels)])
    const named = (node: InspectedNode) => `${node.tag}${node.id ? `#${node.id}` : ''}${node.classes ? `.${node.classes.trim().split(/\s+/).join('.')}` : ''}`
    const lines = [
      'Selectors for the element (elements on the page each matches):',
      ...(selectors.length ? selectors.map((candidate) => `  ${candidate.selector} (${candidate.count})`) : ['  none found']),
      '',
      'The element and its ancestors, innermost first:',
      ...chain.map((node, depth) => `  ${depth}. ${named(node)}  background: ${node.background || 'none'}  color: ${node.color}`)
    ]
    return fromPages(lines.join('\n'))
  }

  /** The user sees what the app does, and a page no window shows may not take input; the user's keyboard focus stays where it is. */
  private show(id: ID): void {
    const tab = this.browser.live.get(id)
    if (tab && !this.browser.wins.some((window) => window.open && window.main.isShown(tab.view))) this.browser.activate(id, false)
  }

  private async waitFor(id: ID, page: WebContents, wanted: string, until: number, live: () => boolean): Promise<AgentContent[]> {
    await loaded(page, Math.max(0, until - Date.now()))
    while (wanted && Date.now() < until) {
      this.still(id, false, page, live)
      const sample = Promise.race([accessibilityTree(page), sleep(Math.max(0, until - Date.now())).then((): AxNode[] => [])])
      const seen = pageText(await sample, Infinity).includes(wanted)
      if (seen && Date.now() <= until) {
        this.still(id, false, page, live)
        return text(`Found “${wanted}”.`)
      }
      await sleep(Math.min(500, Math.max(0, until - Date.now())))
    }
    return text(wanted ? `“${wanted}” didn’t appear within the time.` : page.isLoading() ? 'Still loading.' : 'Loaded.')
  }

  /** Access is checked again after each wait: the user may have changed the space, stopped AI apps, or the tab may have closed. */
  private still(id: ID, acting: boolean, page: WebContents, live: () => boolean): void {
    if (!live()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
    if (isWorkWorkerId(id)) {
      const { wc } = this.work.resolveWorker(id, acting)
      if (wc !== page || page.isDestroyed()) throw new Error(`No active worker ${id} in a space you may ${acting ? 'act' : 'read'} in.`)
      return
    }
    if (!this.allowed(id, acting) || this.browser.live.get(id)?.wc !== page || page.isDestroyed()) throw gone(id, acting)
  }

  /** DevTools opened while the user was being asked takes the debugger, and with it the guard on the page's requests. */
  private stillGuarded(id: ID, page: WebContents, live: () => boolean): void {
    this.still(id, true, page, live)
    if (!isGuarded(page)) throw new Error('YARC can’t watch this tab’s requests any more (its DevTools may be open), so it won’t act in it.')
  }

  /** Loads a sleeping tab; a page no window shows gets the window's size, so it lays out and takes clicks. */
  private async page(id: ID, acting: boolean, waitMs = LOAD_WAIT_MS): Promise<WebContents> {
    if (isWorkWorkerId(id)) {
      const { wc } = this.work.resolveWorker(id, acting)
      await loaded(wc, Math.max(0, waitMs))
      const current = this.work.resolveWorker(id, acting)
      if (current.wc !== wc || wc.isDestroyed()) throw new Error(`No active worker ${id} in a space you may ${acting ? 'act' : 'read'} in.`)
      return wc
    }
    const allowed = this.allowed(id, acting)
    const refusal = `No tab ${id} in a space you may ${acting ? 'act' : 'read'} in. Use list_tabs.`
    if (!allowed) throw new Error(refusal)
    const tab = this.browser.liveFor(allowed.item)
    if (!tab.view.getBounds().width) tab.view.setBounds(this.browser.cur.layout.content)
    this.touched.set(id, Date.now())
    this.browser.emitSoon()
    setTimeout(() => this.browser.emitSoon(), AGENT_TOUCH_MS + 100)
    await loaded(tab.wc, Math.max(0, waitMs))
    if (!this.allowed(id, acting) || tab.wc.isDestroyed()) throw gone(id, acting)
    return tab.wc
  }

  private allowed(id: ID, acting: boolean) {
    return (acting ? actableItem : readableItem)(this.browser.state, id)
  }
}
