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
import type { ID } from '../shared/types'
import type { WorkEdgeCreateInput, WorkNodePosition, WorkNodeUpsertInput } from '../shared/work'
import type { Browser } from './browser'
import type { RecentVisit } from './core/history'
import { credentialStorage } from './core/profiles'
import { handleUi, onUi } from './core/ui-origin'
import type { CanvasPage, Canvases } from './features/canvas'
import { isLiveCard } from './features/capture-live'
import { floatingPlayerOf } from './features/floating-player'
import { search, suggest } from './features/search'
import type { WorkPages } from './features/work-pages'

/** Icons come from what the sidebar and the archive already hold for the same site: no request is made for them. */
function withFavicons(browser: Browser, visits: RecentVisit[]): HistoryRow[] {
  const state = browser.store.state
  const iconOfHost = new Map<string, string>()
  for (const { url, favicon } of [...state.spaces.flatMap((space) => spaceItems(state, space)), ...state.archive]) {
    const host = URL.parse(url)?.host
    if (host && favicon && !iconOfHost.has(host)) iconOfHost.set(host, favicon)
  }
  return visits.map((visit) => ({ ...visit, favicon: iconOfHost.get(URL.parse(visit.url)?.host ?? '') }))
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

function assertNonEmptyId(value: unknown, field: string): ID {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`)
  }
  return value.trim()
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

  let activeRunner: ApiRunner | undefined
  const onDestroyed = () => {
    activeRunner?.stopAll()
  }
  sender?.once('destroyed', onDestroyed)
  try {
    return await new Promise<CanvasAiChatResponse>((resolve) => {
      let settled = false
      let outputResult: ApiRunnerOutput | undefined
      const finish = (res: CanvasAiChatResponse) => {
        if (settled) return
        settled = true
        resolve(res)
      }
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
              finish({
                ok: true,
                reply: outputResult.text,
                providerLabel: outputResult.providerLabel,
                model: outputResult.model
              })
            } else {
              finish({
                ok: false,
                error: run.error || `${selected.label} did not return a response`
              })
            }
          }
        },
        { storage: credentialStorage(), timeoutMs: CANVAS_AI_TIMEOUT_MS }
      )
      activeRunner = oneShot
      try {
        oneShot.start({
          canvasId: randomUUID(),
          profileId: 'canvas-ai',
          nodeId: 'canvas-ai-chat',
          providerId: selected.id,
          prompt: userPrompt,
          systemPromptOverride
        })
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    })
  } finally {
    if (sender && !sender.isDestroyed()) {
      sender.off('destroyed', onDestroyed)
    }
  }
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
  let activeRunner: CliRunner | undefined
  let timeout: NodeJS.Timeout | undefined
  const onDestroyed = () => {
    activeRunner?.stopAll()
  }
  sender?.once('destroyed', onDestroyed)
  try {
    return await new Promise<CanvasAiChatResponse>((resolve) => {
      let settled = false
      const logLines: string[] = []
      let totalChars = 0
      const finish = (res: CanvasAiChatResponse) => {
        if (settled) return
        settled = true
        if (timeout) clearTimeout(timeout)
        resolve(res)
      }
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
            if (reply) {
              finish({
                ok: true,
                reply,
                providerLabel: selected.label,
                model: selected.instanceAlias || selected.id
              })
            } else {
              finish({ ok: false, error: `${selected.label} completed without returning text` })
            }
          } else {
            finish({ ok: false, error: run.error || `${selected.label} did not return a response` })
          }
        }
      })
      activeRunner = oneShot
      timeout = setTimeout(() => {
        oneShot.stopAll()
        finish({ ok: false, error: `${selected.label} timed out after ${Math.round(CANVAS_AI_AGENT_TIMEOUT_MS / 1000)}s` })
      }, CANVAS_AI_AGENT_TIMEOUT_MS)
      timeout.unref?.()
      try {
        oneShot.start({
          canvasId: randomUUID(),
          profileId: 'canvas-ai',
          nodeId: 'canvas-ai-chat',
          presetId: selected.id,
          prompt: agentPrompt,
          mcpUrl: '',
          mcpToken: ''
        })
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    })
  } finally {
    if (timeout) clearTimeout(timeout)
    if (sender && !sender.isDestroyed()) {
      sender.off('destroyed', onDestroyed)
    }
  }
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

  let activeBridge: T3Bridge | undefined
  let timeout: NodeJS.Timeout | undefined
  const onDestroyed = () => {
    activeBridge?.stopAll()
  }
  sender?.once('destroyed', onDestroyed)
  try {
    return await new Promise<CanvasAiChatResponse>((resolve) => {
      let settled = false
      let boundThreadId = reqThreadId
      let syncedReply = ''
      const logLines: string[] = []
      let totalChars = 0
      const finish = (res: CanvasAiChatResponse) => {
        if (settled) return
        settled = true
        if (timeout) clearTimeout(timeout)
        resolve(res)
      }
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
            const latest = extractLatestAssistantReply(messages)
            if (latest) syncedReply = latest
          },
          onStatus: (run) => {
            if (run.status === 'running') return
            if (run.status === 'done') {
              const reply = (syncedReply || logLines.join('\n')).trim()
              if (reply) {
                finish({
                  ok: true,
                  reply,
                  providerLabel: provider.displayName,
                  model: model.name,
                  t3ThreadId: boundThreadId
                })
              } else {
                finish({ ok: false, error: `${provider.displayName} completed without returning text` })
              }
            } else {
              finish({ ok: false, error: run.error || `${provider.displayName} did not return a response` })
            }
          }
        }
      })
      activeBridge = oneShot
      timeout = setTimeout(() => {
        oneShot.stopAll()
        finish({ ok: false, error: `${provider.displayName} timed out after ${Math.round(CANVAS_AI_AGENT_TIMEOUT_MS / 1000)}s` })
      }, CANVAS_AI_AGENT_TIMEOUT_MS)
      timeout.unref?.()
      try {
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
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    })
  } finally {
    if (timeout) clearTimeout(timeout)
    if (sender && !sender.isDestroyed()) {
      sender.off('destroyed', onDestroyed)
    }
  }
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
  const browserOf = (event: Sent): Browser => {
    for (const browser of browsers) if (browser.takes(event.sender)) return browser
    throw new Error('IPC from a view no window owns')
  }
  const canvasOf = (event: Sent): { canvases: Canvases; page: CanvasPage } | undefined => {
    for (const browser of browsers) {
      const page = browser.canvases.pageOf(event.sender)
      if (page) return { canvases: browser.canvases, page }
    }
    return undefined
  }
  const canvasOrThrow = (event: Sent) => {
    const canvas = canvasOf(event)
    if (!canvas) throw new Error('canvas IPC from a view that isn’t a canvas page')
    return canvas
  }
  const canvasOrUiBrowser = (event: Sent): Browser => {
    for (const browser of browsers) {
      if (browser.canvases.pageOf(event.sender) || browser.ownsUi(event.sender)) {
        browser.takes(event.sender)
        return browser
      }
    }
    throw new Error('canvas IPC from a view that isn’t a canvas page')
  }
  const workOf = (event: Sent): { browser: Browser; workPages: WorkPages; canvasId: ID; profileId: ID } | undefined => {
    for (const browser of browsers) {
      const found = browser.workPages.pageOf(event.sender)
      if (found) return { browser, workPages: browser.workPages, canvasId: found.canvasId, profileId: found.profileId }
    }
    return undefined
  }
  const workOrThrow = (event: Sent) => {
    const work = workOf(event)
    if (!work) throw new Error('work IPC from a view that isn’t a work canvas page')
    return work
  }
  const canvasOrWorkOrUiBrowser = (event: Sent): Browser => {
    for (const browser of browsers) {
      if (browser.ownsUi(event.sender) || !!browser.workPages.pageOf(event.sender) || !!browser.canvases.pageOf(event.sender)) {
        browser.takes(event.sender)
        return browser
      }
    }
    throw new Error('provider IPC from a view that isn’t UI, a canvas page, or a work canvas page')
  }
  const uiOrThrow = (event: Sent): Browser => {
    for (const browser of browsers) {
      if (browser.ownsUi(event.sender)) {
        browser.takes(event.sender)
        return browser
      }
    }
    throw new Error('IPC from a view that isn’t YARC’s shell UI')
  }
  const workOrUiBrowser = (event: Sent): Browser => {
    for (const browser of browsers) {
      if (browser.ownsUi(event.sender) || !!browser.workPages.pageOf(event.sender)) {
        browser.takes(event.sender)
        return browser
      }
    }
    throw new Error('provider IPC from a view that isn’t UI or a work canvas page')
  }
  const historyOf = (browser: Browser) => browser.profiles.get(browser.space.profileId).history

  handleUi(IPC.action, (event, action: Action) => {
    if (!isRecord(action) || typeof action.type !== 'string' || !action.type.trim()) {
      throw new Error('Invalid action')
    }
    return browserOf(event).dispatch(action)
  })
  handleUi(IPC.getState, (event) => browserOf(event).snapshot())
  handleUi(IPC.getOverlay, (event) => uiOrThrow(event).window.overlayMode)
  handleUi(IPC.getToast, (event) => uiOrThrow(event).toasts.showing(event.sender))
  handleUi(IPC.search, (event, query: string) => {
    if (typeof query !== 'string') throw new Error('query must be a string')
    return search(uiOrThrow(event), query)
  })
  handleUi(IPC.suggest, (event, query: string) => {
    if (typeof query !== 'string') throw new Error('query must be a string')
    return suggest(uiOrThrow(event), query)
  })
  handleUi(IPC.history, (event, query: string, offset: number, device?: string) => {
    if (typeof query !== 'string') throw new Error('query must be a string')
    const browser = uiOrThrow(event)
    const fromDevice = typeof device === 'string' ? device : undefined
    return withFavicons(browser, historyOf(browser).recent(200, Math.max(0, Math.floor(Number(offset) || 0)), query, fromDevice))
  })
  handleUi(IPC.historyDevices, (event) => {
    const browser = uiOrThrow(event)
    return (browser.main ?? browser).historySync?.historyDevices(historyOf(browser)) ?? []
  })
  handleUi(IPC.historyDelete, (event, url: string) => {
    if (typeof url !== 'string' || !url) throw new Error('url must be a non-empty string')
    return historyOf(uiOrThrow(event)).deleteUrl(url)
  })
  handleUi(IPC.focus, (event) => event.sender.focus())
  onUi(IPC.downloadDrag, (event, id: string) => {
    if (typeof id !== 'string' || !id) return
    uiOrThrow(event).downloads.drag(id, event.sender)
  })
  handleUi(IPC.capturePick, (event, x: number, y: number, depth: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(depth)) {
      throw new Error('capturePick coordinates must be finite numbers')
    }
    const browser = uiOrThrow(event)
    const tab = browser.activeTab()
    return tab && browser.window.overlayMode.kind === 'capture' ? browser.canvases.pick(tab, x, y, depth) : undefined
  })
  handleUi(IPC.bendPick, (event, x: number, y: number, depth: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(depth)) {
      throw new Error('bendPick coordinates must be finite numbers')
    }
    const browser = uiOrThrow(event)
    return browser.bends.screens.pick(browser, x, y, depth)
  })
  handleUi(IPC.agentPick, (event, x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('agentPick coordinates must be finite numbers')
    }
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
    if (typeof url !== 'string') throw new Error('url must be a string')
    return canvases.openUrl(page.id, url)
  })
  handleUi(IPC.canvasSpotlightAction, (event, command: string) => {
    if (typeof command !== 'string') throw new Error('command must be a string')
    return canvasOrThrow(event).canvases.runSpotlightAction(command)
  })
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
  handleUi(IPC.canvasAiChat, (event, req: CanvasAiChatRequest) => {
    const browser = canvasOrUiBrowser(event)
    return runCanvasAiChat(browser, req, event.sender)
  })

  handleUi(IPC.workLoad, (event) => {
    const { workPages, profileId, canvasId } = workOrThrow(event)
    return workPages.load(profileId, canvasId)
  })
  handleUi(IPC.workUpsertNode, (event, input: WorkNodeUpsertInput) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.upsertNode(profileId, canvasId, input)
  })
  handleUi(IPC.workMoveNode, (event, nodeId: ID, position: WorkNodePosition) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.moveNode(profileId, canvasId, assertNonEmptyId(nodeId, 'nodeId'), position)
  })
  handleUi(IPC.workDeleteNode, (event, nodeId: ID) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.deleteNode(profileId, canvasId, assertNonEmptyId(nodeId, 'nodeId'))
  })
  handleUi(IPC.workDeleteNodes, (event, nodeIds: ID[]) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    if (!Array.isArray(nodeIds)) throw new Error('nodeIds must be an array')
    if (nodeIds.length > 500) throw new Error('Too many nodeIds (max 500)')
    const validated = nodeIds.map((id, index) => assertNonEmptyId(id, `nodeIds[${index}]`))
    return browser.work.deleteNodes(profileId, canvasId, validated)
  })
  handleUi(IPC.workClearCanvas, (event) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.clearCanvas(profileId, canvasId)
  })
  handleUi(IPC.workConnectNodes, (event, input: WorkEdgeCreateInput) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.connectNodes(profileId, canvasId, input)
  })
  handleUi(IPC.workUpdateEdge, (event, edgeId: ID, label: string) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    const id = assertNonEmptyId(edgeId, 'edgeId')
    if (typeof label !== 'string') throw new Error('label must be a string')
    return browser.work.updateEdgeLabel(profileId, canvasId, id, label)
  })
  handleUi(IPC.workDeleteEdge, (event, edgeId: ID) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.deleteEdge(profileId, canvasId, assertNonEmptyId(edgeId, 'edgeId'))
  })
  handleUi(IPC.workAutoLayout, (event) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.autoLayout(profileId, canvasId)
  })
  handleUi(IPC.workOpenUrl, (event, url: string, mode?: 'peek' | 'tab' | 'split') => {
    const { workPages } = workOrThrow(event)
    if (typeof url !== 'string' || !url.trim()) throw new Error('url must be a non-empty string')
    const cleanMode = mode === 'tab' || mode === 'split' || mode === 'peek' ? mode : 'peek'
    workPages.openUrl(url, cleanMode)
  })
  handleUi(IPC.workExport, (event, format: 'markdown' | 'csv', nodeId?: ID) => {
    const { workPages, profileId, canvasId } = workOrThrow(event)
    if (nodeId !== undefined && typeof nodeId !== 'string') throw new Error('nodeId must be a string')
    const cleanFormat = format === 'csv' ? 'csv' : 'markdown'
    return workPages.export(profileId, canvasId, cleanFormat, nodeId)
  })
  handleUi(IPC.workListPresets, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return { version: 1 as const, defaultPresetId: '', presets: [] }
    const runner = (browser.main ?? browser).cliRunner
    return runner ? runner.loadPresets() : defaultCliPresetsConfig()
  })
  handleUi(IPC.workSavePresets, (event, config: CliPresetsConfig) => {
    const browser = workOrUiBrowser(event)
    if (browser.incognito) throw new Error('CLI presets cannot be modified in Incognito windows')
    const runner = (browser.main ?? browser).cliRunner
    if (!runner) throw new Error('CLI runner is not configured')
    return runner.savePresets(config)
  })
  handleUi(IPC.workOpenPresets, async (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return
    const runner = (browser.main ?? browser).cliRunner
    if (runner) await runner.openPresetsFile()
  })
  handleUi(IPC.workDetectProviders, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return { t3Available: false, cliTools: [], checkedAt: Date.now() }
    const main = browser.main ?? browser
    const t3Available = main.work.getT3Catalog().available
    return main.cliRunner
      ? main.cliRunner.detectCliTools(t3Available)
      : { t3Available, cliTools: [], checkedAt: Date.now() }
  })
  handleUi(IPC.workListApiProviders, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return { defaultProviderId: '', providers: [], encryptionAvailable: false }
    const runner = (browser.main ?? browser).apiRunner
    return runner ? runner.listProviders() : { defaultProviderId: '', providers: [], encryptionAvailable: false }
  })
  handleUi(IPC.workSaveApiProvider, (event, input: ApiProviderUpsertInput) => {
    const browser = workOrUiBrowser(event)
    if (browser.incognito) throw new Error('API providers cannot be modified in Incognito windows')
    const runner = (browser.main ?? browser).apiRunner
    if (!runner) throw new Error('API provider store is not configured')
    return runner.saveProvider(assertApiProviderInput(input))
  })
  handleUi(IPC.workDeleteApiProvider, (event, providerId: string) => {
    const browser = workOrUiBrowser(event)
    if (browser.incognito) throw new Error('API providers cannot be modified in Incognito windows')
    const runner = (browser.main ?? browser).apiRunner
    if (!runner) throw new Error('API provider store is not configured')
    return runner.deleteProvider(assertProviderIdArg(providerId))
  })
  handleUi(IPC.workSetDefaultApiProvider, (event, providerId: string) => {
    const browser = workOrUiBrowser(event)
    if (browser.incognito) throw new Error('API providers cannot be modified in Incognito windows')
    const runner = (browser.main ?? browser).apiRunner
    if (!runner) throw new Error('API provider store is not configured')
    return runner.setDefaultProvider(assertProviderIdArg(providerId))
  })
  handleUi(IPC.workRunApi, (event, req: ApiRunRequest) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    if (browser.incognito) throw new Error('API runs are disabled in Incognito windows')
    return browser.work.runApi(profileId, canvasId, assertApiRunRequest<ApiRunRequest>(req))
  })
  handleUi(IPC.workRunCli, (event, req: CliRunRequest) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    if (browser.incognito) throw new Error('CLI runs are disabled in Incognito windows')
    return browser.work.runCli(profileId, canvasId, req)
  })
  handleUi(IPC.workT3Catalog, (event) => {
    const browser = canvasOrWorkOrUiBrowser(event)
    if (browser.incognito) return { available: false, providers: [], favorites: [], projects: [] }
    return (browser.main ?? browser).work.getT3Catalog()
  })
  handleUi(IPC.workT3Binding, (event) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    if (browser.incognito) return null
    return browser.work.getT3Binding(profileId, canvasId)
  })
  handleUi(IPC.workT3SetBinding, (event, patch: WorkCanvasT3BindingPatch) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    if (browser.incognito) return null
    return browser.work.setT3Binding(profileId, canvasId, patch)
  })
  handleUi(IPC.workRunT3, (event, req: T3RunRequest) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    if (browser.incognito) throw new Error('T3 runs are disabled in Incognito windows')
    return browser.work.runT3(profileId, canvasId, req)
  })
  handleUi(IPC.workStopCli, (event) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    if (browser.incognito) return false
    return browser.work.stopCli(profileId, canvasId)
  })
  handleUi(IPC.workRunStatus, (event) => {
    const { browser, canvasId } = workOrThrow(event)
    if (browser.incognito) return null
    return browser.work.getRunStatus(canvasId)
  })
  handleUi(IPC.workClusterActivity, (event) => {
    const browser = browserOf(event)
    if (browser.incognito) return { updatedAt: Date.now(), instances: [] }
    const reader = (browser.main ?? browser).clusterActivity
    return reader ? reader.snapshot() : { updatedAt: Date.now(), instances: [] }
  })
  handleUi(IPC.workToggleSplit, (event) => {
    const { workPages, canvasId } = workOrThrow(event)
    return workPages.toggleSplit(canvasId)
  })
  handleUi(IPC.workToggleExpand, (event) => {
    const { workPages, canvasId } = workOrThrow(event)
    return workPages.toggleExpand(canvasId)
  })
  handleUi(IPC.workSyncMessages, (event) => {
    const { browser, profileId, canvasId } = workOrThrow(event)
    return browser.work.syncMessages(profileId, canvasId)
  })

  handleUi(IPC.themePacksList, (event) => {
    const browser = uiOrThrow(event)
    return browser.incognito ? [] : (browser.main ?? browser).themePacks.listSummaries()
  })
  handleUi(IPC.themePacksGet, (event, id: string) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    const browser = uiOrThrow(event)
    if (browser.incognito) return null
    const pack = (browser.main ?? browser).themePacks.get(id)
    return pack ? { pack } : null
  })
  handleUi(IPC.themePacksImport, (event, rawJson: string) => {
    if (typeof rawJson !== 'string') throw new Error('rawJson must be a string')
    const browser = uiOrThrow(event)
    if (browser.incognito) return { ok: false as const, error: 'Theme packs cannot be imported in Incognito windows' }
    const result = (browser.main ?? browser).themePacks.importJson(rawJson)
    if (result.ok) browser.emitAll()
    return result
  })
  handleUi(IPC.themePacksExport, (event, id?: string, spaceId?: ID) => {
    if (id !== undefined && typeof id !== 'string') throw new Error('id must be a string')
    if (spaceId !== undefined && typeof spaceId !== 'string') throw new Error('spaceId must be a string')
    const browser = uiOrThrow(event)
    if (browser.incognito) return undefined
    const store = (browser.main ?? browser).themePacks
    if (id?.trim()) return store.exportJson(id.trim())
    const space = spaceId?.trim() ? browser.store.space(spaceId.trim()) : browser.space
    if (!space) return undefined
    const pack = store.exportSpaceAsPack(space, space.name, browser.state.settings.enabledChromeMods)
    return JSON.stringify(pack, null, 2)
  })
  handleUi(IPC.themePacksDelete, (event, id: string) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    const browser = uiOrThrow(event)
    if (browser.incognito) return false
    const deleted = (browser.main ?? browser).themePacks.delete(id)
    if (deleted) browser.emitAll()
    return deleted
  })
  handleUi(IPC.themePacksApply, (event, id: string, spaceId?: ID) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    if (spaceId !== undefined && typeof spaceId !== 'string') throw new Error('spaceId must be a string')
    const browser = uiOrThrow(event)
    if (browser.incognito) return { ok: false as const, error: 'Theme packs cannot be applied in Incognito windows' }
    const pack = (browser.main ?? browser).themePacks.get(id)
    if (!pack) return { ok: false as const, error: 'Theme pack not found' }
    const space = spaceId?.trim() ? browser.store.space(spaceId.trim()) : browser.space
    if (!space) return { ok: false as const, error: 'Space not found' }
    browser.dispatch({ type: 'updateSpace', id: space.id, chromeTheme: { ...pack.theme, packId: pack.id }, chromeStyle: 'space' })
    if (pack.defaultMods) {
      browser.dispatch({ type: 'settings', patch: { enabledChromeMods: pack.defaultMods } })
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
