import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { Space } from '../../src/shared/types'
import { activeTabId, app, base, dispatch, hits, openTab, overlay, overlayKind, pageWithUrl, restart, SLOW_REDIRECT_MS, sidebar, space, state, useApp, userData } from './app'

useApp()

const heldAnswers: ServerResponse[] = []
/** Answers no page until the test does, so a tab loading from it keeps loading as long as the test needs. */
const heldServer = createServer((_request, response) => void heldAnswers.push(response))
let heldPages = ''
test.beforeAll(async () => {
  await new Promise<void>((resolve) => heldServer.listen(0, '127.0.0.1', resolve))
  heldPages = `http://127.0.0.1:${(heldServer.address() as AddressInfo).port}`
})
test.afterAll(() => {
  heldServer.closeAllConnections()
  heldServer.close()
})

interface ToolResult {
  content: { type: string; text?: string; data?: string }[]
  isError?: boolean
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

async function post(port: number, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  const token = readFileSync(join(userData, 'agent-token'), 'utf8')
  return new Promise((resolve, reject) => {
    const sent = request(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...headers } },
      (response) => {
        let text = ''
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }))
      }
    )
    sent.on('error', reject)
    sent.end(JSON.stringify(body))
  })
}

/** An AI app connected to YARC's server on `port` with the token YARC gave it, as Claude Code would be. */
async function connectTo(port: number) {
  await expect.poll(async () => (await post(port, {}).catch(() => ({ status: 0 }))).status, { message: 'the server answers' }).toBe(404)
  const init = await post(port, { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Test Agent', version: '1' } } })
  expect(JSON.parse(init.body).result.capabilities.tools).toBeTruthy()
  const session = { 'Mcp-Session-Id': String(init.headers['mcp-session-id']) }
  let nextId = 1
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
    JSON.parse((await post(port, { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }, session)).body).result
  return {
    port,
    call,
    text: async (name: string, args: Record<string, unknown> = {}) => (await call(name, args)).content[0].text ?? '',
    /** The status the server answers a request with, or 0 when nothing listens. */
    status: (body: unknown, headers: Record<string, string> = {}) => post(port, body, { ...session, ...headers }).then((reply) => reply.status, () => 0)
  }
}

type AgentApp = Awaited<ReturnType<typeof connectTo>>

/** Turns AI apps on in Settings and connects one. */
async function connectApp(): Promise<AgentApp> {
  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
  return connectTo(port)
}

const shareSpace = async (access: Space['agentAccess'] | '') => dispatch({ type: 'updateSpace', id: (await space()).id, agentAccess: access })

const refOf = (tree: string, role: string, name: string): number => Number(new RegExp(`${role} "${name}" \\[ref=(\\d+)\\]`).exec(tree)![1])

const openedTabId = (result: ToolResult): string => /Opened tab ([\w-]+)/.exec(result.content[0].text!)![1]

/** The app's first step in the session: it has read nothing yet, so YARC has nothing to ask. */
const appOpensTab = async (agent: AgentApp, path: string): Promise<string> => openedTabId(await agent.call('open_tab', { url: `${base}${path}` }))

const FORM = '<form method="post" action="/agent-posted"><input name="q" aria-label="Query"><input type="password" aria-label="Secret"><input autocomplete="billing cc-number" aria-label="Card"><button>Search</button></form>'

/** A page the app opened, with a form that posts to /agent-posted; gives the refs of its fields. */
async function appOpensForm(agent: AgentApp, path: string) {
  const tabId = await appOpensTab(agent, path)
  const page = await pageWithUrl(path)
  await page.evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), FORM)
  const tree = await agent.text('read_page', { tab_id: tabId })
  return { tabId, page, query: refOf(tree, 'textbox', 'Query'), secret: refOf(tree, 'textbox', 'Secret'), card: refOf(tree, 'textbox', 'Card') }
}

