import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import type { DetectedCliTool, ProviderEnvironmentReport } from '../../shared/api-providers.ts'
import {
  CLI_MAX_PROMPT_CHARS,
  defaultCliPresetsConfig,
  normalizeCliPresetsConfig,
  parseStreamJsonLine,
  renderCliTemplate,
  sanitizeCliLogLine,
  universalCliPresetsConfig,
  type CliPreset,
  type CliPresetsConfig,
  type CliRunInfo
} from '../../shared/cli-presets.ts'
import type { ID } from '../../shared/types.ts'
import { writeFileAtomic } from './atomic-file.ts'

export interface CliRunnerEnvOptions {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

export interface CliRunnerHooks {
  onLog: (run: CliRunInfo, line: string) => void
  onStatus: (run: CliRunInfo) => void
  onCleanup?: (run: CliRunInfo) => void
}

export interface CliStartInput {
  canvasId: ID
  profileId: ID
  nodeId: ID
  presetId: string
  prompt: string
  mcpUrl: string
  mcpToken: string
  cwd?: string
}

interface ActiveCliEntry {
  run: CliRunInfo
  child: ChildProcess
  preset: CliPreset
  mcpToken: string
  tempMcpFile?: string
  stopRequested: boolean
  settled: boolean
  stdoutBuf: string
  stderrBuf: string
}

const MAX_LINE_BUF_CHARS = 64 * 1024
const STALE_MCP_AGE_MS = 2 * 60 * 60 * 1000

export const CLI_MAX_PRESETS = 32
export const CLI_MAX_ARGS = 64
export const CLI_MAX_ENV_ENTRIES = 32
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const FORBIDDEN_ENV_KEYS = new Set([
  'NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'NODE_PATH'
])

/** Strict validation for renderer-supplied preset configs. Throws on any violation. */
export function assertSafePresetsConfig(config: unknown): void {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error('Invalid CLI presets payload')
  }
  const presets = (config as { presets?: unknown }).presets
  if (!Array.isArray(presets)) throw new Error('Invalid CLI presets payload: presets must be an array')
  if (presets.length > CLI_MAX_PRESETS) throw new Error(`Too many CLI presets (max ${CLI_MAX_PRESETS})`)
  for (const raw of presets) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('Invalid CLI preset entry')
    }
    const p = raw as Record<string, unknown>
    if (typeof p.command !== 'string' || CONTROL_CHARS.test(p.command)) {
      throw new Error('CLI preset command contains control characters or is not a string')
    }
    if (p.argsTemplate !== undefined) {
      if (!Array.isArray(p.argsTemplate)) throw new Error('CLI preset argsTemplate must be an array')
      if (p.argsTemplate.length > CLI_MAX_ARGS) throw new Error(`CLI preset has too many args (max ${CLI_MAX_ARGS})`)
      for (const a of p.argsTemplate) {
        if (typeof a !== 'string' || CONTROL_CHARS.test(a)) {
          throw new Error('CLI preset argsTemplate contains control characters or non-string values')
        }
      }
    }
    if (p.env !== undefined) {
      if (typeof p.env !== 'object' || p.env === null || Array.isArray(p.env)) {
        throw new Error('CLI preset env must be an object')
      }
      const entries = Object.entries(p.env as Record<string, unknown>)
      if (entries.length > CLI_MAX_ENV_ENTRIES) throw new Error(`CLI preset has too many env entries (max ${CLI_MAX_ENV_ENTRIES})`)
      for (const [k, v] of entries) {
        if (typeof v !== 'string' || CONTROL_CHARS.test(k) || CONTROL_CHARS.test(v)) {
          throw new Error('CLI preset env contains control characters or non-string values')
        }
        const key = k.trim().toUpperCase()
        if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error(`CLI preset env key is invalid: ${k}`)
        if (FORBIDDEN_ENV_KEYS.has(key) || key.startsWith('LD_') || key.startsWith('DYLD_')) {
          throw new Error(`CLI preset env override is not allowed: ${k}`)
        }
      }
    }
  }
}

