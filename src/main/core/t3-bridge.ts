import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, extname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Readable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { sanitizeCliLogLine, type CliRunInfo } from '../../shared/cli-presets.ts'
import {
  resolveT3Options,
  type T3Catalog,
  type T3FavoriteModel,
  type T3ModelInfo,
  type T3OptionChoice,
  type T3OptionDescriptor,
  type T3ProjectInfo,
  type T3ProviderInstance
} from '../../shared/t3-bridge.ts'
import type { ID } from '../../shared/types.ts'

export interface T3StartInput {
  canvasId: ID
  profileId: ID
  nodeId: ID
  canvasTitle: string
  prompt: string
  providerInstanceId: string
  model: string
  options?: Record<string, string>
  projectId?: string
  threadId?: string
  mcpToken?: string
}

export interface T3ThreadMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  streaming: boolean
  createdAt: number
  updatedAt: number
}

export interface T3BridgeHooks {
  onStatus: (info: CliRunInfo) => void
  onLog: (info: CliRunInfo, line: string) => void
  onThreadBound?: (canvasId: ID, threadId: string) => void
  onMessagesSynced?: (canvasId: ID, threadId: string, messages: T3ThreadMessage[]) => void
  onCleanup?: (info: CliRunInfo) => void
}

interface T3Launcher {
  cliPath: string
  command: string
  prefixArgs: string[]
}

interface ActiveRun {
  info: CliRunInfo
  child: ChildProcessWithoutNullStreams
  canvasTitle: string
  threadId?: string
  mcpToken?: string
  stopRequested: boolean
  syncTimer?: NodeJS.Timeout
}

const MAX_OUTPUT_BYTES = 512 * 1024
const SCRIPT_EXTENSION = /\.m?js$/i
const NODE_COMMAND = /^node(?:\.exe)?$/i
const CATALOG_POLL_MS = 3000
const THREAD_SYNC_POLL_MS = 1000
const AUTH_STATUSES = new Set(['authenticated', 'unauthenticated', 'unknown', 'not-required'])
const BLOCKED_CACHE_STATUSES = new Set(['disabled', 'error', 'unavailable'])
const PLAN_LABELS = ['Enterprise', 'Team', 'Plus', 'Pro', 'API']

export function stripYarcPromptHeader(rawText: string): string {
  const text = rawText ?? ''
  if (/^\s*Work Canvas ID:/i.test(text)) {
    const markers = ['\nUser request:\n', '\r\nUser request:\r\n', '\nUser request:', '\nUser Prompt:\n', '\r\nUser Prompt:\r\n']
    for (const marker of markers) {
      const idx = text.indexOf(marker)
      if (idx !== -1) {
        return text.slice(idx + marker.length).trim()
      }
    }
  }
  return text.trim()
}

function coerceTimestamp(value: unknown, fallback = Date.now()): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value)
    if (Number.isFinite(ms)) return ms
  }
  return fallback
}

function antigravitySlot(id: string): number {
  if (id === 'antigravity') return 1
  const match = /^antigravity_(\d+)$/.exec(id)
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record).filter((item) => item !== undefined) : []
}

function parseObject(value: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(value))
  } catch {
    return undefined
  }
}

