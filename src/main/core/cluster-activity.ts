import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgyActivityState, AgyInstanceActivity, CliRunInfo, ClusterActivitySnapshot } from '../../shared/cli-presets.ts'

const DEFAULT_POLL_MS = 2_000
const WATCHED_POLL_MS = 15_000
const WATCH_DEBOUNCE_MS = 100
const MAX_RUN_AGE_MS = 2 * 60 * 60 * 1000
const SYNTAX_CACHE_GRACE_MS = 10_000

const STATUS_PRIORITY: Record<AgyActivityState, number> = {
  working: 0,
  blocked: 1,
  review: 2,
  done: 3,
  idle: 4
}

const TERMINAL_RUN_STATUSES = new Set(['done', 'completed', 'cancelled', 'canceled', 'archived', 'failed'])
const ACTIVE_TASK_STATUSES = new Set<AgyActivityState>(['working', 'review', 'blocked'])

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value)
    if (Number.isFinite(ms)) return ms
  }
  return undefined
}

function normalizeAlias(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (/^(?:codex(?:$|[-_\s])|gpt[-_\s]|openai)/i.test(trimmed)) return 'codex'
  if (/^claude(?:$|[-_\s]|agent)/i.test(trimmed)) return 'claude'
  if (/^opencode(?:$|[-_\s])/i.test(trimmed)) return 'opencode'
  const directAgy = trimmed.match(/^agy[-_]?([1-9]\d*)(?:$|[-_\s])/i) ?? trimmed.match(/\bagy[-_]?([1-9]\d*)\b/i)
  if (directAgy) return `agy${directAgy[1]}`
  if (/^antigravity$/i.test(trimmed)) return 'agy1'
  const antigravitySlot = trimmed.match(/^antigravity[_-](\d+)$/i)
  if (antigravitySlot) return `agy${antigravitySlot[1]}`
  return undefined
}

export function inferAgyAlias(instanceId?: string, ownerOrAlias?: string, presetId?: string): string {
  for (const raw of [ownerOrAlias, instanceId, presetId]) {
    const alias = raw ? normalizeAlias(raw) : undefined
    if (alias) return alias
  }
  return ownerOrAlias?.trim() || instanceId?.trim() || presetId?.trim() || 'agy'
}

function aliasToInstanceId(alias: string): string | undefined {
  const match = alias.match(/^agy(\d+)$/i)
  if (!match) return undefined
  return match[1] === '1' ? 'antigravity' : `antigravity_${match[1]}`
}

function mapTaskStatus(status: unknown): AgyActivityState {
  switch (typeof status === 'string' ? status.trim().toLowerCase() : '') {
    case 'in_progress':
    case 'working':
    case 'running':
      return 'working'
    case 'review':
      return 'review'
    case 'done':
    case 'completed':
      return 'done'
    case 'blocked':
    case 'error':
    case 'failed':
      return 'blocked'
    default:
      return 'idle'
  }
}

function mapCliRunStatus(status: CliRunInfo['status']): AgyActivityState {
  switch (status) {
    case 'running':
      return 'working'
    case 'paused':
    case 'error':
      return 'blocked'
    case 'done':
      return 'done'
    default:
      return 'idle'
  }
}

export function shortenOwnedPath(rawPath: string, workspace?: string): string {
  const norm = rawPath.replaceAll('\\', '/').replace(/\/+$/, '')
  if (!norm) return rawPath
  if (workspace) {
    const normWs = workspace.replaceAll('\\', '/').replace(/\/+$/, '')
    if (normWs) {
      const prefix = `${normWs}/`
      if (norm.toLowerCase().startsWith(prefix.toLowerCase())) {
        return norm.slice(prefix.length)
      }
    }
  }
  const isAbs = norm.startsWith('/') || /^[a-zA-Z]:\//.test(norm)
  if (isAbs) {
    const parts = norm.split('/').filter(Boolean)
    if (parts.length >= 2) return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
    return parts[parts.length - 1] ?? norm
  }
  return norm
}

