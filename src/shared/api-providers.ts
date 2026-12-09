import type { ID } from './types.ts'

export type DirectApiKind = 'openai-compatible' | 'anthropic' | 'gemini' | 'ollama'

export interface ApiProviderConfig {
  id: string
  label: string
  kind: DirectApiKind
  enabled: boolean
  baseUrl: string
  model: string
  /** Read-only summary sent to renderer; raw secret never leaves main process. */
  hasApiKey?: boolean
  apiKeyHint?: string
  systemPrompt?: string
}

export interface ApiProviderUpsertInput {
  id?: string
  label: string
  kind: DirectApiKind
  enabled: boolean
  baseUrl: string
  model: string
  /** Pass non-empty string to set/replace key, empty string to clear, undefined to keep existing key. */
  apiKey?: string
  systemPrompt?: string
}

export interface ApiProvidersSnapshot {
  defaultProviderId: string
  providers: ApiProviderConfig[]
  encryptionAvailable: boolean
}

export interface ApiRunRequest {
  providerId: string
  prompt: string
  attachedTabIds?: ID[]
  nodeId?: ID
}

export interface DetectedCliTool {
  id: string
  label: string
  command: string
  installed: boolean
  resolvedPath?: string
  installHint: string
  presetId?: string
}

export interface ProviderEnvironmentReport {
  t3Available: boolean
  cliTools: DetectedCliTool[]
  checkedAt: number
}

export const DIRECT_API_DEFAULTS: Record<DirectApiKind, { label: string; baseUrl: string; model: string; requiresKey: boolean }> = {
  'openai-compatible': {
    label: 'OpenAI / Compatible API',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true
  },
  anthropic: {
    label: 'Anthropic Claude API',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-5-20250929',
    requiresKey: true
  },
  gemini: {
    label: 'Google Gemini API',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    requiresKey: true
  },
  ollama: {
    label: 'Ollama (Local HTTP)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    requiresKey: false
  }
}

export function defaultApiProviders(): ApiProviderConfig[] {
  return [
    {
      id: 'openai',
      label: DIRECT_API_DEFAULTS['openai-compatible'].label,
      kind: 'openai-compatible',
      enabled: false,
      baseUrl: DIRECT_API_DEFAULTS['openai-compatible'].baseUrl,
      model: DIRECT_API_DEFAULTS['openai-compatible'].model
    },
    {
      id: 'anthropic',
      label: DIRECT_API_DEFAULTS.anthropic.label,
      kind: 'anthropic',
      enabled: false,
      baseUrl: DIRECT_API_DEFAULTS.anthropic.baseUrl,
      model: DIRECT_API_DEFAULTS.anthropic.model
    },
    {
      id: 'gemini-api',
      label: DIRECT_API_DEFAULTS.gemini.label,
      kind: 'gemini',
      enabled: false,
      baseUrl: DIRECT_API_DEFAULTS.gemini.baseUrl,
      model: DIRECT_API_DEFAULTS.gemini.model
    },
    {
      id: 'ollama-local',
      label: DIRECT_API_DEFAULTS.ollama.label,
      kind: 'ollama',
      enabled: false,
      baseUrl: DIRECT_API_DEFAULTS.ollama.baseUrl,
      model: DIRECT_API_DEFAULTS.ollama.model
    }
  ]
}

export function isValidProviderBaseUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  const parsed = URL.parse(trimmed)
  if (!parsed) return false
  return parsed.protocol === 'https:' || parsed.protocol === 'http:'
}

export function maskApiKeyHint(rawKey: string | undefined): string | undefined {
  const clean = rawKey?.trim()
  if (!clean) return undefined
  if (clean.length <= 6) return '••••'
  return `${clean.slice(0, 3)}…${clean.slice(-4)}`
}
