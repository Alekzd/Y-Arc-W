import { randomUUID } from 'node:crypto'
import { untrusted } from '../../shared/agent.ts'
import type { ApiRunRequest } from '../../shared/api-providers.ts'
import {
  CLI_MAX_LOG_LINES,
  CLI_MAX_PROMPT_CHARS,
  sanitizeCliLogLine,
  type CliPreset,
  type CliRunInfo,
  type CliRunRequest
} from '../../shared/cli-presets.ts'
import type { T3Catalog, T3RunRequest, WorkCanvasT3Binding, WorkCanvasT3BindingPatch } from '../../shared/t3-bridge.ts'
import type { ID } from '../../shared/types.ts'
import {
  WORK_MAX_TITLE_CHARS,
  findNonOverlappingPosition,
  truncateUtf16Safe,
  validateWorkEdgeInput,
  validateWorkNodeInput,
  validateWorkNodePosition,
  type WorkCanvasMessage,
  type WorkCanvasMeta,
  type WorkCanvasSnapshot,
  type WorkDraftData,
  type WorkEdge,
  type WorkMessageStatus,
  type WorkNode,
  type WorkNodePosition,
  type WorkObjectiveData,
  type WorkRunStatus
} from '../../shared/work.ts'
import type { ApiRunner, ApiRunnerOutput } from '../core/api-runner.ts'
import type { CliStartInput } from '../core/cli-runner.ts'
import { logError } from '../core/log.ts'
import type { T3Bridge, T3ThreadMessage } from '../core/t3-bridge.ts'
import { WorkDb } from '../core/work-db.ts'

export { WorkRevisionConflictError } from '../core/work-db.ts'

const LOG_FLUSH_INTERVAL_MS = 150
const MAX_OBJECTIVE_NODE_PROMPT_CHARS = 2_000
const MAX_DRAFT_NODE_CHARS = 12_000
const T3_THREAD_IDENTITY = ['projectId', 'providerInstanceId', 'model'] as const

function t3IdentityChanged(binding: WorkCanvasT3Binding | null, patch: WorkCanvasT3BindingPatch): boolean {
  return T3_THREAD_IDENTITY.some((key) => patch[key] !== undefined && (patch[key] ?? undefined) !== binding?.[key])
}

function validateT3Options(options: unknown): void {
  if (
    typeof options !== 'object' || options === null || Array.isArray(options) ||
    Object.values(options).some((value) => typeof value !== 'string')
  ) {
    throw new Error('options must be a record of strings')
  }
}

export interface AttachedTabContext {
  id: ID
  title: string
  url: string
}

export interface WorkCliHost {
  startRun(input: CliStartInput): CliRunInfo
  stopRun(canvasIdOrRunId: string): boolean
  activeRunForCanvas(canvasId: ID): CliRunInfo | undefined
  getRun?(canvasId: ID): CliRunInfo | null
  clearCanvas?(canvasId: ID): void
  listActiveRuns(): CliRunInfo[]
  getPreset?(presetId: string): CliPreset | undefined
  getMcpAuth(enableIfOff?: boolean): Promise<{ mcpUrl: string; mcpToken: string }>
  resolveAttachedTabs(spaceId: ID, tabIds: ID[]): AttachedTabContext[]
  closeSpaceWorkers(spaceId: ID): void
  getCwd?(): string | undefined
}

interface TrackedCliRun {
  profileId: ID
  canvasId: ID
  spaceId: ID
  nodeId: ID
  run: CliRunInfo
  prompt: string
  logs: string[]
  messageLines: string[]
  hasApiOutput: boolean
  t3AssistantSynced: boolean
  preRunSyncedIds?: Set<string>
  flushTimer?: ReturnType<typeof setTimeout>
  dirty: boolean
  t3Binding?: WorkCanvasT3Binding
}

interface StartingRun {
  profileId: ID
  nodeId?: ID
  cancelled: boolean
  t3Binding?: WorkCanvasT3Binding
}

export class WorkService {
  private readonly dirForProfile: (profileId: ID) => string | undefined
  private readonly onChanged?: (profileId: ID, canvasId: ID) => void
  private readonly t3Bridge?: T3Bridge
  private apiRunner: ApiRunner | undefined
  private readonly dbs = new Map<ID, WorkDb>()
  private readonly cliRuns = new Map<ID, TrackedCliRun>()
  private readonly startingCanvases = new Map<ID, StartingRun>()
  private readonly runSpaces = new Map<string, ID>()
  private cliHost: WorkCliHost | undefined

  constructor(
    dirForProfile: (profileId: ID) => string | undefined,
    onChanged?: (profileId: ID, canvasId: ID) => void,
    t3Bridge?: T3Bridge,
    apiRunner?: ApiRunner
  ) {
    this.dirForProfile = dirForProfile
    this.onChanged = onChanged
    this.t3Bridge = t3Bridge
    this.apiRunner = apiRunner
    this.t3Bridge?.setMessageSyncHook((canvasId, threadId, messages) => {
      this.onT3MessagesSynced(canvasId, threadId, messages)
    })
  }

  setCliHost(host: WorkCliHost): void {
    this.cliHost = host
  }

  setApiRunner(runner: ApiRunner): void {
    this.apiRunner = runner
  }

  activeRunForCanvas(canvasId: ID): CliRunInfo | undefined {
    const t3Run = this.t3Bridge?.getRun(canvasId)
    if (t3Run?.status === 'running') return t3Run
    const apiRun = this.apiRunner?.activeRunForCanvas(canvasId)
    if (apiRun?.status === 'running') return apiRun
    return this.cliHost?.activeRunForCanvas(canvasId)
  }

  getRunStatus(canvasId: ID): CliRunInfo | null {
    const active = this.activeRunForCanvas(canvasId)
    if (active) return active
    const candidates = [
      this.t3Bridge?.getRun(canvasId),
      this.apiRunner?.getRun(canvasId),
      this.cliHost?.getRun?.(canvasId)
    ].filter((run): run is CliRunInfo => Boolean(run))
    if (candidates.length === 0) return null
    candidates.sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
    return candidates[0]
  }

  listRunningCanvasIds(): ID[] {
    return this.runningCanvasIds()
  }

