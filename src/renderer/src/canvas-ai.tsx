import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import type { ApiProviderConfig } from '../../shared/api-providers'
import { DIRECT_API_DEFAULTS, isValidProviderBaseUrl } from '../../shared/api-providers'
import type { BoardItem } from '../../shared/canvas'
import type { CliPreset } from '../../shared/cli-presets'
import type { CanvasAiChatRequest } from '../../shared/ipc'
import { resolveT3Options, type T3Catalog, type T3ModelInfo, type T3ProviderInstance } from '../../shared/t3-bridge'
import { AgentBrandIcon } from './agent-brand'
import { arc, cx } from './api'
import { Icon } from './icons'
import { isLoopbackBaseUrl, ProviderSetupModal, type ProviderSetupTab } from './work/ProviderSetupModal'
import {
  AnchoredPopover,
  ApiProviderBadge,
  ComposerModeSwitch,
  PresetBrandBadge,
  resolveT3Selection,
  T3ModelPopover,
  t3ProviderBrand,
  type ComposerMode
} from './work/WorkComposer'

export interface CanvasAiDrawerProps {
  open: boolean
  onClose: () => void
  items: BoardItem[]
  selectedIds: string[]
  initialPrompt?: string
  onPinToBoard: (content: string, title?: string) => void
  onPinSvgToBoard?: (svgMarkup: string, title?: string) => void
}

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  error?: boolean
  providerLabel?: string
  model?: string
}

type ReplyBlock =
  | { kind: 'text'; content: string }
  | { kind: 'code'; language: string; content: string }
  | { kind: 'svg'; raw: string; sanitized: string }

const MAX_CONTEXT_CHARS = 8000
const MAX_ITEM_TEXT_CHARS = 1200
const MAX_HISTORY_MESSAGES = 12

const BLOCKED_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'frame',
  'frameset',
  'meta',
  'link',
  'base',
  'form',
  'input',
  'textarea',
  'button',
  'select',
  'audio',
  'video',
  'canvas',
  'set',
  'animate',
  'animatetransform',
  'animatemotion'
])

const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster'])
const PRESENTATION_URL_ATTRS = new Set(['fill', 'stroke', 'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end'])

const QUICK_PROMPTS = [
  'Summarize key ideas on this board',
  'Extract concrete action items',
  'Draw an SVG architecture diagram'
]

function isLoopbackHost(url: string): boolean {
  const host = URL.parse(url)?.hostname.toLowerCase().replace(/\.+$/, '') ?? ''
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
}

function isProviderReady(provider: ApiProviderConfig): boolean {
  if (!provider.enabled || !provider.model.trim() || !isValidProviderBaseUrl(provider.baseUrl)) return false
  const isLoopbackOpenAi = provider.kind === 'openai-compatible' && isLoopbackHost(provider.baseUrl)
  const requiresKey = (DIRECT_API_DEFAULTS[provider.kind]?.requiresKey ?? true) && !isLoopbackOpenAi
  return !requiresKey || Boolean(provider.hasApiKey)
}

function isSafeFragmentRef(value: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(value)) return false
  return /^#[^\s"'()<>\\]+$/.test(value.trim())
}

function stripExternalCssUrls(value: string): string {
  return value.replace(/url\s*\(([^)]*)\)/gi, (match, rawInner: string) => {
    const inner = rawInner.trim().replace(/^['"]|['"]$/g, '').trim()
    return isSafeFragmentRef(inner) ? match : 'none'
  })
}

function sanitizeStyleValue(value: string): string {
  const compactLower = value.replace(/[\s\\]+/g, '').toLowerCase()
  if (compactLower.includes('javascript:') || compactLower.includes('vbscript:') || compactLower.includes('expression(')) return ''
  const cleaned = stripExternalCssUrls(value)
  return /url\s*\(/i.test(cleaned.replace(/url\s*\([^)]*\)/gi, '')) ? '' : cleaned
}

function isUnsafeUrl(value: string): boolean {
  return !isSafeFragmentRef(value)
}

function ensureSvgDimensions(svg: Element): void {
  const viewBox = svg.getAttribute('viewBox')
  let vbW = 0
  let vbH = 0
  if (viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      vbW = parts[2]
      vbH = parts[3]
    }
  }
  const hasWidth = Boolean(svg.getAttribute('width')?.trim())
  const hasHeight = Boolean(svg.getAttribute('height')?.trim())
  if (!viewBox) {
    const w = Number.parseFloat(svg.getAttribute('width') ?? '')
    const h = Number.parseFloat(svg.getAttribute('height') ?? '')
    const safeW = Number.isFinite(w) && w > 0 ? w : 480
    const safeH = Number.isFinite(h) && h > 0 ? h : 320
    svg.setAttribute('viewBox', `0 0 ${safeW} ${safeH}`)
    vbW = safeW
    vbH = safeH
  }
  if (!hasWidth && vbW > 0) svg.setAttribute('width', String(vbW))
  if (!hasHeight && vbH > 0) svg.setAttribute('height', String(vbH))
}

