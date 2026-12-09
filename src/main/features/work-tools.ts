import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { agentSpaces, isWebUrl, untrusted } from '../../shared/agent.ts'
import type { ID, PersistedState, Space } from '../../shared/types.ts'
import { isWorkWorkerId, WORK_NODE_KINDS } from '../../shared/work.ts'
import type { WorkPool, WorkWorkerWebContents } from '../core/work-pool.ts'
import { objectSchema, type AgentContent, type AgentTool } from '../net/agent-server.ts'
import type { WorkService } from './work.ts'

const DEFAULT_LOAD_WAIT_MS = 15_000
const DEFAULT_SETTLE_MS = 400

export interface AgentWorkHost<TSession = unknown, TWc extends WorkWorkerWebContents = WorkWorkerWebContents> {
  readonly state: PersistedState
  readonly work: WorkService
  readonly workPool: WorkPool<TSession, TWc>
  readonly profiles: {
    get(profileId: ID): { session: TSession }
  }
}

export interface AgentWorkApprovals<TWc extends WorkWorkerWebContents = WorkWorkerWebContents> {
  guard(page: TWc, client: string, options?: { autoRead?: boolean }): Promise<boolean>
  allow(
    request: { url: string; method: string; navigation: boolean; secretField?: boolean; autoRead?: boolean },
    client: string
  ): Promise<boolean>
  inputSent(page: TWc): void
}

export interface AgentWorkOptions {
  loadWaitMs?: number
  settleMs?: number
}

export const WORK_TOOLS: AgentTool[] = [
  {
    name: 'work_list_canvases',
    description: 'Lists Work canvases in the spaces you may read.',
    inputSchema: objectSchema({
      space_id: { type: 'string', description: 'Only canvases in this space.' }
    })
  },
  {
    name: 'work_read_canvas',
    description: 'Reads one Work canvas snapshot in full: metadata, nodes, and edges.',
    inputSchema: objectSchema(
      {
        canvas_id: { type: 'string', description: 'Work canvas id.' }
      },
      ['canvas_id']
    )
  },
  {
    name: 'work_create_canvas',
    description: 'Creates a new Work canvas in a space you may act in.',
    inputSchema: objectSchema(
      {
        title: { type: 'string', description: 'Title for the new Work canvas.' },
        space_id: { type: 'string', description: 'Space id you may act in. Default: the first space you may act in.' }
      },
      ['title']
    )
  },
  {
    name: 'work_upsert_node',
    description: 'Creates or updates a structured node on a Work canvas in a space you may act in.',
    inputSchema: objectSchema(
      {
        canvas_id: { type: 'string', description: 'Work canvas id.' },
        id: { type: 'string', description: 'Node id to update, or custom id for a new node.' },
        kind: { type: 'string', enum: [...WORK_NODE_KINDS], description: 'Node kind.' },
        title: { type: 'string', description: 'Node title.' },
        position: {
          type: 'object',
          description: 'Optional position { x, y, width?, height? }.',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' }
          }
        },
        data: { type: 'object', description: 'Node payload matching its kind.' },
        expected_revision: { type: 'number', description: 'Optional expected node revision for optimistic concurrency.' }
      },
      ['canvas_id', 'kind', 'title', 'data']
    )
  },
  {
    name: 'work_connect_nodes',
    description: 'Connects two nodes on a Work canvas with a directed edge.',
    inputSchema: objectSchema(
      {
        canvas_id: { type: 'string', description: 'Work canvas id.' },
        source_node_id: { type: 'string', description: 'Source node id.' },
        target_node_id: { type: 'string', description: 'Target node id.' },
        label: { type: 'string', description: 'Optional edge label.' }
      },
      ['canvas_id', 'source_node_id', 'target_node_id']
    )
  },
  {
    name: 'work_auto_layout',
    description: 'Recomputes deterministic layered positions for all nodes on a Work canvas.',
    inputSchema: objectSchema(
      {
        canvas_id: { type: 'string', description: 'Work canvas id.' }
      },
      ['canvas_id']
    )
  },
  {
    name: 'work_open_worker',
    description:
      'Opens an http(s) URL in a background worker page (capped at 3 concurrent workers) for a space you may act in. Returns a worker_id usable with read_page, find, wait_for, inspect, navigate, click, type, press_key, and scroll.',
    inputSchema: objectSchema(
      {
        url: { type: 'string', description: 'http(s) URL to open in the background worker.' },
        space_id: { type: 'string', description: 'Space id you may act in. Default: the first space you may act in.' }
      },
      ['url']
    )
  },
  {
    name: 'work_close_worker',
    description: 'Closes and destroys a background worker opened with work_open_worker, freeing its slot.',
    inputSchema: objectSchema(
      {
        worker_id: { type: 'string', description: 'Background worker id to close.' }
      },
      ['worker_id']
    )
  }
]