function redactToken(text: string, token: string): string {
  if (!token) return text
  return text.replaceAll(token, '[REDACTED]')
}

function expandHomePrefix(value: string, homeDir: string): string {
  if (value === '~') return homeDir
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return join(homeDir, value.slice(2))
  }
  return value
}

function isExistingFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile()
  } catch {
    return false
  }
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  if (!isExistingFile(filePath)) return false
  if (platform === 'win32') return true
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function findExecutableOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const clean = command.trim()
  if (!clean) return undefined
  const pathEnv = platform === 'win32' ? (env.PATH ?? env.Path ?? '') : (env.PATH ?? '')
  const sep = platform === 'win32' ? ';' : ':'
  const pathDirs = pathEnv
    .split(sep)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)

  if (platform === 'win32') {
    const rawPathext = env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD'
    const pathext = [...new Set(rawPathext.split(';').map((e) => e.trim().toLowerCase()).filter(Boolean))]
    const ext = extname(clean).toLowerCase()
    const tryBase = (base: string): string | undefined => {
      if (ext && isExistingFile(base)) return base
      for (const e of pathext) {
        if (isExistingFile(base + e)) return base + e
      }
      if (!ext && isExistingFile(base)) return base
      return undefined
    }
    if (clean.includes('\\') || clean.includes('/')) return tryBase(clean)
    for (const dir of pathDirs) {
      const hit = tryBase(join(dir, clean))
      if (hit) return hit
    }
    return undefined
  }

  if (clean.includes('/')) {
    return isExecutableFile(clean, platform) ? clean : undefined
  }
  for (const dir of pathDirs) {
    const candidate = join(dir, clean)
    if (isExecutableFile(candidate, platform)) return candidate
  }
  return undefined
}

const STANDARD_CLI_TOOLS: readonly {
  id: string
  label: string
  command: string
  presetId: string
  installHint: string
}[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    command: 'claude',
    presetId: 'claude-code',
    installHint: 'npm install -g @anthropic-ai/claude-code'
  },
  {
    id: 'codex-cli',
    label: 'Codex CLI',
    command: 'codex',
    presetId: 'codex-cli',
    installHint: 'npm install -g @openai/codex'
  },
  {
    id: 'opencode',
    label: 'OpenCode CLI',
    command: 'opencode',
    presetId: 'opencode',
    installHint: 'npm install -g opencode-ai'
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    command: 'gemini',
    presetId: 'gemini-cli',
    installHint: 'npm install -g @google/gemini-cli'
  },
  {
    id: 'ollama-cli',
    label: 'Ollama',
    command: 'ollama',
    presetId: 'ollama-cli',
    installHint: 'https://ollama.com/download'
  }
]

