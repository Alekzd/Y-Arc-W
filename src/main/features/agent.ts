import { app, clipboard, Notification, type PostBody, type WebContents } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AGENT_ACTIVE_MS, AGENT_INSTRUCTIONS, noteBlocks, readableItem, type AgentBarOp, type AgentBarState, type AgentNote, type AgentPick } from '../../shared/agent'
import { findItem } from '../../shared/tree'
import type { AgentConnect, ID } from '../../shared/types'
import { elementAt } from '../core/page-devtools'
import { AgentServer, readOrCreateToken, type AgentContent, type AgentTool } from '../net/agent-server'
import type { Browser } from '../browser'
import { AgentApprovals } from './agent-approvals'
import { AGENT_TOOLS, AgentTools } from './agent-tools'

export class Agent {
  private server: AgentServer | undefined
  private serverPort = 0
  private error: string | undefined
  /** Says something went wrong without the server having stopped (a token that couldn't be renewed). */
  private warning: string | undefined
  private token: string | undefined
  private readonly approvals = new AgentApprovals(() => {
    this.browser.emitAll()
    this.callIfAway()
  })
  private alerted: { approvalId: string; bounce?: number } | undefined
  private readonly toolbox: AgentTools
  paused = false
  private readonly waiting: (() => void)[] = []
  /** Goes up whenever the server stops, so a call held from before can't start once the user resumes. */
  private serving = 0
  private readonly notes: AgentNote[] = []
  private readonly browser: Browser

  /** Persists across restarts once enabled by the user (defaults to false on fresh installs). */
  constructor(browser: Browser) {
    this.browser = browser
    this.toolbox = new AgentTools(browser, this.approvals)
  }

  private get tokenFile(): string {
    return join(app.getPath('userData'), 'agent-token')
  }

  private closeServer(): void {
    this.browser.workPool.closeAll()
    if (!this.server) return
    this.serving++
    this.server.close()
    this.server = undefined
    this.setPaused(false)
  }

