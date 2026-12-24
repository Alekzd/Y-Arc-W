// Everything YARC's own UI can ask of the main process, except the permission prompt's answer (core/prompt-view.ts). What a web page can send is in core/page-ipc.ts.
import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import type { Action } from '../shared/actions'
import {
  DIRECT_API_DEFAULTS,
  isValidProviderBaseUrl,
  type ApiProviderConfig,
  type ApiProviderUpsertInput,
  type ApiRunRequest
} from '../shared/api-providers'
import { ApiRunner, assertApiProviderInput, assertApiRunRequest, assertProviderIdArg, type ApiRunnerOutput } from './core/api-runner'
import { CliRunner } from './core/cli-runner'
import { T3Bridge, type T3ThreadMessage } from './core/t3-bridge'
import { formatClearedSummary, validateClearBrowsingDataRequest } from '../shared/browsing-data'
import type { CanvasImage, CanvasScene, LiveCard } from '../shared/canvas'
import { CLI_MAX_PROMPT_CHARS, defaultCliPresetsConfig, type CliPresetsConfig, type CliRunRequest } from '../shared/cli-presets'
import { IPC, type CanvasAiChatRequest, type CanvasAiChatResponse, type CanvasAiSource, type FloatOp, type HistoryRow, type LittleAnchor, type LittleOp } from '../shared/ipc'
import type { T3RunRequest, WorkCanvasT3BindingPatch } from '../shared/t3-bridge'
import { spaceItems } from '../shared/tree'
import type { ID, PersistedState } from '../shared/types'
import type { WorkEdgeCreateInput, WorkNodePosition, WorkNodeUpsertInput } from '../shared/work'
import type { Browser } from './browser'
import type { RecentVisit } from './core/history'
import { credentialStorage } from './core/profiles'
import { handleUi, onUi } from './core/ui-origin'
import { isLiveCard } from './features/capture-live'
import { floatingPlayerOf } from './features/floating-player'
import { search, suggest } from './features/search'
import type { WorkPages } from './features/work-pages'

const FAVICON_CACHE_TTL_MS = 3_000
const faviconHostCache = new WeakMap<PersistedState, { at: number; map: Map<string, string> }>()

function hostFaviconMap(state: PersistedState): Map<string, string> {
  const now = Date.now()
  const cached = faviconHostCache.get(state)
  if (cached && now - cached.at < FAVICON_CACHE_TTL_MS) return cached.map
  const map = new Map<string, string>()
  const record = (url: string, favicon?: string) => {
    if (!favicon) return
    const host = URL.parse(url)?.host
    if (host && !map.has(host)) map.set(host, favicon)
  }
  for (const space of state.spaces) for (const item of spaceItems(state, space)) record(item.url, item.favicon)
  for (const item of state.archive) record(item.url, item.favicon)
  faviconHostCache.set(state, { at: now, map })
  return map
}

/** Icons come from what the sidebar and the archive already hold for the same site: no request is made for them. */
function withFavicons(browser: Browser, visits: RecentVisit[]): HistoryRow[] {
  const iconOfHost = hostFaviconMap(browser.store.state)
  return visits.map((visit) => {
    const host = URL.parse(visit.url)?.host
    return { ...visit, favicon: host ? iconOfHost.get(host) : undefined }
  })
}

type Sent = { sender: WebContents }

const CANVAS_AI_CONTEXT_MAX_CHARS = 12_000
const CANVAS_AI_PROMPT_MAX_CHARS = 12_000
const CANVAS_AI_HISTORY_MAX_TURNS = 8
const CANVAS_AI_HISTORY_ITEM_MAX_CHARS = 2_000
const CANVAS_AI_TIMEOUT_MS = 60_000
const CANVAS_AI_AGENT_TIMEOUT_MS = 180_000
const CANVAS_AI_MAX_LOG_LINES = 2_000
const CANVAS_AI_MAX_REPLY_CHARS = 128_000
const CANVAS_AI_SYSTEM_PROMPT = [
  'You are an interactive visual whiteboard assistant inside YARC Canvas.',
  'Respond with concise, well-structured Markdown and clear bullet points suitable for canvas notes.',
  'YARC Canvas automatically renders and places any <svg>...</svg> illustration from your reply directly onto the canvas board.',
  'When asked to draw, illustrate, diagram, or put a visual on the canvas, always include a clean, self-contained fenced ```svg ... ``` block with xmlns="http://www.w3.org/2000/svg", explicit viewBox, width, and height, and valid XML (escape & as &amp;).'
].join(' ')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertStr(value: unknown, field: string, nonEmpty = false): string {
  if (typeof value !== 'string' || (nonEmpty && !value.trim())) {
    throw new Error(`${field} must be a ${nonEmpty ? 'non-empty ' : ''}string`)
  }
  return value
}

const assertNonEmptyId = (value: unknown, field: string): ID => assertStr(value, field, true).trim()

function assertFinite(name: string, ...nums: number[]): void {
  if (nums.some((n) => !Number.isFinite(n))) {
    throw new Error(`${name} coordinates must be finite numbers`)
  }
}