export function resolveWindowsCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string
): { command: string; args: string[] } {
  const pathEnv = env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path ?? ''
  const pathDirs = pathEnv
    .split(';')
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
  const rawPathext = env.PATHEXT ?? process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD'
  const pathext = [...new Set(rawPathext.split(';').map((e) => e.trim().toLowerCase()).filter(Boolean))]

  const findExecutable = (cmd: string): string | undefined => {
    const hasSep = cmd.includes('\\') || cmd.includes('/')
    const ext = extname(cmd).toLowerCase()
    const tryBase = (base: string): string | undefined => {
      if (ext && isExistingFile(base)) return base
      for (const e of pathext) {
        if (isExistingFile(base + e)) return base + e
      }
      if (!ext && isExistingFile(base)) return base
      return undefined
    }
    if (hasSep) {
      const abs = cwd && !/^[a-zA-Z]:[\\/]|^\\\\/.test(cmd) ? resolve(cwd, cmd) : cmd
      return tryBase(abs) ?? tryBase(cmd)
    }
    for (const dir of pathDirs) {
      const hit = tryBase(join(dir, cmd))
      if (hit) return hit
    }
    return undefined
  }

  const resolved = findExecutable(command)
  if (!resolved) return { command, args }

  const resolvedExt = extname(resolved).toLowerCase()
  if (resolvedExt === '.ps1') {
    throw new Error(
      `Cannot launch PowerShell script "${resolved}" without a shell; configure the underlying executable or Node script instead.`
    )
  }
  if (resolvedExt === '.cmd' || resolvedExt === '.bat') {
    const shimText = readFileSync(resolved, 'utf8')
    const shimDir = dirname(resolved)
    let targetJs: string | undefined
    const regex = /["']?(?:%dp0%|%~dp0)[\\/]+([^"'\r\n]+?\.(?:[cm]?js))["']?/gi
    for (const match of shimText.matchAll(regex)) {
      const candidate = resolve(shimDir, match[1].replaceAll('/', '\\'))
      if (isExistingFile(candidate)) {
        targetJs = candidate
        break
      }
    }
    if (!targetJs) {
      throw new Error(
        `Cannot unwrap Windows batch shim "${resolved}" into a Node script without shell execution; configure the target executable or .js script directly.`
      )
    }
    const localNode = join(shimDir, 'node.exe')
    const pathNode = isExistingFile(localNode) ? localNode : findExecutable('node.exe') ?? findExecutable('node')
    if (!pathNode) {
      if (process.versions.electron) {
        throw new Error(
          `Node.js (node.exe) is required on PATH to run npm .cmd CLI shims such as "${resolved}" from packaged YARC Work. Install Node.js or point the preset command directly to an executable.`
        )
      }
      return { command: process.execPath, args: [targetJs, ...args] }
    }
    return { command: pathNode, args: [targetJs, ...args] }
  }

  return { command: resolved, args }
}

export class CliRunner {
  private readonly active = new Map<string, ActiveCliEntry>()
  private readonly lastSettled = new Map<ID, CliRunInfo>()
  private readonly userDataDir: string
  private readonly hooks: CliRunnerHooks
  private readonly envOptions?: CliRunnerEnvOptions

  constructor(userDataDir: string, hooks: CliRunnerHooks, envOptions?: CliRunnerEnvOptions) {
    this.userDataDir = userDataDir
    this.hooks = hooks
    this.envOptions = envOptions
    this.sweepStaleMcpFiles()
  }

  private resolveHomeDir(homeDir?: string): string {
    return homeDir ?? this.envOptions?.homeDir ?? homedir()
  }

  private resolveEnv(): NodeJS.ProcessEnv {
    return this.envOptions?.env ?? process.env
  }

  private resolvePlatform(): NodeJS.Platform {
    return this.envOptions?.platform ?? process.platform
  }

  presetsFilePath(): string {
    return join(this.userDataDir, 'cli-presets.json')
  }

  detectCliTools(t3Available: boolean, homeDir?: string): ProviderEnvironmentReport {
    const home = this.resolveHomeDir(homeDir)
    const env = this.resolveEnv()
    const platform = this.resolvePlatform()
    const cliTools: DetectedCliTool[] = STANDARD_CLI_TOOLS.map((spec) => {
      const resolvedPath = findExecutableOnPath(spec.command, env, platform)
      return {
        id: spec.id,
        label: spec.label,
        command: spec.command,
        installed: Boolean(resolvedPath),
        ...(resolvedPath ? { resolvedPath } : {}),
        installHint: spec.installHint,
        presetId: spec.presetId
      }
    })
    const accountSwitcherPath = join(home, '.gemini', 'account_switcher.py')
    const hasAccountSwitcher = isExistingFile(accountSwitcherPath)
    cliTools.push({
      id: 'antigravity-cli',
      label: 'Antigravity CLI',
      command: 'account_switcher.py',
      installed: hasAccountSwitcher,
      ...(hasAccountSwitcher ? { resolvedPath: accountSwitcherPath } : {}),
      installHint: 'Requires ~/.gemini/account_switcher.py',
      presetId: 'agy-1'
    })
    return {
      t3Available,
      cliTools,
      checkedAt: Date.now()
    }
  }

