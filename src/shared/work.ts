import type { ID } from './types.ts'

export const WORK_MAX_WORKERS = 3
export const WORK_MIN_WORKERS = 1
export const WORK_MAX_WORKERS_CAP = 4
export const WORK_WORKER_IDLE_MS = 120_000
export const WORK_WORKER_ID_PREFIX = 'work_'

export const WORK_MAX_TITLE_CHARS = 200
export const WORK_MAX_CAPTION_CHARS = 240
export const WORK_MAX_EDGE_LABEL_CHARS = 80
const WORK_MAX_SUMMARY_CHARS = 2_000
export const WORK_MAX_NODES_PER_CANVAS = 200
export const WORK_MAX_EDGES_PER_CANVAS = 400
const WORK_MAX_CARD_FIELDS = 16
export const WORK_MAX_TABLE_COLS = 10
export const WORK_MAX_TABLE_ROWS = 200
const WORK_MAX_CHECKLIST_ITEMS = 40
export const WORK_MAX_DRAFT_CHARS = 12_000
const WORK_MAX_LOG_LINES = 80

export const WORK_NODE_KINDS = ['objective', 'card', 'table', 'checklist', 'draft', 'live_page'] as const
export type WorkNodeKind = (typeof WORK_NODE_KINDS)[number]

const WORK_RUN_STATUSES = ['idle', 'running', 'paused', 'stopped', 'done', 'error'] as const
export type WorkRunStatus = (typeof WORK_RUN_STATUSES)[number]

const WORK_TABLE_COL_KINDS = ['text', 'number', 'money', 'link', 'rating'] as const
export type WorkTableColKind = (typeof WORK_TABLE_COL_KINDS)[number]

export interface WorkNodePosition {
  x: number
  y: number
  width?: number
  height?: number
}

export interface WorkObjectiveData {
  kind: 'objective'
  prompt: string
  presetId?: string
  status: WorkRunStatus
  logs?: string[]
}

export interface WorkCardField {
  label: string
  value: string
}

export interface WorkCardData {
  kind: 'card'
  summary: string
  fields: WorkCardField[]
  sourceUrl?: string
  badge?: string
}

export interface WorkTableColumn {
  key: string
  label: string
  type: WorkTableColKind
}

export type WorkTableCell = string | number | boolean | null

export interface WorkTableData {
  kind: 'table'
  columns: WorkTableColumn[]
  rows: Record<string, WorkTableCell>[]
  sourceUrl?: string
}

export interface WorkChecklistItem {
  id: string
  text: string
  checked: boolean
  priority?: 'high' | 'normal'
}

export interface WorkChecklistData {
  kind: 'checklist'
  items: WorkChecklistItem[]
}

export interface WorkDraftData {
  kind: 'draft'
  format: 'markdown' | 'code'
  language?: string
  content: string
}

export interface WorkLivePageData {
  kind: 'live_page'
  url: string
  caption?: string
  workerId?: string
}

export type WorkNodeData =
  | WorkObjectiveData
  | WorkCardData
  | WorkTableData
  | WorkChecklistData
  | WorkDraftData
  | WorkLivePageData

export interface WorkCanvasMeta {
  id: ID
  spaceId: ID
  profileId: ID
  title: string
  createdAt: number
  updatedAt: number
  revision: number
}

export interface WorkNode {
  id: ID
  canvasId: ID
  kind: WorkNodeKind
  title: string
  position: WorkNodePosition
  data: WorkNodeData
  createdAt: number
  updatedAt: number
  revision: number
}

export interface WorkEdge {
  id: ID
  canvasId: ID
  sourceNodeId: ID
  targetNodeId: ID
  label: string
  createdAt: number
}

export type WorkMessageRole = 'user' | 'assistant' | 'system'
export type WorkMessageStatus = 'streaming' | 'done' | 'error' | 'stopped'

export interface WorkCanvasMessage {
  id: string
  canvasId: ID
  nodeId?: ID
  runId?: string
  role: WorkMessageRole
  text: string
  presetLabel?: string
  instanceAlias?: string
  status?: WorkMessageStatus
  threadId?: string
  createdAt: number
  updatedAt: number
}

export interface WorkCanvasSnapshot {
  canvas: WorkCanvasMeta
  nodes: WorkNode[]
  edges: WorkEdge[]
  messages?: WorkCanvasMessage[]
}

export interface WorkWorkerInfo {
  id: string
  spaceId: ID
  profileId: ID
  url: string
  title: string
  createdAt: number
  lastUsedAt: number
  loading: boolean
}