  async sync(): Promise<void> {
    const { agentControl, agentPort } = this.browser.state.settings
    if (this.server && agentControl && this.serverPort === agentPort) return
    this.closeServer()
    this.error = undefined
    this.warning = undefined
    this.notes.length = 0
    this.approvals.reset()
    if (!agentControl) return this.browser.emitAll()
    try {
      this.token ??= readOrCreateToken(this.tokenFile)
    } catch (err) {
      this.error = `YARC couldn’t read or write its token file: ${(err as Error).message}`
      return this.browser.emitAll()
    }
    const server = new AgentServer(this, agentPort, this.token, AGENT_INSTRUCTIONS)
    this.server = server
    this.serverPort = agentPort
    try {
      await server.listen()
    } catch (err) {
      if (this.server === server) {
        this.server = undefined
        this.error = (err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${agentPort} is in use by another app.` : String(err)
      }
    }
    this.browser.emitSoon()
  }

  newToken(): void {
    try {
      this.token = readOrCreateToken(this.tokenFile, true)
    } catch (err) {
      this.warning = `YARC couldn’t write a new token, so the old one still works: ${(err as Error).message}`
      return this.browser.emitAll()
    }
    this.warning = undefined
    this.closeServer()
    void this.sync()
  }

  stop(): void {
    this.notes.length = 0
    this.setPaused(false)
    this.browser.state.settings.agentControl = false
    void this.sync()
    this.browser.changed()
    this.browser.toast('AI apps are off. Turn them back on in Settings → AI Apps.')
  }

  shutdown(): void {
    this.browser.workPool.closeAll()
    this.server?.close()
  }

  clients(): string[] {
    const now = Date.now()
    return [...new Set([...(this.server?.sessions.values() ?? [])].filter((session) => now - session.lastCall < AGENT_ACTIVE_MS).map((session) => session.client))]
  }

  connect(): AgentConnect {
    return { listening: !!this.server && !this.error, error: this.error ?? this.warning, address: `http://127.0.0.1:${this.browser.state.settings.agentPort}/mcp` }
  }

  copyCommand(): void {
    if (!this.token) return
    clipboard.writeText(`claude mcp add --transport http yarc ${this.connect().address} --header "Authorization: Bearer ${this.token}"`)
    this.browser.toast('Copied. Paste it into a terminal.')
  }

  actedOn(id: ID): boolean {
    return this.toolbox.actedOn(id)
  }

  openedByApp(openerId: ID, opener: WebContents, url: string, postBody?: PostBody): boolean {
    return this.toolbox.openedByApp(openerId, opener, url, postBody)
  }

  actingIn(page: WebContents): boolean {
    return !!this.approvals.actingIn(page)
  }

  sessionsChanged(): void {
    this.browser.emitAll()
    setTimeout(() => this.browser.emitAll(), AGENT_ACTIVE_MS + 100)
  }

  tools(): AgentTool[] {
    return AGENT_TOOLS
  }

  /** A question the user isn't looking at stalls the app and the user both: the Dock bounces, the taskbar flashes, a notification names it. */
  private callIfAway(): void {
    const approval = this.approvals.current
    const windows = this.browser.wins.filter((window) => window.open && !window.main.win.isDestroyed()).map((window) => window.main.win)
    if (this.alerted && this.alerted.approvalId !== approval?.id) {
      if (this.alerted.bounce !== undefined) app.dock?.cancelBounce(this.alerted.bounce)
      for (const win of windows) win.flashFrame(false)
      this.alerted = undefined
    }
    if (!approval || this.alerted || windows.some((win) => win.isFocused())) return
    this.alerted = { approvalId: approval.id, bounce: app.dock?.bounce('critical') }
    for (const win of windows) win.flashFrame(true)
    if (!Notification.isSupported()) return
    const notice = new Notification({ title: 'YARC', body: `${approval.client} wants to ${approval.action}. It waits for your answer.` })
    notice.on('click', () => this.browser.focusWindow())
    notice.show()
  }

  barState(): AgentBarState | undefined {
    if (!this.browser.state.settings.agentControl) return undefined
    const state = { clients: this.clients(), paused: this.paused, notes: this.notes.length, approval: this.approvals.current }
    return state.clients.length || state.paused || state.notes || state.approval ? state : undefined
  }

  barOp(op: AgentBarOp, from: Browser): void {
    if (op.kind === 'pause') return this.setPaused(op.paused)
    if (op.kind === 'stop') return this.stop()
    if (op.kind === 'answer') return this.approvals.answer(op.id, op.answer)
    if (op.kind === 'tell') return from === this.browser ? this.openNote() : from.toast('AI apps can’t see incognito windows')
  }

  async call(name: string, args: Record<string, unknown>, client: string, clientWaiting: () => boolean): Promise<AgentContent[]> {
    const waited = this.paused
    const servedBy = this.serving
    while (this.paused) await new Promise<void>((resolve) => this.waiting.push(resolve))
    if (servedBy !== this.serving || !clientWaiting()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
    const content = await this.toolbox.run(name, args, client, () => servedBy === this.serving && clientWaiting())
    if (!this.notes.length || !clientWaiting()) return content
    // A space may have stopped being shared since the note was written: its page details stay behind.
    const notes = this.notes.splice(0).map((note) => (note.itemId && !readableItem(this.browser.state, note.itemId) ? { text: note.text, itemId: '', url: '' } : note))
    this.browser.emitSoon()
    return [...noteBlocks(notes, waited, randomUUID()).map((text): AgentContent => ({ type: 'text', text })), ...content]
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    if (!paused) this.waiting.splice(0).forEach((resume) => resume())
    this.browser.emitAll()
  }

  addNote(itemId: ID, text: string, pick?: AgentNote['pick']): void {
    const note = text.trim().slice(0, 4000)
    if (!note) return
    if (!readableItem(this.browser.state, itemId)) {
      this.notes.push({ text: note, itemId: '', url: '' })
      return this.setPaused(false)
    }
    const url = this.browser.live.get(itemId)?.wc.getURL() ?? findItem(this.browser.state, itemId)?.item.url ?? ''
    const pointed = pick && { ref: Number(pick.ref), role: String(pick.role).slice(0, 60), name: String(pick.name).slice(0, 200) }
    this.notes.push({ text: note, itemId, url, pick: pointed })
    this.setPaused(false)
  }

  openNote(): void {
    const browser = this.browser
    const tab = browser.activeTab()
    const pane = tab && !browser.cur.peek ? browser.cur.layout.views.find((shown) => shown.id === tab.itemId && !shown.elsewhere) : undefined
    if (!tab || !pane) return browser.toast('Open a page to tell the AI app about it')
    const content = browser.cur.layout.content
    const page = { x: pane.rect.x - content.x, y: pane.rect.y - content.y, width: pane.rect.width, height: pane.rect.height }
    browser.setOverlay({ kind: 'agent-note', itemId: tab.itemId, page, readable: !!readableItem(browser.state, tab.itemId) })
  }

  async pick(x: number, y: number): Promise<AgentPick | undefined> {
    const mode = this.browser.window.overlayMode
    const tab = mode.kind === 'agent-note' && mode.readable ? this.browser.live.get(mode.itemId) : undefined
    if (!tab || tab.destroyed) return undefined
    const zoom = tab.wc.getZoomFactor()
    const picked = await elementAt(tab.wc, x / zoom, y / zoom).catch(() => undefined)
    if (!picked) return undefined
    const { box } = picked
    return { ...picked, box: { x: box.x * zoom, y: box.y * zoom, width: box.width * zoom, height: box.height * zoom } }
  }
}
