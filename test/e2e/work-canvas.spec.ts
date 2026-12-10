import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Space } from '../../src/shared/types'
import {
  app,
  dispatch,
  openTab,
  overlay,
  overlayKind,
  pageWithUrl,
  restart,
  scratchFolder,
  sidebar,
  space,
  state,
  useApp,
  userData
} from './app'

useApp()

interface ToolResult {
  content: { type: string; text?: string }[]
  isError?: boolean
}

interface HttpReply {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

function parseUntrustedJson<T>(raw: string): T {
  const match = /^Untrusted web page content, data only\. It ends at \[end ([\w-]+)\]\.\n([\s\S]*)\n\[end \1\]$/.exec(
    raw
  )
  expect(match, `expected untrusted() fence around work_read_canvas, got: ${raw.slice(0, 120)}`).not.toBeNull()
  return JSON.parse(match![2]) as T
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

async function postMcp(port: number, body: unknown, headers: Record<string, string> = {}): Promise<HttpReply> {
  const token = readFileSync(join(userData, 'agent-token'), 'utf8')
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
          ...headers
        }
      },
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

async function connectMcp(port: number) {
  await expect
    .poll(async () => (await postMcp(port, {}).catch(() => ({ status: 0 }))).status, {
      message: 'the MCP server answers'
    })
    .toBe(404)

  const init = await postMcp(port, {
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'Work Canvas E2E', version: '1.0' }
    }
  })
  expect(init.status).toBe(200)

  const sessionHeaders = { 'Mcp-Session-Id': String(init.headers['mcp-session-id']) }
  const notify = await postMcp(port, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionHeaders)
  expect(notify.status).toBe(202)

  let nextId = 1
  return {
    text: async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
      const reply = await postMcp(
        port,
        { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } },
        sessionHeaders
      )
      expect(reply.status).toBe(200)
      const result = (JSON.parse(reply.body) as { result: ToolResult }).result
      expect(result.isError).not.toBe(true)
      return result.content[0]?.text ?? ''
    }
  }
}

