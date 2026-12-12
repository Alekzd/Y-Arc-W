import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import type { ApiProviderConfig, DirectApiKind } from '../../../shared/api-providers'
import type { CliPreset, CliRunInfo } from '../../../shared/cli-presets'
import {
  resolveT3Options,
  type T3Catalog,
  type T3ModelInfo,
  type T3ProviderInstance,
  type WorkCanvasT3Binding,
  type WorkCanvasT3BindingPatch
} from '../../../shared/t3-bridge'
import { spaceItems } from '../../../shared/tree'
import type { AppState, ID } from '../../../shared/types'
import { AgentBrandIcon, resolveAgentBrand } from '../agent-brand'
import { activeSpace, cx, dispatch, displayHost } from '../api'
import { Icon } from '../icons'
import type { ProviderSetupTab } from './ProviderSetupModal'

const LazyProviderSetupModal = lazy(() =>
  import('./ProviderSetupModal').then((m) => ({ default: m.ProviderSetupModal }))
)

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function isLoopbackBaseUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  const parsed = URL.parse(trimmed)
  if (!parsed) return false
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase().replace(/\.+$/, ''))
}

function isApiProviderReady(provider: ApiProviderConfig): boolean {
  return provider.enabled && (provider.kind === 'ollama' || isLoopbackBaseUrl(provider.baseUrl) || Boolean(provider.hasApiKey))
}

interface WorkComposerProps {
  appState: AppState | undefined
  canvasId?: ID
  spaceId?: ID
  runInfo: CliRunInfo | null
  onRunStarted: (run: CliRunInfo) => void
  onRunStopped: () => void
}

interface AttachableTab {
  id: ID
  title: string
  url: string
  host: string
}

export type ComposerMode = 't3' | 'cli' | 'api'
type ComposerMenu = 'model' | 'option' | 'project' | 'tabs'

const API_KIND_COLORS: Record<DirectApiKind, string> = {
  'openai-compatible': '#10b981',
  anthropic: '#e07a5f',
  gemini: '#4285f4',
  ollama: '#a78bfa'
}

function apiProviderBrand(provider: ApiProviderConfig) {
  return resolveAgentBrand(provider.id, `${provider.kind} ${provider.label} ${provider.model}`, API_KIND_COLORS[provider.kind])
}

export function resolveT3Selection(providers: T3ProviderInstance[], providerId?: string, modelSlug?: string) {
  const provider = providers.find((item) => item.id === providerId)
  const model = provider?.models.find((item) => item.slug === modelSlug)
  return provider && model ? { provider, model } : undefined
}

const POPOVER_MARGIN = 12
const POPOVER_TOP_MARGIN = 64
const POPOVER_GAP = 8

export function AnchoredPopover({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const fitPopover = useCallback(() => {
    const popover = popoverRef.current
    const trigger = popover?.parentElement?.querySelector(':scope > button')
    if (!popover || !trigger) return

    const triggerRect = trigger.getBoundingClientRect()
    const composer = popover.closest('.work-composer, .canvas-ai-composer')
    const composerRect = composer?.getBoundingClientRect()
    const bottomOffset = composerRect ? Math.max(0, triggerRect.top - composerRect.top) + POPOVER_GAP : POPOVER_GAP
    const anchorTop = composerRect ? composerRect.top : triggerRect.top
    popover.style.setProperty('--work-popover-bottom', `${Math.ceil(bottomOffset)}px`)
    popover.style.setProperty('--work-popover-shift-x', '0px')
    const { left, right } = popover.getBoundingClientRect()
    const rightLimit = window.innerWidth - POPOVER_MARGIN
    const shiftX = right > rightLimit ? rightLimit - right : Math.max(0, POPOVER_MARGIN - left)
    const maxHeight = Math.max(140, Math.floor(anchorTop - POPOVER_TOP_MARGIN - POPOVER_GAP))
    popover.style.setProperty('--work-popover-shift-x', `${shiftX}px`)
    popover.style.setProperty('--work-popover-max-height', `${maxHeight}px`)
  }, [])

  useLayoutEffect(() => {
    fitPopover()
    const wrap = popoverRef.current?.parentElement
    if (!wrap) return
    const observer = new ResizeObserver(fitPopover)
    observer.observe(wrap)
    const composer = wrap.closest('.work-composer, .canvas-ai-composer')
    if (composer) observer.observe(composer)
    window.addEventListener('resize', fitPopover)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', fitPopover)
    }
  }, [fitPopover])

  return <div {...props} ref={popoverRef} className={cx('work-composer-popover', className)} />
}

export function t3ProviderBrand(provider: T3ProviderInstance) {
  return resolveAgentBrand(provider.id, provider.driver, provider.accentColor)
}

export function ComposerModeSwitch({
  mode,
  t3Available,
  onChange
}: {
  mode: ComposerMode
  t3Available: boolean
  onChange: (mode: ComposerMode) => void
}) {
  return (
    <div className="work-t3-mode-switch" role="group" aria-label="Run mode">
      {t3Available ? (
        <button type="button" aria-pressed={mode === 't3'} onClick={() => onChange('t3')}>
          T3 Code
        </button>
      ) : null}
      <button
        type="button"
        aria-label={mode !== 'cli' ? 'Switch to Local CLI' : undefined}
        aria-pressed={mode === 'cli'}
        onClick={() => onChange('cli')}
      >
        Local CLI
      </button>
      <button
        type="button"
        aria-label={mode !== 'api' ? 'Switch to Direct API' : undefined}
        aria-pressed={mode === 'api'}
        onClick={() => onChange('api')}
      >
        Direct API
      </button>
    </div>
  )
}