export interface WorkNodeUpsertInput {
  id?: ID
  kind: WorkNodeKind
  title: string
  position?: WorkNodePosition
  /** Placement hint for new nodes without explicit coordinates. */
  preferredPosition?: Pick<WorkNodePosition, 'x' | 'y'>
  data: WorkNodeData
  expectedRevision?: number
}

export interface WorkEdgeCreateInput {
  id?: ID
  sourceNodeId: ID
  targetNodeId: ID
  label?: string
}

export type WorkValidationResult<T> = { ok: true; value: T } | { ok: false; field: string; message: string }

export const isWorkWorkerId = (id: string): boolean => id.startsWith(WORK_WORKER_ID_PREFIX) && id.length > WORK_WORKER_ID_PREFIX.length

export function truncateUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  let end = maxChars
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return text.slice(0, end)
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function isHttpUrl(raw: string): boolean {
  const url = URL.parse(raw)
  return Boolean(url && (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname)
}

function fail(field: string, message: string): { ok: false; field: string; message: string } {
  return { ok: false, field, message }
}

export function validateWorkNodePosition(raw: unknown): WorkValidationResult<WorkNodePosition> {
  if (!isRecord(raw) || !isFiniteNum(raw.x) || !isFiniteNum(raw.y)) {
    return fail('position', 'position must be an object with finite numeric x and y')
  }
  const pos: WorkNodePosition = { x: raw.x, y: raw.y }
  if (raw.width !== undefined) {
    if (!isFiniteNum(raw.width) || raw.width < 120 || raw.width > 2400) return fail('position.width', 'width must be between 120 and 2400')
    pos.width = raw.width
  }
  if (raw.height !== undefined) {
    if (!isFiniteNum(raw.height) || raw.height < 80 || raw.height > 2400) return fail('position.height', 'height must be between 80 and 2400')
    pos.height = raw.height
  }
  return { ok: true, value: pos }
}

function validatePosition(raw: unknown): WorkValidationResult<WorkNodePosition | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  return validateWorkNodePosition(raw)
}

