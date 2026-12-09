import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DIRECT_API_DEFAULTS,
  defaultApiProviders,
  isValidProviderBaseUrl,
  maskApiKeyHint,
  type ApiProviderConfig,
  type ApiProvidersSnapshot,
  type ApiProviderUpsertInput,
  type DirectApiKind
} from '../../shared/api-providers.ts'
import { CLI_MAX_PROMPT_CHARS, sanitizeCliLogLine, type CliRunInfo } from '../../shared/cli-presets.ts'
import type { ID } from '../../shared/types.ts'
import { writeFileAtomic } from './atomic-file.ts'

const VALID_API_KINDS = new Set<DirectApiKind>(['openai-compatible', 'anthropic', 'gemini', 'ollama'])
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_LABEL_CHARS = 120
export const API_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata',
  '[fd00:ec2::254]'
])
const MAX_MODEL_CHARS = 160
const MAX_SYSTEM_PROMPT_CHARS = 8_000
const DEFAULT_SYSTEM_PROMPT =
  'Respond with clear, well-structured Markdown suitable for a YARC Work Canvas note. Be concise, accurate, and directly answer the request.'

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface ApiRunnerOutput {
  text: string
  providerLabel: string
  model: string
}

export interface ApiRunnerHooks {
  onLog: (run: CliRunInfo, line: string) => void
  onStatus: (run: CliRunInfo) => void
  onOutput?: (run: CliRunInfo, output: ApiRunnerOutput) => void
  onCleanup?: (run: CliRunInfo) => void
}

export interface ApiRunnerOptions {
  safeStorage?: SafeStorageLike
  storage?: SafeStorageLike
  timeoutMs?: number
}

export interface ApiStartInput {
  canvasId: ID
  profileId: ID
  nodeId: ID
  providerId: string
  prompt: string
  systemPromptOverride?: string
}

interface StoredApiProvider {
  id: string
  label: string
  kind: DirectApiKind
  enabled: boolean
  baseUrl: string
  model: string
  apiKeyEncrypted?: string
  apiKeyPlain?: string
  apiKeyHint?: string
  systemPrompt?: string
}

interface StoredApiProvidersFile {
  version: 1
  defaultProviderId: string
  providers: StoredApiProvider[]
}

interface ActiveApiEntry {
  run: CliRunInfo
  abortController: AbortController
  stopRequested: boolean
  settled: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDirectApiKind(value: unknown): value is DirectApiKind {
  return typeof value === 'string' && VALID_API_KINDS.has(value as DirectApiKind)
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

/**
 * Validate a provider base URL for outbound requests carrying credentials.
 * Throws a descriptive error (never echoing credentials) when unsafe.
 */
export function assertSafeApiBaseUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('Provider baseUrl is required')
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new Error('Provider baseUrl contains control characters')
  const parsed = URL.parse(raw.trim())
  if (!parsed) throw new Error('Provider baseUrl must be a valid http:// or https:// URL')
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Provider baseUrl must use http:// or https://')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Provider baseUrl must not contain embedded credentials')
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  if (!host) throw new Error('Provider baseUrl has no host')
  if (BLOCKED_METADATA_HOSTS.has(host)) {
    throw new Error('Provider baseUrl targets a blocked cloud metadata endpoint')
  }
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(host)) {
    throw new Error('Provider baseUrl must use https:// unless the host is loopback (localhost, 127.0.0.1, [::1])')
  }
  return parsed
}

/** IPC payload guards: reject non-object / mistyped renderer input before it reaches business logic. */
export function assertApiProviderInput(input: unknown): ApiProviderUpsertInput {
  if (!isRecord(input)) throw new Error('Invalid API provider payload')
  for (const key of ['id', 'label', 'baseUrl', 'model', 'apiKey', 'systemPrompt'] as const) {
    const v = input[key]
    if (v !== undefined && typeof v !== 'string') throw new Error(`Invalid API provider field: ${key}`)
    if (typeof v === 'string' && v.length > 20_000) throw new Error(`API provider field too long: ${key}`)
  }
  return input as unknown as ApiProviderUpsertInput
}

export function assertApiRunRequest<T>(req: unknown): T {
  if (!isRecord(req)) throw new Error('Invalid API run request')
  if (typeof req.providerId !== 'string' || typeof req.prompt !== 'string') {
    throw new Error('Invalid API run request: providerId and prompt must be strings')
  }
  if (req.nodeId !== undefined && typeof req.nodeId !== 'string') throw new Error('Invalid API run request: nodeId')
  if (req.attachedTabIds !== undefined && (!Array.isArray(req.attachedTabIds) || !req.attachedTabIds.every((t) => typeof t === 'string'))) {
    throw new Error('Invalid API run request: attachedTabIds')
  }
  return req as unknown as T
}

