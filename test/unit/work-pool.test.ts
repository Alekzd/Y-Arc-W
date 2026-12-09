import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, test } from 'node:test'
import { approvalNeeded, type AgentContext } from '../../src/shared/agent.ts'
import {
  WORK_MAX_WORKERS,
  WORK_MAX_WORKERS_CAP,
  WORK_MIN_WORKERS,
  WORK_WORKER_ID_PREFIX,
  WORK_WORKER_IDLE_MS
} from '../../src/shared/work.ts'
import {
  WorkPool,
  WorkPoolFullError,
  type CompatibleSession,
  type WorkWorkerView,
  type WorkWorkerWebContents
} from '../../src/main/core/work-pool.ts'

interface FakeWc extends WorkWorkerWebContents {
  emitter: EventEmitter
  boundsHistory: { x: number; y: number; width: number; height: number }[]
  destroyCalls: number
  closeCalls: number
  emitDestroyed: () => void
  setState: (patch: { url?: string; title?: string; loading?: boolean }) => void
}

function makeFakeView(options: { withDestroy?: boolean; url?: string; title?: string; loading?: boolean } = {}): {
  view: WorkWorkerView<FakeWc>['view']
  wc: FakeWc
} {
  const emitter = new EventEmitter()
  let destroyed = false
  let url = options.url ?? 'about:blank'
  let title = options.title ?? ''
  let loading = options.loading ?? false
  const boundsHistory: { x: number; y: number; width: number; height: number }[] = []

  const wc: FakeWc = {
    emitter,
    boundsHistory,
    destroyCalls: 0,
    closeCalls: 0,
    getURL: () => url,
    getTitle: () => title,
    isLoading: () => loading,
    isDestroyed: () => destroyed,
    loadURL: async (nextUrl: string) => {
      url = nextUrl
    },
    close: () => {
      wc.closeCalls++
      if (!destroyed) {
        destroyed = true
        emitter.emit('destroyed')
      }
    },
    once: (event: 'destroyed', listener: () => void) => emitter.once(event, listener),
    emitDestroyed: () => {
      destroyed = true
      emitter.emit('destroyed')
    },
    setState: (patch) => {
      if (patch.url !== undefined) url = patch.url
      if (patch.title !== undefined) title = patch.title
      if (patch.loading !== undefined) loading = patch.loading
    }
  }

  if (options.withDestroy !== false) {
    wc.destroy = () => {
      wc.destroyCalls++
      if (!destroyed) {
        destroyed = true
        emitter.emit('destroyed')
      }
    }
  }

  const view = {
    setBounds: (rect: { x: number; y: number; width: number; height: number }) => {
      boundsHistory.push(rect)
    }
  }

  return { view, wc }
}

function baseContext(overrides: Partial<AgentContext> = {}): AgentContext {
  return {
    grants: { sites: new Set<string>(), everythingUntil: 0 },
    visited: new Set(['origin.example']),
    hasRead: true,
    now: 1_000,
    ...overrides
  }
}

describe('approvalNeeded Auto-Read + Guard Write matrix', () => {
  test('autoRead omitted or false prompts for cross-site GET after reading', () => {
    const context = baseContext()
    assert.equal(approvalNeeded({ url: 'https://target.example/page', method: 'GET', navigation: true }, context), 'go to target.example')
    assert.equal(approvalNeeded({ url: 'https://target.example/page', method: 'GET', navigation: true, autoRead: false }, context), 'go to target.example')
  })

  test('autoRead true skips only post-read cross-site GET navigation prompt', () => {
    const context = baseContext()
    assert.equal(approvalNeeded({ url: 'https://target.example/page', method: 'GET', navigation: true, autoRead: true }, context), undefined)
    assert.equal(approvalNeeded({ url: 'https://target.example/page', method: 'HEAD', navigation: true, autoRead: true }, context), undefined)
  })

  test('autoRead true still guards POST, PUT, and DELETE requests', () => {
    const context = baseContext()
    for (const method of ['POST', 'PUT', 'DELETE', 'post']) {
      assert.equal(
        approvalNeeded({ url: 'https://target.example/submit', method, navigation: true, autoRead: true }, context),
        'send data to target.example'
      )
      assert.equal(
        approvalNeeded({ url: 'https://target.example/api', method, navigation: false, autoRead: true }, context),
        'send data to target.example'
      )
    }
  })

  test('autoRead true still guards secretField inputs', () => {
    const context = baseContext()
    assert.equal(
      approvalNeeded({ url: 'https://target.example/login', method: 'GET', navigation: false, secretField: true, autoRead: true }, context),
      'type into a password or payment field on target.example'
    )
  })
})

