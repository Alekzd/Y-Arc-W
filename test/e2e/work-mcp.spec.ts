import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { Space } from '../../src/shared/types'
import { app, dispatch, space, useApp, userData } from './app'

useApp()

interface ToolResult {
  content: { type: string; text?: string; data?: string }[]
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
      clientInfo: { name: 'Work E2E Client', version: '1.0' }
    }
  })
  expect(init.status).toBe(200)
  const initJson = JSON.parse(init.body) as { result: { capabilities: { tools?: object } } }
  expect(initJson.result.capabilities.tools).toBeTruthy()

  const sessionHeaders = { 'Mcp-Session-Id': String(init.headers['mcp-session-id']) }
  const notify = await postMcp(port, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionHeaders)
  expect(notify.status).toBe(202)

  let nextId = 1
  const listTools = async (): Promise<{ name: string }[]> => {
    const reply = await postMcp(port, { jsonrpc: '2.0', id: nextId++, method: 'tools/list' }, sessionHeaders)
    expect(reply.status).toBe(200)
    return (JSON.parse(reply.body) as { result: { tools: { name: string }[] } }).result.tools
  }

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
    const reply = await postMcp(
      port,
      { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } },
      sessionHeaders
    )
    expect(reply.status).toBe(200)
    return (JSON.parse(reply.body) as { result: ToolResult }).result
  }

  return {
    port,
    listTools,
    call,
    text: async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
      const result = await call(name, args)
      expect(result.isError).not.toBe(true)
      return result.content[0]?.text ?? ''
    }
  }
}

async function startHtmlServer(html: string): Promise<{ server: Server; port: number }> {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, port }
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

