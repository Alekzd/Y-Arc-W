import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { DatabaseSync } from 'node:sqlite'
import { after, describe, test } from 'node:test'
import { createServer, type ViteDevServer } from 'vite'
import { Store } from '../../src/main/core/store.ts'
import { WorkDb } from '../../src/main/core/work-db.ts'
import type { ClusterActivitySnapshot } from '../../src/shared/cli-presets.ts'
import type { WorkCanvasMeta } from '../../src/shared/work.ts'

const REPO_ROOT = join(import.meta.dirname, '..', '..')

describe('WorkDb pragmas, indexes, and performance budget', () => {
  test('configures WAL pragmas and composite indexes idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-perf-pragma-'))
    const db1 = new WorkDb(dir)
    db1.close()

    // Re-open to verify idempotency and inspect connection pragmas & persisted indexes
    const db2 = new WorkDb(dir)
    try {
      const conn = (db2 as unknown as { db: DatabaseSync }).db
      const journal = conn.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
      const syncMode = conn.prepare('PRAGMA synchronous').get() as { synchronous: number }
      const tempStore = conn.prepare('PRAGMA temp_store').get() as { temp_store: number }
      const cacheSize = conn.prepare('PRAGMA cache_size').get() as { cache_size: number }
      const foreignKeys = conn.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }

      assert.equal(journal.journal_mode.toLowerCase(), 'wal')
      assert.equal(syncMode.synchronous, 1) // NORMAL
      assert.equal(tempStore.temp_store, 2) // MEMORY
      assert.equal(cacheSize.cache_size, -16000)
      assert.equal(foreignKeys.foreign_keys, 1)

      const indexes = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all() as { name: string }[]
      const names = new Set(indexes.map((row) => row.name))
      assert.ok(names.has('work_canvases_space_updated'))
      assert.ok(names.has('work_nodes_canvas_created'))
      assert.ok(names.has('work_edges_canvas'))
      assert.ok(names.has('work_edges_canvas_created'))

      const listPlan = conn
        .prepare('EXPLAIN QUERY PLAN SELECT * FROM work_canvases WHERE space_id = ? ORDER BY updated_at DESC, created_at DESC, id ASC')
        .all('s1') as { detail: string }[]
      assert.ok(listPlan.some((row) => row.detail.includes('work_canvases_space_updated')))
      assert.equal(listPlan.some((row) => row.detail.includes('USE TEMP B-TREE')), false)

      const nodesPlan = conn
        .prepare('EXPLAIN QUERY PLAN SELECT * FROM work_nodes WHERE canvas_id = ? ORDER BY created_at ASC, id ASC')
        .all('c1') as { detail: string }[]
      assert.ok(nodesPlan.some((row) => row.detail.includes('work_nodes_canvas_created')))
      assert.equal(nodesPlan.some((row) => row.detail.includes('USE TEMP B-TREE')), false)
    } finally {
      db2.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('completes 200 sequential node upserts, 50 getCanvas snapshots, and 100 listCanvases queries within budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-perf-db-'))
    const db = new WorkDb(dir)
    try {
      const canvases: WorkCanvasMeta[] = []
      for (let i = 0; i < 20; i++) {
        canvases.push(db.createCanvas(i < 10 ? 'space-1' : 'space-2', 'profile-1', `Canvas ${i}`))
      }
      const target = canvases[0]
      for (let i = 0; i < 10; i++) {
        db.upsertNode(target.id, {
          id: `seed-${i}`,
          kind: 'card',
          title: `Seed ${i}`,
          position: { x: 40 + i * 20, y: 40 },
          data: { kind: 'card', summary: 'seed', fields: [] }
        })
      }
      for (let i = 0; i < 9; i++) {
        db.connectNodes(target.id, { sourceNodeId: `seed-${i}`, targetNodeId: `seed-${i + 1}`, label: 'next' })
      }

      const t0 = performance.now()
      for (let i = 0; i < 200; i++) {
        db.upsertNode(target.id, {
          id: `bench-node-${i % 100}`,
          kind: 'card',
          title: `Node ${i}`,
          position: { x: 100 + (i % 10) * 40, y: 100 + Math.floor((i % 100) / 10) * 40 },
          data: { kind: 'card', summary: `Summary ${i}`, fields: [{ label: 'iter', value: String(i) }] }
        })
      }
      for (let i = 0; i < 50; i++) {
        const snap = db.getCanvas(target.id)
        assert.ok(snap)
        assert.equal(snap.nodes.length, 110)
        assert.equal(snap.edges.length, 9)
      }
      for (let i = 0; i < 100; i++) {
        const list = db.listCanvases('space-1')
        assert.equal(list.length, 10)
      }
      const elapsedMs = performance.now() - t0
      assert.ok(elapsedMs < 500, `Expected WorkDb benchmark < 500ms, got ${elapsedMs.toFixed(2)}ms`)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Store coalesced save and unchanged-JSON flush deduplication', () => {
  test('coalesces 50 rapid saves into 1 write and skips redundant unchanged flushes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-perf-store-'))
    const file = join(dir, 'state.json')
    try {
      const store = new Store(file)
      let writeCount = 0
      let lastIno: bigint | undefined
      const trackWrite = () => {
        try {
          const st = statSync(file, { bigint: true })
          if (st.ino !== lastIno) {
            lastIno = st.ino
            writeCount++
          }
        } catch {}
      }

      const tBurst = performance.now()
      for (let i = 0; i < 50; i++) {
        store.state.spaces[0].today.push({
          id: `tab-${i}`,
          url: `https://example.com/${i}`,
          title: `Tab ${i}`,
          lastActive: i
        })
        store.save()
        trackWrite()
      }
      assert.equal(writeCount, 0, 'save() coalesces rapid writes asynchronously')
      store.flush()
      trackWrite()
      const burstMs = performance.now() - tBurst
      assert.equal(writeCount, 1, 'burst + flush performs exactly 1 atomic disk write')
      assert.ok(burstMs < 250, `Expected burst + flush < 250ms, got ${burstMs.toFixed(2)}ms`)

      // 50 unchanged consecutive flushes must perform 0 additional disk writes
      const tFlush = performance.now()
      for (let i = 0; i < 50; i++) {
        store.flush()
        trackWrite()
      }
      const unchangedFlushMs = performance.now() - tFlush
      assert.equal(writeCount, 1, 'unchanged flushes must not rewrite state.json')
      assert.ok(unchangedFlushMs < 100, `Expected 50 unchanged flushes < 100ms, got ${unchangedFlushMs.toFixed(2)}ms`)

      // Reload verifies full state persisted
      const reloaded = new Store(file)
      assert.equal(reloaded.state.spaces[0].today.length, 50)
      reloaded.flush()
      trackWrite()
      assert.equal(writeCount, 1, 'reloaded unchanged store skips redundant flush')

      // saveSoon timer persists automatically after debounce
      reloaded.state.spaces[0].name = 'Debounced Space'
      reloaded.saveSoon(25)
      await new Promise((resolve) => setTimeout(resolve, 90))
      const afterDebounce = new Store(file)
      assert.equal(afterDebounce.state.spaces[0].name, 'Debounced Space')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Sidebar WorkSection memoization and getWorkAgentsByCanvas cache', () => {
  let viteServer: ViteDevServer | undefined

  after(async () => {
    await viteServer?.close()
  })

  test('validates React.memo, useMemo wiring, matching correctness, and cached 2,000-invocation speedup', async () => {
    ;(globalThis as Record<string, unknown>).window = { arc: { platform: 'win32' }, navigator: { userAgent: '' } }
    ;(globalThis as Record<string, unknown>).document = { documentElement: { dataset: {}, style: { setProperty() {} } } }
    ;(globalThis as Record<string, unknown>).matchMedia = () => ({ matches: false, addEventListener() {} })

    viteServer = await createServer({
      root: REPO_ROOT,
      configFile: false,
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true },
      server: { middlewareMode: true },
      appType: 'custom',
      plugins: [
        {
          name: 'stub-css',
          enforce: 'pre',
          load(id) {
            if (id.endsWith('.css')) return ''
          }
        }
      ]
    })

    const sidebarMod = await viteServer.ssrLoadModule('/src/renderer/src/Sidebar.tsx')
    const getWorkAgentsByCanvas = sidebarMod.getWorkAgentsByCanvas as (
      canvases: WorkCanvasMeta[],
      activeItemId: string | undefined,
      activity: ClusterActivitySnapshot | undefined
    ) => Map<string, Map<string, unknown>>
    const WorkAgentChips = sidebarMod.WorkAgentChips as { $$typeof?: symbol }

    assert.equal(WorkAgentChips.$$typeof, Symbol.for('react.memo'), 'WorkAgentChips must be wrapped with React.memo')

    const sidebarSrc = readFileSync(join(REPO_ROOT, 'src/renderer/src/Sidebar.tsx'), 'utf8')
    assert.match(sidebarSrc, /const runningIds = useMemo\(/)
    assert.match(sidebarSrc, /const agentsByCanvas = useMemo\(\s*\(\) => getWorkAgentsByCanvas\(/)

    const baseCanvases: WorkCanvasMeta[] = [
      { id: 'c0', spaceId: 's1', profileId: 'p1', title: 'Performance Engineering & Micro Benchmarks', createdAt: 1, updatedAt: 1, revision: 1 },
      { id: 'c1', spaceId: 's1', profileId: 'p1', title: 'SQLite Pragmas & Prepared Statements', createdAt: 2, updatedAt: 2, revision: 1 },
      { id: 'c2', spaceId: 's1', profileId: 'p1', title: 'Sidebar Memoization & Title Token Cache', createdAt: 3, updatedAt: 3, revision: 1 },
      { id: 'c3', spaceId: 's1', profileId: 'p1', title: 'Browser Extension Popup Permissions', createdAt: 4, updatedAt: 4, revision: 1 },
      { id: 'c4', spaceId: 's1', profileId: 'p1', title: 'Workspace Inventory Asset Synchronization', createdAt: 5, updatedAt: 5, revision: 1 },
      { id: 'c5', spaceId: 's1', profileId: 'p1', title: 'Cisco Switch VLAN Configuration', createdAt: 6, updatedAt: 6, revision: 1 },
      { id: 'c6', spaceId: 's1', profileId: 'p1', title: 'Cluster Bus Quota Balancing Audit', createdAt: 7, updatedAt: 7, revision: 1 },
      { id: 'c7', spaceId: 's1', profileId: 'p1', title: 'Arc Boosts Zip Importer Pipeline', createdAt: 8, updatedAt: 8, revision: 1 },
      { id: 'c8', spaceId: 's1', profileId: 'p1', title: 'Little Window Route Matching Rules', createdAt: 9, updatedAt: 9, revision: 1 },
      { id: 'c9', spaceId: 's1', profileId: 'p1', title: 'Release Packaging & Signing Checklist', createdAt: 10, updatedAt: 10, revision: 1 }
    ]

    const activity: ClusterActivitySnapshot = {
      updatedAt: Date.now(),
      instances: [
        { source: 'cluster-bus', alias: 'agy1', workerName: 'commander', runId: 'r1', runTitle: 'Performance Engineering Benchmarks', taskTitle: 'Coordinate benchmarks', status: 'working', ownedPaths: [], updatedAt: 1 },
        { source: 'cluster-bus', alias: 'agy2', workerName: 'agy2-sqlite', runId: 'r1', runTitle: 'SQLite Pragmas Prepared Statements', taskTitle: 'Cache statements', status: 'working', ownedPaths: [], updatedAt: 2 },
        { source: 'cluster-bus', alias: 'agy3', workerName: 'agy3-sidebar', runId: 'r1', runTitle: 'Sidebar Memoization Token Cache', taskTitle: 'Optimize titleTokens', status: 'review', ownedPaths: [], updatedAt: 3 },
        { source: 'cluster-bus', alias: 'agy4', workerName: 'agy4-qa', runId: 'r1', runTitle: 'Extension Popup Permissions', taskTitle: 'Verify popup state', status: 'blocked', ownedPaths: [], updatedAt: 4 },
        { source: 'cli-runner', alias: 'agy5', workerName: 'agy5-inv', runId: 'r2', runTitle: 'Workspace Inventory', canvasId: 'c4', status: 'working', ownedPaths: [], updatedAt: 5 },
        { source: 'cluster-bus', alias: 'codex', workerName: 'codex-net', runId: 'r3', runTitle: 'Cisco Switch VLAN', taskTitle: 'Audit trunk ports', status: 'working', ownedPaths: [], updatedAt: 6 },
        { source: 'cluster-bus', alias: 'claude', workerName: 'claude-quota', runId: 'r4', runTitle: 'Cluster Bus Quota Balancing', taskTitle: 'Inspect ranker', status: 'working', ownedPaths: [], updatedAt: 7 },
        { source: 'cluster-bus', alias: 'agy2', workerName: 'agy2-zip', runId: 'r5', runTitle: 'Arc Boosts Zip Importer', taskTitle: 'Test archive parser', status: 'review', ownedPaths: [], updatedAt: 8 },
        { source: 'cli-runner', alias: 'agy3', workerName: 'agy3-route', runId: 'r6', runTitle: 'Route Matching', canvasId: 'c8', status: 'working', ownedPaths: [], updatedAt: 9 },
        { source: 'cluster-bus', alias: 'agy4', workerName: 'agy4-rel', runId: 'r7', runTitle: 'Release Packaging Checklist', taskTitle: 'Sign artifacts', status: 'working', ownedPaths: [], updatedAt: 10 },
        { source: 'cluster-bus', alias: 'agy1', workerName: 'agy1-done', runId: 'r8', runTitle: 'Finished Task', taskTitle: 'Already done', status: 'done', ownedPaths: [], updatedAt: 11 },
        { source: 'cluster-bus', alias: 'agy5', workerName: 'agy5-idle', runId: 'r9', runTitle: 'Idle Task', taskTitle: 'Waiting', status: 'idle', ownedPaths: [], updatedAt: 12 }
      ]
    }

    const matched = getWorkAgentsByCanvas(baseCanvases, 'c0', activity)
    assert.equal(matched.size, 10)
    assert.equal(matched.get('c0')?.has('agy1'), true)
    assert.equal(matched.get('c1')?.has('agy2'), true)
    assert.equal(matched.get('c4')?.has('agy5'), true)

    // Cold/unique-title pass (misses titleTokens cache) vs repeated-title pass (hits titleTokens cache)
    const tUncached = performance.now()
    for (let i = 0; i < 200; i++) {
      const uniqueCanvases = baseCanvases.map((c, idx) => ({ ...c, title: `${c.title} iter${i}_${idx}` }))
      getWorkAgentsByCanvas(uniqueCanvases, 'c0', activity)
    }
    const uncached200Ms = performance.now() - tUncached

    const tCached = performance.now()
    for (let i = 0; i < 2000; i++) {
      getWorkAgentsByCanvas(baseCanvases, 'c0', activity)
    }
    const cached2000Ms = performance.now() - tCached

    const uncachedAvgMs = uncached200Ms / 200
    const cachedAvgMs = cached2000Ms / 2000
    assert.ok(cached2000Ms < 250, `Expected 2,000 cached invocations < 250ms, got ${cached2000Ms.toFixed(2)}ms`)
    assert.ok(cachedAvgMs < uncachedAvgMs, `Expected cached avg (${cachedAvgMs.toFixed(4)}ms) < uncached avg (${uncachedAvgMs.toFixed(4)}ms)`)
  })
})
