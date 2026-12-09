import type { Session, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import type { ID } from '../../shared/types.ts'
import {
  WORK_MAX_WORKERS,
  WORK_MAX_WORKERS_CAP,
  WORK_MIN_WORKERS,
  WORK_WORKER_ID_PREFIX,
  WORK_WORKER_IDLE_MS,
  type WorkWorkerInfo
} from '../../shared/work.ts'

const WORKER_BOUNDS = { x: 0, y: 0, width: 1280, height: 800 }
const IDLE_CHECK_MIN_MS = 1_000
const IDLE_CHECK_MAX_MS = 15_000

export type CompatibleSession = Session | unknown

export interface WorkWorkerWebContents {
  getURL(): string
  getTitle(): string
  isLoading(): boolean
  isDestroyed(): boolean
  loadURL(url: string): Promise<void>
  close(): void
  once(event: 'destroyed', listener: () => void): unknown
  destroy?: () => void
}

export interface WorkWorkerView<TWc extends WorkWorkerWebContents = WorkWorkerWebContents> {
  view: { setBounds(rect: { x: number; y: number; width: number; height: number }): void }
  wc: TWc
}

export interface WorkWorkerHandle<TWc extends WorkWorkerWebContents = WebContents> {
  id: string
  spaceId: ID
  profileId: ID
  view: { setBounds(rect: { x: number; y: number; width: number; height: number }): void }
  wc: TWc
  createdAt: number
  lastUsedAt: number
}

export interface WorkPoolOptions<TSession = Session, TWc extends WorkWorkerWebContents = WebContents> {
  createView: (session: TSession) => WorkWorkerView<TWc>
  maxWorkers?: number
  idleMs?: number
  now?: () => number
  onClose?: (workerId: string, wc: TWc) => void
}

/** Thrown when opening a background work worker would exceed the pool's concurrency cap. */
export class WorkPoolFullError extends Error {
  readonly maxWorkers: number
  readonly activeWorkerIds: string[]

  constructor(maxWorkers: number, activeWorkerIds: string[]) {
    super(`Work worker pool is full (${activeWorkerIds.length}/${maxWorkers} active: ${activeWorkerIds.join(', ')})`)
    this.name = 'WorkPoolFullError'
    this.maxWorkers = maxWorkers
    this.activeWorkerIds = [...activeWorkerIds]
  }
}

function clampMaxWorkers(raw?: number): number {
  const value = raw === undefined || !Number.isFinite(raw) ? WORK_MAX_WORKERS : Math.trunc(raw)
  return Math.min(WORK_MAX_WORKERS_CAP, Math.max(WORK_MIN_WORKERS, value))
}

function destroyWebContents(wc: WorkWorkerWebContents): void {
  if (wc.isDestroyed()) return
  if (typeof wc.destroy === 'function') wc.destroy()
  else wc.close()
}

/** Manages bounded, idle-evicted background WebContents workers for Work canvases. */
export class WorkPool<TSession = Session, TWc extends WorkWorkerWebContents = WebContents> {
  private readonly createView: (session: TSession) => WorkWorkerView<TWc>
  private readonly maxWorkers: number
  private readonly idleMs: number
  private readonly now: () => number
  private readonly onClose?: (workerId: string, wc: TWc) => void
  private readonly workers = new Map<string, WorkWorkerHandle<TWc>>()
  private timer?: ReturnType<typeof setInterval>

  constructor(options: WorkPoolOptions<TSession, TWc>) {
    this.createView = options.createView
    this.maxWorkers = clampMaxWorkers(options.maxWorkers)
    const rawIdle = options.idleMs
    this.idleMs = rawIdle !== undefined && Number.isFinite(rawIdle) && rawIdle >= 0 ? rawIdle : WORK_WORKER_IDLE_MS
    this.now = options.now ?? (() => Date.now())
    this.onClose = options.onClose
  }

  get size(): number {
    this.pruneDestroyed()
    return this.workers.size
  }

  get max(): number {
    return this.maxWorkers
  }

  open(spaceId: ID, profileId: ID, session: TSession): WorkWorkerHandle<TWc> {
    this.reapIdle()
    if (this.workers.size >= this.maxWorkers) {
      throw new WorkPoolFullError(this.maxWorkers, [...this.workers.keys()])
    }
    let id: string
    do {
      id = WORK_WORKER_ID_PREFIX + randomUUID().slice(0, 8)
    } while (this.workers.has(id))

    const { view, wc } = this.createView(session)
    view.setBounds({ ...WORKER_BOUNDS })
    const timestamp = this.now()
    const handle: WorkWorkerHandle<TWc> = {
      id,
      spaceId,
      profileId,
      view,
      wc,
      createdAt: timestamp,
      lastUsedAt: timestamp
    }
    this.workers.set(id, handle)
    wc.once('destroyed', () => {
      if (this.workers.get(id) !== handle) return
      this.workers.delete(id)
      if (this.workers.size === 0) this.stopTimer()
    })
    this.ensureTimer()
    return handle
  }

  get(workerId: string): WorkWorkerHandle<TWc> | undefined {
    const handle = this.workers.get(workerId)
    if (!handle) return undefined
    if (handle.wc.isDestroyed()) {
      this.workers.delete(workerId)
      if (this.workers.size === 0) this.stopTimer()
      return undefined
    }
    handle.lastUsedAt = this.now()
    return handle
  }

  touch(workerId: string): void {
    this.get(workerId)
  }

  list(spaceId?: ID): WorkWorkerInfo[] {
    this.pruneDestroyed()
    const result: WorkWorkerInfo[] = []
    for (const handle of this.workers.values()) {
      if (spaceId !== undefined && handle.spaceId !== spaceId) continue
      result.push({
        id: handle.id,
        spaceId: handle.spaceId,
        profileId: handle.profileId,
        url: handle.wc.getURL(),
        title: handle.wc.getTitle(),
        createdAt: handle.createdAt,
        lastUsedAt: handle.lastUsedAt,
        loading: handle.wc.isLoading()
      })
    }
    return result
  }

  close(workerId: string): boolean {
    const handle = this.workers.get(workerId)
    if (!handle) return false
    this.workers.delete(workerId)
    if (this.workers.size === 0) this.stopTimer()
    try {
      this.onClose?.(workerId, handle.wc)
    } finally {
      destroyWebContents(handle.wc)
    }
    return true
  }

  closeSpace(spaceId: ID): number {
    const ids = [...this.workers.values()].filter((handle) => handle.spaceId === spaceId).map((handle) => handle.id)
    let closed = 0
    for (const id of ids) {
      if (this.close(id)) closed++
    }
    return closed
  }

  closeAll(): number {
    const ids = [...this.workers.keys()]
    let closed = 0
    for (const id of ids) {
      if (this.close(id)) closed++
    }
    this.stopTimer()
    return closed
  }

  reapIdle(now?: number): string[] {
    this.pruneDestroyed()
    const current = now ?? this.now()
    const expired: string[] = []
    for (const [id, handle] of this.workers) {
      if (current - handle.lastUsedAt >= this.idleMs) {
        expired.push(id)
      }
    }
    const reaped: string[] = []
    for (const id of expired) {
      if (this.close(id)) reaped.push(id)
    }
    return reaped
  }

  private pruneDestroyed(): void {
    for (const [id, handle] of this.workers) {
      if (handle.wc.isDestroyed()) this.workers.delete(id)
    }
    if (this.workers.size === 0) this.stopTimer()
  }

  private ensureTimer(): void {
    if (this.timer || this.workers.size === 0) return
    const checkMs = Math.max(IDLE_CHECK_MIN_MS, Math.min(IDLE_CHECK_MAX_MS, Math.floor(this.idleMs / 2)))
    this.timer = setInterval(() => {
      this.reapIdle()
    }, checkMs)
    this.timer.unref?.()
  }

  private stopTimer(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = undefined
  }
}
