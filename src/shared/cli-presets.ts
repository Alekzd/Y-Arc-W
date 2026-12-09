import type { ID } from './types.ts'
import type { WorkRunStatus } from './work.ts'

export type CliOutputMode = 'text' | 'stream-json'
export type CliMcpInjection = 'env' | 'claude-json-file' | 'none'

export interface CliPreset {
  id: string
  label: string
  enabled: boolean
  command: string
  argsTemplate: string[]
  mcpInjection: CliMcpInjection
  env?: Record<string, string>
  outputMode: CliOutputMode
  /** Agent alias shown in live presence UI. */
  instanceAlias?: string
}

export interface CliPresetsConfig {
  version: 1
  defaultPresetId: string
  presets: CliPreset[]
}

export interface CliRunRequest {
  presetId: string
  prompt: string
  attachedTabIds?: ID[]
  nodeId?: ID
}

export interface CliRunInfo {
  runId: string
  canvasId: ID
  profileId: ID
  nodeId: ID
  presetId: string
  presetLabel: string
  instanceAlias?: string
  status: WorkRunStatus
  startedAt: number
  endedAt?: number
  pid?: number
  exitCode?: number | null
  error?: string
}

export type AgyActivityState = 'working' | 'review' | 'done' | 'idle' | 'blocked'

export interface AgyInstanceActivity {
  /** e.g. 'agy1', 'agy2', 'agy3', 'agy4', 'agy5' or custom preset id */
  alias: string
  workerName: string
  instanceId?: string
  source: 'cluster-bus' | 'cli-runner'
  status: AgyActivityState
  runId: string
  runTitle: string
  taskId?: string
  taskTitle?: string
  channel?: string
  ownedPaths: string[]
  workspace?: string
  canvasId?: ID
  nodeId?: ID
  updatedAt: number
}

export interface ClusterActivitySnapshot {
  updatedAt: number
  activeRunId?: string
  activeRunTitle?: string
  instances: AgyInstanceActivity[]
  /** Active records before alias deduplication, used to assign agents to individual Work canvases. */
  workInstances?: AgyInstanceActivity[]
}

export const CLI_MAX_LOG_LINES = 80
export const CLI_MAX_LOG_LINE_CHARS = 500
export const CLI_MAX_PROMPT_CHARS = 16_000

function accountSwitcherArg(homeDir?: string): string {
  const clean = homeDir?.trim().replace(/[\\/]+$/, '')
  if (!clean) return '~/.gemini/account_switcher.py'
  const sep = clean.includes('\\') ? '\\' : '/'
  return `${clean}${sep}.gemini${sep}account_switcher.py`
}

function makeAgyPreset(slot: number, enabled: boolean, homeDir?: string): CliPreset {
  const alias = `agy${slot}`
  return {
    id: `agy-${slot}`,
    label: `Antigravity CLI (${alias})`,
    enabled,
    command: 'python',
    argsTemplate: [accountSwitcherArg(homeDir), 'launch', String(slot), 'antigravity-cli', '-p', '{{prompt}}', '--output-format', 'stream-json'],
    mcpInjection: 'env',
    env: {
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      YARC_MCP_URL: '{{mcpUrl}}',
      YARC_MCP_TOKEN: '{{mcpToken}}',
      YARC_WORK_CANVAS_ID: '{{canvasId}}'
    },
    outputMode: 'stream-json',
    instanceAlias: alias
  }
}

export function defaultCliPresetsConfig(homeDir?: string): CliPresetsConfig {
  return {
    version: 1,
    defaultPresetId: 'agy-1',
    presets: [
      makeAgyPreset(1, true, homeDir),
      makeAgyPreset(2, true, homeDir),
      makeAgyPreset(3, true, homeDir),
      makeAgyPreset(4, true, homeDir),
      makeAgyPreset(5, true, homeDir),
      {
        id: 'claude-code',
        label: 'Claude Code (Template)',
        enabled: false,
        command: 'claude',
        argsTemplate: ['-p', '{{prompt}}', '--verbose', '--output-format', 'stream-json', '--mcp-config', '{{mcpConfigFile}}'],
        mcpInjection: 'claude-json-file',
        env: {
          YARC_MCP_URL: '{{mcpUrl}}',
          YARC_MCP_TOKEN: '{{mcpToken}}',
          YARC_WORK_CANVAS_ID: '{{canvasId}}'
        },
        outputMode: 'stream-json',
        instanceAlias: 'claude'
      },
      {
        id: 'codex-cli',
        label: 'Codex CLI (Template)',
        enabled: false,
        command: 'codex',
        argsTemplate: ['exec', '{{prompt}}'],
        mcpInjection: 'env',
        env: {
          YARC_MCP_URL: '{{mcpUrl}}',
          YARC_MCP_TOKEN: '{{mcpToken}}',
          YARC_WORK_CANVAS_ID: '{{canvasId}}'
        },
        outputMode: 'text',
        instanceAlias: 'codex'
      },
      {
        id: 'opencode',
        label: 'OpenCode CLI (Template)',
        enabled: false,
        command: 'opencode',
        argsTemplate: ['run', '{{prompt}}'],
        mcpInjection: 'env',
        env: {
          YARC_MCP_URL: '{{mcpUrl}}',
          YARC_MCP_TOKEN: '{{mcpToken}}',
          YARC_WORK_CANVAS_ID: '{{canvasId}}'
        },
        outputMode: 'text',
        instanceAlias: 'opencode'
      }
    ]
  }
}