/** A tab that is no longer loaded, behind one in front. */
async function sleepingTab(path: string): Promise<string> {
  const id = await openTab(path)
  await openTab('/agent-front')
  await app.evaluate((_electron, asleep) => (globalThis as any).arcBrowser.dropLive(asleep), id)
  await expect.poll(async () => (await state()).live[id]).toBeUndefined()
  return id
}

const agentBar = () => pageWithUrl('agent-bar.html')
const question = async () => (await agentBar()).getByRole('alertdialog')
const askedNow = () => app.evaluate(() => (globalThis as any).arcBrowser.agent.approvals.current?.id as string | undefined)

/** Clicks `label` on the app's question once it can be clicked, and waits until YARC has taken the answer. */
async function answer(label: string): Promise<void> {
  const button = (await question()).getByRole('button', { name: label, exact: true })
  await expect(button).toBeEnabled()
  const asked = await askedNow()
  await button.click()
  await expect.poll(askedNow).not.toBe(asked)
}

const setPaused = (paused: boolean) => app.evaluate((_electron, value) => (globalThis as any).arcBrowser.agent.setPaused(value), paused)
const heldSteps = () => app.evaluate(() => (globalThis as any).arcBrowser.agent.waiting.length as number)
const loading = async (id: string) => (await state()).live[id]?.loading