function isLoopbackHost(url: string): boolean {
  const host = URL.parse(url)?.hostname.toLowerCase().replace(/\.+$/, '') ?? ''
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
}

function isProviderUsable(provider: ApiProviderConfig): boolean {
  if (!provider.enabled || !isValidProviderBaseUrl(provider.baseUrl)) return false
  const isLoopbackOpenAi = provider.kind === 'openai-compatible' && isLoopbackHost(provider.baseUrl)
  const needsKey = DIRECT_API_DEFAULTS[provider.kind].requiresKey && !isLoopbackOpenAi
  return !needsKey || Boolean(provider.hasApiKey)
}

function buildCanvasAiPrompt(history: CanvasAiChatRequest['history'], prompt: string): string {
  const turns: { role: 'user' | 'assistant'; text: string }[] = []
  const recent = Array.isArray(history) ? history.slice(-CANVAS_AI_HISTORY_MAX_TURNS) : []
  for (const item of recent) {
    if (!isRecord(item)) continue
    if (item.role !== 'user' && item.role !== 'assistant') continue
    if (typeof item.text !== 'string') continue
    const clean = item.text.trim().slice(0, CANVAS_AI_HISTORY_ITEM_MAX_CHARS)
    if (!clean) continue
    turns.push({ role: item.role, text: clean })
  }
  if (!turns.length) return prompt.slice(0, CLI_MAX_PROMPT_CHARS)

  const suffix = `\n\nCurrent request:\n${prompt}`
  const maxHistoryChars = Math.max(0, CLI_MAX_PROMPT_CHARS - suffix.length - 'Conversation history:\n'.length)
  const kept: string[] = []
  let used = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    const line = `${turns[i].role === 'user' ? 'User' : 'Assistant'}: ${turns[i].text}`
    const extra = line.length + (kept.length > 0 ? 2 : 0)
    if (used + extra > maxHistoryChars) break
    kept.unshift(line)
    used += extra
  }
  if (!kept.length) return prompt.slice(0, CLI_MAX_PROMPT_CHARS)
  return `Conversation history:\n${kept.join('\n\n')}${suffix}`
}

export function buildCanvasAiAgentPrompt(
  contextText: string,
  history: CanvasAiChatRequest['history'],
  prompt: string,
  isContinuationThread = false
): string {
  const cleanPrompt = prompt.trim()
  const contextBlock = contextText ? `Current canvas context:\n${contextText}` : ''
  if (isContinuationThread) {
    if (!contextBlock) return cleanPrompt.slice(0, CLI_MAX_PROMPT_CHARS)
    const suffix = `\n\n${cleanPrompt}`
    const budget = Math.max(0, CLI_MAX_PROMPT_CHARS - suffix.length)
    return budget > 64 ? `${contextBlock.slice(0, budget)}${suffix}` : cleanPrompt.slice(0, CLI_MAX_PROMPT_CHARS)
  }

  const headerParts = [CANVAS_AI_SYSTEM_PROMPT]
  if (contextBlock) headerParts.push(contextBlock)
  const header = `${headerParts.join('\n\n')}\n\n`
  const body = buildCanvasAiPrompt(history, cleanPrompt)
  if (header.length + body.length <= CLI_MAX_PROMPT_CHARS) {
    return `${header}${body}`
  }

  const promptBlock = `Current request:\n${cleanPrompt}`
  const remaining = Math.max(0, CLI_MAX_PROMPT_CHARS - promptBlock.length - 2)
  const trimmedHeader = header.trimEnd().slice(0, remaining)
  return trimmedHeader ? `${trimmedHeader}\n\n${promptBlock}` : cleanPrompt.slice(0, CLI_MAX_PROMPT_CHARS)
}

export function extractLatestAssistantReply(messages: T3ThreadMessage[]): string {
  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIdx = i
      break
    }
  }
  const tail = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : messages
  const parts = tail
    .filter((m) => m.role === 'assistant' && typeof m.text === 'string' && m.text.trim())
    .map((m) => m.text.trim())
  return parts.join('\n\n')
}

function sanitizeT3Options(raw: unknown): Record<string, string> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 16) break
    const key = k.trim()
    if (!key || typeof v !== 'string') continue
    const val = v.trim()
    if (!val) continue
    out[key] = val
    count += 1
  }
  return count > 0 ? out : undefined
}

async function runOneShot(
  sender: WebContents | undefined,
  timeoutMs: number | undefined,
  timeoutLabel: string,
  execute: (finish: (res: CanvasAiChatResponse) => void) => () => void
): Promise<CanvasAiChatResponse> {
  let stop: (() => void) | undefined
  let timeout: NodeJS.Timeout | undefined
  const onDestroyed = () => stop?.()
  sender?.once('destroyed', onDestroyed)
  try {
    return await new Promise<CanvasAiChatResponse>((resolve) => {
      let settled = false
      const finish = (res: CanvasAiChatResponse) => {
        if (settled) return
        settled = true
        if (timeout) clearTimeout(timeout)
        resolve(res)
      }
      try {
        stop = execute(finish)
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
        return
      }
      if (timeoutMs) {
        timeout = setTimeout(() => {
          stop?.()
          finish({ ok: false, error: `${timeoutLabel} timed out after ${Math.round(timeoutMs / 1000)}s` })
        }, timeoutMs)
        timeout.unref?.()
      }
    })
  } finally {
    if (timeout) clearTimeout(timeout)
    if (sender && !sender.isDestroyed()) sender.off('destroyed', onDestroyed)
  }
}