const textContent = (value: string): AgentContent[] => [{ type: 'text', text: value }]

async function loadUrl(page: WorkWorkerWebContents, url: string, timeoutMs: number): Promise<string | undefined> {
  const aborted = -3
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = page.loadURL(url).then(
    () => undefined,
    (err: { errno?: number; message?: string }) => (err?.errno === aborted ? undefined : String(err?.message ?? err))
  )
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(`still loading after ${timeoutMs / 1000} seconds`), timeoutMs)
  })
  try {
    return await Promise.race([outcome, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export function waitWorkerLoaded(page: WorkWorkerWebContents, waitMs = DEFAULT_LOAD_WAIT_MS): Promise<void> {
  if (page.isDestroyed() || (!page.isLoading() && page.getURL())) return Promise.resolve()
  const emitter = page as Partial<{
    on(event: 'did-stop-loading', listener: () => void): unknown
    once(event: 'destroyed', listener: () => void): unknown
    removeListener(event: string, listener: () => void): unknown
  }>
  if (typeof emitter.on !== 'function' || typeof emitter.removeListener !== 'function') {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      emitter.removeListener!('did-stop-loading', done)
      emitter.removeListener!('destroyed', done)
      resolve()
    }
    const timer = setTimeout(done, waitMs)
    emitter.on!('did-stop-loading', done)
    emitter.once?.('destroyed', done)
  })
}

export class AgentWork<TSession = unknown, TWc extends WorkWorkerWebContents = WorkWorkerWebContents> {
  private readonly host: AgentWorkHost<TSession, TWc>
  private readonly approvals: AgentWorkApprovals<TWc>
  private readonly loadWaitMs: number
  private readonly settleMs: number

  constructor(host: AgentWorkHost<TSession, TWc>, approvals: AgentWorkApprovals<TWc>, options?: AgentWorkOptions) {
    this.host = host
    this.approvals = approvals
    this.loadWaitMs = options?.loadWaitMs ?? DEFAULT_LOAD_WAIT_MS
    this.settleMs = options?.settleMs ?? DEFAULT_SETTLE_MS
  }

  /** Resolves an active background worker by id, checks space access, refreshes idle TTL, and returns its WebContents and spaceId. */
  resolveWorker(id: string, acting: boolean): { wc: TWc; spaceId: ID } {
    if (!isWorkWorkerId(id)) {
      throw new Error(`Invalid worker id: ${id}`)
    }
    const handle = this.host.workPool.get(id)
    if (!handle || handle.wc.isDestroyed()) {
      throw new Error(`No active worker ${id}. Open one with work_open_worker.`)
    }
    if (!this.hasSpaceAccess(handle.spaceId, acting)) {
      throw new Error(`No worker ${id} in a space you may ${acting ? 'act' : 'read'} in.`)
    }
    return { wc: handle.wc, spaceId: handle.spaceId }
  }

  async run(name: string, args: Record<string, unknown>, client: string, live: () => boolean = () => true): Promise<AgentContent[]> {
    switch (name) {
      case 'work_list_canvases':
        return this.listCanvases(args.space_id)
      case 'work_read_canvas':
        return this.readCanvas(args.canvas_id)
      case 'work_create_canvas':
        return this.createCanvas(args.title, args.space_id)
      case 'work_upsert_node':
        return this.upsertNode(args)
      case 'work_connect_nodes':
        return this.connectNodes(args)
      case 'work_auto_layout':
        return this.autoLayout(args.canvas_id)
      case 'work_open_worker':
        return this.openWorker(String(args.url ?? ''), optionalId(args.space_id), client, live)
      case 'work_close_worker':
        return this.closeWorker(String(args.worker_id ?? ''))
      default:
        throw new Error(`Unknown work tool: ${name}`)
    }
  }

  private readableSpaces(spaceId?: string): Space[] {
    const allowed = agentSpaces(this.host.state)
    if (spaceId) {
      const match = allowed.find((space) => space.id === spaceId)
      if (!match) throw new Error(`No space ${spaceId} you may read. The user can allow it per space in YARC’s Settings → AI Apps.`)
      return [match]
    }
    if (!allowed.length) throw new Error('No space you may read. The user can allow it per space in YARC’s Settings → AI Apps.')
    return allowed
  }

  private actableSpace(spaceId?: string): Space {
    const acting = agentSpaces(this.host.state).filter((space) => space.agentAccess === 'act')
    if (spaceId) {
      const match = acting.find((space) => space.id === spaceId)
      if (!match) throw new Error(`No space ${spaceId} you may act in. The user can allow it per space in YARC’s Settings → AI Apps.`)
      return match
    }
    if (!acting.length) throw new Error('No space you may act in. The user can allow it per space in YARC’s Settings → AI Apps.')
    return acting[0]
  }

  private hasSpaceAccess(spaceId: ID, acting: boolean): boolean {
    const space = this.host.state.spaces.find((candidate) => candidate.id === spaceId)
    return !!space && (acting ? space.agentAccess === 'act' : !!space.agentAccess)
  }

  private findAccessibleCanvasMeta(rawCanvasId: unknown, acting: boolean) {
    const canvasId = typeof rawCanvasId === 'string' ? rawCanvasId.trim() : ''
    if (!canvasId) throw new Error('canvas_id is required.')
    const spaces = agentSpaces(this.host.state).filter((space) => !acting || space.agentAccess === 'act')
    const profileIds = [...new Set(spaces.map((space) => space.profileId))]
    const hit = profileIds.length ? this.host.work.findCanvasMeta(profileIds, canvasId) : undefined
    if (!hit || !spaces.some((space) => space.id === hit.meta.spaceId)) {
      throw new Error(`No canvas ${canvasId} in a space you may ${acting ? 'act' : 'read'} in.`)
    }
    return hit
  }

  private listCanvases(rawSpaceId: unknown): AgentContent[] {
    const spaces = this.readableSpaces(optionalId(rawSpaceId))
    const canvases = spaces.flatMap((space) => this.host.work.listCanvases(space.profileId, space.id))
    return textContent(JSON.stringify(canvases, null, 1))
  }

  private readCanvas(rawCanvasId: unknown): AgentContent[] {
    const { profileId, meta } = this.findAccessibleCanvasMeta(rawCanvasId, false)
    const snapshot = this.host.work.getCanvas(profileId, meta.id)
    if (!snapshot) throw new Error(`Canvas not found: ${meta.id}`)
    return textContent(untrusted(JSON.stringify(snapshot, null, 1), randomUUID()))
  }

  private createCanvas(rawTitle: unknown, rawSpaceId: unknown): AgentContent[] {
    const space = this.actableSpace(optionalId(rawSpaceId))
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : ''
    if (!title) throw new Error('title: title is required')
    const meta = this.host.work.createCanvas(space.profileId, space.id, title)
    return textContent(JSON.stringify(meta, null, 1))
  }

  private upsertNode(args: Record<string, unknown>): AgentContent[] {
    const { profileId, meta } = this.findAccessibleCanvasMeta(args.canvas_id, true)
    const node = this.host.work.upsertNode(profileId, meta.id, {
      id: args.id,
      kind: args.kind,
      title: args.title,
      position: args.position,
      data: args.data,
      expectedRevision: args.expected_revision
    })
    return textContent(JSON.stringify(node, null, 1))
  }

  private connectNodes(args: Record<string, unknown>): AgentContent[] {
    const { profileId, meta } = this.findAccessibleCanvasMeta(args.canvas_id, true)
    const edge = this.host.work.connectNodes(profileId, meta.id, {
      sourceNodeId: args.source_node_id,
      targetNodeId: args.target_node_id,
      label: args.label
    })
    return textContent(JSON.stringify(edge, null, 1))
  }

  private autoLayout(rawCanvasId: unknown): AgentContent[] {
    const { profileId, meta } = this.findAccessibleCanvasMeta(rawCanvasId, true)
    const updated = this.host.work.autoLayout(profileId, meta.id)
    if (!updated) throw new Error(`Canvas not found: ${meta.id}`)
    return textContent(JSON.stringify(updated, null, 1))
  }

  private async openWorker(rawUrl: string, spaceId: string | undefined, client: string, live: () => boolean): Promise<AgentContent[]> {
    const url = rawUrl.trim()
    if (!isWebUrl(url)) throw new Error('Only http and https URLs.')
    const space = this.actableSpace(spaceId)
    if (!live()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
    if (!(await this.approvals.allow({ url, method: 'GET', navigation: true, autoRead: true }, client))) {
      throw new Error('The user didn’t allow that.')
    }
    if (!live() || !this.hasSpaceAccess(space.id, true)) {
      throw new Error('That space no longer allows acting.')
    }

    const { session } = this.host.profiles.get(space.profileId)
    const handle = this.host.workPool.open(space.id, space.profileId, session)

    const ensureActive = () => {
      if (!live()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
      if (!this.hasSpaceAccess(space.id, true)) throw new Error('That space no longer allows acting.')
      if (handle.wc.isDestroyed()) throw new Error(`Worker ${handle.id} was destroyed before finishing.`)
    }

    try {
      ensureActive()
      const guarded = await this.approvals.guard(handle.wc, client, { autoRead: true })
      if (!guarded) {
        throw new Error(`YARC can’t watch the requests of worker ${handle.id}, so it won’t load ${url} in it.`)
      }
      ensureActive()
      this.approvals.inputSent(handle.wc)
      const failed = await loadUrl(handle.wc, url, this.loadWaitMs)
      if (failed) {
        throw new Error(`Worker ${handle.id} didn’t load ${url}: ${failed}`)
      }
      if (this.settleMs > 0) await sleep(this.settleMs)
      await waitWorkerLoaded(handle.wc, this.loadWaitMs)
      ensureActive()
      this.host.workPool.touch(handle.id)

      return textContent(
        JSON.stringify(
          {
            worker_id: handle.id,
            space_id: space.id,
            url: handle.wc.getURL(),
            title: handle.wc.getTitle(),
            active_workers: this.host.workPool.size,
            max_workers: this.host.workPool.max
          },
          null,
          1
        )
      )
    } catch (err) {
      this.host.workPool.close(handle.id)
      throw err
    }
  }

  private closeWorker(rawWorkerId: string): AgentContent[] {
    const workerId = rawWorkerId.trim()
    if (!isWorkWorkerId(workerId)) {
      throw new Error(`Invalid worker id: ${workerId}`)
    }
    const existing = this.host.workPool.get(workerId)
    if (existing) {
      if (!this.hasSpaceAccess(existing.spaceId, true)) {
        throw new Error(`No worker ${workerId} in a space you may act in.`)
      }
    } else {
      // Even when closing an already-gone worker id, require at least one actable space.
      this.actableSpace()
    }
    const closed = this.host.workPool.close(workerId)
    return textContent(
      JSON.stringify(
        {
          closed,
          worker_id: workerId,
          active_workers: this.host.workPool.size
        },
        null,
        1
      )
    )
  }
}

function optionalId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed || undefined
}