describe('WorkPool lifecycle and concurrency', () => {
  test('enforces default maxWorkers cap of 3 and throws WorkPoolFullError on 4th open', () => {
    const closedEvents: string[] = []
    const pool = new WorkPool<CompatibleSession, FakeWc>({
      createView: () => makeFakeView(),
      onClose: (workerId) => closedEvents.push(workerId)
    })

    assert.equal(pool.max, WORK_MAX_WORKERS)
    assert.equal(pool.size, 0)

    const w1 = pool.open('space-1', 'profile-1', {})
    const w2 = pool.open('space-1', 'profile-1', {})
    const w3 = pool.open('space-2', 'profile-1', {})

    assert.equal(pool.size, 3)
    for (const w of [w1, w2, w3]) {
      assert.ok(w.id.startsWith(WORK_WORKER_ID_PREFIX))
      assert.deepEqual(w.wc.boundsHistory, [{ x: 0, y: 0, width: 1280, height: 800 }])
    }

    assert.throws(
      () => pool.open('space-1', 'profile-1', {}),
      (err: unknown) => {
        assert.ok(err instanceof WorkPoolFullError)
        assert.equal(err.maxWorkers, 3)
        assert.deepEqual(err.activeWorkerIds, [w1.id, w2.id, w3.id])
        assert.ok(err.message.includes(w1.id))
        assert.ok(err.message.includes(w2.id))
        assert.ok(err.message.includes(w3.id))
        return true
      }
    )

    assert.equal(pool.close(w2.id), true)
    assert.equal(pool.close(w2.id), false)
    assert.deepEqual(closedEvents, [w2.id])
    assert.equal(w2.wc.destroyCalls, 1)
    assert.equal(w2.wc.isDestroyed(), true)
    assert.equal(pool.size, 2)

    const w4 = pool.open('space-1', 'profile-1', {})
    assert.equal(pool.size, 3)
    assert.ok(w4.id.startsWith(WORK_WORKER_ID_PREFIX))

    assert.equal(pool.closeAll(), 3)
    assert.equal(pool.size, 0)
  })

  test('clamps maxWorkers and falls back to close() when destroy() is absent', () => {
    const lowPool = new WorkPool<CompatibleSession, FakeWc>({
      createView: () => makeFakeView({ withDestroy: false }),
      maxWorkers: 0
    })
    assert.equal(lowPool.max, WORK_MIN_WORKERS)

    const w = lowPool.open('s1', 'p1', {})
    assert.throws(() => lowPool.open('s1', 'p1', {}), WorkPoolFullError)
    assert.equal(lowPool.close(w.id), true)
    assert.equal(w.wc.closeCalls, 1)
    assert.equal(w.wc.destroyCalls, 0)
    assert.equal(w.wc.isDestroyed(), true)

    const highPool = new WorkPool<CompatibleSession, FakeWc>({
      createView: () => makeFakeView(),
      maxWorkers: 99
    })
    assert.equal(highPool.max, WORK_MAX_WORKERS_CAP)
    highPool.closeAll()
  })

  test('evicts idle workers via injected clock and refreshes lastUsedAt on get/touch', () => {
    let clock = 10_000
    const pool = new WorkPool<CompatibleSession, FakeWc>({
      createView: () => makeFakeView(),
      idleMs: WORK_WORKER_IDLE_MS,
      now: () => clock
    })

    const w1 = pool.open('space-1', 'profile-1', {})
    clock += 60_000
    const w2 = pool.open('space-1', 'profile-1', {})
    const w3 = pool.open('space-1', 'profile-1', {})

    // Touch w1 so it stays alive while w3 (not touched) and w2 expire at different times
    clock += 30_000 // clock = 100_000; w1=100_000, w2=70_000, w3=70_000
    assert.ok(pool.get(w1.id))
    clock += 40_000 // clock = 140_000; w1 age=40_000, w2 age=70_000, w3 age=70_000
    pool.touch(w2.id) // w2 lastUsedAt = 140_000

    clock += 60_000 // clock = 200_000; w1 age=100_000, w2 age=60_000, w3 age=130_000 (>= 120_000)
    const reaped = pool.reapIdle()
    assert.deepEqual(reaped, [w3.id])
    assert.equal(w3.wc.isDestroyed(), true)
    assert.equal(w1.wc.isDestroyed(), false)
    assert.equal(w2.wc.isDestroyed(), false)
    assert.equal(pool.size, 2)

    // Opening when full reaps newly expired workers first
    const w4 = pool.open('space-1', 'profile-1', {})
    assert.equal(pool.size, 3)
    clock += 120_000 // clock = 320_000; w1, w2, w4 are all >= 120_000 idle
    const w5 = pool.open('space-1', 'profile-1', {})
    assert.equal(w4.wc.isDestroyed(), true)
    assert.equal(pool.size, 1)
    assert.deepEqual(
      pool.list().map((info) => info.id),
      [w5.id]
    )

    pool.closeAll()
  })

  test('closeSpace closes only matching space workers, list filters by space, and closeAll cleans everything', () => {
    let clock = 5_000
    const closed: string[] = []
    const pool = new WorkPool<CompatibleSession, FakeWc>({
      createView: () => makeFakeView({ url: 'https://example.com', title: 'Example', loading: true }),
      now: () => clock,
      onClose: (id) => closed.push(id)
    })

    const a1 = pool.open('space-a', 'profile-1', {})
    const a2 = pool.open('space-a', 'profile-1', {})
    const b1 = pool.open('space-b', 'profile-1', {})
    b1.wc.setState({ url: 'https://b.example', title: 'Space B', loading: false })

    const listA = pool.list('space-a')
    assert.equal(listA.length, 2)
    assert.deepEqual(
      listA.map((item) => item.id).sort(),
      [a1.id, a2.id].sort()
    )

    const listB = pool.list('space-b')
    assert.equal(listB.length, 1)
    assert.deepEqual(listB[0], {
      id: b1.id,
      spaceId: 'space-b',
      profileId: 'profile-1',
      url: 'https://b.example',
      title: 'Space B',
      createdAt: 5_000,
      lastUsedAt: 5_000,
      loading: false
    })

    assert.equal(pool.closeSpace('space-a'), 2)
    assert.equal(a1.wc.isDestroyed(), true)
    assert.equal(a2.wc.isDestroyed(), true)
    assert.equal(b1.wc.isDestroyed(), false)
    assert.equal(pool.size, 1)
    assert.deepEqual(closed.sort(), [a1.id, a2.id].sort())

    assert.equal(pool.closeSpace('space-missing'), 0)
    assert.equal(pool.closeAll(), 1)
    assert.equal(b1.wc.isDestroyed(), true)
    assert.equal(pool.size, 0)
  })

  test('auto-cleans worker when webContents emits destroyed', () => {
    const pool = new WorkPool<CompatibleSession, FakeWc>({
      createView: () => makeFakeView(),
      maxWorkers: 1
    })

    const w1 = pool.open('space-1', 'profile-1', {})
    assert.equal(pool.size, 1)

    w1.wc.emitDestroyed()
    assert.equal(pool.size, 0)
    assert.equal(pool.get(w1.id), undefined)
    assert.deepEqual(pool.list(), [])

    // Freed capacity allows opening another worker immediately
    const w2 = pool.open('space-1', 'profile-1', {})
    assert.equal(pool.size, 1)
    assert.notEqual(w2.id, w1.id)
    pool.closeAll()
  })
})