export function validateWorkNodeInput(raw: unknown): WorkValidationResult<WorkNodeUpsertInput> {
  if (!isRecord(raw)) return fail('node', 'node payload must be an object')
  const kind = raw.kind
  if (typeof kind !== 'string' || !(WORK_NODE_KINDS as readonly string[]).includes(kind)) {
    return fail('kind', `kind must be one of: ${WORK_NODE_KINDS.join(', ')}`)
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (!title) return fail('title', 'title is required')
  if (title.length > WORK_MAX_TITLE_CHARS) return fail('title', `title exceeds ${WORK_MAX_TITLE_CHARS} characters`)

  if (raw.id !== undefined && (typeof raw.id !== 'string' || !raw.id.trim())) {
    return fail('id', 'id must be a non-empty string when provided')
  }
  if (raw.expectedRevision !== undefined && (!isFiniteNum(raw.expectedRevision) || !Number.isInteger(raw.expectedRevision) || raw.expectedRevision < 0)) {
    return fail('expectedRevision', 'expectedRevision must be a non-negative integer')
  }

  const posRes = validatePosition(raw.position)
  if (!posRes.ok) return posRes
  const preferred = raw.preferredPosition
  let preferredPosition: WorkNodeUpsertInput['preferredPosition']
  if (preferred !== undefined) {
    if (!isRecord(preferred) || !isFiniteNum(preferred.x) || !isFiniteNum(preferred.y)) {
      return fail('preferredPosition', 'preferredPosition must be an object with finite numeric x and y')
    }
    preferredPosition = { x: preferred.x, y: preferred.y }
  }

  const dataRaw = isRecord(raw.data) ? raw.data : undefined
  if (!dataRaw) return fail('data', 'data must be an object')

  let data: WorkNodeData
  switch (kind as WorkNodeKind) {
    case 'objective': {
      const prompt = typeof dataRaw.prompt === 'string' ? dataRaw.prompt.trim() : ''
      if (!prompt) return fail('data.prompt', 'prompt is required for objective node')
      if (prompt.length > WORK_MAX_SUMMARY_CHARS) return fail('data.prompt', `prompt exceeds ${WORK_MAX_SUMMARY_CHARS} characters`)
      const status = dataRaw.status === undefined ? 'idle' : dataRaw.status
      if (typeof status !== 'string' || !(WORK_RUN_STATUSES as readonly string[]).includes(status)) {
        return fail('data.status', `status must be one of: ${WORK_RUN_STATUSES.join(', ')}`)
      }
      const logsRaw = dataRaw.logs
      let logs: string[] | undefined
      if (logsRaw !== undefined) {
        if (!Array.isArray(logsRaw) || !logsRaw.every((line) => typeof line === 'string')) return fail('data.logs', 'logs must be an array of strings')
        if (logsRaw.length > WORK_MAX_LOG_LINES) return fail('data.logs', `logs exceeds ${WORK_MAX_LOG_LINES} lines`)
        logs = logsRaw
      }
      const presetId = typeof dataRaw.presetId === 'string' && dataRaw.presetId.trim() ? dataRaw.presetId.trim() : undefined
      data = { kind: 'objective', prompt, presetId, status: status as WorkRunStatus, logs }
      break
    }
    case 'card': {
      const summary = typeof dataRaw.summary === 'string' ? dataRaw.summary : ''
      if (summary.length > WORK_MAX_SUMMARY_CHARS) return fail('data.summary', `summary exceeds ${WORK_MAX_SUMMARY_CHARS} characters`)
      const fieldsRaw = dataRaw.fields === undefined ? [] : dataRaw.fields
      if (!Array.isArray(fieldsRaw)) return fail('data.fields', 'fields must be an array')
      if (fieldsRaw.length > WORK_MAX_CARD_FIELDS) return fail('data.fields', `fields exceeds ${WORK_MAX_CARD_FIELDS} items`)
      const fields: WorkCardField[] = []
      for (let i = 0; i < fieldsRaw.length; i++) {
        const entry = fieldsRaw[i]
        if (!isRecord(entry) || typeof entry.label !== 'string' || typeof entry.value !== 'string') {
          return fail(`data.fields[${i}]`, 'each field must have string label and value')
        }
        fields.push({ label: entry.label.trim(), value: entry.value })
      }
      const sourceUrl = typeof dataRaw.sourceUrl === 'string' && dataRaw.sourceUrl.trim() ? dataRaw.sourceUrl.trim() : undefined
      if (sourceUrl && !isHttpUrl(sourceUrl)) return fail('data.sourceUrl', 'sourceUrl must start with http:// or https://')
      const badge = typeof dataRaw.badge === 'string' && dataRaw.badge.trim() ? dataRaw.badge.trim().slice(0, 48) : undefined
      data = { kind: 'card', summary, fields, sourceUrl, badge }
      break
    }
    case 'table': {
      if (!Array.isArray(dataRaw.columns) || dataRaw.columns.length === 0) return fail('data.columns', 'columns must be a non-empty array')
      if (dataRaw.columns.length > WORK_MAX_TABLE_COLS) return fail('data.columns', `columns exceeds ${WORK_MAX_TABLE_COLS}`)
      const columns: WorkTableColumn[] = []
      const keys = new Set<string>()
      for (let i = 0; i < dataRaw.columns.length; i++) {
        const col = dataRaw.columns[i]
        if (!isRecord(col) || typeof col.key !== 'string' || !col.key.trim() || typeof col.label !== 'string' || !col.label.trim()) {
          return fail(`data.columns[${i}]`, 'column requires non-empty string key and label')
        }
        const colType = col.type === undefined ? 'text' : col.type
        if (typeof colType !== 'string' || !(WORK_TABLE_COL_KINDS as readonly string[]).includes(colType)) {
          return fail(`data.columns[${i}].type`, `column type must be one of: ${WORK_TABLE_COL_KINDS.join(', ')}`)
        }
        const key = col.key.trim()
        if (keys.has(key)) return fail(`data.columns[${i}].key`, `duplicate column key "${key}"`)
        keys.add(key)
        columns.push({ key, label: col.label.trim(), type: colType as WorkTableColKind })
      }
      if (!Array.isArray(dataRaw.rows)) return fail('data.rows', 'rows must be an array')
      if (dataRaw.rows.length > WORK_MAX_TABLE_ROWS) return fail('data.rows', `rows exceeds ${WORK_MAX_TABLE_ROWS}`)
      const rows: Record<string, WorkTableCell>[] = []
      for (let r = 0; r < dataRaw.rows.length; r++) {
        const rowRaw = dataRaw.rows[r]
        if (!isRecord(rowRaw)) return fail(`data.rows[${r}]`, 'each row must be an object')
        const row: Record<string, WorkTableCell> = {}
        for (const col of columns) {
          const val = rowRaw[col.key]
          if (val === undefined || val === null || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
            row[col.key] = val === undefined ? null : val
          } else {
            return fail(`data.rows[${r}].${col.key}`, 'cell value must be string, number, boolean, or null')
          }
        }
        rows.push(row)
      }
      const sourceUrl = typeof dataRaw.sourceUrl === 'string' && dataRaw.sourceUrl.trim() ? dataRaw.sourceUrl.trim() : undefined
      if (sourceUrl && !isHttpUrl(sourceUrl)) return fail('data.sourceUrl', 'sourceUrl must start with http:// or https://')
      data = { kind: 'table', columns, rows, sourceUrl }
      break
    }
    case 'checklist': {
      if (!Array.isArray(dataRaw.items)) return fail('data.items', 'items must be an array')
      if (dataRaw.items.length > WORK_MAX_CHECKLIST_ITEMS) return fail('data.items', `items exceeds ${WORK_MAX_CHECKLIST_ITEMS}`)
      const items: WorkChecklistItem[] = []
      const seenIds = new Set<string>()
      for (let i = 0; i < dataRaw.items.length; i++) {
        const item = dataRaw.items[i]
        if (!isRecord(item) || typeof item.text !== 'string' || !item.text.trim()) {
          return fail(`data.items[${i}].text`, 'checklist item requires non-empty text')
        }
        const checked = Boolean(item.checked)
        const priority = item.priority === 'high' ? 'high' : item.priority === undefined || item.priority === 'normal' ? 'normal' : undefined
        if (!priority) return fail(`data.items[${i}].priority`, 'priority must be "high" or "normal"')
        const baseId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `item-${i + 1}`
        let id = baseId
        let suffix = 2
        while (seenIds.has(id)) {
          id = `${baseId}-${suffix++}`
        }
        seenIds.add(id)
        items.push({ id, text: item.text.trim(), checked, priority })
      }
      data = { kind: 'checklist', items }
      break
    }
    case 'draft': {
      const format = dataRaw.format === undefined ? 'markdown' : dataRaw.format
      if (format !== 'markdown' && format !== 'code') return fail('data.format', 'format must be "markdown" or "code"')
      if (typeof dataRaw.content !== 'string') return fail('data.content', 'content must be a string')
      if (dataRaw.content.length > WORK_MAX_DRAFT_CHARS) return fail('data.content', `content exceeds ${WORK_MAX_DRAFT_CHARS} characters`)
      const language = typeof dataRaw.language === 'string' && dataRaw.language.trim() ? dataRaw.language.trim().slice(0, 32) : undefined
      data = { kind: 'draft', format, language, content: dataRaw.content }
      break
    }
    case 'live_page': {
      const url = typeof dataRaw.url === 'string' ? dataRaw.url.trim() : ''
      if (!url || !isHttpUrl(url)) return fail('data.url', 'live_page requires a valid http:// or https:// url')
      const captionRaw = typeof dataRaw.caption === 'string' ? dataRaw.caption.trim() : ''
      const caption = captionRaw ? truncateUtf16Safe(captionRaw, WORK_MAX_CAPTION_CHARS) : undefined
      const workerId = typeof dataRaw.workerId === 'string' && dataRaw.workerId.trim() ? dataRaw.workerId.trim() : undefined
      data = { kind: 'live_page', url, caption, workerId }
      break
    }
  }

  return {
    ok: true,
    value: {
      id: typeof raw.id === 'string' ? raw.id.trim() : undefined,
      kind: kind as WorkNodeKind,
      title,
      position: posRes.value,
      ...(preferredPosition && { preferredPosition }),
      data,
      expectedRevision: raw.expectedRevision as number | undefined
    }
  }
}

export function validateWorkEdgeInput(raw: unknown): WorkValidationResult<WorkEdgeCreateInput> {
  if (!isRecord(raw)) return fail('edge', 'edge payload must be an object')
  const sourceNodeId = typeof raw.sourceNodeId === 'string' ? raw.sourceNodeId.trim() : ''
  const targetNodeId = typeof raw.targetNodeId === 'string' ? raw.targetNodeId.trim() : ''
  if (!sourceNodeId) return fail('sourceNodeId', 'sourceNodeId is required')
  if (!targetNodeId) return fail('targetNodeId', 'targetNodeId is required')
  if (sourceNodeId === targetNodeId) return fail('targetNodeId', 'self-loop edges are not allowed')
  const label = typeof raw.label === 'string' ? truncateUtf16Safe(raw.label.trim(), WORK_MAX_EDGE_LABEL_CHARS) : ''
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined
  return { ok: true, value: { id, sourceNodeId, targetNodeId, label } }
}

export const WORK_LAYOUT_COL_GAP = 128
export const WORK_LAYOUT_ROW_GAP = 88
export const WORK_CREATE_PADDING_X = 72
export const WORK_CREATE_PADDING_Y = 76

const WORK_LAYOUT_MIN_CLEARANCE = 64
const WORK_CREATE_MAX_COLUMNS = 3

export const WORK_NODE_DIMENSIONS: Record<WorkNodeKind, { width: number; height: number }> = {
  objective: { width: 360, height: 210 },
  card: { width: 320, height: 220 },
  table: { width: 460, height: 240 },
  checklist: { width: 310, height: 220 },
  draft: { width: 420, height: 260 },
  live_page: { width: 340, height: 215 }
}

const WORK_NODE_MAX_HEIGHTS: Record<WorkNodeKind, number> = {
  objective: 560,
  card: 440,
  checklist: 520,
  table: 500,
  draft: 460,
  live_page: 320
}

export interface WorkNodeSizeEstimateOptions {
  latestReplyText?: string
  hasActions?: boolean
}

const isSpace = (c: number): boolean =>
  c === 32 || c === 9 || c === 11 || c === 12 || c === 160 || c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff

function wrappedLineCount(text: string, capacity: number): number {
  if (!text) return 0
  const lineWidth = Math.max(1, Math.floor(capacity))
  let count = 1
  let used = 0
  const n = text.length
  let i = 0
  while (i < n) {
    const c = text.charCodeAt(i)
    if (c === 13 || c === 10) {
      if (c === 13 && i + 1 < n && text.charCodeAt(i + 1) === 10) i++
      count++
      used = 0
      i++
      continue
    }
    if (isSpace(c)) {
      i++
      continue
    }
    let wordWidth = 0
    while (i < n) {
      const wc = text.charCodeAt(i)
      if (wc === 13 || wc === 10 || isSpace(wc)) break
      // Full-width characters take roughly twice the space of Latin text.
      wordWidth += wc >= 0x2e80 && wc <= 0xffef ? 2 : 1
      i++
    }
    if (used > 0 && used + 1 + Math.min(wordWidth, lineWidth) > lineWidth) {
      count++
      used = 0
    }
    if (used > 0) used++
    const extraLines = Math.floor((used + wordWidth - 1) / lineWidth)
    count += extraLines
    used += wordWidth - extraLines * lineWidth
  }
  return count
}

export function estimateWorkNodeSize(
  node: Pick<WorkNode, 'kind' | 'position' | 'data'>,
  options?: WorkNodeSizeEstimateOptions
): { width: number; height: number } {
  const base = WORK_NODE_DIMENSIONS[node.kind]
  const width = Math.max(base.width, node.position.width ?? 0)
  const contentWidth = base.width - 26
  const data = node.data
  let height: number
  switch (data.kind) {
    case 'objective': {
      const presetHeight = data.presetId ? 20 : 0
      const promptHeight = wrappedLineCount(data.prompt, contentWidth / 8) * 19
      const replyText = options?.latestReplyText?.trim()
      const replyHeight = replyText
        ? 42 + Math.min(78, wrappedLineCount(replyText, (contentWidth - 20) / 7.5) * 18)
        : 0
      const hasActions = options?.hasActions ?? Boolean(data.status === 'running' || (data.logs?.length ?? 0) > 0 || replyText)
      const actionsHeight = hasActions ? 36 : 0
      const logsHeight = data.logs?.length
        ? 30 + Math.min(140, wrappedLineCount(data.logs.slice(-20).join('\n'), contentWidth / 7) * 16)
        : 0
      height = 120 + presetHeight + promptHeight + replyHeight + actionsHeight + logsHeight
      break
    }
    case 'card': {
      const summaryHeight = wrappedLineCount(data.summary, contentWidth / 7.5) * 19
      const fieldsHeight = data.fields.reduce((total, field) => {
        const labelLines = wrappedLineCount(field.label, (contentWidth - 10) * 0.4 / 7)
        const valueLines = wrappedLineCount(field.value, (contentWidth - 10) * 0.6 / 7)
        return total + 28 + Math.max(0, labelLines - 1, valueLines - 1) * 18
      }, 0)
      height = 120 + summaryHeight + fieldsHeight + (data.sourceUrl ? 42 : 0)
      break
    }
    case 'checklist':
      height = 108 + data.items.reduce((total, item) => {
        const capacity = (contentWidth - (item.priority === 'high' ? 68 : 36)) / 6.5
        return total + 38 + Math.max(0, wrappedLineCount(item.text, capacity) - 1) * 18
      }, 0)
      break
    case 'table': {
      const cellCapacity = (base.width / Math.max(1, data.columns.length) - 20) / 7
      const rowsHeight = data.rows.reduce((total, row) => {
        const lines = data.columns.map((column) => wrappedLineCount(String(row[column.key] ?? ''), cellCapacity))
        return total + 36 + Math.max(0, ...lines.map((count) => count - 1)) * 18
      }, 0)
      height = 104 + rowsHeight + (data.sourceUrl ? 42 : 0)
      break
    }
    case 'draft':
      height = 144 + wrappedLineCount(data.content, (contentWidth - 26) / 8.5) * 20
      break
    case 'live_page':
      height = 150 + wrappedLineCount(data.url, (contentWidth - 20) / 7.5) * 18
        + wrappedLineCount(data.caption ?? '', contentWidth / 7.5) * 18
      break
  }
  return {
    width,
    height: Math.max(node.position.height ?? 0, base.height, Math.min(WORK_NODE_MAX_HEIGHTS[node.kind], height))
  }
}

type WorkNodeBounds = Pick<WorkNodePosition, 'x' | 'y'> & { width: number; height: number }

function overlapsHorizontally(a: WorkNodeBounds, b: WorkNodeBounds, gap: number): boolean {
  return a.x - b.x < b.width + gap && b.x - a.x < a.width + gap
}

function overlapsWithPadding(a: WorkNodeBounds, b: WorkNodeBounds, gapX: number, gapY: number): boolean {
  return overlapsHorizontally(a, b, gapX) && a.y - b.y < b.height + gapY && b.y - a.y < a.height + gapY
}

export function findNonOverlappingPosition(
  existingNodes: WorkNode[],
  kind: WorkNodeKind,
  data: WorkNodeData,
  preferred?: Pick<WorkNodePosition, 'x' | 'y'>
): Pick<WorkNodePosition, 'x' | 'y'> {
  const origin = { x: 40, y: 40 }
  const size = estimateWorkNodeSize({ kind, data, position: origin })
  const bounds = existingNodes.map((node) => ({ ...node.position, ...estimateWorkNodeSize(node) }))
  const fits = (position: Pick<WorkNodePosition, 'x' | 'y'>) =>
    bounds.every((other) => !overlapsWithPadding({ ...position, ...size }, other, WORK_CREATE_PADDING_X, WORK_CREATE_PADDING_Y))

  if (preferred && fits(preferred)) return preferred
  if (bounds.length === 0) return origin

  const rows = new Map<number, { count: number; right: number }>()
  for (const { x, y, width } of bounds) {
    const row = rows.get(y) ?? { count: 0, right: -Infinity }
    row.count++
    row.right = Math.max(row.right, x + width)
    rows.set(y, row)
  }
  const preferredY = preferred?.y ?? Math.min(...rows.keys())
  const sortedRows = [...rows].sort(([a], [b]) => Math.abs(a - preferredY) - Math.abs(b - preferredY) || a - b)
  for (const [y, row] of sortedRows) {
    const candidate = { x: Math.ceil(row.right + WORK_CREATE_PADDING_X), y }
    if (row.count < WORK_CREATE_MAX_COLUMNS && fits(candidate)) return candidate
  }

  const nextRow = {
    x: Math.min(...bounds.map((node) => node.x)),
    y: Math.ceil(Math.max(...bounds.map((node) => node.y + node.height)) + WORK_CREATE_PADDING_Y)
  }
  if (fits(nextRow)) return nextRow

  // Very large manual coordinates can round away the gap. Find a free row near the origin in that case.
  const rowStep = Math.max(...bounds.map((node) => node.height)) + size.height + 2 * WORK_CREATE_PADDING_Y
  const candidate = { ...origin }
  while (!fits(candidate)) candidate.y += rowStep
  return candidate
}

/** Deterministic layered layout using per-kind dimensions, longest-path layering, and barycenter ordering. */
export function autoLayoutNodes(nodes: WorkNode[], edges: WorkEdge[]): Map<ID, WorkNodePosition> {
  const result = new Map<ID, WorkNodePosition>()
  if (!nodes.length) return result

  const incoming = new Map<ID, ID[]>()
  const outgoing = new Map<ID, ID[]>()
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const sizes = new Map(nodes.map((node) => [node.id, estimateWorkNodeSize(node)]))
  for (const n of nodes) {
    incoming.set(n.id, [])
    outgoing.set(n.id, [])
  }
  for (const e of edges) {
    if (byId.has(e.sourceNodeId) && byId.has(e.targetNodeId)) {
      outgoing.get(e.sourceNodeId)!.push(e.targetNodeId)
      incoming.get(e.targetNodeId)!.push(e.sourceNodeId)
    }
  }

  const compareNodes = (a: WorkNode, b: WorkNode) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)
  const sortedNodes = [...nodes].sort(compareNodes)
  const unseen = new Set(sortedNodes.map((node) => node.id))
  const components: ID[][] = []
  for (const { id } of sortedNodes) {
    if (!unseen.delete(id)) continue
    const component = [id]
    for (let i = 0; i < component.length; i++) {
      const current = component[i]
      for (const neighbor of [...incoming.get(current)!, ...outgoing.get(current)!]) {
        if (unseen.delete(neighbor)) component.push(neighbor)
      }
    }
    components.push(component)
  }
  components.sort((a, b) => b.length - a.length)

  let bandTop = 96
  const placeColumns = (columns: ID[][]) => {
    const heights = columns.map((column) => column.reduce((total, id) => total + sizes.get(id)!.height, 0)
      + WORK_LAYOUT_ROW_GAP * (column.length - 1))
    const maxColHeight = Math.max(...heights)
    let x = 48
    columns.forEach((column, index) => {
      let y = bandTop + Math.round((maxColHeight - heights[index]) / 2)
      let maxColWidth = 0
      for (const id of column) {
        const { width, height } = byId.get(id)!.position
        const size = sizes.get(id)!
        result.set(id, { x, y, width, height })
        y += size.height + WORK_LAYOUT_ROW_GAP
        maxColWidth = Math.max(maxColWidth, size.width)
      }
      x += maxColWidth + WORK_LAYOUT_COL_GAP
    })
    bandTop += maxColHeight + WORK_LAYOUT_ROW_GAP
  }

  const isolated: ID[] = []
  for (const component of components) {
    if (component.length === 1) {
      isolated.push(component[0])
      continue
    }
    const columns = new Map<number, ID[]>()
    const depth = new Map<ID, number>()
    const remaining = new Set(component.sort((a, b) => compareNodes(byId.get(a)!, byId.get(b)!)))
    const parentCount = new Map(component.map((id) => [id, incoming.get(id)!.length]))
    const ready = component.filter((id) => parentCount.get(id) === 0)
    let head = 0
    while (remaining.size > 0) {
      // Start from the first remaining node if a cycle has no available root.
      const id = head < ready.length ? ready[head++] : remaining.values().next().value!
      remaining.delete(id)
      const columnIndex = depth.get(id) ?? 0
      const column = columns.get(columnIndex) ?? []
      column.push(id)
      columns.set(columnIndex, column)
      for (const child of outgoing.get(id)!) {
        if (!remaining.has(child)) continue
        depth.set(child, Math.max(depth.get(child) ?? 0, Math.min(columnIndex + 1, 12)))
        const count = parentCount.get(child)! - 1
        parentCount.set(child, count)
        if (count === 0) ready.push(child)
      }
    }

    const orderedColumns = [...columns.keys()].sort((a, b) => a - b).map((index) => columns.get(index)!)
    const rowIndex = new Map<ID, number>()
    for (const column of orderedColumns) {
      const avg = new Map<ID, number>()
      for (const id of column) {
        let sum = 0
        let count = 0
        for (const parent of incoming.get(id)!) {
          const row = rowIndex.get(parent)
          if (row !== undefined) {
            sum += row
            count++
          }
        }
        avg.set(id, count ? sum / count : Number.MAX_SAFE_INTEGER)
      }
      column.sort((a, b) => avg.get(a)! - avg.get(b)! || compareNodes(byId.get(a)!, byId.get(b)!))
      column.forEach((id, index) => rowIndex.set(id, index))
    }
    placeColumns(orderedColumns)
  }
  for (let i = 0; i < isolated.length; i += WORK_CREATE_MAX_COLUMNS) {
    placeColumns(isolated.slice(i, i + WORK_CREATE_MAX_COLUMNS).map((id) => [id]))
  }

  const placed: WorkNodeBounds[] = []
  for (const [id, position] of result) {
    const bounds = { ...position, ...sizes.get(id)! }
    if (placed.some((other) => overlapsWithPadding(bounds, other, WORK_LAYOUT_MIN_CLEARANCE, WORK_LAYOUT_MIN_CLEARANCE))) {
      for (const other of placed) {
        if (overlapsHorizontally(bounds, other, WORK_LAYOUT_MIN_CLEARANCE)) {
          bounds.y = Math.max(bounds.y, other.y + other.height + WORK_LAYOUT_ROW_GAP)
        }
      }
      position.y = bounds.y
    }
    placed.push(bounds)
  }
  return result
}