  createInitialPresetsForEnvironment(homeDir?: string): CliPresetsConfig {
    const home = this.resolveHomeDir(homeDir)
    const report = this.detectCliTools(false, home)
    const installedByPreset = new Map<string, boolean>()
    for (const tool of report.cliTools) {
      if (tool.presetId) installedByPreset.set(tool.presetId, tool.installed)
    }
    const hasAccountSwitcher = report.cliTools.some((tool) => tool.id === 'antigravity-cli' && tool.installed)
    const base = universalCliPresetsConfig(home)
    const presets: CliPreset[] = base.presets.map((preset) => {
      if (preset.id.startsWith('agy-')) {
        return {
          ...preset,
          enabled: hasAccountSwitcher ? preset.enabled : false
        }
      }
      if (installedByPreset.has(preset.id)) {
        return {
          ...preset,
          enabled: Boolean(installedByPreset.get(preset.id))
        }
      }
      return preset
    })

    if (hasAccountSwitcher) {
      return {
        version: 1,
        defaultPresetId: 'agy-1',
        presets
      }
    }

    const firstInstalledStandard = STANDARD_CLI_TOOLS.find((spec) => installedByPreset.get(spec.presetId))?.presetId
    return {
      version: 1,
      defaultPresetId: firstInstalledStandard ?? 'claude-code',
      presets
    }
  }

  loadPresets(): CliPresetsConfig {
    const file = this.presetsFilePath()
    mkdirSync(this.userDataDir, { recursive: true })
    const home = this.resolveHomeDir()
    if (!existsSync(file)) {
      const initial = this.createInitialPresetsForEnvironment(home)
      writeFileAtomic(file, `${JSON.stringify(initial, null, 2)}\n`)
      return initial
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      const config = normalizeCliPresetsConfig(parsed)
      const migrated = this.backfillAgy5Preset(config, home)
      if (migrated) {
        writeFileAtomic(file, `${JSON.stringify(migrated, null, 2)}\n`)
        return migrated
      }
      return config
    } catch {
      return this.createInitialPresetsForEnvironment(home)
    }
  }

  private backfillAgy5Preset(config: CliPresetsConfig, homeDir: string): CliPresetsConfig | null {
    if (config.presets.some((p) => p.id === 'agy-5')) return null
    const agyPresets = config.presets.filter(
      (p) => /^agy-[1-4]$/.test(p.id) && p.argsTemplate.some((arg) => arg.includes('account_switcher.py'))
    )
    if (agyPresets.length === 0) return null
    const templatePreset = agyPresets[agyPresets.length - 1]
    const existingSwitcherArg = templatePreset.argsTemplate.find((arg) => arg.includes('account_switcher.py'))
    const anyAgyEnabled = agyPresets.some((p) => p.enabled)
    const defaultAgy5 = defaultCliPresetsConfig(homeDir).presets.find((p) => p.id === 'agy-5')
    if (!defaultAgy5) return null
    const agy5: CliPreset = {
      ...defaultAgy5,
      enabled: anyAgyEnabled,
      argsTemplate: existingSwitcherArg
        ? defaultAgy5.argsTemplate.map((arg) => (arg.includes('account_switcher.py') ? existingSwitcherArg : arg))
        : defaultAgy5.argsTemplate
    }
    let lastAgyIndex = -1
    for (let i = 0; i < config.presets.length; i++) {
      if (config.presets[i].id.startsWith('agy-')) lastAgyIndex = i
    }
    const presets = [...config.presets]
    presets.splice(lastAgyIndex + 1, 0, agy5)
    return { ...config, presets }
  }