export function sanitizeSvg(raw: string): string | null {
  const trimmed = raw.trim()
  const start = trimmed.search(/<svg[\s>]/i)
  const end = trimmed.toLowerCase().lastIndexOf('</svg>')
  if (start < 0 || end < start) return null
  const slice = trimmed.slice(start, end + 6)

  const parser = new DOMParser()
  let root: Element | null = null

  const xmlInput = /xmlns\s*=/i.test(slice.slice(0, slice.indexOf('>') + 1))
    ? slice
    : slice.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  const xmlDoc = parser.parseFromString(xmlInput, 'image/svg+xml')
  if (!xmlDoc.querySelector('parsererror') && xmlDoc.documentElement?.localName.toLowerCase() === 'svg') {
    root = xmlDoc.documentElement
  } else {
    const htmlDoc = parser.parseFromString(slice, 'text/html')
    const candidate = htmlDoc.body.querySelector('svg')
    if (candidate) root = candidate
  }
  if (!root) return null

  const cleanNode = (el: Element): void => {
    const children = [...el.children]
    for (const child of children) {
      const tag = child.localName.toLowerCase()
      if (BLOCKED_SVG_TAGS.has(tag)) {
        child.remove()
        continue
      }
      if (tag === 'style') {
        const text = child.textContent ?? ''
        const cleanedCss = stripExternalCssUrls(
          text
            .replace(/@import[^;]*;?/gi, '')
            .replace(/expression\s*\([^)]*\)/gi, '')
            .replace(/javascript:|vbscript:/gi, '')
        )
        child.textContent = cleanedCss
      }
      cleanNode(child)
    }

    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase()
      const localName = attr.localName.toLowerCase()
      if (name.startsWith('on') || localName.startsWith('on') || name === 'srcdoc' || localName === 'srcdoc') {
        el.removeAttribute(attr.name)
        continue
      }
      if ((URL_ATTRS.has(name) || URL_ATTRS.has(localName)) && isUnsafeUrl(attr.value)) {
        el.removeAttribute(attr.name)
        continue
      }
      if (name === 'style' || localName === 'style' || PRESENTATION_URL_ATTRS.has(name) || PRESENTATION_URL_ATTRS.has(localName)) {
        const cleanedStyle = sanitizeStyleValue(attr.value)
        if (cleanedStyle) el.setAttribute(attr.name, cleanedStyle)
        else el.removeAttribute(attr.name)
      }
    }
  }

  cleanNode(root)
  root.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  ensureSvgDimensions(root)

  const serialized = new XMLSerializer().serializeToString(root)
  return serialized.includes('<svg') ? serialized : null
}