export function escapeCsvCell(value: WorkTableCell): string {
  const raw = value === null || value === undefined ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function workTableToCsv(data: WorkTableData): string {
  const header = data.columns.map((col) => escapeCsvCell(col.label)).join(',')
  const lines = data.rows.map((row) => data.columns.map((col) => escapeCsvCell(row[col.key] ?? null)).join(','))
  return [header, ...lines].join('\n')
}

function collectCluster(
  seedIds: Iterable<ID>,
  nodes: readonly Pick<WorkNode, 'id'>[],
  edges: readonly Pick<WorkEdge, 'sourceNodeId' | 'targetNodeId'>[],
  undirected: boolean
): ID[] {
  const valid = new Set(nodes.map((node) => node.id))
  const visited = new Set<ID>()
  const queue: ID[] = []
  for (const id of seedIds) {
    if (valid.has(id) && !visited.has(id)) {
      visited.add(id)
      queue.push(id)
    }
  }
  if (visited.size === 0) return []
  const adj = new Map<ID, ID[]>()
  const link = (a: ID, b: ID) => {
    const list = adj.get(a)
    if (list) list.push(b)
    else adj.set(a, [b])
  }
  for (const edge of edges) {
    link(edge.sourceNodeId, edge.targetNodeId)
    if (undirected) link(edge.targetNodeId, edge.sourceNodeId)
  }
  for (let head = 0; head < queue.length; head++) {
    for (const next of adj.get(queue[head]) ?? []) {
      if (valid.has(next) && !visited.has(next)) {
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return nodes.filter((node) => visited.has(node.id)).map((node) => node.id)
}

export const getDownstreamCluster = (
  seedIds: Iterable<ID>,
  nodes: readonly Pick<WorkNode, 'id'>[],
  edges: readonly Pick<WorkEdge, 'sourceNodeId' | 'targetNodeId'>[]
): ID[] => collectCluster(seedIds, nodes, edges, false)

export const getConnectedCluster = (
  seedIds: Iterable<ID>,
  nodes: readonly Pick<WorkNode, 'id'>[],
  edges: readonly Pick<WorkEdge, 'sourceNodeId' | 'targetNodeId'>[]
): ID[] => collectCluster(seedIds, nodes, edges, true)

export function workCanvasToMarkdown(snapshot: WorkCanvasSnapshot): string {
  const sections: string[] = [`# ${snapshot.canvas.title}`]
  for (const node of snapshot.nodes) {
    sections.push(`## ${node.title} (${node.kind})`)
    const d = node.data
    switch (d.kind) {
      case 'objective':
        sections.push(`Status: ${d.status}\n\n${d.prompt}`)
        break
      case 'card': {
        const lines: string[] = []
        if (d.summary) lines.push(d.summary)
        for (const f of d.fields) lines.push(`- **${f.label}:** ${f.value}`)
        if (d.sourceUrl) lines.push(`Source: ${d.sourceUrl}`)
        sections.push(lines.join('\n'))
        break
      }
      case 'table': {
        const header = `| ${d.columns.map((c) => c.label.replaceAll('|', '\\|')).join(' | ')} |`
        const sep = `| ${d.columns.map(() => '---').join(' | ')} |`
        const rows = d.rows.map((r) => `| ${d.columns.map((c) => String(r[c.key] ?? '').replaceAll('|', '\\|')).join(' | ')} |`)
        const extra = d.sourceUrl ? `\n\nSource: ${d.sourceUrl}` : ''
        sections.push([header, sep, ...rows].join('\n') + extra)
        break
      }
      case 'checklist':
        sections.push(d.items.map((item) => `- [${item.checked ? 'x' : ' '}] ${item.priority === 'high' ? '[HIGH] ' : ''}${item.text}`).join('\n'))
        break
      case 'draft':
        sections.push(d.format === 'code' ? `\`\`\`${d.language ?? ''}\n${d.content}\n\`\`\`` : d.content)
        break
      case 'live_page':
        sections.push(`${d.caption ? `${d.caption}\n\n` : ''}${d.url}`)
        break
    }
  }
  return sections.join('\n\n')
}
