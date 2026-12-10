import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  DIRECT_API_DEFAULTS,
  isValidProviderBaseUrl,
  type ApiProviderConfig,
  type ApiProvidersSnapshot,
  type DirectApiKind,
  type ProviderEnvironmentReport
} from '../../../shared/api-providers'
import type { CliMcpInjection, CliOutputMode, CliPreset, CliPresetsConfig } from '../../../shared/cli-presets'
import { cx } from '../api'
import { Icon } from '../icons'

export type ProviderSetupTab = 'api' | 'cli'

export interface ProviderSetupContentProps {
  initialTab?: ProviderSetupTab
  variant?: 'modal' | 'embedded'
  incognito?: boolean
  onChanged?: () => void
}

export interface ProviderSetupModalProps {
  open: boolean
  initialTab?: ProviderSetupTab
  incognito?: boolean
  onClose: () => void
  onChanged?: () => void
}

const BUILTIN_API_PROVIDER_IDS = new Set(['openai', 'anthropic', 'gemini-api', 'ollama-local'])

const API_KIND_OPTIONS: { value: DirectApiKind; label: string }[] = [
  { value: 'openai-compatible', label: 'OpenAI / Compatible API' },
  { value: 'anthropic', label: 'Anthropic Claude API' },
  { value: 'gemini', label: 'Google Gemini API' },
  { value: 'ollama', label: 'Ollama (Local HTTP)' }
]

const CLI_OUTPUT_MODES: { value: CliOutputMode; label: string }[] = [
  { value: 'text', label: 'Plain Text' },
  { value: 'stream-json', label: 'Stream JSON (NDJSON)' }
]

const CLI_MCP_MODES: { value: CliMcpInjection; label: string }[] = [
  { value: 'env', label: 'Env Vars (YARC_MCP_*)' },
  { value: 'claude-json-file', label: 'Claude JSON File' },
  { value: 'none', label: 'None' }
]

interface ApiDraft {
  id?: string
  label: string
  kind: DirectApiKind
  enabled: boolean
  baseUrl: string
  model: string
  apiKey: string
  systemPrompt: string
}

interface CliDraft {
  id?: string
  label: string
  enabled: boolean
  command: string
  argsText: string
  outputMode: CliOutputMode
  mcpInjection: CliMcpInjection
  instanceAlias: string
}

function makeApiDraftFromConfig(provider: ApiProviderConfig): ApiDraft {
  return {
    id: provider.id,
    label: provider.label,
    kind: provider.kind,
    enabled: provider.enabled,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: '',
    systemPrompt: provider.systemPrompt ?? ''
  }
}

function makeNewApiDraft(kind: DirectApiKind = 'openai-compatible'): ApiDraft {
  const defaults = DIRECT_API_DEFAULTS[kind]
  return {
    label: '',
    kind,
    enabled: true,
    baseUrl: defaults.baseUrl,
    model: defaults.model,
    apiKey: '',
    systemPrompt: ''
  }
}

function makeCliDraftFromPreset(preset: CliPreset): CliDraft {
  return {
    id: preset.id,
    label: preset.label,
    enabled: preset.enabled,
    command: preset.command,
    argsText: preset.argsTemplate.join('\n'),
    outputMode: preset.outputMode,
    mcpInjection: preset.mcpInjection,
    instanceAlias: preset.instanceAlias ?? ''
  }
}

function makeNewCliDraft(): CliDraft {
  return {
    label: '',
    enabled: true,
    command: '',
    argsText: '-p\n{{prompt}}',
    outputMode: 'text',
    mcpInjection: 'env',
    instanceAlias: ''
  }
}