export function T3ModelPopover({
  providers,
  favorites,
  saving,
  selectedProvider,
  selectedModel,
  onSelect,
  onModeChange,
  onOpenSetup
}: {
  providers: T3ProviderInstance[]
  favorites: T3Catalog['favorites']
  saving: boolean
  selectedProvider?: T3ProviderInstance
  selectedModel?: T3ModelInfo
  onSelect: (provider: T3ProviderInstance, model: T3ModelInfo) => void
  onModeChange: (mode: ComposerMode) => void
  onOpenSetup: () => void
}) {
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState<string>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const effectiveProviderFilter =
    providerFilter === 'all' || providers.some((provider) => provider.id === providerFilter) ? providerFilter : 'all'
  const terms = query.trim().toLowerCase().split(/\s+/)
  const matches = (provider: T3ProviderInstance, model: T3ModelInfo) => {
    if (effectiveProviderFilter !== 'all' && provider.id !== effectiveProviderFilter) return false
    const search = `${provider.displayName} ${provider.id} ${provider.driver} ${provider.planLabel ?? ''} ${model.name} ${model.slug}`.toLowerCase()
    return terms.every((term) => search.includes(term))
  }
  const groups = providers
    .map((provider) => ({ provider, models: provider.models.filter((model) => matches(provider, model)) }))
    .filter(({ models }) => models.length > 0)
  const favoriteModels = favorites.flatMap((favorite) => {
    const selection = resolveT3Selection(providers, favorite.provider, favorite.model)
    return selection && matches(selection.provider, selection.model) ? [selection] : []
  })
  const flatItems = [
    ...favoriteModels.map(({ provider, model }) => ({
      key: `fav:${provider.id}/${model.slug}`,
      provider,
      model
    })),
    ...groups.flatMap(({ provider, models }) =>
      models.map((model) => ({
        key: `grp:${provider.id}/${model.slug}`,
        provider,
        model
      }))
    )
  ]
  const clampedIndex = flatItems.length > 0 ? Math.min(activeIndex, flatItems.length - 1) : -1
  const activeKey = clampedIndex >= 0 ? flatItems[clampedIndex].key : undefined

  useEffect(() => {
    setActiveIndex(0)
  }, [query, effectiveProviderFilter])

  useEffect(() => {
    if (!activeKey) return
    itemRefs.current.get(activeKey)?.scrollIntoView({ block: 'nearest' })
  }, [activeKey])

  let renderIndex = 0
  const modelRow = (provider: T3ProviderInstance, model: T3ModelInfo, favorite = false) => {
    const brand = t3ProviderBrand(provider)
    const selected = provider.id === selectedProvider?.id && model.slug === selectedModel?.slug
    const itemKey = `${favorite ? 'fav' : 'grp'}:${provider.id}/${model.slug}`
    const itemIndex = renderIndex++
    const highlighted = itemKey === activeKey
    return (
      <button
        key={itemKey}
        ref={(el) => {
          if (el) itemRefs.current.set(itemKey, el)
          else itemRefs.current.delete(itemKey)
        }}
        type="button"
        aria-pressed={selected}
        disabled={saving}
        className={cx(
          'work-composer-popover-item',
          'work-t3-model-row',
          selected && 'is-selected',
          highlighted && 'is-highlighted'
        )}
        style={{ '--agent-color': brand.color } as CSSProperties}
        onMouseEnter={() => setActiveIndex(itemIndex)}
        onClick={() => onSelect(provider, model)}
      >
        <span className="work-composer-popover-main">
          <AgentBrandIcon provider={brand.provider} />
          <span className="work-composer-popover-title" title={model.name}>{model.name}</span>
        </span>
        {favorite ? <span className="work-t3-provider-tag">{provider.displayName}</span> : null}
      </button>
    )
  }

  return (
    <AnchoredPopover
      className="work-t3-picker-popover"
      role="dialog"
      aria-label="T3 models"
      data-testid="work-t3-model-popover"
    >
      <div className="work-t3-picker-search">
        <input
          autoFocus
          aria-label="Search models or providers"
          placeholder="Search models or providers..."
          data-testid="work-t3-model-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              if (flatItems.length > 0) setActiveIndex((prev) => (prev + 1) % flatItems.length)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              if (flatItems.length > 0) setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              if (!saving && clampedIndex >= 0) {
                const target = flatItems[clampedIndex]
                onSelect(target.provider, target.model)
              }
            }
          }}
        />
      </div>
      {providers.length > 0 ? (
        <div className="work-t3-provider-filters" data-testid="work-t3-provider-filters" role="group" aria-label="Filter by provider">
          <button
            type="button"
            className={cx('work-t3-provider-pill', effectiveProviderFilter === 'all' && 'is-active')}
            aria-pressed={effectiveProviderFilter === 'all'}
            data-testid="work-t3-provider-filter-all"
            onClick={() => setProviderFilter('all')}
          >
            <span>All</span>
          </button>
          {providers.map((provider) => {
            const active = effectiveProviderFilter === provider.id
            return (
              <button
                key={provider.id}
                type="button"
                className={cx('work-t3-provider-pill', active && 'is-active')}
                aria-pressed={active}
                data-testid={`work-t3-provider-filter-${provider.id}`}
                onClick={() => setProviderFilter(provider.id)}
              >
                <span
                  className="work-t3-provider-dot"
                  style={{ backgroundColor: t3ProviderBrand(provider).color }}
                  aria-hidden="true"
                />
                <span>{provider.displayName}</span>
              </button>
            )
          })}
        </div>
      ) : null}
      <div className="work-t3-picker-results">
        {favoriteModels.length > 0 ? (
          <section aria-label="Favorites">
            <h3 className="work-t3-picker-heading">FAVORITES</h3>
            {favoriteModels.map(({ provider, model }) => modelRow(provider, model, true))}
          </section>
        ) : null}
        {groups.map(({ provider, models }) => (
          <section key={provider.id} aria-label={provider.displayName}>
            <h3 className="work-t3-picker-heading">
              <span className="work-t3-provider-dot" style={{ backgroundColor: t3ProviderBrand(provider).color }} aria-hidden="true" />
              <span>{provider.displayName}</span>
              {provider.planLabel ? <span className="work-t3-plan-pill">{provider.planLabel}</span> : null}
            </h3>
            {models.map((model) => modelRow(provider, model))}
          </section>
        ))}
        {groups.length === 0 ? (
          <div className="work-composer-popover-empty">
            {providers.length > 0 ? 'No matching models' : 'No enabled models'}
          </div>
        ) : null}
      </div>
      <div className="work-composer-popover-footer">
        <ComposerModeSwitch mode="t3" t3Available onChange={onModeChange} />
        <button
          type="button"
          className="work-composer-popover-item is-action"
          data-testid="work-popover-setup-providers"
          onClick={onOpenSetup}
        >
          <span>Setup AI Providers</span>
          <Icon name="settings" size={11} />
        </button>
      </div>
    </AnchoredPopover>
  )
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