export function assertProviderIdArg(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error('Invalid provider id')
  return value
}

function isSafeApiBaseUrl(raw: string): boolean {
  try {
    assertSafeApiBaseUrl(raw)
    return true
  } catch {
    return false
  }
}

function redactSecret(text: string, secret: string): string {
  let safe = text.replace(/([?&](?:key|api_key|apikey|access_token|token)=)[^&\s"'#]+/gi, '$1[REDACTED]')
  if (!secret) return safe
  const encoded = encodeURIComponent(secret)
  safe = safe.replaceAll(secret, '[REDACTED]')
  if (encoded !== secret) safe = safe.replaceAll(encoded, '[REDACTED]')
  return safe
}

async function readBodyCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`Response body exceeds ${maxBytes} bytes limit`)
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new Error(`Response body exceeds ${maxBytes} bytes limit`)
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
  }
  return Buffer.concat(chunks).toString('utf8')
}

function defaultStoredFile(): StoredApiProvidersFile {
  const providers: StoredApiProvider[] = defaultApiProviders().map((p) => ({
    id: p.id,
    label: p.label,
    kind: p.kind,
    enabled: p.enabled,
    baseUrl: normalizeBaseUrl(p.baseUrl),
    model: p.model
  }))
  return {
    version: 1,
    defaultProviderId: providers[0]?.id ?? '',
    providers
  }
}

function sanitizeStoredProvider(raw: unknown): StoredApiProvider | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, MAX_LABEL_CHARS) : ''
  const model = typeof raw.model === 'string' ? raw.model.trim().slice(0, MAX_MODEL_CHARS) : ''
  const baseUrlRaw = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  if (!id || !label || !model || !isDirectApiKind(raw.kind) || !isValidProviderBaseUrl(baseUrlRaw) || !isSafeApiBaseUrl(baseUrlRaw)) return null
  const apiKeyEncrypted =
    typeof raw.apiKeyEncrypted === 'string' && raw.apiKeyEncrypted.trim() ? raw.apiKeyEncrypted.trim() : undefined
  const apiKeyPlain =
    !apiKeyEncrypted && typeof raw.apiKeyPlain === 'string' && raw.apiKeyPlain.trim()
      ? raw.apiKeyPlain.trim()
      : undefined
  const apiKeyHint =
    apiKeyEncrypted || apiKeyPlain
      ? typeof raw.apiKeyHint === 'string' && raw.apiKeyHint.trim()
        ? raw.apiKeyHint.trim()
        : maskApiKeyHint(apiKeyPlain)
      : undefined
  const systemPrompt =
    typeof raw.systemPrompt === 'string' && raw.systemPrompt.trim()
      ? raw.systemPrompt.trim().slice(0, MAX_SYSTEM_PROMPT_CHARS)
      : undefined
  return {
    id,
    label,
    kind: raw.kind,
    enabled: Boolean(raw.enabled),
    baseUrl: normalizeBaseUrl(baseUrlRaw),
    model,
    ...(apiKeyEncrypted ? { apiKeyEncrypted } : {}),
    ...(apiKeyPlain ? { apiKeyPlain } : {}),
    ...(apiKeyHint ? { apiKeyHint } : {}),
    ...(systemPrompt ? { systemPrompt } : {})
  }
}

function normalizeStoredFile(raw: unknown): StoredApiProvidersFile {
  const fallback = defaultStoredFile()
  if (!isRecord(raw) || !Array.isArray(raw.providers)) return fallback
  const seen = new Set<string>()
  const providers: StoredApiProvider[] = []
  for (const item of raw.providers) {
    const clean = sanitizeStoredProvider(item)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)
    providers.push(clean)
  }
  const requestedDefault = typeof raw.defaultProviderId === 'string' ? raw.defaultProviderId.trim() : ''
  const defaultProviderId = providers.some((p) => p.id === requestedDefault)
    ? requestedDefault
    : (providers.find((p) => p.enabled)?.id ?? providers[0]?.id ?? '')
  return {
    version: 1,
    defaultProviderId,
    providers
  }
}