async function runCanvasAiViaApi(
  main: Browser,
  req: CanvasAiChatRequest,
  prompt: string,
  contextText: string,
  sender?: WebContents
): Promise<CanvasAiChatResponse> {
  const runner = main.apiRunner
  if (!runner) {
    return { ok: false, error: 'Configure an AI provider in Work Canvas Settings first' }
  }

  const snapshot = runner.listProviders()
  const requestedId = typeof req.providerId === 'string' ? req.providerId.trim() : ''
  let selected: ApiProviderConfig | undefined
  if (requestedId) {
    const match = snapshot.providers.find((p) => p.id === requestedId)
    if (!match) {
      return { ok: false, error: 'Selected AI provider was not found. Configure an AI provider in Work Canvas Settings first' }
    }
    if (!isProviderUsable(match)) {
      return { ok: false, error: `Selected AI provider "${match.label}" is disabled or missing an API key` }
    }
    selected = match
  } else {
    selected =
      snapshot.providers.find((p) => p.id === snapshot.defaultProviderId && isProviderUsable(p)) ??
      snapshot.providers.find((p) => isProviderUsable(p))
  }

  if (!selected) {
    return { ok: false, error: 'Configure an AI provider in Work Canvas Settings first' }
  }

  const baseSystem = selected.systemPrompt ? `${CANVAS_AI_SYSTEM_PROMPT}\n\n${selected.systemPrompt}` : CANVAS_AI_SYSTEM_PROMPT
  const systemPromptOverride = contextText ? `${baseSystem}\n\nCurrent canvas context:\n${contextText}` : baseSystem
  const userPrompt = buildCanvasAiPrompt(req.history, prompt)
  const userDataDir = dirname(runner.providersFilePath())

  return runOneShot(sender, undefined, selected.label, (finish) => {
    let outputResult: ApiRunnerOutput | undefined
    const oneShot = new ApiRunner(
      userDataDir,
      {
        onLog: () => {},
        onOutput: (_run, output) => {
          outputResult = output
        },
        onStatus: (run) => {
          if (run.status === 'running') return
          if (run.status === 'done' && outputResult) {
            finish({ ok: true, reply: outputResult.text, providerLabel: outputResult.providerLabel, model: outputResult.model })
          } else {
            finish({ ok: false, error: run.error || `${selected.label} did not return a response` })
          }
        }
      },
      { storage: credentialStorage(), timeoutMs: CANVAS_AI_TIMEOUT_MS }
    )
    oneShot.start({
      canvasId: randomUUID(),
      profileId: 'canvas-ai',
      nodeId: 'canvas-ai-chat',
      providerId: selected.id,
      prompt: userPrompt,
      systemPromptOverride
    })
    return () => oneShot.stopAll()
  })
}

async function runCanvasAiViaCli(
  main: Browser,
  req: CanvasAiChatRequest,
  prompt: string,
  contextText: string,
  sender?: WebContents
): Promise<CanvasAiChatResponse> {
  const runner = main.cliRunner
  if (!runner) {
    return { ok: false, error: 'Local CLI runner is not configured' }
  }

  const config = runner.loadPresets()
  const requestedId = typeof req.presetId === 'string' ? req.presetId.trim() : ''
  const selected = requestedId
    ? config.presets.find((p) => p.id === requestedId)
    : (config.presets.find((p) => p.id === config.defaultPresetId && p.enabled) ?? config.presets.find((p) => p.enabled))
  if (!selected) {
    return { ok: false, error: 'No Local CLI preset is enabled. Enable agy-1..5 or another preset in Work Settings.' }
  }
  if (!selected.enabled) {
    return { ok: false, error: `Selected CLI preset "${selected.label}" is disabled` }
  }

  const agentPrompt = buildCanvasAiAgentPrompt(contextText, req.history, prompt, false)
  const userDataDir = dirname(runner.presetsFilePath())
  return runOneShot(sender, CANVAS_AI_AGENT_TIMEOUT_MS, selected.label, (finish) => {
    const logLines: string[] = []
    let totalChars = 0
    const oneShot = new CliRunner(userDataDir, {
      onLog: (_run, line) => {
        if (logLines.length >= CANVAS_AI_MAX_LOG_LINES || totalChars >= CANVAS_AI_MAX_REPLY_CHARS) return
        logLines.push(line)
        totalChars += line.length + 1
      },
      onStatus: (run) => {
        if (run.status === 'running') return
        if (run.status === 'done') {
          const reply = logLines.join('\n').trim()
          finish(
            reply
              ? { ok: true, reply, providerLabel: selected.label, model: selected.instanceAlias || selected.id }
              : { ok: false, error: `${selected.label} completed without returning text` }
          )
        } else {
          finish({ ok: false, error: run.error || `${selected.label} did not return a response` })
        }
      }
    })
    oneShot.start({
      canvasId: randomUUID(),
      profileId: 'canvas-ai',
      nodeId: 'canvas-ai-chat',
      presetId: selected.id,
      prompt: agentPrompt,
      mcpUrl: '',
      mcpToken: ''
    })
    return () => oneShot.stopAll()
  })
}