const ElapsedTimer = memo(function ElapsedTimer({ startedAt }: { startedAt: number }) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    setNowMs(Date.now())
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])

  return (
    <span className="work-composer-elapsed" data-testid="work-composer-elapsed">
      <span className="work-agy-dot is-working" aria-hidden="true" />
      <span>{formatElapsed(nowMs - startedAt)}</span>
    </span>
  )
})

const RUN_KIND_LABEL: Record<ComposerMode, string> = {
  t3: 'T3',
  api: 'API',
  cli: 'CLI'
}

function ProviderMenuPicker<T extends { id: string }>({
  wrapRef,
  open,
  mode,
  t3Available,
  triggerTestId,
  popoverTestId,
  menuAriaLabel,
  heading,
  emptyText,
  items,
  selectedId,
  onToggle,
  onSelect,
  onOpenSetup,
  onModeChange,
  renderTrigger,
  renderItem,
  extraActions
}: {
  wrapRef: RefObject<HTMLDivElement | null>
  open: boolean
  mode: Exclude<ComposerMode, 't3'>
  t3Available: boolean
  triggerTestId: string
  popoverTestId?: string
  menuAriaLabel: string
  heading: string
  emptyText: string
  items: T[]
  selectedId: string
  onToggle: () => Promise<void> | void
  onSelect: (id: string) => void
  onOpenSetup: () => void
  onModeChange: (nextMode: ComposerMode) => void
  renderTrigger: () => ReactNode
  renderItem: (item: T) => ReactNode
  extraActions?: ReactNode
}) {
  return (
    <div className="work-composer-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className={cx('work-btn work-composer-select-btn', open && 'is-active')}
        data-testid={triggerTestId}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => void onToggle()}
      >
        {renderTrigger()}
        <Icon name="up" size={11} />
      </button>

      {open ? (
        <AnchoredPopover role="menu" aria-label={menuAriaLabel} data-testid={popoverTestId}>
          <div className="work-composer-popover-heading" role="presentation">{heading}</div>
          {items.length === 0 ? (
            <div className="work-composer-popover-empty">{emptyText}</div>
          ) : (
            items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={item.id === selectedId}
                className={cx('work-composer-popover-item', item.id === selectedId && 'is-selected')}
                onClick={() => {
                  onSelect(item.id)
                  wrapRef.current?.querySelector('button')?.focus()
                }}
              >
                <span className="work-composer-popover-main">{renderItem(item)}</span>
              </button>
            ))
          )}
          <div className="work-composer-popover-sep" />
          <button
            type="button"
            role="menuitem"
            className="work-composer-popover-item is-action"
            data-testid="work-popover-setup-providers"
            onClick={onOpenSetup}
          >
            <span>Setup AI Providers</span>
            <Icon name="settings" size={11} />
          </button>
          {extraActions}
          <ComposerModeSwitch mode={mode} t3Available={t3Available} onChange={onModeChange} />
        </AnchoredPopover>
      ) : null}
    </div>
  )
}

export function PresetBrandBadge({ preset }: { preset: CliPreset }) {
  const brand = resolveAgentBrand(preset.instanceAlias ?? preset.id, `${preset.label} ${preset.command}`)

  return (
    <span className="agent-mini-chip is-compact" style={{ '--agent-color': brand.color } as CSSProperties}>
      <AgentBrandIcon provider={brand.provider} size={12} className="agent-mini-icon" />
    </span>
  )
}

export function ApiProviderBadge({ provider }: { provider: ApiProviderConfig }) {
  const brand = apiProviderBrand(provider)

  return (
    <span className="agent-mini-chip is-compact" style={{ '--agent-color': brand.color } as CSSProperties}>
      <AgentBrandIcon provider={brand.provider} size={12} className="agent-mini-icon" />
    </span>
  )
}