  runningCanvasIds(): ID[] {
    const cliIds = this.cliHost?.listActiveRuns().filter((run) => run.status === 'running').map((run) => run.canvasId) ?? []
    const apiIds = this.apiRunner?.runningCanvasIds() ?? []
    return [...new Set([...cliIds, ...apiIds, ...(this.t3Bridge?.runningCanvasIds() ?? [])])]
  }

  getT3Catalog(): T3Catalog {
    return this.t3Bridge?.getCatalog() ?? { available: false, providers: [], favorites: [], projects: [] }
  }

  getT3Binding(profileId: ID, canvasId: ID): WorkCanvasT3Binding | null {
    return this.db(profileId).getT3Binding(canvasId)
  }

  setT3Binding(profileId: ID, canvasId: ID, patch: WorkCanvasT3BindingPatch): WorkCanvasT3Binding | null {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid T3 binding patch')
    for (const key of [...T3_THREAD_IDENTITY, 'threadId'] as const) {
      const value = patch[key]
      if (value != null && (typeof value !== 'string' || !value.trim())) throw new Error(`${key} must be a non-empty string`)
    }
    if (patch.options != null) validateT3Options(patch.options)
    const db = this.db(profileId)
    if (patch.threadId === undefined && t3IdentityChanged(db.getT3Binding(canvasId), patch)) {
      patch = { ...patch, threadId: null }
    }
    const binding = db.setT3Binding(canvasId, patch)
    if (binding) this.onChanged?.(profileId, canvasId)
    return binding
  }

  private prepareRun(profileId: ID, canvasId: ID): StartingRun {
    if (
      this.startingCanvases.has(canvasId) ||
      this.cliHost?.activeRunForCanvas(canvasId) ||
      this.apiRunner?.activeRunForCanvas(canvasId) ||
      this.t3Bridge?.isRunning(canvasId)
    ) {
      throw new Error('A CLI run is already active for this canvas')
    }
    const start: StartingRun = { profileId, cancelled: false }
    this.startingCanvases.set(canvasId, start)
    return start
  }

  private upsertObjective(
    profileId: ID,
    snapshot: WorkCanvasSnapshot,
    requestedId: ID | undefined,
    presetId: string,
    prompt: string
  ): WorkNode {
    const requestedNodeId = typeof requestedId === 'string' ? requestedId.trim() : ''
    const existingObjective = snapshot.nodes.find(
      (node) => node.kind === 'objective' && (!requestedNodeId || node.id === requestedNodeId)
    )
    const firstLine = prompt.split(/\r?\n/)[0]?.trim() ?? ''
    const title =
      existingObjective?.title ||
      (firstLine ? truncateUtf16Safe(firstLine, Math.min(72, WORK_MAX_TITLE_CHARS)) : 'Objective')
    const data: WorkObjectiveData = {
      kind: 'objective',
      prompt: truncateUtf16Safe(prompt, MAX_OBJECTIVE_NODE_PROMPT_CHARS),
      presetId,
      status: 'running',
      logs: []
    }
    return this.upsertNode(profileId, snapshot.canvas.id, {
      id: existingObjective?.id,
      kind: 'objective',
      title,
      preferredPosition: existingObjective ? undefined : findNonOverlappingPosition(snapshot.nodes, 'objective', data),
      data
    })
  }

  private attachedTabBlock(spaceId: ID, attachedTabIds: ID[] | undefined): string {
    const tabIds = Array.isArray(attachedTabIds)
      ? attachedTabIds.filter((id): id is ID => typeof id === 'string' && id.trim().length > 0)
      : []
    if (!tabIds.length) return ''
    const tabs = this.cliHost?.resolveAttachedTabs(spaceId, tabIds) ?? []
    if (!tabs.length) return ''
    const context = truncateUtf16Safe(
      tabs.map((tab, index) => `${index + 1}. Title: ${tab.title}\n   URL: ${tab.url}\n   Tab ID: ${tab.id}`).join('\n'),
      4000
    )
    return `Attached Browser Tabs (reference context):\n${untrusted(context, randomUUID())}`
  }

  private trackRun(
    run: CliRunInfo,
    spaceId: ID,
    opts: { prompt: string; t3Binding?: WorkCanvasT3Binding; preRunSyncedIds?: Set<string> }
  ): void {
    const { canvasId, profileId, nodeId } = run
    const tracked: TrackedCliRun = {
      profileId,
      canvasId,
      spaceId,
      nodeId,
      run,
      prompt: opts.prompt,
      logs: [],
      messageLines: [],
      hasApiOutput: false,
      t3AssistantSynced: false,
      preRunSyncedIds: opts.preRunSyncedIds,
      dirty: false,
      t3Binding: opts.t3Binding
    }
    this.cliRuns.set(canvasId, tracked)
    this.runSpaces.set(run.runId, spaceId)
    const now = run.startedAt || Date.now()
    const db = this.db(profileId)
    if (db.getCanvasMeta(canvasId)) {
      db.upsertMessage({
        id: `${run.runId}:user`,
        canvasId,
        nodeId,
        runId: run.runId,
        role: 'user',
        text: opts.prompt,
        presetLabel: run.presetLabel,
        instanceAlias: run.instanceAlias,
        status: 'done',
        threadId: opts.t3Binding?.threadId,
        createdAt: now,
        updatedAt: now
      })
      db.upsertMessage({
        id: `${run.runId}:assistant`,
        canvasId,
        nodeId,
        runId: run.runId,
        role: 'assistant',
        text: '',
        presetLabel: run.presetLabel,
        instanceAlias: run.instanceAlias,
        status: 'streaming',
        threadId: opts.t3Binding?.threadId,
        createdAt: now + 1,
        updatedAt: now + 1
      })
    }
    if (run.status === 'running') this.onChanged?.(profileId, canvasId)
    else this.onCliStatus(run)
  }