  savePresets(config: CliPresetsConfig): CliPresetsConfig {
    assertSafePresetsConfig(config)
    const normalized = normalizeCliPresetsConfig(config)
    mkdirSync(this.userDataDir, { recursive: true })
    writeFileAtomic(this.presetsFilePath(), `${JSON.stringify(normalized, null, 2)}\n`)
    return normalized
  }

  async openPresetsFile(): Promise<string> {
    this.loadPresets()
    const file = this.presetsFilePath()
    const electronMod = (await import('electron')) as {
      shell?: { openPath?: (targetPath: string) => Promise<string> }
    }
    if (typeof electronMod.shell?.openPath === 'function') {
      return electronMod.shell.openPath(file)
    }
    throw new Error('Electron shell.openPath is unavailable')
  }

  start(input: CliStartInput): CliRunInfo {
    const existing = this.activeRunForCanvas(input.canvasId)
    if (existing) {
      throw new Error(`CLI run already active for canvas ${input.canvasId}`)
    }

    this.lastSettled.delete(input.canvasId)

    const prompt = input.prompt.slice(0, CLI_MAX_PROMPT_CHARS)
    if (!prompt.trim()) {
      throw new Error('CLI prompt must not be empty')
    }

    const config = this.loadPresets()
    const preset = config.presets.find((p) => p.id === input.presetId)
    if (!preset) {
      throw new Error(`Unknown CLI preset: ${input.presetId}`)
    }
    if (!preset.enabled) {
      throw new Error(`CLI preset "${preset.label}" is disabled`)
    }

    const runId = randomUUID()
    let tempMcpFile: string | undefined
    const needsMcpFile =
      preset.mcpInjection === 'claude-json-file' || preset.argsTemplate.some((arg) => arg.includes('{{mcpConfigFile}}'))

    if (needsMcpFile && preset.mcpInjection !== 'none') {
      tempMcpFile = join(tmpdir(), `yarc-mcp-${runId}.json`)
      const mcpConfig = input.mcpUrl.trim()
        ? {
            mcpServers: {
              yarc: {
                type: 'http',
                url: input.mcpUrl,
                headers: {
                  Authorization: `Bearer ${input.mcpToken}`
                }
              }
            }
          }
        : { mcpServers: {} }
      writeFileSync(tempMcpFile, JSON.stringify(mcpConfig, null, 2), { encoding: 'utf8', mode: 0o600 })
    }

    const home = this.resolveHomeDir()
    const templateVars: Record<string, string> = {
      prompt,
      mcpUrl: preset.mcpInjection === 'none' ? '' : input.mcpUrl,
      mcpToken: preset.mcpInjection === 'none' ? '' : input.mcpToken,
      canvasId: input.canvasId,
      profileId: input.profileId,
      nodeId: input.nodeId,
      mcpConfigFile: tempMcpFile ?? '',
      homeDir: home
    }

    const command = expandHomePrefix(renderCliTemplate(preset.command, templateVars), home)
    const args = preset.argsTemplate.map((arg) => expandHomePrefix(renderCliTemplate(arg, templateVars), home))
    const env: NodeJS.ProcessEnv = { ...this.resolveEnv() }
    if (preset.env) {
      for (const [key, val] of Object.entries(preset.env)) {
        if (preset.mcpInjection === 'none' && (val.includes('{{mcpUrl}}') || val.includes('{{mcpToken}}'))) {
          continue
        }
        env[key] = renderCliTemplate(val, templateVars)
      }
    }

    const run: CliRunInfo = {
      runId,
      canvasId: input.canvasId,
      profileId: input.profileId,
      nodeId: input.nodeId,
      presetId: preset.id,
      presetLabel: preset.label,
      instanceAlias: preset.instanceAlias,
      status: 'running',
      startedAt: Date.now()
    }

    let child: ChildProcess
    try {
      const platform = this.resolvePlatform()
      const resolved =
        platform === 'win32' ? resolveWindowsCommand(command, args, env, input.cwd) : { command, args }
      child = spawn(resolved.command, resolved.args, {
        cwd: input.cwd,
        env,
        shell: false,
        detached: platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      this.removeTempFile(tempMcpFile)
      const failedRun: CliRunInfo = {
        ...run,
        status: 'error',
        endedAt: Date.now(),
        exitCode: null,
        error: redactToken(err instanceof Error ? err.message : String(err), input.mcpToken)
      }
      this.lastSettled.set(input.canvasId, failedRun)
      this.hooks.onStatus(failedRun)
      this.hooks.onCleanup?.(failedRun)
      throw new Error(failedRun.error || 'Failed to spawn CLI process')
    }

    if (child.pid !== undefined) {
      run.pid = child.pid
    }

    const entry: ActiveCliEntry = {
      run,
      child,
      preset,
      mcpToken: input.mcpToken,
      tempMcpFile,
      stopRequested: false,
      settled: false,
      stdoutBuf: '',
      stderrBuf: ''
    }

    this.active.set(runId, entry)
    this.hooks.onStatus({ ...entry.run })

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      entry.stdoutBuf = this.consumeChunk(entry, entry.stdoutBuf + chunk)
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      entry.stderrBuf = this.consumeChunk(entry, entry.stderrBuf + chunk)
    })

    child.on('error', (err) => {
      const msg = redactToken(err.message, entry.mcpToken)
      entry.run.error = msg
      this.emitFormattedLine(entry, `[error] ${msg}`)
      this.finalizeEntry(entry, 'error', null)
    })

    child.on('close', (code, signal) => {
      if (entry.settled) {
        entry.stdoutBuf = ''
        entry.stderrBuf = ''
        return
      }
      if (entry.stdoutBuf) {
        this.emitFormattedLine(entry, entry.stdoutBuf)
        entry.stdoutBuf = ''
      }
      if (entry.stderrBuf) {
        this.emitFormattedLine(entry, entry.stderrBuf)
        entry.stderrBuf = ''
      }
      if (entry.stopRequested) {
        this.finalizeEntry(entry, 'stopped', code ?? null)
        return
      }
      if (code === 0) {
        this.finalizeEntry(entry, 'done', 0)
        return
      }
      if (!entry.run.error) {
        entry.run.error = signal ? `Terminated by signal ${signal}` : `Exited with code ${code ?? 'unknown'}`
      }
      this.finalizeEntry(entry, 'error', code ?? null)
    })

    return { ...entry.run }
  }

