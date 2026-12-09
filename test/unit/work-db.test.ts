import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { WorkDb, WorkRevisionConflictError } from '../../src/main/core/work-db.ts'
import { WorkService, type WorkCliHost } from '../../src/main/features/work.ts'
import type { CliRunInfo } from '../../src/shared/cli-presets.ts'
import {
  autoLayoutNodes,
  estimateWorkNodeSize,
  findNonOverlappingPosition,
  getConnectedCluster,
  getDownstreamCluster,
  isHttpUrl,
  WORK_CREATE_PADDING_X,
  WORK_CREATE_PADDING_Y,
  WORK_MAX_EDGE_LABEL_CHARS,
  WORK_MAX_TABLE_COLS,
  WORK_MAX_TABLE_ROWS,
  WORK_NODE_DIMENSIONS,
  validateWorkEdgeInput,
  validateWorkNodeInput,
  type WorkNode,
  type WorkNodeUpsertInput
} from '../../src/shared/work.ts'

function assertNodeClearance(nodes: WorkNode[], gapX: number, gapY = gapX): void {
  const boxes = nodes.map((node) => ({ id: node.id, ...node.position, ...estimateWorkNodeSize(node) }))
  for (const [index, a] of boxes.entries()) {
    for (const b of boxes.slice(index + 1)) {
      const horizontal = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width))
      const vertical = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height))
      assert.ok(horizontal >= gapX || vertical >= gapY, `${a.id} and ${b.id} have insufficient clearance`)
    }
  }
}

describe('validateWorkNodeInput', () => {
  test('accepts all 6 valid node kinds', () => {
    const objective = validateWorkNodeInput({
      kind: 'objective',
      title: 'Research laptops',
      data: { kind: 'objective', prompt: 'Compare 3 laptops', status: 'running', logs: ['started'] }
    })
    assert.equal(objective.ok, true)

    const card = validateWorkNodeInput({
      kind: 'card',
      title: 'MacBook Air',
      data: {
        kind: 'card',
        summary: 'Lightweight laptop',
        fields: [{ label: 'RAM', value: '16GB' }],
        sourceUrl: 'https://example.com/mac',
        badge: 'Top Pick'
      }
    })
    assert.equal(card.ok, true)

    const table = validateWorkNodeInput({
      kind: 'table',
      title: 'Comparison',
      data: {
        kind: 'table',
        columns: [
          { key: 'name', label: 'Name', type: 'text' },
          { key: 'price', label: 'Price', type: 'money' }
        ],
        rows: [{ name: 'ThinkPad', price: 1299 }],
        sourceUrl: 'https://example.com/compare'
      }
    })
    assert.equal(table.ok, true)

    const checklist = validateWorkNodeInput({
      kind: 'checklist',
      title: 'Action Items',
      data: {
        kind: 'checklist',
        items: [
          { id: 'c1', text: 'Check battery life', checked: false, priority: 'high' },
          { id: 'c2', text: 'Verify ports', checked: true, priority: 'normal' }
        ]
      }
    })
    assert.equal(checklist.ok, true)

    const draft = validateWorkNodeInput({
      kind: 'draft',
      title: 'Report Draft',
      data: {
        kind: 'draft',
        format: 'markdown',
        content: '# Summary\nAll checks passed.'
      }
    })
    assert.equal(draft.ok, true)

    const livePage = validateWorkNodeInput({
      kind: 'live_page',
      title: 'Live Tab',
      data: {
        kind: 'live_page',
        url: 'https://example.com/live',
        caption: 'Product page',
        workerId: 'work_1'
      }
    })
    assert.equal(livePage.ok, true)
  })

  test('rejects closed-fault inputs with field names', () => {
    const emptyTitle = validateWorkNodeInput({
      kind: 'draft',
      title: '   ',
      data: { kind: 'draft', format: 'markdown', content: 'hi' }
    })
    assert.equal(emptyTitle.ok, false)
    if (!emptyTitle.ok) assert.equal(emptyTitle.field, 'title')

    const oversizedCols = validateWorkNodeInput({
      kind: 'table',
      title: 'Too wide',
      data: {
        kind: 'table',
        columns: Array.from({ length: WORK_MAX_TABLE_COLS + 1 }, (_, i) => ({
          key: `c${i}`,
          label: `Col ${i}`,
          type: 'text'
        })),
        rows: []
      }
    })
    assert.equal(oversizedCols.ok, false)
    if (!oversizedCols.ok) assert.equal(oversizedCols.field, 'data.columns')

    const oversizedRows = validateWorkNodeInput({
      kind: 'table',
      title: 'Too tall',
      data: {
        kind: 'table',
        columns: [{ key: 'a', label: 'A', type: 'text' }],
        rows: Array.from({ length: WORK_MAX_TABLE_ROWS + 1 }, () => ({ a: 'x' }))
      }
    })
    assert.equal(oversizedRows.ok, false)
    if (!oversizedRows.ok) assert.equal(oversizedRows.field, 'data.rows')

    const badUrl = validateWorkNodeInput({
      kind: 'live_page',
      title: 'Bad URL',
      data: { kind: 'live_page', url: 'javascript:alert(1)' }
    })
    assert.equal(badUrl.ok, false)
    if (!badUrl.ok) assert.equal(badUrl.field, 'data.url')

    const badCardUrl = validateWorkNodeInput({
      kind: 'card',
      title: 'Bad Card URL',
      data: { kind: 'card', summary: 'x', fields: [], sourceUrl: 'ftp://example.com/a' }
    })
    assert.equal(badCardUrl.ok, false)
    if (!badCardUrl.ok) assert.equal(badCardUrl.field, 'data.sourceUrl')

    const badPriority = validateWorkNodeInput({
      kind: 'checklist',
      title: 'Bad Priority',
      data: {
        kind: 'checklist',
        items: [{ text: 'Do thing', checked: false, priority: 'urgent' }]
      }
    })
    assert.equal(badPriority.ok, false)
    if (!badPriority.ok) assert.equal(badPriority.field, 'data.items[0].priority')

    const selfLoop = validateWorkEdgeInput({ sourceNodeId: 'n1', targetNodeId: 'n1' })
    assert.equal(selfLoop.ok, false)
    if (!selfLoop.ok) assert.equal(selfLoop.field, 'targetNodeId')
  })

  test('isHttpUrl validates http(s) URLs with hostnames and rejects malformed inputs', () => {
    assert.equal(isHttpUrl('https://example.com/path?a=1'), true)
    assert.equal(isHttpUrl('http://localhost:3000'), true)
    assert.equal(isHttpUrl('http://127.0.0.1:8080/health'), true)
    assert.equal(isHttpUrl('https://'), false)
    assert.equal(isHttpUrl('http://'), false)
    assert.equal(isHttpUrl('http://bad url'), false)
    assert.equal(isHttpUrl('javascript:alert(1)'), false)
    assert.equal(isHttpUrl('ftp://example.com/file'), false)
    assert.equal(isHttpUrl(''), false)

    const emptyHostLive = validateWorkNodeInput({
      kind: 'live_page',
      title: 'Empty Host',
      data: { kind: 'live_page', url: 'https://' }
    })
    assert.equal(emptyHostLive.ok, false)
    if (!emptyHostLive.ok) assert.equal(emptyHostLive.field, 'data.url')

    const badSpaceCard = validateWorkNodeInput({
      kind: 'card',
      title: 'Bad Space URL',
      data: { kind: 'card', summary: 'x', fields: [], sourceUrl: 'http://bad url' }
    })
    assert.equal(badSpaceCard.ok, false)
    if (!badSpaceCard.ok) assert.equal(badSpaceCard.field, 'data.sourceUrl')
  })

  test('deduplicates duplicate checklist item ids deterministically', () => {
    const res = validateWorkNodeInput({
      kind: 'checklist',
      title: 'Deduplicated Checklist',
      data: {
        kind: 'checklist',
        items: [
          { id: 'dup', text: 'First', checked: false },
          { id: 'dup', text: 'Second', checked: true },
          { id: 'dup-2', text: 'Third', checked: false }
        ]
      }
    })
    assert.equal(res.ok, true)
    if (res.ok && res.value.data.kind === 'checklist') {
      assert.deepEqual(
        res.value.data.items.map((item) => item.id),
        ['dup', 'dup-2', 'dup-2-2']
      )
    }
  })
})