  async runCli(profileId: ID, canvasId: ID, rawReq: CliRunRequest): Promise<CliRunInfo> {
    if (!this.cliHost) {
      throw new Error('CLI runner is not configured')
    }
    if (!rawReq || typeof rawReq !== 'object') {
      throw new Error('Invalid CLI run request')
    }
    const presetId = typeof rawReq.presetId === 'string' ? rawReq.presetId.trim() : ''
    const prompt = typeof rawReq.prompt === 'string' ? rawReq.prompt.trim() : ''
    if (!presetId) throw new Error('presetId is required')
    if (!prompt) throw new Error('prompt is required')

    const snapshot = this.getCanvas(profileId, canvasId)
    if (!snapshot) {
      throw new Error(`Work Canvas not found: ${canvasId}`)
    }
    const start = this.prepareRun(profileId, canvasId)
    let objectiveNodeId: ID | undefined
    try {
      const objectiveNode = this.upsertObjective(profileId, snapshot, rawReq.nodeId, presetId, prompt)
      objectiveNodeId = objectiveNode.id
      start.nodeId = objectiveNodeId

      const attachedBlock = this.attachedTabBlock(snapshot.canvas.spaceId, rawReq.attachedTabIds)
      const header = `Work Canvas ID: ${canvasId}\n\nObjective Node ID: ${objectiveNode.id}\n\nUser Prompt:\n`
      const reserved = header.length + (attachedBlock ? attachedBlock.length + 2 : 0)
      const safePrompt = truncateUtf16Safe(prompt, Math.max(0, CLI_MAX_PROMPT_CHARS - reserved))
      const cliPrompt = attachedBlock ? `${header}${safePrompt}\n\n${attachedBlock}` : `${header}${safePrompt}`

      const preset = this.cliHost.getPreset?.(presetId)
      if (this.cliHost.getPreset) {
        if (!preset) throw new Error(`Unknown CLI preset: ${presetId}`)
        if (!preset.enabled) throw new Error(`CLI preset "${preset.label}" is disabled`)
      }
      const needsMcp = preset ? preset.mcpInjection !== 'none' : true
      const { mcpUrl, mcpToken } = needsMcp
        ? await this.cliHost.getMcpAuth(true)
        : { mcpUrl: '', mcpToken: '' }
      if (start.cancelled) throw new Error('CLI run cancelled before launch')
      const run = this.cliHost.startRun({
        canvasId,
        profileId,
        nodeId: objectiveNode.id,
        presetId,
        prompt: cliPrompt,
        mcpUrl,
        mcpToken,
        cwd: this.cliHost.getCwd?.()
      })
      this.trackRun(run, snapshot.canvas.spaceId, { prompt })
      return run
    } catch (err) {
      if (objectiveNodeId && !start.cancelled) {
        const msg = sanitizeCliLogLine(`[error] ${err instanceof Error ? err.message : String(err)}`)
        this.updateObjectiveRunState(profileId, canvasId, objectiveNodeId, 'error', msg ? [msg] : undefined)
      }
      throw err
    } finally {
      this.startingCanvases.delete(canvasId)
    }
  }

  async runT3(profileId: ID, canvasId: ID, req: T3RunRequest): Promise<CliRunInfo> {
    if (!this.t3Bridge) throw new Error('T3 Code is not configured')
    if (!req || typeof req !== 'object') throw new Error('Invalid T3 run request')
    const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : ''
    const providerInstanceId = typeof req.providerInstanceId === 'string' ? req.providerInstanceId.trim() : ''
    const model = typeof req.model === 'string' ? req.model.trim() : ''
    if (!prompt) throw new Error('prompt is required')
    if (!providerInstanceId) throw new Error('providerInstanceId is required')
    if (!model) throw new Error('model is required')
    if (req.projectId !== undefined && (typeof req.projectId !== 'string' || !req.projectId.trim())) {
      throw new Error('projectId must be a non-empty string')
    }
    if (req.options !== undefined) validateT3Options(req.options)
    if (req.newThread !== undefined && typeof req.newThread !== 'boolean') throw new Error('newThread must be a boolean')

    const snapshot = this.getCanvas(profileId, canvasId)
    if (!snapshot) throw new Error(`Work Canvas not found: ${canvasId}`)
    const start = this.prepareRun(profileId, canvasId)
    let nodeId: ID | undefined
    try {
      const { spaceId, title } = snapshot.canvas
      nodeId = this.upsertObjective(profileId, snapshot, req.nodeId, `t3:${providerInstanceId}:${model}`, prompt).id
      start.nodeId = nodeId
      const mcp = await this.cliHost?.getMcpAuth(false).catch(() => undefined)
      if (start.cancelled) throw new Error('T3 run cancelled before launch')

      const nodeList = truncateUtf16Safe(
        snapshot.nodes.slice(0, 16).map((node) => `${node.id} | ${node.kind} | ${node.title.replace(/[\r\n]/g, ' ')}`).join('\n'),
        4000
      )
      const mcpContext = mcp
        ? `YARC Work MCP endpoint: ${mcp.mcpUrl}\nUse work_read_canvas, work_upsert_node, work_connect_nodes, and work_auto_layout to work on this canvas.`
        : 'YARC Work MCP is currently off. Canvas tools are unavailable for this run.'
      const header = [
        `Work Canvas ID: ${canvasId}\nWork Canvas Title: ${title}\nSpace ID: ${spaceId}\nObjective Node ID: ${nodeId}`,
        `Existing nodes (id | kind | title):\n${nodeList ? untrusted(nodeList, randomUUID()) : '(none)'}`,
        mcpContext,
        this.attachedTabBlock(spaceId, req.attachedTabIds),
        'User request:\n'
      ].filter(Boolean).join('\n\n')
      const fullPrompt = header + truncateUtf16Safe(prompt, Math.max(0, CLI_MAX_PROMPT_CHARS - header.length))

      const binding = this.getT3Binding(profileId, canvasId)
      const projectId = req.projectId?.trim() ?? binding?.projectId ?? this.t3Bridge.getCatalog().defaultProjectId
      const identity = { projectId, providerInstanceId, model }
      const freshThread = req.newThread || t3IdentityChanged(binding, identity)
      const sameModel = binding?.providerInstanceId === providerInstanceId && binding.model === model
      const options = req.options ?? (sameModel ? binding.options : undefined)
      start.t3Binding = this.setT3Binding(profileId, canvasId, {
        ...identity,
        options: options ?? null,
        threadId: freshThread ? null : undefined
      }) ?? undefined

      const existingThreadId = start.t3Binding?.threadId
      const preRunSyncedIds = existingThreadId
        ? new Set(this.db(profileId).listMessages(canvasId).filter((m) => m.threadId === existingThreadId).map((m) => m.id))
        : undefined

      const run = this.t3Bridge.startRun({
        canvasId, profileId, nodeId, canvasTitle: title, prompt: fullPrompt,
        ...identity, options, threadId: existingThreadId, mcpToken: mcp?.mcpToken
      })
      this.trackRun(run, spaceId, { prompt, t3Binding: start.t3Binding, preRunSyncedIds })
      return run
    } catch (err) {
      if (nodeId && !start.cancelled) {
        const msg = sanitizeCliLogLine(`[error] ${err instanceof Error ? err.message : String(err)}`)
        this.updateObjectiveRunState(profileId, canvasId, nodeId, 'error', msg ? [msg] : undefined)
      }
      throw err
    } finally {
      this.startingCanvases.delete(canvasId)
    }
  }