  stop(canvasIdOrRunId: string): boolean {
    const entry = this.findEntry(canvasIdOrRunId)
    if (!entry || entry.settled) return false
    entry.stopRequested = true
    this.killProcessTree(entry.child)
    this.finalizeEntry(entry, 'stopped', null)
    return true
  }

  stopAll(opts?: { sync?: boolean }): void {
    const sync = opts?.sync === true
    for (const entry of [...this.active.values()]) {
      if (entry.settled) continue
      entry.stopRequested = true
      this.killProcessTree(entry.child, sync)
      this.finalizeEntry(entry, 'stopped', null)
    }
    this.active.clear()
  }

  getRun(canvasId: ID): CliRunInfo | null {
    const active = this.activeRunForCanvas(canvasId)
    if (active) return active
    const settled = this.lastSettled.get(canvasId)
    return settled ? { ...settled } : null
  }

  clearCanvas(canvasId: ID): void {
    this.lastSettled.delete(canvasId)
  }

  activeRunForCanvas(canvasId: ID): CliRunInfo | undefined {
    for (const entry of this.active.values()) {
      if (!entry.settled && entry.run.canvasId === canvasId) {
        return { ...entry.run }
      }
    }
    return undefined
  }

  listActiveRuns(): CliRunInfo[] {
    const runs: CliRunInfo[] = []
    for (const entry of this.active.values()) {
      if (!entry.settled) runs.push({ ...entry.run })
    }
    return runs
  }