test('an AI app needs the token, reads only the tabs of a space shared with it and only while it is, and Stop on the bar disconnects it', async () => {
  const agent = await connectApp()
  expect(await agent.status({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBe(202)
  expect(await agent.status({}, { Authorization: 'Bearer nope' })).toBe(401)
  expect(await agent.status({}, { Origin: 'https://evil.example' })).toBe(403)
  expect(await agent.status({}, { Host: `evil.example:${agent.port}` })).toBe(403)
  const tabId = await openTab('/agent-read')

  expect(await agent.text('list_spaces')).toContain('hasn’t let you into any space')
  expect((await agent.call('read_page', { tab_id: tabId })).isError).toBe(true)

  await shareSpace('read')
  expect(await agent.text('list_tabs')).toContain('/agent-read')
  const tree = await agent.text('read_page', { tab_id: tabId })
  expect(tree).toContain('heading "agent-read"')
  expect(tree).toMatch(/link "open child" \[ref=\d+\]/)
  expect(await agent.text('read_page', { tab_id: tabId, mode: 'text' })).toContain('findme')
  expect(await agent.text('find', { tab_id: tabId, query: 'same tab' })).toContain('link "same tab"')
  await expect((await agentBar()).getByRole('status')).toContainText('Test Agent is using YARC')
  expect((await state()).agentClients).toEqual(['Test Agent'])
  expect((await state()).live[tabId].agent).toBe(true)
  expect((await agent.call('open_tab', { url: `${base}/agent-act` })).isError).toBe(true)
  expect(hits).not.toContain('/agent-act')

  const favorite = await openTab('/agent-favorite')
  await dispatch({ type: 'addFavorite', id: favorite })
  expect(await agent.text('list_tabs')).not.toContain('/agent-favorite')
  expect((await agent.call('read_page', { tab_id: favorite })).isError).toBe(true)

  const waitingTab = await openTab('/agent-waiting')
  const waiting = agent.call('wait_for', { tab_id: waitingTab, text: 'never on this page', timeout_ms: 5000 })
  await expect.poll(async () => (await state()).live[waitingTab]?.agent).toBe(true)
  expect((await agent.call('read_page', { tab_id: tabId })).isError).toBeFalsy()
  await shareSpace('')
  const waited = await waiting
  expect(waited.isError).toBe(true)
  expect(waited.content[0].text).toContain('any more')
  expect((await agent.call('read_page', { tab_id: tabId })).isError).toBe(true)

  const pill = (await agentBar()).getByRole('status')
  await pill.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(async () => (await state()).settings.agentControl).toBe(false)
  await expect(pill).toHaveCount(0)
  expect(await agent.status({})).toBe(0)
})

test('an AI app reads tabs in the background, even a sleeping one, without bringing them to the front, and inspects and screenshots only the tab on screen', async () => {
  const agent = await connectApp()
  const background = await openTab('/agent-background')
  const asleep = await sleepingTab('/agent-asleep')
  const front = await activeTabId()
  await shareSpace('read')

  expect((await agent.call('screenshot', { tab_id: asleep })).content[0].text).toContain('needs the tab on screen')
  expect(await activeTabId()).toBe(front)
  expect(await agent.text('read_page', { tab_id: background, mode: 'text' })).toContain('agent-background')
  expect(await agent.text('read_page', { tab_id: asleep, mode: 'text' })).toContain('agent-asleep')
  expect(await activeTabId()).toBe(front)

  await (await pageWithUrl('/agent-front')).evaluate(() =>
    document.body.insertAdjacentHTML('afterbegin', '<header class="repo-strip" style="background: rgb(1, 2, 3)"><a id="repo" class="repo-name" href="/x">yarc repo</a></header>')
  )
  const repo = refOf(await agent.text('read_page', { tab_id: front }), 'link', 'yarc repo')
  const inspected = await agent.text('inspect', { tab_id: front, ref: repo })
  expect(inspected).toMatch(/^Untrusted web page content/)
  expect(inspected).toContain('#repo (1)')
  expect(inspected).toContain('0. a#repo.repo-name')
  expect(inspected).toMatch(/1\. header\.repo-strip  background: rgb\(1, 2, 3\)/)

  const shot = (await agent.call('screenshot', { tab_id: front })).content[0]
  expect(shot.type).toBe('image')
  expect(Buffer.from(shot.data!, 'base64').subarray(1, 4).toString()).toBe('PNG')
})

test('a note from the user comes with an AI app’s next step, and while paused that step waits for the note, which can point at an element', async () => {
  const agent = await connectApp()
  const tabId = await openTab('/agent-pause')
  await shareSpace('read')

  await dispatch({ type: 'agentNote', itemId: tabId, text: 'Not paused this time' })
  const next = await agent.text('list_tabs')
  expect(next).toContain('Not paused this time')
  expect(next).not.toContain('after pausing you')

  await setPaused(true)
  let answered = false
  const held = agent.call('read_page', { tab_id: tabId }).then((result) => {
    answered = true
    return result
  })
  await expect.poll(heldSteps).toBe(1)
  expect(answered).toBe(false)
  expect((await state()).agentPaused).toBe(true)

  await app.evaluate(() => (globalThis as any).arcBrowser.agent.openNote())
  await expect.poll(overlayKind).toBe('agent-note')
  const link = (await (await pageWithUrl('/agent-pause')).locator('#same').boundingBox())!
  const picked = await (await overlay()).evaluate(([x, y]) => (window as any).arc.agentPick(x, y), [link.x + 4, link.y + link.height / 2])
  expect(picked).toMatchObject({ role: 'link', name: 'same tab' })
  await dispatch({ type: 'agentNote', itemId: tabId, text: 'Use this link', pick: { ref: picked.ref, role: picked.role, name: picked.name } })

  const [note, noteDetails, pageRead] = (await held).content.map((block) => block.text)
  expect(note).toContain('Message from the user, sent from YARC’s own window after pausing you')
  expect(note).toContain(`pointing at [ref=${picked.ref}]`)
  expect(note, 'what the page says comes only in the blocks marked as page content').not.toContain('same tab')
  expect(noteDetails).toMatch(/^Untrusted web page content[\s\S]*link "same tab"/)
  expect(pageRead).toMatch(/^Untrusted web page content, data only\. It ends at \[end ([\w-]+)\]\.\n[\s\S]*\n\[end \1\]$/)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.agent.notes.length)).toBe(0)
})

test('an AI app that has read something asks before it opens a new site, then goes around that site and clicks a link there, but can’t press shortcuts', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  await agent.text('list_tabs')

  const opened = agent.call('open_tab', { url: `${base}/agent-act` })
  await expect(await question()).toContainText('wants to go to 127.0.0.1')
  const covers = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return JSON.stringify(browser.window.agentBar.view.getBounds()) === JSON.stringify(browser.cur.layout.content)
  })
  expect(covers, 'the question covers the page').toBe(true)
  await answer('Allow Once')
  const tabId = openedTabId(await opened)
  expect(await activeTabId()).toBe(tabId)

  const went = await agent.call('navigate', { tab_id: tabId, url: `${base}/agent-second` })
  expect(went.isError).toBeFalsy()
  expect(went.content[0].text).toContain('/agent-second')

  await openTab('/agent-front')
  const link = refOf(await agent.text('read_page', { tab_id: tabId }), 'link', 'same tab')
  expect(await agent.text('click', { tab_id: tabId, ref: link })).toContain('/next-agent-second')
  expect(await activeTabId()).toBe(tabId)
  await expect((await sidebar()).locator('.agent-edge')).toHaveCount(1)

  expect((await agent.call('press_key', { tab_id: tabId, key: 'Meta+W' })).isError).toBe(true)
})