  onT3ThreadBound(canvasId: ID, threadId: string): void {
    const start = this.startingCanvases.get(canvasId)
    const tracked = this.cliRuns.get(canvasId)
    const activeBinding = start?.t3Binding ?? tracked?.t3Binding
    const profileId = start?.profileId ?? tracked?.profileId
    if (!activeBinding || profileId === undefined || start?.cancelled) return
    const binding = this.dbs.get(profileId)?.getT3Binding(canvasId)
    if (binding && T3_THREAD_IDENTITY.every((key) => binding[key] === activeBinding[key])) {
      const updated = this.setT3Binding(profileId, canvasId, { threadId })
      if (updated) {
        if (start) start.t3Binding = updated
        if (tracked) tracked.t3Binding = updated
      }
    }
  }

  syncMessages(profileId: ID, canvasId: ID): WorkCanvasMessage[] {
    const db = this.db(profileId)
    const binding = db.getT3Binding(canvasId)
    if (binding?.threadId && this.t3Bridge) {
      const t3Msgs = this.t3Bridge.readThreadMessages(binding.threadId)
      if (t3Msgs.length > 0) {
        this.applySyncedT3Messages(profileId, canvasId, binding.threadId, t3Msgs)
      }
    }
    return db.listMessages(canvasId)
  }

  onT3MessagesSynced(canvasId: ID, threadId: string, t3Msgs: T3ThreadMessage[]): void {
    if (t3Msgs.length === 0) return
    const profileId =
      this.cliRuns.get(canvasId)?.profileId ??
      this.startingCanvases.get(canvasId)?.profileId ??
      this.findCanvas([...this.dbs.keys()], canvasId)?.profileId
    if (profileId === undefined || !this.dbs.has(profileId)) return
    this.applySyncedT3Messages(profileId, canvasId, threadId, t3Msgs)
  }

  private applySyncedT3Messages(
    profileId: ID,
    canvasId: ID,
    threadId: string,
    t3Msgs: T3ThreadMessage[]
  ): void {
    const db = this.db(profileId)
    if (!db.getCanvasMeta(canvasId)) return
    const existingMessages = db.listMessages(canvasId)
    const existingById = new Map(existingMessages.map((m) => [m.id, m]))
    const tracked = this.cliRuns.get(canvasId)

    const mapped: WorkCanvasMessage[] = t3Msgs.map((msg) => {
      const id = `${canvasId}:t3:${threadId}:${msg.id}`
      const prev = existingById.get(id)
      const isNewThisRun = Boolean(tracked && !tracked.preRunSyncedIds?.has(id))
      const tagRun = isNewThisRun || (tracked && msg.streaming) ? tracked : undefined
      return {
        id,
        canvasId,
        nodeId: prev?.nodeId ?? tagRun?.nodeId,
        runId: prev?.runId ?? tagRun?.run.runId,
        role: msg.role,
        text: msg.text,
        presetLabel: prev?.presetLabel ?? tagRun?.run.presetLabel,
        instanceAlias: prev?.instanceAlias ?? tagRun?.run.instanceAlias,
        status: msg.streaming ? 'streaming' : 'done',
        threadId,
        createdAt: msg.createdAt,
        updatedAt: msg.updatedAt
      }
    })

    let placeholderRemoved = false
    if (tracked && tracked.run.presetId.startsWith('t3:')) {
      const hasNewUser = mapped.some((m) => m.role === 'user' && !tracked.preRunSyncedIds?.has(m.id))
      const hasNewAssistant = mapped.some((m) => m.role === 'assistant' && !tracked.preRunSyncedIds?.has(m.id))
      if (hasNewUser && existingById.has(`${tracked.run.runId}:user`)) {
        placeholderRemoved = db.deleteMessage(canvasId, `${tracked.run.runId}:user`) || placeholderRemoved
      }
      if (hasNewAssistant) {
        tracked.t3AssistantSynced = true
        if (existingById.has(`${tracked.run.runId}:assistant`)) {
          placeholderRemoved = db.deleteMessage(canvasId, `${tracked.run.runId}:assistant`) || placeholderRemoved
        }
      }
    }
    if (mapped.length > 0) {
      for (const existing of existingMessages) {
        if (
          existing.threadId === threadId &&
          existing.runId &&
          (existing.id.endsWith(':user') || existing.id.endsWith(':assistant'))
        ) {
          placeholderRemoved = db.deleteMessage(canvasId, existing.id) || placeholderRemoved
        }
      }
    }

    const res = db.replaceThreadMessages(canvasId, threadId, mapped)
    if (res.changed || placeholderRemoved) {
      this.onChanged?.(profileId, canvasId)
    }
  }

