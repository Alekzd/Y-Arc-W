// Never used for web pages. Runs sandboxed: everything it imports is bundled into it (electron.vite.config.ts).
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { injectBrowserAction } from 'electron-chrome-extensions/browser-action'
import { IPC, type ArcApi } from '../shared/ipc'

function listen<T>(channel: string, cb: (value: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, value: T) => cb(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.off(channel, handler)
}

const api: ArcApi = {
  platform: process.platform,
  getState: () => ipcRenderer.invoke(IPC.getState),
  getOverlay: () => ipcRenderer.invoke(IPC.getOverlay),
  getToast: () => ipcRenderer.invoke(IPC.getToast),
  onState: (cb) => listen(IPC.state, cb),
  onOverlay: (cb) => listen(IPC.overlay, cb),
  onToast: (cb) => listen(IPC.toast, cb),
  onFind: (cb) => listen(IPC.find, cb),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onLittle: (cb) => listen(IPC.little, cb),
  onEdit: (cb) => listen(IPC.edit, cb),
  onStill: (cb) => listen(IPC.still, cb),
  onSwipe: (cb) => listen(IPC.swipe, cb),
  dispatch: (action) => ipcRenderer.invoke(IPC.action, action),
  search: (query) => ipcRenderer.invoke(IPC.search, query),
  suggest: (query) => ipcRenderer.invoke(IPC.suggest, query),
  history: (query, offset, device) => ipcRenderer.invoke(IPC.history, query, offset, device),
  historyDevices: () => ipcRenderer.invoke(IPC.historyDevices),
  deleteHistory: (url) => ipcRenderer.invoke(IPC.historyDelete, url),
  little: (op, at) => ipcRenderer.invoke(IPC.littleOp, op, at),
  onPrompt: (cb) => listen(IPC.prompt, cb),
  prompt: (op) => ipcRenderer.invoke(IPC.promptOp, op),
  focus: () => ipcRenderer.invoke(IPC.focus),
  onBlur: (cb) => listen(IPC.blur, cb),
  onFloat: (cb) => listen(IPC.float, cb),
  float: (op) => ipcRenderer.invoke(IPC.floatOp, op),
  canvasLoad: () => ipcRenderer.invoke(IPC.canvasLoad),
  canvasSave: (scene, newFiles) => ipcRenderer.send(IPC.canvasSave, scene, newFiles),
  canvasTakeInbox: () => ipcRenderer.invoke(IPC.canvasTakeInbox),
  onCanvasInbox: (cb) => listen(IPC.canvasInbox, cb),
  onCanvasFind: (cb) => listen(IPC.canvasFind, cb),
  onCanvasRenamed: (cb) => listen(IPC.canvasRenamed, cb),
  canvasOpenUrl: (url) => ipcRenderer.invoke(IPC.canvasOpenUrl, url),
  canvasSpotlightAction: (command) => ipcRenderer.invoke(IPC.canvasSpotlightAction, command),
  canvasExport: (png, to) => ipcRenderer.invoke(IPC.canvasExport, png, to),
  canvasLive: (cards) => ipcRenderer.send(IPC.canvasLive, cards),
  onCanvasShown: (cb) => listen(IPC.canvasShown, cb),
  canvasAiChat: (req) => ipcRenderer.invoke(IPC.canvasAiChat, req),
  capturePick: (x, y, depth) => ipcRenderer.invoke(IPC.capturePick, x, y, depth),
  bendPick: (x, y, depth) => ipcRenderer.invoke(IPC.bendPick, x, y, depth),
  agentPick: (x, y) => ipcRenderer.invoke(IPC.agentPick, x, y),
  onAgentBar: (cb) => listen(IPC.agentBar, cb),
  agentBar: (op) => ipcRenderer.invoke(IPC.agentBarOp, op),
  dragDownload: (id) => ipcRenderer.send(IPC.downloadDrag, id),
  onDownloadToast: (cb) => listen(IPC.downloadToast, cb),
  downloadToast: (op) => ipcRenderer.invoke(IPC.downloadToastOp, op),
  onExternalPrompt: (cb) => listen(IPC.externalPrompt, cb),
  externalPrompt: (op) => ipcRenderer.invoke(IPC.externalPromptOp, op),
  workLoad: () => ipcRenderer.invoke(IPC.workLoad),
  onWorkUpdate: (cb) => listen(IPC.workUpdate, cb),
  workUpsertNode: (input) => ipcRenderer.invoke(IPC.workUpsertNode, input),
  workMoveNode: (nodeId, position) => ipcRenderer.invoke(IPC.workMoveNode, nodeId, position),
  workDeleteNode: (nodeId) => ipcRenderer.invoke(IPC.workDeleteNode, nodeId),
  workDeleteNodes: (nodeIds) => ipcRenderer.invoke(IPC.workDeleteNodes, nodeIds),
  workClearCanvas: () => ipcRenderer.invoke(IPC.workClearCanvas),
  workConnectNodes: (input) => ipcRenderer.invoke(IPC.workConnectNodes, input),
  workUpdateEdge: (edgeId, label) => ipcRenderer.invoke(IPC.workUpdateEdge, edgeId, label),
  workDeleteEdge: (edgeId) => ipcRenderer.invoke(IPC.workDeleteEdge, edgeId),
  workAutoLayout: () => ipcRenderer.invoke(IPC.workAutoLayout),
  workOpenUrl: (url, mode) => ipcRenderer.invoke(IPC.workOpenUrl, url, mode),
  workExport: (format, nodeId) => ipcRenderer.invoke(IPC.workExport, format, nodeId),
  workListPresets: () => ipcRenderer.invoke(IPC.workListPresets),
  workSavePresets: (config) => ipcRenderer.invoke(IPC.workSavePresets, config),
  workOpenPresets: () => ipcRenderer.invoke(IPC.workOpenPresets),
  workDetectProviders: () => ipcRenderer.invoke(IPC.workDetectProviders),
  workListApiProviders: () => ipcRenderer.invoke(IPC.workListApiProviders),
  workSaveApiProvider: (input) => ipcRenderer.invoke(IPC.workSaveApiProvider, input),
  workDeleteApiProvider: (providerId) => ipcRenderer.invoke(IPC.workDeleteApiProvider, providerId),
  workSetDefaultApiProvider: (providerId) => ipcRenderer.invoke(IPC.workSetDefaultApiProvider, providerId),
  workRunApi: (req) => ipcRenderer.invoke(IPC.workRunApi, req),
  workRunCli: (req) => ipcRenderer.invoke(IPC.workRunCli, req),
  workStopCli: () => ipcRenderer.invoke(IPC.workStopCli),
  workRunStatus: () => ipcRenderer.invoke(IPC.workRunStatus),
  workClusterActivity: () => ipcRenderer.invoke(IPC.workClusterActivity),
  onWorkClusterActivity: (cb) => listen(IPC.workClusterActivityUpdate, cb),
  workToggleSplit: () => ipcRenderer.invoke(IPC.workToggleSplit),
  workToggleExpand: () => ipcRenderer.invoke(IPC.workToggleExpand),
  workSyncMessages: () => ipcRenderer.invoke(IPC.workSyncMessages),
  workT3Catalog: () => ipcRenderer.invoke(IPC.workT3Catalog),
  onWorkT3Catalog: (cb) => listen(IPC.workT3CatalogUpdate, cb),
  workT3Binding: () => ipcRenderer.invoke(IPC.workT3Binding),
  workT3SetBinding: (patch) => ipcRenderer.invoke(IPC.workT3SetBinding, patch),
  workRunT3: (req) => ipcRenderer.invoke(IPC.workRunT3, req),
  themePacksImport: (rawJson) => ipcRenderer.invoke(IPC.themePacksImport, rawJson),
  themePacksExport: (id, spaceId) => ipcRenderer.invoke(IPC.themePacksExport, id, spaceId),
  themePacksDelete: (id) => ipcRenderer.invoke(IPC.themePacksDelete, id),
  themePacksApply: (id, spaceId) => ipcRenderer.invoke(IPC.themePacksApply, id, spaceId),
  clearBrowsingData: (req) => ipcRenderer.invoke(IPC.clearBrowsingData, req)
}

// Never for a web page that ends up in a UI view somehow (main refuses its IPC too: ui-origin.ts).
const uiOrigin = process.argv.find((a) => a.startsWith('--yarc-ui-origin='))?.slice('--yarc-ui-origin='.length)
if (uiOrigin && location.origin === uiOrigin) {
  contextBridge.exposeInMainWorld('arc', api)
  const showsExtensionButtons = !['little.html', 'prompt.html', 'float.html', 'canvas.html', 'work.html', 'downloads.html', 'download-toast.html', 'external-prompt.html'].some((page) => location.pathname.endsWith(page))
  if (showsExtensionButtons) injectBrowserAction()
}
