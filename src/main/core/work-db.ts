import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { WorkCanvasT3Binding, WorkCanvasT3BindingPatch } from '../../shared/t3-bridge.ts'
import type { ID } from '../../shared/types.ts'
import {
  autoLayoutNodes,
  findNonOverlappingPosition,
  truncateUtf16Safe,
  WORK_MAX_EDGE_LABEL_CHARS,
  WORK_MAX_EDGES_PER_CANVAS,
  WORK_MAX_NODES_PER_CANVAS,
  WORK_MAX_TITLE_CHARS,
  type WorkCanvasMessage,
  type WorkCanvasMeta,
  type WorkCanvasSnapshot,
  type WorkEdge,
  type WorkEdgeCreateInput,
  type WorkMessageRole,
  type WorkMessageStatus,
  type WorkNode,
  type WorkNodeData,
  type WorkNodeKind,
  type WorkNodePosition,
  type WorkNodeUpsertInput
} from '../../shared/work.ts'

interface CanvasRow {
  id: string
  space_id: string
  profile_id: string
  title: string
  created_at: number
  updated_at: number
  revision: number
}

interface T3BindingRow {
  canvas_id: string
  project_id: string | null
  thread_id: string | null
  provider_instance_id: string | null
  model: string | null
  options_json: string | null
  updated_at: number
}

interface NodeRow {
  id: string
  canvas_id: string
  kind: string
  title: string
  pos_x: number
  pos_y: number
  width: number | null
  height: number | null
  data_json: string
  created_at: number
  updated_at: number
  revision: number
}

interface EdgeRow {
  id: string
  canvas_id: string
  source_node_id: string
  target_node_id: string
  label: string
  created_at: number
}

interface MessageRow {
  id: string
  canvas_id: string
  node_id: string | null
  run_id: string | null
  role: string
  text: string
  preset_label: string | null
  instance_alias: string | null
  status: string | null
  thread_id: string | null
  created_at: number
  updated_at: number
}

export class WorkRevisionConflictError extends Error {
  readonly canvasId: ID
  readonly expectedRevision: number
  readonly actualRevision: number

  constructor(canvasId: ID, expectedRevision: number, actualRevision: number) {
    super(`Revision conflict on canvas ${canvasId}: expected ${expectedRevision}, actual ${actualRevision}`)
    this.name = 'WorkRevisionConflictError'
    this.canvasId = canvasId
    this.expectedRevision = expectedRevision
    this.actualRevision = actualRevision
  }
}

function toCanvasMeta(row: CanvasRow): WorkCanvasMeta {
  return {
    id: row.id,
    spaceId: row.space_id,
    profileId: row.profile_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision
  }
}

function toNode(row: NodeRow): WorkNode {
  const position: WorkNodePosition = {
    x: row.pos_x,
    y: row.pos_y
  }
  if (row.width !== null) position.width = row.width
  if (row.height !== null) position.height = row.height
  return {
    id: row.id,
    canvasId: row.canvas_id,
    kind: row.kind as WorkNodeKind,
    title: row.title,
    position,
    data: JSON.parse(row.data_json) as WorkNodeData,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision
  }
}

function toEdge(row: EdgeRow): WorkEdge {
  return {
    id: row.id,
    canvasId: row.canvas_id,
    sourceNodeId: row.source_node_id,
    targetNodeId: row.target_node_id,
    label: row.label,
    createdAt: row.created_at
  }
}