export function svgToUtf8DataUrl(sanitizedSvg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitizedSvg)}`
}

function extractBoardContext(items: BoardItem[], selectedIds: string[]): { label: string; contextText: string } {
  const selectedSet = new Set(selectedIds)
  const usingSelection = selectedSet.size > 0
  const sourceItems = usingSelection ? items.filter((item) => selectedSet.has(item.id)) : items
  const count = sourceItems.length
  const label = usingSelection
    ? `Selected (${count} ${count === 1 ? 'item' : 'items'})`
    : `Board (${count} ${count === 1 ? 'item' : 'items'})`

  if (!count) return { label, contextText: '' }

  const lines: string[] = []
  let otherVisualCount = 0

  for (const item of sourceItems) {
    if (item.kind === 'text') {
      const text = item.text.trim()
      if (!text) continue
      const tag = item.title ? 'Title' : item.card ? 'Note' : 'Text'
      const clipped = text.length > MAX_ITEM_TEXT_CHARS ? `${text.slice(0, MAX_ITEM_TEXT_CHARS)}...` : text
      const sourceInfo = item.source ? ` [Source: ${item.source.title || item.source.url} (${item.source.url})]` : ''
      lines.push(`[${tag}] ${clipped}${sourceInfo}`)
    } else if (item.kind === 'capture') {
      if (item.source) {
        lines.push(`[Capture] ${item.source.title || 'Untitled page'} - ${item.source.url}`)
      } else {
        lines.push('[Capture] Captured page region')
      }
    } else {
      otherVisualCount += 1
    }
  }

  if (otherVisualCount > 0) {
    lines.push(`[Visual items: ${otherVisualCount} shapes, arrows, drawings, or images]`)
  }

  let joined = lines.join('\n\n')
  if (joined.length > MAX_CONTEXT_CHARS) {
    joined = `${joined.slice(0, MAX_CONTEXT_CHARS)}\n\n...[truncated]`
  }
  return { label, contextText: joined }
}

function pushTextWithRawSvgs(segment: string, blocks: ReplyBlock[]): void {
  const rawSvgPattern = /<svg\b[\s\S]*?<\/svg>/gi
  let cursor = 0
  for (const match of segment.matchAll(rawSvgPattern)) {
    const index = match.index ?? 0
    if (index > cursor) {
      const before = segment.slice(cursor, index).trim()
      if (before) blocks.push({ kind: 'text', content: before })
    }
    const rawSvg = match[0]
    const sanitized = sanitizeSvg(rawSvg)
    if (sanitized) {
      blocks.push({ kind: 'svg', raw: rawSvg, sanitized })
    } else if (rawSvg.trim()) {
      blocks.push({ kind: 'text', content: rawSvg.trim() })
    }
    cursor = index + rawSvg.length
  }
  if (cursor < segment.length) {
    const tail = segment.slice(cursor).trim()
    if (tail) blocks.push({ kind: 'text', content: tail })
  }
}

export function parseReplyBlocks(text: string): ReplyBlock[] {
  const blocks: ReplyBlock[] = []
  const fencePattern = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g
  let cursor = 0

  for (const match of text.matchAll(fencePattern)) {
    const index = match.index ?? 0
    if (index > cursor) {
      pushTextWithRawSvgs(text.slice(cursor, index), blocks)
    }
    const lang = (match[1] ?? '').trim().toLowerCase()
    const body = match[2] ?? ''
    const looksLikeSvg = lang === 'svg' || ((lang === '' || lang === 'xml' || lang === 'html') && /<svg[\s>]/i.test(body))
    if (looksLikeSvg) {
      const sanitized = sanitizeSvg(body)
      if (sanitized) {
        blocks.push({ kind: 'svg', raw: body, sanitized })
      } else {
        blocks.push({ kind: 'code', language: lang || 'svg', content: body.trimEnd() })
      }
    } else {
      blocks.push({ kind: 'code', language: lang, content: body.trimEnd() })
    }
    cursor = index + match[0].length
  }

  if (cursor < text.length) {
    pushTextWithRawSvgs(text.slice(cursor), blocks)
  }
  if (!blocks.length && text.trim()) {
    blocks.push({ kind: 'text', content: text.trim() })
  }
  return blocks
}

function renderInline(line: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const tokenPattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g
  let cursor = 0
  let key = 0

  for (const match of line.matchAll(tokenPattern)) {
    const index = match.index ?? 0
    if (index > cursor) nodes.push(line.slice(cursor, index))
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`c-${key++}`} className="canvas-ai-inline-code">
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`b-${key++}`}>{token.slice(2, -2)}</strong>)
    }
    cursor = index + token.length
  }
  if (cursor < line.length) nodes.push(line.slice(cursor))
  return nodes
}

function StructuredText({ content }: { content: string }) {
  const lines = content.split(/\r?\n/)
  const elements: ReactNode[] = []
  let listItems: { ordered: boolean; items: string[] } | null = null
  let key = 0

  const flushList = () => {
    if (!listItems) return
    const items = listItems.items
    if (listItems.ordered) {
      elements.push(
        <ol key={`ol-${key++}`} className="canvas-ai-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>
      )
    } else {
      elements.push(
        <ul key={`ul-${key++}`} className="canvas-ai-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>
      )
    }
    listItems = null
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      flushList()
      continue
    }
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      flushList()
      const level = headingMatch[1].length
      elements.push(
        <div key={`h-${key++}`} className={cx('canvas-ai-heading', `level-${level}`)}>
          {renderInline(headingMatch[2])}
        </div>
      )
      continue
    }
    const bulletMatch = /^[-*]\s+(.+)$/.exec(trimmed)
    if (bulletMatch) {
      if (listItems && listItems.ordered) flushList()
      if (!listItems) listItems = { ordered: false, items: [] }
      listItems.items.push(bulletMatch[1])
      continue
    }
    const orderedMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed)
    if (orderedMatch) {
      if (listItems && !listItems.ordered) flushList()
      if (!listItems) listItems = { ordered: true, items: [] }
      listItems.items.push(orderedMatch[1])
      continue
    }
    flushList()
    elements.push(
      <p key={`p-${key++}`} className="canvas-ai-paragraph">
        {renderInline(trimmed)}
      </p>
    )
  }
  flushList()
  return <>{elements}</>
}

function pinTextFromReply(reply: string): { content: string; title?: string } {
  const withoutSvgFences = reply
    .replace(/```(?:svg|xml|html)?\r?\n[\s\S]*?<svg\b[\s\S]*?<\/svg>[\s\S]*?```/gi, '')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
    .trim()
  const text = withoutSvgFences || reply.trim()
  const lines = text.split(/\r?\n/)
  const firstHeading = /^#{1,3}\s+(.+)$/.exec(lines[0]?.trim() ?? '')
  if (firstHeading && lines.length > 1) {
    return {
      title: firstHeading[1].trim(),
      content: lines.slice(1).join('\n').trim()
    }
  }
  return { content: text }
}

type CanvasComposerMenu = 'model' | 'option' | 'project'

const EMPTY_T3_CATALOG: T3Catalog = { available: false, providers: [], favorites: [], projects: [] }

function pickDefaultT3Selection(
  catalog: T3Catalog,
  currentProviderId?: string,
  currentModelSlug?: string
): { provider?: T3ProviderInstance; model?: T3ModelInfo } {
  const enabled = catalog.available ? catalog.providers.filter((p) => p.enabled && p.models.length > 0) : []
  if (enabled.length === 0) return {}
  const current = resolveT3Selection(enabled, currentProviderId, currentModelSlug)
  if (current) return current
  for (const fav of catalog.favorites) {
    const match = resolveT3Selection(enabled, fav.provider, fav.model)
    if (match) return match
  }
  const provider = enabled[0]
  const model = provider.models.find((m) => m.isDefault) ?? provider.models[0]
  return { provider, model }
}

export function CanvasAiDrawer({
  open,
  onClose,
  items,
  selectedIds,
  initialPrompt,
  onPinToBoard,
  onPinSvgToBoard
}: CanvasAiDrawerProps) {
  const [preferredMode, setPreferredMode] = useState<ComposerMode | null>(null)
  const [providers, setProviders] = useState<ApiProviderConfig[]>([])
  const [cliPresets, setCliPresets] = useState<CliPreset[]>([])
  const [t3Catalog, setT3Catalog] = useState<T3Catalog>(EMPTY_T3_CATALOG)
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [selectedProviderId, setSelectedProviderId] = useState('')
  const [selectedPresetId, setSelectedPresetId] = useState('')
  const [selectedT3ProviderId, setSelectedT3ProviderId] = useState('')
  const [selectedT3ModelSlug, setSelectedT3ModelSlug] = useState('')
  const [t3Options, setT3Options] = useState<Record<string, string>>({})
  const [t3ProjectId, setT3ProjectId] = useState<string | undefined>(undefined)
  const [t3ThreadId, setT3ThreadId] = useState<string | undefined>(undefined)
  const [openMenu, setOpenMenu] = useState<CanvasComposerMenu | null>(null)
  const [setupOpen, setSetupOpen] = useState(false)
  const [setupTab, setSetupTab] = useState<ProviderSetupTab>('api')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [copiedId, setCopiedId] = useState<string>()
  const [pinnedId, setPinnedId] = useState<string>()

  const threadEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const modelWrapRef = useRef<HTMLDivElement>(null)
  const optionWrapRef = useRef<HTMLDivElement>(null)
  const projectWrapRef = useRef<HTMLDivElement>(null)
  const selectedProviderRef = useRef(selectedProviderId)
  selectedProviderRef.current = selectedProviderId
  const selectedPresetRef = useRef(selectedPresetId)
  selectedPresetRef.current = selectedPresetId
  const selectedT3ProviderRef = useRef(selectedT3ProviderId)
  selectedT3ProviderRef.current = selectedT3ProviderId
  const selectedT3ModelRef = useRef(selectedT3ModelSlug)
  selectedT3ModelRef.current = selectedT3ModelSlug
  const t3ProjectRef = useRef(t3ProjectId)
  t3ProjectRef.current = t3ProjectId
  const consumedInitialPromptRef = useRef<string | undefined>(undefined)
  const copiedTimerRef = useRef<number | undefined>(undefined)
  const pinnedTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== undefined) window.clearTimeout(copiedTimerRef.current)
      if (pinnedTimerRef.current !== undefined) window.clearTimeout(pinnedTimerRef.current)
    }
  }, [])

  const contextInfo = useMemo(() => extractBoardContext(items, selectedIds), [items, selectedIds])
  const enabledApiProviders = useMemo(() => providers.filter((p) => p.enabled), [providers])
  const readyApiProviders = useMemo(() => providers.filter(isProviderReady), [providers])
  const selectedApiProvider = useMemo(
    () => enabledApiProviders.find((p) => p.id === selectedProviderId) ?? readyApiProviders[0] ?? enabledApiProviders[0],
    [enabledApiProviders, readyApiProviders, selectedProviderId]
  )
  const enabledCliPresets = useMemo(() => cliPresets.filter((p) => p.enabled), [cliPresets])
  const selectedCliPreset = useMemo(
    () => enabledCliPresets.find((p) => p.id === selectedPresetId) ?? enabledCliPresets[0],
    [enabledCliPresets, selectedPresetId]
  )
  const t3Providers = useMemo(
    () => (t3Catalog.available ? t3Catalog.providers.filter((p) => p.enabled && p.models.length > 0) : []),
    [t3Catalog]
  )
  const t3Available = t3Catalog.available && t3Providers.length > 0
  const t3Selection = useMemo(
    () => pickDefaultT3Selection(t3Catalog, selectedT3ProviderId, selectedT3ModelSlug),
    [t3Catalog, selectedT3ProviderId, selectedT3ModelSlug]
  )
  const selectedT3Provider = t3Selection.provider
  const selectedT3Model = t3Selection.model
  const selectedT3Brand = selectedT3Provider ? t3ProviderBrand(selectedT3Provider) : undefined
  const resolvedT3Opts = useMemo(
    () => (selectedT3Model ? resolveT3Options(selectedT3Model, t3Options) : {}),
    [selectedT3Model, t3Options]
  )
  const primaryOption = useMemo(
    () => selectedT3Model?.options.find((opt) => opt.type === 'select' && (opt.options?.length ?? 0) > 0),
    [selectedT3Model]
  )
  const primaryChoice = useMemo(() => {
    if (!primaryOption?.options?.length) return undefined
    const cur = resolvedT3Opts[primaryOption.id]
    return primaryOption.options.find((c) => c.id === cur) ?? primaryOption.options.find((c) => c.isDefault) ?? primaryOption.options[0]
  }, [primaryOption, resolvedT3Opts])
  const t3Projects = t3Catalog.projects ?? []
  const selectedProject = useMemo(
    () => t3Projects.find((p) => p.id === (t3ProjectId ?? t3Catalog.defaultProjectId)) ?? t3Projects[0],
    [t3Catalog.defaultProjectId, t3ProjectId, t3Projects]
  )

  const mode: ComposerMode = useMemo(() => {
    if (preferredMode === 't3' && t3Available) return 't3'
    if (preferredMode === 'cli' || preferredMode === 'api') return preferredMode
    if (t3Available) return 't3'
    if (enabledCliPresets.length > 0) return 'cli'
    if (readyApiProviders.length > 0) return 'api'
    return 'cli'
  }, [enabledCliPresets.length, preferredMode, readyApiProviders.length, t3Available])

  const t3Mode = mode === 't3'
  const apiMode = mode === 'api'
  const currentSourceReady = t3Mode
    ? Boolean(selectedT3Provider && selectedT3Model)
    : apiMode
      ? Boolean(selectedApiProvider && isProviderReady(selectedApiProvider))
      : Boolean(selectedCliPreset)

  const applyT3Catalog = useCallback((nextT3: T3Catalog) => {
    setT3Catalog(nextT3)
    const picked = pickDefaultT3Selection(nextT3, selectedT3ProviderRef.current, selectedT3ModelRef.current)
    setSelectedT3ProviderId(picked.provider?.id ?? '')
    setSelectedT3ModelSlug(picked.model?.slug ?? '')
    if (!t3ProjectRef.current && nextT3.defaultProjectId) {
      setT3ProjectId(nextT3.defaultProjectId)
    }
  }, [])

  const loadProviders = useCallback(async () => {
    try {
      const [t3Res, cliRes, apiRes] = await Promise.allSettled([
        arc.workT3Catalog(),
        arc.workListPresets(),
        arc.workListApiProviders()
      ])

      const nextT3 = t3Res.status === 'fulfilled' && t3Res.value ? t3Res.value : EMPTY_T3_CATALOG
      applyT3Catalog(nextT3)

      const nextCliList = cliRes.status === 'fulfilled' && cliRes.value ? (cliRes.value.presets ?? []) : []
      const cliDefaultId = cliRes.status === 'fulfilled' && cliRes.value ? cliRes.value.defaultPresetId : ''
      const cliEnabled = nextCliList.filter((p) => p.enabled)
      const preferredCli =
        (selectedPresetRef.current ? cliEnabled.find((p) => p.id === selectedPresetRef.current) : undefined) ??
        cliEnabled.find((p) => p.id === cliDefaultId) ??
        cliEnabled[0] ??
        nextCliList[0]
      setCliPresets(nextCliList)
      setSelectedPresetId(preferredCli?.id ?? '')

      const apiList = apiRes.status === 'fulfilled' && apiRes.value ? (apiRes.value.providers ?? []) : []
      const apiDefaultId = apiRes.status === 'fulfilled' && apiRes.value ? apiRes.value.defaultProviderId : ''
      const apiReady = apiList.filter(isProviderReady)
      const apiEnabled = apiList.filter((p) => p.enabled)
      const currentApi = selectedProviderRef.current
      const preferredApi =
        (currentApi ? apiReady.find((p) => p.id === currentApi) : undefined) ??
        apiReady.find((p) => p.id === apiDefaultId) ??
        apiReady[0] ??
        (currentApi ? apiEnabled.find((p) => p.id === currentApi) : undefined) ??
        apiEnabled.find((p) => p.id === apiDefaultId) ??
        apiEnabled[0] ??
        apiList[0]
      setProviders(apiList)
      setSelectedProviderId(preferredApi?.id ?? '')
      setProvidersLoaded(true)
    } catch {
      setProvidersLoaded(true)
    }
  }, [applyT3Catalog])

  useEffect(() => {
    if (!open) return
    void loadProviders()
    const onFocus = () => void loadProviders()
    window.addEventListener('focus', onFocus)
    const unsubCatalog = arc.onWorkT3Catalog((catalog) => applyT3Catalog(catalog))
    return () => {
      window.removeEventListener('focus', onFocus)
      unsubCatalog()
    }
  }, [open, loadProviders, applyT3Catalog])

  useEffect(() => {
    if (!openMenu) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (
        (target && modelWrapRef.current?.contains(target)) ||
        (target && optionWrapRef.current?.contains(target)) ||
        (target && projectWrapRef.current?.contains(target))
      ) {
        return
      }
      setOpenMenu(null)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [openMenu])

  useEffect(() => {
    if (!open) return
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [open, messages, loading])

  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(timer)
  }, [open])

  const openProviderSetup = (tab: ProviderSetupTab) => {
    setOpenMenu(null)
    setSetupTab(tab)
    setSetupOpen(true)
  }

  const handleModeChange = (nextMode: ComposerMode) => {
    setPreferredMode(nextMode)
    setOpenMenu(null)
    if (nextMode === 't3') void loadProviders()
  }

  const selectT3Model = (provider: T3ProviderInstance, model: T3ModelInfo) => {
    setOpenMenu(null)
    modelWrapRef.current?.querySelector('button')?.focus()
    if (provider.id !== selectedT3Provider?.id || model.slug !== selectedT3Model?.slug) {
      setSelectedT3ProviderId(provider.id)
      setSelectedT3ModelSlug(model.slug)
      setT3Options({})
      setT3ThreadId(undefined)
    }
  }

  const sendPrompt = useCallback(
    async (rawPrompt: string) => {
      const prompt = rawPrompt.trim()
      if (!prompt || loading) return

      const userMsg: ChatMessage = { id: crypto.randomUUID(), role: 'user', text: prompt }
      const history = messages
        .filter((m) => !m.error)
        .slice(-MAX_HISTORY_MESSAGES)
        .map((m) => ({ role: m.role, text: m.text }))

      setMessages((prev) => [...prev, userMsg])
      setInput('')
      setOpenMenu(null)
      setLoading(true)

      const req: CanvasAiChatRequest =
        mode === 't3'
          ? {
              mode: 't3',
              prompt,
              contextText: contextInfo.contextText || undefined,
              t3ProviderId: selectedT3Provider?.id,
              t3Model: selectedT3Model?.slug,
              t3Options: Object.keys(resolvedT3Opts).length > 0 ? resolvedT3Opts : undefined,
              t3ProjectId: selectedProject?.id,
              t3ThreadId,
              history
            }
          : mode === 'cli'
            ? {
                mode: 'cli',
                prompt,
                contextText: contextInfo.contextText || undefined,
                presetId: selectedCliPreset?.id || selectedPresetId || undefined,
                history
              }
            : {
                mode: 'api',
                prompt,
                contextText: contextInfo.contextText || undefined,
                providerId: selectedApiProvider?.id || selectedProviderId || undefined,
                history
              }

      try {
        const res = await arc.canvasAiChat(req)
        if (res.ok && res.reply) {
          if (res.t3ThreadId) setT3ThreadId(res.t3ThreadId)
          const msgId = crypto.randomUUID()
          setMessages((prev) => [
            ...prev,
            {
              id: msgId,
              role: 'assistant',
              text: res.reply!,
              providerLabel: res.providerLabel,
              model: res.model
            }
          ])
          if (onPinSvgToBoard) {
            const parsedBlocks = parseReplyBlocks(res.reply)
            const svgBlocks = parsedBlocks.filter((b): b is Extract<ReplyBlock, { kind: 'svg' }> => b.kind === 'svg')
            for (const svgBlock of svgBlocks) {
              onPinSvgToBoard(svgBlock.sanitized, 'AI Illustration')
            }
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: crypto.randomUUID(),
              role: 'assistant',
              text: res.error || 'Request failed. Check your selected AI source settings.',
              error: true,
              providerLabel: res.providerLabel,
              model: res.model
            }
          ])
        }
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            text: err instanceof Error ? err.message : 'Unable to reach Canvas AI service.',
            error: true
          }
        ])
      } finally {
        setLoading(false)
      }
    },
    [
      contextInfo.contextText,
      loading,
      messages,
      mode,
      onPinSvgToBoard,
      resolvedT3Opts,
      selectedApiProvider?.id,
      selectedCliPreset?.id,
      selectedPresetId,
      selectedProject?.id,
      selectedProviderId,
      selectedT3Model?.slug,
      selectedT3Provider?.id,
      t3ThreadId
    ]
  )

  useEffect(() => {
    const clean = initialPrompt?.trim()
    if (!open || !clean || !providersLoaded || loading) return
    if (consumedInitialPromptRef.current === clean) return
    consumedInitialPromptRef.current = clean
    if (currentSourceReady) {
      void sendPrompt(clean)
    } else {
      setInput(clean)
    }
  }, [open, initialPrompt, providersLoaded, loading, currentSourceReady, sendPrompt])

  if (!open) return null

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void sendPrompt(input)
    }
  }

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {})
    setCopiedId(id)
    if (copiedTimerRef.current !== undefined) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => setCopiedId((cur) => (cur === id ? undefined : cur)), 1400)
  }

  const handlePinFeedback = (id: string) => {
    setPinnedId(id)
    if (pinnedTimerRef.current !== undefined) window.clearTimeout(pinnedTimerRef.current)
    pinnedTimerRef.current = window.setTimeout(() => setPinnedId((cur) => (cur === id ? undefined : cur)), 1400)
  }

  return (
    <>
      <aside
        className="canvas-ai-drawer"
        aria-label="Canvas AI"
        onPointerDown={(event) => event.stopPropagation()}
        onCopy={(event) => event.stopPropagation()}
        onCut={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            if (openMenu) setOpenMenu(null)
            else onClose()
          }
        }}
      >
        <header className="canvas-ai-header">
          <div className="canvas-ai-title-row">
            <Icon name="sparkle" size={16} />
            <span className="canvas-ai-title">Canvas AI</span>
            <span className={cx('canvas-ai-context-chip', selectedIds.length > 0 && 'is-selection')} title="Board context sent with each prompt">
              {contextInfo.label}
            </span>
          </div>
          <div className="canvas-ai-header-actions">
            <button
              type="button"
              className="canvas-ai-text-btn"
              disabled={loading || (messages.length === 0 && !t3ThreadId)}
              onClick={() => {
                setMessages([])
                setT3ThreadId(undefined)
              }}
              title="Clear conversation"
            >
              Clear
            </button>
            <button type="button" className="canvas-ai-icon-btn" onClick={onClose} title="Close AI drawer">
              <Icon name="x" size={16} />
            </button>
          </div>
        </header>

        {providersLoaded && !currentSourceReady ? (
          <div className="canvas-ai-notice">
            <Icon name="info" size={14} />
            <span>
              {t3Mode
                ? 'No enabled T3 Code model found. Pick another model or switch mode below.'
                : apiMode
                  ? 'Selected Direct API provider needs an API key or model. Open Setup AI Providers or switch to T3 Code / Local CLI.'
                  : 'No AI provider configured yet. Set up OpenAI / Anthropic / Gemini / Ollama API or enable a Local CLI preset.'}
            </span>
            <button
              type="button"
              className="work-btn work-btn-compact work-btn-primary"
              onClick={() => openProviderSetup(apiMode ? 'api' : 'cli')}
            >
              Setup
            </button>
          </div>
        ) : null}

      <div className="canvas-ai-thread">
        {messages.length === 0 ? (
          <div className="canvas-ai-empty">
            <div className="canvas-ai-empty-title">Ask AI about this canvas</div>
            <div className="canvas-ai-empty-sub">
              Reads {selectedIds.length > 0 ? 'selected items' : 'notes and captures on the board'}. Ask for summaries, ideas, or fenced SVG diagrams to pin directly onto the board.
            </div>
            <div className="canvas-ai-suggestions">
              {QUICK_PROMPTS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="canvas-ai-suggestion"
                  disabled={loading || !currentSourceReady}
                  onClick={() => void sendPrompt(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="canvas-ai-msg user">
                  <div className="canvas-ai-bubble user">{msg.text}</div>
                </div>
              )
            }

            const blocks = msg.error ? [] : parseReplyBlocks(msg.text)
            const svgBlocks = blocks.filter((b): b is Extract<ReplyBlock, { kind: 'svg' }> => b.kind === 'svg')
            const showPinText = blocks.some((b) => b.kind !== 'svg') || !onPinSvgToBoard
            const showPinAllSvgs = Boolean(onPinSvgToBoard && svgBlocks.length > 1)
            const showFooter = !msg.error && (Boolean(msg.providerLabel || msg.model) || showPinText || showPinAllSvgs)

            return (
              <div key={msg.id} className="canvas-ai-msg assistant">
                <div className={cx('canvas-ai-bubble assistant', msg.error && 'is-error')}>
                  {msg.error ? (
                    <div className="canvas-ai-error-text">
                      <Icon name="warning" size={14} />
                      <span>{msg.text}</span>
                    </div>
                  ) : (
                    blocks.map((block, index) => {
                      if (block.kind === 'text') {
                        return <StructuredText key={index} content={block.content} />
                      }
                      if (block.kind === 'code') {
                        const codeKey = `${msg.id}-code-${index}`
                        return (
                          <div key={index} className="canvas-ai-code-block">
                            <div className="canvas-ai-code-header">
                              <span>{block.language || 'code'}</span>
                              <button
                                type="button"
                                className="canvas-ai-mini-btn"
                                onClick={() => handleCopy(codeKey, block.content)}
                              >
                                <Icon name={copiedId === codeKey ? 'check' : 'copy'} size={12} />
                                <span>{copiedId === codeKey ? 'Copied' : 'Copy'}</span>
                              </button>
                            </div>
                            <pre>
                              <code>{block.content}</code>
                            </pre>
                          </div>
                        )
                      }
                      const svgKey = `${msg.id}-svg-${index}`
                      return (
                        <div key={index} className="canvas-ai-svg-card">
                          <div className="canvas-ai-svg-preview">
                            <img src={svgToUtf8DataUrl(block.sanitized)} alt="AI SVG illustration" draggable={false} />
                          </div>
                          {onPinSvgToBoard ? (
                            <div className="canvas-ai-svg-actions">
                              <button
                                type="button"
                                className="canvas-ai-mini-btn"
                                onClick={() => {
                                  onPinSvgToBoard(block.sanitized, 'AI Illustration')
                                  handlePinFeedback(svgKey)
                                }}
                              >
                                <Icon name={pinnedId === svgKey ? 'check' : 'image'} size={12} />
                                <span>{pinnedId === svgKey ? 'Pinned' : 'Pin Illustration'}</span>
                              </button>
                            </div>
                          ) : null}
                        </div>
                      )
                    })
                  )}

                  {showFooter ? (
                    <div className="canvas-ai-msg-footer">
                      {msg.providerLabel || msg.model ? (
                        <span className="canvas-ai-msg-meta">
                          {[msg.providerLabel, msg.model].filter(Boolean).join(' / ')}
                        </span>
                      ) : null}
                      <div className="canvas-ai-msg-actions">
                        {showPinText ? (
                          <button
                            type="button"
                            className="canvas-ai-pin-btn"
                            onClick={() => {
                              const { content, title } = pinTextFromReply(msg.text)
                              onPinToBoard(content, title)
                              handlePinFeedback(msg.id)
                            }}
                          >
                            <Icon name={pinnedId === msg.id ? 'check' : 'pin'} size={12} />
                            <span>{pinnedId === msg.id ? 'Pinned' : 'Pin to Board'}</span>
                          </button>
                        ) : null}
                        {showPinAllSvgs ? (
                          <button
                            type="button"
                            className="canvas-ai-pin-btn"
                            onClick={() => {
                              svgBlocks.forEach((svgBlock, idx) => {
                                onPinSvgToBoard!(svgBlock.sanitized, `AI Illustration ${idx + 1}`)
                              })
                              handlePinFeedback(`${msg.id}-all-svgs`)
                            }}
                          >
                            <Icon name={pinnedId === `${msg.id}-all-svgs` ? 'check' : 'image'} size={12} />
                            <span>{pinnedId === `${msg.id}-all-svgs` ? 'Pinned' : 'Pin All'}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })
        )}

        {loading ? (
          <div className="canvas-ai-msg assistant">
            <div className="canvas-ai-bubble assistant is-loading">
              <span className="canvas-ai-dot" />
              <span className="canvas-ai-dot" />
              <span className="canvas-ai-dot" />
              <span>Thinking...</span>
            </div>
          </div>
        ) : null}
        <div ref={threadEndRef} />
      </div>

        <form
          className="canvas-ai-composer"
          onSubmit={(event) => {
            event.preventDefault()
            void sendPrompt(input)
          }}
        >
          <textarea
            ref={inputRef}
            rows={2}
            value={input}
            placeholder="Ask AI or request an SVG illustration..."
            disabled={loading}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="work-composer-footer">
            <div className="work-composer-controls">
              {t3Mode ? (
                <>
                  <div className="work-composer-menu-wrap" ref={modelWrapRef}>
                    <button
                      type="button"
                      className="work-btn work-composer-select-btn work-t3-model-btn"
                      data-testid="canvas-t3-model-picker"
                      aria-expanded={openMenu === 'model'}
                      aria-haspopup="dialog"
                      disabled={loading}
                      style={{ '--agent-color': selectedT3Brand?.color } as CSSProperties}
                      onClick={() => {
                        const next = openMenu === 'model' ? null : 'model'
                        setOpenMenu(next)
                        if (next === 'model') void loadProviders()
                      }}
                    >
                      {selectedT3Brand ? <AgentBrandIcon provider={selectedT3Brand.provider} /> : null}
                      {selectedT3Provider ? <span className="work-t3-provider-tag">{selectedT3Provider.displayName}</span> : null}
                      <span className="work-composer-select-label" title={selectedT3Model?.name}>
                        {selectedT3Model?.name ?? 'No enabled models'}
                      </span>
                      <Icon name="up" size={11} />
                    </button>
                    {openMenu === 'model' ? (
                      <T3ModelPopover
                        providers={t3Providers}
                        favorites={t3Catalog.favorites}
                        saving={loading}
                        selectedProvider={selectedT3Provider}
                        selectedModel={selectedT3Model}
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
                        className="work-btn work-t3-option-btn"
                        data-testid="canvas-t3-option-picker"
                        aria-expanded={openMenu === 'option'}
                        aria-haspopup="dialog"
                        disabled={loading}
                        title={primaryChoice?.description}
                        onClick={() => setOpenMenu(openMenu === 'option' ? null : 'option')}
                      >
                        <span className="work-composer-select-label">{primaryOption.label}: {primaryChoice?.label}</span>
                      </button>
                      {openMenu === 'option' ? (
                        <AnchoredPopover className="work-t3-small-popover" role="dialog" aria-label={primaryOption.label}>
                          <div className="work-composer-popover-heading">{primaryOption.label}</div>
                          {primaryOption.options?.map((choice) => (
                            <button
                              key={choice.id}
                              type="button"
                              className={cx('work-composer-popover-item', choice.id === primaryChoice?.id && 'is-selected')}
                              aria-pressed={choice.id === primaryChoice?.id}
                              title={choice.description}
                              onClick={() => {
                                setOpenMenu(null)
                                optionWrapRef.current?.querySelector('button')?.focus()
                                if (choice.id === primaryChoice?.id) return
                                setT3Options((prev) => ({ ...prev, [primaryOption.id]: choice.id }))
                                setT3ThreadId(undefined)
                              }}
                            >
                              <span className="work-composer-popover-title">{choice.label}</span>
                            </button>
                          ))}
                        </AnchoredPopover>
                      ) : null}
                    </div>
                  ) : null}

                  {t3Projects.length > 0 ? (
                    <div className="work-t3-project-group">
                      <div className="work-composer-menu-wrap" ref={projectWrapRef}>
                        <button
                          type="button"
                          className="work-btn work-t3-project-btn"
                          data-testid="canvas-t3-project-picker"
                          aria-expanded={openMenu === 'project'}
                          aria-haspopup="dialog"
                          disabled={loading}
                          title={selectedProject?.workspaceRoot}
                          onClick={() => setOpenMenu(openMenu === 'project' ? null : 'project')}
                        >
                          <span className="work-composer-select-label">{selectedProject?.title ?? 'No project'}</span>
                        </button>
                        {openMenu === 'project' ? (
                          <AnchoredPopover className="work-t3-small-popover" role="dialog" aria-label="T3 projects">
                            <div className="work-composer-popover-heading">T3 projects</div>
                            {t3Projects.map((project) => (
                              <button
                                key={project.id}
                                type="button"
                                className={cx('work-composer-popover-item', project.id === selectedProject?.id && 'is-selected')}
                                aria-pressed={project.id === selectedProject?.id}
                                title={project.workspaceRoot}
                                onClick={() => {
                                  setOpenMenu(null)
                                  projectWrapRef.current?.querySelector('button')?.focus()
                                  if (project.id !== selectedProject?.id) {
                                    setT3ProjectId(project.id)
                                    setT3ThreadId(undefined)
                                  }
                                }}
                              >
                                <span className="work-composer-popover-title">{project.title}</span>
                              </button>
                            ))}
                          </AnchoredPopover>
                        ) : null}
                      </div>
                      {t3ThreadId ? (
                        <span className="work-t3-thread-chip">
                          <span>Linked</span>
                          <button
                            type="button"
                            title="Detach the linked T3 thread"
                            aria-label="New thread"
                            disabled={loading}
                            onClick={() => setT3ThreadId(undefined)}
                          >
                            New
                          </button>
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : apiMode ? (
                <div className="work-composer-menu-wrap" ref={modelWrapRef}>
                  <button
                    type="button"
                    className="work-btn work-composer-select-btn"
                    data-testid="canvas-api-provider-picker"
                    aria-expanded={openMenu === 'model'}
                    aria-haspopup="menu"
                    disabled={loading}
                    onClick={() => {
                      const next = openMenu !== 'model'
                      setOpenMenu(next ? 'model' : null)
                      if (next) void loadProviders()
                    }}
                  >
                    {selectedApiProvider ? <ApiProviderBadge provider={selectedApiProvider} /> : null}
                    <span className="work-composer-select-label" title={selectedApiProvider ? `${selectedApiProvider.label} (${selectedApiProvider.model})` : undefined}>
                      {selectedApiProvider ? selectedApiProvider.model : 'No API provider'}
                    </span>
                    {selectedApiProvider ? <span className="work-t3-provider-tag">{selectedApiProvider.label}</span> : null}
                    <Icon name="up" size={11} />
                  </button>
                  {openMenu === 'model' ? (
                    <AnchoredPopover role="menu" aria-label="Direct API Providers" data-testid="canvas-api-provider-popover">
                      <div className="work-composer-popover-heading" role="presentation">Direct API providers</div>
                      {enabledApiProviders.length === 0 ? (
                        <div className="work-composer-popover-empty">No enabled API providers yet</div>
                      ) : (
                        enabledApiProviders.map((provider) => {
                          const isLocal = provider.kind === 'ollama' || isLoopbackBaseUrl(provider.baseUrl)
                          const statusLabel = isLocal ? '[LOCAL]' : provider.hasApiKey ? '[READY]' : '[NO KEY]'
                          return (
                            <button
                              key={provider.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={provider.id === selectedApiProvider?.id}
                              className={cx('work-composer-popover-item', provider.id === selectedApiProvider?.id && 'is-selected')}
                              onClick={() => {
                                setSelectedProviderId(provider.id)
                                setOpenMenu(null)
                                modelWrapRef.current?.querySelector('button')?.focus()
                              }}
                            >
                              <span className="work-composer-popover-main">
                                <ApiProviderBadge provider={provider} />
                                <span className="work-composer-tab-info">
                                  <span className="work-composer-popover-title">{provider.label}</span>
                                  <span className="work-composer-popover-sub">
                                    {provider.model} {statusLabel}
                                  </span>
                                </span>
                              </span>
                            </button>
                          )
                        })
                      )}
                      <div className="work-composer-popover-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="work-composer-popover-item is-action"
                        onClick={() => openProviderSetup('api')}
                      >
                        <span>Setup AI Providers</span>
                        <Icon name="settings" size={11} />
                      </button>
                      <ComposerModeSwitch mode="api" t3Available={t3Available} onChange={handleModeChange} />
                    </AnchoredPopover>
                  ) : null}
                </div>
              ) : (
                <div className="work-composer-menu-wrap" ref={modelWrapRef}>
                  <button
                    type="button"
                    className="work-btn work-composer-select-btn"
                    data-testid="canvas-cli-preset-picker"
                    aria-expanded={openMenu === 'model'}
                    aria-haspopup="menu"
                    disabled={loading}
                    onClick={() => {
                      const next = openMenu !== 'model'
                      setOpenMenu(next ? 'model' : null)
                      if (next) void loadProviders()
                    }}
                  >
                    {selectedCliPreset ? <PresetBrandBadge preset={selectedCliPreset} /> : null}
                    {selectedCliPreset?.instanceAlias ? (
                      <span className="work-agy-alias">{selectedCliPreset.instanceAlias}</span>
                    ) : null}
                    <span className="work-composer-select-label">
                      {selectedCliPreset ? selectedCliPreset.label : 'No enabled presets'}
                    </span>
                    <Icon name="up" size={11} />
                  </button>
                  {openMenu === 'model' ? (
                    <AnchoredPopover role="menu" aria-label="CLI Presets" data-testid="canvas-cli-preset-popover">
                      <div className="work-composer-popover-heading" role="presentation">CLI presets</div>
                      {enabledCliPresets.length === 0 ? (
                        <div className="work-composer-popover-empty">All presets are disabled</div>
                      ) : (
                        enabledCliPresets.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={preset.id === selectedCliPreset?.id}
                            className={cx('work-composer-popover-item', preset.id === selectedCliPreset?.id && 'is-selected')}
                            onClick={() => {
                              setSelectedPresetId(preset.id)
                              setOpenMenu(null)
                              modelWrapRef.current?.querySelector('button')?.focus()
                            }}
                          >
                            <span className="work-composer-popover-main">
                              <PresetBrandBadge preset={preset} />
                              {preset.instanceAlias ? <span className="work-agy-alias">{preset.instanceAlias}</span> : null}
                              <span className="work-composer-popover-title">{preset.label}</span>
                            </span>
                          </button>
                        ))
                      )}
                      <div className="work-composer-popover-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="work-composer-popover-item is-action"
                        onClick={() => openProviderSetup('cli')}
                      >
                        <span>Setup AI Providers</span>
                        <Icon name="settings" size={11} />
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="work-composer-popover-item is-action"
                        onClick={() => {
                          setOpenMenu(null)
                          void arc.workOpenPresets()
                        }}
                      >
                        <span>Edit cli-presets.json</span>
                        <Icon name="external" size={11} />
                      </button>
                      <ComposerModeSwitch mode="cli" t3Available={t3Available} onChange={handleModeChange} />
                    </AnchoredPopover>
                  ) : null}
                </div>
              )}
            </div>

            <div className="work-composer-run-group">
              <button
                type="submit"
                className="canvas-ai-send-btn"
                disabled={loading || !input.trim()}
              >
                <Icon name="sparkle" size={14} />
                <span>{loading ? 'Sending...' : 'Send'}</span>
              </button>
            </div>
          </div>
        </form>
      </aside>

      <ProviderSetupModal
        open={setupOpen}
        initialTab={setupTab}
        onClose={() => setSetupOpen(false)}
        onChanged={() => {
          void loadProviders()
        }}
      />
    </>
  )
}
