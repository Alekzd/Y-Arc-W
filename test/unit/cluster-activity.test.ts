import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ClusterActivityReader, inferAgyAlias, shortenOwnedPath } from '../../src/main/core/cluster-activity.ts'
import type { CliRunInfo, ClusterActivitySnapshot } from '../../src/shared/cli-presets.ts'

describe('ClusterActivityReader', () => {
  test('infers AGY aliases and shortens ownedPaths cleanly', () => {
    assert.equal(inferAgyAlias('antigravity', 'agy1'), 'agy1')
    assert.equal(inferAgyAlias('antigravity_3', 'builder-steps'), 'agy3')
    assert.equal(inferAgyAlias(undefined, 'agy2-w1-work-ipc'), 'agy2')
    assert.equal(inferAgyAlias(undefined, undefined, 'agy-4'), 'agy4')

    assert.equal(
      shortenOwnedPath('C:\\workspace\\yarc-work\\src\\main\\core\\cli-runner.ts', 'C:\\workspace\\yarc-work'),
      'src/main/core/cli-runner.ts'
    )
    assert.equal(shortenOwnedPath('C:\\other\\dir\\file.ts'), 'dir/file.ts')
  })

  test('handles missing directory and malformed JSON without crashing', () => {
    const missingDir = join(tmpdir(), `missing-cluster-bus-${Date.now()}`)
    const readerMissing = new ClusterActivityReader(missingDir)
    const emptySnap = readerMissing.snapshot()
    assert.deepEqual(emptySnap.instances, [])
    assert.equal(emptySnap.activeRunId, undefined)

    const dir = mkdtempSync(join(tmpdir(), 'yarc-cluster-bad-'))
    try {
      writeFileSync(join(dir, 'corrupt.json'), '{not valid json', 'utf8')
      writeFileSync(join(dir, 'array.json'), '[1, 2, 3]', 'utf8')
      writeFileSync(join(dir, 'readme.txt'), 'ignored', 'utf8')

      const reader = new ClusterActivityReader(dir)
      const snap = reader.snapshot()
      assert.deepEqual(snap.instances, [])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('parses cluster-bus runs, filters >2h stale runs, and merges live CliRunner runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-cluster-merge-'))
    try {
      const nowIso = new Date().toISOString()
      const staleIso = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()

      writeFileSync(
        join(dir, 'active-run.json'),
        JSON.stringify({
          runId: 'run-live',
          title: 'Live Teamwork',
          status: 'active',
          workspace: 'C:\\repo\\yarc-work',
          updatedAt: nowIso,
          members: {
            'agy3-w1': { name: 'agy3-w1', instanceId: 'antigravity_3', updatedAt: nowIso },
            'agy4-idle': { name: 'agy4-idle', instanceId: 'antigravity_4', updatedAt: nowIso }
          },
          tasks: {
            T1: {
              id: 'T1',
              title: 'Build Core',
              owner: 'agy3-w1',
              instanceId: 'antigravity_3',
              status: 'in_progress',
              channel: 'build',
              ownedPaths: ['C:\\repo\\yarc-work\\src\\main\\core\\cli-runner.ts'],
              updatedAt: nowIso
            },
            T2: {
              id: 'T2',
              title: 'Verify IPC',
              owner: 'agy2-ipc',
              instanceId: 'antigravity_2',
              status: 'review',
              channel: 'qa',
              ownedPaths: ['C:\\repo\\yarc-work\\src\\shared\\ipc.ts'],
              updatedAt: nowIso
            }
          }
        }),
        'utf8'
      )

      writeFileSync(
        join(dir, 'stale-run.json'),
        JSON.stringify({
          runId: 'run-old',
          title: 'Old Run',
          status: 'active',
          updatedAt: staleIso,
          tasks: {
            OLD: { id: 'OLD', title: 'Old Task', owner: 'agy5', instanceId: 'antigravity_5', status: 'in_progress', updatedAt: staleIso }
          }
        }),
        'utf8'
      )

      const cliRuns: CliRunInfo[] = [
        {
          runId: 'cli-1',
          canvasId: 'canvas-99',
          profileId: 'prof-1',
          nodeId: 'obj-1',
          presetId: 'agy-1',
          presetLabel: 'Antigravity CLI (agy1)',
          instanceAlias: 'agy1',
          status: 'running',
          startedAt: Date.now()
        }
      ]

      const reader = new ClusterActivityReader(dir, () => cliRuns)
      const snap = reader.snapshot()

      assert.equal(snap.activeRunId, 'run-live')
      assert.equal(snap.activeRunTitle, 'Live Teamwork')
      assert.equal(snap.instances.length, 4)

      const cliInst = snap.instances.find((i) => i.source === 'cli-runner')
      assert.ok(cliInst)
      assert.equal(cliInst.alias, 'agy1')
      assert.equal(cliInst.status, 'working')
      assert.equal(cliInst.canvasId, 'canvas-99')
      assert.equal(cliInst.nodeId, 'obj-1')

      const agy3 = snap.instances.find((i) => i.alias === 'agy3')
      assert.ok(agy3)
      assert.equal(agy3.status, 'working')
      assert.deepEqual(agy3.ownedPaths, ['src/main/core/cli-runner.ts'])
      assert.equal(agy3.channel, 'build')

      const agy2 = snap.instances.find((i) => i.alias === 'agy2')
      assert.ok(agy2)
      assert.equal(agy2.status, 'review')

      const agy4 = snap.instances.find((i) => i.alias === 'agy4')
      assert.ok(agy4)
      assert.equal(agy4.status, 'idle')

      assert.equal(snap.instances.some((i) => i.runId === 'run-old'), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('start() deduplicates identical snapshots and emits on real change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-cluster-poll-'))
    let currentCliRuns: CliRunInfo[] = []
    const reader = new ClusterActivityReader(dir, () => currentCliRuns)
    const emissions: ClusterActivitySnapshot[] = []
    try {
      reader.start((snap) => emissions.push(snap), 40)
      assert.equal(emissions.length, 1)

      // Wait across multiple poll ticks with no changes -> must remain 1 emission
      await new Promise((r) => setTimeout(r, 150))
      assert.equal(emissions.length, 1)

      // Introduce a CLI run change -> must emit once more
      currentCliRuns = [
        {
          runId: 'cli-2',
          canvasId: 'c2',
          profileId: 'p1',
          nodeId: 'n2',
          presetId: 'agy-2',
          presetLabel: 'Antigravity CLI (agy2)',
          instanceAlias: 'agy2',
          status: 'running',
          startedAt: Date.now()
        }
      ]
      await new Promise((r) => setTimeout(r, 120))
      assert.equal(emissions.length, 2)
      assert.equal(emissions[1].instances[0].alias, 'agy2')

      // Still unchanged across more ticks -> remains 2
      await new Promise((r) => setTimeout(r, 120))
      assert.equal(emissions.length, 2)
    } finally {
      reader.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('filters out finished/all-done runs and taskless idle members, deduplicates aliases, and tags workspace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-cluster-filter-'))
    try {
      const nowIso = new Date().toISOString()

      // Completed run (status: done) -> must be ignored
      writeFileSync(
        join(dir, 'done-run.json'),
        JSON.stringify({
          runId: 'run-done',
          title: 'Restore T3 Code Usage Without Errors',
          status: 'done',
          updatedAt: nowIso,
          members: { commander: { name: 'commander', instanceId: 'antigravity', updatedAt: nowIso } },
          tasks: {
            D1: { id: 'D1', title: 'Done Task', owner: 'agy2', instanceId: 'antigravity_2', status: 'done', updatedAt: nowIso }
          }
        }),
        'utf8'
      )

      // Active status header, but ALL tasks are done -> must be ignored
      writeFileSync(
        join(dir, 'all-tasks-done.json'),
        JSON.stringify({
          runId: 'run-all-done',
          title: 'All Tasks Done',
          status: 'active',
          updatedAt: nowIso,
          members: { agy1: { name: 'commander', instanceId: 'antigravity', updatedAt: nowIso } },
          tasks: {
            T1: { id: 'T1', title: 'Finished', owner: 'agy3', instanceId: 'antigravity_3', status: 'done', updatedAt: nowIso }
          }
        }),
        'utf8'
      )

      // Active status header, zero tasks (taskless idle commander) -> must be ignored
      writeFileSync(
        join(dir, 'taskless-run.json'),
        JSON.stringify({
          runId: 'run-empty',
          title: 'Idle Commander Only',
          status: 'active',
          updatedAt: nowIso,
          members: { commander: { name: 'commander', instanceId: 'antigravity', updatedAt: nowIso } },
          tasks: {}
        }),
        'utf8'
      )

      // Genuinely active run with duplicate alias tasks + workspace
      writeFileSync(
        join(dir, 'live-run.json'),
        JSON.stringify({
          runId: 'run-active',
          title: 'Active Fix Wave',
          status: 'active',
          workspace: 'C:\\repo\\yarc-work',
          updatedAt: nowIso,
          tasks: {
            A1: { id: 'A1', title: 'Done step', owner: 'agy2', instanceId: 'antigravity_2', status: 'done', updatedAt: nowIso },
            A2: { id: 'A2', title: 'Working step', owner: 'agy2', instanceId: 'antigravity_2', status: 'in_progress', updatedAt: nowIso },
            A3: { id: 'A3', title: 'Blocked step', owner: 'agy3', instanceId: 'antigravity_3', status: 'blocked', updatedAt: nowIso }
          }
        }),
        'utf8'
      )

      const cliRuns: CliRunInfo[] = [
        {
          runId: 'cli-agy3',
          canvasId: 'canvas-3',
          profileId: 'prof-1',
          nodeId: 'obj-3',
          presetId: 'agy-3',
          presetLabel: 'Antigravity CLI (agy3)',
          instanceAlias: 'agy3',
          status: 'running',
          startedAt: Date.now()
        }
      ]

      const reader = new ClusterActivityReader(dir, () => cliRuns)
      const snap = reader.snapshot()

      assert.equal(snap.activeRunId, 'run-active')
      assert.equal(snap.instances.some((i) => i.runId === 'run-done'), false)
      assert.equal(snap.instances.some((i) => i.runId === 'run-all-done'), false)
      assert.equal(snap.instances.some((i) => i.runId === 'run-empty'), false)

      // agy2 deduplicated to working task, agy3 prefers active cli-runner
      assert.equal(snap.instances.length, 2)
      const agy2 = snap.instances.find((i) => i.alias === 'agy2')
      assert.ok(agy2)
      assert.equal(agy2.status, 'working')
      assert.equal(agy2.taskId, 'A2')
      assert.equal(agy2.workspace, 'C:\\repo\\yarc-work')

      const agy3 = snap.instances.find((i) => i.alias === 'agy3')
      assert.ok(agy3)
      assert.equal(agy3.source, 'cli-runner')
      assert.equal(agy3.status, 'working')
      assert.equal(agy3.canvasId, 'canvas-3')

      // Mid-write SyntaxError falls back briefly to cached valid run
      writeFileSync(join(dir, 'live-run.json'), '{"runId": "partial', 'utf8')
      const midWriteSnap = reader.snapshot()
      assert.equal(midWriteSnap.activeRunId, 'run-active')
      assert.equal(midWriteSnap.instances.length, 2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