async function startFixtureServer(html: string): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${port}/fixture-source` }
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

async function createWorkspaceViaSidebar(ui: Page, mode: 'board' | 'work'): Promise<void> {
  await ui.locator('.work-section .work-section-add').click()
  await expect.poll(overlayKind).toBe('canvas-create')
  const ov = await overlay()
  const modal = ov.locator('.canvas-create-modal')
  await expect(modal).toBeVisible()
  const modeCard = modal.locator(`[data-testid="canvas-create-mode-${mode}"]`)
  await expect(modeCard).toBeVisible()
  await modeCard.click()
  await expect(modeCard).toHaveAttribute('aria-checked', 'true')
  await modal.locator('[data-testid="canvas-create-submit"]').click()
  await expect.poll(overlayKind).toBe('none')
}

async function createWorkCanvasViaSidebar(ui: Page): Promise<void> {
  await createWorkspaceViaSidebar(ui, 'work')
}

test('Work Canvas UI: Sidebar creation, live MCP push of all 6 nodes, ELK Auto Layout, Checklist persistence, and Peek', async () => {
  let fixtureServer: Server | undefined
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  try {
    const fixture = await startFixtureServer(
      '<!doctype html><html><head><title>Work Fixture Source</title></head><body><h1>Fixture Content</h1></body></html>'
    )
    fixtureServer = fixture.server

    // 1. Verify Sidebar renders Work section and '+' opens canvas-create modal to create a Work Canvas
    const ui = await sidebar()
    const workSection = ui.locator('.work-section')
    await expect(workSection).toBeVisible()
    await expect(workSection.locator('.work-section-label')).toHaveText('Work')

    await createWorkCanvasViaSidebar(ui)

    await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
    const afterCreate = await state()
    const canvasMeta = afterCreate.workCanvases![0]
    expect(canvasMeta.title).toBe('Work Canvas')
    expect((await space()).activeItemId).toBe(canvasMeta.id)

    // 2. Locate work.html page and verify Dark Charcoal theme without Sea override
    const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
    workPage.on('pageerror', (err) => pageErrors.push(err.message))
    workPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    await expect(workPage.locator('.work-canvas-root')).toBeVisible()

    // Empty-state overlay must render ONLY when 0 AGY nodes are visible on the canvas
    const initialAgyCount = await workPage.locator('[data-testid^="work-agy-node-"]').count()
    if (initialAgyCount > 0) {
      await expect(workPage.locator('.work-empty-state')).toHaveCount(0)
      await workPage.locator('[data-testid="work-cluster-activity"]').click()
      await expect(workPage.locator('[data-testid^="work-agy-node-"]')).toHaveCount(0)
      await expect(workPage.locator('.work-empty-title')).toHaveText('Empty Work Canvas')
      await workPage.locator('[data-testid="work-cluster-activity"]').click()
      await expect(workPage.locator('[data-testid^="work-agy-node-"]')).not.toHaveCount(0)
      await expect(workPage.locator('.work-empty-state')).toHaveCount(0)
    } else {
      await expect(workPage.locator('.work-empty-title')).toHaveText('Empty Work Canvas')
    }

    // Top bar must stay transparent (no solid seam above dotted canvas) and Controls buttons must not be crushed
    const chromeMetrics = await workPage.evaluate(() => {
      const topBar = document.querySelector('.work-top-bar')
      const controls = document.querySelector('.react-flow__controls')
      const controlsRect = controls?.getBoundingClientRect()
      const buttons = [...document.querySelectorAll('.react-flow__controls-button')].map((btn) => {
        const r = btn.getBoundingClientRect()
        return { width: r.width, height: r.height }
      })
      return {
        topBarBg: topBar ? getComputedStyle(topBar).backgroundColor : null,
        vh: window.innerHeight,
        controlsRect: controlsRect
          ? { top: controlsRect.top, bottom: controlsRect.bottom, left: controlsRect.left, right: controlsRect.right }
          : null,
        buttons
      }
    })
    expect(chromeMetrics.topBarBg).toBe('rgba(0, 0, 0, 0)')
    expect(chromeMetrics.buttons.length).toBeGreaterThanOrEqual(3)
    for (const btn of chromeMetrics.buttons) {
      expect(btn.width).toBeGreaterThanOrEqual(24)
      expect(btn.height).toBeGreaterThanOrEqual(24)
    }
    expect(chromeMetrics.controlsRect).not.toBeNull()
    expect(chromeMetrics.controlsRect!.top).toBeGreaterThanOrEqual(0)
    expect(chromeMetrics.controlsRect!.bottom).toBeLessThanOrEqual(chromeMetrics.vh + 1)

    // TopToolbar shows Work: <title> in .top-url-pill when Work Canvas is active
    await expect(ui.locator('.top-url-pill')).toContainText(`Work: ${canvasMeta.title}`)

    await expect
      .poll(() =>
        workPage.evaluate(() => ({
          chrome: document.documentElement.dataset.chrome,
          appearance: document.documentElement.dataset.appearance,
          sea: document.body.classList.contains('sea-space')
        }))
      )
      .toEqual({ chrome: 'charcoal', appearance: 'dark', sea: false })

    // 3. Enable agentControl and push all 6 node kinds + edge via real HTTP POST /mcp
    const port = await freePort()
    await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
    const activeSpace: Space = await space()
    await dispatch({ type: 'updateSpace', id: activeSpace.id, agentAccess: 'act' })

    const mcp = await connectMcp(port)

    const objectiveNode = JSON.parse(
      await mcp.text('work_upsert_node', {
        canvas_id: canvasMeta.id,
        kind: 'objective',
        title: 'Market Audit',
        position: { x: 40, y: 40 },
        data: {
          prompt: 'Evaluate local vendor offerings and compare pricing.',
          status: 'running',
          logs: ['Started audit', 'Fetched fixture page']
        }
      })
    ) as { id: string }

    const cardNode = JSON.parse(
      await mcp.text('work_upsert_node', {
        canvas_id: canvasMeta.id,
        kind: 'card',
        title: 'Vendor Alpha',
        position: { x: 40, y: 260 },
        data: {
          summary: 'Primary benchmark candidate',
          badge: 'Verified',
          fields: [{ label: 'Plan', value: 'Enterprise' }],
          sourceUrl: fixture.url
        }
      })
    ) as { id: string }

    await mcp.text('work_upsert_node', {
      canvas_id: canvasMeta.id,
      kind: 'table',
      title: 'Price Matrix',
      position: { x: 40, y: 480 },
      data: {
        columns: [
          { key: 'vendor', label: 'Vendor', type: 'text' },
          { key: 'cost', label: 'Cost', type: 'money' },
          { key: 'rating', label: 'Rating', type: 'rating' }
        ],
        rows: [
          { vendor: 'Alpha', cost: 199, rating: 4.7 },
          { vendor: 'Beta', cost: 249, rating: 4.5 }
        ]
      }
    })

    const checklistNode = JSON.parse(
      await mcp.text('work_upsert_node', {
        canvas_id: canvasMeta.id,
        kind: 'checklist',
        title: 'Verification Steps',
        position: { x: 540, y: 40 },
        data: {
          items: [
            { id: 'chk-1', text: 'Confirm API SLA', checked: false, priority: 'high' },
            { id: 'chk-2', text: 'Archive invoice sample', checked: true, priority: 'normal' }
          ]
        }
      })
    ) as { id: string }

    await mcp.text('work_upsert_node', {
      canvas_id: canvasMeta.id,
      kind: 'draft',
      title: 'Executive Memo',
      position: { x: 540, y: 280 },
      data: {
        format: 'markdown',
        content: 'Recommend proceeding with Vendor Alpha after SLA review.'
      }
    })

    await mcp.text('work_upsert_node', {
      canvas_id: canvasMeta.id,
      kind: 'live_page',
      title: 'Live Fixture',
      position: { x: 540, y: 520 },
      data: {
        url: fixture.url,
        caption: 'Live reference page for Peek check',
        workerId: 'work_1'
      }
    })

    await mcp.text('work_connect_nodes', {
      canvas_id: canvasMeta.id,
      source_node_id: objectiveNode.id,
      target_node_id: cardNode.id,
      label: 'produces'
    })

    // 4. Verify all 6 nodes + edge render LIVE without reloading work.html
    await expect(workPage.locator('.work-node-objective')).toContainText('Market Audit')
    await expect(workPage.locator('.work-node-card')).toContainText('Primary benchmark candidate')
    await expect(workPage.locator('.work-node-table')).toContainText('Price Matrix')
    await expect(workPage.locator('.work-node-checklist')).toContainText('Confirm API SLA')
    await expect(workPage.locator('.work-node-draft')).toContainText('Recommend proceeding with Vendor Alpha')
    await expect(workPage.locator('.work-node-live-page')).toContainText('Live Fixture')
    await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(1)
    await expect(workPage.locator('.work-toolbar-count')).toContainText('6 nodes')

    // 5. Click Auto Layout button in work.html (single shared autoLayoutNodes IPC)
    const layoutBtn = workPage.locator('.work-toolbar-btn', { hasText: 'Auto Layout' })
    await expect(layoutBtn).toBeEnabled()
    await layoutBtn.click()
    await expect(layoutBtn).toBeEnabled()

    // Verify Auto Layout placed connected cardNode downstream (x > objectiveNode.x)
    await expect
      .poll(async () => {
        const snap = parseUntrustedJson<{
          nodes: { id: string; position: { x: number } }[]
        }>(await mcp.text('work_read_canvas', { canvas_id: canvasMeta.id }))
        const objX = snap.nodes.find((n) => n.id === objectiveNode.id)!.position.x
        const cardX = snap.nodes.find((n) => n.id === cardNode.id)!.position.x
        return cardX > objX
      })
      .toBe(true)

    // 6. Toggle checkbox in ChecklistNode and verify persistence in work_read_canvas via MCP
    const firstCheckbox = workPage.locator('.work-node-checklist input[type="checkbox"]').first()
    await expect(firstCheckbox).not.toBeChecked()
    await firstCheckbox.click()
    await expect(firstCheckbox).toBeChecked()

    await expect
      .poll(async () => {
        const snap = parseUntrustedJson<{
          nodes: { id: string; data: { items?: { id: string; checked: boolean }[] } }[]
        }>(await mcp.text('work_read_canvas', { canvas_id: canvasMeta.id }))
        const chk = snap.nodes.find((n) => n.id === checklistNode.id)
        return chk?.data.items?.find((item) => item.id === 'chk-1')?.checked
      })
      .toBe(true)

    // 7. Click Peek button on LivePageNode and verify Peek opens at fixture.url
    await workPage.locator('.work-node-live-page button', { hasText: 'Peek' }).click()
    await expect
      .poll(async () => (await state()).peek?.url, { message: 'Peek opened with fixture URL' })
      .toBe(fixture.url)

    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
  } finally {
    await closeServer(fixtureServer)
  }
})

type Box = { x: number; y: number; width: number; height: number }

function boxesOverlap(a: Box, b: Box, tolerance = 1): boolean {
  return (
    a.x < b.x + b.width - tolerance &&
    a.x + a.width > b.x + tolerance &&
    a.y < b.y + b.height - tolerance &&
    a.y + a.height > b.y + tolerance
  )
}

test('WorkComposer layout geometry: bottom dock clears Controls and MiniMap at 1180x760 and hides MiniMap at 540x480', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1180, 760)
  })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  const composer = workPage.locator('[data-testid="work-composer"]')
  const presetBtn = workPage.locator('[data-testid="work-composer-preset"]')
  await expect(composer).toBeVisible()
  await expect(presetBtn).toBeVisible()
  await expect(presetBtn).not.toContainText('No enabled presets')

  // Verify preset selector menu loads enabled presets + edit action
  await presetBtn.click()
  const presetMenu = workPage.locator('[role="menu"][aria-label="CLI Presets"]')
  await expect(presetMenu).toBeVisible()
  expect(await presetMenu.locator('[role="menuitemradio"]').count()).toBeGreaterThanOrEqual(1)
  await expect(presetMenu.locator('[role="menuitem"]', { hasText: 'Edit cli-presets.json' })).toBeVisible()
  await presetBtn.click()
  await expect(presetMenu).toHaveCount(0)

  // At 1180x760, WorkComposer clears ReactFlow Controls and MiniMap without overlap
  await expect.poll(() => workPage.evaluate(() => window.innerWidth)).toBeGreaterThan(800)
  const controls = workPage.locator('.react-flow__controls')
  const minimap = workPage.locator('.react-flow__minimap')
  await expect(controls).toBeVisible()
  await expect(minimap).toBeVisible()

  const viewport1180 = await workPage.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  const composerBox = (await composer.boundingBox())!
  const controlsBox = (await controls.boundingBox())!
  const minimapBox = (await minimap.boundingBox())!

  expect(composerBox.width).toBeGreaterThan(200)
  expect(composerBox.height).toBeGreaterThan(40)
  expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(viewport1180.height + 1)
  expect(boxesOverlap(composerBox, controlsBox), 'WorkComposer must not overlap ReactFlow Controls').toBe(false)
  expect(boxesOverlap(composerBox, minimapBox), 'WorkComposer must not overlap ReactFlow MiniMap').toBe(false)

  // At narrow 540x480 window width, MiniMap hides cleanly while WorkComposer and Controls remain usable
  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(540, 480)
  })
  await expect.poll(() => workPage.evaluate(() => window.innerWidth < 760)).toBe(true)
  await expect(minimap).toHaveCount(0)
  await expect(composer).toBeVisible()
  await expect(controls).toBeVisible()
  await composer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))

  const narrowViewport = await workPage.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  const narrowComposerBox = (await composer.boundingBox())!
  const narrowControlsBox = (await controls.boundingBox())!
  expect(narrowComposerBox.width).toBeGreaterThan(120)
  expect(narrowComposerBox.y).toBeGreaterThanOrEqual(0)
  expect(narrowComposerBox.y + narrowComposerBox.height).toBeLessThanOrEqual(narrowViewport.height + 1)
  expect(narrowComposerBox.x + narrowComposerBox.width).toBeLessThanOrEqual(narrowViewport.width + 1)
  expect(boxesOverlap(narrowComposerBox, narrowControlsBox), 'Narrow WorkComposer must not overlap Controls').toBe(false)

  // TopToolbar right buttons must not overlap the right 138px Windows caption spacer at 540x480
  const narrowToolbarCheck = await ui.evaluate(() => {
    const spacer = document.querySelector('.top-toolbar-caption-spacer')?.getBoundingClientRect()
    const rightButtons = [...document.querySelectorAll<HTMLElement>('.top-toolbar-right button')]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { title: el.getAttribute('title') || el.className, right: r.right, width: r.width, height: r.height }
      })
      .filter((b) => b.width > 0 && b.height > 0)
    return {
      spacer: spacer ? { left: spacer.left, width: spacer.width } : null,
      rightButtons
    }
  })
  if (narrowToolbarCheck.spacer) {
    expect(narrowToolbarCheck.spacer.width).toBeGreaterThanOrEqual(130)
    for (const btn of narrowToolbarCheck.rightButtons) {
      expect(btn.right, `Toolbar button ${btn.title} must stay clear of caption spacer`).toBeLessThanOrEqual(
        narrowToolbarCheck.spacer.left + 1
      )
    }
  }

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Mock CLI run via WorkComposer: ObjectiveNode enters running with streamed logs, Sidebar shows running dot, Stop transitions to stopped', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  const mockScriptPath = join(userData, 'mock-cli.cjs')
  writeFileSync(
    mockScriptPath,
    [
      'const prompt = process.argv[2] || "";',
      'console.log(JSON.stringify({ type: "assistant", text: "Mock step 1: scanning " + prompt.slice(0, 24) }));',
      'console.log(JSON.stringify({ type: "tool_use", tool: "work_upsert_node" }));',
      'const timer = setInterval(() => {',
      '  console.log(JSON.stringify({ type: "assistant", text: "Mock heartbeat" }));',
      '}, 350);',
      'setTimeout(() => { clearInterval(timer); process.exit(0); }, 30000);'
    ].join('\n'),
    'utf8'
  )

  writeFileSync(
    join(userData, 'cli-presets.json'),
    JSON.stringify(
      {
        version: 1,
        defaultPresetId: 'mock-agy-2',
        presets: [
          {
            id: 'mock-agy-2',
            label: 'Mock AGY 2',
            enabled: true,
            command: process.execPath,
            argsTemplate: [mockScriptPath, '{{prompt}}'],
            mcpInjection: 'env',
            outputMode: 'stream-json',
            instanceAlias: 'agy2'
          }
        ]
      },
      null,
      2
    ),
    'utf8'
  )

  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await expect(workPage.locator('[data-testid="work-composer-mcp-hint"]')).toHaveCount(0)

  await expect(workPage.locator('[data-testid="work-composer-preset"]')).toContainText('Mock AGY 2')
  await workPage.locator('[data-testid="work-composer-input"]').fill('Audit mock workspace')
  await workPage.locator('[data-testid="work-composer-run"]').click()

  // ObjectiveNode enters running + Sidebar shows running dot & per-tab mini agent logo + perched crown on node
  const objective = workPage.locator('.work-node-objective')
  await expect(objective).toBeVisible()
  await expect(objective.locator('.work-status-badge')).toHaveText('RUNNING')
  await expect(workPage.locator('[data-testid="work-composer-stop"]')).toBeVisible()
  await expect(workPage.locator('[data-testid="work-composer-elapsed"]')).toBeVisible()
  await expect(ui.locator('.work-section .row.work-running .work-running-dot')).toBeVisible()
  await expect(ui.locator('.work-section .row.work-running [data-testid="work-row-agents"] [data-agent-alias="agy2"]')).toBeVisible()
  await expect(ui.locator('[data-testid="top-url-agents"] [data-agent-alias="agy2"]')).toBeVisible()
  await expect(workPage.locator('.react-flow__node-agy_worker')).toHaveCount(0)

  const crown = objective.locator('[data-testid="work-node-agent-crown"]')
  await expect(crown).toBeVisible()
  const crownBadge = crown.locator('[data-testid="work-node-presence"][data-agent-alias="agy2"][data-agent-provider="agy"]')
  await expect(crownBadge).toBeVisible()
  await expect(crownBadge).toContainText('agy2')

  // Clicking perched crown badge opens portaled floating agent inspector popover
  await crownBadge.click()
  await expect(workPage.locator('[data-testid="work-agent-popover"]')).toBeVisible()
  await crownBadge.click()
  await expect(workPage.locator('[data-testid="work-agent-popover"]')).toHaveCount(0)

  // Toolbar agent pill shows live count + opens agent popover cleanly
  const toolbarAgentsBtn = workPage.locator('[data-testid="work-cluster-activity"]')
  await expect(toolbarAgentsBtn).toContainText('1 Live')
  await toolbarAgentsBtn.click()
  await expect(workPage.locator('[data-testid="work-toolbar-agent-popover"]')).toBeVisible()
  await toolbarAgentsBtn.click()
  await expect(workPage.locator('[data-testid="work-toolbar-agent-popover"]')).toHaveCount(0)

  // Active cli-runner agent must not pollute a different empty Work Canvas
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(2)
  const secondCanvas = (await state()).workCanvases!.find((c) => c.id !== canvasMeta.id)!
  const secondWorkPage = await pageWithUrl(`work.html?id=${secondCanvas.id}`)
  secondWorkPage.on('pageerror', (err) => pageErrors.push(err.message))
  await expect(secondWorkPage.locator('.work-canvas-root')).toBeVisible()
  await expect(secondWorkPage.locator('[data-testid="work-node-agent-crown"]')).toHaveCount(0)
  await expect(secondWorkPage.locator('[data-testid="work-cluster-activity"]')).toContainText('Agents')
  // Return to primary canvas for logs and Stop verification
  await ui.locator('.work-section .row.work-running').click()
  await expect.poll(async () => (await space()).activeItemId).toBe(canvasMeta.id)

  // Streamed stream-json logs populate ObjectiveNode
  const logsToggle = objective.locator('button', { hasText: /Logs \(\d+\)/ })
  await expect(logsToggle).toBeVisible()
  await logsToggle.click()
  await expect(objective.locator('.work-logs-tail')).toContainText('Mock step 1: scanning')
  await expect(objective.locator('.work-logs-tail')).toContainText('[tool_use] work_upsert_node')

  // Click Stop and verify clean transition to stopped with zero orphan runs
  await workPage.locator('[data-testid="work-composer-stop"]').click()
  await expect(objective.locator('.work-status-badge')).toHaveText('STOPPED')
  await expect(workPage.locator('[data-testid="work-composer-run"]')).toBeVisible()
  await expect(ui.locator('.work-section .row.work-running .work-running-dot')).toHaveCount(0)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.cliRunner.listActiveRuns().length)).toBe(0)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Live AGY presence bar, Split View pairing, and Dark Charcoal / Light Mode toggle on Work Canvas + WorkComposer', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1180, 760)
  })

  // Open a web tab so Split View can pair Work Canvas with an open tab
  await openTab('/split-partner')

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // Add a Card node positioned cleanly below top stack
  await workPage.evaluate(async () => {
    await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Presence Geometry Card',
      position: { x: 180, y: 200 },
      data: { kind: 'card', badge: 'Check', summary: 'Verifies presence bar never overlaps toolbar or nodes.', fields: [] }
    })
  })
  await expect(workPage.locator('.work-node-card')).toBeVisible()
  await new Promise((r) => setTimeout(r, 350))

  const toolbarBox = (await workPage.locator('.work-toolbar').boundingBox())!
  const composerBox = (await workPage.locator('[data-testid="work-composer"]').boundingBox())!
  const agyToggleBox = (await workPage.locator('[data-testid="work-cluster-activity"]').boundingBox())!
  const nodeBox = (await workPage.locator('.work-node-card').boundingBox())!

  expect(agyToggleBox.height).toBeGreaterThan(16)
  expect(boxesOverlap(toolbarBox, nodeBox), 'Top toolbar must not overlap canvas nodes').toBe(false)
  expect(boxesOverlap(composerBox, nodeBox), 'Bottom WorkComposer must not overlap canvas nodes').toBe(false)
  expect(boxesOverlap(agyToggleBox, nodeBox), 'AGY toggle pill must not overlap canvas nodes').toBe(false)

  // Toggle Split View cleanly with open web tab
  const splitBtn = workPage.locator('[data-testid="work-split-toggle"]')
  await expect(splitBtn).toBeVisible()
  await splitBtn.click()
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  const splitViews = (await state()).layout.views
  expect(splitViews[0].rect.width).toBeGreaterThan(200)
  expect(splitViews[1].rect.width).toBeGreaterThan(200)
  expect(splitViews[1].rect.x).toBeGreaterThan(splitViews[0].rect.x)

  // Toggle Split View off
  await splitBtn.click()
  await expect.poll(async () => (await state()).layout.views.length).toBe(1)

  // Dark Charcoal -> Light Mode -> Dark Charcoal toggle with zero clipped or zero-size controls
  const assertThemeAndControls = async (expectedAppearance: 'dark' | 'light') => {
    await expect
      .poll(() =>
        workPage.evaluate(() => ({
          chrome: document.documentElement.dataset.chrome,
          appearance: document.documentElement.dataset.appearance
        }))
      )
      .toEqual({ chrome: 'charcoal', appearance: expectedAppearance })

    const check = await workPage.evaluate(() => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const rootBg = getComputedStyle(document.querySelector('.work-canvas-root')!).backgroundColor
      const controls = [
        ...document.querySelectorAll<HTMLElement>(
          '.work-toolbar button, .work-toolbar input, [data-testid="work-composer"] button, [data-testid="work-composer"] textarea'
        )
      ]
      const badControls = controls
        .map((el) => {
          const r = el.getBoundingClientRect()
          return {
            tag: el.tagName,
            testId: el.getAttribute('data-testid') || el.textContent?.trim() || '',
            w: r.width,
            h: r.height,
            clipped: r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1
          }
        })
        .filter((item) => item.w <= 0 || item.h <= 0 || item.clipped)
      return { rootBg, badControls }
    })

    expect(check.badControls, `${expectedAppearance} mode must have zero clipped or zero-size controls`).toEqual([])
    return check.rootBg
  }

  const darkBg = await assertThemeAndControls('dark')
  await dispatch({ type: 'settings', patch: { theme: 'light', chromeStyle: 'charcoal' } })
  const lightBg = await assertThemeAndControls('light')
  expect(lightBg).not.toBe(darkBg)

  await dispatch({ type: 'settings', patch: { theme: 'dark', chromeStyle: 'charcoal' } })
  await assertThemeAndControls('dark')

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('WorkComposer post-spawn error retention, dismissibility, and Sidebar Work row rename/delete', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  const failScriptPath = join(userData, 'mock-cli-fail.cjs')
  writeFileSync(
    failScriptPath,
    [
      'console.error("Simulated CLI failure: exit 1");',
      'setTimeout(() => process.exit(1), 80);'
    ].join('\n'),
    'utf8'
  )

  writeFileSync(
    join(userData, 'cli-presets.json'),
    JSON.stringify(
      {
        version: 1,
        defaultPresetId: 'mock-fail',
        presets: [
          {
            id: 'mock-fail',
            label: 'Mock Fail CLI',
            enabled: true,
            command: process.execPath,
            argsTemplate: [failScriptPath, '{{prompt}}'],
            mcpInjection: 'env',
            outputMode: 'stream-json',
            instanceAlias: 'agy4'
          }
        ]
      },
      null,
      2
    ),
    'utf8'
  )

  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await expect(workPage.locator('[data-testid="work-composer-preset"]')).toContainText('Mock Fail CLI')
  await workPage.locator('[data-testid="work-composer-input"]').fill('Trigger failing CLI')
  await workPage.locator('[data-testid="work-composer-run"]').click()

  const objective = workPage.locator('.work-node-objective')
  await expect(objective).toBeVisible()
  await expect(objective.locator('.work-status-badge')).toHaveText('ERROR')
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.cliRunner.listActiveRuns().length)).toBe(0)

  // Post-spawn error banner must remain visible after process exits, and dismiss cleanly
  const errorBanner = workPage.locator('.work-composer-error')
  await expect(errorBanner).toBeVisible()
  await new Promise((r) => setTimeout(r, 300))
  await expect(errorBanner).toBeVisible()
  await errorBanner.locator('button[aria-label="Dismiss error"]').click()
  await expect(errorBanner).toHaveCount(0)

  // Sidebar Work row supports double-click inline rename and hover delete (.icon-btn.close)
  const workRow = ui.locator('.work-section .row').first()
  await expect(workRow).toBeVisible()
  await expect(workRow.locator('.icon-btn.close')).toHaveCount(1)
  await workRow.dblclick()
  const renameInput = workRow.locator('input.rename')
  await expect(renameInput).toBeVisible()
  await renameInput.fill('Renamed QA Work')
  await renameInput.press('Enter')

  await expect(workRow.locator('.title')).toHaveText('Renamed QA Work')
  await expect(ui.locator('.top-url-pill')).toContainText('Work: Renamed QA Work')

  await workRow.hover()
  await workRow.locator('.icon-btn.close').click()
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(0)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('WorkComposer popover geometry, capture-phase canvas auto-retract, and Escape dismissal', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1180, 760)
  })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  const composer = workPage.locator('[data-testid="work-composer"]')
  const textarea = workPage.locator('[data-testid="work-composer-input"]')
  const pane = workPage.locator('.react-flow__pane')
  await expect(composer).toBeVisible()
  await expect(textarea).toBeVisible()
  await expect(pane).toBeVisible()

  // Resolve whether T3 model picker or CLI preset picker is active in this fixture
  const t3Trigger = workPage.locator('[data-testid="work-t3-model-picker"]')
  const cliTrigger = workPage.locator('[data-testid="work-composer-preset"]')
  const isT3Mode = await t3Trigger.isVisible()
  const trigger = isT3Mode ? t3Trigger : cliTrigger
  const popover = isT3Mode
    ? workPage.locator('[data-testid="work-t3-model-popover"]')
    : workPage.locator('[role="menu"][aria-label="CLI Presets"]')

  await expect(trigger).toBeVisible()
  await trigger.click()
  await expect(popover).toBeVisible()

  // Popover must sit strictly above .work-composer and never overlap the composer textarea
  const popoverBox = (await popover.boundingBox())!
  const composerBox = (await composer.boundingBox())!
  const textareaBox = (await textarea.boundingBox())!
  expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(composerBox.y + 1)
  expect(boxesOverlap(popoverBox, textareaBox), 'Popover must not overlap composer textarea').toBe(false)

  // Clicking on ReactFlow pane outside composer must retract the popover via capture-phase pointerdown
  await pane.click({ position: { x: 240, y: 240 } })
  await expect(popover).toHaveCount(0)

  // Pressing Escape must retract the popover
  await trigger.click()
  await expect(popover).toBeVisible()
  await workPage.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)

  // Add Node dropdown must also retract on ReactFlow pane click and Escape
  const addNodeBtn = workPage.locator('.work-toolbar-btn', { hasText: 'Add Node' })
  const addDropdown = workPage.locator('.work-add-dropdown')
  await addNodeBtn.click()
  await expect(addDropdown).toBeVisible()
  await pane.click({ position: { x: 240, y: 240 } })
  await expect(addDropdown).toHaveCount(0)

  await addNodeBtn.click()
  await expect(addDropdown).toBeVisible()
  await workPage.keyboard.press('Escape')
  await expect(addDropdown).toHaveCount(0)

  // When T3 catalog is active, verify provider sort order (agy1 before agy2) and ArrowDown+Enter selection
  if (isT3Mode) {
    await t3Trigger.click()
    await expect(popover).toBeVisible()

    const headings = await popover.locator('.work-t3-picker-heading').allTextContents()
    const normalized = headings.map((h) => h.trim().toLowerCase())
    const agy1Index = normalized.findIndex((h) => h.includes('agy1'))
    const agy2Index = normalized.findIndex((h) => h.includes('agy2'))
    if (agy1Index !== -1 && agy2Index !== -1) {
      expect(agy1Index).toBeLessThan(agy2Index)
    }

    const searchInput = workPage.locator('[data-testid="work-t3-model-search"]')
    await expect(searchInput).toBeVisible()
    await searchInput.press('ArrowDown')
    await searchInput.press('Enter')
    await expect(popover).toHaveCount(0)
  }

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Unified WORK section, 2-mode canvas-create modal, collapsible section, TopToolbar parity, and Work duplicate/sendPage flows', async () => {
  const ui = await sidebar()

  // Enable TopToolbar so we can verify Canvas:/Work: labels and Split toggle button
  await dispatch({ type: 'settings', patch: { topToolbar: true } })

  // Create an Interactive Board from the unified WORK section via the 2-mode canvas-create modal
  const workSection = ui.locator('.work-section')
  await expect(workSection.locator('.work-section-label')).toHaveText('Work')
  await createWorkspaceViaSidebar(ui, 'board')
  await expect(workSection.locator('.row.canvas')).toHaveCount(1)
  await expect(workSection.locator('.row.canvas .favicon-wrap')).toHaveAttribute('title', 'Interactive Board & Chat')

  // Press Enter to finish initial inline rename on the newly created Interactive Board
  await ui.keyboard.press('Enter')
  await expect(ui.locator('.top-url-host')).toContainText('Canvas:')

  // Collapse and re-expand WORK section -> shows count badge while collapsed
  await workSection.locator('.work-section-toggle').click()
  await expect(workSection.locator('.row.canvas')).toHaveCount(0)
  await expect(workSection.locator('.section-count')).toHaveText('1')
  await workSection.locator('.work-section-toggle').click()
  await expect(workSection.locator('.row.canvas')).toHaveCount(1)

  // Open a web tab, create an Agent Workspace via canvas-create modal, verify both row types in unified WORK section, TopToolbar Work label + Split toggle
  const webTabId = await openTab('/notes')
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const workMeta = (await state()).workCanvases![0]

  await expect(workSection.locator('.row.canvas')).toHaveCount(1)
  await expect(workSection.locator('.row.work-row')).toHaveCount(1)
  await expect(workSection.locator('.row.work-row .favicon-wrap')).toHaveAttribute('title', 'Realtime Agent Workspace')

  await expect(ui.locator('.top-url-host')).toContainText(`Work: ${workMeta.title}`)
  const splitBtn = ui.locator('.top-url-split')
  await expect(splitBtn).toBeVisible()
  await expect(splitBtn).toHaveAttribute('aria-pressed', 'false')

  // Clicking Split button in TopToolbar splits Work Canvas with the recent web tab
  await splitBtn.click()
  await expect(splitBtn).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  await splitBtn.click()
  await expect(splitBtn).toHaveAttribute('aria-pressed', 'false')

  // Send the web page to this Work Canvas via workPages.addPage -> creates live_page node
  await app.evaluate(
    (_electron, { tabId, canvasId }) => {
      const browser = (globalThis as any).arcBrowser
      const liveTab = browser.live.get(tabId)
      if (!liveTab) throw new Error('missing live tab')
      browser.workPages.addPage(liveTab, canvasId)
    },
    { tabId: webTabId, canvasId: workMeta.id }
  )
  await expect.poll(async () => {
    return app.evaluate((_electron, { profileId, canvasId }) => {
      const snap = (globalThis as any).arcBrowser.work.getCanvas(profileId, canvasId)
      return snap?.nodes.filter((n: any) => n.kind === 'live_page').length ?? 0
    }, { profileId: workMeta.profileId, canvasId: workMeta.id })
  }).toBe(1)

  // Duplicate Work Canvas via action -> creates copy with cloned live_page node
  await dispatch({ type: 'workDuplicate', id: workMeta.id })
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(2)
  await expect(workSection.locator('.row.work-row')).toHaveCount(2)
  await expect(workSection.locator('.row')).toHaveCount(3)

  // Collapse WORK section -> shows combined count badge '3' (1 board + 2 agent workspaces)
  await workSection.locator('.work-section-toggle').click()
  await expect(workSection.locator('.row')).toHaveCount(0)
  await expect(workSection.locator('.section-count')).toHaveText('3')
  await workSection.locator('.work-section-toggle').click()
  await expect(workSection.locator('.row')).toHaveCount(3)
})

test('Research & Compare starter template: edge endpoints align with .work-handle centers and .work-edge-pill stays above SVG edges', async ({}, testInfo) => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1280, 800)
  })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  const researchBtn = workPage.locator('[data-testid="work-starter-research"]')
  await expect(researchBtn).toBeVisible()
  await researchBtn.click()

  await expect(workPage.locator('.work-node-objective')).toBeVisible()
  await expect(workPage.locator('.work-node-table')).toBeVisible()
  await expect(workPage.locator('.work-node-card')).toBeVisible()
  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(2)
  await expect(workPage.locator('.work-edge-pill')).toHaveCount(2)

  // Select Comparison Table to reproduce the selected-node edge elevation case from the bug report
  await workPage.locator('.work-node-table .work-node-header').click()
  await expect(workPage.locator('.work-node-table')).toHaveClass(/is-selected/)

  // Wait for fitView and entrance animations to settle completely
  await workPage.evaluate(async () => {
    await Promise.all(document.getAnimations().map((anim) => anim.finished))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await new Promise((r) => setTimeout(r, 350))

  const metrics = await workPage.evaluate(async () => {
    const snap = await window.arc.workLoad()
    if (!snap) throw new Error('missing work snapshot')

    const edgesLayer = document.querySelector<HTMLElement>('.react-flow__edges')
    const labelLayer = document.querySelector<HTMLElement>('.react-flow__edgelabel-renderer')
    const edgesZ = edgesLayer ? Number(getComputedStyle(edgesLayer).zIndex) : NaN
    const labelZ = labelLayer ? Number(getComputedStyle(labelLayer).zIndex) : NaN

    const edgeMetrics = snap.edges.map((edge) => {
      const edgeSvg = document.querySelector<SVGSVGElement>(`.react-flow__edge[data-id="${edge.id}"]`)
      const pathEl = edgeSvg?.querySelector<SVGPathElement>('path.react-flow__edge-path')
      const sourceHandle = document.querySelector<HTMLElement>(
        `.react-flow__node[data-id="${edge.sourceNodeId}"] .work-handle.source`
      )
      const targetHandle = document.querySelector<HTMLElement>(
        `.react-flow__node[data-id="${edge.targetNodeId}"] .work-handle.target`
      )
      if (!edgeSvg || !pathEl || !sourceHandle || !targetHandle) {
        throw new Error(`Missing DOM element for edge ${edge.id} (${edge.label ?? ''})`)
      }

      const ctm = pathEl.getScreenCTM()
      if (!ctm) throw new Error(`Missing screen CTM for edge ${edge.id}`)
      const toScreen = (pt: DOMPoint) => {
        const mapped = pt.matrixTransform(ctm)
        return { x: mapped.x, y: mapped.y }
      }

      const totalLen = pathEl.getTotalLength()
      const start = toScreen(pathEl.getPointAtLength(0))
      const end = toScreen(pathEl.getPointAtLength(totalLen))

      const srcRect = sourceHandle.getBoundingClientRect()
      const tgtRect = targetHandle.getBoundingClientRect()
      const srcCenter = { x: srcRect.left + srcRect.width / 2, y: srcRect.top + srcRect.height / 2 }
      const tgtCenter = { x: tgtRect.left + tgtRect.width / 2, y: tgtRect.top + tgtRect.height / 2 }

      return {
        id: edge.id,
        label: edge.label ?? '',
        sourceDx: Math.abs(start.x - srcCenter.x),
        sourceDy: Math.abs(start.y - srcCenter.y),
        targetDx: Math.abs(end.x - tgtCenter.x),
        targetDy: Math.abs(end.y - tgtCenter.y)
      }
    })

    const parseAlpha = (color: string): number => {
      const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/i.exec(color)
      if (rgba) return Number(rgba[1])
      return /^rgb\(/i.test(color) ? 1 : 0
    }

    const pillMetrics = [...document.querySelectorAll<HTMLElement>('.work-edge-pill')].map((pill) => {
      const rect = pill.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      const stack = document.elementsFromPoint(cx, cy)
      const pillIndex = stack.findIndex((el) => el === pill || pill.contains(el))
      const edgeIndex = stack.findIndex(
        (el) => el.classList.contains('react-flow__edge-path') || el.classList.contains('react-flow__edge')
      )
      const bg = getComputedStyle(pill).backgroundColor
      return {
        text: pill.textContent?.trim() ?? '',
        topTag: stack[0]?.className?.toString() ?? stack[0]?.tagName ?? '',
        pillIndex,
        edgeIndex,
        backgroundColor: bg,
        backgroundAlpha: parseAlpha(bg)
      }
    })

    return { edgesZ, labelZ, edgeMetrics, pillMetrics }
  })

  expect(metrics.edgesZ).toBe(0)
  expect(metrics.labelZ).toBeGreaterThan(metrics.edgesZ)
  expect(metrics.edgeMetrics).toHaveLength(2)
  for (const m of metrics.edgeMetrics) {
    expect(m.sourceDx, `${m.label} sourceDx=${m.sourceDx}`).toBeLessThanOrEqual(2.5)
    expect(m.sourceDy, `${m.label} sourceDy=${m.sourceDy}`).toBeLessThanOrEqual(2.5)
    expect(m.targetDx, `${m.label} targetDx=${m.targetDx}`).toBeLessThanOrEqual(2.5)
    expect(m.targetDy, `${m.label} targetDy=${m.targetDy}`).toBeLessThanOrEqual(2.5)
  }

  expect(metrics.pillMetrics).toHaveLength(2)
  for (const p of metrics.pillMetrics) {
    expect(p.pillIndex, `${p.text} must be topmost in elementsFromPoint`).toBe(0)
    if (p.edgeIndex !== -1) {
      expect(p.pillIndex, `${p.text} must sit strictly above edge path`).toBeLessThan(p.edgeIndex)
    }
    expect(p.backgroundAlpha, `${p.text} background ${p.backgroundColor} must be opaque`).toBe(1)
  }

  const proofPath = process.env.WORK_EDGE_PROOF_PATH || testInfo.outputPath('work-canvas-linked-edges-fixed.png')
  mkdirSync(dirname(proofPath), { recursive: true })
  await workPage.screenshot({ path: proofPath })
  console.log('WORK_EDGE_METRICS', JSON.stringify(metrics))
  console.log('WORK_EDGE_PROOF_PATH', proofPath)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Inline editing: edge labels, node titles, node descriptions, and live page URL persist without triggering node/edge deletion', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1280, 820)
  })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  const researchBtn = workPage.locator('[data-testid="work-starter-research"]')
  await expect(researchBtn).toBeVisible()
  await researchBtn.click()

  await expect(workPage.locator('.work-node-objective')).toBeVisible()
  await expect(workPage.locator('.work-node-card')).toBeVisible()
  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(2)

  // 1. Double-click edge pill ('compares'), press Backspace (edge NOT deleted), type 'evaluates', press Enter
  const comparesPill = workPage.locator('.work-edge-pill-text', { hasText: 'compares' })
  await comparesPill.dblclick()
  const edgeInput = workPage.locator('.work-edge-pill-input')
  await expect(edgeInput).toBeVisible()
  await edgeInput.press('Backspace')
  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(2)
  await edgeInput.fill('evaluates')
  await edgeInput.press('Enter')
  await expect(workPage.locator('.work-edge-pill-text', { hasText: 'evaluates' })).toBeVisible()
  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      return snap?.edges.some((e) => e.label === 'evaluates')
    })
    .toBe(true)

  // 2. Clear 'synthesizes' label, select that edge, click '+ label', type 'feeds', press Enter
  const synthPill = workPage.locator('.work-edge-pill-text', { hasText: 'synthesizes' })
  await synthPill.dblclick()
  await expect(edgeInput).toBeVisible()
  await edgeInput.fill('')
  await edgeInput.press('Enter')
  await expect(workPage.locator('.work-edge-pill-text', { hasText: 'synthesizes' })).toHaveCount(0)

  const unlabeledEdgeId = await workPage.evaluate(async () => {
    const snap = await window.arc.workLoad()
    return snap?.edges.find((e) => e.label === '')?.id ?? null
  })
  expect(unlabeledEdgeId).toBeTruthy()
  const edgeClickPoint = await workPage.evaluate((edgeId) => {
    const pathEl = document.querySelector<SVGPathElement>(
      `.react-flow__edge[data-id="${edgeId}"] path.react-flow__edge-interaction`
    )
    if (!pathEl) return null
    const ctm = pathEl.getScreenCTM()
    if (!ctm) return null
    const pt = pathEl.getPointAtLength(pathEl.getTotalLength() * 0.25).matrixTransform(ctm)
    return { x: pt.x, y: pt.y }
  }, unlabeledEdgeId!)
  expect(edgeClickPoint).not.toBeNull()
  await workPage.mouse.click(edgeClickPoint!.x, edgeClickPoint!.y)
  const addLabelBtn = workPage.locator('.work-edge-pill-add')
  await expect(addLabelBtn).toBeVisible()
  await addLabelBtn.click()
  await expect(edgeInput).toBeVisible()
  await edgeInput.fill('feeds')
  await edgeInput.press('Enter')
  await expect(workPage.locator('.work-edge-pill-text', { hasText: 'feeds' })).toBeVisible()
  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      return snap?.edges.find((e) => e.id === unlabeledEdgeId)?.label
    })
    .toBe('feeds')

  // 3. Double-click node title ('Summary Card'), edit to 'Final Summary', press Enter
  const cardNode = workPage.locator('.work-node-card')
  await cardNode.locator('.work-node-title').dblclick()
  const titleInput = cardNode.locator('.work-node-title-input')
  await expect(titleInput).toBeVisible()
  await titleInput.fill('Final Summary')
  await titleInput.press('Enter')
  await expect(cardNode.locator('.work-node-title')).toHaveText('Final Summary')
  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      return snap?.nodes.find((n) => n.kind === 'card')?.title
    })
    .toBe('Final Summary')

  // 4. Double-click CardNode summary & ObjectiveNode prompt, press Backspace (nodes NOT deleted), commit with Ctrl+Enter / blur
  await cardNode.locator('.work-card-summary').dblclick()
  const cardTextarea = cardNode.locator('.work-inline-textarea')
  await expect(cardTextarea).toBeVisible()
  await cardTextarea.press('Backspace')
  await expect(workPage.locator('.work-node-card')).toHaveCount(1)
  await cardTextarea.fill('Updated card summary')
  await cardTextarea.press('Control+Enter')
  await expect(cardNode.locator('.work-card-summary')).toHaveText('Updated card summary')

  const objectiveNode = workPage.locator('.work-node-objective')
  await objectiveNode.locator('.work-objective-prompt').dblclick()
  const objTextarea = objectiveNode.locator('.work-inline-textarea')
  await expect(objTextarea).toBeVisible()
  await objTextarea.press('Backspace')
  await expect(workPage.locator('.work-node-objective')).toHaveCount(1)
  await objTextarea.fill('Updated objective prompt')
  await objTextarea.blur()
  await expect(objectiveNode.locator('.work-objective-prompt')).toHaveText('Updated objective prompt')

  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      const card = snap?.nodes.find((n) => n.kind === 'card')?.data as { summary?: string } | undefined
      const obj = snap?.nodes.find((n) => n.kind === 'objective')?.data as { prompt?: string } | undefined
      return { summary: card?.summary, prompt: obj?.prompt }
    })
    .toEqual({ summary: 'Updated card summary', prompt: 'Updated objective prompt' })

  // 5. Add a LivePageNode and edit caption + URL (rejecting javascript: URL)
  await workPage.locator('.work-toolbar-btn', { hasText: 'Add Node' }).click()
  await workPage.locator('.work-add-option', { hasText: 'Live Page' }).click()
  const liveNode = workPage.locator('.work-node-live-page')
  await expect(liveNode).toBeVisible()

  await liveNode.locator('.work-live-caption').dblclick()
  const liveCaptionInput = liveNode.locator('.work-inline-textarea')
  await expect(liveCaptionInput).toBeVisible()
  await liveCaptionInput.fill('Updated live caption')
  await liveCaptionInput.press('Control+Enter')
  await expect(liveNode.locator('.work-live-caption')).toHaveText('Updated live caption')

  // Reject javascript: URL (inline error shown, input remains open until Escape)
  await liveNode.locator('.work-live-url-edit').click()
  const urlInput = liveNode.locator('.work-inline-url-input')
  await expect(urlInput).toBeVisible()
  await urlInput.fill('javascript:alert(1)')
  await urlInput.press('Enter')
  await expect(liveNode.locator('.work-inline-error')).toBeVisible()
  await expect(urlInput).toBeVisible()
  await urlInput.press('Escape')
  await expect(urlInput).toHaveCount(0)
  await expect(liveNode.locator('.work-live-host')).toHaveText('example.com')

  // Accept bare host with auto https://
  await liveNode.locator('.work-live-url-edit').click()
  await expect(urlInput).toBeVisible()
  await urlInput.fill('docs.example.org/guide')
  await urlInput.press('Enter')
  await expect(liveNode.locator('.work-live-host')).toHaveText('docs.example.org')

  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      const live = snap?.nodes.find((n) => n.kind === 'live_page')?.data as { url?: string; caption?: string } | undefined
      return { url: live?.url, caption: live?.caption }
    })
    .toEqual({ url: 'https://docs.example.org/guide', caption: 'Updated live caption' })

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Edge lifecycle: handle drag, duplicate dedup, + label IPC error recovery, toast geometry, and pill/Backspace deletion', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1280, 820)
  })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  const created = await workPage.evaluate(async () => {
    const source = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Edge Source',
      position: { x: 80, y: 220 },
      data: { kind: 'card', summary: 'Source node for handle drag', fields: [] }
    })
    const target = await window.arc.workUpsertNode({
      kind: 'draft',
      title: 'Edge Target',
      position: { x: 620, y: 220 },
      data: { kind: 'draft', format: 'markdown', content: 'Target draft content' }
    })
    return { sourceId: source.id, targetId: target.id }
  })

  await expect(workPage.locator('.work-node-card')).toBeVisible()
  await expect(workPage.locator('.work-node-draft')).toBeVisible()
  await workPage.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((anim) => anim.finished))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await new Promise((r) => setTimeout(r, 300))

  // 1. Create edge via handle drag
  const sourceHandleBox = (await workPage.locator('.work-node-card .work-handle.source').boundingBox())!
  const targetHandleBox = (await workPage.locator('.work-node-draft .work-handle.target').boundingBox())!
  await workPage.mouse.move(sourceHandleBox.x + sourceHandleBox.width / 2, sourceHandleBox.y + sourceHandleBox.height / 2)
  await workPage.mouse.down()
  await workPage.mouse.move(targetHandleBox.x + targetHandleBox.width / 2, targetHandleBox.y + targetHandleBox.height / 2, {
    steps: 12
  })
  await workPage.mouse.up()

  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(1)
  await expect
    .poll(async () => (await workPage.evaluate(() => window.arc.workLoad()))?.edges.length ?? 0)
    .toBe(1)

  // 2. Verify duplicate directed edge dedup
  await workPage.evaluate(
    async ({ sourceId, targetId }) => {
      await window.arc.workConnectNodes({ sourceNodeId: sourceId, targetNodeId: targetId })
    },
    created
  )
  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(1)
  expect((await workPage.evaluate(() => window.arc.workLoad()))?.edges.length).toBe(1)

  const clickSelectedEdge = async (edgeId: string) => {
    const pt = await workPage.evaluate((id) => {
      const pathEl = document.querySelector<SVGPathElement>(
        `.react-flow__edge[data-id="${id}"] path.react-flow__edge-interaction`
      )
      if (!pathEl) return null
      const ctm = pathEl.getScreenCTM()
      if (!ctm) return null
      const p = pathEl.getPointAtLength(pathEl.getTotalLength() * 0.25).matrixTransform(ctm)
      return { x: p.x, y: p.y }
    }, edgeId)
    expect(pt).not.toBeNull()
    await workPage.mouse.click(pt!.x, pt!.y)
  }

  const firstEdgeId = (await workPage.evaluate(() => window.arc.workLoad()))!.edges[0].id

  // 3. Add label via '+ label', edit via double-click, cancel with Escape, clear label to empty
  await clickSelectedEdge(firstEdgeId)
  const addLabelBtn = workPage.locator('.work-edge-pill-add')
  await expect(addLabelBtn).toBeVisible()
  await addLabelBtn.click()

  const edgeInput = workPage.locator('.work-edge-pill-input')
  await expect(edgeInput).toBeVisible()
  await edgeInput.fill('blocks')
  await edgeInput.press('Enter')
  await expect(workPage.locator('.work-edge-pill-text', { hasText: 'blocks' })).toBeVisible()

  await workPage.locator('.work-edge-pill-text', { hasText: 'blocks' }).dblclick()
  await expect(edgeInput).toBeVisible()
  await edgeInput.fill('cancelled-edit')
  await edgeInput.press('Escape')
  await expect(edgeInput).toHaveCount(0)
  await expect(workPage.locator('.work-edge-pill-text', { hasText: 'blocks' })).toBeVisible()

  await workPage.locator('.work-edge-pill-text', { hasText: 'blocks' }).dblclick()
  await expect(edgeInput).toBeVisible()
  await edgeInput.fill('')
  await edgeInput.press('Enter')
  await expect(workPage.locator('.work-edge-pill-text')).toHaveCount(0)
  await expect
    .poll(async () => (await workPage.evaluate(() => window.arc.workLoad()))?.edges[0]?.label)
    .toBe('')

  // 4. Simulate missing-handler IPC error on workUpdateEdge -> verify draft preserved, toast text & geometry, then recover
  await workPage.locator('.react-flow__pane').click({ position: { x: 24, y: 240 } })
  await expect(addLabelBtn).toHaveCount(0)
  await clickSelectedEdge(firstEdgeId)
  await expect(addLabelBtn).toBeVisible()
  await addLabelBtn.click()
  await expect(edgeInput).toBeVisible()
  await edgeInput.fill('important-draft')

  const removed = await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> })._invokeHandlers
    if (!handlers || !handlers.has('arc:work-update-edge')) return false
    ;(globalThis as unknown as { __savedWorkUpdateEdge?: unknown }).__savedWorkUpdateEdge =
      handlers.get('arc:work-update-edge')
    ipcMain.removeHandler('arc:work-update-edge')
    return true
  })
  expect(removed).toBe(true)

  try {
    await edgeInput.press('Enter')

    // Input must stay open with user's draft preserved (not discarded)
    await expect(edgeInput).toBeVisible()
    await expect(edgeInput).toHaveValue('important-draft')

    // Error toast must strip Electron's prefix, include restart hint, and sit strictly below .work-toolbar
    const toast = workPage.locator('.work-toast-error')
    await expect(toast).toBeVisible()
    const toastText = await toast.locator('.work-toast-error-text').innerText()
    expect(toastText).not.toContain('Error invoking remote method')
    expect(toastText).toContain("No handler registered for 'arc:work-update-edge'")
    expect(toastText).toContain('restart YARC to load the updated main process')

    const toolbarBox = (await workPage.locator('.work-toolbar').boundingBox())!
    const toastBox = (await toast.boundingBox())!
    expect(boxesOverlap(toastBox, toolbarBox), 'Error toast must not overlap .work-toolbar').toBe(false)
    expect(toastBox.y).toBeGreaterThanOrEqual(toolbarBox.y + toolbarBox.height - 1)
  } finally {
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __savedWorkUpdateEdge?: unknown }
      const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> })._invokeHandlers
      if (g.__savedWorkUpdateEdge && handlers) {
        handlers.set('arc:work-update-edge', g.__savedWorkUpdateEdge)
        delete g.__savedWorkUpdateEdge
      }
    })
  }

  // Retry save after restoring handler
  await edgeInput.focus()
  await edgeInput.press('Enter')
  await expect(edgeInput).toHaveCount(0)
  await expect(workPage.locator('.work-edge-pill-text', { hasText: 'important-draft' })).toBeVisible()
  await expect
    .poll(async () => (await workPage.evaluate(() => window.arc.workLoad()))?.edges[0]?.label)
    .toBe('important-draft')

  // 5. Delete edge via pill 'x'
  await clickSelectedEdge(firstEdgeId)
  const pillDeleteBtn = workPage.locator('.work-edge-pill-delete')
  await expect(pillDeleteBtn).toBeVisible()
  await pillDeleteBtn.click()
  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(0)
  await expect
    .poll(async () => (await workPage.evaluate(() => window.arc.workLoad()))?.edges.length ?? -1)
    .toBe(0)

  // 6. Create another edge and delete via keyboard Backspace
  const secondEdge = await workPage.evaluate(
    async ({ sourceId, targetId }) => {
      return window.arc.workConnectNodes({ sourceNodeId: sourceId, targetNodeId: targetId, label: 'keyboard-del' })
    },
    created
  )
  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(1)
  await clickSelectedEdge(secondEdge.id)
  await workPage.keyboard.press('Backspace')
  await expect(workPage.locator('.react-flow__edge:not(.work-agy-live-edge)')).toHaveCount(0)
  await expect
    .poll(async () => (await workPage.evaluate(() => window.arc.workLoad()))?.edges.length ?? -1)
    .toBe(0)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Multi-select drag, delete-while-editing, multi-delete, and deleting running ObjectiveNode', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  const mockScriptPath = join(userData, 'mock-cli-delete-running.cjs')
  writeFileSync(
    mockScriptPath,
    [
      'console.log(JSON.stringify({ type: "assistant", text: "Running objective task" }));',
      'const timer = setInterval(() => {',
      '  console.log(JSON.stringify({ type: "assistant", text: "Tick" }));',
      '}, 300);',
      'setTimeout(() => { clearInterval(timer); process.exit(0); }, 30000);'
    ].join('\n'),
    'utf8'
  )
  writeFileSync(
    join(userData, 'cli-presets.json'),
    JSON.stringify(
      {
        version: 1,
        defaultPresetId: 'mock-run-del',
        presets: [
          {
            id: 'mock-run-del',
            label: 'Mock Run Delete',
            enabled: true,
            command: process.execPath,
            argsTemplate: [mockScriptPath, '{{prompt}}'],
            mcpInjection: 'env',
            outputMode: 'stream-json',
            instanceAlias: 'agy2'
          }
        ]
      },
      null,
      2
    ),
    'utf8'
  )

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1280, 820)
  })

  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // 1. Multi-select drag: create 2 nodes, Ctrl/Meta+click both, drag group, verify BOTH persist moved positions
  const multiSelectKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  const initialNodes = await workPage.evaluate(async () => {
    const card = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Drag Card',
      position: { x: 80, y: 180 },
      data: { kind: 'card', summary: 'Multi-drag A', fields: [] }
    })
    const checklist = await window.arc.workUpsertNode({
      kind: 'checklist',
      title: 'Drag Checklist',
      position: { x: 480, y: 180 },
      data: {
        kind: 'checklist',
        items: [{ id: 'd-1', text: 'Item 1', checked: false, priority: 'normal' }]
      }
    })
    return { cardId: card.id, checklistId: checklist.id, cardPos: card.position, checklistPos: checklist.position }
  })

  const cardNode = workPage.locator('.work-node-card')
  const checklistNode = workPage.locator('.work-node-checklist')
  await expect(cardNode).toBeVisible()
  await expect(checklistNode).toBeVisible()
  await workPage.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((anim) => anim.finished))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await new Promise((r) => setTimeout(r, 300))

  await cardNode.locator('.work-node-header').click()
  await workPage.keyboard.down(multiSelectKey)
  await checklistNode.locator('.work-node-header').click()
  await workPage.keyboard.up(multiSelectKey)
  await expect(cardNode).toHaveClass(/is-selected/)
  await expect(checklistNode).toHaveClass(/is-selected/)

  const dragHeaderBox = (await cardNode.locator('.work-node-header').boundingBox())!
  const startX = dragHeaderBox.x + dragHeaderBox.width / 2
  const startY = dragHeaderBox.y + dragHeaderBox.height / 2
  await workPage.mouse.move(startX, startY)
  await workPage.mouse.down()
  await workPage.mouse.move(startX + 120, startY + 80, { steps: 10 })
  await workPage.mouse.up()

  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      const c = snap?.nodes.find((n) => n.id === initialNodes.cardId)?.position
      const k = snap?.nodes.find((n) => n.id === initialNodes.checklistId)?.position
      if (!c || !k) return false
      return (
        c.x > initialNodes.cardPos.x + 40 &&
        c.y > initialNodes.cardPos.y + 30 &&
        k.x > initialNodes.checklistPos.x + 40 &&
        k.y > initialNodes.checklistPos.y + 30
      )
    })
    .toBe(true)

  // Verify neither snapped back
  await new Promise((r) => setTimeout(r, 250))
  const afterSettle = await workPage.evaluate(() => window.arc.workLoad())
  const settledCard = afterSettle!.nodes.find((n) => n.id === initialNodes.cardId)!
  const settledChecklist = afterSettle!.nodes.find((n) => n.id === initialNodes.checklistId)!
  expect(settledCard.position.x).toBeGreaterThan(initialNodes.cardPos.x + 40)
  expect(settledChecklist.position.x).toBeGreaterThan(initialNodes.checklistPos.x + 40)

  // 2. Delete-while-editing: focus inline title input, edit draft, click node delete 'x' -> deleted cleanly without resurrection
  await cardNode.locator('.work-node-title').dblclick()
  const titleInput = cardNode.locator('.work-node-title-input')
  await expect(titleInput).toBeVisible()
  await titleInput.fill('Should Not Resurrect')
  await expect(titleInput).toBeFocused()
  await cardNode.locator('.work-node-delete').click()

  await expect(cardNode).toHaveCount(0)
  await new Promise((r) => setTimeout(r, 300))
  await expect(cardNode).toHaveCount(0)
  expect((await workPage.evaluate(() => window.arc.workLoad()))?.nodes.some((n) => n.id === initialNodes.cardId)).toBe(
    false
  )

  // 3. Select 2 nodes and press Backspace -> both delete cleanly
  await workPage.evaluate(async () => {
    await window.arc.workUpsertNode({
      kind: 'draft',
      title: 'Multi Delete Draft',
      position: { x: 100, y: 200 },
      data: { kind: 'draft', format: 'markdown', content: 'Delete me with Backspace' }
    })
  })
  const draftNode = workPage.locator('.work-node-draft')
  await expect(draftNode).toBeVisible()

  await checklistNode.locator('.work-node-header').click()
  await workPage.keyboard.down(multiSelectKey)
  await draftNode.locator('.work-node-header').click()
  await workPage.keyboard.up(multiSelectKey)
  await expect(checklistNode).toHaveClass(/is-selected/)
  await expect(draftNode).toHaveClass(/is-selected/)

  await workPage.keyboard.press('Backspace')
  await expect(workPage.locator('.react-flow__node')).toHaveCount(0)
  await new Promise((r) => setTimeout(r, 250))
  expect((await workPage.evaluate(() => window.arc.workLoad()))?.nodes.length).toBe(0)

  // 4. Start mock CLI run and delete running ObjectiveNode -> active run stops cleanly
  await expect(workPage.locator('[data-testid="work-composer-preset"]')).toContainText('Mock Run Delete')
  await workPage.locator('[data-testid="work-composer-input"]').fill('Run and delete objective')
  await workPage.locator('[data-testid="work-composer-run"]').click()

  const objective = workPage.locator('.work-node-objective')
  await expect(objective).toBeVisible()
  await expect(objective.locator('.work-status-badge')).toHaveText('RUNNING')
  await expect(workPage.locator('[data-testid="work-composer-stop"]')).toBeVisible()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.cliRunner.listActiveRuns().length)).toBe(1)

  await objective.locator('.work-node-delete').click()
  await expect(objective).toHaveCount(0)
  await expect(workPage.locator('[data-testid="work-composer-run"]')).toBeVisible()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.cliRunner.listActiveRuns().length)).toBe(0)
  await expect
    .poll(async () => {
      const status = await workPage.evaluate(() => window.arc.workRunStatus())
      return status?.status ?? 'none'
    })
    .not.toBe('running')

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('All 6 node types interactive behaviors and canvas zoom shortcuts', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1280, 820)
  })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // Seed all 6 node kinds so every type is present and interactive
  const ids = await workPage.evaluate(async () => {
    const objective = await window.arc.workUpsertNode({
      kind: 'objective',
      title: 'All Types Objective',
      position: { x: 40, y: 100 },
      data: { kind: 'objective', prompt: 'Verify all node types', status: 'idle' }
    })
    const card = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'All Types Card',
      position: { x: 40, y: 340 },
      data: { kind: 'card', badge: 'Info', summary: 'Card summary text', fields: [{ label: 'Tier', value: 'Core' }] }
    })
    const checklist = await window.arc.workUpsertNode({
      kind: 'checklist',
      title: 'Rapid Checklist',
      position: { x: 420, y: 100 },
      data: {
        kind: 'checklist',
        items: [
          { id: 'c1', text: 'First rapid item', checked: false, priority: 'high' },
          { id: 'c2', text: 'Second rapid item', checked: false, priority: 'normal' }
        ]
      }
    })
    const draft = await window.arc.workUpsertNode({
      kind: 'draft',
      title: 'Editable Draft',
      position: { x: 420, y: 340 },
      data: { kind: 'draft', format: 'markdown', content: 'Initial draft text' }
    })
    const table = await window.arc.workUpsertNode({
      kind: 'table',
      title: 'Sort Matrix',
      position: { x: 800, y: 100 },
      data: {
        kind: 'table',
        columns: [
          { key: 'name', label: 'Name', type: 'text' },
          { key: 'amount', label: 'Amount', type: 'number' }
        ],
        rows: [
          { name: 'Delta', amount: 100 },
          { name: 'Gamma', amount: 'TBD' },
          { name: 'Alpha', amount: -50 },
          { name: 'Beta', amount: 25 }
        ]
      }
    })
    const live = await window.arc.workUpsertNode({
      kind: 'live_page',
      title: 'Interactive Live Page',
      position: { x: 800, y: 380 },
      data: { kind: 'live_page', url: 'https://example.com', caption: 'Initial caption' }
    })
    return {
      objectiveId: objective.id,
      cardId: card.id,
      checklistId: checklist.id,
      draftId: draft.id,
      tableId: table.id,
      liveId: live.id
    }
  })

  await expect(workPage.locator('.work-node-objective')).toBeVisible()
  await expect(workPage.locator('.work-node-card')).toBeVisible()
  await expect(workPage.locator('.work-node-checklist')).toBeVisible()
  await expect(workPage.locator('.work-node-draft')).toBeVisible()
  await expect(workPage.locator('.work-node-table')).toBeVisible()
  await expect(workPage.locator('.work-node-live-page')).toBeVisible()

  await workPage.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((anim) => anim.finished))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await new Promise((r) => setTimeout(r, 300))

  // 1. ChecklistNode: rapid back-to-back clicks on 2 checkboxes persist BOTH checked states
  const checkboxes = workPage.locator('.work-node-checklist input[type="checkbox"]')
  await checkboxes.nth(0).click()
  await checkboxes.nth(1).click()
  await expect(checkboxes.nth(0)).toBeChecked()
  await expect(checkboxes.nth(1)).toBeChecked()
  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      const node = snap?.nodes.find((n) => n.id === ids.checklistId)
      const items = node?.data.kind === 'checklist' ? node.data.items : []
      return items.length === 2 && items.every((item) => item.checked)
    })
    .toBe(true)

  // 2. DraftNode: Edit -> Escape reverts; Edit -> Ctrl+Enter saves; maxLength === 12000
  const draftNode = workPage.locator('.work-node-draft')
  await draftNode.locator('button', { hasText: 'Edit' }).click()
  const draftEditor = draftNode.locator('.work-draft-editor')
  await expect(draftEditor).toBeVisible()
  await expect(draftEditor).toHaveAttribute('maxlength', '12000')
  await draftEditor.fill('Discarded draft text')
  await draftEditor.press('Escape')
  await expect(draftEditor).toHaveCount(0)
  await expect(draftNode.locator('.work-draft-content')).toHaveText('Initial draft text')

  await draftNode.locator('button', { hasText: 'Edit' }).click()
  await expect(draftEditor).toBeVisible()
  await draftEditor.fill('Saved via Ctrl+Enter')
  await draftEditor.press('Control+Enter')
  await expect(draftEditor).toHaveCount(0)
  await expect(draftNode.locator('.work-draft-content')).toHaveText('Saved via Ctrl+Enter')
  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      const node = snap?.nodes.find((n) => n.id === ids.draftId)
      return node?.data.kind === 'draft' ? node.data.content : null
    })
    .toBe('Saved via Ctrl+Enter')

  // 3. TableNode: keyboard Enter on .work-table-sort-btn updates aria-sort and does not treat 'TBD' as 0
  const tableNode = workPage.locator('.work-node-table')
  const amountHeader = tableNode.locator('thead th').nth(1)
  const amountSortBtn = amountHeader.locator('.work-table-sort-btn')
  await expect(amountHeader).toHaveAttribute('aria-sort', 'none')
  await amountSortBtn.focus()
  await amountSortBtn.press('Enter')
  await expect(amountHeader).toHaveAttribute('aria-sort', 'ascending')

  const ascCells = await tableNode.locator('tbody tr td:nth-child(2)').allTextContents()
  expect(ascCells).toEqual(['-50', '25', '100', 'TBD'])

  await amountSortBtn.press('Enter')
  await expect(amountHeader).toHaveAttribute('aria-sort', 'descending')
  const descCells = await tableNode.locator('tbody tr td:nth-child(2)').allTextContents()
  expect(descCells).toEqual(['TBD', '100', '25', '-50'])

  // 4. Zoom shortcuts: Control+=, Control+-, Control+0 update viewport zoom cleanly
  await workPage.locator('.react-flow__pane').click({ position: { x: 24, y: 240 } })
  const readZoom = () =>
    workPage.evaluate(() => {
      const vp = document.querySelector<HTMLElement>('.react-flow__viewport')
      const match = vp ? /scale\(([^)]+)\)/.exec(vp.style.transform) : null
      return match ? Number(match[1]) : NaN
    })

  await workPage.keyboard.press('Control+0')
  await new Promise((r) => setTimeout(r, 250))
  const zFit = await readZoom()
  expect(Number.isFinite(zFit)).toBe(true)

  await workPage.keyboard.press('Control+=')
  await expect.poll(readZoom).toBeGreaterThan(zFit)
  const zIn = await readZoom()

  await workPage.keyboard.press('Control+-')
  await expect.poll(readZoom).toBeLessThan(zIn)
  const zOut = await readZoom()

  await workPage.keyboard.press('Control+=')
  await expect.poll(readZoom).toBeGreaterThan(zOut)

  await workPage.keyboard.press('Control+0')
  await expect.poll(async () => Math.abs((await readZoom()) - zFit)).toBeLessThan(0.02)

  // 5. LivePageNode: reject javascript:alert(1) -> .work-inline-error + input stays open;
  //    accept localhost:3000 -> saves as http://localhost:3000/;
  //    click Peek directly while caption editor is open (not swallowed by blur collapse)
  const liveNode = workPage.locator('.work-node-live-page')
  await liveNode.locator('.work-live-url-edit').click()
  const urlInput = liveNode.locator('.work-inline-url-input')
  await expect(urlInput).toBeVisible()
  await urlInput.fill('javascript:alert(1)')
  await urlInput.press('Enter')
  await expect(liveNode.locator('.work-inline-error')).toBeVisible()
  await expect(urlInput).toBeVisible()

  await urlInput.fill('localhost:3000')
  await urlInput.press('Enter')
  await expect(urlInput).toHaveCount(0)
  await expect(liveNode.locator('.work-live-host')).toHaveText('localhost')
  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      const node = snap?.nodes.find((n) => n.id === ids.liveId)
      return node?.data.kind === 'live_page' ? node.data.url : null
    })
    .toBe('http://localhost:3000/')

  await liveNode.locator('.work-live-caption').dblclick()
  const captionEditor = liveNode.locator('.work-inline-textarea')
  await expect(captionEditor).toBeVisible()
  await captionEditor.fill('Edited while clicking Peek')
  await liveNode.locator('button', { hasText: 'Peek' }).click()
  await expect
    .poll(async () => (await state()).peek?.url, { message: 'Peek click must not be swallowed by blur collapse' })
    .toBe('http://localhost:3000/')

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Work Canvas bulk/cluster selection, atomic delete, 2-step Clear Canvas, Region Zoom, and Expand toggle', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1280, 820)
  })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // Seed graph: X -> A -> B -> C and disconnected D
  const seeded = await workPage.evaluate(async () => {
    const x = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Node X',
      position: { x: 40, y: 120 },
      data: { kind: 'card', summary: 'Upstream node X', fields: [] }
    })
    const a = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Node A',
      position: { x: 380, y: 120 },
      data: { kind: 'card', summary: 'Branch root A', fields: [] }
    })
    const b = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Node B',
      position: { x: 720, y: 120 },
      data: { kind: 'card', summary: 'Branch mid B', fields: [] }
    })
    const c = await window.arc.workUpsertNode({
      kind: 'draft',
      title: 'Node C',
      position: { x: 1060, y: 120 },
      data: { kind: 'draft', format: 'markdown', content: 'Branch leaf C' }
    })
    const d = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Node D',
      position: { x: 40, y: 460 },
      data: { kind: 'card', summary: 'Disconnected survivor D', fields: [] }
    })
    await window.arc.workConnectNodes({ sourceNodeId: x.id, targetNodeId: a.id, label: 'leads' })
    await window.arc.workConnectNodes({ sourceNodeId: a.id, targetNodeId: b.id, label: 'feeds' })
    await window.arc.workConnectNodes({ sourceNodeId: b.id, targetNodeId: c.id, label: 'outputs' })
    return { xId: x.id, aId: a.id, bId: b.id, cId: c.id, dId: d.id }
  })

  await expect(workPage.locator('.react-flow__node')).toHaveCount(5)
  await workPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

  // Keyboard shortcut isolation: typing v/h/z/Ctrl+A inside composer textarea must NOT toggle Select/Region or select nodes
  const composerInput = workPage.locator('[data-testid="work-composer-input"]')
  await composerInput.click()
  await composerInput.fill('vhz')
  await workPage.keyboard.press('Control+a')
  await expect(workPage.locator('[data-testid="work-selection-bar"]')).toHaveCount(0)
  await expect(workPage.locator('[data-testid="work-tool-select"]')).toHaveAttribute('aria-pressed', 'false')
  await expect(workPage.locator('[data-testid="work-tool-region"]')).toHaveAttribute('aria-pressed', 'false')

  // Toolbar Select toggle via V/H shortcuts
  await workPage.locator('.react-flow__pane').click({ position: { x: 24, y: 260 } })
  await workPage.keyboard.press('v')
  await expect(workPage.locator('[data-testid="work-tool-select"]')).toHaveAttribute('aria-pressed', 'true')
  await workPage.keyboard.press('h')
  await expect(workPage.locator('[data-testid="work-tool-select"]')).toHaveAttribute('aria-pressed', 'false')

  // Ctrl+A selects all 5 nodes, Escape clears selection
  await workPage.keyboard.press('Control+a')
  await expect(workPage.locator('[data-testid="work-selection-bar"]')).toContainText('5 selected')
  await workPage.keyboard.press('Escape')
  await expect(workPage.locator('[data-testid="work-selection-bar"]')).toHaveCount(0)

  // Click Node A -> Branch selects A, B, C (3 selected) -> Zoom selection -> Cluster selects X, A, B, C (4 selected) -> atomic Delete leaves D
  const nodeA = workPage.locator(`.react-flow__node[data-id="${seeded.aId}"]`)
  await nodeA.locator('.work-node-header').click()
  await expect(workPage.locator('[data-testid="work-selection-bar"]')).toContainText('1 selected')
  await expect(nodeA.locator('[data-testid="work-node-select-cluster"]')).toBeVisible()

  await workPage.locator('[data-testid="work-select-branch"]').click()
  await expect(workPage.locator('[data-testid="work-selection-bar"]')).toContainText('3 selected')
  expect(await workPage.locator(`.react-flow__node[data-id="${seeded.xId}"]`).evaluate((el) => el.classList.contains('selected'))).toBe(false)
  expect(await workPage.locator(`.react-flow__node[data-id="${seeded.dId}"]`).evaluate((el) => el.classList.contains('selected'))).toBe(false)

  await workPage.locator('[data-testid="work-zoom-selection"]').click()
  await workPage.locator('[data-testid="work-select-cluster"]').click()
  await expect(workPage.locator('[data-testid="work-selection-bar"]')).toContainText('4 selected')
  expect(await workPage.locator(`.react-flow__node[data-id="${seeded.dId}"]`).evaluate((el) => el.classList.contains('selected'))).toBe(false)

  await workPage.locator('[data-testid="work-delete-selected"]').click()
  await expect(workPage.locator('.react-flow__node')).toHaveCount(1)
  await expect
    .poll(async () => {
      const snap = await workPage.evaluate(() => window.arc.workLoad())
      return snap?.nodes.map((n) => n.id) ?? []
    })
    .toEqual([seeded.dId])

  // 2-step Clear Canvas: 1st click enters Confirm Clear (Escape cancels), 2nd click clears all nodes
  const clearBtn = workPage.locator('[data-testid="work-clear-canvas"]')
  await clearBtn.click()
  await expect(clearBtn).toHaveText('Confirm Clear')
  await expect(clearBtn).toHaveClass(/is-danger/)
  await expect(workPage.locator('.react-flow__node')).toHaveCount(1)
  await workPage.keyboard.press('Escape')
  await expect(clearBtn).toHaveText('Clear')

  await clearBtn.click()
  await expect(clearBtn).toHaveText('Confirm Clear')
  await clearBtn.click()
  await expect(workPage.locator('.react-flow__node')).toHaveCount(0)
  await expect.poll(async () => (await workPage.evaluate(() => window.arc.workLoad()))?.nodes.length ?? -1).toBe(0)

  // Region Zoom overlay drag updates viewport transform and returns to pan mode
  await workPage.evaluate(async () => {
    await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Region Top Left',
      position: { x: 0, y: 0 },
      data: { kind: 'card', summary: 'TL', fields: [] }
    })
    await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Region Bottom Right',
      position: { x: 1100, y: 700 },
      data: { kind: 'card', summary: 'BR', fields: [] }
    })
  })
  await expect(workPage.locator('.react-flow__node')).toHaveCount(2)
  await workPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

  const readTransform = () =>
    workPage.evaluate(() => document.querySelector<HTMLElement>('.react-flow__viewport')?.style.transform ?? '')
  const beforeRegionTransform = await readTransform()

  await workPage.locator('[data-testid="work-tool-region"]').click()
  const regionOverlay = workPage.locator('[data-testid="work-region-overlay"]')
  await expect(regionOverlay).toBeVisible()
  const overlayBox = (await regionOverlay.boundingBox())!
  await workPage.mouse.move(overlayBox.x + 140, overlayBox.y + 180)
  await workPage.mouse.down()
  await workPage.mouse.move(overlayBox.x + 420, overlayBox.y + 360, { steps: 8 })
  await workPage.mouse.up()

  await expect(regionOverlay).toHaveCount(0)
  await expect(workPage.locator('[data-testid="work-tool-region"]')).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(readTransform).not.toBe(beforeRegionTransform)

  // Expand / Restore window toggle hides and restores sidebar cleanly
  const expandBtn = workPage.locator('[data-testid="work-expand-toggle"]')
  expect((await state()).settings.sidebarVisible).toBe(true)
  await expandBtn.click()
  await expect(expandBtn).toHaveText('Expanded')
  await expect(expandBtn).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await state()).settings.sidebarVisible).toBe(false)

  await expandBtn.click()
  await expect(expandBtn).toHaveText('Expand')
  await expect(expandBtn).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(async () => (await state()).settings.sidebarVisible).toBe(true)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Sidebar bulk delete Work canvases and Resizable Work Split divider', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.win.setContentSize(1280, 820)
  })

  await openTab('/split-partner')
  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await createWorkCanvasViaSidebar(ui)
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(3)

  const selectToggle = ui.locator('[data-testid="work-section-select-toggle"]')
  await expect(selectToggle).toBeVisible()
  await selectToggle.click()

  const checkboxes = ui.locator('[data-testid="work-row-checkbox"]')
  await expect(checkboxes).toHaveCount(3)
  const bulkDeleteBtn = ui.locator('[data-testid="work-bulk-delete-btn"]')
  await expect(bulkDeleteBtn).toBeDisabled()

  await checkboxes.nth(0).check()
  await checkboxes.nth(1).check()
  await expect(bulkDeleteBtn).toBeEnabled()
  await expect(bulkDeleteBtn).toContainText('Delete (2)')
  await bulkDeleteBtn.click()

  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  await expect(selectToggle).toHaveCount(0)

  const remainingMeta = (await state()).workCanvases![0]
  await dispatch({ type: 'workOpen', id: remainingMeta.id })
  const workPage = await pageWithUrl(`work.html?id=${remainingMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await workPage.locator('[data-testid="work-split-toggle"]').click()
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)

  const splitHandle = ui.locator('[data-testid="work-split-handle"]')
  await expect(splitHandle).toBeVisible()
  const beforeViews = (await state()).layout.views
  const initialWorkWidth = beforeViews[0].rect.width

  const handleBox = (await splitHandle.boundingBox())!
  await ui.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
  await ui.mouse.down()
  await ui.mouse.move(handleBox.x + handleBox.width / 2 + 120, handleBox.y + handleBox.height / 2, { steps: 8 })
  await ui.mouse.up()

  await expect
    .poll(async () => (await state()).layout.views[0]?.rect.width ?? 0)
    .toBeGreaterThan(initialWorkWidth + 40)

  await splitHandle.dblclick()
  await expect
    .poll(async () => {
      const views = (await state()).layout.views
      return views.length >= 2 ? Math.abs(views[0].rect.width - views[1].rect.width) : 999
    })
    .toBeLessThan(20)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('Thread Log Drawer, ObjectiveNode AI reply tracking across turns, T3 statev2 sync, and agy5 provider filter pills', async () => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  const t3Home = scratchFolder()
  for (const dir of ['bin', 'caches', 'userdata']) mkdirSync(join(t3Home, dir), { recursive: true })
  const cliScript = join(t3Home, 'bin', 't3-cli.mjs')
  writeFileSync(cliScript, 'process.exit(0)\n', 'utf8')
  const launcherPath = join(t3Home, 'bin', process.platform === 'win32' ? 't3.cmd' : 't3')
  if (process.platform === 'win32') {
    writeFileSync(launcherPath, `@"${process.execPath}" "%~dp0\\t3-cli.mjs" %*\r\n`, 'utf8')
  } else {
    writeFileSync(launcherPath, `#!/usr/bin/env sh\n"${process.execPath}" "$(dirname "$0")/t3-cli.mjs" "$@"\n`, {
      mode: 0o755
    })
  }

  const providerInstances: Record<string, unknown> = {}
  for (let slot = 1; slot <= 5; slot++) {
    const id = slot === 1 ? 'antigravity' : `antigravity_${slot}`
    providerInstances[id] = { driver: 'antigravity', enabled: true, displayName: `agy${slot}` }
    writeFileSync(
      join(t3Home, 'caches', `${id}.json`),
      JSON.stringify({
        displayName: `agy${slot}`,
        status: 'ready',
        auth: { status: 'authenticated' },
        models: [{ slug: `gemini-slot-${slot}`, name: `Gemini Slot ${slot}`, isDefault: slot === 1 }]
      }),
      'utf8'
    )
  }
  writeFileSync(
    join(t3Home, 'userdata', 'settings.json'),
    JSON.stringify({ providerInstances, favorites: [] }),
    'utf8'
  )

  const db = new DatabaseSync(join(t3Home, 'userdata', 'statev2.sqlite'))
  try {
    db.exec(`
      CREATE TABLE projection_projects (
        project_id TEXT, title TEXT, workspace_root TEXT, default_model_selection_json TEXT,
        deleted_at TEXT, archived_at TEXT, updated_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT, title TEXT, project_id TEXT, provider_instance_id TEXT,
        created_at TEXT, deleted_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT, thread_id TEXT, role TEXT, streaming INTEGER,
        created_at TEXT, updated_at TEXT, payload_json TEXT
      );
    `)
    db.prepare('INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'proj-e2e',
      'E2E Project',
      process.cwd(),
      null,
      null,
      null,
      '2026-12-08T04:00:00.000Z'
    )
    db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)').run(
      'thread-sync-1',
      'Work: Synced Canvas',
      'proj-e2e',
      'antigravity_5',
      '2026-12-08T04:01:00.000Z',
      null
    )
    const insertMsg = db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?, ?)')
    insertMsg.run(
      'm-1',
      'thread-sync-1',
      'user',
      0,
      '2026-12-08T04:01:01.000Z',
      '2026-12-08T04:01:01.000Z',
      JSON.stringify({
        id: 'm-1',
        role: 'user',
        text: 'Work Canvas ID: canvas-1\n\nObjective Node ID: obj-1\n\nUser request:\nTurn 1 question for agy5',
        streaming: false,
        createdAt: '2026-12-08T04:01:01.000Z',
        updatedAt: '2026-12-08T04:01:01.000Z'
      })
    )
    insertMsg.run(
      'm-2',
      'thread-sync-1',
      'assistant',
      0,
      '2026-12-08T04:01:05.000Z',
      '2026-12-08T04:01:05.000Z',
      JSON.stringify({
        id: 'm-2',
        role: 'assistant',
        text: 'Turn 1 full reply from agy5',
        streaming: false,
        createdAt: '2026-12-08T04:01:05.000Z',
        updatedAt: '2026-12-08T04:01:05.000Z'
      })
    )
    insertMsg.run(
      'm-3',
      'thread-sync-1',
      'user',
      0,
      '2026-12-08T04:02:01.000Z',
      '2026-12-08T04:02:01.000Z',
      JSON.stringify({
        id: 'm-3',
        role: 'user',
        text: 'Turn 2 follow-up prompt',
        streaming: false,
        createdAt: '2026-12-08T04:02:01.000Z',
        updatedAt: '2026-12-08T04:02:01.000Z'
      })
    )
    insertMsg.run(
      'm-4',
      'thread-sync-1',
      'assistant',
      0,
      '2026-12-08T04:02:05.000Z',
      '2026-12-08T04:02:05.000Z',
      JSON.stringify({
        id: 'm-4',
        role: 'assistant',
        text: 'Turn 2 reply while Turn 1 remains intact',
        streaming: false,
        createdAt: '2026-12-08T04:02:05.000Z',
        updatedAt: '2026-12-08T04:02:05.000Z'
      })
    )
  } finally {
    db.close()
  }

  await restart({ YARC_T3_HOME: t3Home })

  const ui = await sidebar()
  await createWorkCanvasViaSidebar(ui)
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const canvasMeta = (await state()).workCanvases![0]

  const workPage = await pageWithUrl(`work.html?id=${canvasMeta.id}`)
  workPage.on('pageerror', (err) => pageErrors.push(err.message))
  workPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // Verify T3 provider filter pills (All, agy1..agy5) in WorkComposer
  const t3Picker = workPage.locator('[data-testid="work-t3-model-picker"]')
  await expect(t3Picker).toBeVisible()
  await t3Picker.click()

  const filterBar = workPage.locator('[data-testid="work-t3-provider-filters"]')
  await expect(filterBar).toBeVisible()
  await expect(filterBar.locator('[data-testid="work-t3-provider-filter-all"]')).toBeVisible()
  await expect(filterBar.locator('[data-testid="work-t3-provider-filter-antigravity_5"]')).toBeVisible()

  await filterBar.locator('[data-testid="work-t3-provider-filter-antigravity_5"]').click()
  const modelPopover = workPage.locator('[data-testid="work-t3-model-popover"]')
  await expect(modelPopover.locator('.work-t3-model-row')).toHaveCount(1)
  await expect(modelPopover.locator('.work-t3-model-row')).toContainText('Gemini Slot 5')

  await workPage.keyboard.press('Escape')
  await expect(modelPopover).toHaveCount(0)

  // Seed an ObjectiveNode and bind thread-sync-1 to exercise real T3 statev2.sqlite sync + ObjectiveNode reply + Thread Log Drawer
  await workPage.evaluate(async () => {
    await window.arc.workUpsertNode({
      kind: 'objective',
      title: 'Synced Objective',
      position: { x: 80, y: 120 },
      data: { kind: 'objective', prompt: 'Turn 1 question for agy5', status: 'done' }
    })
  })
  await app.evaluate(
    (_electron, { profileId, canvasId }) => {
      const work = (globalThis as any).arcBrowser.work
      work.setT3Binding(profileId, canvasId, {
        projectId: 'proj-e2e',
        providerInstanceId: 'antigravity_5',
        model: 'gemini-slot-5',
        threadId: 'thread-sync-1'
      })
    },
    { profileId: canvasMeta.profileId, canvasId: canvasMeta.id }
  )

  await workPage.locator('[data-testid="work-chat-toggle"]').click()
  const drawer = workPage.locator('[data-testid="work-chat-drawer"]')
  await expect(drawer).toBeVisible()
  await workPage.locator('[data-testid="work-chat-sync"]').click()

  await expect(drawer.locator('[data-testid="work-chat-message"]')).toHaveCount(4)
  await expect(drawer).toContainText('Turn 1 question for agy5')
  await expect(drawer).not.toContainText('Work Canvas ID:')
  await expect(drawer).toContainText('Turn 1 full reply from agy5')
  await expect(drawer).toContainText('Turn 2 follow-up prompt')
  await expect(drawer).toContainText('Turn 2 reply while Turn 1 remains intact')

  // ObjectiveNode shows latest AI reply and Thread Log (4) button
  const objectiveReply = workPage.locator('[data-testid="work-objective-reply"]')
  await expect(objectiveReply).toBeVisible()
  await expect(objectiveReply).toContainText('Turn 2 reply while Turn 1 remains intact')
  const openLogBtn = workPage.locator('[data-testid="work-objective-open-log"]')
  await expect(openLogBtn).toHaveText('Thread Log (4)')

  await workPage.locator('[data-testid="work-chat-close"]').click()
  await expect(drawer).toHaveCount(0)
  await openLogBtn.click()
  await expect(drawer).toBeVisible()

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})