export function universalCliPresetTemplates(): CliPreset[] {
  return [
    {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      enabled: false,
      command: 'gemini',
      argsTemplate: ['-p', '{{prompt}}'],
      mcpInjection: 'env',
      env: {
        YARC_MCP_URL: '{{mcpUrl}}',
        YARC_MCP_TOKEN: '{{mcpToken}}',
        YARC_WORK_CANVAS_ID: '{{canvasId}}'
      },
      outputMode: 'text',
      instanceAlias: 'gemini'
    },
    {
      id: 'ollama-cli',
      label: 'Ollama CLI (Local)',
      enabled: false,
      command: 'ollama',
      argsTemplate: ['run', 'llama3.2', '{{prompt}}'],
      mcpInjection: 'none',
      outputMode: 'text',
      instanceAlias: 'ollama'
    }
  ]
}

export function universalCliPresetsConfig(homeDir?: string): CliPresetsConfig {
  const base = defaultCliPresetsConfig(homeDir)
  return {
    ...base,
    presets: [...base.presets, ...universalCliPresetTemplates()]
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateCliPreset(raw: unknown): CliPreset | null {
  if (!isObject(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const label = typeof raw.label === 'string' ? raw.label.trim() : ''
  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  if (!id || !label || !command) return null
  if (!Array.isArray(raw.argsTemplate) || !raw.argsTemplate.every((a) => typeof a === 'string')) return null
  const mcpInjection: CliMcpInjection =
    raw.mcpInjection === 'claude-json-file' || raw.mcpInjection === 'none' ? raw.mcpInjection : 'env'
  const outputMode: CliOutputMode = raw.outputMode === 'stream-json' ? 'stream-json' : 'text'
  let env: Record<string, string> | undefined
  if (isObject(raw.env)) {
    env = {}
    for (const [k, v] of Object.entries(raw.env)) {
      if (typeof v === 'string' && k.trim()) env[k.trim()] = v
    }
  }
  const instanceAlias = typeof raw.instanceAlias === 'string' && raw.instanceAlias.trim() ? raw.instanceAlias.trim() : undefined
  return {
    id,
    label,
    enabled: Boolean(raw.enabled),
    command,
    argsTemplate: raw.argsTemplate.slice(0, 64),
    mcpInjection,
    env,
    outputMode,
    instanceAlias
  }
}

export function normalizeCliPresetsConfig(raw: unknown): CliPresetsConfig {
  const fallback = defaultCliPresetsConfig()
  if (!isObject(raw) || !Array.isArray(raw.presets)) return fallback
  const seen = new Set<string>()
  const presets: CliPreset[] = []
  for (const item of raw.presets) {
    const valid = validateCliPreset(item)
    if (!valid || seen.has(valid.id)) continue
    seen.add(valid.id)
    presets.push(valid)
  }
  if (presets.length === 0) return fallback
  const requestedDefault = typeof raw.defaultPresetId === 'string' ? raw.defaultPresetId.trim() : ''
  const defaultPresetId = presets.some((p) => p.id === requestedDefault)
    ? requestedDefault
    : (presets.find((p) => p.enabled)?.id ?? presets[0].id)
  return { version: 1, defaultPresetId, presets }
}

/** Substitute {{key}} placeholders safely in a single arg/env value (never via shell interpolation). */
export function renderCliTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => (key in vars ? vars[key] : ''))
}

function truncateUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  let end = maxChars
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return text.slice(0, end)
}

function stripAnsiAndCr(line: string): string {
  // eslint-disable-next-line no-control-regex
  return line
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '')
    .trimEnd()
}

/** Strip ANSI escape sequences and bound a log line cleanly. */
export function sanitizeCliLogLine(line: string): string {
  const clean = stripAnsiAndCr(line)
  if (clean.length <= CLI_MAX_LOG_LINE_CHARS) return clean
  return `${truncateUtf16Safe(clean, CLI_MAX_LOG_LINE_CHARS - 3)}...`
}

function extractContentText(content: unknown[]): string {
  const parts: string[] = []
  for (const item of content) {
    if (!isObject(item)) continue
    if (typeof item.text === 'string' && item.text.trim()) {
      parts.push(item.text)
    } else if (item.type === 'tool_use' && typeof item.name === 'string' && item.name.trim()) {
      parts.push(`[tool_use] ${item.name}`)
    }
  }
  return parts.join(' ')
}

/** Extract a concise human-readable line from stream-json NDJSON (agy.exe / claude-code). */
export function parseStreamJsonLine(rawLine: string): string | null {
  const trimmed = stripAnsiAndCr(rawLine).trim()
  if (!trimmed) return null
  if (!trimmed.startsWith('{')) return sanitizeCliLogLine(trimmed)
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>
    if (typeof obj.text === 'string' && obj.text.trim()) return sanitizeCliLogLine(obj.text)
    if (typeof obj.result === 'string' && obj.result.trim()) return sanitizeCliLogLine(obj.result)
    if (typeof obj.message === 'string' && obj.message.trim()) return sanitizeCliLogLine(obj.message)
    if (isObject(obj.delta) && typeof obj.delta.text === 'string' && obj.delta.text.trim()) {
      return sanitizeCliLogLine(obj.delta.text)
    }
    if (isObject(obj.message) && Array.isArray(obj.message.content)) {
      const contentText = extractContentText(obj.message.content)
      if (contentText.trim()) return sanitizeCliLogLine(contentText)
    }
    if (Array.isArray(obj.content)) {
      const contentText = extractContentText(obj.content)
      if (contentText.trim()) return sanitizeCliLogLine(contentText)
    }
    if (typeof obj.type === 'string') {
      const name = typeof obj.tool === 'string' ? obj.tool : typeof obj.name === 'string' ? obj.name : ''
      if (name) return sanitizeCliLogLine(`[${obj.type}] ${name}`)
      if (obj.type === 'error' && typeof obj.error === 'string') return sanitizeCliLogLine(`[error] ${obj.error}`)
    }
    return null
  } catch {
    return sanitizeCliLogLine(trimmed)
  }
}