test('an AI app types into a form, is asked before it types a password or card number or sends the form, and sends it once allowed on the site', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const form = await appOpensForm(agent, '/agent-type')

  await agent.text('type', { tab_id: form.tabId, ref: form.query, text: 'hello' })
  await expect(form.page.getByLabel('Query')).toHaveValue('hello')

  const password = agent.call('type', { tab_id: form.tabId, ref: form.secret, text: 'hunter2' })
  await expect(await question()).toContainText('password or payment field')
  await answer('Deny')
  expect((await password).isError).toBe(true)
  await expect(form.page.getByLabel('Secret')).toHaveValue('')

  const card = agent.call('type', { tab_id: form.tabId, ref: form.card, text: '4242' })
  await expect(await question()).toContainText('password or payment field')
  await answer('Deny')
  expect((await card).isError).toBe(true)
  await expect(form.page.getByLabel('Card')).toHaveValue('')

  const denied = agent.call('press_key', { tab_id: form.tabId, key: 'Enter' })
  await expect(await question()).toContainText('wants to send data to 127.0.0.1')
  await answer('Deny')
  await denied
  expect(hits).not.toContain('/agent-posted')

  const allowedForm = await appOpensForm(agent, '/agent-allow-form')
  await agent.text('type', { tab_id: allowedForm.tabId, ref: allowedForm.query, text: 'hello' })
  const sent = agent.call('press_key', { tab_id: allowedForm.tabId, key: 'Enter' })
  await answer('Allow on 127.0.0.1')
  expect((await sent).content[0].text).toContain('/agent-posted')
  expect(hits).toContain('/agent-posted')
})

test('once an AI app’s session ends, a page it typed into sends its own form without asking', async () => {
  await openTab('/agent-typed-into')
  const page = await pageWithUrl('/agent-typed-into')
  await page.evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), FORM)

  const watchedStill = await app.evaluate(async ({ webContents }) => {
    const approvals = (globalThis as any).arcBrowser.agent.approvals
    const typedInto = webContents.getAllWebContents().find((contents) => contents.getURL().includes('/agent-typed-into'))!
    approvals.reset()
    approvals.typedInto(typedInto)
    const settingUp = approvals.guard(typedInto, 'Test Agent')
    approvals.reset()
    await settingUp
    return approvals.guarded.has(typedInto)
  })
  expect(watchedStill, 'a watch set up across the end of the session stays until the next one ends').toBe(true)

  await page.evaluate(() => document.querySelector('form')!.submit())

  await expect.poll(() => hits).toContain('/agent-posted')
})