interface ParsedRunFile {
  runId: string
  runTitle: string
  status: string
  workspace?: string
  updatedAt: number
  instances: AgyInstanceActivity[]
}

interface ParseRunResult {
  parsed: ParsedRunFile | null
  syntaxError?: boolean
}

function parseRunFile(filePath: string, now: number, mtime: number): ParseRunResult {
  try {
    const content = readFileSync(filePath, 'utf8')
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch (err) {
      if (err instanceof SyntaxError) return { parsed: null, syntaxError: true }
      return { parsed: null }
    }
    if (!isObject(raw)) return { parsed: null }

    const runId = asString(raw.runId) ?? asString(raw.id)
    if (!runId) return { parsed: null }

    const updatedAt = parseTimestamp(raw.updatedAt) ?? parseTimestamp(raw.createdAt) ?? mtime
    if (now - updatedAt > MAX_RUN_AGE_MS) return { parsed: null }

    const runTitle = asString(raw.title) ?? runId
    const status = asString(raw.status) ?? 'active'
    if (TERMINAL_RUN_STATUSES.has(status.toLowerCase())) return { parsed: null }

    const workspace = asString(raw.workspace)
    const members = isObject(raw.members) ? raw.members : {}
    const tasks = isObject(raw.tasks) ? raw.tasks : {}

    const taskInstances: AgyInstanceActivity[] = []
    const workersWithTasks = new Set<string>()
    let hasActiveTask = false

    for (const [taskKey, taskVal] of Object.entries(tasks)) {
      if (!isObject(taskVal)) continue
      const taskId = asString(taskVal.id) ?? taskKey
      const taskTitle = asString(taskVal.title) ?? taskId
      const owner = asString(taskVal.owner)
      const member = owner && isObject(members[owner]) ? members[owner] : undefined
      const instanceId = asString(taskVal.instanceId) ?? (member ? asString(member.instanceId) : undefined)
      const workerName = owner ?? taskId
      const alias = inferAgyAlias(instanceId, workerName)
      const taskUpdatedAt = parseTimestamp(taskVal.updatedAt) ?? parseTimestamp(taskVal.createdAt) ?? updatedAt
      const ownedPathsRaw = Array.isArray(taskVal.ownedPaths) ? taskVal.ownedPaths : []
      const ownedPaths = ownedPathsRaw
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => shortenOwnedPath(p, workspace))
      const mappedStatus = mapTaskStatus(taskVal.status)
      if (ACTIVE_TASK_STATUSES.has(mappedStatus)) hasActiveTask = true

      if (owner) workersWithTasks.add(owner)

      taskInstances.push({
        alias,
        workerName,
        instanceId,
        source: 'cluster-bus',
        status: mappedStatus,
        runId,
        runTitle,
        taskId,
        taskTitle,
        channel: asString(taskVal.channel),
        ownedPaths,
        workspace,
        updatedAt: taskUpdatedAt
      })
    }

    // Reject finished/all-done runs or runs with zero live tasks so completed runs never pollute canvases.
    if (!hasActiveTask) return { parsed: null }

    const instances: AgyInstanceActivity[] = [...taskInstances]
    for (const [memberKey, memberVal] of Object.entries(members)) {
      if (!isObject(memberVal)) continue
      const workerName = asString(memberVal.name) ?? memberKey
      if (workersWithTasks.has(workerName)) continue
      const instanceId = asString(memberVal.instanceId)
      const alias = inferAgyAlias(instanceId, workerName)
      instances.push({
        alias,
        workerName,
        instanceId,
        source: 'cluster-bus',
        status: 'idle',
        runId,
        runTitle,
        ownedPaths: [],
        workspace,
        updatedAt: parseTimestamp(memberVal.updatedAt) ?? updatedAt
      })
    }

    return { parsed: { runId, runTitle, status, workspace, updatedAt, instances } }
  } catch {
    return { parsed: null }
  }
}