test('live HTTP MCP end-to-end: 8 work_* tools, SQLite persistence, and Auto-Read cross-site workers', async () => {
  const servers: Server[] = []
  try {
    const port = await freePort()
    await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
    const activeSpace: Space = await space()
    await dispatch({ type: 'updateSpace', id: activeSpace.id, agentAccess: 'act' })

    const mcp = await connectMcp(port)

    const tools = await mcp.listTools()
    const toolNames = tools.map((t) => t.name)
    for (const expectedName of [
      'work_list_canvases',
      'work_read_canvas',
      'work_create_canvas',
      'work_upsert_node',
      'work_connect_nodes',
      'work_auto_layout',
      'work_open_worker',
      'work_close_worker'
    ]) {
      expect(toolNames).toContain(expectedName)
    }

    // 1. Canvas CRUD + SQLite persistence on disk under Profiles/<profileId>/work.sqlite
    const createdCanvas = JSON.parse(
      await mcp.text('work_create_canvas', { title: 'Phase 2 E2E Canvas', space_id: activeSpace.id })
    ) as { id: string; spaceId: string; profileId: string; title: string; revision: number }
    expect(createdCanvas.title).toBe('Phase 2 E2E Canvas')
    expect(createdCanvas.spaceId).toBe(activeSpace.id)
    expect(createdCanvas.profileId).toBe(activeSpace.profileId)
    expect(createdCanvas.revision).toBe(1)

    const sqlitePath = join(userData, 'Profiles', activeSpace.profileId, 'work.sqlite')
    expect(existsSync(sqlitePath)).toBe(true)

    const cardNode = JSON.parse(
      await mcp.text('work_upsert_node', {
        canvas_id: createdCanvas.id,
        kind: 'card',
        title: 'Vendor Summary',
        position: { x: 20, y: 20 },
        data: {
          summary: 'Verified vendor capability',
          fields: [{ label: 'Tier', value: 'Enterprise' }],
          badge: 'Primary'
        }
      })
    ) as { id: string; kind: string; title: string; revision: number }
    expect(cardNode.kind).toBe('card')
    expect(cardNode.revision).toBe(1)

    const tableNode = JSON.parse(
      await mcp.text('work_upsert_node', {
        canvas_id: createdCanvas.id,
        kind: 'table',
        title: 'Comparison Matrix',
        position: { x: 20, y: 20 },
        data: {
          columns: [
            { key: 'name', label: 'Name', type: 'text' },
            { key: 'score', label: 'Score', type: 'number' }
          ],
          rows: [
            { name: 'Alpha', score: 95 },
            { name: 'Beta', score: 88 }
          ]
        }
      })
    ) as { id: string; kind: string; title: string; revision: number }
    expect(tableNode.kind).toBe('table')
    expect(tableNode.revision).toBe(1)

    const edge = JSON.parse(
      await mcp.text('work_connect_nodes', {
        canvas_id: createdCanvas.id,
        source_node_id: cardNode.id,
        target_node_id: tableNode.id,
        label: 'feeds'
      })
    ) as { id: string; sourceNodeId: string; targetNodeId: string; label: string }
    expect(edge.sourceNodeId).toBe(cardNode.id)
    expect(edge.targetNodeId).toBe(tableNode.id)
    expect(edge.label).toBe('feeds')

    const laidOut = JSON.parse(
      await mcp.text('work_auto_layout', { canvas_id: createdCanvas.id })
    ) as {
      canvas: { id: string; revision: number }
      nodes: { id: string; position: { x: number; y: number } }[]
      edges: { id: string }[]
    }
    const cardAfterLayout = laidOut.nodes.find((n) => n.id === cardNode.id)!
    const tableAfterLayout = laidOut.nodes.find((n) => n.id === tableNode.id)!
    expect(tableAfterLayout.position.x).toBeGreaterThan(cardAfterLayout.position.x)

    const snapshot = parseUntrustedJson<{
      canvas: { id: string; title: string }
      nodes: { id: string; kind: string }[]
      edges: { id: string; label: string }[]
    }>(await mcp.text('work_read_canvas', { canvas_id: createdCanvas.id }))
    expect(snapshot.canvas.id).toBe(createdCanvas.id)
    expect(snapshot.canvas.title).toBe('Phase 2 E2E Canvas')
    expect(snapshot.nodes).toHaveLength(2)
    expect(snapshot.edges).toHaveLength(1)
    expect(snapshot.edges[0].label).toBe('feeds')

    // 2. Two distinct local HTTP servers/origins: Auto-Read cross-site GET + read_page + cleanup
    const s1 = await startHtmlServer(
      '<!doctype html><html><head><title>Server One</title></head><body><h1>Origin One Heading</h1><p>Extracted alpha content from server one.</p></body></html>'
    )
    servers.push(s1.server)

    const s2 = await startHtmlServer(
      '<!doctype html><html><head><title>Server Two</title></head><body><h1>Origin Two Heading</h1><p>Extracted beta content from server two.</p></body></html>'
    )
    servers.push(s2.server)

    const w1 = JSON.parse(
      await mcp.text('work_open_worker', {
        url: `http://127.0.0.1:${s1.port}/alpha`,
        space_id: activeSpace.id
      })
    ) as { worker_id: string; active_workers: number; title: string }
    expect(w1.worker_id).toMatch(/^work_/)
    expect(w1.active_workers).toBe(1)

    const page1Text = await mcp.text('read_page', { tab_id: w1.worker_id, mode: 'text' })
    expect(page1Text).toContain('Origin One Heading')
    expect(page1Text).toContain('Extracted alpha content from server one.')

    // Opening a second distinct origin (localhost + different port) after read_page must succeed without approval modal
    const w2 = JSON.parse(
      await mcp.text('work_open_worker', {
        url: `http://localhost:${s2.port}/beta`,
        space_id: activeSpace.id
      })
    ) as { worker_id: string; active_workers: number; title: string }
    expect(w2.worker_id).toMatch(/^work_/)
    expect(w2.worker_id).not.toBe(w1.worker_id)
    expect(w2.active_workers).toBe(2)

    const pendingApproval = await app.evaluate(() => (globalThis as any).arcBrowser.agent.approvals.current)
    expect(pendingApproval).toBeUndefined()

    const page2Text = await mcp.text('read_page', { tab_id: w2.worker_id, mode: 'text' })
    expect(page2Text).toContain('Origin Two Heading')
    expect(page2Text).toContain('Extracted beta content from server two.')

    const close1 = JSON.parse(
      await mcp.text('work_close_worker', { worker_id: w1.worker_id })
    ) as { closed: boolean; active_workers: number }
    expect(close1.closed).toBe(true)
    expect(close1.active_workers).toBe(1)

    const close2 = JSON.parse(
      await mcp.text('work_close_worker', { worker_id: w2.worker_id })
    ) as { closed: boolean; active_workers: number }
    expect(close2.closed).toBe(true)
    expect(close2.active_workers).toBe(0)
  } finally {
    for (const srv of servers) {
      await closeServer(srv)
    }
  }
})