function extractErrorDetail(bodyText: string): string {
  const trimmed = bodyText.trim()
  if (!trimmed) return 'Empty error response'
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isRecord(parsed)) {
      if (isRecord(parsed.error) && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
        return parsed.error.message.trim()
      }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim()
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim()
      }
    }
  } catch {}
  return trimmed.slice(0, 300)
}

function extractTextFromOpenAiPayload(parsed: unknown): string {
  if (!isRecord(parsed)) return ''
  if (Array.isArray(parsed.choices) && parsed.choices.length > 0 && isRecord(parsed.choices[0])) {
    const choice = parsed.choices[0]
    if (isRecord(choice.message)) {
      if (typeof choice.message.content === 'string') return choice.message.content.trim()
      if (Array.isArray(choice.message.content)) {
        const parts: string[] = []
        for (const item of choice.message.content) {
          if (isRecord(item) && typeof item.text === 'string' && item.text.trim()) parts.push(item.text)
        }
        if (parts.length > 0) return parts.join('\n').trim()
      }
    }
    if (typeof choice.text === 'string') return choice.text.trim()
  }
  if (isRecord(parsed.message) && typeof parsed.message.content === 'string') {
    return parsed.message.content.trim()
  }
  if (typeof parsed.response === 'string') return parsed.response.trim()
  return ''
}

function extractTextFromAnthropicPayload(parsed: unknown): string {
  if (!isRecord(parsed)) return ''
  if (typeof parsed.content === 'string') return parsed.content.trim()
  if (Array.isArray(parsed.content)) {
    const parts: string[] = []
    for (const block of parsed.content) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text)
      }
    }
    return parts.join('\n').trim()
  }
  return ''
}

function extractTextFromGeminiPayload(parsed: unknown): string {
  if (!isRecord(parsed) || !Array.isArray(parsed.candidates)) return ''
  const first = parsed.candidates[0]
  if (!isRecord(first) || !isRecord(first.content) || !Array.isArray(first.content.parts)) return ''
  const parts: string[] = []
  for (const part of first.content.parts) {
    if (isRecord(part) && typeof part.text === 'string' && part.text.trim()) {
      parts.push(part.text)
    }
  }
  return parts.join('\n').trim()
}

export class ApiRunner {
  private readonly active = new Map<string, ActiveApiEntry>()
  private readonly lastSettled = new Map<ID, CliRunInfo>()
  private readonly userDataDir: string
  private readonly hooks: ApiRunnerHooks
  private readonly safeStorage?: SafeStorageLike
  private readonly timeoutMs: number