function isPreferredInstance(candidate: AgyInstanceActivity, current: AgyInstanceActivity): boolean {
  const candidateActiveCli = candidate.source === 'cli-runner' && candidate.status === 'working'
  const currentActiveCli = current.source === 'cli-runner' && current.status === 'working'
  if (candidateActiveCli !== currentActiveCli) return candidateActiveCli

  const pDiff = STATUS_PRIORITY[candidate.status] - STATUS_PRIORITY[current.status]
  if (pDiff !== 0) return pDiff < 0

  if (candidate.updatedAt !== current.updatedAt) return candidate.updatedAt > current.updatedAt
  if (candidate.source !== current.source) return candidate.source === 'cli-runner'
  return (candidate.taskId ?? candidate.workerName).localeCompare(current.taskId ?? current.workerName) < 0
}

function deduplicateByAlias(instances: AgyInstanceActivity[]): AgyInstanceActivity[] {
  const bestByAlias = new Map<string, AgyInstanceActivity>()
  for (const inst of instances) {
    const key = inst.alias.toLowerCase()
    const existing = bestByAlias.get(key)
    if (!existing || isPreferredInstance(inst, existing)) {
      bestByAlias.set(key, inst)
    }
  }
  return [...bestByAlias.values()]
}

function compareInstances(a: AgyInstanceActivity, b: AgyInstanceActivity): number {
  return STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status] ||
    a.alias.localeCompare(b.alias) ||
    b.updatedAt - a.updatedAt ||
    (a.taskId ?? a.workerName).localeCompare(b.taskId ?? b.workerName)
}

function snapshotSignature(snap: ClusterActivitySnapshot): string {
  return JSON.stringify({
    activeRunId: snap.activeRunId,
    activeRunTitle: snap.activeRunTitle,
    instances: snap.instances,
    workInstances: snap.workInstances
  })
}

export class ClusterActivityReader {
  private readonly busRunsDir: string
  private readonly getCliRuns?: () => CliRunInfo[]
  private pollTimer: ReturnType<typeof setInterval> | undefined
  private debounceTimer: ReturnType<typeof setTimeout> | undefined
  private watcher: FSWatcher | undefined
  private lastSignature: string | undefined
  private readonly cachedRuns = new Map<string, { parsed: ParsedRunFile | null; mtimeMs: number; size: number; cachedAt: number }>()

  constructor(
    busRunsDir = process.env.YARC_CLUSTER_BUS_DIR?.trim() ||
      (process.env.YARC_TEST === '1' ? '' : join(homedir(), '.t3', 'cluster-bus', 'runs')),
    getCliRuns?: () => CliRunInfo[]
  ) {
    this.busRunsDir = busRunsDir
    this.getCliRuns = getCliRuns
  }

