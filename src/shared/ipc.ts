import type { Action } from './actions'
import type { AgentBarOp, AgentBarState, AgentPick } from './agent'
import type { DownloadToastOp, DownloadToastState } from './download-toast'
import type { ExternalPromptOp, ExternalPromptRequest } from './external-prompt'
import type { ZapPick } from './bend-views'
import type { ClearBrowsingDataRequest, ClearBrowsingDataResult } from './browsing-data'
import type { CanvasFindOp } from './canvas-find'
import type { CanvasImage, CanvasLoad, CanvasScene, InboxItem, LiveCard } from './canvas'
import type { CliPresetsConfig, CliRunInfo, CliRunRequest, ClusterActivitySnapshot } from './cli-presets'
import type {
  ApiProvidersSnapshot,
  ApiProviderUpsertInput,
  ApiRunRequest,
  ProviderEnvironmentReport
} from './api-providers'
import type { T3Catalog, T3RunRequest, WorkCanvasT3Binding, WorkCanvasT3BindingPatch } from './t3-bridge'
import type { AppState, ID, OverlayMode, Rect, SearchResult } from './types'
import type {
  WorkCanvasMessage,
  WorkCanvasSnapshot,
  WorkEdge,
  WorkEdgeCreateInput,
  WorkNode,
  WorkNodePosition,
  WorkNodeUpsertInput
} from './work'
import type { HistoryDevice, HistoryRow, LittleState, ThemePackApplyResult, ThemePackImportResult } from './ipc-types'
import type { PermissionPrompt, PromptOp } from './permissions'

export type { HistoryDevice, HistoryRow, LittleState, ThemePackApplyResult, ThemePackImportResult } from './ipc-types'

export const TOAST_MS = 2200

export const IPC = {
  state: 'arc:state',
  overlay: 'arc:overlay',
  toast: 'arc:toast',
  find: 'arc:find',
  little: 'arc:little-state',
  edit: 'arc:edit',
  still: 'arc:still',
  action: 'arc:action',
  getState: 'arc:get-state',
  getOverlay: 'arc:get-overlay',
  getToast: 'arc:get-toast',
  search: 'arc:search',
  suggest: 'arc:suggest',
  history: 'arc:history',
  historyDelete: 'arc:history-delete',
  historyDevices: 'arc:history-devices',
  littleOp: 'arc:little-op',
  prompt: 'arc:prompt',
  promptOp: 'arc:prompt-op',
  focus: 'arc:focus',
  blur: 'arc:blur',
  float: 'arc:float',
  floatOp: 'arc:float-op',
  canvasLoad: 'arc:canvas-load',
  canvasSave: 'arc:canvas-save',
  canvasInbox: 'arc:canvas-inbox',
  canvasTakeInbox: 'arc:canvas-take-inbox',
  canvasRenamed: 'arc:canvas-renamed',
  canvasFind: 'arc:canvas-find',
  canvasOpenUrl: 'arc:canvas-open-url',
  canvasSpotlightAction: 'arc:canvas-spotlight-action',
  canvasExport: 'arc:canvas-export',
  canvasLive: 'arc:canvas-live',
  canvasShown: 'arc:canvas-shown',
  canvasAiChat: 'arc:canvas-ai-chat',
  capturePick: 'arc:capture-pick',
  downloadDrag: 'arc:download-drag',
  downloadToast: 'arc:download-toast',
  downloadToastOp: 'arc:download-toast-op',
  externalPrompt: 'arc:external-prompt',
  externalPromptOp: 'arc:external-prompt-op',
  swipe: 'arc:swipe',
  bendPick: 'arc:bend-pick',
  agentPick: 'arc:agent-pick',
  agentBar: 'arc:agent-bar',
  agentBarOp: 'arc:agent-bar-op',
  workLoad: 'arc:work-load',
  workUpdate: 'arc:work-update',
  workUpsertNode: 'arc:work-upsert-node',
  workMoveNode: 'arc:work-move-node',
  workDeleteNode: 'arc:work-delete-node',
  workDeleteNodes: 'arc:work-delete-nodes',
  workClearCanvas: 'arc:work-clear-canvas',
  workConnectNodes: 'arc:work-connect-nodes',
  workUpdateEdge: 'arc:work-update-edge',
  workDeleteEdge: 'arc:work-delete-edge',
  workAutoLayout: 'arc:work-auto-layout',
  workOpenUrl: 'arc:work-open-url',
  workExport: 'arc:work-export',
  workListPresets: 'arc:work-list-presets',
  workSavePresets: 'arc:work-save-presets',
  workOpenPresets: 'arc:work-open-presets',
  workDetectProviders: 'arc:work-detect-providers',
  workListApiProviders: 'arc:work-list-api-providers',
  workSaveApiProvider: 'arc:work-save-api-provider',
  workDeleteApiProvider: 'arc:work-delete-api-provider',
  workSetDefaultApiProvider: 'arc:work-set-default-api-provider',
  workRunApi: 'arc:work-run-api',
  workRunCli: 'arc:work-run-cli',
  workStopCli: 'arc:work-stop-cli',
  workRunStatus: 'arc:work-run-status',
  workClusterActivity: 'arc:work-cluster-activity',
  workClusterActivityUpdate: 'arc:work-cluster-activity-update',
  workToggleSplit: 'arc:work-toggle-split',
  workToggleExpand: 'arc:work-toggle-expand',
  workSyncMessages: 'arc:work-sync-messages',
  workT3Catalog: 'arc:work-t3-catalog',
  workT3CatalogUpdate: 'arc:work-t3-catalog-update',
  workT3Binding: 'arc:work-t3-binding',
  workT3SetBinding: 'arc:work-t3-set-binding',
  workRunT3: 'arc:work-run-t3',
  themePacksImport: 'arc:theme-packs-import',
  themePacksExport: 'arc:theme-packs-export',
  themePacksDelete: 'arc:theme-packs-delete',
  themePacksApply: 'arc:theme-packs-apply',
  clearBrowsingData: 'arc:clear-browsing-data'
} as const