  runningCanvasIds(): ID[] {
    return [...new Set(this.listActiveRuns().filter((r) => r.status === 'running').map((r) => r.canvasId))]
  }

  private findEntry(canvasIdOrRunId: string): ActiveCliEntry | undefined {
    const byRunId = this.active.get(canvasIdOrRunId)
    if (byRunId) return byRunId
    for (const entry of this.active.values()) {
      if (entry.run.canvasId === canvasIdOrRunId) return entry
    }
    return undefined
  }

  private consumeChunk(entry: ActiveCliEntry, combined: string): string {
    const lines = combined.split('\n')
    let remainder = lines.pop() ?? ''
    for (const line of lines) {
      this.emitFormattedLine(entry, line)
    }
    if (remainder.length > MAX_LINE_BUF_CHARS) {
      if (remainder.includes('\r')) {
        const crParts = remainder.split('\r')
        remainder = crParts[crParts.length - 1] ?? ''
      }
      if (remainder.length > MAX_LINE_BUF_CHARS) {
        this.emitFormattedLine(entry, remainder.slice(0, MAX_LINE_BUF_CHARS))
        remainder = ''
      }
    }
    return remainder
  }

  private emitFormattedLine(entry: ActiveCliEntry, rawLine: string): void {
    const redactedRaw = redactToken(rawLine, entry.mcpToken)
    const parsed =
      entry.preset.outputMode === 'stream-json' ? parseStreamJsonLine(redactedRaw) : sanitizeCliLogLine(redactedRaw)
    if (!parsed) return
    const safeLine = redactToken(parsed, entry.mcpToken)
    if (!safeLine.trim()) return
    this.hooks.onLog({ ...entry.run }, safeLine)
  }

  private finalizeEntry(entry: ActiveCliEntry, status: CliRunInfo['status'], exitCode: number | null): void {
    if (entry.settled) return
    entry.settled = true
    try {
      entry.run.status = status
      entry.run.endedAt = Date.now()
      entry.run.exitCode = exitCode
      this.active.delete(entry.run.runId)
    } finally {
      this.removeTempFile(entry.tempMcpFile)
      entry.tempMcpFile = undefined
    }
    const snapshot = { ...entry.run }
    this.lastSettled.set(entry.run.canvasId, snapshot)
    this.hooks.onStatus(snapshot)
    this.hooks.onCleanup?.(snapshot)
  }

  private removeTempFile(filePath: string | undefined): void {
    if (!filePath) return
    try {
      rmSync(filePath, { force: true })
    } catch {}
  }

  private sweepStaleMcpFiles(): void {
    try {
      const dir = tmpdir()
      const cutoff = Date.now() - STALE_MCP_AGE_MS
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.startsWith('yarc-mcp-') || !entry.name.endsWith('.json')) continue
        const full = join(dir, entry.name)
        try {
          if (statSync(full).mtimeMs < cutoff) {
            rmSync(full, { force: true })
          }
        } catch {}
      }
    } catch {}
  }

  private killProcessTree(child: ChildProcess, sync = false): void {
    const pid = child.pid
    if (!pid) {
      try {
        child.kill()
      } catch {}
      return
    }
    if (process.platform === 'win32') {
      if (sync) {
        try {
          execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore'
          })
        } catch {
          try {
            child.kill()
          } catch {}
        }
        return
      }
      try {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          shell: false,
          windowsHide: true,
          stdio: 'ignore'
        })
        killer.on('error', () => {
          try {
            child.kill()
          } catch {}
        })
        killer.unref()
      } catch {
        try {
          child.kill()
        } catch {}
      }
      return
    }
    if (sync) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try {
          child.kill('SIGKILL')
        } catch {}
      }
      return
    }
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      try {
        child.kill('SIGTERM')
      } catch {}
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try {
          child.kill('SIGKILL')
        } catch {}
      }
    }, 1000)
    timer.unref()
  }
}