export const WorkComposer = memo(function WorkComposer({
  appState, canvasId, spaceId, runInfo, onRunStarted, onRunStopped
}: WorkComposerProps) {
  const [prompt, setPrompt] = useState('')
  const [presets, setPresets] = useState<CliPreset[]>([])
  const [presetsLoaded, setPresetsLoaded] = useState(false)
  const [selectedPresetId, setSelectedPresetId] = useState('')
  const [apiProviders, setApiProviders] = useState<ApiProviderConfig[]>([])
  const [apiProvidersLoaded, setApiProvidersLoaded] = useState(false)
  const [selectedApiProviderId, setSelectedApiProviderId] = useState('')
  const [openMenu, setOpenMenu] = useState<ComposerMenu | null>(null)
  const [preferredMode, setPreferredMode] = useState<ComposerMode | null>(null)
  const [setupOpen, setSetupOpen] = useState(false)
  const [setupTab, setSetupTab] = useState<ProviderSetupTab>('api')
  const [t3Catalog, setT3Catalog] = useState<T3Catalog | null>()
  const [t3Binding, setT3Binding] = useState<WorkCanvasT3Binding | null>()
  const [savingBinding, setSavingBinding] = useState(false)
  const [attachedTabIds, setAttachedTabIds] = useState<ID[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [dismissedRunErrorId, setDismissedRunErrorId] = useState<string | null>(null)
  const [isNarrowComposer, setIsNarrowComposer] = useState(() => window.innerWidth < 520)

  const composerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const presetWrapRef = useRef<HTMLDivElement>(null)
  const optionWrapRef = useRef<HTMLDivElement>(null)
  const projectWrapRef = useRef<HTMLDivElement>(null)
  const tabsWrapRef = useRef<HTMLDivElement>(null)
  const bindingRead = useRef(0)
  const bindingWrite = useRef(false)
  const catalogRead = useRef(0)
  const selectedPresetIdRef = useRef(selectedPresetId)
  selectedPresetIdRef.current = selectedPresetId
  const selectedApiProviderIdRef = useRef(selectedApiProviderId)
  selectedApiProviderIdRef.current = selectedApiProviderId
  const isIncognito = Boolean(appState?.incognito)
  const providers = t3Catalog?.providers.filter((provider) => provider.enabled && provider.models.length > 0) ?? []
  const t3Available = !isIncognito && Boolean(t3Catalog?.available && t3Catalog.providers.length > 0)
  const enabledApiProviders = useMemo(() => apiProviders.filter((item) => item.enabled), [apiProviders])
  const readyApiProviders = useMemo(() => apiProviders.filter(isApiProviderReady), [apiProviders])

  const effectiveMode: ComposerMode = useMemo(() => {
    if (preferredMode === 'api' || preferredMode === 'cli') return preferredMode
    if (t3Available) return 't3'
    return presets.length === 0 && readyApiProviders.length > 0 ? 'api' : 'cli'
  }, [preferredMode, t3Available, readyApiProviders.length, presets.length])

  const t3Mode = effectiveMode === 't3'
  const apiMode = effectiveMode === 'api'
  const isRunning = runInfo?.status === 'running'
  const runMode: ComposerMode = runInfo?.presetId.startsWith('t3:') ? 't3' : runInfo?.presetId.startsWith('api:') ? 'api' : 'cli'
  const t3RunActive = isRunning && runMode === 't3'
  const resolvingMode = Boolean(canvasId && !isIncognito && t3Catalog === undefined)
  const hasAnyProvider = t3Available || presets.length > 0 || readyApiProviders.length > 0
  const showSetupOnboarding = !isIncognito && !resolvingMode && presetsLoaded && apiProvidersLoaded && !hasAnyProvider

  const refreshBinding = useCallback(async () => {
    if (!canvasId || isIncognito || bindingWrite.current) return
    const request = ++bindingRead.current
    try {
      const next = await window.arc.workT3Binding()
      if (request === bindingRead.current && (!next || next.canvasId === canvasId)) setT3Binding(next)
    } catch {
      if (request === bindingRead.current) setT3Binding((current) => current ?? null)
    }
  }, [canvasId, isIncognito])

  const loadPresets = useCallback(async (): Promise<string | null> => {
    try {
      const cfg = await window.arc.workListPresets()
      const enabled = cfg.presets.filter((p) => p.enabled)
      setPresets(enabled)
      setPresetsLoaded(true)
      const current = selectedPresetIdRef.current
      const resolved =
        current && enabled.some((p) => p.id === current)
          ? current
          : enabled.some((p) => p.id === cfg.defaultPresetId)
            ? cfg.defaultPresetId
            : (enabled[0]?.id ?? '')
      setSelectedPresetId(resolved)
      return resolved
    } catch {
      return null
    }
  }, [])

  const loadApiProviders = useCallback(async (): Promise<{ id: string; ready: boolean } | null> => {
    try {
      const snap = await window.arc.workListApiProviders()
      const enabled = snap.providers.filter((p) => p.enabled)
      const ready = snap.providers.filter(isApiProviderReady)
      setApiProviders(snap.providers)
      setApiProvidersLoaded(true)
      const current = selectedApiProviderIdRef.current
      const resolvedProvider =
        (current ? ready.find((p) => p.id === current) : undefined)
        ?? ready.find((p) => p.id === snap.defaultProviderId)
        ?? ready[0]
        ?? (current ? enabled.find((p) => p.id === current) : undefined)
        ?? enabled.find((p) => p.id === snap.defaultProviderId)
        ?? enabled[0]
      const resolved = resolvedProvider?.id ?? ''
      setSelectedApiProviderId(resolved)
      return {
        id: resolved,
        ready: Boolean(resolvedProvider && isApiProviderReady(resolvedProvider))
      }
    } catch {
      return null
    }
  }, [])

  useEffect(() => {
    void loadPresets()
    void loadApiProviders()
    const onFocus = () => {
      void loadPresets()
      void loadApiProviders()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [loadPresets, loadApiProviders])

  const loadCatalog = useCallback(async () => {
    if (!canvasId || isIncognito) return
    const pending = ++catalogRead.current
    try {
      const catalog = await window.arc.workT3Catalog()
      if (pending === catalogRead.current) setT3Catalog(catalog)
    } catch {
      if (pending === catalogRead.current) setT3Catalog((catalog) => catalog ?? null)
    }
  }, [canvasId, isIncognito])

  useEffect(() => {
    if (!canvasId || isIncognito) return
    const onFocus = () => {
      void loadCatalog()
      void refreshBinding()
    }
    const unsubscribe = window.arc.onWorkT3Catalog((catalog) => {
      catalogRead.current++
      setT3Catalog(catalog)
    })
    void loadCatalog()
    window.addEventListener('focus', onFocus)
    return () => {
      catalogRead.current++
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [canvasId, isIncognito, loadCatalog, refreshBinding])

  useEffect(() => {
    void refreshBinding()
    return () => { bindingRead.current++ }
  }, [canvasId, refreshBinding, runInfo?.runId, runInfo?.status])

  useEffect(() => {
    if (!openMenu) return
    const wrap = { model: presetWrapRef, option: optionWrapRef, project: projectWrapRef, tabs: tabsWrapRef }[openMenu]
    const onDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpenMenu(null)
    }
    const onBlur = () => setOpenMenu(null)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpenMenu(null)
      wrap.current?.querySelector('button')?.focus()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openMenu])

  useEffect(() => {
    const el = composerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const updateWidth = (width: number) => {
      if (width > 0) setIsNarrowComposer(width < 520)
    }
    updateWidth(el.getBoundingClientRect().width)
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (typeof width === 'number') updateWidth(width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`
  }, [prompt])

  const openWebTabs = useMemo<AttachableTab[]>(() => {
    if (!appState) return []
    const space = (spaceId ? appState.spaces.find((s) => s.id === spaceId) : undefined) ?? activeSpace(appState)
    if (!space) return []
    const items = spaceItems(appState, space)
    const seen = new Set<ID>()
    const result: AttachableTab[] = []
    for (const item of items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      const live = appState.live[item.id]
      const url = (live?.url || item.url || '').trim()
      if (!/^https?:\/\//i.test(url)) continue
      const host = displayHost(url)
      const title = (live?.title || item.title || host).trim() || host
      result.push({ id: item.id, title, url, host })
    }
    return result
  }, [appState, spaceId])

  useEffect(() => {
    const validIds = new Set(openWebTabs.map((t) => t.id))
    setAttachedTabIds((prev) => {
      const next = prev.filter((id) => validIds.has(id))
      return next.length === prev.length ? prev : next
    })
  }, [openWebTabs])

  const attachedTabs = useMemo(() => {
    const map = new Map(openWebTabs.map((t) => [t.id, t]))
    return attachedTabIds.map((id) => map.get(id)).filter((t): t is AttachableTab => Boolean(t))
  }, [attachedTabIds, openWebTabs])

  const selectedPreset = presets.find((p) => p.id === selectedPresetId)
  const selectedApiProvider = enabledApiProviders.find((p) => p.id === selectedApiProviderId)
  const selectedApiProviderReady = Boolean(selectedApiProvider && isApiProviderReady(selectedApiProvider))
  const cliNeedsMcp = effectiveMode === 'cli' && Boolean(selectedPreset) && selectedPreset?.mcpInjection !== 'none'
  const agentDisabled = !isIncognito && (t3Mode || cliNeedsMcp) && Boolean(appState && !appState.settings.agentControl)
  const projects = t3Catalog?.projects ?? []
  const projectId = t3Binding?.projectId ?? t3Catalog?.defaultProjectId
  const selectedProject = projects.find((project) => project.id === projectId)
  const boundSelection = resolveT3Selection(providers, t3Binding?.providerInstanceId, t3Binding?.model)
  const projectProviderId = selectedProject?.defaultProvider
  const projectProvider = providers.find((provider) => provider.id === projectProviderId)
    ?? providers.find((provider) => (provider.displayName === projectProviderId || provider.driver === projectProviderId)
      && provider.models.some((model) => model.slug === selectedProject?.defaultModel))
  const projectSelection = resolveT3Selection(providers, projectProvider?.id, selectedProject?.defaultModel)
  const fallbackSelection = () => {
    if (projectSelection) return projectSelection
    for (const favorite of t3Catalog?.favorites ?? []) {
      const selection = resolveT3Selection(providers, favorite.provider, favorite.model)
      if (selection) return selection
    }
    if (projectProvider) {
      const model = projectProvider.models.find((item) => item.isDefault) ?? projectProvider.models[0]
      if (model) return { provider: projectProvider, model }
    }
    const paidProvider = providers.find((provider) => /^(pro|plus)$/i.test(provider.planLabel?.trim() ?? ''))
    if (paidProvider) {
      const model = paidProvider.models.find((item) => item.isDefault) ?? paidProvider.models[0]
      if (model) return { provider: paidProvider, model }
    }
    const provider = providers[0]
    const model = provider?.models.find((item) => item.isDefault) ?? provider?.models[0]
    return provider && model ? { provider, model } : undefined
  }
  const selection = boundSelection ?? fallbackSelection()
  const { provider: selectedProvider, model: selectedModel } = selection ?? {}
  const selectedBrand = selectedProvider ? t3ProviderBrand(selectedProvider) : undefined
  const optionOverrides = boundSelection
    ? t3Binding?.options
    : selection === projectSelection ? selectedProject?.defaultOptions : undefined
  const options = selectedModel ? resolveT3Options(selectedModel, optionOverrides) : {}
  const selectOptions = selectedModel?.options.filter((option) => option.type === 'select' && option.options?.length) ?? []
  const primaryOption = selectOptions.find((option) => option.role === 'reasoning')
    ?? selectOptions.find((option) => ['thought_level', 'reasoningEffort', 'effort'].includes(option.id))
    ?? selectOptions[0]
  const primaryChoice = primaryOption?.options?.find((choice) => choice.id === options[primaryOption.id])
  const bindingBusy = t3Binding === undefined || savingBinding || submitting
  const canRun = !isIncognito && !resolvingMode && !isRunning && !submitting && prompt.trim().length > 0
    && (t3Mode
      ? !bindingBusy && Boolean(selectedModel)
      : apiMode
        ? selectedApiProviderReady
        : Boolean(selectedPresetId))

  const handleModeChange = (nextMode: ComposerMode) => {
    setPreferredMode(nextMode)
    if (nextMode === 'cli') void loadPresets()
    else if (nextMode === 'api') void loadApiProviders()
    else void loadCatalog()
  }

  const openProviderSetup = (tab: ProviderSetupTab) => {
    setOpenMenu(null)
    setSetupTab(tab)
    setSetupOpen(true)
  }

  const handleProvidersUpdated = useCallback(() => {
    void loadPresets()
    void loadApiProviders()
    void loadCatalog()
  }, [loadPresets, loadApiProviders, loadCatalog])

  const toggleTab = (id: ID) => {
    setAttachedTabIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const saveBinding = async (patch: WorkCanvasT3BindingPatch) => {
    if (!canvasId || isIncognito || bindingBusy || bindingWrite.current) return
    bindingWrite.current = true
    bindingRead.current++
    setSavingBinding(true)
    setErrorText(null)
    try {
      const next = await window.arc.workT3SetBinding(patch)
      if (next?.canvasId !== canvasId) throw new Error('Could not save the T3 canvas binding')
      setT3Binding(next)
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Could not save the T3 canvas binding')
    } finally {
      bindingWrite.current = false
      setSavingBinding(false)
      void refreshBinding()
    }
  }

  const selectT3Model = (provider: T3ProviderInstance, model: T3ModelInfo) => {
    setOpenMenu(null)
    presetWrapRef.current?.querySelector('button')?.focus()
    void saveBinding({
      providerInstanceId: provider.id,
      model: model.slug,
      options: provider === selectedProvider && model === selectedModel ? options : resolveT3Options(model)
    })
  }

  const handleRun = async () => {
    setOpenMenu(null)
    const trimmed = prompt.trim()
    if (isIncognito || resolvingMode || !trimmed || submitting || isRunning) return
    if (t3Mode && (!selectedProvider || !selectedModel || bindingBusy || bindingWrite.current)) return
    setSubmitting(true)
    setErrorText(null)
    setDismissedRunErrorId(null)
    try {
      const input = {
        prompt: trimmed,
        attachedTabIds: attachedTabIds.length > 0 ? attachedTabIds : undefined
      }
      let started: CliRunInfo
      if (t3Mode && selectedProvider && selectedModel) {
        started = await window.arc.workRunT3({
          ...input,
          providerInstanceId: selectedProvider.id,
          model: selectedModel.slug,
          options,
          projectId
        })
      } else if (apiMode) {
        const refreshedApi = await loadApiProviders()
        const providerIdToUse = refreshedApi === null ? selectedApiProviderId : refreshedApi.id
        const providerReady = refreshedApi === null ? selectedApiProviderReady : refreshedApi.ready
        if (!providerIdToUse) {
          setErrorText('No enabled Direct API providers available')
          return
        }
        if (!providerReady) {
          setErrorText('Enter an API key before running this cloud provider.')
          return
        }
        started = await window.arc.workRunApi({ ...input, providerId: providerIdToUse })
      } else {
        const refreshedId = await loadPresets()
        const presetIdToUse = refreshedId === null ? selectedPresetId : refreshedId
        if (!presetIdToUse) {
          setErrorText('No enabled CLI presets available')
          return
        }
        started = await window.arc.workRunCli({ ...input, presetId: presetIdToUse })
      }
      onRunStarted(started)
      setPrompt('')
      setAttachedTabIds([])
    } catch (err) {
      setErrorText(
        err instanceof Error
          ? err.message
          : `Failed to start ${effectiveMode === 'api' ? 'Direct API' : RUN_KIND_LABEL[effectiveMode]} run`
      )
    } finally {
      setSubmitting(false)
      if (t3Mode) void refreshBinding()
    }
  }

  const handleStop = async () => {
    if (stopping) return
    setStopping(true)
    setErrorText(null)
    try {
      await window.arc.workStopCli()
      onRunStopped()
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : `Failed to stop ${RUN_KIND_LABEL[runMode]} run`)
    } finally {
      setStopping(false)
    }
  }

  const handleOpenPresets = () => {
    setOpenMenu(null)
    void window.arc.workOpenPresets()
  }

  const settledRunError =
    runInfo?.status === 'error' && runInfo.runId !== dismissedRunErrorId
      ? (runInfo.error ?? `${RUN_KIND_LABEL[runMode]} run failed`)
      : null
  const displayedError = errorText ?? settledRunError
  const inputPlaceholder = isIncognito
    ? isNarrowComposer
      ? 'Incognito mode (read-only)'
      : 'AI runs are disabled in Incognito windows.'
    : isNarrowComposer
      ? apiMode && !selectedApiProvider
        ? 'Configure a Direct API provider...'
        : 'Describe what to research or build (Ctrl+Enter)'
      : t3Mode
        ? 'Ask T3 Code to research or build on this canvas (Ctrl+Enter)'
        : apiMode
          ? selectedApiProvider
            ? `Ask ${selectedApiProvider.label} (${selectedApiProvider.model}) to research or build (Ctrl+Enter)`
            : 'Configure a Direct API provider to run prompts on this canvas...'
          : 'Ask a CLI preset to research or build on this canvas (Ctrl+Enter)'

  return (
    <div
      ref={composerRef}
      className={cx('work-composer', t3Mode && 'is-t3', apiMode && 'is-api', isRunning && 'is-running', isNarrowComposer && 'is-narrow')}
      data-testid="work-composer"
    >
      <div className="work-composer-body">
        {isIncognito ? (
          <div className="work-composer-hint" data-testid="work-composer-incognito-note">
            <span className="work-composer-hint-text">
              Incognito mode: AI runs and Agent MCP are disabled (read-only).
            </span>
          </div>
        ) : showSetupOnboarding ? (
          <div className="work-composer-hint work-composer-setup-hint" data-testid="work-composer-setup-hint">
            <span className="work-composer-hint-text">
              No AI provider configured yet. Set up OpenAI / Anthropic / Gemini / Ollama API or a local CLI tool.
            </span>
            <button
              type="button"
              className="work-btn work-btn-compact work-btn-primary"
              data-testid="work-composer-setup-cta"
              onClick={() => openProviderSetup('api')}
            >
              Setup AI Providers
            </button>
          </div>
        ) : agentDisabled ? (
          <div className="work-composer-hint" data-testid="work-composer-mcp-hint">
            <span className="work-composer-hint-text">
              {t3Mode ? 'Enable Agent MCP so T3 agents can edit canvas nodes directly.' : 'Agent MCP is disabled for CLI tools.'}
            </span>
            <button
              type="button"
              className="work-btn work-btn-compact work-btn-primary"
              onClick={() => dispatch({ type: 'settings', patch: { agentControl: true } })}
            >
              Enable Agent MCP
            </button>
          </div>
        ) : null}

        {attachedTabs.length > 0 ? (
          <div className="work-composer-chips" data-testid="work-composer-attached-tabs">
            {attachedTabs.map((tab) => (
              <span key={tab.id} className="work-composer-chip" title={tab.url}>
                <span className="work-composer-chip-label">{tab.title}</span>
                <button
                  type="button"
                  className="work-composer-chip-remove"
                  aria-label={`Detach ${tab.title}`}
                  onClick={() => toggleTab(tab.id)}
                >
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          className="work-composer-input"
          data-testid="work-composer-input"
          rows={1}
          value={prompt}
          placeholder={inputPlaceholder}
          readOnly={isIncognito}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault()
              void handleRun()
            }
          }}
        />

        {displayedError ? (
          <div className="work-composer-error" role="status" data-testid="work-composer-error">
            <span className="work-composer-error-text" title={displayedError}>
              {displayedError}
            </span>
            <button
              type="button"
              className="work-composer-chip-remove"
              aria-label="Dismiss error"
              onClick={() => {
                setErrorText(null)
                if (runInfo?.status === 'error') setDismissedRunErrorId(runInfo.runId)
              }}
            >
              <Icon name="x" size={10} />
            </button>
          </div>
        ) : null}
      </div>

      <div className="work-composer-footer">
        <div className="work-composer-controls">
          {!isIncognito ? (
            <>
              {t3Mode ? (
            <>
              <div className="work-composer-menu-wrap" ref={presetWrapRef}>
                <button
                  type="button"
                  className={cx('work-btn work-composer-select-btn work-t3-model-btn', openMenu === 'model' && 'is-active')}
                  data-testid="work-t3-model-picker"
                  aria-expanded={openMenu === 'model'}
                  aria-haspopup="dialog"
                  style={{ '--agent-color': selectedBrand?.color } as CSSProperties}
                  onClick={() => {
                    const next = openMenu === 'model' ? null : 'model'
                    setOpenMenu(next)
                    if (next === 'model') void loadCatalog()
                  }}
                >
                  {selectedBrand ? <AgentBrandIcon provider={selectedBrand.provider} /> : null}
                  {selectedProvider ? <span className="work-t3-provider-tag">{selectedProvider.displayName}</span> : null}
                  <span className="work-composer-select-label" title={selectedModel?.name}>
                    {selectedModel?.name ?? 'No enabled models'}
                  </span>
                  <Icon name="up" size={11} />
                </button>
                {openMenu === 'model' ? (
                  <T3ModelPopover
                    providers={providers}
                    favorites={t3Catalog?.favorites ?? []}
                    saving={bindingBusy}
                    selectedProvider={selectedProvider}
                    selectedModel={selectedModel}
                    onSelect={selectT3Model}
                    onModeChange={handleModeChange}
                    onOpenSetup={() => openProviderSetup('cli')}
                  />
                ) : null}
              </div>

              {primaryOption ? (
                <div className="work-composer-menu-wrap" ref={optionWrapRef}>
                  <button
                    type="button"
                    className={cx('work-btn work-t3-option-btn', openMenu === 'option' && 'is-active')}
                    data-testid="work-t3-option-picker"
                    aria-expanded={openMenu === 'option'}
                    aria-haspopup="dialog"
                    title={primaryChoice?.description}
                    onClick={() => setOpenMenu(openMenu === 'option' ? null : 'option')}
                  >
                    <span className="work-composer-select-label">{primaryOption.label}: {primaryChoice?.label}</span>
                  </button>
                  {openMenu === 'option' ? (
                    <AnchoredPopover className="work-t3-small-popover" role="dialog" aria-label={primaryOption.label}>
                      <div className="work-composer-popover-heading">{primaryOption.label}</div>
                      {t3Binding?.threadId ? (
                        <div className="work-composer-popover-empty">Changing this option detaches the linked thread.</div>
                      ) : null}
                      {primaryOption.options?.map((choice) => (
                        <button
                          key={choice.id}
                          type="button"
                          className={cx('work-composer-popover-item', choice.id === primaryChoice?.id && 'is-selected')}
                          aria-pressed={choice.id === primaryChoice?.id}
                          title={choice.description}
                          disabled={bindingBusy || (t3RunActive && Boolean(t3Binding?.threadId))}
                          onClick={() => {
                            setOpenMenu(null)
                            optionWrapRef.current?.querySelector('button')?.focus()
                            if (choice.id === primaryChoice?.id) return
                            void saveBinding({
                              providerInstanceId: selectedProvider?.id,
                              model: selectedModel?.slug,
                              options: { ...options, [primaryOption.id]: choice.id },
                              ...(t3Binding?.threadId ? { threadId: null } : {})
                            })
                          }}
                        >
                          <span className="work-composer-popover-title">{choice.label}</span>
                        </button>
                      ))}
                    </AnchoredPopover>
                  ) : null}
                </div>
              ) : null}

              <div className="work-t3-project-group">
                <div className="work-composer-menu-wrap" ref={projectWrapRef}>
                  <button
                    type="button"
                    className={cx('work-btn work-t3-project-btn', openMenu === 'project' && 'is-active')}
                    data-testid="work-t3-project-picker"
                    aria-expanded={openMenu === 'project'}
                    aria-haspopup="dialog"
                    title={selectedProject?.workspaceRoot}
                    onClick={() => setOpenMenu(openMenu === 'project' ? null : 'project')}
                  >
                    <span className="work-composer-select-label">{selectedProject?.title ?? 'No project'}</span>
                  </button>
                  {openMenu === 'project' ? (
                    <AnchoredPopover className="work-t3-small-popover" role="dialog" aria-label="T3 projects">
                      <div className="work-composer-popover-heading">T3 projects</div>
                      {projects.length > 0 ? projects.map((project) => (
                        <button
                          key={project.id}
                          type="button"
                          className={cx('work-composer-popover-item', project.id === projectId && 'is-selected')}
                          aria-pressed={project.id === projectId}
                          title={project.workspaceRoot}
                          disabled={bindingBusy}
                          onClick={() => {
                            setOpenMenu(null)
                            projectWrapRef.current?.querySelector('button')?.focus()
                            if (project.id !== projectId) void saveBinding({ projectId: project.id, threadId: null })
                          }}
                        >
                          <span className="work-composer-popover-title">{project.title}</span>
                        </button>
                      )) : <div className="work-composer-popover-empty">No T3 projects available</div>}
                    </AnchoredPopover>
                  ) : null}
                </div>
                {t3Binding?.threadId ? (
                  <span className="work-t3-thread-chip">
                    <span data-testid="work-t3-thread-badge">Linked</span>
                    <button
                      type="button"
                      title="Detach the linked T3 thread"
                      aria-label="New thread"
                      data-testid="work-t3-new-thread"
                      disabled={bindingBusy || t3RunActive}
                      onClick={() => {
                        setOpenMenu(null)
                        projectWrapRef.current?.querySelector('button')?.focus()
                        void saveBinding({ threadId: null })
                      }}
                    >
                      New
                    </button>
                  </span>
                ) : null}
              </div>
            </>
          ) : apiMode ? (
            <ProviderMenuPicker
              wrapRef={presetWrapRef}
              open={openMenu === 'model'}
              mode="api"
              t3Available={t3Available}
              triggerTestId="work-api-provider-picker"
              popoverTestId="work-api-provider-popover"
              menuAriaLabel="Direct API Providers"
              heading="Direct API providers"
              emptyText="No enabled API providers yet"
              items={enabledApiProviders}
              selectedId={selectedApiProviderId}
              onToggle={async () => {
                const next = openMenu !== 'model'
                setOpenMenu(next ? 'model' : null)
                if (next) await loadApiProviders()
              }}
              onSelect={(id) => {
                setSelectedApiProviderId(id)
                setOpenMenu(null)
              }}
              onOpenSetup={() => openProviderSetup('api')}
              onModeChange={handleModeChange}
              renderTrigger={() => (
                <>
                  {selectedApiProvider ? <ApiProviderBadge provider={selectedApiProvider} /> : null}
                  <span
                    className="work-composer-select-label"
                    title={selectedApiProvider ? `${selectedApiProvider.label} (${selectedApiProvider.model})` : undefined}
                  >
                    {selectedApiProvider ? selectedApiProvider.model : 'No API provider'}
                  </span>
                  {selectedApiProvider ? <span className="work-t3-provider-tag">{selectedApiProvider.label}</span> : null}
                </>
              )}
              renderItem={(provider) => {
                const isLocal = provider.kind === 'ollama' || isLoopbackBaseUrl(provider.baseUrl)
                const statusLabel = isLocal ? '[LOCAL]' : provider.hasApiKey ? '[READY]' : '[NO KEY]'
                return (
                  <>
                    <ApiProviderBadge provider={provider} />
                    <span className="work-composer-tab-info">
                      <span className="work-composer-popover-title">{provider.label}</span>
                      <span className="work-composer-popover-sub">
                        {provider.model} {statusLabel}
                      </span>
                    </span>
                  </>
                )
              }}
            />
          ) : (
            <ProviderMenuPicker
              wrapRef={presetWrapRef}
              open={openMenu === 'model'}
              mode="cli"
              t3Available={t3Available}
              triggerTestId="work-composer-preset"
              menuAriaLabel="CLI Presets"
              heading="CLI presets"
              emptyText="All presets are disabled"
              items={presets}
              selectedId={selectedPresetId}
              onToggle={async () => {
                const next = openMenu !== 'model'
                setOpenMenu(next ? 'model' : null)
                if (next) await loadPresets()
              }}
              onSelect={(id) => {
                setSelectedPresetId(id)
                setOpenMenu(null)
              }}
              onOpenSetup={() => openProviderSetup('cli')}
              onModeChange={handleModeChange}
              renderTrigger={() => (
                <>
                  {selectedPreset ? <PresetBrandBadge preset={selectedPreset} /> : null}
                  {selectedPreset?.instanceAlias ? (
                    <span className="work-agy-alias">{selectedPreset.instanceAlias}</span>
                  ) : null}
                  <span className="work-composer-select-label">
                    {selectedPreset ? selectedPreset.label : 'No enabled presets'}
                  </span>
                </>
              )}
              renderItem={(preset) => (
                <>
                  <PresetBrandBadge preset={preset} />
                  {preset.instanceAlias ? <span className="work-agy-alias">{preset.instanceAlias}</span> : null}
                  <span className="work-composer-popover-title">{preset.label}</span>
                </>
              )}
              extraActions={
                <button
                  type="button"
                  role="menuitem"
                  className="work-composer-popover-item is-action"
                  onClick={handleOpenPresets}
                >
                  <span>Edit cli-presets.json</span>
                  <Icon name="external" size={11} />
                </button>
              }
            />
          )}

          <div className="work-composer-menu-wrap" ref={tabsWrapRef}>
            <button
              type="button"
              className={cx('work-btn', (openMenu === 'tabs' || attachedTabs.length > 0) && 'is-active')}
              data-testid="work-composer-tabs"
              aria-expanded={openMenu === 'tabs'}
              aria-haspopup="menu"
              onClick={() => setOpenMenu(openMenu === 'tabs' ? null : 'tabs')}
            >
              <Icon name="link" size={12} />
              <span>{attachedTabs.length > 0 ? `Tabs (${attachedTabs.length})` : 'Attach Tabs'}</span>
            </button>

            {openMenu === 'tabs' ? (
              <AnchoredPopover role="menu" aria-label="Attach Open Tabs">
                <div className="work-composer-popover-heading" role="presentation">Attach open tabs</div>
                {openWebTabs.length === 0 ? (
                  <div className="work-composer-popover-empty">No open web tabs in active Space</div>
                ) : (
                  openWebTabs.map((tab) => {
                    const checked = attachedTabIds.includes(tab.id)
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={checked}
                        className={cx('work-composer-popover-item', checked && 'is-selected')}
                        onClick={() => toggleTab(tab.id)}
                      >
                        <span className="work-composer-tab-info">
                          <span className="work-composer-popover-title">{tab.title}</span>
                          <span className="work-composer-popover-sub">{tab.host}</span>
                        </span>
                      </button>
                    )
                  })
                )}
              </AnchoredPopover>
            ) : null}
          </div>

          <button
            type="button"
            className={cx('work-btn work-composer-providers-btn', setupOpen && 'is-active')}
            data-testid="work-composer-providers"
            title="Configure Direct API & Local CLI AI providers"
            onClick={() => openProviderSetup(apiMode ? 'api' : 'cli')}
          >
            <Icon name="sliders" size={12} />
            <span>Providers</span>
          </button>
            </>
          ) : null}
        </div>

        <div className="work-composer-run-group">
          {isRunning && runInfo ? (
            <>
              <ElapsedTimer startedAt={runInfo.startedAt} />
              <button
                type="button"
                className="work-btn work-btn-stop"
                data-testid="work-composer-stop"
                disabled={stopping}
                onClick={() => void handleStop()}
              >
                {stopping ? 'Stopping...' : 'Stop'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="work-btn work-btn-primary work-composer-run-btn"
              data-testid="work-composer-run"
              disabled={!canRun}
              onClick={() => void handleRun()}
            >
              <Icon name="play" size={11} />
              <span>{submitting ? 'Starting...' : 'Run'}</span>
            </button>
          )}
        </div>
      </div>

      {setupOpen ? (
        <Suspense fallback={null}>
          <LazyProviderSetupModal
            open
            initialTab={setupTab}
            incognito={isIncognito}
            onClose={() => {
              setSetupOpen(false)
              handleProvidersUpdated()
            }}
            onChanged={handleProvidersUpdated}
          />
        </Suspense>
      ) : null}
    </div>
  )
})