/** What web pages and extensions can send on (src/main/core/page-ipc.ts); Ghostery's preload fixes the names of its two. */
export const PAGE_IPC = {
  swipe: 'yarc:swipe',
  swipeBegin: 'yarc:swipe-begin',
  swipeEnd: 'yarc:swipe-end',
  peekLink: 'yarc:peek-link',
  mouseNav: 'yarc:mouse-nav',
  wheelZoom: 'yarc:wheel-zoom',
  targetUrl: 'yarc:target-url',
  pageKey: 'yarc:page-key',
  jsPrompt: 'yarc:js-prompt',
  adblockScriptlets: 'yarc:adblock-scriptlets',
  cosmeticFilters: '@ghostery/adblocker/inject-cosmetic-filters',
  mutationObserverEnabled: '@ghostery/adblocker/is-mutation-observer-enabled',
  netRules: 'yarc-dnr',
  userScripts: 'yarc:user-scripts',
  userScriptsFrame: 'yarc:user-scripts-frame',
  userScriptsPort: 'yarc:user-scripts-port',
  userScriptsEvent: 'yarc:user-scripts-event',
  bends: 'yarc:bends',
  bendsChanged: 'yarc:bends-changed',
  bendsProbe: 'yarc:bends-probe',
  bendsProbed: 'yarc:bends-probed',
  bendRan: 'yarc:bend-ran'
} as const

export interface EditRequest {
  kind: 'rename' | 'renameFolder' | 'renameCanvas' | 'renameWork'
  id: string
}

export interface PageStill {
  id: string
  /** A data: URL. */
  image: string
}

/** Find-in-page results, or a request to step to the next/previous match (Cmd+G). */
export interface FindEvent {
  matches?: number
  active?: number
  step?: 1 | -1
}

/** 'sync' asks for the current state once the toolbar listens. */
export type LittleOp =
  | 'sync'
  | 'openInMain'
  | 'close'
  | 'copyUrl'
  | 'back'
  | 'forward'
  | 'reload'
  | 'profileMenu'
  | 'spaceMenu'

export interface FloatState {
  url: string
  title: string
  playing: boolean
  muted: boolean
}