async function runCanvasAiViaT3(
  main: Browser,
  req: CanvasAiChatRequest,
  prompt: string,
  contextText: string,
  sender?: WebContents
): Promise<CanvasAiChatResponse> {
  const bridge = main.t3Bridge
  if (!bridge) {
    return { ok: false, error: 'T3 Code bridge is unavailable' }
  }
  const catalog = bridge.getCatalog()
  if (!catalog.available || catalog.providers.length === 0) {
    return { ok: false, error: 'T3 Code is not available or has no enabled providers' }
  }

  const enabledProviders = catalog.providers.filter((p) => p.enabled && p.models.length > 0)
  if (enabledProviders.length === 0) {
    return { ok: false, error: 'No enabled T3 Code provider has models available' }
  }

  const reqProviderId = typeof req.t3ProviderId === 'string' ? req.t3ProviderId.trim() : ''
  const reqModelSlug = typeof req.t3Model === 'string' ? req.t3Model.trim() : ''
  const fav = catalog.favorites[0]
  const provider =
    (reqProviderId ? enabledProviders.find((p) => p.id === reqProviderId) : undefined) ??
    (fav ? enabledProviders.find((p) => p.id === fav.provider) : undefined) ??
    enabledProviders[0]
  if (reqProviderId && !enabledProviders.some((p) => p.id === reqProviderId)) {
    return { ok: false, error: `Selected T3 Code provider "${reqProviderId}" is disabled or unavailable` }
  }
  const model =
    (reqModelSlug ? provider.models.find((m) => m.slug === reqModelSlug) : undefined) ??
    (fav && fav.provider === provider.id ? provider.models.find((m) => m.slug === fav.model) : undefined) ??
    provider.models.find((m) => m.isDefault) ??
    provider.models[0]
  if (!model) {
    return { ok: false, error: `No model available on T3 Code provider "${provider.displayName}"` }
  }

  const reqThreadId = typeof req.t3ThreadId === 'string' && req.t3ThreadId.trim() ? req.t3ThreadId.trim() : undefined
  const reqProjectId = typeof req.t3ProjectId === 'string' && req.t3ProjectId.trim() ? req.t3ProjectId.trim() : undefined
  const options = sanitizeT3Options(req.t3Options)
  const agentPrompt = buildCanvasAiAgentPrompt(contextText, req.history, prompt, Boolean(reqThreadId))

  return runOneShot(sender, CANVAS_AI_AGENT_TIMEOUT_MS, provider.displayName, (finish) => {
    let boundThreadId = reqThreadId
    let latestMessages: T3ThreadMessage[] | undefined
    const logLines: string[] = []
    let totalChars = 0
    const oneShot = new T3Bridge({
      t3Home: bridge.homeDir(),
      hooks: {
        onLog: (_run, line) => {
          if (logLines.length >= CANVAS_AI_MAX_LOG_LINES || totalChars >= CANVAS_AI_MAX_REPLY_CHARS) return
          logLines.push(line)
          totalChars += line.length + 1
        },
        onThreadBound: (_canvasId, threadId) => {
          if (threadId) boundThreadId = threadId
        },
        onMessagesSynced: (_canvasId, threadId, messages) => {
          if (threadId) boundThreadId = threadId
          latestMessages = messages
        },
        onStatus: (run) => {
          if (run.status === 'running') return
          if (run.status === 'done') {
            const syncedReply = latestMessages ? extractLatestAssistantReply(latestMessages) : ''
            const reply = (syncedReply || logLines.join('\n')).trim()
            finish(
              reply
                ? { ok: true, reply, providerLabel: provider.displayName, model: model.name, t3ThreadId: boundThreadId }
                : { ok: false, error: `${provider.displayName} completed without returning text` }
            )
          } else {
            finish({ ok: false, error: run.error || `${provider.displayName} did not return a response` })
          }
        }
      }
    })
    oneShot.startRun({
      canvasId: randomUUID(),
      profileId: 'canvas-ai',
      nodeId: 'canvas-ai-chat',
      canvasTitle: 'Canvas AI',
      providerInstanceId: provider.id,
      model: model.slug,
      options,
      projectId: reqProjectId,
      threadId: reqThreadId,
      prompt: agentPrompt,
      mcpToken: ''
    })
    return () => oneShot.stopAll()
  })
}