  constructor(userDataDir: string, hooks: ApiRunnerHooks, options?: ApiRunnerOptions) {
    this.userDataDir = userDataDir
    this.hooks = hooks
    this.safeStorage = options?.safeStorage ?? options?.storage
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  providersFilePath(): string {
    return join(this.userDataDir, 'api-providers.json')
  }

  isEncryptionAvailable(): boolean {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable())
    } catch {
      return false
    }
  }

  private loadStore(): StoredApiProvidersFile {
    const file = this.providersFilePath()
    mkdirSync(this.userDataDir, { recursive: true })
    if (!existsSync(file)) {
      const defaults = defaultStoredFile()
      writeFileAtomic(file, `${JSON.stringify(defaults, null, 2)}\n`)
      return defaults
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      return normalizeStoredFile(parsed)
    } catch {
      return defaultStoredFile()
    }
  }

  private writeStore(store: StoredApiProvidersFile): void {
    mkdirSync(this.userDataDir, { recursive: true })
    writeFileAtomic(this.providersFilePath(), `${JSON.stringify(store, null, 2)}\n`)
    if (process.platform !== 'win32') {
      try {
        chmodSync(this.providersFilePath(), 0o600)
      } catch {}
    }
  }

  private toPublicProvider(stored: StoredApiProvider): ApiProviderConfig {
    const hasApiKey = Boolean(stored.apiKeyEncrypted || stored.apiKeyPlain)
    return {
      id: stored.id,
      label: stored.label,
      kind: stored.kind,
      enabled: stored.enabled,
      baseUrl: stored.baseUrl,
      model: stored.model,
      hasApiKey,
      ...(hasApiKey && stored.apiKeyHint ? { apiKeyHint: stored.apiKeyHint } : {}),
      ...(stored.systemPrompt ? { systemPrompt: stored.systemPrompt } : {})
    }
  }

  private toSnapshot(store: StoredApiProvidersFile): ApiProvidersSnapshot {
    return {
      defaultProviderId: store.defaultProviderId,
      providers: store.providers.map((p) => this.toPublicProvider(p)),
      encryptionAvailable: this.isEncryptionAvailable()
    }
  }

  private resolveApiKey(stored: StoredApiProvider): string {
    if (stored.apiKeyEncrypted) {
      if (!this.isEncryptionAvailable()) {
        throw new Error('OS credential encryption is unavailable; cannot decrypt stored API key')
      }
      try {
        return this.safeStorage!.decryptString(Buffer.from(stored.apiKeyEncrypted, 'base64')).trim()
      } catch {
        throw new Error(`Failed to decrypt stored API key for "${stored.label}"; please re-save the key`)
      }
    }
    return stored.apiKeyPlain?.trim() ?? ''
  }

  listProviders(): ApiProvidersSnapshot {
    return this.toSnapshot(this.loadStore())
  }

  saveProvider(input: ApiProviderUpsertInput): ApiProvidersSnapshot {
    if (!isRecord(input)) {
      throw new Error('Invalid API provider payload')
    }
    if (!isDirectApiKind(input.kind)) {
      throw new Error(`Unsupported API provider kind: ${String(input.kind)}`)
    }
    const label = typeof input.label === 'string' ? input.label.trim().slice(0, MAX_LABEL_CHARS) : ''
    if (!label) {
      throw new Error('Provider label is required')
    }
    const baseUrlRaw = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : ''
    if (!isValidProviderBaseUrl(baseUrlRaw)) {
      throw new Error('Provider baseUrl must be a valid http:// or https:// URL')
    }
    assertSafeApiBaseUrl(baseUrlRaw)
    const model = typeof input.model === 'string' ? input.model.trim().slice(0, MAX_MODEL_CHARS) : ''
    if (!model) {
      throw new Error('Provider model is required')
    }

    const store = this.loadStore()
    const requestedId = typeof input.id === 'string' ? input.id.trim() : ''
    const id = requestedId || `api-${randomUUID().slice(0, 8)}`
    const existingIndex = store.providers.findIndex((p) => p.id === id)
    const existing = existingIndex >= 0 ? store.providers[existingIndex] : undefined

    let apiKeyEncrypted = existing?.apiKeyEncrypted
    let apiKeyPlain = existing?.apiKeyPlain
    let apiKeyHint = existing?.apiKeyHint

    if (input.apiKey !== undefined) {
      const trimmedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
      if (!trimmedKey) {
        apiKeyEncrypted = undefined
        apiKeyPlain = undefined
        apiKeyHint = undefined
      } else {
        apiKeyHint = maskApiKeyHint(trimmedKey)
        if (this.isEncryptionAvailable()) {
          apiKeyEncrypted = this.safeStorage!.encryptString(trimmedKey).toString('base64')
          apiKeyPlain = undefined
        } else {
          apiKeyPlain = trimmedKey
          apiKeyEncrypted = undefined
        }
      }
    }

    const systemPrompt =
      typeof input.systemPrompt === 'string' && input.systemPrompt.trim()
        ? input.systemPrompt.trim().slice(0, MAX_SYSTEM_PROMPT_CHARS)
        : undefined

    const saved: StoredApiProvider = {
      id,
      label,
      kind: input.kind,
      enabled: Boolean(input.enabled),
      baseUrl: normalizeBaseUrl(baseUrlRaw),
      model,
      ...(apiKeyEncrypted ? { apiKeyEncrypted } : {}),
      ...(apiKeyPlain ? { apiKeyPlain } : {}),
      ...(apiKeyHint ? { apiKeyHint } : {}),
      ...(systemPrompt ? { systemPrompt } : {})
    }

    if (existingIndex >= 0) {
      store.providers[existingIndex] = saved
    } else {
      store.providers.push(saved)
    }

    const currentDefault = store.providers.find((p) => p.id === store.defaultProviderId)
    if (!currentDefault) {
      store.defaultProviderId = store.providers.find((p) => p.enabled)?.id ?? saved.id
    } else if (!currentDefault.enabled && saved.enabled) {
      store.defaultProviderId = saved.id
    }

    this.writeStore(store)
    return this.toSnapshot(store)
  }

  deleteProvider(providerId: string): ApiProvidersSnapshot {
    const id = typeof providerId === 'string' ? providerId.trim() : ''
    const store = this.loadStore()
    store.providers = store.providers.filter((p) => p.id !== id)
    if (store.defaultProviderId === id || !store.providers.some((p) => p.id === store.defaultProviderId)) {
      store.defaultProviderId = store.providers.find((p) => p.enabled)?.id ?? store.providers[0]?.id ?? ''
    }
    this.writeStore(store)
    return this.toSnapshot(store)
  }

  setDefaultProvider(providerId: string): ApiProvidersSnapshot {
    const id = typeof providerId === 'string' ? providerId.trim() : ''
    const store = this.loadStore()
    if (!store.providers.some((p) => p.id === id)) {
      throw new Error(`Unknown API provider: ${id}`)
    }
    store.defaultProviderId = id
    this.writeStore(store)
    return this.toSnapshot(store)
  }

  start(input: ApiStartInput): CliRunInfo {
    if (!isRecord(input) || typeof input.prompt !== 'string' || typeof input.providerId !== 'string') {
      throw new Error('Invalid API run payload')
    }
    const existing = this.activeRunForCanvas(input.canvasId)
    if (existing) {
      throw new Error(`API run already active for canvas ${input.canvasId}`)
    }

    this.lastSettled.delete(input.canvasId)

    const prompt = input.prompt.slice(0, CLI_MAX_PROMPT_CHARS)
    if (!prompt.trim()) {
      throw new Error('API prompt must not be empty')
    }

    const store = this.loadStore()
    const provider = store.providers.find((p) => p.id === input.providerId)
    if (!provider) {
      throw new Error(`Unknown API provider: ${input.providerId}`)
    }
    if (!provider.enabled) {
      throw new Error(`API provider "${provider.label}" is disabled`)
    }
    if (!isValidProviderBaseUrl(provider.baseUrl) || !isSafeApiBaseUrl(provider.baseUrl)) {
      throw new Error(`API provider "${provider.label}" has an invalid or unsafe baseUrl`)
    }

    const apiKey = this.resolveApiKey(provider)
    const parsedUrl = URL.parse(provider.baseUrl)
    const host = parsedUrl?.hostname.toLowerCase().replace(/\.+$/, '') ?? ''
    const isLoopbackOpenAi = provider.kind === 'openai-compatible' && LOOPBACK_HOSTS.has(host)
    if (DIRECT_API_DEFAULTS[provider.kind].requiresKey && !isLoopbackOpenAi && !apiKey) {
      throw new Error(`API key is required for "${provider.label}"`)
    }

    const runId = randomUUID()
    const run: CliRunInfo = {
      runId,
      canvasId: input.canvasId,
      profileId: input.profileId,
      nodeId: input.nodeId,
      presetId: `api:${provider.id}`,
      presetLabel: `${provider.label} (${provider.model})`,
      instanceAlias: provider.id,
      status: 'running',
      startedAt: Date.now()
    }

    const entry: ActiveApiEntry = {
      run,
      abortController: new AbortController(),
      stopRequested: false,
      settled: false
    }

    this.active.set(runId, entry)
    this.hooks.onStatus({ ...entry.run })

    const systemPrompt = input.systemPromptOverride?.trim() || provider.systemPrompt || DEFAULT_SYSTEM_PROMPT
    queueMicrotask(() => {
      void this.executeRequest(entry, provider, apiKey, prompt, systemPrompt)
    })

    return { ...entry.run }
  }

  stop(canvasIdOrRunId: string): boolean {
    const entry = this.findEntry(canvasIdOrRunId)
    if (!entry || entry.settled) return false
    entry.stopRequested = true
    entry.abortController.abort()
    this.emitLog(entry, '[api] Request cancelled by user')
    this.finalizeEntry(entry, 'stopped', null)
    return true
  }

  stopAll(): void {
    for (const entry of [...this.active.values()]) {
      if (entry.settled) continue
      entry.stopRequested = true
      entry.abortController.abort()
      this.finalizeEntry(entry, 'stopped', null)
    }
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

  private findEntry(canvasIdOrRunId: string): ActiveApiEntry | undefined {
    const byRunId = this.active.get(canvasIdOrRunId)
    if (byRunId) return byRunId
    for (const entry of this.active.values()) {
      if (entry.run.canvasId === canvasIdOrRunId) return entry
    }
    return undefined
  }

  private emitLog(entry: ActiveApiEntry, line: string, secret = ''): void {
    const clean = sanitizeCliLogLine(redactSecret(line, secret))
    if (!clean) return
    this.hooks.onLog({ ...entry.run }, clean)
  }

  private finalizeEntry(entry: ActiveApiEntry, status: CliRunInfo['status'], exitCode: number | null): void {
    if (entry.settled) return
    entry.settled = true
    entry.run.status = status
    entry.run.endedAt = Date.now()
    entry.run.exitCode = exitCode
    this.active.delete(entry.run.runId)
    const snapshot = { ...entry.run }
    this.lastSettled.set(entry.run.canvasId, snapshot)
    this.hooks.onStatus(snapshot)
    this.hooks.onCleanup?.(snapshot)
  }

  private buildRequest(
    provider: StoredApiProvider,
    apiKey: string,
    prompt: string,
    systemPrompt: string
  ): { url: string; headers: Record<string, string>; body: string } {
    const base = normalizeBaseUrl(provider.baseUrl)
    switch (provider.kind) {
      case 'openai-compatible':
      case 'ollama': {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json'
        }
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`
        const messages: { role: 'system' | 'user'; content: string }[] = []
        if (systemPrompt) messages.push({ role: 'system', content: systemPrompt })
        messages.push({ role: 'user', content: prompt })
        return {
          url: `${base}/chat/completions`,
          headers,
          body: JSON.stringify({
            model: provider.model,
            messages,
            stream: false
          })
        }
      }
      case 'anthropic': {
        const payload: Record<string, unknown> = {
          model: provider.model,
          max_tokens: 4096,
          messages: [{ role: 'user', content: prompt }]
        }
        if (systemPrompt) payload.system = systemPrompt
        return {
          url: `${base}/messages`,
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01'
          },
          body: JSON.stringify(payload)
        }
      }
      case 'gemini': {
        const payload: Record<string, unknown> = {
          contents: [
            {
              role: 'user',
              parts: [{ text: prompt }]
            }
          ]
        }
        if (systemPrompt) {
          payload.systemInstruction = { parts: [{ text: systemPrompt }] }
        }
        return {
          url: `${base}/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        }
      }
    }
  }

  private extractResponseText(kind: DirectApiKind, parsed: unknown): string {
    switch (kind) {
      case 'openai-compatible':
      case 'ollama':
        return extractTextFromOpenAiPayload(parsed)
      case 'anthropic':
        return extractTextFromAnthropicPayload(parsed)
      case 'gemini':
        return extractTextFromGeminiPayload(parsed)
    }
  }

  private async executeRequest(
    entry: ActiveApiEntry,
    provider: StoredApiProvider,
    apiKey: string,
    prompt: string,
    systemPrompt: string
  ): Promise<void> {
    if (entry.settled || entry.stopRequested) return
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      entry.abortController.abort()
    }, this.timeoutMs)
    timer.unref?.()

    try {
      this.emitLog(entry, `[api] Sending request to ${provider.label} (${provider.model})...`, apiKey)
      const req = this.buildRequest(provider, apiKey, prompt, systemPrompt)
      const response = await fetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        signal: entry.abortController.signal,
        redirect: 'error'
      })
      if (entry.settled || entry.stopRequested) return

      const rawBody = await readBodyCapped(response, API_MAX_RESPONSE_BYTES)
      if (entry.settled || entry.stopRequested) return

      if (!response.ok) {
        const detail = redactSecret(extractErrorDetail(rawBody), apiKey)
        throw new Error(`HTTP ${response.status} from ${provider.label}: ${detail}`)
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(rawBody)
      } catch {
        throw new Error(`Invalid JSON response from ${provider.label}`)
      }

      const text = this.extractResponseText(provider.kind, parsed)
      if (!text) {
        throw new Error(`${provider.label} returned an empty response`)
      }

      this.emitLog(entry, `[api] Received response (${text.length} chars)`, apiKey)
      this.hooks.onOutput?.({ ...entry.run }, { text, providerLabel: provider.label, model: provider.model })
      this.finalizeEntry(entry, 'done', 0)
    } catch (err) {
      if (entry.settled) return
      if (entry.stopRequested) {
        this.finalizeEntry(entry, 'stopped', null)
        return
      }
      const message = timedOut
        ? `Request timed out after ${Math.max(1, Math.round(this.timeoutMs / 1000))}s`
        : redactSecret(err instanceof Error ? err.message : String(err), apiKey)
      entry.run.error = message
      this.emitLog(entry, `[error] ${message}`, apiKey)
      this.finalizeEntry(entry, 'error', null)
    } finally {
      clearTimeout(timer)
    }
  }
}