function readObject(path: string): Record<string, unknown> | undefined {
  try {
    return parseObject(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

export function parseT3CmdLauncher(cmdText: string): { command: string; prefixArgs: string[] } | null {
  for (const line of cmdText.split(/\r?\n/)) {
    const match = /^\s*@?(?:"([^"]+)"|(node(?:\.exe)?))\s+(?:"([^"]+)"|([^\s"]+))\s+%\*\s*$/i.exec(line)
    if (!match) continue
    const command = match[1] ?? match[2]
    const script = match[3] ?? match[4]
    if ((NODE_COMMAND.test(command) || /\.exe$/i.test(command)) && SCRIPT_EXTENSION.test(script)) {
      return { command, prefixArgs: [script] }
    }
  }
  return null
}

function isFile(path: string, executable = false): boolean {
  try {
    if (executable) accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function findLauncher(t3Home: string): T3Launcher | undefined {
  if (!t3Home) return undefined
  const windows = process.platform === 'win32'
  const pathDirs = (process.env.PATH ?? '').split(delimiter).map((dir) => dir.replace(/^"|"$/g, '')).filter(Boolean)
  const nodePath = (): string | undefined => {
    if (!process.versions.electron) return process.execPath
    const node = windows ? 'node.exe' : 'node'
    return pathDirs.map((dir) => resolve(dir, node)).find((path) => isFile(path, true))
  }
  const local = join(t3Home, 'bin', windows ? 't3.cmd' : 't3')
  const candidates = [process.env.T3CODE_CLI_PATH, local]
  if (!windows) candidates.push(...pathDirs.map((dir) => join(dir, 't3')))

  for (const candidate of candidates) {
    if (!candidate) continue
    const cliPath = resolve(candidate)
    if (!isFile(cliPath)) continue
    const extension = extname(cliPath).toLowerCase()
    if (SCRIPT_EXTENSION.test(extension)) {
      const command = nodePath()
      if (command) return { cliPath, command, prefixArgs: [cliPath] }
      continue
    }
    if (windows && extension === '.cmd') {
      try {
        const parsed = parseT3CmdLauncher(readFileSync(cliPath, 'utf8'))
        if (!parsed) continue
        const dir = dirname(cliPath)
        const fromLauncherDir = (path: string): string => resolve(dir, path.replace(/^%~dp0[\\/]?/i, ''))
        const command = NODE_COMMAND.test(parsed.command) ? nodePath() : fromLauncherDir(parsed.command)
        const script = fromLauncherDir(parsed.prefixArgs[0])
        // Electron resolves virtual paths inside ASAR. Standalone Node sees only the archive.
        const archive = /^(.*?\.asar)[\\/]/i.exec(script)?.[1]
        if (command && isFile(command) && (isFile(script) || (archive && isFile(archive)))) {
          return { cliPath, command, prefixArgs: [script] }
        }
      } catch {
        // The desktop app may replace the shim while it is being read.
      }
      continue
    }
    if (windows ? extension === '.exe' : isFile(cliPath, true)) {
      return { cliPath, command: cliPath, prefixArgs: [] }
    }
  }
  return undefined
}

function optionDescriptors(raw: unknown): T3OptionDescriptor[] {
  return records(raw).flatMap((option) => {
    const id = string(option.id)
    const label = string(option.label)
    const { type, currentValue } = option
    if (!id || !label || (type !== 'select' && type !== 'boolean')) return []
    const descriptor: T3OptionDescriptor = { id, label, type }
    if (typeof currentValue === 'boolean' || typeof currentValue === 'string') descriptor.currentValue = currentValue
    const role = string(option.role)
    if (role) descriptor.role = role
    if (Array.isArray(option.options)) {
      descriptor.options = records(option.options).flatMap((rawChoice) => {
        const id = string(rawChoice.id)
        const label = string(rawChoice.label)
        if (!id || !label) return []
        const choice: T3OptionChoice = { id, label }
        const description = string(rawChoice.description)
        if (description) choice.description = description
        if (typeof rawChoice.isDefault === 'boolean') choice.isDefault = rawChoice.isDefault
        return [choice]
      })
    }
    return [descriptor]
  })
}

function cacheFiles(t3Home: string): string[] {
  try {
    return readdirSync(join(t3Home, 'caches'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

function catalogFileSignature(t3Home: string): string {
  const files = [
    'userdata/settings.json',
    'userdata/model-manifest.json',
    'userdata/statev2.sqlite',
    'userdata/statev2.sqlite-wal',
    ...cacheFiles(t3Home).map((name) => 'caches/' + name)
  ]
  return JSON.stringify(files.map((file) => {
    try {
      const { mtimeMs, size } = statSync(join(t3Home, file))
      return [file, mtimeMs, size]
    } catch {
      return [file]
    }
  }))
}

function readProviders(t3Home: string, settings: Record<string, unknown> | undefined): T3ProviderInstance[] {
  const instances = record(settings?.providerInstances) ?? {}
  const preferences = record(settings?.providerModelPreferences)
  const ids = new Set([...Object.keys(instances), ...cacheFiles(t3Home).map((file) => file.slice(0, -5))])
  const manifestFile = readObject(join(t3Home, 'userdata', 'model-manifest.json'))
  const manifestProviders = record((record(manifestFile?.manifest) ?? manifestFile)?.providers)
  const providers: T3ProviderInstance[] = []
  for (const id of ids) {
    if (!id || /[\\/:\0]/.test(id)) continue
    const instance = record(instances[id])
    if (instance?.enabled === false) continue
    const cache = readObject(join(t3Home, 'caches', `${id}.json`))
    const cacheStatus = string(cache?.status)
    if (cache && (cache.enabled === false || (cacheStatus !== undefined && BLOCKED_CACHE_STATUSES.has(cacheStatus)))) {
      continue
    }
    const enabledInSettings = instance?.enabled === true
    if (!enabledInSettings && (cache?.enabled !== true || cacheStatus !== 'ready')) continue
    const driver = string(instance?.driver) ?? string(cache?.driver) ?? id
    const auth = record(cache?.auth)
    const authStatus = string(auth?.status)
    if (authStatus === 'unauthenticated') continue

    const cachedModels = records(cache?.models)
    const useManifest = enabledInSettings && cachedModels.length === 0
    const manifestProvider = useManifest ? record(manifestProviders?.[driver]) : undefined
    const profiles = record(manifestProvider?.profiles)
    const rawModels = useManifest
      ? records(manifestProvider?.models).filter((model) => model.status === 'current')
      : cachedModels
    const preference = record(preferences?.[id])
    const hidden = new Set(Array.isArray(preference?.hiddenModels) ? preference.hiddenModels : [])
    const order = new Map<string, number>()
    if (Array.isArray(preference?.modelOrder)) {
      for (const slug of preference.modelOrder) {
        if (typeof slug === 'string' && !order.has(slug)) order.set(slug, order.size)
      }
    }
    const models = rawModels.flatMap((rawModel) => {
      const slug = string(rawModel.slug)
      const name = string(rawModel.name)
      if (!slug || !name || hidden.has(slug)) return []
      const profileId = string(rawModel.profile)
      const profile = profileId ? record(profiles?.[profileId]) : undefined
      const options = record(rawModel.capabilities)?.optionDescriptors ??
        record(profile?.capabilities)?.optionDescriptors ?? profile?.optionDescriptors
      const model: T3ModelInfo = { slug, name, options: optionDescriptors(options) }
      if (typeof rawModel.isDefault === 'boolean') model.isDefault = rawModel.isDefault
      return [model]
    })
    models.sort((a, b) => (order.get(a.slug) ?? order.size) - (order.get(b.slug) ?? order.size))

    const displayName = string(instance?.displayName) ?? string(cache?.displayName) ?? id
    const provider: T3ProviderInstance = { id, driver, enabled: true, displayName, models }
    const accentColor = string(instance?.accentColor) ?? string(cache?.accentColor)
    const status = string(cache?.status)
    if (accentColor) provider.accentColor = accentColor
    if (status) provider.status = status
    if (authStatus && AUTH_STATUSES.has(authStatus)) provider.authStatus = authStatus
    const checkedAt = string(cache?.checkedAt)
    if (checkedAt && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(checkedAt) &&
        Number.isFinite(Date.parse(checkedAt))) provider.checkedAt = checkedAt
    if (driver === 'antigravity') {
      // Model visibility preferences do not change the account's tier.
      const slugs = rawModels.map((model) => string(model.slug)).filter((slug) => slug !== undefined)
      const usageWindows = records(record(cache?.usageLimits)?.windows)
      const hasClaudeWindow = usageWindows.some((window) => string(window.id)?.startsWith('claude_'))
      if (slugs.length) {
        provider.planLabel = (
          slugs.some((slug) => slug.startsWith('claude-') || slug === 'gemini-4-neon') ||
          hasClaudeWindow
        ) ? 'Pro' : 'Starter'
      }
    } else {
      const words = string(auth?.label)?.toLowerCase().split(/\W+/)
      const planLabel = PLAN_LABELS.find((plan) => words?.includes(plan.toLowerCase()))
      if (planLabel) provider.planLabel = planLabel
    }
    providers.push(provider)
  }
  providers.sort((a, b) => {
    const aAgy = a.driver === 'antigravity'
    const bAgy = b.driver === 'antigravity'
    if (aAgy !== bAgy) return aAgy ? -1 : 1
    if (aAgy && bAgy) {
      const aSlot = antigravitySlot(a.id)
      const bSlot = antigravitySlot(b.id)
      if (aSlot !== bSlot) return aSlot - bSlot
    }
    const nameDiff = a.displayName.localeCompare(b.displayName)
    return nameDiff !== 0 ? nameDiff : a.id.localeCompare(b.id)
  })
  return providers
}

function readProjects(t3Home: string): T3ProjectInfo[] {
  try {
    const db = new DatabaseSync(join(t3Home, 'userdata', 'statev2.sqlite'), { readOnly: true })
    try {
      const rows = db.prepare(`
        SELECT project_id, title, workspace_root, default_model_selection_json
        FROM projection_projects
        WHERE deleted_at IS NULL AND archived_at IS NULL
        ORDER BY updated_at DESC LIMIT 50
      `).all()
      return rows.flatMap((row) => {
        const id = string(row.project_id)
        const title = string(row.title)
        const workspaceRoot = string(row.workspace_root)
        if (!id || !title || !workspaceRoot) return []
        const selection = parseObject(string(row.default_model_selection_json) ?? '')
        const project: T3ProjectInfo = { id, title, workspaceRoot }
        const provider = string(selection?.instanceId) ?? string(selection?.provider)
        const model = string(selection?.model)
        if (provider) project.defaultProvider = provider
        if (model) project.defaultModel = model
        if (Array.isArray(selection?.options)) {
          project.defaultOptions = Object.fromEntries(records(selection.options).flatMap((option) => {
            const id = string(option.id)
            const { value } = option
            return id && (typeof value === 'string' || typeof value === 'boolean') ? [[id, String(value)]] : []
          }))
        }
        return [project]
      })
    } finally {
      db.close()
    }
  } catch {
    return []
  }
}

function workspacePath(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function instanceAlias(id: string, provider?: T3ProviderInstance): string {
  const agy = /^antigravity(?:_(\d+))?$/i.exec(id)
  if (agy) return `agy${agy[1] ?? '1'}`
  const alias = /\bagy\s*(\d+)\b/i.exec(provider?.displayName ?? '')
  if (alias) return `agy${alias[1]}`
  if ((provider?.driver ?? id).toLowerCase() === 'claudeagent') return 'claude'
  return id
}

function parseResult(stdout: Buffer): Record<string, unknown> | undefined {
  const output = stripVTControlCharacters(stdout.toString('utf8')).trim()
  const whole = parseObject(output)
  if (whole) return whole
  const lines = output.split(/\r?\n/)
  let blockEnd: number | undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trimEnd()
    if (line === '}') {
      blockEnd = i
    } else if (line === '{' && blockEnd !== undefined) {
      const result = parseObject(lines.slice(i, blockEnd + 1).join('\n'))
      if (result) return result
      blockEnd = undefined
    } else if (blockEnd === undefined && line.trimStart().startsWith('{')) {
      const result = parseObject(line)
      if (result) return result
    }
  }
  return undefined
}

function readLines(stream: Readable, onLine: (line: string) => void, onChunk?: (chunk: string) => void): void {
  let pending = ''
  let dropping = false
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    onChunk?.(chunk)
    const lines = chunk.split('\n')
    for (const line of lines.slice(0, -1)) {
      if (!dropping && pending.length + line.length <= MAX_OUTPUT_BYTES) onLine(pending + line)
      pending = ''
      dropping = false
    }
    if (dropping) return
    pending += lines[lines.length - 1]
    if (pending.length > MAX_OUTPUT_BYTES) {
      pending = ''
      dropping = true
    }
  })
  stream.on('end', () => {
    if (pending) onLine(pending)
  })
}

export class T3Bridge {
  private readonly t3Home: string
  private readonly hooks?: T3BridgeHooks
  private readonly active = new Map<ID, ActiveRun>()
  private readonly lastSettled = new Map<ID, CliRunInfo>()
  private catalogTimer?: NodeJS.Timeout
  private messageSyncHook?: (canvasId: ID, threadId: string, messages: T3ThreadMessage[]) => void
  private cachedLauncher?: T3Launcher
  private cachedLauncherKey?: string
  private threadSyncDb?: DatabaseSync

  constructor(opts?: { t3Home?: string; hooks?: T3BridgeHooks }) {
    this.t3Home = opts?.t3Home ?? (process.env.YARC_T3_HOME?.trim() ||
      (process.env.YARC_TEST === '1' ? '' : process.env.T3CODE_HOME || join(homedir(), '.t3')))
    this.hooks = opts?.hooks
  }

  private launcher(): T3Launcher | undefined {
    const key = `${this.t3Home}\0${process.env.T3CODE_CLI_PATH ?? ''}`
    if (this.cachedLauncher && this.cachedLauncherKey === key) return this.cachedLauncher
    const found = findLauncher(this.t3Home)
    if (found) {
      this.cachedLauncher = found
      this.cachedLauncherKey = key
    }
    return found
  }

  private openStateDb(): DatabaseSync {
    return new DatabaseSync(join(this.t3Home, 'userdata', 'statev2.sqlite'), { readOnly: true })
  }

  private closeThreadSyncDb(): void {
    if (!this.threadSyncDb) return
    try {
      this.threadSyncDb.close()
    } catch {}
    this.threadSyncDb = undefined
  }

  private withStateDb<T>(fn: (db: DatabaseSync) => T): T {
    if (this.active.size > 0) {
      if (!this.threadSyncDb) this.threadSyncDb = this.openStateDb()
      try {
        return fn(this.threadSyncDb)
      } catch (err) {
        this.closeThreadSyncDb()
        throw err
      }
    }
    const db = this.openStateDb()
    try {
      return fn(db)
    } finally {
      db.close()
    }
  }

  homeDir(): string {
    return this.t3Home
  }

  setMessageSyncHook(cb?: (canvasId: ID, threadId: string, messages: T3ThreadMessage[]) => void): void {
    this.messageSyncHook = cb
  }

  readThreadMessages(threadId: string): T3ThreadMessage[] {
    const cleanId = threadId.trim()
    if (!this.t3Home || !cleanId) return []
    try {
      return this.withStateDb((db) => {
        try {
          const rows = db.prepare(`
            SELECT message_id, role, streaming, created_at, updated_at, payload_json
            FROM orchestration_v2_projection_messages
            WHERE thread_id = ?
            ORDER BY created_at ASC, rowid ASC
          `).all(cleanId) as Record<string, unknown>[]
          const parsed = rows.flatMap((row): T3ThreadMessage[] => {
            const payload = parseObject(string(row.payload_json) ?? '')
            const id = string(payload?.id) ?? string(row.message_id)
            const rawRole = string(payload?.role) ?? string(row.role)
            if (!id || (rawRole !== 'user' && rawRole !== 'assistant')) return []
            const rawText = typeof payload?.text === 'string' ? payload.text : ''
            const streaming = typeof payload?.streaming === 'boolean' ? payload.streaming : Boolean(row.streaming)
            const text = rawRole === 'user' ? stripYarcPromptHeader(rawText) : rawText
            if (!streaming && !text.trim()) return []
            const createdAt = coerceTimestamp(payload?.createdAt ?? row.created_at)
            const updatedAt = coerceTimestamp(payload?.updatedAt ?? row.updated_at, createdAt)
            return [{ id, role: rawRole, text, streaming, createdAt, updatedAt }]
          })
          if (parsed.length > 0) return parsed
        } catch {
          // Fall back to projection_thread_messages below.
        }

        try {
          const rows = db.prepare(`
            SELECT message_id, role, text, is_streaming, created_at, updated_at
            FROM projection_thread_messages
            WHERE thread_id = ?
            ORDER BY created_at ASC, rowid ASC
          `).all(cleanId) as Record<string, unknown>[]
          return rows.flatMap((row): T3ThreadMessage[] => {
            const id = string(row.message_id)
            const rawRole = string(row.role)
            if (!id || (rawRole !== 'user' && rawRole !== 'assistant')) return []
            const rawText = typeof row.text === 'string' ? row.text : ''
            const streaming = Boolean(row.is_streaming)
            const text = rawRole === 'user' ? stripYarcPromptHeader(rawText) : rawText
            if (!streaming && !text.trim()) return []
            const createdAt = coerceTimestamp(row.created_at)
            const updatedAt = coerceTimestamp(row.updated_at, createdAt)
            return [{ id, role: rawRole, text, streaming, createdAt, updatedAt }]
          })
        } catch {
          return []
        }
      })
    } catch {
      return []
    }
  }

  findRecentThreadId(canvasTitle: string, startedAfterMs: number): string | undefined {
    if (!this.t3Home) return undefined
    const title = `Work: ${canvasTitle}`.slice(0, 120)
    const sinceIso = new Date(startedAfterMs - 5000).toISOString()
    try {
      return this.withStateDb((db) => {
        try {
          const row = db.prepare(`
            SELECT thread_id
            FROM orchestration_v2_projection_threads
            WHERE deleted_at IS NULL AND title = ? AND created_at >= ?
            ORDER BY created_at DESC
            LIMIT 1
          `).get(title, sinceIso) as Record<string, unknown> | undefined
          const found = string(row?.thread_id)
          if (found) return found
        } catch {
          // Fall back to projection_threads below.
        }

        try {
          const row = db.prepare(`
            SELECT thread_id
            FROM projection_threads
            WHERE deleted_at IS NULL AND title = ? AND created_at >= ?
            ORDER BY created_at DESC
            LIMIT 1
          `).get(title, sinceIso) as Record<string, unknown> | undefined
          return string(row?.thread_id)
        } catch {
          return undefined
        }
      })
    } catch {
      return undefined
    }
  }

  getCatalog(): T3Catalog {
    return this.readCatalog(this.launcher())
  }

  startWatching(onChange: (catalog: T3Catalog) => void): void {
    if (!this.t3Home || this.catalogTimer) return
    const catalogSignature = ({ scannedAt: _scannedAt, ...catalog }: T3Catalog): string => JSON.stringify(catalog)
    let files = catalogFileSignature(this.t3Home)
    let previous = catalogSignature(this.getCatalog())
    this.catalogTimer = setInterval(() => {
      const nextFiles = catalogFileSignature(this.t3Home)
      if (nextFiles === files) return
      files = nextFiles
      const catalog = this.getCatalog()
      const next = catalogSignature(catalog)
      if (next === previous) return
      previous = next
      onChange(catalog)
    }, CATALOG_POLL_MS).unref()
  }

  stopWatching(): void {
    clearInterval(this.catalogTimer)
    this.catalogTimer = undefined
    this.closeThreadSyncDb()
  }

  startRun(input: T3StartInput): CliRunInfo {
    if (this.active.has(input.canvasId)) throw new Error('A T3 run is already active for this canvas')
    const launcher = this.launcher()
    if (!launcher) throw new Error('T3 CLI launcher is unavailable')

    const catalog = this.readCatalog(launcher)
    const provider = catalog.providers.find((item) => item.id === input.providerInstanceId)
    const model = provider?.models.find((item) => item.slug === input.model)
    if (!provider || !model) {
      throw new Error(`Model "${input.model}" is unavailable on provider "${input.providerInstanceId}"`)
    }
    const resolvedOptions = resolveT3Options(model, input.options)
    const info: CliRunInfo = {
      runId: randomUUID(),
      canvasId: input.canvasId,
      profileId: input.profileId,
      nodeId: input.nodeId,
      presetId: `t3:${input.providerInstanceId}:${input.model}`,
      presetLabel: `${provider.displayName} · ${model.name}`,
      instanceAlias: instanceAlias(input.providerInstanceId, provider),
      status: 'running',
      startedAt: Date.now()
    }

    const args = ['thread', input.threadId ? 'send' : 'start', '--base-dir', this.t3Home]
    if (!input.threadId) {
      args.push('--title', `Work: ${input.canvasTitle}`.slice(0, 120), '--provider', input.providerInstanceId, '--model', input.model)
      for (const [id, value] of Object.entries(resolvedOptions)) args.push('--option', `${id}=${value}`)
    }
    args.push('--wait', '--json', input.threadId || input.projectId || catalog.defaultProjectId || '.', '-')

    this.lastSettled.delete(input.canvasId)
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(launcher.command, [...launcher.prefixArgs, ...args], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          T3CODE_HOME: this.t3Home,
          T3CODE_DESKTOP_CLI_LAUNCHER: '1',
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8'
        },
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (error) {
      const message = this.cleanLine(error instanceof Error ? error.message : String(error), input.mcpToken)
      this.publishSettled(info, 'error', null, message)
      throw new Error(message)
    }

    if (child.pid !== undefined) info.pid = child.pid
    const entry: ActiveRun = {
      info,
      child,
      canvasTitle: input.canvasTitle,
      threadId: input.threadId,
      mcpToken: input.mcpToken,
      stopRequested: false
    }
    this.active.set(input.canvasId, entry)
    this.watchProcess(entry, input.prompt)
    return { ...info }
  }

  stopRun(canvasId: ID): boolean {
    const entry = this.active.get(canvasId)
    if (!entry || entry.stopRequested) return false
    this.stopEntry(entry, false)
    return true
  }

  stopAll(opts?: { sync?: boolean }): void {
    this.stopWatching()
    for (const entry of [...this.active.values()]) {
      if (opts?.sync || !entry.stopRequested) this.stopEntry(entry, opts?.sync === true)
    }
  }

  getRun(canvasId: ID): CliRunInfo | null {
    const info = this.active.get(canvasId)?.info ?? this.lastSettled.get(canvasId)
    return info ? { ...info } : null
  }

  clearCanvas(canvasId: ID): void {
    this.lastSettled.delete(canvasId)
  }

  isRunning(canvasId: ID): boolean {
    return this.active.has(canvasId)
  }

  listActiveRuns(): CliRunInfo[] {
    return Array.from(this.active.values(), ({ info }) => ({ ...info }))
  }

  runningCanvasIds(): ID[] {
    return [...this.active.keys()]
  }

  private readCatalog(launcher: T3Launcher | undefined): T3Catalog {
    if (!this.t3Home) return { available: false, providers: [], favorites: [], projects: [] }
    const settings = readObject(join(this.t3Home, 'userdata', 'settings.json'))
    const providers = readProviders(this.t3Home, settings)
    const modelsByProvider = new Map(providers.map(({ id, models }) => [id, new Set(models.map(({ slug }) => slug))]))
    const favorites: T3FavoriteModel[] = records(settings?.favorites).flatMap((item) => {
      const provider = string(item.provider)
      const model = string(item.model)
      return provider && model && modelsByProvider.get(provider)?.has(model) ? [{ provider, model }] : []
    })
    const projects = readProjects(this.t3Home)
    const cwd = workspacePath(process.cwd())
    const defaultProject = projects.find((project) => workspacePath(project.workspaceRoot) === cwd) ??
      projects.find((project) => project.title === 'No project') ?? projects[0]
    return {
      available: Boolean(launcher && providers.length > 0),
      cliPath: launcher?.cliPath,
      providers,
      favorites,
      projects,
      defaultProjectId: defaultProject?.id,
      scannedAt: Date.now()
    }
  }

  private watchProcess(entry: ActiveRun, prompt: string): void {
    const { child, info } = entry
    let stdout = Buffer.alloc(0)
    let inJsonBlock = false
    let lastStderr = ''
    let stdinError: string | undefined
    let threadBoundEmitted = false
    let lastSyncedSig = ''
    const loggedLinesByMsgId = new Map<string, number>()

    const emitMessages = (threadId: string, messages: T3ThreadMessage[]): void => {
      if (messages.length === 0) return
      const sig = JSON.stringify(messages)
      if (sig === lastSyncedSig) return
      lastSyncedSig = sig
      this.hooks?.onMessagesSynced?.(info.canvasId, threadId, messages)
      this.messageSyncHook?.(info.canvasId, threadId, messages)
    }

    const syncLiveThread = (finalPass = false): void => {
      if (!finalPass && (entry.stopRequested || this.active.get(info.canvasId) !== entry)) return
      const threadId = entry.threadId ?? this.findRecentThreadId(entry.canvasTitle, info.startedAt)
      if (!threadId) return
      entry.threadId = threadId
      if (!threadBoundEmitted) {
        threadBoundEmitted = true
        this.hooks?.onThreadBound?.(info.canvasId, threadId)
      }
      const messages = this.readThreadMessages(threadId)
      if (!finalPass) {
        for (const msg of messages) {
          if (msg.role !== 'assistant' || !msg.text) continue
          const lines = msg.text.split('\n')
          const completeCount = msg.streaming ? Math.max(0, lines.length - 1) : lines.length
          const alreadyLogged = loggedLinesByMsgId.get(msg.id) ?? 0
          for (let i = alreadyLogged; i < completeCount; i++) {
            this.log(entry, lines[i])
          }
          if (completeCount > alreadyLogged) {
            loggedLinesByMsgId.set(msg.id, completeCount)
          }
        }
      }
      emitMessages(threadId, messages)
    }

    entry.syncTimer = setInterval(() => syncLiveThread(false), THREAD_SYNC_POLL_MS)
    entry.syncTimer.unref()

    readLines(child.stdout, (line) => {
      const clean = stripVTControlCharacters(line).trimEnd()
      // The CLI prints a pretty JSON result. Log its reply once after parsing it.
      if (inJsonBlock) {
        if (clean === '}') inJsonBlock = false
        return
      }
      if (clean === '{') inJsonBlock = true
      else if (!clean.trimStart().startsWith('{')) this.log(entry, clean)
    }, (chunk) => {
      const next = Buffer.from(chunk, 'utf8')
      stdout = Buffer.concat([stdout, next]).subarray(-MAX_OUTPUT_BYTES)
    })
    readLines(child.stderr, (line) => {
      if (stripVTControlCharacters(line).trim()) lastStderr = line
      this.log(entry, line)
    })
    child.stdin.on('error', (error) => {
      stdinError = error.message
    })
    child.on('error', (error) => {
      this.clearSyncTimer(entry)
      this.finish(entry, 'error', null, error.message)
    })
    child.on('close', (code, signal) => {
      this.clearSyncTimer(entry)
      if (this.active.get(info.canvasId) !== entry) return
      if (entry.stopRequested) {
        this.finish(entry, 'stopped', code)
        return
      }
      const result = parseResult(stdout)
      if (code !== 0) {
        const error = string(result?.error) ?? string(record(result?.error)?.message) ?? string(result?.message)
        const reason = signal ? `T3 CLI terminated by ${signal}` : `T3 CLI exited with code ${code ?? 'unknown'}`
        this.finish(entry, 'error', code, error || lastStderr || stdinError || reason)
        return
      }
      const threadId =
        string(result?.threadId) ??
        string(result?.id) ??
        string(record(result?.thread)?.id) ??
        entry.threadId ??
        this.findRecentThreadId(entry.canvasTitle, info.startedAt)
      if (threadId) {
        entry.threadId = threadId
        syncLiveThread(true)
      }
      const reply = string(result?.reply) ?? string(result?.message) ?? string(result?.text) ??
        string(record(result?.lastAssistantMessage)?.text)
      if (reply) {
        for (const line of reply.split('\n')) this.log(entry, line)
      }
      this.finish(entry, 'done', 0)
    })

    this.hooks?.onStatus({ ...info })
    child.stdin.end(prompt, 'utf8')
  }

  private clearSyncTimer(entry: ActiveRun): void {
    if (entry.syncTimer) {
      clearInterval(entry.syncTimer)
      entry.syncTimer = undefined
    }
  }

  private cleanLine(line: string, token?: string): string {
    const clean = stripVTControlCharacters(line).replace(/\r/g, '')
    return sanitizeCliLogLine(token ? clean.replaceAll(token, '[REDACTED]') : clean)
  }

  private log(entry: ActiveRun, line: string): void {
    if (entry.stopRequested || this.active.get(entry.info.canvasId) !== entry) return
    const clean = this.cleanLine(line, entry.mcpToken)
    if (clean.trim()) this.hooks?.onLog({ ...entry.info }, clean)
  }

  private finish(entry: ActiveRun, status: CliRunInfo['status'], code: number | null, error?: string): void {
    const { info } = entry
    this.clearSyncTimer(entry)
    if (this.active.get(info.canvasId) !== entry) return
    if (entry.stopRequested) {
      status = 'stopped'
      error = undefined
    }
    this.active.delete(info.canvasId)
    if (this.active.size === 0) this.closeThreadSyncDb()
    const message = error ? this.cleanLine(error.replace(/\r?\n/g, ' '), entry.mcpToken) : undefined
    this.publishSettled(info, status, code, message)
  }

  private publishSettled(info: CliRunInfo, status: CliRunInfo['status'], exitCode: number | null, error?: string): void {
    const settled: CliRunInfo = { ...info, status, exitCode, endedAt: Date.now(), ...(error ? { error } : {}) }
    this.lastSettled.set(info.canvasId, settled)
    if (error) this.hooks?.onLog({ ...settled }, sanitizeCliLogLine(`[error] ${error}`))
    this.hooks?.onStatus({ ...settled })
    this.hooks?.onCleanup?.({ ...settled })
  }

  private stopEntry(entry: ActiveRun, sync: boolean): void {
    const { child } = entry
    entry.stopRequested = true
    this.clearSyncTimer(entry)
    const pid = child.pid
    const killChild = (): void => {
      try { child.kill('SIGKILL') } catch {}
    }

    if (!pid) {
      killChild()
    } else if (process.platform !== 'win32') {
      try { process.kill(-pid, 'SIGKILL') } catch { killChild() }
    } else {
      const args = ['/PID', String(pid), '/T', '/F']
      const options = { shell: false, windowsHide: true, stdio: 'ignore' } as const
      try {
        if (sync) {
          execFileSync('taskkill', args, options)
        } else {
          const killer = spawn('taskkill', args, options)
          killer.on('error', killChild)
          killer.on('exit', (code) => { if (code !== 0) killChild() })
          killer.unref()
        }
      } catch {
        killChild()
      }
    }
    if (sync) this.finish(entry, 'stopped', child.exitCode)
  }
}