async function runCanvasAiChat(browser: Browser, req: CanvasAiChatRequest, sender?: WebContents): Promise<CanvasAiChatResponse> {
  if (browser.incognito) {
    return { ok: false, error: 'Canvas AI chat is disabled in Incognito windows' }
  }
  if (sender?.isDestroyed()) {
    return { ok: false, error: 'Canvas view was closed' }
  }
  if (!isRecord(req) || typeof req.prompt !== 'string') {
    return { ok: false, error: 'Prompt must be a non-empty string' }
  }
  const prompt = req.prompt.trim().slice(0, CANVAS_AI_PROMPT_MAX_CHARS)
  if (!prompt) {
    return { ok: false, error: 'Prompt must not be empty' }
  }
  const contextText = typeof req.contextText === 'string' ? req.contextText.trim().slice(0, CANVAS_AI_CONTEXT_MAX_CHARS) : ''
  const mode: CanvasAiSource = req.mode === 't3' || req.mode === 'cli' || req.mode === 'api' ? req.mode : 'api'
  const main = browser.main ?? browser

  if (mode === 't3') return runCanvasAiViaT3(main, req, prompt, contextText, sender)
  if (mode === 'cli') return runCanvasAiViaCli(main, req, prompt, contextText, sender)
  return runCanvasAiViaApi(main, req, prompt, contextText, sender)
}