describe('WorkDb CRUD & persistence', () => {
  test('supports canvas and node CRUD in :memory:', () => {
    let clock = 1000
    const db = new WorkDb(undefined, () => ++clock)
    try {
      const c1 = db.createCanvas('space-1', 'profile-1', 'Alpha')
      const c2 = db.createCanvas('space-2', 'profile-1', 'Beta')
      assert.equal(c1.revision, 1)
      assert.equal(db.listCanvases().length, 2)
      assert.deepEqual(
        db.listCanvases('space-1').map((c) => c.id),
        [c1.id]
      )

      const renamed = db.renameCanvas(c1.id, 'Alpha Renamed')
      assert.ok(renamed)
      assert.equal(renamed.title, 'Alpha Renamed')
      assert.equal(renamed.revision, 2)

      const n1 = db.upsertNode(c1.id, {
        id: 'node-1',
        kind: 'objective',
        title: 'Goal',
        data: { kind: 'objective', prompt: 'Find flights', status: 'idle' }
      })
      assert.equal(n1.revision, 1)
      assert.equal(n1.position.x, 40)
      assert.equal(n1.position.y, 40)

      const n2 = db.upsertNode(c1.id, {
        id: 'node-2',
        kind: 'draft',
        title: 'Notes',
        position: { x: 200, y: 300, width: 320, height: 180 },
        data: { kind: 'draft', format: 'markdown', content: 'Initial' }
      })
      assert.deepEqual(n2.position, { x: 200, y: 300, width: 320, height: 180 })

      const moved = db.moveNode(c1.id, n2.id, { x: 500, y: 600 })
      assert.ok(moved)
      assert.deepEqual(moved.position, { x: 500, y: 600, width: 320, height: 180 })
      assert.equal(moved.revision, 2)

      const snap = db.getCanvas(c1.id)
      assert.ok(snap)
      assert.equal(snap.nodes.length, 2)
      assert.equal(snap.canvas.revision, 5)

      assert.equal(db.deleteCanvas(c2.id), true)
      assert.equal(db.deleteCanvas(c2.id), false)
      assert.equal(db.getCanvas(c2.id), undefined)
    } finally {
      db.close()
      db.close() // idempotent
    }
  })

  test('WorkDb.updateEdgeLabel updates, trims/caps at 80 chars, clears, no-ops when unchanged, and returns undefined for missing/other-canvas edges', () => {
    let clock = 2000
    const db = new WorkDb(undefined, () => ++clock)
    try {
      const c1 = db.createCanvas('space-1', 'profile-1', 'Canvas 1')
      const c2 = db.createCanvas('space-2', 'profile-1', 'Canvas 2')
      const n1 = db.upsertNode(c1.id, {
        id: 'n1',
        kind: 'objective',
        title: 'Start',
        data: { kind: 'objective', prompt: 'Go', status: 'idle' }
      })
      const n2 = db.upsertNode(c1.id, {
        id: 'n2',
        kind: 'card',
        title: 'End',
        data: { kind: 'card', summary: 'Done', fields: [] }
      })
      const edge = db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: 'initial' })

      const updated = db.updateEdgeLabel(c1.id, edge.id, 'evaluates')
      assert.ok(updated)
      assert.equal(updated.label, 'evaluates')
      const revAfterUpdate = db.getCanvas(c1.id)!.canvas.revision

      // No-op when unchanged (does not bump canvas revision)
      const same = db.updateEdgeLabel(c1.id, edge.id, '  evaluates  ')
      assert.ok(same)
      assert.equal(same.label, 'evaluates')
      assert.equal(db.getCanvas(c1.id)!.canvas.revision, revAfterUpdate)

      // Trims whitespace and caps at 80 chars
      const longLabel = `   ${'x'.repeat(95)}   `
      const capped = db.updateEdgeLabel(c1.id, edge.id, longLabel)
      assert.ok(capped)
      assert.equal(capped.label.length, 80)
      assert.equal(capped.label, 'x'.repeat(80))

      // Clears to empty string
      const cleared = db.updateEdgeLabel(c1.id, edge.id, '   ')
      assert.ok(cleared)
      assert.equal(cleared.label, '')

      // Missing edge or edge in another canvas returns undefined
      assert.equal(db.updateEdgeLabel(c1.id, 'missing-edge', 'nope'), undefined)
      assert.equal(db.updateEdgeLabel(c2.id, edge.id, 'cross-canvas'), undefined)

      // UTF-16 safe 80-char truncation does not split surrogate pairs
      const nonBmp = String.fromCodePoint(0x20000)
      const boundaryLabel = 'a'.repeat(WORK_MAX_EDGE_LABEL_CHARS - 1) + nonBmp
      assert.equal(boundaryLabel.length, WORK_MAX_EDGE_LABEL_CHARS + 1)
      const surrogateSafe = db.updateEdgeLabel(c1.id, edge.id, boundaryLabel)
      assert.ok(surrogateSafe)
      assert.equal(surrogateSafe.label, 'a'.repeat(WORK_MAX_EDGE_LABEL_CHARS - 1))
      assert.equal(/[\uD800-\uDFFF]/.test(surrogateSafe.label), false)

      const edgeInput = validateWorkEdgeInput({ sourceNodeId: n1.id, targetNodeId: n2.id, label: boundaryLabel })
      assert.equal(edgeInput.ok, true)
      if (edgeInput.ok) {
        assert.equal(edgeInput.value.label, 'a'.repeat(WORK_MAX_EDGE_LABEL_CHARS - 1))
      }
    } finally {
      db.close()
    }
  })

  test('persists work.sqlite in a temp directory across reopens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-work-db-'))
    try {
      const db1 = new WorkDb(dir)
      const canvas = db1.createCanvas('space-a', 'prof-a', 'Persisted Board')
      db1.upsertNode(canvas.id, {
        id: 'n-persist',
        kind: 'card',
        title: 'Saved Card',
        data: { kind: 'card', summary: 'Still here', fields: [] }
      })
      db1.close()

      assert.equal(existsSync(join(dir, 'work.sqlite')), true)

      const db2 = new WorkDb(dir)
      try {
        const snap = db2.getCanvas(canvas.id)
        assert.ok(snap)
        assert.equal(snap.canvas.title, 'Persisted Board')
        assert.equal(snap.nodes.length, 1)
        assert.equal(snap.nodes[0].title, 'Saved Card')
      } finally {
        db2.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('WorkDb revisions, cascades, edges, and layout', () => {
  test('increments revision and throws WorkRevisionConflictError when expectedRevision is stale', () => {
    const db = new WorkDb(undefined)
    try {
      const canvas = db.createCanvas('s1', 'p1', 'Revisions')
      const created = db.upsertNode(canvas.id, {
        id: 'n1',
        kind: 'draft',
        title: 'v1',
        position: { x: 100, y: 120, width: 300, height: 200 },
        data: { kind: 'draft', format: 'markdown', content: 'one' }
      })
      assert.equal(created.revision, 1)

      // Update omitting position preserves existing position and increments node & canvas revisions
      const updated = db.upsertNode(canvas.id, {
        id: 'n1',
        kind: 'draft',
        title: 'v2',
        expectedRevision: 1,
        data: { kind: 'draft', format: 'markdown', content: 'two' }
      })
      assert.equal(updated.revision, 2)
      assert.deepEqual(updated.position, { x: 100, y: 120, width: 300, height: 200 })
      assert.equal(db.getCanvas(canvas.id)?.canvas.revision, 3)

      // Stale expectedRevision throws WorkRevisionConflictError
      assert.throws(
        () =>
          db.upsertNode(canvas.id, {
            id: 'n1',
            kind: 'draft',
            title: 'v3-stale',
            expectedRevision: 1,
            data: { kind: 'draft', format: 'markdown', content: 'stale' }
          }),
        (err: unknown) => {
          assert.ok(err instanceof WorkRevisionConflictError)
          assert.equal(err.canvasId, canvas.id)
          assert.equal(err.expectedRevision, 1)
          assert.equal(err.actualRevision, 2)
          return true
        }
      )
    } finally {
      db.close()
    }
  })

  test('deduplicates edges, rejects cross-canvas/missing nodes, and cascades deletes', () => {
    const db = new WorkDb(undefined)
    try {
      const c1 = db.createCanvas('s1', 'p1', 'Board 1')
      const c2 = db.createCanvas('s1', 'p1', 'Board 2')

      const n1 = db.upsertNode(c1.id, { id: 'n1', kind: 'objective', title: 'N1', data: { kind: 'objective', prompt: 'Go', status: 'idle' } })
      const n2 = db.upsertNode(c1.id, { id: 'n2', kind: 'card', title: 'N2', data: { kind: 'card', summary: 'S', fields: [] } })
      const n3 = db.upsertNode(c1.id, { id: 'n3', kind: 'draft', title: 'N3', data: { kind: 'draft', format: 'markdown', content: 'D' } })
      const other = db.upsertNode(c2.id, { id: 'other', kind: 'draft', title: 'Other', data: { kind: 'draft', format: 'markdown', content: 'X' } })

      const e1 = db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: 'produces' })
      const e1Dup = db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: ' produces ' })
      assert.equal(e1Dup.id, e1.id)
      assert.equal(db.getCanvas(c1.id)?.edges.length, 1)

      // Reconnecting the same directed pair with a new non-empty label updates the existing edge
      const e1Relabeled = db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: 'refines' })
      assert.equal(e1Relabeled.id, e1.id)
      assert.equal(e1Relabeled.label, 'refines')
      assert.equal(db.getCanvas(c1.id)?.edges.length, 1)

      // Reconnecting without a label preserves the existing label
      const e1EmptyLabel = db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: '   ' })
      assert.equal(e1EmptyLabel.id, e1.id)
      assert.equal(e1EmptyLabel.label, 'refines')

      // Reverse direction creates a distinct edge
      const eReverse = db.connectNodes(c1.id, { sourceNodeId: n2.id, targetNodeId: n1.id, label: 'back' })
      assert.notEqual(eReverse.id, e1.id)
      assert.equal(db.getCanvas(c1.id)?.edges.length, 2)
      assert.equal(db.deleteEdge(c1.id, eReverse.id), true)

      const e2 = db.connectNodes(c1.id, { sourceNodeId: n2.id, targetNodeId: n3.id, label: 'feeds' })
      assert.notEqual(e2.id, e1.id)
      assert.equal(db.getCanvas(c1.id)?.edges.length, 2)

      // Reject missing or cross-canvas node
      assert.throws(() => db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: 'missing' }), /does not belong to canvas/)
      assert.throws(() => db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: other.id }), /does not belong to canvas/)

      // Deleting node cascades connected edges
      assert.equal(db.deleteNode(c1.id, n2.id), true)
      const afterNodeDelete = db.getCanvas(c1.id)
      assert.ok(afterNodeDelete)
      assert.equal(afterNodeDelete.nodes.length, 2)
      assert.equal(afterNodeDelete.edges.length, 0)

      // Reconnect remaining nodes and verify deleting canvas cascades everything
      const e3 = db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n3.id })
      assert.equal(db.deleteEdge(c1.id, e3.id), true)
      assert.equal(db.deleteEdge(c1.id, e3.id), false)
      db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n3.id })
      assert.equal(db.deleteCanvas(c1.id), true)
      assert.equal(db.getCanvas(c1.id), undefined)
    } finally {
      db.close()
    }
  })

  test('applyAutoLayout assigns topological columns and increments canvas revision', () => {
    const db = new WorkDb(undefined)
    try {
      const canvas = db.createCanvas('s1', 'p1', 'Layout Board')
      const n1 = db.upsertNode(canvas.id, {
        id: 'n1',
        kind: 'objective',
        title: 'Root',
        position: { x: 900, y: 900 },
        data: { kind: 'objective', prompt: 'Start', status: 'idle' }
      })
      const n2 = db.upsertNode(canvas.id, {
        id: 'n2',
        kind: 'card',
        title: 'Middle',
        position: { x: 10, y: 10 },
        data: { kind: 'card', summary: 'Mid', fields: [] }
      })
      const n3 = db.upsertNode(canvas.id, {
        id: 'n3',
        kind: 'draft',
        title: 'Leaf',
        position: { x: 10, y: 50 },
        data: { kind: 'draft', format: 'markdown', content: 'End' }
      })
      db.connectNodes(canvas.id, { sourceNodeId: n1.id, targetNodeId: n2.id })
      db.connectNodes(canvas.id, { sourceNodeId: n2.id, targetNodeId: n3.id })

      const beforeRev = db.getCanvas(canvas.id)!.canvas.revision
      const laidOut = db.applyAutoLayout(canvas.id)
      assert.ok(laidOut)
      assert.equal(laidOut.canvas.revision, beforeRev + 1)

      const byId = new Map(laidOut.nodes.map((n) => [n.id, n]))
      const x1 = byId.get(n1.id)!.position.x
      const x2 = byId.get(n2.id)!.position.x
      const x3 = byId.get(n3.id)!.position.x
      assert.ok(x1 < x2 && x2 < x3, `expected topological x order, got ${x1}, ${x2}, ${x3}`)
    } finally {
      db.close()
    }
  })

  test('upsertNode preserves existing dimensions when a position omits them', () => {
    const db = new WorkDb(undefined)
    try {
      const canvas = db.createCanvas('s1', 'p1', 'Dimensions')
      const n1 = db.upsertNode(canvas.id, {
        id: 'sized-node',
        kind: 'draft',
        title: 'Sized',
        position: { x: 100, y: 100, width: 520, height: 310 },
        data: { kind: 'draft', format: 'markdown', content: 'v1' }
      })
      assert.deepEqual(n1.position, { x: 100, y: 100, width: 520, height: 310 })

      const updated = db.upsertNode(canvas.id, {
        id: 'sized-node',
        kind: 'draft',
        title: 'Moved Without Size',
        position: { x: 240, y: 180 },
        data: { kind: 'draft', format: 'markdown', content: 'v2' }
      })
      assert.deepEqual(updated.position, { x: 240, y: 180, width: 520, height: 310 })
    } finally {
      db.close()
    }
  })

  test('automatic creation fills three columns per row with horizontal and vertical clearance', () => {
    const db = new WorkDb(undefined)
    try {
      const canvas = db.createCanvas('s1', 'p1', 'Creation Board')
      const table: WorkNodeUpsertInput = {
        kind: 'table',
        title: 'Tall table',
        data: {
          kind: 'table',
          columns: [{ key: 'a', label: 'A', type: 'text' }],
          rows: Array.from({ length: 10 }, () => ({ a: 'A long table cell value '.repeat(8) }))
        }
      }
      const card: WorkNodeUpsertInput = {
        kind: 'card',
        title: 'Card',
        data: { kind: 'card', summary: 'Card summary', fields: [] }
      }
      const nodes = [table, card, card, card, table, card].map((input) => db.upsertNode(canvas.id, input))
      assertNodeClearance(nodes, WORK_CREATE_PADDING_X, WORK_CREATE_PADDING_Y)
      assert.equal(nodes[1].position.y, nodes[0].position.y)
      assert.equal(nodes[2].position.y, nodes[0].position.y)
      assert.equal(nodes[3].position.x, nodes[0].position.x)
      assert.equal(nodes[3].position.y, nodes[0].position.y + estimateWorkNodeSize(nodes[0]).height + WORK_CREATE_PADDING_Y)
      assert.equal(nodes[5].position.y, nodes[3].position.y)

      const preferred = { x: -500.5, y: 107.25 }
      assert.deepEqual(findNonOverlappingPosition(nodes, card.kind, card.data, preferred), preferred)
      const next = db.upsertNode(canvas.id, { ...card, preferredPosition: nodes[0].position })
      assertNodeClearance([...nodes, next], WORK_CREATE_PADDING_X, WORK_CREATE_PADDING_Y)
    } finally {
      db.close()
    }
  })

  test('moveNode persists fractional coordinates even when the drop overlaps another node', () => {
    const db = new WorkDb(undefined)
    try {
      const canvas = db.createCanvas('s1', 'p1', 'Drag Board')
      const card: WorkNodeUpsertInput = {
        kind: 'card', title: 'Card', data: { kind: 'card', summary: '', fields: [] }
      }
      const fixed = db.upsertNode(canvas.id, { ...card, position: { x: 100, y: 100 } })
      const moving = db.upsertNode(canvas.id, card)
      const drop = { x: 103.5, y: 107.25 }
      assert.deepEqual(db.moveNode(canvas.id, moving.id, drop)?.position, drop)
      const saved = db.getCanvas(canvas.id)!.nodes
      assert.deepEqual(saved.find((node) => node.id === moving.id)?.position, drop)
      assert.deepEqual(saved.find((node) => node.id === fixed.id)?.position, fixed.position)
    } finally {
      db.close()
    }
  })

  test('enforces cross-canvas nodeId isolation on upsert, move, and delete', () => {
    const db = new WorkDb(undefined)
    try {
      const c1 = db.createCanvas('s1', 'p1', 'Canvas One')
      const c2 = db.createCanvas('s1', 'p1', 'Canvas Two')

      const n1 = db.upsertNode(c1.id, {
        id: 'shared-id',
        kind: 'card',
        title: 'Original In C1',
        position: { x: 10, y: 20 },
        data: { kind: 'card', summary: 'Belongs to C1', fields: [] }
      })

      assert.throws(
        () =>
          db.upsertNode(c2.id, {
            id: n1.id,
            kind: 'card',
            title: 'Hijack Attempt',
            data: { kind: 'card', summary: 'Should fail', fields: [] }
          }),
        /Node id belongs to another canvas/
      )

      assert.equal(db.moveNode(c2.id, n1.id, { x: 999, y: 999 }), undefined)
      assert.equal(db.deleteNode(c2.id, n1.id), false)

      const c1Snap = db.getCanvas(c1.id)!
      assert.equal(c1Snap.nodes.length, 1)
      assert.equal(c1Snap.nodes[0].title, 'Original In C1')
      assert.deepEqual(c1Snap.nodes[0].position, { x: 10, y: 20 })
      assert.equal(db.getCanvas(c2.id)!.nodes.length, 0)
    } finally {
      db.close()
    }
  })

  test('autoLayoutNodes respects 460px TableNode width so adjacent column does not overlap', () => {
    const db = new WorkDb(undefined)
    try {
      const canvas = db.createCanvas('s1', 'p1', 'Wide Table Layout')
      const table = db.upsertNode(canvas.id, {
        id: 'tbl',
        kind: 'table',
        title: 'Wide Table',
        data: {
          kind: 'table',
          columns: [
            { key: 'name', label: 'Name', type: 'text' },
            { key: 'cost', label: 'Cost', type: 'money' }
          ],
          rows: [{ name: 'A', cost: 10 }]
        }
      })
      const downstream = db.upsertNode(canvas.id, {
        id: 'draft',
        kind: 'draft',
        title: 'Summary',
        data: { kind: 'draft', format: 'markdown', content: 'Done' }
      })
      const edge = db.connectNodes(canvas.id, { sourceNodeId: table.id, targetNodeId: downstream.id })
      const snap = db.getCanvas(canvas.id)!
      const positions = autoLayoutNodes(snap.nodes, [edge])
      const tablePos = positions.get(table.id)!
      const draftPos = positions.get(downstream.id)!
      assert.ok(
        draftPos.x >= tablePos.x + WORK_NODE_DIMENSIONS.table.width,
        `expected next column x (${draftPos.x}) >= table x + 460 (${tablePos.x + WORK_NODE_DIMENSIONS.table.width})`
      )
    } finally {
      db.close()
    }
  })

  test('autoLayoutNodes centers Plan Board columns and clears disconnected nodes', () => {
    const db = new WorkDb(undefined)
    try {
      const canvas = db.createCanvas('s1', 'p1', 'Plan Board')
      const text = 'Verify the details before sharing the plan with the team. '.repeat(12)
      const inputs: WorkNodeUpsertInput[] = [
        { id: 'objective', kind: 'objective', title: 'Objective', data: { kind: 'objective', prompt: text, status: 'running', presetId: 'plan', logs: ['Started'] } },
        { id: 'checklist', kind: 'checklist', title: 'Checklist', data: { kind: 'checklist', items: [{ id: 'a', text, checked: false, priority: 'high' }] } },
        { id: 'table', kind: 'table', title: 'Table', data: { kind: 'table', columns: [{ key: 'a', label: 'A', type: 'text' }], rows: [{ a: text }, { a: text }] } },
        { id: 'draft', kind: 'draft', title: 'Draft', data: { kind: 'draft', format: 'markdown', content: text } },
        { id: 'card', kind: 'card', title: 'Card', data: { kind: 'card', summary: text, fields: [{ label: 'Details', value: text }] } }
      ]
      const planNodes = inputs.map((input) => db.upsertNode(canvas.id, { ...input, position: { x: 10, y: 10 } }))
      const [objective, ...others] = planNodes
      const [checklist, table, draft, card] = others
      const middle = [checklist, table, draft]
      const edges = middle.flatMap((node) => [
        db.connectNodes(canvas.id, { sourceNodeId: objective.id, targetNodeId: node.id }),
        db.connectNodes(canvas.id, { sourceNodeId: node.id, targetNodeId: card.id })
      ])
      const centerY = (node: WorkNode) => node.position.y + estimateWorkNodeSize(node).height / 2
      const bottom = (node: WorkNode) => node.position.y + estimateWorkNodeSize(node).height
      const positions = autoLayoutNodes(planNodes, edges)
      const laidOut = planNodes.map((node) => ({ ...node, position: positions.get(node.id)! }))
      const [root, ...remaining] = laidOut
      const leaf = remaining.pop()!
      const top = Math.min(...remaining.map((node) => node.position.y))
      const middleBottom = Math.max(...remaining.map(bottom))
      assertNodeClearance(laidOut, 64)
      assert.equal(top, 96)
      assert.equal(new Set(remaining.map((node) => node.position.x)).size, 1)
      assert.ok(root.position.x < remaining[0].position.x && remaining[0].position.x < leaf.position.x)
      assert.ok(Math.abs(centerY(root) - (top + middleBottom) / 2) <= 0.5)
      assert.ok(Math.abs(centerY(leaf) - (top + middleBottom) / 2) <= 0.5)
      for (const node of laidOut) assert.ok(estimateWorkNodeSize(node).height > WORK_NODE_DIMENSIONS[node.kind].height)

      const isolated = db.upsertNode(canvas.id, {
        kind: 'live_page', title: 'Reference', data: { kind: 'live_page', url: 'https://example.com' }
      })
      const allNodes = [...planNodes, isolated]
      const allPositions = autoLayoutNodes(allNodes, edges)
      for (const node of planNodes) assert.deepEqual(allPositions.get(node.id), positions.get(node.id))
      assertNodeClearance(allNodes.map((node) => ({ ...node, position: allPositions.get(node.id)! })), 64)
      assert.deepEqual(autoLayoutNodes([...allNodes].reverse(), [...edges].reverse()), allPositions)
    } finally {
      db.close()
    }
  })
})