function toMessage(row: MessageRow): WorkCanvasMessage {
  const msg: WorkCanvasMessage = {
    id: row.id,
    canvasId: row.canvas_id,
    role: row.role as WorkMessageRole,
    text: row.text,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
  if (row.node_id !== null) msg.nodeId = row.node_id
  if (row.run_id !== null) msg.runId = row.run_id
  if (row.preset_label !== null) msg.presetLabel = row.preset_label
  if (row.instance_alias !== null) msg.instanceAlias = row.instance_alias
  if (row.status !== null) msg.status = row.status as WorkMessageStatus
  if (row.thread_id !== null) msg.threadId = row.thread_id
  return msg
}

function messagesEqual(a: WorkCanvasMessage, b: WorkCanvasMessage): boolean {
  return (
    a.id === b.id &&
    a.canvasId === b.canvasId &&
    a.nodeId === b.nodeId &&
    a.runId === b.runId &&
    a.role === b.role &&
    a.text === b.text &&
    a.presetLabel === b.presetLabel &&
    a.instanceAlias === b.instanceAlias &&
    a.status === b.status &&
    a.threadId === b.threadId &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt
  )
}

function normalizeTitle(title: string): string {
  const trimmed = title.trim()
  if (!trimmed) throw new Error('title is required')
  return truncateUtf16Safe(trimmed, WORK_MAX_TITLE_CHARS)
}

export class WorkDb {
  private db: DatabaseSync
  private readonly now: () => number
  private closed = false

  private readonly stmtListAllCanvases: StatementSync
  private readonly stmtListSpaceCanvases: StatementSync
  private readonly stmtGetCanvas: StatementSync
  private readonly stmtHasCanvas: StatementSync
  private readonly stmtInsertCanvas: StatementSync
  private readonly stmtRenameCanvas: StatementSync
  private readonly stmtMoveCanvasSpace: StatementSync
  private readonly stmtDeleteCanvas: StatementSync
  private readonly stmtGetT3Binding: StatementSync
  private readonly stmtUpsertT3Binding: StatementSync
  private readonly stmtListNodes: StatementSync
  private readonly stmtListEdges: StatementSync
  private readonly stmtListMessages: StatementSync
  private readonly stmtMessageOwner: StatementSync
  private readonly stmtUpsertMessage: StatementSync
  private readonly stmtDeleteMessage: StatementSync
  private readonly stmtGetNode: StatementSync
  private readonly stmtNodeOwner: StatementSync
  private readonly stmtCountNodes: StatementSync
  private readonly stmtInsertNode: StatementSync
  private readonly stmtUpdateNode: StatementSync
  private readonly stmtMoveNode: StatementSync
  private readonly stmtDeleteNode: StatementSync
  private readonly stmtCheckEdgeNodes: StatementSync
  private readonly stmtFindEdgeByEndpoints: StatementSync
  private readonly stmtUpdateEdgeLabel: StatementSync
  private readonly stmtCountEdges: StatementSync
  private readonly stmtEdgeOwner: StatementSync
  private readonly stmtInsertEdge: StatementSync
  private readonly stmtGetEdge: StatementSync
  private readonly stmtDeleteEdge: StatementSync
  private readonly stmtTouchCanvas: StatementSync

  constructor(dir: string | undefined, now: () => number = () => Date.now()) {
    this.now = now
    if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = dir ? join(dir, 'work.sqlite') : ':memory:'
    this.db = new DatabaseSync(file)

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -16000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS work_canvases (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS work_canvas_t3 (
        canvas_id TEXT PRIMARY KEY REFERENCES work_canvases(id) ON DELETE CASCADE,
        project_id TEXT,
        thread_id TEXT,
        provider_instance_id TEXT,
        model TEXT,
        options_json TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS work_nodes (
        id TEXT PRIMARY KEY,
        canvas_id TEXT NOT NULL REFERENCES work_canvases(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        pos_x REAL NOT NULL,
        pos_y REAL NOT NULL,
        width REAL,
        height REAL,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS work_edges (
        id TEXT PRIMARY KEY,
        canvas_id TEXT NOT NULL REFERENCES work_canvases(id) ON DELETE CASCADE,
        source_node_id TEXT NOT NULL REFERENCES work_nodes(id) ON DELETE CASCADE,
        target_node_id TEXT NOT NULL REFERENCES work_nodes(id) ON DELETE CASCADE,
        label TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS work_canvas_messages (
        id TEXT PRIMARY KEY,
        canvas_id TEXT NOT NULL REFERENCES work_canvases(id) ON DELETE CASCADE,
        node_id TEXT,
        run_id TEXT,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        preset_label TEXT,
        instance_alias TEXT,
        status TEXT,
        thread_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS work_canvases_space ON work_canvases(space_id);
      CREATE INDEX IF NOT EXISTS work_canvases_space_updated ON work_canvases(space_id, updated_at DESC, created_at DESC, id ASC);
      CREATE INDEX IF NOT EXISTS work_nodes_canvas ON work_nodes(canvas_id);
      CREATE INDEX IF NOT EXISTS work_nodes_canvas_created ON work_nodes(canvas_id, created_at, id);
      CREATE INDEX IF NOT EXISTS work_edges_canvas ON work_edges(canvas_id);
      CREATE INDEX IF NOT EXISTS work_edges_canvas_created ON work_edges(canvas_id, created_at, id);
      CREATE INDEX IF NOT EXISTS work_canvas_messages_canvas ON work_canvas_messages(canvas_id, created_at ASC, id ASC);
    `)

    this.stmtListAllCanvases = this.db.prepare('SELECT * FROM work_canvases ORDER BY updated_at DESC, created_at DESC, id ASC')
    this.stmtListSpaceCanvases = this.db.prepare('SELECT * FROM work_canvases WHERE space_id = ? ORDER BY updated_at DESC, created_at DESC, id ASC')
    this.stmtGetCanvas = this.db.prepare('SELECT * FROM work_canvases WHERE id = ?')
    this.stmtHasCanvas = this.db.prepare('SELECT id FROM work_canvases WHERE id = ?')
    this.stmtInsertCanvas = this.db.prepare(
      `INSERT INTO work_canvases (id, space_id, profile_id, title, created_at, updated_at, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING *`
    )
    this.stmtRenameCanvas = this.db.prepare('UPDATE work_canvases SET title = ?, updated_at = ?, revision = revision + 1 WHERE id = ? RETURNING *')
    this.stmtMoveCanvasSpace = this.db.prepare('UPDATE work_canvases SET space_id = ?, updated_at = ?, revision = revision + 1 WHERE id = ? RETURNING *')
    this.stmtDeleteCanvas = this.db.prepare('DELETE FROM work_canvases WHERE id = ?')
    this.stmtGetT3Binding = this.db.prepare('SELECT * FROM work_canvas_t3 WHERE canvas_id = ?')
    this.stmtUpsertT3Binding = this.db.prepare(
      `INSERT INTO work_canvas_t3 (canvas_id, project_id, thread_id, provider_instance_id, model, options_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(canvas_id) DO UPDATE SET
         project_id = excluded.project_id,
         thread_id = excluded.thread_id,
         provider_instance_id = excluded.provider_instance_id,
         model = excluded.model,
         options_json = excluded.options_json,
         updated_at = excluded.updated_at`
    )
    this.stmtListNodes = this.db.prepare('SELECT * FROM work_nodes WHERE canvas_id = ? ORDER BY created_at ASC, id ASC')
    this.stmtListEdges = this.db.prepare('SELECT * FROM work_edges WHERE canvas_id = ? ORDER BY created_at ASC, id ASC')
    this.stmtListMessages = this.db.prepare('SELECT * FROM work_canvas_messages WHERE canvas_id = ? ORDER BY created_at ASC, id ASC')
    this.stmtMessageOwner = this.db.prepare('SELECT canvas_id FROM work_canvas_messages WHERE id = ?')
    this.stmtUpsertMessage = this.db.prepare(
      `INSERT INTO work_canvas_messages (
         id, canvas_id, node_id, run_id, role, text, preset_label, instance_alias, status, thread_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         node_id = excluded.node_id,
         run_id = excluded.run_id,
         role = excluded.role,
         text = excluded.text,
         preset_label = excluded.preset_label,
         instance_alias = excluded.instance_alias,
         status = excluded.status,
         thread_id = excluded.thread_id,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at
       WHERE work_canvas_messages.canvas_id = excluded.canvas_id
       RETURNING *`
    )
    this.stmtDeleteMessage = this.db.prepare('DELETE FROM work_canvas_messages WHERE id = ? AND canvas_id = ?')
    this.stmtGetNode = this.db.prepare('SELECT * FROM work_nodes WHERE id = ? AND canvas_id = ?')
    this.stmtNodeOwner = this.db.prepare('SELECT canvas_id FROM work_nodes WHERE id = ?')
    this.stmtCountNodes = this.db.prepare('SELECT COUNT(*) AS count FROM work_nodes WHERE canvas_id = ?')
    this.stmtInsertNode = this.db.prepare(
      `INSERT INTO work_nodes (id, canvas_id, kind, title, pos_x, pos_y, width, height, data_json, created_at, updated_at, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
       RETURNING *`
    )
    this.stmtUpdateNode = this.db.prepare(
      `UPDATE work_nodes
       SET kind = ?, title = ?, pos_x = ?, pos_y = ?, width = ?, height = ?, data_json = ?, updated_at = ?, revision = revision + 1
       WHERE id = ? AND canvas_id = ?
       RETURNING *`
    )
    this.stmtMoveNode = this.db.prepare(
      `UPDATE work_nodes
       SET pos_x = ?, pos_y = ?, width = ?, height = ?, updated_at = ?, revision = revision + 1
       WHERE id = ? AND canvas_id = ?
       RETURNING *`
    )
    this.stmtDeleteNode = this.db.prepare('DELETE FROM work_nodes WHERE id = ? AND canvas_id = ?')
    this.stmtCheckEdgeNodes = this.db.prepare('SELECT id FROM work_nodes WHERE canvas_id = ? AND id IN (?, ?)')
    this.stmtFindEdgeByEndpoints = this.db.prepare(
      `SELECT * FROM work_edges
       WHERE canvas_id = ? AND source_node_id = ? AND target_node_id = ?
       ORDER BY created_at ASC, id ASC
       LIMIT 1`
    )
    this.stmtUpdateEdgeLabel = this.db.prepare('UPDATE work_edges SET label = ? WHERE id = ? AND canvas_id = ? RETURNING *')
    this.stmtCountEdges = this.db.prepare('SELECT COUNT(*) AS count FROM work_edges WHERE canvas_id = ?')
    this.stmtEdgeOwner = this.db.prepare('SELECT canvas_id FROM work_edges WHERE id = ?')
    this.stmtInsertEdge = this.db.prepare(
      `INSERT INTO work_edges (id, canvas_id, source_node_id, target_node_id, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       RETURNING *`
    )
    this.stmtGetEdge = this.db.prepare('SELECT * FROM work_edges WHERE id = ? AND canvas_id = ?')
    this.stmtDeleteEdge = this.db.prepare('DELETE FROM work_edges WHERE id = ? AND canvas_id = ?')
    this.stmtTouchCanvas = this.db.prepare('UPDATE work_canvases SET updated_at = ?, revision = revision + 1 WHERE id = ?')

    if (dir && process.platform !== 'win32') {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          if (existsSync(`${file}${suffix}`)) chmodSync(`${file}${suffix}`, 0o600)
        } catch {}
      }
    }
  }

  listCanvases(spaceId?: ID): WorkCanvasMeta[] {
    const rows =
      spaceId === undefined
        ? (this.stmtListAllCanvases.all() as unknown as CanvasRow[])
        : (this.stmtListSpaceCanvases.all(spaceId) as unknown as CanvasRow[])
    return rows.map(toCanvasMeta)
  }

  getCanvasMeta(canvasId: ID): WorkCanvasMeta | undefined {
    const row = this.stmtGetCanvas.get(canvasId) as CanvasRow | undefined
    return row ? toCanvasMeta(row) : undefined
  }

  getT3Binding(canvasId: ID): WorkCanvasT3Binding | null {
    const row = this.stmtGetT3Binding.get(canvasId) as T3BindingRow | undefined
    if (!row) return null
    return {
      canvasId: row.canvas_id,
      projectId: row.project_id ?? undefined,
      threadId: row.thread_id ?? undefined,
      providerInstanceId: row.provider_instance_id ?? undefined,
      model: row.model ?? undefined,
      options: row.options_json === null ? undefined : JSON.parse(row.options_json),
      updatedAt: row.updated_at
    }
  }

  setT3Binding(canvasId: ID, patch: WorkCanvasT3BindingPatch): WorkCanvasT3Binding | null {
    return this.transaction(() => {
      if (!this.getCanvasMeta(canvasId)) return null
      const current = this.getT3Binding(canvasId)
      const binding: WorkCanvasT3Binding = {
        canvasId,
        projectId: patch.projectId === undefined ? current?.projectId : patch.projectId ?? undefined,
        threadId: patch.threadId === undefined ? current?.threadId : patch.threadId ?? undefined,
        providerInstanceId: patch.providerInstanceId === undefined ? current?.providerInstanceId : patch.providerInstanceId ?? undefined,
        model: patch.model === undefined ? current?.model : patch.model ?? undefined,
        options: patch.options === undefined ? current?.options : patch.options ?? undefined,
        updatedAt: this.now()
      }
      this.writeT3Binding(binding)
      return binding
    })
  }

  private writeT3Binding(binding: WorkCanvasT3Binding): void {
    this.stmtUpsertT3Binding.run(
      binding.canvasId,
      binding.projectId ?? null,
      binding.threadId ?? null,
      binding.providerInstanceId ?? null,
      binding.model ?? null,
      binding.options === undefined ? null : JSON.stringify(binding.options),
      binding.updatedAt
    )
  }

  getCanvas(canvasId: ID): WorkCanvasSnapshot | undefined {
    const canvasRow = this.stmtGetCanvas.get(canvasId) as CanvasRow | undefined
    if (!canvasRow) return undefined
    const nodes = this.listNodes(canvasId)
    const edgeRows = this.stmtListEdges.all(canvasId) as unknown as EdgeRow[]
    return {
      canvas: toCanvasMeta(canvasRow),
      nodes,
      edges: edgeRows.map(toEdge),
      messages: this.listMessages(canvasId)
    }
  }

  listMessages(canvasId: ID): WorkCanvasMessage[] {
    const rows = this.stmtListMessages.all(canvasId) as unknown as MessageRow[]
    return rows.map(toMessage)
  }

  upsertMessage(msg: WorkCanvasMessage): WorkCanvasMessage {
    return this.transaction(() => {
      const owner = this.stmtMessageOwner.get(msg.id) as { canvas_id: string } | undefined
      if (owner && owner.canvas_id !== msg.canvasId) {
        throw new Error(`Message id belongs to another canvas (${owner.canvas_id})`)
      }
      const row = this.stmtUpsertMessage.get(
        msg.id,
        msg.canvasId,
        msg.nodeId ?? null,
        msg.runId ?? null,
        msg.role,
        msg.text,
        msg.presetLabel ?? null,
        msg.instanceAlias ?? null,
        msg.status ?? null,
        msg.threadId ?? null,
        msg.createdAt,
        msg.updatedAt
      ) as unknown as MessageRow | undefined
      if (!row) {
        throw new Error(`Failed to upsert message ${msg.id} on canvas ${msg.canvasId}`)
      }
      return toMessage(row)
    })
  }

  deleteMessage(canvasId: ID, messageId: string): boolean {
    const result = this.stmtDeleteMessage.run(messageId, canvasId)
    return result.changes > 0
  }

  replaceThreadMessages(
    canvasId: ID,
    threadId: string,
    messages: WorkCanvasMessage[]
  ): { changed: boolean; messages: WorkCanvasMessage[] } {
    return this.transaction(() => {
      if (!this.stmtHasCanvas.get(canvasId)) {
        return { changed: false, messages: [] }
      }
      const existingAll = this.listMessages(canvasId)
      const existingById = new Map(existingAll.map((m) => [m.id, m]))
      const normalized = messages.map((m) => ({
        ...m,
        canvasId,
        threadId: m.threadId ?? threadId
      }))
      const incomingIds = new Set(normalized.map((m) => m.id))
      const deletedIds = new Set<string>()
      let changed = false

      for (const existing of existingAll) {
        if (existing.threadId === threadId && !incomingIds.has(existing.id)) {
          this.stmtDeleteMessage.run(existing.id, canvasId)
          deletedIds.add(existing.id)
          changed = true
        }
      }

      const upsertedById = new Map<string, WorkCanvasMessage>()
      for (const msg of normalized) {
        const prev = existingById.get(msg.id)
        if (!prev || !messagesEqual(prev, msg)) {
          upsertedById.set(msg.id, this.upsertMessage(msg))
          changed = true
        }
      }

      if (!changed) return { changed: false, messages: existingAll }

      const next: WorkCanvasMessage[] = []
      for (const existing of existingAll) {
        if (deletedIds.has(existing.id)) continue
        next.push(upsertedById.get(existing.id) ?? existing)
      }
      for (const [id, msg] of upsertedById) {
        if (!existingById.has(id)) next.push(msg)
      }
      next.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      return { changed: true, messages: next }
    })
  }

  private listNodes(canvasId: ID): WorkNode[] {
    const rows = this.stmtListNodes.all(canvasId) as unknown as NodeRow[]
    return rows.map(toNode)
  }

  createCanvas(spaceId: ID, profileId: ID, title: string, id?: ID): WorkCanvasMeta {
    const canvasId = id?.trim() || randomUUID()
    if (id) {
      const existing = this.stmtHasCanvas.get(canvasId)
      if (existing) {
        throw new Error(`Canvas id already exists: ${canvasId}`)
      }
    }
    const cleanTitle = normalizeTitle(title)
    const ts = this.now()
    const row = this.stmtInsertCanvas.get(canvasId, spaceId, profileId, cleanTitle, ts, ts, 1) as unknown as CanvasRow
    return toCanvasMeta(row)
  }

  importCanvasSnapshot(snapshot: WorkCanvasSnapshot, targetProfileId: ID, t3Binding?: WorkCanvasT3Binding | null): WorkCanvasMeta {
    return this.transaction(() => {
      const { canvas, nodes, edges } = snapshot
      const existing = this.stmtHasCanvas.get(canvas.id)
      if (existing) {
        throw new Error(`Canvas id already exists: ${canvas.id}`)
      }
      const row = this.stmtInsertCanvas.get(
        canvas.id,
        canvas.spaceId,
        targetProfileId,
        canvas.title,
        canvas.createdAt,
        canvas.updatedAt,
        canvas.revision
      ) as unknown as CanvasRow

      if (t3Binding) this.writeT3Binding({ ...t3Binding, canvasId: canvas.id })

      const insertNode = this.db.prepare(
        `INSERT INTO work_nodes (id, canvas_id, kind, title, pos_x, pos_y, width, height, data_json, created_at, updated_at, revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const node of nodes) {
        insertNode.run(
          node.id,
          canvas.id,
          node.kind,
          node.title,
          node.position.x,
          node.position.y,
          node.position.width ?? null,
          node.position.height ?? null,
          JSON.stringify(node.data),
          node.createdAt,
          node.updatedAt,
          node.revision
        )
      }

      const insertEdge = this.db.prepare(
        `INSERT INTO work_edges (id, canvas_id, source_node_id, target_node_id, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      for (const edge of edges) {
        insertEdge.run(edge.id, canvas.id, edge.sourceNodeId, edge.targetNodeId, edge.label, edge.createdAt)
      }

      if (snapshot.messages?.length) {
        const insertMessage = this.db.prepare(
          `INSERT INTO work_canvas_messages (
             id, canvas_id, node_id, run_id, role, text, preset_label, instance_alias, status, thread_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const msg of snapshot.messages) {
          insertMessage.run(
            msg.id,
            canvas.id,
            msg.nodeId ?? null,
            msg.runId ?? null,
            msg.role,
            msg.text,
            msg.presetLabel ?? null,
            msg.instanceAlias ?? null,
            msg.status ?? null,
            msg.threadId ?? null,
            msg.createdAt,
            msg.updatedAt
          )
        }
      }

      return toCanvasMeta(row)
    })
  }

  renameCanvas(canvasId: ID, title: string): WorkCanvasMeta | undefined {
    const cleanTitle = normalizeTitle(title)
    const row = this.stmtRenameCanvas.get(cleanTitle, this.now(), canvasId) as CanvasRow | undefined
    return row ? toCanvasMeta(row) : undefined
  }

  moveCanvasSpace(canvasId: ID, targetSpaceId: ID): WorkCanvasMeta | undefined {
    const row = this.stmtMoveCanvasSpace.get(targetSpaceId, this.now(), canvasId) as CanvasRow | undefined
    return row ? toCanvasMeta(row) : undefined
  }

  deleteCanvas(canvasId: ID): boolean {
    const result = this.stmtDeleteCanvas.run(canvasId)
    return result.changes > 0
  }

  deleteSpaceCanvases(spaceId: ID): ID[] {
    return this.transaction(() => {
      const rows = this.db.prepare('SELECT id FROM work_canvases WHERE space_id = ?').all(spaceId) as { id: string }[]
      if (!rows.length) return []
      this.db.prepare('DELETE FROM work_canvases WHERE space_id = ?').run(spaceId)
      return rows.map((row) => row.id)
    })
  }

  upsertNode(canvasId: ID, input: WorkNodeUpsertInput): WorkNode {
    return this.transaction(() => {
      const nodeId = input.id?.trim() || randomUUID()
      const cleanTitle = normalizeTitle(input.title)
      const dataJson = JSON.stringify(input.data)
      const ts = this.now()

      const existing = this.stmtGetNode.get(nodeId, canvasId) as NodeRow | undefined
      let row: NodeRow
      if (existing) {
        if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) {
          throw new WorkRevisionConflictError(canvasId, input.expectedRevision, existing.revision)
        }
        const posX = input.position ? input.position.x : existing.pos_x
        const posY = input.position ? input.position.y : existing.pos_y
        const width = input.position?.width !== undefined ? input.position.width : existing.width
        const height = input.position?.height !== undefined ? input.position.height : existing.height

        row = this.stmtUpdateNode.get(
          input.kind,
          cleanTitle,
          posX,
          posY,
          width,
          height,
          dataJson,
          ts,
          nodeId,
          canvasId
        ) as unknown as NodeRow
      } else {
        const canvasExists = this.stmtHasCanvas.get(canvasId)
        if (!canvasExists) throw new Error(`Canvas not found: ${canvasId}`)

        if (input.id) {
          const owner = this.stmtNodeOwner.get(nodeId) as { canvas_id: string } | undefined
          if (owner) {
            throw new Error(`Node id belongs to another canvas (${owner.canvas_id})`)
          }
        }
        if (input.expectedRevision !== undefined && input.expectedRevision !== 0) {
          throw new WorkRevisionConflictError(canvasId, input.expectedRevision, 0)
        }
        const countRow = this.stmtCountNodes.get(canvasId) as { count: number }
        if (countRow.count >= WORK_MAX_NODES_PER_CANVAS) {
          throw new Error(`Canvas ${canvasId} has reached the maximum of ${WORK_MAX_NODES_PER_CANVAS} nodes`)
        }

        const pos: WorkNodePosition = input.position ?? findNonOverlappingPosition(
          this.listNodes(canvasId), input.kind, input.data, input.preferredPosition
        )
        row = this.stmtInsertNode.get(
          nodeId,
          canvasId,
          input.kind,
          cleanTitle,
          pos.x,
          pos.y,
          pos.width ?? null,
          pos.height ?? null,
          dataJson,
          ts,
          ts
        ) as unknown as NodeRow
      }

      this.touchCanvas(canvasId, ts)
      return toNode(row)
    })
  }

  moveNode(canvasId: ID, nodeId: ID, position: WorkNodePosition): WorkNode | undefined {
    return this.transaction(() => {
      const existing = this.stmtGetNode.get(nodeId, canvasId) as NodeRow | undefined
      if (!existing) return undefined

      const ts = this.now()
      const width = position.width !== undefined ? position.width : existing.width
      const height = position.height !== undefined ? position.height : existing.height

      const row = this.stmtMoveNode.get(
        position.x,
        position.y,
        width,
        height,
        ts,
        nodeId,
        canvasId
      ) as unknown as NodeRow
      this.touchCanvas(canvasId, ts)

      return toNode(row)
    })
  }

  deleteNode(canvasId: ID, nodeId: ID): boolean {
    return this.transaction(() => {
      const result = this.stmtDeleteNode.run(nodeId, canvasId)
      if (result.changes === 0) return false
      this.touchCanvas(canvasId, this.now())
      return true
    })
  }

  deleteNodes(canvasId: ID, nodeIds: ID[]): { deletedNodeIds: ID[]; deletedCount: number } {
    const uniqueIds = [...new Set(nodeIds.map((id) => id.trim()).filter(Boolean))]
    if (uniqueIds.length === 0) return { deletedNodeIds: [], deletedCount: 0 }
    return this.transaction(() => {
      if (!this.stmtHasCanvas.get(canvasId)) {
        return { deletedNodeIds: [], deletedCount: 0 }
      }
      const deletedNodeIds: ID[] = []
      for (const id of uniqueIds) {
        const result = this.stmtDeleteNode.run(id, canvasId)
        if (result.changes > 0) deletedNodeIds.push(id)
      }
      if (deletedNodeIds.length > 0) {
        this.touchCanvas(canvasId, this.now())
      }
      return { deletedNodeIds, deletedCount: deletedNodeIds.length }
    })
  }

  clearCanvas(canvasId: ID): number {
    return this.transaction(() => {
      if (!this.stmtHasCanvas.get(canvasId)) return 0
      const edgeResult = this.db.prepare('DELETE FROM work_edges WHERE canvas_id = ?').run(canvasId)
      const nodeResult = this.db.prepare('DELETE FROM work_nodes WHERE canvas_id = ?').run(canvasId)
      const deletedNodes = Number(nodeResult.changes)
      if (deletedNodes > 0 || Number(edgeResult.changes) > 0) {
        this.touchCanvas(canvasId, this.now())
      }
      return deletedNodes
    })
  }

  connectNodes(canvasId: ID, input: WorkEdgeCreateInput): WorkEdge {
    return this.transaction(() => {
      const canvasExists = this.stmtHasCanvas.get(canvasId)
      if (!canvasExists) throw new Error(`Canvas not found: ${canvasId}`)

      if (input.sourceNodeId === input.targetNodeId) {
        throw new Error('Self-loop edges are not allowed')
      }

      const nodes = this.stmtCheckEdgeNodes.all(canvasId, input.sourceNodeId, input.targetNodeId) as { id: string }[]
      const found = new Set(nodes.map((n) => n.id))
      if (!found.has(input.sourceNodeId)) {
        throw new Error(`Source node ${input.sourceNodeId} does not belong to canvas ${canvasId}`)
      }
      if (!found.has(input.targetNodeId)) {
        throw new Error(`Target node ${input.targetNodeId} does not belong to canvas ${canvasId}`)
      }

      const label = truncateUtf16Safe((input.label ?? '').trim(), WORK_MAX_EDGE_LABEL_CHARS)
      const existing = this.stmtFindEdgeByEndpoints.get(canvasId, input.sourceNodeId, input.targetNodeId) as EdgeRow | undefined
      if (existing) {
        if (label && label !== existing.label) {
          const ts = this.now()
          const updated = this.stmtUpdateEdgeLabel.get(label, existing.id, canvasId) as unknown as EdgeRow
          this.touchCanvas(canvasId, ts)
          return toEdge(updated)
        }
        return toEdge(existing)
      }

      const countRow = this.stmtCountEdges.get(canvasId) as { count: number }
      if (countRow.count >= WORK_MAX_EDGES_PER_CANVAS) {
        throw new Error(`Canvas ${canvasId} has reached the maximum of ${WORK_MAX_EDGES_PER_CANVAS} edges`)
      }

      const edgeId = input.id?.trim() || randomUUID()
      if (input.id) {
        const owner = this.stmtEdgeOwner.get(edgeId) as { canvas_id: string } | undefined
        if (owner) {
          if (owner.canvas_id !== canvasId) {
            throw new Error(`Edge id belongs to another canvas (${owner.canvas_id})`)
          }
          throw new Error(`Edge id already exists on canvas ${canvasId}: ${edgeId}`)
        }
      }
      const ts = this.now()
      const row = this.stmtInsertEdge.get(edgeId, canvasId, input.sourceNodeId, input.targetNodeId, label, ts) as unknown as EdgeRow
      this.touchCanvas(canvasId, ts)
      return toEdge(row)
    })
  }

  getEdge(canvasId: ID, edgeId: ID): WorkEdge | undefined {
    const row = this.stmtGetEdge.get(edgeId, canvasId) as EdgeRow | undefined
    return row ? toEdge(row) : undefined
  }

  updateEdgeLabel(canvasId: ID, edgeId: ID, rawLabel: string): WorkEdge | undefined {
    return this.transaction(() => {
      const existing = this.stmtGetEdge.get(edgeId, canvasId) as EdgeRow | undefined
      if (!existing) return undefined
      const label = truncateUtf16Safe((rawLabel ?? '').trim(), WORK_MAX_EDGE_LABEL_CHARS)
      if (existing.label === label) return toEdge(existing)
      const row = this.stmtUpdateEdgeLabel.get(label, edgeId, canvasId) as unknown as EdgeRow | undefined
      if (!row) return undefined
      this.touchCanvas(canvasId, this.now())
      return toEdge(row)
    })
  }

  deleteEdge(canvasId: ID, edgeId: ID): boolean {
    return this.transaction(() => {
      const result = this.stmtDeleteEdge.run(edgeId, canvasId)
      if (result.changes === 0) return false
      this.touchCanvas(canvasId, this.now())
      return true
    })
  }

  applyAutoLayout(canvasId: ID): WorkCanvasSnapshot | undefined {
    return this.transaction(() => {
      const snapshot = this.getCanvas(canvasId)
      if (!snapshot) return undefined

      const positions = autoLayoutNodes(snapshot.nodes, snapshot.edges)
      const ts = this.now()
      const byId = new Map(snapshot.nodes.map((n) => [n.id, n]))
      for (const [nodeId, pos] of positions) {
        const row = this.stmtMoveNode.get(
          pos.x,
          pos.y,
          pos.width ?? null,
          pos.height ?? null,
          ts,
          nodeId,
          canvasId
        ) as unknown as NodeRow | undefined
        const node = byId.get(nodeId)
        if (row && node) {
          node.position = {
            x: row.pos_x,
            y: row.pos_y,
            ...(row.width !== null ? { width: row.width } : {}),
            ...(row.height !== null ? { height: row.height } : {})
          }
          node.updatedAt = row.updated_at
          node.revision = row.revision
        }
      }
      this.touchCanvas(canvasId, ts)
      snapshot.canvas.updatedAt = ts
      snapshot.canvas.revision += 1
      return snapshot
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  private touchCanvas(canvasId: ID, ts: number): void {
    this.stmtTouchCanvas.run(ts, canvasId)
  }

  private transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work()
    this.db.exec('BEGIN')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      try {
        if (this.db.isTransaction) this.db.exec('ROLLBACK')
      } catch {}
      throw err
    }
  }
}