  snapshot(): ClusterActivitySnapshot {
    const now = Date.now()
    const runs: ParsedRunFile[] = []

    try {
      if (this.busRunsDir && existsSync(this.busRunsDir)) {
        const entries = readdirSync(this.busRunsDir, { withFileTypes: true })
        const seenFiles = new Set<string>()
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith('.json')) continue
          seenFiles.add(entry.name)
          const filePath = join(this.busRunsDir, entry.name)
          let st: { mtimeMs: number; size: number }
          try {
            st = statSync(filePath)
          } catch {
            this.cachedRuns.delete(entry.name)
            continue
          }
          const cached = this.cachedRuns.get(entry.name)
          if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
            if (cached.parsed && now - cached.parsed.updatedAt <= MAX_RUN_AGE_MS) {
              runs.push(cached.parsed)
            }
            continue
          }
          const result = parseRunFile(filePath, now, st.mtimeMs)
          if (result.parsed) {
            this.cachedRuns.set(entry.name, { parsed: result.parsed, mtimeMs: st.mtimeMs, size: st.size, cachedAt: now })
            runs.push(result.parsed)
          } else if (result.syntaxError) {
            if (cached?.parsed && now - cached.cachedAt <= SYNTAX_CACHE_GRACE_MS && now - cached.parsed.updatedAt <= MAX_RUN_AGE_MS) {
              runs.push(cached.parsed)
            } else {
              this.cachedRuns.delete(entry.name)
            }
          } else {
            this.cachedRuns.set(entry.name, { parsed: null, mtimeMs: st.mtimeMs, size: st.size, cachedAt: now })
          }
        }
        for (const cachedFile of this.cachedRuns.keys()) {
          if (!seenFiles.has(cachedFile)) this.cachedRuns.delete(cachedFile)
        }
      } else {
        this.cachedRuns.clear()
      }
    } catch {
      // Safe read-only fallback when cluster-bus directory cannot be read
    }

    runs.sort((a, b) => b.updatedAt - a.updatedAt)

    const rawInstances: AgyInstanceActivity[] = []
    for (const run of runs) {
      rawInstances.push(...run.instances)
    }

    let cliRuns: CliRunInfo[] = []
    try {
      cliRuns = this.getCliRuns ? this.getCliRuns() : []
    } catch {
      cliRuns = []
    }

    for (const cli of cliRuns) {
      const alias = inferAgyAlias(undefined, cli.instanceAlias, cli.presetId)
      rawInstances.push({
        alias,
        workerName: cli.presetLabel || alias,
        instanceId: aliasToInstanceId(alias),
        source: 'cli-runner',
        status: mapCliRunStatus(cli.status),
        runId: cli.runId,
        runTitle: cli.presetLabel,
        taskId: cli.nodeId,
        taskTitle: cli.presetLabel,
        ownedPaths: [],
        canvasId: cli.canvasId,
        nodeId: cli.nodeId,
        updatedAt: cli.endedAt ?? cli.startedAt
      })
    }

    const instances = deduplicateByAlias(rawInstances).sort(compareInstances)
    const workInstances = rawInstances.filter((instance) => ACTIVE_TASK_STATUSES.has(instance.status)).sort(compareInstances)

    const primaryBusRun =
      runs.find((r) => r.instances.some((i) => ACTIVE_TASK_STATUSES.has(i.status))) ??
      runs.find((r) => r.status === 'active') ??
      runs[0]

    const activeCli = cliRuns.find((c) => c.status === 'running') ?? cliRuns[0]

    return {
      updatedAt: now,
      activeRunId: primaryBusRun?.runId ?? activeCli?.runId,
      activeRunTitle: primaryBusRun?.runTitle ?? activeCli?.presetLabel,
      instances,
      workInstances
    }
  }

  private attachWatcher(check: () => void): void {
    if (!this.busRunsDir || this.watcher || !existsSync(this.busRunsDir)) return
    try {
      const watcher = watch(this.busRunsDir, () => {
        if (this.debounceTimer) clearTimeout(this.debounceTimer)
        this.debounceTimer = setTimeout(check, WATCH_DEBOUNCE_MS)
        this.debounceTimer.unref?.()
      })
      watcher.on('error', () => {
        if (this.watcher === watcher) this.watcher = undefined
        try {
          watcher.close()
        } catch {}
      })
      this.watcher = watcher
    } catch {
      this.watcher = undefined
    }
  }

  start(onChange: (snap: ClusterActivitySnapshot) => void, intervalMs?: number): void {
    this.stop()
    const check = (): void => {
      const snap = this.snapshot()
      const sig = snapshotSignature(snap)
      if (sig === this.lastSignature) return
      this.lastSignature = sig
      onChange(snap)
    }

    check()
    this.attachWatcher(check)

    const schedulePoll = (ms: number): void => {
      if (this.pollTimer) clearInterval(this.pollTimer)
      this.pollTimer = setInterval(() => {
        const hadWatcher = Boolean(this.watcher)
        if (this.busRunsDir && !this.watcher && existsSync(this.busRunsDir)) {
          this.attachWatcher(check)
          if (!hadWatcher && this.watcher && intervalMs === undefined) {
            schedulePoll(WATCHED_POLL_MS)
          }
        }
        check()
      }, ms)
      this.pollTimer.unref?.()
    }

    const period = intervalMs !== undefined
      ? Math.max(25, intervalMs)
      : (this.watcher ? WATCHED_POLL_MS : DEFAULT_POLL_MS)
    schedulePoll(period)
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = undefined
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {}
      this.watcher = undefined
    }
    this.lastSignature = undefined
    this.cachedRuns.clear()
  }
}