describe('WorkService', () => {
  test('manages multiple profiles lazily, validates inputs, and notifies onChanged', () => {
    const changed: Array<{ profileId: string; canvasId: string }> = []
    const service = new WorkService(
      () => undefined,
      (profileId, canvasId) => changed.push({ profileId, canvasId })
    )
    try {
      assert.equal(service.db('p1'), service.db('p1'))
      assert.notEqual(service.db('p1'), service.db('p2'))

      const c1 = service.createCanvas('p1', 's1', 'Profile 1 Board')
      const c2 = service.createCanvas('p2', 's2', 'Profile 2 Board')

      assert.throws(
        () =>
          service.upsertNode('p1', c1.id, {
            kind: 'live_page',
            title: 'Invalid',
            data: { kind: 'live_page', url: 'not-a-url' }
          }),
        /data\.url/
      )

      assert.throws(() => service.connectNodes('p1', c1.id, { sourceNodeId: 'a', targetNodeId: 'a' }), /targetNodeId/)

      const n1 = service.upsertNode('p1', c1.id, {
        id: 'n1',
        kind: 'objective',
        title: 'Task',
        data: { kind: 'objective', prompt: 'Do work', status: 'idle' }
      })
      const n2 = service.upsertNode('p1', c1.id, {
        id: 'n2',
        kind: 'draft',
        title: 'Out',
        data: { kind: 'draft', format: 'code', language: 'ts', content: 'const x = 1' }
      })
      service.connectNodes('p1', c1.id, { sourceNodeId: n1.id, targetNodeId: n2.id, label: 'next' })
      service.autoLayout('p1', c1.id)

      const found = service.findCanvas(['p1', 'p2'], c2.id)
      assert.ok(found)
      assert.equal(found.profileId, 'p2')
      assert.equal(found.snapshot.canvas.title, 'Profile 2 Board')
      assert.equal(service.findCanvas(['p1', 'p2'], 'nonexistent'), undefined)

      assert.ok(changed.some((e) => e.profileId === 'p1' && e.canvasId === c1.id))
      assert.ok(changed.some((e) => e.profileId === 'p2' && e.canvasId === c2.id))
    } finally {
      service.closeAll()
    }
  })

  test('getCanvasMeta, findCanvasMeta, deleteSpaceCanvases, and closeProfile release work.sqlite cleanly', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'yarc-work-svc-'))
    const profileDir = join(baseDir, 'prof-1')
    const service = new WorkService((profileId) => join(baseDir, profileId))
    try {
      const c1 = service.createCanvas('prof-1', 'space-a', 'Space A Board 1')
      const c2 = service.createCanvas('prof-1', 'space-a', 'Space A Board 2')
      const c3 = service.createCanvas('prof-1', 'space-b', 'Space B Board')

      service.upsertNode('prof-1', c1.id, {
        kind: 'card',
        title: 'Card A',
        data: { kind: 'card', summary: 'in space a', fields: [] }
      })

      const meta = service.getCanvasMeta('prof-1', c1.id)
      assert.ok(meta)
      assert.equal(meta.id, c1.id)
      assert.equal(meta.spaceId, 'space-a')
      assert.equal(service.getCanvasMeta('prof-1', 'missing'), undefined)

      const foundMeta = service.findCanvasMeta(['other-prof', 'prof-1'], c2.id)
      assert.ok(foundMeta)
      assert.equal(foundMeta.profileId, 'prof-1')
      assert.equal(foundMeta.meta.title, 'Space A Board 2')

      const deleted = service.deleteSpaceCanvases('prof-1', 'space-a')
      assert.deepEqual(new Set(deleted), new Set([c1.id, c2.id]))
      assert.equal(service.getCanvasMeta('prof-1', c1.id), undefined)
      assert.equal(service.getCanvasMeta('prof-1', c2.id), undefined)
      assert.equal(service.listCanvases('prof-1', 'space-b').length, 1)
      assert.equal(service.getCanvasMeta('prof-1', c3.id)?.title, 'Space B Board')

      assert.equal(existsSync(join(profileDir, 'work.sqlite')), true)
      service.closeProfile('prof-1')
      service.closeProfile('prof-1') // idempotent

      rmSync(profileDir, { recursive: true, force: true })
      assert.equal(existsSync(profileDir), false)
    } finally {
      service.closeAll()
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  test('deleteNode stops active run targeting deleted objective node and updateEdgeLabel skips no-op onChanged', async () => {
    const changed: Array<{ profileId: string; canvasId: string }> = []
    const activeRuns = new Map<string, CliRunInfo>()
    const stoppedCanvases: string[] = []
    const host: WorkCliHost = {
      startRun: (input) => {
        const info: CliRunInfo = {
          runId: 'run-1',
          canvasId: input.canvasId,
          profileId: input.profileId,
          nodeId: input.nodeId,
          presetId: input.presetId,
          presetLabel: 'Codex',
          status: 'running',
          startedAt: Date.now()
        }
        activeRuns.set(input.canvasId, info)
        return info
      },
      stopRun: (canvasId) => {
        stoppedCanvases.push(canvasId)
        return activeRuns.delete(canvasId)
      },
      activeRunForCanvas: (canvasId) => activeRuns.get(canvasId),
      listActiveRuns: () => [...activeRuns.values()],
      getMcpAuth: async () => ({ mcpUrl: 'http://127.0.0.1:1234/mcp', mcpToken: 'tok' }),
      resolveAttachedTabs: () => [],
      closeSpaceWorkers: () => {}
    }

    const service = new WorkService(
      () => undefined,
      (profileId, canvasId) => changed.push({ profileId, canvasId })
    )
    service.setCliHost(host)
    try {
      const canvas = service.createCanvas('p1', 's1', 'Active Run Board')
      const obj = service.upsertNode('p1', canvas.id, {
        id: 'obj-1',
        kind: 'objective',
        title: 'Run Goal',
        data: { kind: 'objective', prompt: 'Do research', status: 'idle' }
      })
      const card = service.upsertNode('p1', canvas.id, {
        id: 'card-1',
        kind: 'card',
        title: 'Card',
        data: { kind: 'card', summary: 'Note', fields: [] }
      })
      const edge = service.connectNodes('p1', canvas.id, { sourceNodeId: obj.id, targetNodeId: card.id, label: 'produces' })

      const countBeforeNoop = changed.length
      const sameEdge = service.updateEdgeLabel('p1', canvas.id, edge.id, '  produces  ')
      assert.equal(sameEdge?.label, 'produces')
      assert.equal(changed.length, countBeforeNoop)

      const changedEdge = service.updateEdgeLabel('p1', canvas.id, edge.id, 'outputs')
      assert.equal(changedEdge?.label, 'outputs')
      assert.equal(changed.length, countBeforeNoop + 1)

      await service.runCli('p1', canvas.id, { presetId: 'codex', prompt: 'Do research', nodeId: obj.id })
      assert.equal(service.activeRunForCanvas(canvas.id)?.nodeId, obj.id)

      // Deleting an unrelated node does not stop the run
      assert.equal(service.deleteNode('p1', canvas.id, card.id), true)
      assert.deepEqual(stoppedCanvases, [])
      assert.equal(service.activeRunForCanvas(canvas.id)?.nodeId, obj.id)

      // Deleting the running objective node stops the active run
      assert.equal(service.deleteNode('p1', canvas.id, obj.id), true)
      assert.deepEqual(stoppedCanvases, [canvas.id])
      assert.equal(service.activeRunForCanvas(canvas.id), undefined)
      assert.equal(service.getCanvas('p1', canvas.id)?.nodes.length, 0)
    } finally {
      service.closeAll()
    }
  })

  test('WorkDb deleteNodes, clearCanvas, upsertMessage, replaceThreadMessages, and importCanvasSnapshot', () => {
    let clock = 5000
    const db = new WorkDb(undefined, () => ++clock)
    try {
      const c1 = db.createCanvas('s1', 'p1', 'Batch Ops')
      const n1 = db.upsertNode(c1.id, { id: 'n1', kind: 'objective', title: 'N1', data: { kind: 'objective', prompt: 'P', status: 'idle' } })
      const n2 = db.upsertNode(c1.id, { id: 'n2', kind: 'card', title: 'N2', data: { kind: 'card', summary: 'S', fields: [] } })
      const n3 = db.upsertNode(c1.id, { id: 'n3', kind: 'draft', title: 'N3', data: { kind: 'draft', format: 'markdown', content: 'D' } })
      db.connectNodes(c1.id, { sourceNodeId: n1.id, targetNodeId: n2.id })
      db.connectNodes(c1.id, { sourceNodeId: n2.id, targetNodeId: n3.id })

      const revBeforeBatch = db.getCanvas(c1.id)!.canvas.revision
      const batchDel = db.deleteNodes(c1.id, ['n2', 'n2', 'missing', 'n3'])
      assert.deepEqual(batchDel, { deletedNodeIds: ['n2', 'n3'], deletedCount: 2 })
      assert.equal(db.getCanvas(c1.id)!.canvas.revision, revBeforeBatch + 1)
      assert.deepEqual(db.getCanvas(c1.id)!.nodes.map((n) => n.id), ['n1'])
      assert.equal(db.getCanvas(c1.id)!.edges.length, 0)

      // No-op deleteNodes does not bump revision
      assert.deepEqual(db.deleteNodes(c1.id, ['missing']), { deletedNodeIds: [], deletedCount: 0 })
      assert.equal(db.getCanvas(c1.id)!.canvas.revision, revBeforeBatch + 1)

      // Messages CRUD & replaceThreadMessages
      const localMsg = db.upsertMessage({
        id: 'local-1',
        canvasId: c1.id,
        nodeId: n1.id,
        runId: 'run-local',
        role: 'user',
        text: 'Local prompt',
        status: 'done',
        createdAt: 100,
        updatedAt: 100
      })
      assert.equal(localMsg.text, 'Local prompt')

      const firstSync = db.replaceThreadMessages(c1.id, 'thread-a', [
        {
          id: 't3-m1',
          canvasId: c1.id,
          role: 'user',
          text: 'T3 turn 1',
          status: 'done',
          threadId: 'thread-a',
          createdAt: 200,
          updatedAt: 200
        },
        {
          id: 't3-m2',
          canvasId: c1.id,
          role: 'assistant',
          text: 'Partial...',
          status: 'streaming',
          threadId: 'thread-a',
          createdAt: 201,
          updatedAt: 201
        }
      ])
      assert.equal(firstSync.changed, true)
      assert.deepEqual(firstSync.messages.map((m) => m.id), ['local-1', 't3-m1', 't3-m2'])

      // Identical replaceThreadMessages returns changed: false
      const repeatSync = db.replaceThreadMessages(c1.id, 'thread-a', firstSync.messages.filter((m) => m.threadId === 'thread-a'))
      assert.equal(repeatSync.changed, false)

      // Updating assistant message and adding turn 2 preserves local-1
      const secondSync = db.replaceThreadMessages(c1.id, 'thread-a', [
        {
          id: 't3-m1',
          canvasId: c1.id,
          role: 'user',
          text: 'T3 turn 1',
          status: 'done',
          threadId: 'thread-a',
          createdAt: 200,
          updatedAt: 200
        },
        {
          id: 't3-m2',
          canvasId: c1.id,
          role: 'assistant',
          text: 'Complete reply',
          status: 'done',
          threadId: 'thread-a',
          createdAt: 201,
          updatedAt: 250
        }
      ])
      assert.equal(secondSync.changed, true)
      assert.equal(secondSync.messages.length, 3)
      assert.equal(secondSync.messages[2].text, 'Complete reply')

      // importCanvasSnapshot preserves messages
      const c1Snap = db.getCanvas(c1.id)!
      assert.equal(c1Snap.messages?.length, 3)
      const movedMeta = db.importCanvasSnapshot(
        {
          ...c1Snap,
          canvas: { ...c1Snap.canvas, id: 'c1-moved', profileId: 'p2' },
          nodes: c1Snap.nodes.map((n) => ({ ...n, id: `${n.id}-moved`, canvasId: 'c1-moved' })),
          edges: [],
          messages: c1Snap.messages!.map((m) => ({ ...m, id: `${m.id}-moved`, canvasId: 'c1-moved' }))
        },
        'p2'
      )
      assert.equal(movedMeta.id, 'c1-moved')
      assert.equal(db.getCanvas('c1-moved')?.messages?.length, 3)

      // clearCanvas deletes nodes and edges in one transaction and bumps revision once
      db.upsertNode(c1.id, { id: 'n4', kind: 'card', title: 'N4', data: { kind: 'card', summary: 'X', fields: [] } })
      db.connectNodes(c1.id, { sourceNodeId: 'n1', targetNodeId: 'n4' })
      const revBeforeClear = db.getCanvas(c1.id)!.canvas.revision
      const clearedCount = db.clearCanvas(c1.id)
      assert.equal(clearedCount, 2)
      const afterClear = db.getCanvas(c1.id)!
      assert.equal(afterClear.nodes.length, 0)
      assert.equal(afterClear.edges.length, 0)
      assert.equal(afterClear.canvas.revision, revBeforeClear + 1)
      // Clearing already empty canvas returns 0 and does not bump revision
      assert.equal(db.clearCanvas(c1.id), 0)
      assert.equal(db.getCanvas(c1.id)!.canvas.revision, revBeforeClear + 1)
      // Messages are preserved across clearCanvas
      assert.equal(afterClear.messages?.length, 3)
    } finally {
      db.close()
    }
  })

  test('getDownstreamCluster and getConnectedCluster traverse graph clusters accurately', () => {
    const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }]
    const edges = [
      { sourceNodeId: 'a', targetNodeId: 'b' },
      { sourceNodeId: 'b', targetNodeId: 'c' },
      { sourceNodeId: 'd', targetNodeId: 'b' }
    ]
    assert.deepEqual(getDownstreamCluster(['b'], nodes, edges), ['b', 'c'])
    assert.deepEqual(getDownstreamCluster(['a'], nodes, edges), ['a', 'b', 'c'])
    assert.deepEqual(getConnectedCluster(['b'], nodes, edges), ['a', 'b', 'c', 'd'])
    assert.deepEqual(getConnectedCluster(['e'], nodes, edges), ['e'])
    assert.deepEqual(getDownstreamCluster(['missing'], nodes, edges), [])
  })

  test('WorkService preserves Turn 1 transcript across Turn 2 on same Objective node and supports deleteNodes/clearCanvas', async () => {
    const activeRuns = new Map<string, CliRunInfo>()
    const stopped: string[] = []
    let seq = 0
    let service!: WorkService
    const host: WorkCliHost = {
      startRun: (input) => {
        const info: CliRunInfo = {
          runId: `run-${++seq}`,
          canvasId: input.canvasId,
          profileId: input.profileId,
          nodeId: input.nodeId,
          presetId: input.presetId,
          presetLabel: 'Antigravity CLI (agy1)',
          instanceAlias: 'agy1',
          status: 'running',
          startedAt: 1000 + seq * 100
        }
        activeRuns.set(input.canvasId, info)
        return info
      },
      stopRun: (canvasId) => {
        stopped.push(canvasId)
        return activeRuns.delete(canvasId)
      },
      activeRunForCanvas: (canvasId) => activeRuns.get(canvasId),
      listActiveRuns: () => [...activeRuns.values()],
      getMcpAuth: async () => ({ mcpUrl: 'http://127.0.0.1:1234/mcp', mcpToken: 'tok' }),
      resolveAttachedTabs: () => [],
      closeSpaceWorkers: () => {}
    }

    service = new WorkService(() => undefined)
    service.setCliHost(host)
    try {
      const canvas = service.createCanvas('p1', 's1', 'Multi Turn')
      const obj = service.upsertNode('p1', canvas.id, {
        id: 'obj-1',
        kind: 'objective',
        title: 'Goal',
        data: { kind: 'objective', prompt: 'Init', status: 'idle' }
      })

      // Turn 1
      const r1 = await service.runCli('p1', canvas.id, { presetId: 'agy-1', prompt: 'Turn 1 prompt', nodeId: obj.id })
      service.onCliLog(r1, 'Turn 1 output')
      activeRuns.delete(canvas.id)
      service.onCliStatus({ ...r1, status: 'done', endedAt: 1200, exitCode: 0 })

      // Turn 2 on same Objective node
      const r2 = await service.runCli('p1', canvas.id, { presetId: 'agy-1', prompt: 'Turn 2 prompt', nodeId: obj.id })
      service.onCliLog(r2, 'Turn 2 output')
      activeRuns.delete(canvas.id)
      service.onCliStatus({ ...r2, status: 'done', endedAt: 1400, exitCode: 0 })

      const snap = service.getCanvas('p1', canvas.id)!
      const msgs = snap.messages ?? []
      assert.equal(msgs.length, 4)
      assert.deepEqual(
        msgs.map((m) => [m.role, m.text, m.status]),
        [
          ['user', 'Turn 1 prompt', 'done'],
          ['assistant', 'Turn 1 output', 'done'],
          ['user', 'Turn 2 prompt', 'done'],
          ['assistant', 'Turn 2 output', 'done']
        ]
      )

      // clearCanvas stops active run and deletes all nodes
      const r3 = await service.runCli('p1', canvas.id, { presetId: 'agy-1', prompt: 'Turn 3', nodeId: obj.id })
      assert.equal(r3.status, 'running')
      const cleared = service.clearCanvas('p1', canvas.id)
      assert.equal(cleared, 1)
      assert.deepEqual(stopped, [canvas.id])
      assert.equal(service.getCanvas('p1', canvas.id)?.nodes.length, 0)
    } finally {
      service.closeAll()
    }
  })
})