  async runApi(profileId: ID, canvasId: ID, rawReq: ApiRunRequest): Promise<CliRunInfo> {
    if (!this.apiRunner) {
      throw new Error('Direct API runner is not configured')
    }
    if (!rawReq || typeof rawReq !== 'object') {
      throw new Error('Invalid API run request')
    }
    const providerId = typeof rawReq.providerId === 'string' ? rawReq.providerId.trim() : ''
    const prompt = typeof rawReq.prompt === 'string' ? rawReq.prompt.trim() : ''
    if (!providerId) throw new Error('providerId is required')
    if (!prompt) throw new Error('prompt is required')

    const snapshot = this.getCanvas(profileId, canvasId)
    if (!snapshot) {
      throw new Error(`Work Canvas not found: ${canvasId}`)
    }
    const start = this.prepareRun(profileId, canvasId)
    let objectiveNodeId: ID | undefined
    try {
      const objectiveNode = this.upsertObjective(profileId, snapshot, rawReq.nodeId, `api:${providerId}`, prompt)
      objectiveNodeId = objectiveNode.id
      start.nodeId = objectiveNodeId

      const attachedBlock = this.attachedTabBlock(snapshot.canvas.spaceId, rawReq.attachedTabIds)
      const reserved = attachedBlock ? attachedBlock.length + 2 : 0
      const safePrompt = truncateUtf16Safe(prompt, Math.max(0, CLI_MAX_PROMPT_CHARS - reserved))
      const apiPrompt = attachedBlock ? `${attachedBlock}\n\n${safePrompt}` : safePrompt

      if (start.cancelled) throw new Error('API run cancelled before launch')
      const run = this.apiRunner.start({
        canvasId,
        profileId,
        nodeId: objectiveNode.id,
        providerId,
        prompt: apiPrompt
      })
      this.trackRun(run, snapshot.canvas.spaceId, { prompt })
      return run
    } catch (err) {
      if (objectiveNodeId && !start.cancelled) {
        const msg = sanitizeCliLogLine(`[error] ${err instanceof Error ? err.message : String(err)}`)
        this.updateObjectiveRunState(profileId, canvasId, objectiveNodeId, 'error', msg ? [msg] : undefined)
      }
      throw err
    } finally {
      this.startingCanvases.delete(canvasId)
    }
  }