/** `browsers`: the main controller and one per incognito window. */
export function registerIpc(browsers: Iterable<Browser>): void {
  const pick = <T>(fn: (browser: Browser) => T | undefined): T | undefined => {
    for (const browser of browsers) {
      const hit = fn(browser)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  const findBrowser = (event: Sent, pred: (browser: Browser) => boolean, err: string, take = true): Browser => {
    for (const browser of browsers) {
      if (pred(browser)) {
        if (take) browser.takes(event.sender)
        return browser
      }
    }
    throw new Error(err)
  }
  const browserOf = (event: Sent) => findBrowser(event, (b) => b.takes(event.sender), 'IPC from a view no window owns', false)
  const canvasOf = (event: Sent) => pick((b) => {
    const page = b.canvases.pageOf(event.sender)
    return page ? { canvases: b.canvases, page } : undefined
  })
  const canvasOrThrow = (event: Sent) => {
    const canvas = canvasOf(event)
    if (!canvas) throw new Error('canvas IPC from a view that isn’t a canvas page')
    return canvas
  }
  const canvasOrUiBrowser = (event: Sent) =>
    findBrowser(event, (b) => Boolean(b.canvases.pageOf(event.sender) || b.ownsUi(event.sender)), 'canvas IPC from a view that isn’t a canvas page')
  const workOf = (event: Sent) => pick((b) => {
    const found = b.workPages.pageOf(event.sender)
    return found ? { browser: b, workPages: b.workPages, canvasId: found.canvasId, profileId: found.profileId } : undefined
  })
  const workOrThrow = (event: Sent) => {
    const work = workOf(event)
    if (!work) throw new Error('work IPC from a view that isn’t a work canvas page')
    return work
  }
  const canvasOrWorkOrUiBrowser = (event: Sent) =>
    findBrowser(event, (b) => Boolean(b.ownsUi(event.sender) || b.workPages.pageOf(event.sender) || b.canvases.pageOf(event.sender)), 'provider IPC from a view that isn’t UI, a canvas page, or a work canvas page')
  const uiOrThrow = (event: Sent) => findBrowser(event, (b) => b.ownsUi(event.sender), 'IPC from a view that isn’t YARC’s shell UI')
  const downloadUiOrThrow = (event: Sent) =>
    findBrowser(event, (b) => b.ownsUi(event.sender) || b.ownsDownloadsView(event.sender), 'IPC from a view that isn’t YARC’s downloads UI')
  const workOrUiBrowser = (event: Sent) =>
    findBrowser(event, (b) => Boolean(b.ownsUi(event.sender) || b.workPages.pageOf(event.sender)), 'provider IPC from a view that isn’t UI or a work canvas page')
  const historyOf = (browser: Browser) => browser.profiles.get(browser.space.profileId).history
  const handleWork = <A extends unknown[], R>(
    channel: string,
    fn: (ctx: { browser: Browser; workPages: WorkPages; canvasId: ID; profileId: ID }, ...args: A) => R
  ) => handleUi(channel, (event, ...args: A) => fn(workOrThrow(event), ...args))
  const requireRunner = <K extends 'cliRunner' | 'apiRunner'>(event: Sent, key: K, noun: string, storeName: string): NonNullable<Browser[K]> => {
    const browser = workOrUiBrowser(event)
    if (browser.incognito) throw new Error(`${noun} cannot be modified in Incognito windows`)
    const runner = (browser.main ?? browser)[key]
    if (!runner) throw new Error(`${storeName} is not configured`)
    return runner
  }
  const themePackStore = (event: Sent) => {
    const browser = uiOrThrow(event)
    return browser.incognito ? undefined : { browser, store: (browser.main ?? browser).themePacks }
  }

  handleUi(IPC.action, (event, action: Action) => {
    if (!isRecord(action) || typeof action.type !== 'string' || !action.type.trim()) {
      throw new Error('Invalid action')
    }
    return browserOf(event).dispatch(action)
  })
  handleUi(IPC.getState, (event) => browserOf(event).snapshot())
  handleUi(IPC.getOverlay, (event) => uiOrThrow(event).window.overlayMode)
  handleUi(IPC.getToast, (event) => uiOrThrow(event).toasts.showing(event.sender))
  handleUi(IPC.search, (event, query: string) => search(uiOrThrow(event), assertStr(query, 'query')))
  handleUi(IPC.suggest, (event, query: string) => suggest(uiOrThrow(event), assertStr(query, 'query')))
  handleUi(IPC.history, (event, query: string, offset: number, device?: string) => {
    assertStr(query, 'query')
    const browser = uiOrThrow(event)
    const fromDevice = typeof device === 'string' ? device : undefined
    return withFavicons(browser, historyOf(browser).recent(200, Math.max(0, Math.floor(Number(offset) || 0)), query, fromDevice))
  })
  handleUi(IPC.historyDevices, (event) => {
    const browser = uiOrThrow(event)
    return (browser.main ?? browser).historySync?.historyDevices(historyOf(browser)) ?? []
  })
  handleUi(IPC.historyDelete, (event, url: string) => historyOf(uiOrThrow(event)).deleteUrl(assertStr(url, 'url', true)))
  handleUi(IPC.focus, (event) => event.sender.focus())
  onUi(IPC.downloadDrag, (event, id: string) => {
    if (typeof id === 'string' && id) downloadUiOrThrow(event).downloads.drag(id, event.sender)
  })
  handleUi(IPC.capturePick, (event, x: number, y: number, depth: number) => {
    assertFinite('capturePick', x, y, depth)
    const browser = uiOrThrow(event)
    const tab = browser.activeTab()
    return tab && browser.window.overlayMode.kind === 'capture' ? browser.canvases.pick(tab, x, y, depth) : undefined
  })
  handleUi(IPC.bendPick, (event, x: number, y: number, depth: number) => {
    assertFinite('bendPick', x, y, depth)
    const browser = uiOrThrow(event)
    return browser.bends.screens.pick(browser, x, y, depth)
  })
  handleUi(IPC.agentPick, (event, x: number, y: number) => {
    assertFinite('agentPick', x, y)
    const browser = uiOrThrow(event)
    return browser.window.overlayMode.kind === 'agent-note' ? browser.agent?.pick(x, y) : undefined
  })
  handleUi(IPC.littleOp, (event, op: LittleOp, at?: LittleAnchor) => {
    for (const little of browserOf(event).openLittles()) if (little.win.webContents === event.sender) return little.op(op, at)
  })
  handleUi(IPC.floatOp, (event, op: FloatOp) => {
    if (!isRecord(op) || typeof op.kind !== 'string') return
    return floatingPlayerOf(event.sender.id)?.op(op)
  })

  handleUi(IPC.canvasLoad, (event) => {
    const { canvases, page } = canvasOrThrow(event)
    return canvases.load(page.id)
  })
  onUi(IPC.canvasSave, (event, scene: CanvasScene, newFiles: Record<string, CanvasImage>) => {
    const canvas = canvasOf(event)
    if (canvas) canvas.canvases.save(canvas.page.id, scene, newFiles)
  })
  handleUi(IPC.canvasTakeInbox, (event) => {
    const { canvases, page } = canvasOrThrow(event)
    return canvases.files(page.id)?.takeInbox() ?? []
  })
  handleUi(IPC.canvasOpenUrl, (event, url: string) => {
    const { canvases, page } = canvasOrThrow(event)
    return canvases.openUrl(page.id, assertStr(url, 'url'))
  })
  handleUi(IPC.canvasSpotlightAction, (event, command: string) =>
    canvasOrThrow(event).canvases.runSpotlightAction(assertStr(command, 'command'))
  )
  onUi(IPC.canvasLive, (event, cards: LiveCard[]) => {
    const canvas = canvasOf(event)
    if (canvas && Array.isArray(cards)) canvas.canvases.play(canvas.page, cards.filter(isLiveCard))
  })
  handleUi(IPC.canvasExport, (event, png: Uint8Array, to: 'file' | 'clipboard') => {
    const { canvases, page } = canvasOrThrow(event)
    if (!(png instanceof Uint8Array) || png.byteLength === 0 || png.byteLength > 32 * 1024 * 1024) {
      throw new Error('Invalid PNG payload')
    }
    if (to !== 'file' && to !== 'clipboard') throw new Error('Invalid export target')
    return canvases.export(page.id, png, to)
  })
  handleUi(IPC.canvasAiChat, (event, req: CanvasAiChatRequest) => runCanvasAiChat(canvasOrUiBrowser(event), req, event.sender))

  handleWork(IPC.workLoad, ({ workPages, profileId, canvasId }) => workPages.load(profileId, canvasId))
  handleWork(IPC.workUpsertNode, ({ browser, profileId, canvasId }, input: WorkNodeUpsertInput) =>
    browser.work.upsertNode(profileId, canvasId, input)
  )
  handleWork(IPC.workMoveNode, ({ browser, profileId, canvasId }, nodeId: ID, position: WorkNodePosition) =>
    browser.work.moveNode(profileId, canvasId, assertNonEmptyId(nodeId, 'nodeId'), position)
  )
  handleWork(IPC.workDeleteNode, ({ browser, profileId, canvasId }, nodeId: ID) =>
    browser.work.deleteNode(profileId, canvasId, assertNonEmptyId(nodeId, 'nodeId'))
  )
  handleWork(IPC.workDeleteNodes, ({ browser, profileId, canvasId }, nodeIds: ID[]) => {
    if (!Array.isArray(nodeIds)) throw new Error('nodeIds must be an array')
    if (nodeIds.length > 500) throw new Error('Too many nodeIds (max 500)')
    return browser.work.deleteNodes(profileId, canvasId, nodeIds.map((id, index) => assertNonEmptyId(id, `nodeIds[${index}]`)))
  })
  handleWork(IPC.workClearCanvas, ({ browser, profileId, canvasId }) => browser.work.clearCanvas(profileId, canvasId))
  handleWork(IPC.workConnectNodes, ({ browser, profileId, canvasId }, input: WorkEdgeCreateInput) =>
    browser.work.connectNodes(profileId, canvasId, input)
  )
  handleWork(IPC.workUpdateEdge, ({ browser, profileId, canvasId }, edgeId: ID, label: string) =>
    browser.work.updateEdgeLabel(profileId, canvasId, assertNonEmptyId(edgeId, 'edgeId'), assertStr(label, 'label'))
  )
  handleWork(IPC.workDeleteEdge, ({ browser, profileId, canvasId }, edgeId: ID) =>
    browser.work.deleteEdge(profileId, canvasId, assertNonEmptyId(edgeId, 'edgeId'))
  )
  handleWork(IPC.workAutoLayout, ({ browser, profileId, canvasId }) => browser.work.autoLayout(profileId, canvasId))
  handleWork(IPC.workOpenUrl, ({ workPages }, url: string, mode?: 'peek' | 'tab' | 'split') => {
    workPages.openUrl(assertStr(url, 'url', true), mode === 'tab' || mode === 'split' || mode === 'peek' ? mode : 'peek')
  })
  handleWork(IPC.workExport, ({ workPages, profileId, canvasId }, format: 'markdown' | 'csv', nodeId?: ID) => {
    if (nodeId !== undefined) assertStr(nodeId, 'nodeId')
    return workPages.export(profileId, canvasId, format === 'csv' ? 'csv' : 'markdown', nodeId)
  })
  handleUi(IPC.workListPresets, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return { version: 1 as const, defaultPresetId: '', presets: [] }
    return (browser.main ?? browser).cliRunner?.loadPresets() ?? defaultCliPresetsConfig()
  })
  handleUi(IPC.workSavePresets, (event, config: CliPresetsConfig) =>
    requireRunner(event, 'cliRunner', 'CLI presets', 'CLI runner').savePresets(config)
  )
  handleUi(IPC.workOpenPresets, async (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (!browser.incognito) await (browser.main ?? browser).cliRunner?.openPresetsFile()
  })
  handleUi(IPC.workDetectProviders, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return { t3Available: false, cliTools: [], checkedAt: Date.now() }
    const main = browser.main ?? browser
    const t3Available = main.work.getT3Catalog().available
    return main.cliRunner ? main.cliRunner.detectCliTools(t3Available) : { t3Available, cliTools: [], checkedAt: Date.now() }
  })
  handleUi(IPC.workListApiProviders, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return { defaultProviderId: '', providers: [], encryptionAvailable: false }
    return (browser.main ?? browser).apiRunner?.listProviders() ?? { defaultProviderId: '', providers: [], encryptionAvailable: false }
  })
  handleUi(IPC.workSaveApiProvider, (event, input: ApiProviderUpsertInput) =>
    requireRunner(event, 'apiRunner', 'API providers', 'API provider store').saveProvider(assertApiProviderInput(input))
  )
  handleUi(IPC.workDeleteApiProvider, (event, providerId: string) =>
    requireRunner(event, 'apiRunner', 'API providers', 'API provider store').deleteProvider(assertProviderIdArg(providerId))
  )
  handleUi(IPC.workSetDefaultApiProvider, (event, providerId: string) =>
    requireRunner(event, 'apiRunner', 'API providers', 'API provider store').setDefaultProvider(assertProviderIdArg(providerId))
  )
  handleWork(IPC.workRunApi, ({ browser, profileId, canvasId }, req: ApiRunRequest) => {
    if (browser.incognito) throw new Error('API runs are disabled in Incognito windows')
    return browser.work.runApi(profileId, canvasId, assertApiRunRequest<ApiRunRequest>(req))
  })
  handleWork(IPC.workRunCli, ({ browser, profileId, canvasId }, req: CliRunRequest) => {
    if (browser.incognito) throw new Error('CLI runs are disabled in Incognito windows')
    return browser.work.runCli(profileId, canvasId, req)
  })
  handleUi(IPC.workT3Catalog, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    return browser.incognito ? { available: false, providers: [], favorites: [], projects: [] } : (browser.main ?? browser).work.getT3Catalog()
  })
  handleWork(IPC.workT3Binding, ({ browser, profileId, canvasId }) =>
    browser.incognito ? null : browser.work.getT3Binding(profileId, canvasId)
  )
  handleWork(IPC.workT3SetBinding, ({ browser, profileId, canvasId }, patch: WorkCanvasT3BindingPatch) =>
    browser.incognito ? null : browser.work.setT3Binding(profileId, canvasId, patch)
  )
  handleWork(IPC.workRunT3, ({ browser, profileId, canvasId }, req: T3RunRequest) => {
    if (browser.incognito) throw new Error('T3 runs are disabled in Incognito windows')
    return browser.work.runT3(profileId, canvasId, req)
  })
  handleWork(IPC.workStopCli, ({ browser, profileId, canvasId }) =>
    browser.incognito ? false : browser.work.stopCli(profileId, canvasId)
  )
  handleWork(IPC.workRunStatus, ({ browser, canvasId }) =>
    browser.incognito ? null : browser.work.getRunStatus(canvasId)
  )
  handleUi(IPC.workClusterActivity, (event) => {
    const browser = browserOf(event)
    return (browser.incognito ? undefined : (browser.main ?? browser).clusterActivity?.snapshot()) ?? { updatedAt: Date.now(), instances: [] }
  })
  handleWork(IPC.workToggleSplit, ({ workPages, canvasId }) => workPages.toggleSplit(canvasId))
  handleWork(IPC.workToggleExpand, ({ workPages, canvasId }) => workPages.toggleExpand(canvasId))
  handleWork(IPC.workSyncMessages, ({ browser, profileId, canvasId }) => browser.work.syncMessages(profileId, canvasId))

  handleUi(IPC.themePacksImport, (event, rawJson: string) => {
    assertStr(rawJson, 'rawJson')
    const ctx = themePackStore(event)
    if (!ctx) return { ok: false as const, error: 'Theme packs cannot be imported in Incognito windows' }
    const result = ctx.store.importJson(rawJson)
    if (result.ok) ctx.browser.emitAll()
    return result
  })
  handleUi(IPC.themePacksExport, (event, id?: string, spaceId?: ID) => {
    if (id !== undefined) assertStr(id, 'id')
    if (spaceId !== undefined) assertStr(spaceId, 'spaceId')
    const ctx = themePackStore(event)
    if (!ctx) return undefined
    if (id?.trim()) return ctx.store.exportJson(id.trim())
    const space = spaceId?.trim() ? ctx.browser.store.space(spaceId.trim()) : ctx.browser.space
    if (!space) return undefined
    const pack = ctx.store.exportSpaceAsPack(space, space.name, ctx.browser.state.settings.enabledChromeMods)
    return JSON.stringify(pack, null, 2)
  })
  handleUi(IPC.themePacksDelete, (event, id: string) => {
    assertStr(id, 'id')
    const ctx = themePackStore(event)
    if (!ctx) return false
    const deleted = ctx.store.delete(id)
    if (deleted) ctx.browser.emitAll()
    return deleted
  })
  handleUi(IPC.themePacksApply, (event, id: string, spaceId?: ID) => {
    assertStr(id, 'id')
    if (spaceId !== undefined) assertStr(spaceId, 'spaceId')
    const ctx = themePackStore(event)
    if (!ctx) return { ok: false as const, error: 'Theme packs cannot be applied in Incognito windows' }
    const pack = ctx.store.get(id)
    if (!pack) return { ok: false as const, error: 'Theme pack not found' }
    const space = spaceId?.trim() ? ctx.browser.store.space(spaceId.trim()) : ctx.browser.space
    if (!space) return { ok: false as const, error: 'Space not found' }
    ctx.browser.dispatch({ type: 'updateSpace', id: space.id, chromeTheme: { ...pack.theme, packId: pack.id }, chromeStyle: 'space' })
    if (pack.defaultMods) {
      ctx.browser.dispatch({ type: 'settings', patch: { enabledChromeMods: pack.defaultMods } })
    }
    return { ok: true as const, pack }
  })
  handleUi(IPC.clearBrowsingData, async (event, raw: unknown) => {
    const browser = uiOrThrow(event)
    const validIds = new Set(browser.state.profiles.map((profile) => profile.id))
    const checked = validateClearBrowsingDataRequest(raw, validIds)
    if (!checked.ok) return { ok: false, cleared: [], error: checked.error }
    const result = await browser.profiles.clearBrowsingData(checked.value)
    if (result.ok && result.cleared.length > 0) {
      const profileName = browser.state.profiles.find((p) => p.id === checked.value.profileId)?.name ?? 'profile'
      const label = checked.value.origin ? URL.parse(checked.value.origin)?.host ?? checked.value.origin : profileName
      browser.toast(formatClearedSummary(result.cleared, label))
    }
    return result
  })
}