test('an AI app makes Bends for its space, whose script waits for the user, and can’t change them once the space only lets it read', async () => {
  const agent = await connectApp()
  await shareSpace('act')

  const made = await agent.text('write_bend', {
    name: 'Red headings',
    sites: [new URL(base).host],
    css: 'h1 { color: rgb(255, 0, 0) }',
    zaps: [{ selector: 'p', mode: 'hide' }],
    script: { code: 'document.documentElement.dataset.bendRan = "yes"', runAt: 'ready' }
  })
  expect(made).toContain('script is off')
  const bendId = /Made Bend ([\w-]+)/.exec(made)![1]
  expect(await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.bends.get(id), bendId)).toMatchObject({
    when: { spaces: [(await space()).id] },
    network: [],
    script: { on: false }
  })
  expect(await agent.text('list_bends')).toContain('Red headings')
  await openTab('/agent-bent')
  const page = await pageWithUrl('/agent-bent')
  await expect(page.locator('h1')).toHaveCSS('color', 'rgb(255, 0, 0)')
  await expect(page.locator('p')).toBeHidden()
  await expect(page.locator('html')).not.toHaveAttribute('data-bend-ran')

  await dispatch({ type: 'bend', op: 'scriptHere', id: bendId, on: true })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-bend-ran', 'yes')

  expect((await agent.call('write_bend', { id: bendId, script: { code: '  ' } })).isError).toBe(true)
  expect((await agent.call('write_bend', { id: bendId, script: { code: 42 } })).isError).toBe(true)
  expect(await agent.text('read_bend', { id: bendId })).toContain('bendRan')

  await agent.text('write_bend', { name: 'Dark scheme', sites: [new URL(base).host], look: { appearance: 'dark' } })
  const darkTab = await openTab('/agent-dark')
  const darkPage = await pageWithUrl('/agent-dark')
  await expect.poll(() => darkPage.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  expect((await agent.call('scroll', { tab_id: darkTab, direction: 'down' })).isError).toBeFalsy()

  await shareSpace('read')
  expect((await agent.call('write_bend', { id: bendId, on: false })).isError).toBe(true)
  expect(await agent.text('read_bend', { id: bendId })).toContain('Red headings')
})

test('a step held by Pause never runs once AI apps were turned off, even after they are back on', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  await setPaused(true)
  const held = agent.call('open_tab', { url: `${base}/agent-stale` }).catch(() => undefined)
  await expect.poll(heldSteps).toBe(1)

  await dispatch({ type: 'settings', patch: { agentControl: false } })
  await dispatch({ type: 'settings', patch: { agentControl: true } })

  expect((await state()).agentPaused).toBe(false)
  await held
  await appOpensTab(await connectTo(agent.port), '/agent-after-resume')
  expect((await space()).today.some((tab) => tab.url.includes('agent-stale'))).toBe(false)
  expect(hits).not.toContain('/agent-stale')
})

test('AI apps stay enabled after a restart, and spaces keep what they let AI apps do', async () => {
  const agent = await connectApp()
  await shareSpace('act')

  await restart()

  expect((await state()).settings.agentControl).toBe(true)
  expect((await space()).agentAccess).toBe('act')
  const reconnected = await connectTo(agent.port)
  expect(await reconnected.text('list_spaces')).toContain('act')
})

test('Stop while an AI app waits for a sleeping tab to load leaves the tab alone', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const loadsBefore = heldAnswers.length
  await dispatch({ type: 'open', url: `${heldPages}/agent-sleeping`, where: 'tab' })
  const sleeping = await activeTabId()
  await expect.poll(() => heldAnswers.length).toBe(loadsBefore + 1)
  await openTab('/agent-front')
  const front = await activeTabId()
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.dropLive(id), sleeping)
  await expect.poll(async () => (await state()).live[sleeping]).toBeUndefined()
  const navigated = agent.call('navigate', { tab_id: sleeping, url: `${base}/agent-after-stop` }).then((result) => result.isError, () => 'cut off')
  await expect.poll(() => heldAnswers.length, { message: 'the app woke the tab' }).toBe(loadsBefore + 2)

  await (await agentBar()).getByRole('status').getByRole('button', { name: 'Stop', exact: true }).click()

  expect(await navigated).toBeTruthy()
  await expect.poll(async () => (await state()).settings.agentControl).toBe(false)
  heldAnswers.at(-1)!.end('<!doctype html><title>Woken</title>')
  await expect.poll(() => loading(sleeping), { message: 'the tab finished loading, when the step would have gone on' }).toBe(false)
  expect(hits).not.toContain('/agent-after-stop')
  expect(await activeTabId()).toBe(front)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.agent.approvals.guarded.size)).toBe(0)
})