  onApiOutput(run: CliRunInfo, output: ApiRunnerOutput): void {
    if (!this.dbs.has(run.profileId)) return
    const rawText = output.text.trim()
    if (!rawText) return
    const tracked = this.cliRuns.get(run.canvasId)
    if (tracked && tracked.run.runId === run.runId) {
      tracked.hasApiOutput = true
      const now = Date.now()
      try {
        if (this.db(run.profileId).getCanvasMeta(run.canvasId)) {
          this.db(run.profileId).upsertMessage({
            id: `${run.runId}:assistant`,
            canvasId: run.canvasId,
            nodeId: run.nodeId,
            runId: run.runId,
            role: 'assistant',
            text: rawText,
            presetLabel: run.presetLabel,
            instanceAlias: run.instanceAlias,
            status: 'done',
            createdAt: (run.startedAt || now) + 1,
            updatedAt: now
          })
        }
      } catch {}
    }
    try {
      const snapshot = this.getCanvas(run.profileId, run.canvasId)
      if (!snapshot) return
      const suffix = '\n\n[Truncated]'
      const content =
        rawText.length <= MAX_DRAFT_NODE_CHARS
          ? rawText
          : `${truncateUtf16Safe(rawText, MAX_DRAFT_NODE_CHARS - suffix.length)}${suffix}`
      const draftData: WorkDraftData = {
        kind: 'draft',
        format: 'markdown',
        content
      }
      const title = truncateUtf16Safe(`${output.providerLabel} (${output.model})`, WORK_MAX_TITLE_CHARS)
      const draftById = new Map(snapshot.nodes.filter((n) => n.kind === 'draft').map((n) => [n.id, n]))
      const linkedEdge = snapshot.edges.find((e) => e.sourceNodeId === run.nodeId && draftById.has(e.targetNodeId))
      const existingDraft = linkedEdge ? draftById.get(linkedEdge.targetNodeId) : undefined

      if (existingDraft) {
        this.upsertNode(run.profileId, run.canvasId, {
          id: existingDraft.id,
          kind: 'draft',
          title,
          data: draftData
        })
        return
      }

      const objectiveNode = snapshot.nodes.find((n) => n.id === run.nodeId)
      const preferred = objectiveNode
        ? { x: objectiveNode.position.x + 440, y: objectiveNode.position.y }
        : undefined
      const position = findNonOverlappingPosition(snapshot.nodes, 'draft', draftData, preferred)
      const draftNode = this.upsertNode(run.profileId, run.canvasId, {
        kind: 'draft',
        title,
        preferredPosition: position,
        data: draftData
      })
      if (objectiveNode) {
        this.connectNodes(run.profileId, run.canvasId, {
          sourceNodeId: objectiveNode.id,
          targetNodeId: draftNode.id,
          label: 'response'
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      logError('work: onApiOutput', err)
      this.onCliLog(run, `[error] Failed to save API output: ${msg}`)
    }
  }

  stopCli(canvasId: ID): boolean
  stopCli(profileId: ID, canvasId: ID): boolean
  stopCli(profileIdOrCanvasId: ID, scopedCanvasId?: ID): boolean {
    const canvasId = scopedCanvasId ?? profileIdOrCanvasId
    const profileId = scopedCanvasId === undefined ? undefined : profileIdOrCanvasId
    const start = this.startingCanvases.get(canvasId)
    const cancellingStart = start && !start.cancelled && (profileId === undefined || start.profileId === profileId)
    if (cancellingStart) start.cancelled = true
    const tracked = this.cliRuns.get(canvasId)
    const stoppedCli = this.cliHost?.stopRun(canvasId) ?? false
    const stoppedApi = this.apiRunner?.stop(canvasId) ?? false
    const stoppedT3 = this.t3Bridge?.stopRun(canvasId) ?? false
    const stopped = stoppedCli || stoppedApi || stoppedT3
    if (tracked) {
      if (tracked.flushTimer) {
        clearTimeout(tracked.flushTimer)
        tracked.flushTimer = undefined
      }
      tracked.dirty = false
      tracked.run = { ...tracked.run, status: 'stopped', endedAt: tracked.run.endedAt ?? Date.now() }
      if (!tracked.t3AssistantSynced && !tracked.hasApiOutput) {
        this.updateTrackedAssistantMessage(tracked, 'stopped', tracked.run.endedAt)
      }
      this.updateObjectiveRunState(tracked.profileId, canvasId, tracked.nodeId, 'stopped', tracked.logs)
      this.cliRuns.delete(canvasId)
    }
    const found = this.findCanvas(profileId === undefined ? [...this.dbs.keys()] : [profileId], canvasId)
    let transitionedOrphan = false
    if (found) {
      for (const node of found.snapshot.nodes) {
        if (node.kind === 'objective' && node.data.kind === 'objective' && node.data.status === 'running') {
          this.updateObjectiveRunState(found.profileId, canvasId, node.id, 'stopped', node.data.logs)
          transitionedOrphan = true
        }
      }
    }
    return stopped || !!cancellingStart || transitionedOrphan
  }

  onCliLog(run: CliRunInfo, line: string): void {
    const tracked = this.cliRuns.get(run.canvasId)
    if (!tracked || tracked.run.runId !== run.runId) return
    const clean = sanitizeCliLogLine(line)
    if (!clean) return
    tracked.logs.push(clean)
    if (tracked.logs.length > CLI_MAX_LOG_LINES) {
      tracked.logs.splice(0, tracked.logs.length - CLI_MAX_LOG_LINES)
    }
    if (tracked.messageLines.length < 2000) {
      tracked.messageLines.push(clean)
    }
    tracked.dirty = true
    if (!tracked.flushTimer) {
      tracked.flushTimer = setTimeout(() => {
        this.flushCliLogs(run.canvasId)
      }, LOG_FLUSH_INTERVAL_MS)
      tracked.flushTimer.unref?.()
    }
  }

  onCliStatus(run: CliRunInfo): void {
    const tracked = this.cliRuns.get(run.canvasId)
    if (!tracked || tracked.run.runId !== run.runId) return
    if (tracked.flushTimer) {
      clearTimeout(tracked.flushTimer)
      tracked.flushTimer = undefined
    }
    tracked.dirty = false
    tracked.run = run
    if (run.error) {
      const errLine = sanitizeCliLogLine(`[error] ${run.error}`)
      if (errLine && tracked.logs[tracked.logs.length - 1] !== errLine) {
        tracked.logs.push(errLine)
        if (tracked.logs.length > CLI_MAX_LOG_LINES) {
          tracked.logs.splice(0, tracked.logs.length - CLI_MAX_LOG_LINES)
        }
      }
      if (errLine && tracked.messageLines[tracked.messageLines.length - 1] !== errLine) {
        tracked.messageLines.push(errLine)
      }
    }
    if (!tracked.t3AssistantSynced && !tracked.hasApiOutput) {
      const msgStatus: WorkMessageStatus =
        run.status === 'done'
          ? 'done'
          : run.status === 'error'
            ? 'error'
            : run.status === 'stopped'
              ? 'stopped'
              : 'streaming'
      this.updateTrackedAssistantMessage(tracked, msgStatus, run.endedAt ?? Date.now())
    }
    this.updateObjectiveRunState(tracked.profileId, run.canvasId, tracked.nodeId, run.status, tracked.logs)
    if (run.status !== 'running') {
      this.cliRuns.delete(run.canvasId)
    }
  }

  onCliCleanup(run: CliRunInfo): void {
    const rememberedSpaceId = this.runSpaces.get(run.runId)
    this.runSpaces.delete(run.runId)
    if (run.status !== 'stopped') return
    const spaceId = this.dbs.get(run.profileId)?.getCanvasMeta(run.canvasId)?.spaceId ?? rememberedSpaceId
    if (!spaceId) {
      this.clearCanvasRuns(run.canvasId)
      return
    }
    const hasOtherActiveInSpace = [...this.cliRuns.values()].some(
      (tracked) => tracked.spaceId === spaceId && tracked.canvasId !== run.canvasId
    )
    if (!hasOtherActiveInSpace) {
      this.cliHost?.closeSpaceWorkers(spaceId)
    }
  }

  private flushCliLogs(canvasId: ID): void {
    const tracked = this.cliRuns.get(canvasId)
    if (!tracked) return
    if (tracked.flushTimer) {
      clearTimeout(tracked.flushTimer)
      tracked.flushTimer = undefined
    }
    if (!tracked.dirty) return
    tracked.dirty = false
    if (!tracked.t3AssistantSynced && !tracked.hasApiOutput) {
      this.updateTrackedAssistantMessage(tracked, 'streaming')
    }
    this.updateObjectiveRunState(tracked.profileId, canvasId, tracked.nodeId, tracked.run.status, tracked.logs)
  }

  private updateTrackedAssistantMessage(tracked: TrackedCliRun, status: WorkMessageStatus, updatedAt = Date.now()): void {
    if (!this.dbs.has(tracked.profileId)) return
    try {
      const db = this.db(tracked.profileId)
      if (!db.getCanvasMeta(tracked.canvasId)) return
      db.upsertMessage({
        id: `${tracked.run.runId}:assistant`,
        canvasId: tracked.canvasId,
        nodeId: tracked.nodeId,
        runId: tracked.run.runId,
        role: 'assistant',
        text: tracked.messageLines.join('\n'),
        presetLabel: tracked.run.presetLabel,
        instanceAlias: tracked.run.instanceAlias,
        status,
        threadId: tracked.t3Binding?.threadId,
        createdAt: (tracked.run.startedAt || updatedAt) + 1,
        updatedAt
      })
    } catch {
      // Canvas, node, or profile DB may have been deleted/closed mid-run.
    }
  }

  private updateObjectiveRunState(profileId: ID, canvasId: ID, nodeId: ID, status: WorkRunStatus, logs?: string[]): void {
    if (!this.dbs.has(profileId)) return
    try {
      const snapshot = this.getCanvas(profileId, canvasId)
      const node = snapshot?.nodes.find((candidate) => candidate.id === nodeId && candidate.kind === 'objective')
      if (!node || node.data.kind !== 'objective') return
      const data: WorkObjectiveData = {
        ...node.data,
        status,
        logs: logs ? [...logs].slice(-CLI_MAX_LOG_LINES) : node.data.logs
      }
      this.upsertNode(profileId, canvasId, {
        id: node.id,
        kind: 'objective',
        title: node.title,
        data
      })
    } catch {
      // Canvas, node, or profile DB may have been deleted/closed mid-run.
    }
  }

  db(profileId: ID): WorkDb {
    let instance = this.dbs.get(profileId)
    if (!instance) {
      instance = new WorkDb(this.dirForProfile(profileId))
      this.dbs.set(profileId, instance)
    }
    return instance
  }

  listCanvases(profileId: ID, spaceId?: ID): WorkCanvasMeta[] {
    return this.db(profileId).listCanvases(spaceId)
  }

  getCanvasMeta(profileId: ID, canvasId: ID): WorkCanvasMeta | undefined {
    return this.db(profileId).getCanvasMeta(canvasId)
  }

  getCanvas(profileId: ID, canvasId: ID): WorkCanvasSnapshot | undefined {
    return this.db(profileId).getCanvas(canvasId)
  }

  createCanvas(profileId: ID, spaceId: ID, title: string, id?: ID): WorkCanvasMeta {
    const meta = this.db(profileId).createCanvas(spaceId, profileId, title, id)
    this.onChanged?.(profileId, meta.id)
    return meta
  }

  renameCanvas(profileId: ID, canvasId: ID, title: string): WorkCanvasMeta | undefined {
    const meta = this.db(profileId).renameCanvas(canvasId, title)
    if (meta) this.onChanged?.(profileId, canvasId)
    return meta
  }

  deleteCanvas(profileId: ID, canvasId: ID): boolean {
    this.stopAndClearCanvas(profileId, canvasId)
    const deleted = this.db(profileId).deleteCanvas(canvasId)
    if (deleted) this.onChanged?.(profileId, canvasId)
    return deleted
  }

  deleteSpaceCanvases(profileId: ID, spaceId: ID): ID[] {
    const existing = this.db(profileId).listCanvases(spaceId)
    for (const meta of existing) {
      this.stopAndClearCanvas(profileId, meta.id)
    }
    const deletedIds = this.db(profileId).deleteSpaceCanvases(spaceId)
    for (const id of deletedIds) this.onChanged?.(profileId, id)
    return deletedIds
  }

  moveSpaceCanvases(fromProfileId: ID, toProfileId: ID, spaceId: ID): ID[] {
    if (fromProfileId === toProfileId) return []
    const metas = this.listCanvases(fromProfileId, spaceId)
    if (metas.length === 0) return []
    const movedIds: ID[] = []
    for (const meta of metas) {
      this.stopAndClearCanvas(fromProfileId, meta.id)
      const snapshot = this.getCanvas(fromProfileId, meta.id)
      if (!snapshot) continue
      this.db(toProfileId).importCanvasSnapshot(snapshot, toProfileId, this.getT3Binding(fromProfileId, meta.id))
      this.db(fromProfileId).deleteCanvas(meta.id)
      movedIds.push(meta.id)
    }
    for (const id of movedIds) this.onChanged?.(toProfileId, id)
    return movedIds
  }

  moveCanvas(fromProfileId: ID, toProfileId: ID, canvasId: ID, targetSpaceId: ID): WorkCanvasMeta | undefined {
    if (fromProfileId === toProfileId) {
      const meta = this.db(fromProfileId).moveCanvasSpace(canvasId, targetSpaceId)
      if (meta) {
        const tracked = this.cliRuns.get(canvasId)
        if (tracked) {
          tracked.spaceId = targetSpaceId
          this.runSpaces.set(tracked.run.runId, targetSpaceId)
        }
        this.onChanged?.(fromProfileId, canvasId)
      }
      return meta
    }
    if (!this.getCanvasMeta(fromProfileId, canvasId)) return undefined
    const binding = this.getT3Binding(fromProfileId, canvasId)
    this.stopAndClearCanvas(fromProfileId, canvasId)
    const snapshot = this.getCanvas(fromProfileId, canvasId)
    if (!snapshot) return undefined
    const movedSnapshot: WorkCanvasSnapshot = {
      ...snapshot,
      canvas: {
        ...snapshot.canvas,
        spaceId: targetSpaceId,
        profileId: toProfileId,
        updatedAt: Date.now()
      }
    }
    const meta = this.db(toProfileId).importCanvasSnapshot(movedSnapshot, toProfileId, binding)
    this.db(fromProfileId).deleteCanvas(canvasId)
    this.onChanged?.(toProfileId, canvasId)
    return meta
  }

  duplicateCanvas(profileId: ID, canvasId: ID): WorkCanvasMeta | undefined {
    const snapshot = this.getCanvas(profileId, canvasId)
    if (!snapshot) return undefined
    const now = Date.now()
    const nextCanvasId = randomUUID()
    const baseTitle = snapshot.canvas.title.trim() || 'Work Canvas'
    const suffix = ' (Copy)'
    const nextTitle = `${truncateUtf16Safe(baseTitle, WORK_MAX_TITLE_CHARS - suffix.length)}${suffix}`
    const nodeIdMap = new Map<ID, ID>()
    const nodes: WorkNode[] = snapshot.nodes.map((node) => {
      const nextNodeId = randomUUID()
      nodeIdMap.set(node.id, nextNodeId)
      const data =
        node.kind === 'objective' && node.data.kind === 'objective' && node.data.status === 'running'
          ? { ...node.data, status: 'idle' as const, logs: [] }
          : node.data
      return {
        ...node,
        id: nextNodeId,
        canvasId: nextCanvasId,
        data,
        createdAt: now,
        updatedAt: now,
        revision: 1
      }
    })
    const edges: WorkEdge[] = snapshot.edges.flatMap((edge) => {
      const sourceNodeId = nodeIdMap.get(edge.sourceNodeId)
      const targetNodeId = nodeIdMap.get(edge.targetNodeId)
      if (!sourceNodeId || !targetNodeId) return []
      return [
        {
          ...edge,
          id: randomUUID(),
          canvasId: nextCanvasId,
          sourceNodeId,
          targetNodeId,
          createdAt: now
        }
      ]
    })
    const copySnapshot: WorkCanvasSnapshot = {
      canvas: {
        ...snapshot.canvas,
        id: nextCanvasId,
        title: nextTitle,
        createdAt: now,
        updatedAt: now,
        revision: 1
      },
      nodes,
      edges
    }
    const meta = this.db(profileId).importCanvasSnapshot(copySnapshot, profileId, null)
    this.onChanged?.(profileId, meta.id)
    return meta
  }

  upsertNode(profileId: ID, canvasId: ID, rawInput: unknown): WorkNode {
    const validated = validateWorkNodeInput(rawInput)
    if (!validated.ok) {
      throw new Error(`${validated.field}: ${validated.message}`)
    }
    const node = this.db(profileId).upsertNode(canvasId, validated.value)
    this.onChanged?.(profileId, canvasId)
    return node
  }

  moveNode(profileId: ID, canvasId: ID, nodeId: ID, position: WorkNodePosition): WorkNode | undefined {
    const validated = validateWorkNodePosition(position)
    if (!validated.ok) throw new Error(`${validated.field}: ${validated.message}`)
    const node = this.db(profileId).moveNode(canvasId, nodeId, validated.value)
    if (node) this.onChanged?.(profileId, canvasId)
    return node
  }

  deleteNode(profileId: ID, canvasId: ID, nodeId: ID): boolean {
    const starting = this.startingCanvases.get(canvasId)
    if (
      this.cliRuns.get(canvasId)?.nodeId === nodeId ||
      this.activeRunForCanvas(canvasId)?.nodeId === nodeId ||
      (starting && !starting.cancelled && starting.profileId === profileId && starting.nodeId === nodeId)
    ) {
      this.stopCli(profileId, canvasId)
    }
    const deleted = this.db(profileId).deleteNode(canvasId, nodeId)
    if (deleted) this.onChanged?.(profileId, canvasId)
    return deleted
  }

  deleteNodes(profileId: ID, canvasId: ID, rawIds: unknown): { deletedNodeIds: ID[]; deletedCount: number } {
    if (!Array.isArray(rawIds)) throw new Error('nodeIds must be an array')
    const nodeIds = [...new Set(
      rawIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean)
    )]
    if (nodeIds.length === 0) return { deletedNodeIds: [], deletedCount: 0 }
    const idSet = new Set(nodeIds)
    const starting = this.startingCanvases.get(canvasId)
    const activeNodeId = this.cliRuns.get(canvasId)?.nodeId ?? this.activeRunForCanvas(canvasId)?.nodeId
    if (
      (activeNodeId && idSet.has(activeNodeId)) ||
      (starting && !starting.cancelled && starting.profileId === profileId && starting.nodeId && idSet.has(starting.nodeId))
    ) {
      this.stopCli(profileId, canvasId)
    }
    const result = this.db(profileId).deleteNodes(canvasId, nodeIds)
    if (result.deletedCount > 0) this.onChanged?.(profileId, canvasId)
    return result
  }

  clearCanvas(profileId: ID, canvasId: ID): number {
    const starting = this.startingCanvases.get(canvasId)
    if (
      this.cliRuns.has(canvasId) ||
      this.activeRunForCanvas(canvasId) ||
      (starting && !starting.cancelled && starting.profileId === profileId)
    ) {
      this.stopCli(profileId, canvasId)
    }
    const count = this.db(profileId).clearCanvas(canvasId)
    if (count > 0) this.onChanged?.(profileId, canvasId)
    return count
  }

  connectNodes(profileId: ID, canvasId: ID, rawInput: unknown): WorkEdge {
    const validated = validateWorkEdgeInput(rawInput)
    if (!validated.ok) {
      throw new Error(`${validated.field}: ${validated.message}`)
    }
    const edge = this.db(profileId).connectNodes(canvasId, validated.value)
    this.onChanged?.(profileId, canvasId)
    return edge
  }

  updateEdgeLabel(profileId: ID, canvasId: ID, edgeId: ID, label: string): WorkEdge | undefined {
    const db = this.db(profileId)
    const prev = db.getEdge(canvasId, edgeId)
    const edge = db.updateEdgeLabel(canvasId, edgeId, label)
    if (edge && (!prev || edge.label !== prev.label)) this.onChanged?.(profileId, canvasId)
    return edge
  }

  deleteEdge(profileId: ID, canvasId: ID, edgeId: ID): boolean {
    const deleted = this.db(profileId).deleteEdge(canvasId, edgeId)
    if (deleted) this.onChanged?.(profileId, canvasId)
    return deleted
  }

  autoLayout(profileId: ID, canvasId: ID): WorkCanvasSnapshot | undefined {
    const snapshot = this.db(profileId).applyAutoLayout(canvasId)
    if (snapshot) this.onChanged?.(profileId, canvasId)
    return snapshot
  }

  findCanvasMeta(profileIds: ID[], canvasId: ID): { profileId: ID; meta: WorkCanvasMeta } | undefined {
    for (const profileId of profileIds) {
      const meta = this.getCanvasMeta(profileId, canvasId)
      if (meta) return { profileId, meta }
    }
    return undefined
  }

  findCanvas(profileIds: ID[], canvasId: ID): { profileId: ID; snapshot: WorkCanvasSnapshot } | undefined {
    for (const profileId of profileIds) {
      const snapshot = this.getCanvas(profileId, canvasId)
      if (snapshot) return { profileId, snapshot }
    }
    return undefined
  }

  closeProfile(profileId: ID): void {
    const db = this.dbs.get(profileId)
    if (!db) return
    const toStop = new Set(db.listCanvases().map((canvas) => canvas.id))
    for (const run of [
      ...(this.cliHost?.listActiveRuns() ?? []),
      ...(this.apiRunner?.listActiveRuns() ?? []),
      ...(this.t3Bridge?.listActiveRuns() ?? [])
    ]) {
      if (run.profileId === profileId) toStop.add(run.canvasId)
    }
    for (const canvasId of toStop) {
      this.stopAndClearCanvas(profileId, canvasId)
    }
    this.dbs.delete(profileId)
    db.close()
  }

  private stopAndClearCanvas(profileId: ID, canvasId: ID): void {
    this.stopCli(profileId, canvasId)
    this.clearCanvasRuns(canvasId)
  }

  private clearCanvasRuns(canvasId: ID): void {
    this.cliHost?.clearCanvas?.(canvasId)
    this.apiRunner?.clearCanvas(canvasId)
    this.t3Bridge?.clearCanvas(canvasId)
  }

  closeAll(): void {
    for (const start of this.startingCanvases.values()) start.cancelled = true
    for (const tracked of this.cliRuns.values()) {
      if (tracked.flushTimer) clearTimeout(tracked.flushTimer)
    }
    this.cliRuns.clear()
    this.runSpaces.clear()
    for (const db of this.dbs.values()) {
      db.close()
    }
    this.dbs.clear()
  }
}