/** 'sync' asks for the state once the controls listen. Drag positions are screen points. */
export type FloatOp =
  | { kind: 'sync' | 'back' | 'toggle' | 'minimize' | 'close' }
  | { kind: 'skip'; seconds: number }
  | { kind: 'drag'; phase: 'start' | 'move' | 'end'; x: number; y: number }

/** A page being swiped `offset` points away from its `rect` (window points); at `progress` 1 letting go goes. */
export interface SwipeHint {
  rect: Rect
  offset: number
  step: 'back' | 'forward'
  progress: number
}

/** In window coordinates. */
export interface LittleAnchor {
  x: number
  y: number
}

export type CanvasAiSource = 't3' | 'cli' | 'api'

export interface CanvasAiChatRequest {
  prompt: string
  contextText?: string
  mode?: CanvasAiSource
  providerId?: string
  presetId?: string
  t3ProviderId?: string
  t3Model?: string
  t3Options?: Record<string, string>
  t3ThreadId?: string
  t3ProjectId?: string
  history?: { role: 'user' | 'assistant'; text: string }[]
}

export interface CanvasAiChatResponse {
  ok: boolean
  reply?: string
  error?: string
  providerLabel?: string
  model?: string
  t3ThreadId?: string
}

export interface ArcApi {
  platform: NodeJS.Platform
  getState(): Promise<AppState>
  getOverlay(): Promise<OverlayMode>
  /** A toast sent before this screen listened, while it would still show. */
  getToast(): Promise<string | undefined>
  onState(cb: (s: AppState) => void): () => void
  onOverlay(cb: (m: OverlayMode) => void): () => void
  onToast(cb: (text: string) => void): () => void
  onFind(cb: (f: FindEvent) => void): () => void
  /** Resolves a dropped local File's filesystem path via Electron webUtils. */
  getPathForFile(file: File): string
  onLittle(cb: (s: LittleState) => void): () => void
  onEdit(cb: (e: EditRequest) => void): () => void
  onStill(cb: (s: PageStill) => void): () => void
  onSwipe(cb: (hint: SwipeHint | null) => void): () => void
  dispatch(action: Action): Promise<void>
  search(query: string): Promise<SearchResult[]>
  suggest(query: string): Promise<string[]>
  /** `device`: only that device's visits ('' is this computer); every device's without it. */
  history(query: string, offset: number, device?: string): Promise<HistoryRow[]>
  /** This computer first, then every other device with visits in the active profile's history. */
  historyDevices(): Promise<HistoryDevice[]>
  deleteHistory(url: string): Promise<void>
  little(op: LittleOp, at?: LittleAnchor): Promise<void>
  onPrompt(cb: (p: PermissionPrompt | null) => void): () => void
  prompt(op: PromptOp): Promise<void>
  /** Gives this view the keyboard; a page may have it, even after a click here. */
  focus(): Promise<void>
  /** Lost the keyboard to another view; the document isn't told and its focused element gets no blur. */
  onBlur(cb: () => void): () => void
  onFloat(cb: (s: FloatState) => void): () => void
  float(op: FloatOp): Promise<void>
  canvasLoad(): Promise<CanvasLoad>
  /** Fire-and-forget, so it still works while the page unloads. */
  canvasSave(scene: CanvasScene, newFiles: Record<string, CanvasImage>): void
  canvasTakeInbox(): Promise<InboxItem[]>
  onCanvasInbox(cb: () => void): () => void
  onCanvasFind(cb: (op: CanvasFindOp) => void): () => void
  onCanvasRenamed(cb: (r: { from: string; to: string }) => void): () => void
  canvasOpenUrl(url: string): Promise<void>
  canvasSpotlightAction(command: string): Promise<void>
  canvasExport(png: Uint8Array, to: 'file' | 'clipboard'): Promise<void>
  /** Every live card, each time one moves, resizes or is hidden; none while the page isn't shown. */
  canvasLive(cards: LiveCard[]): void
  /** Taking the page out of the window doesn't hide its document. */
  onCanvasShown(cb: (shown: boolean) => void): () => void
  canvasAiChat(req: CanvasAiChatRequest): Promise<CanvasAiChatResponse>
  /** In overlay page coordinates; `depth` steps out to the element's ancestors. */
  capturePick(x: number, y: number, depth: number): Promise<Rect | undefined>
  bendPick(x: number, y: number, depth: number): Promise<ZapPick | undefined>
  /** In overlay page coordinates, while the note to an AI app is open. */
  agentPick(x: number, y: number): Promise<AgentPick | undefined>
  onAgentBar(cb: (state: AgentBarState | null) => void): () => void
  agentBar(op: AgentBarOp): Promise<void>
  /** From a row's cancelled dragstart: only main can start a drag of a file on disk. */
  dragDownload(id: string): void
  onDownloadToast(cb: (state: DownloadToastState) => void): () => void
  downloadToast(op: DownloadToastOp): Promise<void>
  onExternalPrompt(cb: (req: ExternalPromptRequest | null) => void): () => void
  externalPrompt(op: ExternalPromptOp): Promise<void>
  workLoad(): Promise<WorkCanvasSnapshot | undefined>
  onWorkUpdate(cb: (snapshot: WorkCanvasSnapshot) => void): () => void
  workUpsertNode(input: WorkNodeUpsertInput): Promise<WorkNode>
  workMoveNode(nodeId: ID, position: WorkNodePosition): Promise<WorkNode | undefined>
  workDeleteNode(nodeId: ID): Promise<boolean>
  workDeleteNodes(nodeIds: ID[]): Promise<{ deletedNodeIds: ID[]; deletedCount: number }>
  workClearCanvas(): Promise<number>
  workConnectNodes(input: WorkEdgeCreateInput): Promise<WorkEdge>
  workUpdateEdge(edgeId: ID, label: string): Promise<WorkEdge | undefined>
  workDeleteEdge(edgeId: ID): Promise<boolean>
  workAutoLayout(): Promise<WorkCanvasSnapshot | undefined>
  workOpenUrl(url: string, mode?: 'peek' | 'tab' | 'split'): Promise<void>
  workExport(format: 'markdown' | 'csv', nodeId?: ID): Promise<boolean>
  workListPresets(): Promise<CliPresetsConfig>
  workSavePresets(config: CliPresetsConfig): Promise<CliPresetsConfig>
  workOpenPresets(): Promise<void>
  workDetectProviders(): Promise<ProviderEnvironmentReport>
  workListApiProviders(): Promise<ApiProvidersSnapshot>
  workSaveApiProvider(input: ApiProviderUpsertInput): Promise<ApiProvidersSnapshot>
  workDeleteApiProvider(providerId: string): Promise<ApiProvidersSnapshot>
  workSetDefaultApiProvider(providerId: string): Promise<ApiProvidersSnapshot>
  workRunApi(req: ApiRunRequest): Promise<CliRunInfo>
  workRunCli(req: CliRunRequest): Promise<CliRunInfo>
  workStopCli(): Promise<boolean>
  workRunStatus(): Promise<CliRunInfo | null>
  workClusterActivity(): Promise<ClusterActivitySnapshot>
  onWorkClusterActivity(cb: (snap: ClusterActivitySnapshot) => void): () => void
  workToggleSplit(): Promise<boolean>
  workToggleExpand(): Promise<boolean>
  workSyncMessages(): Promise<WorkCanvasMessage[]>
  workT3Catalog(): Promise<T3Catalog>
  onWorkT3Catalog(cb: (catalog: T3Catalog) => void): () => void
  workT3Binding(): Promise<WorkCanvasT3Binding | null>
  workT3SetBinding(patch: WorkCanvasT3BindingPatch): Promise<WorkCanvasT3Binding | null>
  workRunT3(req: T3RunRequest): Promise<CliRunInfo>
  themePacksImport(rawJson: string): Promise<ThemePackImportResult>
  themePacksExport(id?: string, spaceId?: ID): Promise<string | undefined>
  themePacksDelete(id: string): Promise<boolean>
  themePacksApply(id: string, spaceId?: ID): Promise<ThemePackApplyResult>
  clearBrowsingData(req: ClearBrowsingDataRequest): Promise<ClearBrowsingDataResult>
}