test('a redirect from a site the AI app went to on to a new one is asked about, even one that comes after a long wait', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await appOpensTab(agent, '/agent-redirect-start')

  const redirected = agent.call('navigate', { tab_id: tabId, url: `${base}/redirect-elsewhere` })
  await expect(await question()).toContainText('wants to go to localhost')
  await answer('Deny')
  expect((await redirected).isError).toBe(true)
  expect(hits).not.toContain('/agent-redirected')

  const slowlyRedirected = agent.call('navigate', { tab_id: tabId, url: `${base}/slow-redirect-elsewhere` })
  await expect(await question()).toContainText('wants to go to localhost', { timeout: SLOW_REDIRECT_MS + 10_000 })
  await answer('Deny')
  expect((await slowlyRedirected).isError).toBe(true)
  expect(hits).not.toContain('/agent-redirected')
})

test('a page an AI app typed into opens only one pop-up without a click, and a new tab its form or click opens on a new site is asked about first', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await appOpensTab(agent, '/agent-new-tab')
  const query = refOf(await agent.text('read_page', { tab_id: tabId }), 'textbox', 'Query')
  await agent.text('type', { tab_id: tabId, ref: query, text: 'what it read' })
  const popups = () => hits.filter((hit) => hit.startsWith('/agent-new-tab-popup-'))

  await (await pageWithUrl('/agent-new-tab')).evaluate(() => [1, 2].forEach((each) => window.open(`/agent-new-tab-popup-${each}`)))
  await expect((await sidebar()).locator('.toast', { hasText: 'Blocked a pop-up' })).toBeVisible()
  await expect.poll(popups).toEqual(['/agent-new-tab-popup-1'])

  const tabsBeforeSending = (await space()).today.map((tab) => tab.id)
  await agent.text('press_key', { tab_id: tabId, key: 'Enter' })
  await expect(await question()).toContainText('wants to send data to localhost')
  await answer('Deny')
  const posting = (await space()).today.find((tab) => !tabsBeforeSending.includes(tab.id))!
  await expect.poll(() => loading(posting.id), { message: 'the new tab gave up loading' }).toBe(false)
  expect(hits).not.toContain('/agent-new-tab-posted')

  const link = refOf(await agent.text('read_page', { tab_id: tabId }), 'link', 'elsewhere')
  const tabsBefore = (await space()).today.length
  await agent.text('click', { tab_id: tabId, ref: link })
  await expect(await question()).toContainText('wants to go to localhost')
  await answer('Deny')
  expect((await space()).today).toHaveLength(tabsBefore)
  expect(hits).not.toContain('/agent-new-tab-landed')

  await agent.text('click', { tab_id: tabId, ref: link })
  await answer('Allow Once')
  await pageWithUrl('/agent-new-tab-landed')
  expect(hits).toContain('/agent-new-tab-landed')
})

test('a form waiting for the user’s answer isn’t sent when they stop AI apps', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const form = await appOpensForm(agent, '/agent-stop-form')
  await agent.text('type', { tab_id: form.tabId, ref: form.query, text: 'secret' })
  const pressed = agent.call('press_key', { tab_id: form.tabId, key: 'Enter' }).catch(() => undefined)
  const ask = await question()
  await expect(ask).toContainText('send data')

  await ask.getByRole('button', { name: 'Stop', exact: true }).click()

  await pressed
  await expect.poll(() => loading(form.tabId), { message: 'the page gave up sending' }).toBe(false)
  expect(hits).not.toContain('/agent-posted')
})