function parseArgsLines(argsText: string): string[] {
  return argsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function makeUniquePresetId(label: string, existingIds: Set<string>): string {
  const base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'custom-cli'
  if (!existingIds.has(base)) return base
  let index = 2
  while (existingIds.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function isLoopbackBaseUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  const parsed = URL.parse(trimmed)
  if (!parsed) return false
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  return LOOPBACK_HOSTS.has(host)
}

export function isApiProviderReady(provider: ApiProviderConfig): boolean {
  return provider.enabled && (provider.kind === 'ollama' || isLoopbackBaseUrl(provider.baseUrl) || Boolean(provider.hasApiKey))
}

function ensureMcpEnv(mcpInjection: CliMcpInjection, env?: Record<string, string>): Record<string, string> | undefined {
  if (mcpInjection !== 'env') return env
  const hasUrl = Boolean(env?.YARC_MCP_URL)
  const hasToken = Boolean(env?.YARC_MCP_TOKEN)
  if (hasUrl && hasToken) return env
  return {
    ...env,
    ...(hasUrl ? {} : { YARC_MCP_URL: '{{mcpUrl}}' }),
    ...(hasToken ? {} : { YARC_MCP_TOKEN: '{{mcpToken}}' }),
    ...(env?.YARC_WORK_CANVAS_ID ? {} : { YARC_WORK_CANVAS_ID: '{{canvasId}}' })
  }
}

export function ProviderSetupContent({
  initialTab = 'api',
  variant = 'modal',
  incognito = false,
  onChanged
}: ProviderSetupContentProps) {
  const [activeTab, setActiveTab] = useState<ProviderSetupTab>(initialTab)
  const [apiSnapshot, setApiSnapshot] = useState<ApiProvidersSnapshot | null>(null)
  const [apiLoading, setApiLoading] = useState(true)
  const [apiBusyId, setApiBusyId] = useState<string | null>(null)
  const [editingApiId, setEditingApiId] = useState<string | null>(null)
  const [apiDraft, setApiDraft] = useState<ApiDraft | null>(null)
  const [addingApi, setAddingApi] = useState(false)
  const [newApiDraft, setNewApiDraft] = useState<ApiDraft>(() => makeNewApiDraft())

  const [envReport, setEnvReport] = useState<ProviderEnvironmentReport | null>(null)
  const [scanningEnv, setScanningEnv] = useState(false)
  const [presetsConfig, setPresetsConfig] = useState<CliPresetsConfig | null>(null)
  const [cliLoading, setCliLoading] = useState(true)
  const [cliBusy, setCliBusy] = useState(false)
  const [editingCliId, setEditingCliId] = useState<string | null>(null)
  const [cliDraft, setCliDraft] = useState<CliDraft | null>(null)
  const [addingCli, setAddingCli] = useState(false)
  const [newCliDraft, setNewCliDraft] = useState<CliDraft>(() => makeNewCliDraft())

  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    setActiveTab(initialTab)
  }, [initialTab])

  const notifyStatus = useCallback((text: string) => {
    setErrorMessage(null)
    setStatusMessage(text)
  }, [])

  const notifyError = useCallback((text: string) => {
    setStatusMessage(null)
    setErrorMessage(text)
  }, [])

  const loadApiProviders = useCallback(async () => {
    setApiLoading(true)
    try {
      const snap = await window.arc.workListApiProviders()
      setApiSnapshot(snap)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to load API providers')
    } finally {
      setApiLoading(false)
    }
  }, [notifyError])

  const loadPresets = useCallback(async () => {
    setCliLoading(true)
    try {
      const cfg = await window.arc.workListPresets()
      setPresetsConfig(cfg)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to load CLI presets')
    } finally {
      setCliLoading(false)
    }
  }, [notifyError])

  const scanEnvironment = useCallback(async () => {
    setScanningEnv(true)
    try {
      const report = await window.arc.workDetectProviders()
      setEnvReport(report)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to scan local AI tools')
    } finally {
      setScanningEnv(false)
    }
  }, [notifyError])

  useEffect(() => {
    void loadApiProviders()
    void loadPresets()
    void scanEnvironment()
  }, [loadApiProviders, loadPresets, scanEnvironment])

  const handleToggleApiEnabled = async (provider: ApiProviderConfig) => {
    if (incognito) return
    const nextEnabled = !provider.enabled
    const isCloudProvider = provider.kind !== 'ollama' && !isLoopbackBaseUrl(provider.baseUrl)
    if (nextEnabled && isCloudProvider && !provider.hasApiKey) {
      setAddingApi(false)
      setEditingApiId(provider.id)
      setApiDraft({ ...makeApiDraftFromConfig(provider), enabled: true })
      notifyError('Enter an API key before enabling this cloud provider.')
      return
    }
    setApiBusyId(provider.id)
    setErrorMessage(null)
    try {
      const next = await window.arc.workSaveApiProvider({
        id: provider.id,
        label: provider.label,
        kind: provider.kind,
        enabled: nextEnabled,
        baseUrl: provider.baseUrl,
        model: provider.model,
        systemPrompt: provider.systemPrompt
      })
      setApiSnapshot(next)
      if (editingApiId === provider.id) {
        const updated = next.providers.find((item) => item.id === provider.id)
        if (updated) setApiDraft((prev) => (prev ? { ...prev, enabled: updated.enabled } : makeApiDraftFromConfig(updated)))
      }
      notifyStatus(`${provider.label} ${nextEnabled ? 'enabled' : 'disabled'}.`)
      onChanged?.()
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to update API provider')
    } finally {
      setApiBusyId(null)
    }
  }

  const handleStartEditApi = (provider: ApiProviderConfig) => {
    if (editingApiId === provider.id) {
      setEditingApiId(null)
      setApiDraft(null)
      return
    }
    setAddingApi(false)
    setEditingApiId(provider.id)
    setApiDraft(makeApiDraftFromConfig(provider))
    setErrorMessage(null)
  }

  const handleSaveApiDraft = async (draft: ApiDraft, isNew: boolean) => {
    if (incognito) return
    const label = draft.label.trim()
    const baseUrl = draft.baseUrl.trim()
    const model = draft.model.trim()
    const trimmedKey = draft.apiKey.trim()
    if (!label) {
      notifyError('Provider label is required.')
      return
    }
    if (!isValidProviderBaseUrl(baseUrl)) {
      notifyError('Base URL must be a valid http:// or https:// URL.')
      return
    }
    if (!model) {
      notifyError('Model name is required.')
      return
    }
    const existingProvider = !isNew && draft.id
      ? apiSnapshot?.providers.find((item) => item.id === draft.id)
      : undefined
    const isCloudProvider = draft.kind !== 'ollama' && !isLoopbackBaseUrl(baseUrl)
    if (draft.enabled && isCloudProvider && !trimmedKey && !existingProvider?.hasApiKey) {
      notifyError('Enter an API key before enabling this cloud provider.')
      return
    }

    const busyKey = isNew ? '__new__' : (draft.id ?? '__edit__')
    setApiBusyId(busyKey)
    setErrorMessage(null)
    try {
      const next = await window.arc.workSaveApiProvider({
        id: isNew ? undefined : draft.id,
        label,
        kind: draft.kind,
        enabled: draft.enabled,
        baseUrl,
        model,
        apiKey: trimmedKey.length > 0 ? trimmedKey : undefined,
        systemPrompt: draft.systemPrompt.trim() || undefined
      })
      setApiSnapshot(next)
      if (isNew) {
        setAddingApi(false)
        setNewApiDraft(makeNewApiDraft())
        notifyStatus(`Added API provider "${label}".`)
      } else {
        setEditingApiId(null)
        setApiDraft(null)
        notifyStatus(`Saved "${label}".`)
      }
      onChanged?.()
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to save API provider')
    } finally {
      setApiBusyId(null)
    }
  }

  const handleClearApiKey = async (provider: ApiProviderConfig) => {
    if (incognito) return
    setApiBusyId(provider.id)
    setErrorMessage(null)
    try {
      const next = await window.arc.workSaveApiProvider({
        id: provider.id,
        label: provider.label,
        kind: provider.kind,
        enabled: provider.enabled,
        baseUrl: provider.baseUrl,
        model: provider.model,
        apiKey: '',
        systemPrompt: provider.systemPrompt
      })
      setApiSnapshot(next)
      if (editingApiId === provider.id) {
        setApiDraft((prev) => (prev ? { ...prev, apiKey: '' } : null))
      }
      notifyStatus(`Cleared stored API key for "${provider.label}".`)
      onChanged?.()
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to clear API key')
    } finally {
      setApiBusyId(null)
    }
  }

  const handleSetDefaultApi = async (providerId: string, label: string) => {
    if (incognito) return
    setApiBusyId(providerId)
    setErrorMessage(null)
    try {
      const next = await window.arc.workSetDefaultApiProvider(providerId)
      setApiSnapshot(next)
      notifyStatus(`Set "${label}" as default Direct API provider.`)
      onChanged?.()
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to set default API provider')
    } finally {
      setApiBusyId(null)
    }
  }

  const handleDeleteApi = async (providerId: string, label: string) => {
    if (incognito) return
    setApiBusyId(providerId)
    setErrorMessage(null)
    try {
      const next = await window.arc.workDeleteApiProvider(providerId)
      setApiSnapshot(next)
      if (editingApiId === providerId) {
        setEditingApiId(null)
        setApiDraft(null)
      }
      notifyStatus(`Deleted "${label}".`)
      onChanged?.()
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to delete API provider')
    } finally {
      setApiBusyId(null)
    }
  }

  const persistPresets = async (nextConfig: CliPresetsConfig, successText: string): Promise<boolean> => {
    if (incognito) return false
    setCliBusy(true)
    setErrorMessage(null)
    try {
      const saved = await window.arc.workSavePresets(nextConfig)
      setPresetsConfig(saved)
      notifyStatus(successText)
      onChanged?.()
      return true
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to save CLI presets')
      return false
    } finally {
      setCliBusy(false)
    }
  }

  const handleTogglePresetEnabled = async (preset: CliPreset) => {
    if (incognito || !presetsConfig) return
    const nextEnabled = !preset.enabled
    const nextPresets = presetsConfig.presets.map((item) =>
      item.id === preset.id ? { ...item, enabled: nextEnabled } : item
    )
    const nextDefault =
      nextEnabled && !presetsConfig.presets.some((item) => item.enabled)
        ? preset.id
        : presetsConfig.defaultPresetId
    const ok = await persistPresets(
      { ...presetsConfig, defaultPresetId: nextDefault, presets: nextPresets },
      `${preset.label} ${nextEnabled ? 'enabled' : 'disabled'}.`
    )
    if (ok && editingCliId === preset.id) {
      setCliDraft((prev) => (prev ? { ...prev, enabled: nextEnabled } : prev))
    }
  }

  const handleSetDefaultPreset = async (preset: CliPreset) => {
    if (incognito || !presetsConfig) return
    await persistPresets(
      { ...presetsConfig, defaultPresetId: preset.id },
      `Set "${preset.label}" as default CLI preset.`
    )
  }

  const handleSaveCliDraft = async (draft: CliDraft, isNew: boolean) => {
    if (incognito || !presetsConfig) return
    const label = draft.label.trim()
    const command = draft.command.trim()
    const argsTemplate = parseArgsLines(draft.argsText)
    if (!label) {
      notifyError('Preset label is required.')
      return
    }
    if (!command) {
      notifyError('CLI command is required.')
      return
    }

    const existingIds = new Set(presetsConfig.presets.map((item) => item.id))
    const instanceAlias = draft.instanceAlias.trim() || undefined

    if (isNew) {
      const id = makeUniquePresetId(label, existingIds)
      const created: CliPreset = {
        id,
        label,
        enabled: draft.enabled,
        command,
        argsTemplate,
        mcpInjection: draft.mcpInjection,
        env:
          draft.mcpInjection === 'none'
            ? undefined
            : {
                YARC_MCP_URL: '{{mcpUrl}}',
                YARC_MCP_TOKEN: '{{mcpToken}}',
                YARC_WORK_CANVAS_ID: '{{canvasId}}'
              },
        outputMode: draft.outputMode,
        instanceAlias
      }
      const nextDefault = presetsConfig.presets.some((p) => p.enabled) ? presetsConfig.defaultPresetId : id
      const ok = await persistPresets(
        {
          ...presetsConfig,
          defaultPresetId: nextDefault,
          presets: [...presetsConfig.presets, created]
        },
        `Added CLI preset "${label}".`
      )
      if (ok) {
        setAddingCli(false)
        setNewCliDraft(makeNewCliDraft())
      }
      return
    }

    const nextPresets = presetsConfig.presets.map((item) => {
      if (item.id !== draft.id) return item
      return {
        ...item,
        label,
        enabled: draft.enabled,
        command,
        argsTemplate,
        mcpInjection: draft.mcpInjection,
        env: ensureMcpEnv(draft.mcpInjection, item.env),
        outputMode: draft.outputMode,
        instanceAlias
      }
    })
    const ok = await persistPresets({ ...presetsConfig, presets: nextPresets }, `Saved CLI preset "${label}".`)
    if (ok) {
      setEditingCliId(null)
      setCliDraft(null)
    }
  }

  const handleDeletePreset = async (preset: CliPreset) => {
    if (incognito || !presetsConfig || presetsConfig.presets.length <= 1) return
    const remaining = presetsConfig.presets.filter((item) => item.id !== preset.id)
    const nextDefault =
      presetsConfig.defaultPresetId === preset.id
        ? (remaining.find((item) => item.enabled)?.id ?? remaining[0].id)
        : presetsConfig.defaultPresetId
    const ok = await persistPresets(
      { ...presetsConfig, defaultPresetId: nextDefault, presets: remaining },
      `Deleted CLI preset "${preset.label}".`
    )
    if (ok && editingCliId === preset.id) {
      setEditingCliId(null)
      setCliDraft(null)
    }
  }

  const handleKindChange = (draft: ApiDraft, nextKind: DirectApiKind, setDraft: (next: ApiDraft) => void) => {
    const prevDefaults = DIRECT_API_DEFAULTS[draft.kind]
    const nextDefaults = DIRECT_API_DEFAULTS[nextKind]
    const shouldUpdateUrl = !draft.baseUrl.trim() || draft.baseUrl.trim() === prevDefaults.baseUrl
    const shouldUpdateModel = !draft.model.trim() || draft.model.trim() === prevDefaults.model
    setDraft({
      ...draft,
      kind: nextKind,
      baseUrl: shouldUpdateUrl ? nextDefaults.baseUrl : draft.baseUrl,
      model: shouldUpdateModel ? nextDefaults.model : draft.model
    })
  }

  const renderApiForm = (
    draft: ApiDraft,
    setDraft: (next: ApiDraft) => void,
    options: {
      isNew: boolean
      existing?: ApiProviderConfig
      isDefault?: boolean
      canDelete?: boolean
      onCancel: () => void
    }
  ) => {
    const busy = apiBusyId !== null
    const requiresKey = DIRECT_API_DEFAULTS[draft.kind].requiresKey
    const keyPlaceholder = options.existing?.hasApiKey
      ? `Saved (${options.existing.apiKeyHint ?? 'stored'}) - leave blank to keep`
      : requiresKey
        ? 'Paste API key...'
        : 'Optional for local Ollama'

    return (
      <div className="provider-form" data-testid={options.isNew ? 'provider-api-new-form' : `provider-api-edit-form-${draft.id}`}>
        <div className="provider-form-grid">
          <label className="provider-field">
            <span>Label</span>
            <input
              type="text"
              className="provider-input"
              value={draft.label}
              placeholder="e.g. OpenAI GPT-4o or Local LM Studio"
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
            />
          </label>
          <label className="provider-field">
            <span>API Protocol</span>
            <select
              className="provider-select"
              value={draft.kind}
              onChange={(event) => handleKindChange(draft, event.target.value as DirectApiKind, setDraft)}
            >
              {API_KIND_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="provider-field provider-field-wide">
            <span>Base URL</span>
            <input
              type="text"
              className="provider-input is-mono"
              value={draft.baseUrl}
              placeholder={DIRECT_API_DEFAULTS[draft.kind].baseUrl}
              onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </label>
          <label className="provider-field">
            <span>Model</span>
            <input
              type="text"
              className="provider-input is-mono"
              value={draft.model}
              placeholder={DIRECT_API_DEFAULTS[draft.kind].model}
              onChange={(event) => setDraft({ ...draft, model: event.target.value })}
            />
          </label>
          <label className="provider-field">
            <span>API Key</span>
            <div className="provider-key-row">
              <input
                type="password"
                className="provider-input is-mono"
                autoComplete="off"
                value={draft.apiKey}
                placeholder={keyPlaceholder}
                onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
              />
              {options.existing?.hasApiKey ? (
                <button
                  type="button"
                  className="provider-btn provider-btn-subtle"
                  disabled={incognito || busy}
                  onClick={() => void handleClearApiKey(options.existing!)}
                >
                  Clear Key
                </button>
              ) : null}
            </div>
          </label>
          <label className="provider-field provider-field-wide">
            <span>System Prompt (Optional)</span>
            <textarea
              className="provider-textarea"
              rows={2}
              value={draft.systemPrompt}
              placeholder="Optional instructions prepended to Direct API requests..."
              onChange={(event) => setDraft({ ...draft, systemPrompt: event.target.value })}
            />
          </label>
        </div>

        <div className="provider-form-footer">
          <label className="provider-check">
            <input
              type="checkbox"
              checked={draft.enabled}
              disabled={incognito}
              onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
            />
            <span>Enabled</span>
          </label>
          <div className="provider-form-actions">
            {!options.isNew && options.existing && !options.isDefault ? (
              <button
                type="button"
                className="provider-btn"
                disabled={incognito || busy}
                onClick={() => void handleSetDefaultApi(options.existing!.id, options.existing!.label)}
              >
                Set Default
              </button>
            ) : null}
            {!options.isNew && options.existing && options.canDelete ? (
              <button
                type="button"
                className="provider-btn provider-btn-danger"
                disabled={incognito || busy}
                onClick={() => void handleDeleteApi(options.existing!.id, options.existing!.label)}
              >
                Delete
              </button>
            ) : null}
            <button type="button" className="provider-btn" disabled={busy} onClick={options.onCancel}>
              Cancel
            </button>
            <button
              type="button"
              className="provider-btn provider-btn-primary"
              disabled={incognito || busy}
              onClick={() => void handleSaveApiDraft(draft, options.isNew)}
            >
              {options.isNew ? 'Add Provider' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const renderCliForm = (
    draft: CliDraft,
    setDraft: (next: CliDraft) => void,
    options: {
      isNew: boolean
      existing?: CliPreset
      isDefault?: boolean
      canDelete?: boolean
      onCancel: () => void
    }
  ) => (
    <div className="provider-form" data-testid={options.isNew ? 'provider-cli-new-form' : `provider-cli-edit-form-${draft.id}`}>
      <div className="provider-form-grid">
        <label className="provider-field">
          <span>Label</span>
          <input
            type="text"
            className="provider-input"
            value={draft.label}
            placeholder="e.g. Claude Code or Gemini CLI"
            onChange={(event) => setDraft({ ...draft, label: event.target.value })}
          />
        </label>
        <label className="provider-field">
          <span>Command</span>
          <input
            type="text"
            className="provider-input is-mono"
            value={draft.command}
            placeholder="e.g. claude, codex, opencode, gemini"
            onChange={(event) => setDraft({ ...draft, command: event.target.value })}
          />
        </label>
        <label className="provider-field provider-field-wide">
          <span>Arguments (one argument per line; supports {'{{prompt}}'}, {'{{mcpConfigFile}}'})</span>
          <textarea
            className="provider-textarea is-mono"
            rows={3}
            value={draft.argsText}
            placeholder={'-p\n{{prompt}}'}
            onChange={(event) => setDraft({ ...draft, argsText: event.target.value })}
          />
        </label>
        <label className="provider-field">
          <span>Output Mode</span>
          <select
            className="provider-select"
            value={draft.outputMode}
            onChange={(event) => setDraft({ ...draft, outputMode: event.target.value as CliOutputMode })}
          >
            {CLI_OUTPUT_MODES.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="provider-field">
          <span>MCP Injection</span>
          <select
            className="provider-select"
            value={draft.mcpInjection}
            onChange={(event) => setDraft({ ...draft, mcpInjection: event.target.value as CliMcpInjection })}
          >
            {CLI_MCP_MODES.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="provider-field provider-field-wide">
          <span>Agent Alias (Optional)</span>
          <input
            type="text"
            className="provider-input is-mono"
            value={draft.instanceAlias}
            placeholder="e.g. claude, codex, agy1"
            onChange={(event) => setDraft({ ...draft, instanceAlias: event.target.value })}
          />
        </label>
      </div>

      <div className="provider-form-footer">
        <label className="provider-check">
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={incognito}
            onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
          />
          <span>Enabled</span>
        </label>
        <div className="provider-form-actions">
          {!options.isNew && options.existing && !options.isDefault ? (
            <button
              type="button"
              className="provider-btn"
              disabled={incognito || cliBusy}
              onClick={() => void handleSetDefaultPreset(options.existing!)}
            >
              Set Default
            </button>
          ) : null}
          {!options.isNew && options.existing && options.canDelete ? (
            <button
              type="button"
              className="provider-btn provider-btn-danger"
              disabled={incognito || cliBusy}
              onClick={() => void handleDeletePreset(options.existing!)}
            >
              Delete
            </button>
          ) : null}
          <button type="button" className="provider-btn" disabled={cliBusy} onClick={options.onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="provider-btn provider-btn-primary"
            disabled={incognito || cliBusy}
            onClick={() => void handleSaveCliDraft(draft, options.isNew)}
          >
            {options.isNew ? 'Add CLI Preset' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )

  return (
    <div className={cx('provider-setup', `is-${variant}`)} data-testid="provider-setup-content">
      <div className="provider-tabs" role="tablist" aria-label="AI Provider Setup Tabs">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'api'}
          className={cx('provider-tab', activeTab === 'api' && 'is-active')}
          data-testid="provider-tab-api"
          onClick={() => {
            setActiveTab('api')
            setErrorMessage(null)
          }}
        >
          Direct API (No CLI)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'cli'}
          className={cx('provider-tab', activeTab === 'cli' && 'is-active')}
          data-testid="provider-tab-cli"
          onClick={() => {
            setActiveTab('cli')
            setErrorMessage(null)
          }}
        >
          Local CLI &amp; T3
        </button>
      </div>

      {incognito ? (
        <div className="provider-banner" role="note" data-testid="provider-setup-incognito">
          <Icon name="lock" size={13} />
          <span className="provider-banner-text">
            Incognito mode: AI provider configuration is read-only.
          </span>
        </div>
      ) : null}

      {errorMessage ? (
        <div className="provider-banner is-error" role="alert" data-testid="provider-setup-error">
          <Icon name="warning" size={13} />
          <span className="provider-banner-text">{errorMessage}</span>
          <button
            type="button"
            className="provider-icon-btn"
            aria-label="Dismiss message"
            onClick={() => setErrorMessage(null)}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      ) : null}

      {statusMessage ? (
        <div className="provider-banner is-ok" role="status" data-testid="provider-setup-status">
          <Icon name="check" size={13} />
          <span className="provider-banner-text">{statusMessage}</span>
          <button
            type="button"
            className="provider-icon-btn"
            aria-label="Dismiss status"
            onClick={() => setStatusMessage(null)}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      ) : null}

      {activeTab === 'api' ? (
        <div className="provider-tab-panel" role="tabpanel" aria-label="Direct API (No CLI)">
          <div className="provider-section-head">
            <div className="provider-security-note" data-testid="provider-encryption-note">
              <Icon name="lock" size={12} />
              <span>
                {apiSnapshot?.encryptionAvailable
                  ? 'API keys encrypted with OS keychain'
                  : 'Run AI models directly over HTTP without installing a CLI or T3 Code.'}
              </span>
            </div>
            <button
              type="button"
              className="provider-btn provider-btn-primary"
              data-testid="provider-add-api-btn"
              disabled={incognito}
              onClick={() => {
                if (incognito) return
                setEditingApiId(null)
                setApiDraft(null)
                setAddingApi((prev) => !prev)
                setNewApiDraft(makeNewApiDraft())
              }}
            >
              <Icon name="plus" size={11} />
              <span>Add Custom API</span>
            </button>
          </div>

          {addingApi
            ? renderApiForm(newApiDraft, setNewApiDraft, {
                isNew: true,
                onCancel: () => {
                  setAddingApi(false)
                  setNewApiDraft(makeNewApiDraft())
                }
              })
            : null}

          {apiLoading && !apiSnapshot ? (
            <div className="provider-empty">Loading Direct API providers...</div>
          ) : (
            <div className="provider-list" data-testid="provider-api-list">
              {(apiSnapshot?.providers ?? []).map((provider) => {
                const isDefault = provider.id === apiSnapshot?.defaultProviderId
                const isReady = isApiProviderReady(provider)
                const isEditing = editingApiId === provider.id
                const canDelete = !BUILTIN_API_PROVIDER_IDS.has(provider.id)
                const requiresKey = DIRECT_API_DEFAULTS[provider.kind].requiresKey

                return (
                  <div
                    key={provider.id}
                    className={cx('provider-card', provider.enabled && 'is-enabled', isEditing && 'is-expanded')}
                    data-testid={`provider-api-card-${provider.id}`}
                  >
                    <div className="provider-card-row">
                      <label className="provider-toggle-wrap" title={provider.enabled ? 'Disable provider' : 'Enable provider'}>
                        <input
                          type="checkbox"
                          checked={provider.enabled}
                          disabled={incognito || apiBusyId !== null}
                          aria-label={`Enable ${provider.label}`}
                          onChange={() => void handleToggleApiEnabled(provider)}
                        />
                      </label>
                      <div className="provider-card-info">
                        <div className="provider-card-title-row">
                          <span className="provider-card-title">{provider.label}</span>
                          {isReady ? <span className="provider-badge is-ok">[READY]</span> : null}
                          {isDefault ? <span className="provider-badge is-accent">[DEFAULT]</span> : null}
                          {requiresKey && provider.hasApiKey ? (
                            <span className="provider-badge">[KEY SET]</span>
                          ) : null}
                          {!requiresKey ? <span className="provider-badge">[LOCAL]</span> : null}
                        </div>
                        <div className="provider-card-sub">
                          <span className="provider-mono">{provider.model}</span>
                          <span className="provider-sep">|</span>
                          <span className="provider-mono">{provider.baseUrl}</span>
                          {provider.apiKeyHint ? (
                            <>
                              <span className="provider-sep">|</span>
                              <span className="provider-mono">Key: {provider.apiKeyHint}</span>
                            </>
                          ) : null}
                        </div>
                      </div>
                      <div className="provider-card-actions">
                        {!isDefault ? (
                          <button
                            type="button"
                            className="provider-btn provider-btn-subtle"
                            disabled={incognito || apiBusyId !== null}
                            onClick={() => void handleSetDefaultApi(provider.id, provider.label)}
                          >
                            Set Default
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="provider-btn"
                          onClick={() => handleStartEditApi(provider)}
                        >
                          {isEditing ? 'Close' : 'Configure'}
                        </button>
                      </div>
                    </div>

                    {isEditing && apiDraft
                      ? renderApiForm(apiDraft, setApiDraft, {
                          isNew: false,
                          existing: provider,
                          isDefault,
                          canDelete,
                          onCancel: () => {
                            setEditingApiId(null)
                            setApiDraft(null)
                          }
                        })
                      : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="provider-tab-panel" role="tabpanel" aria-label="Local CLI and T3">
          <div className="provider-subsection">
            <div className="provider-section-head">
              <h4 className="provider-section-title">Detected Local Tools &amp; T3 Code</h4>
              <button
                type="button"
                className="provider-btn"
                data-testid="provider-rescan-btn"
                disabled={scanningEnv}
                onClick={() => void scanEnvironment()}
              >
                <Icon name="reload" size={11} />
                <span>{scanningEnv ? 'Scanning...' : 'Re-scan'}</span>
              </button>
            </div>

            <div className="provider-detect-list" data-testid="provider-detect-list">
              <div className="provider-detect-row" data-testid="provider-detect-t3">
                <div className="provider-detect-main">
                  <div className="provider-card-title-row">
                    <span className="provider-card-title">T3 Code</span>
                    <span className={cx('provider-badge', envReport?.t3Available ? 'is-ok' : 'is-muted')}>
                      {envReport?.t3Available ? '[INSTALLED]' : '[NOT FOUND]'}
                    </span>
                  </div>
                  <div className="provider-card-sub">
                    {envReport?.t3Available
                      ? 'Managed multi-agent orchestrator connected.'
                      : 'Optional. Install T3 Code or run any Local CLI / Direct API provider.'}
                  </div>
                </div>
              </div>

              {envReport?.cliTools.map((tool) => (
                <div key={tool.id} className="provider-detect-row" data-testid={`provider-detect-${tool.id}`}>
                  <div className="provider-detect-main">
                    <div className="provider-card-title-row">
                      <span className="provider-card-title">{tool.label}</span>
                      <span className="provider-mono provider-cmd-pill">{tool.command}</span>
                      <span className={cx('provider-badge', tool.installed ? 'is-ok' : 'is-muted')}>
                        {tool.installed ? '[INSTALLED]' : '[NOT FOUND]'}
                      </span>
                    </div>
                    <div className="provider-card-sub provider-mono">
                      {tool.installed && tool.resolvedPath ? tool.resolvedPath : tool.installHint}
                    </div>
                  </div>
                </div>
              ))}

              {!envReport && scanningEnv ? (
                <div className="provider-empty">Scanning PATH for installed AI CLI tools...</div>
              ) : null}
            </div>
          </div>

          <div className="provider-subsection">
            <div className="provider-section-head">
              <h4 className="provider-section-title">CLI Presets</h4>
              <div className="provider-head-actions">
                <button
                  type="button"
                  className="provider-btn"
                  data-testid="provider-open-presets-json"
                  onClick={() => void window.arc.workOpenPresets()}
                >
                  <span>Open JSON...</span>
                  <Icon name="external" size={11} />
                </button>
                <button
                  type="button"
                  className="provider-btn provider-btn-primary"
                  data-testid="provider-add-cli-btn"
                  disabled={incognito}
                  onClick={() => {
                    if (incognito) return
                    setEditingCliId(null)
                    setCliDraft(null)
                    setAddingCli((prev) => !prev)
                    setNewCliDraft(makeNewCliDraft())
                  }}
                >
                  <Icon name="plus" size={11} />
                  <span>Add Custom CLI</span>
                </button>
              </div>
            </div>

            {addingCli
              ? renderCliForm(newCliDraft, setNewCliDraft, {
                  isNew: true,
                  onCancel: () => {
                    setAddingCli(false)
                    setNewCliDraft(makeNewCliDraft())
                  }
                })
              : null}

            {cliLoading && !presetsConfig ? (
              <div className="provider-empty">Loading CLI presets...</div>
            ) : (
              <div className="provider-list" data-testid="provider-cli-list">
                {(presetsConfig?.presets ?? []).map((preset) => {
                  const isDefault = preset.id === presetsConfig?.defaultPresetId
                  const isEditing = editingCliId === preset.id
                  const canDelete = (presetsConfig?.presets.length ?? 0) > 1

                  return (
                    <div
                      key={preset.id}
                      className={cx('provider-card', preset.enabled && 'is-enabled', isEditing && 'is-expanded')}
                      data-testid={`provider-cli-card-${preset.id}`}
                    >
                      <div className="provider-card-row">
                        <label className="provider-toggle-wrap" title={preset.enabled ? 'Disable preset' : 'Enable preset'}>
                          <input
                            type="checkbox"
                            checked={preset.enabled}
                            disabled={incognito || cliBusy}
                            aria-label={`Enable ${preset.label}`}
                            onChange={() => void handleTogglePresetEnabled(preset)}
                          />
                        </label>
                        <div className="provider-card-info">
                          <div className="provider-card-title-row">
                            <span className="provider-card-title">{preset.label}</span>
                            {preset.instanceAlias ? <span className="provider-badge">{preset.instanceAlias}</span> : null}
                            {isDefault ? <span className="provider-badge is-accent">[DEFAULT]</span> : null}
                          </div>
                          <div className="provider-card-sub provider-mono">
                            {preset.command} {preset.argsTemplate.join(' ')}
                          </div>
                        </div>
                        <div className="provider-card-actions">
                          {!isDefault ? (
                            <button
                              type="button"
                              className="provider-btn provider-btn-subtle"
                              disabled={incognito || cliBusy}
                              onClick={() => void handleSetDefaultPreset(preset)}
                            >
                              Set Default
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="provider-btn"
                            onClick={() => {
                              if (isEditing) {
                                setEditingCliId(null)
                                setCliDraft(null)
                              } else {
                                setAddingCli(false)
                                setEditingCliId(preset.id)
                                setCliDraft(makeCliDraftFromPreset(preset))
                                setErrorMessage(null)
                              }
                            }}
                          >
                            {isEditing ? 'Close' : 'Edit'}
                          </button>
                        </div>
                      </div>

                      {isEditing && cliDraft
                        ? renderCliForm(cliDraft, setCliDraft, {
                            isNew: false,
                            existing: preset,
                            isDefault,
                            canDelete,
                            onCancel: () => {
                              setEditingCliId(null)
                              setCliDraft(null)
                            }
                          })
                        : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function ProviderSetupModal({ open, initialTab = 'api', incognito = false, onClose, onChanged }: ProviderSetupModalProps) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="work-provider-modal-backdrop"
      data-testid="work-provider-setup-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="work-provider-modal"
        role="dialog"
        aria-modal="true"
        aria-label="AI Provider Setup"
        data-testid="work-provider-setup-modal"
      >
        <div className="work-provider-modal-header">
          <div className="work-provider-modal-title-group">
            <h2 className="work-provider-modal-title">AI Provider Setup</h2>
            <p className="work-provider-modal-subtitle">
              Configure Direct HTTP APIs (OpenAI, Anthropic, Gemini, Ollama) or Local CLI tools.
            </p>
          </div>
          <button
            type="button"
            className="work-provider-modal-close"
            aria-label="Close AI Provider Setup"
            data-testid="work-provider-setup-close"
            onClick={onClose}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="work-provider-modal-body">
          <ProviderSetupContent initialTab={initialTab} variant="modal" incognito={incognito} onChanged={onChanged} />
        </div>
      </div>
    </div>,
    document.body
  )
}
