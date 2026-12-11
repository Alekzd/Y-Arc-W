import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeTypes,
  type FitViewOptions,
  type Node,
  type NodeTypes,
  type OnMoveEnd,
  type OnNodeDrag
} from '@xyflow/react'
import type { AgyActivityState, AgyInstanceActivity, CliRunInfo, ClusterActivitySnapshot } from '../../../shared/cli-presets'
import type { ID } from '../../../shared/types'
import {
  WORK_MAX_TITLE_CHARS,
  estimateWorkNodeSize,
  findNonOverlappingPosition,
  getConnectedCluster,
  getDownstreamCluster,
  type WorkCanvasMessage,
  type WorkCanvasSnapshot,
  type WorkEdge,
  type WorkNode,
  type WorkNodeKind,
  type WorkNodeUpsertInput
} from '../../../shared/work'
import { AgentMiniChip } from '../agent-brand'
import { cx, dispatch, useAppState, useChromeTheme } from '../api'
import { Icon, type IconName } from '../icons'
import { WorkChatDrawer } from './WorkChatDrawer'
import { WorkComposer } from './WorkComposer'
import { CardNode } from './nodes/CardNode'
import { ChecklistNode } from './nodes/ChecklistNode'
import { DraftNode } from './nodes/DraftNode'
import { LivePageNode } from './nodes/LivePageNode'
import { ObjectiveNode } from './nodes/ObjectiveNode'
import { TableNode } from './nodes/TableNode'
import { WorkAgentPaths, WorkNodeClusterContext, workAgentKey } from './nodes/WorkNodeShell'
import { WorkEdgeComponent, type WorkFlowEdge } from './WorkEdge'
import './work.css'

export interface WorkFlowNodeData extends Record<string, unknown> {
  workNode: WorkNode
  isEntering?: boolean
  activeInstances?: AgyInstanceActivity[]
  hasConnectedEdges?: boolean
  latestReply?: WorkCanvasMessage
  messageCount?: number
  onUpdateNode: (input: WorkNodeUpsertInput) => Promise<boolean>
  onDeleteNode: (nodeId: ID) => Promise<void>
  onSelectCluster?: (nodeId: ID) => void
  onDeleteCluster?: (nodeId: ID) => void
  onOpenChatLog?: () => void
}

type WorkFlowNode = Node<WorkFlowNodeData, WorkNodeKind>

const AGY_STATUS_RANK: Record<AgyActivityState, number> = {
  working: 0,
  blocked: 1,
  review: 2,
  done: 3,
  idle: 4
}

const MemoObjectiveNode = memo(ObjectiveNode)
const MemoCardNode = memo(CardNode)
const MemoTableNode = memo(TableNode)
const MemoChecklistNode = memo(ChecklistNode)
const MemoDraftNode = memo(DraftNode)
const MemoLivePageNode = memo(LivePageNode)

const WORK_NODE_TYPES: NodeTypes = {
  objective: MemoObjectiveNode as NodeTypes[string],
  card: MemoCardNode as NodeTypes[string],
  table: MemoTableNode as NodeTypes[string],
  checklist: MemoChecklistNode as NodeTypes[string],
  draft: MemoDraftNode as NodeTypes[string],
  live_page: MemoLivePageNode as NodeTypes[string]
}

const WORK_EDGE_TYPES: EdgeTypes = {
  work: WorkEdgeComponent as EdgeTypes[string]
}

const EMPTY_INSTANCES: AgyInstanceActivity[] = []
const EMPTY_MESSAGES: WorkCanvasMessage[] = []
const DELETE_KEY_CODE = ['Backspace', 'Delete']
const PRO_OPTIONS = { hideAttribution: true }
const RESIZE_FIT_DEBOUNCE_MS = 160
const RESIZE_FIT_WIDTH_DELTA = 60

interface StarterTemplateSpec {
  id: 'research' | 'clipping' | 'spec'
  label: string
  meta: string
  icon: IconName
  testId: string
  nodes: WorkNodeUpsertInput[]
  edges: { sourceIndex: number; targetIndex: number; label: string }[]
}

const STARTER_TEMPLATES: StarterTemplateSpec[] = [
  {
    id: 'research',
    label: 'Research & Compare',
    meta: 'Objective, Table, Summary',
    icon: 'search',
    testId: 'work-starter-research',
    nodes: [
      {
        kind: 'objective',
        title: 'Research Objective',
        data: {
          kind: 'objective',
          prompt: 'Compare leading options across pricing, capabilities, and trade-offs, then summarize key takeaways.',
          status: 'idle'
        }
      },
      {
        kind: 'table',
        title: 'Comparison Table',
        data: {
          kind: 'table',
          columns: [
            { key: 'option', label: 'Option', type: 'text' },
            { key: 'price', label: 'Price', type: 'money' },
            { key: 'rating', label: 'Score', type: 'rating' },
            { key: 'notes', label: 'Trade-off', type: 'text' }
          ],
          rows: [
            { option: 'Option A', price: 29, rating: 4.5, notes: 'Fast setup, lighter feature set' },
            { option: 'Option B', price: 59, rating: 4.8, notes: 'Broader capabilities, higher cost' }
          ]
        }
      },
      {
        kind: 'card',
        title: 'Summary Card',
        data: {
          kind: 'card',
          badge: 'Summary',
          summary: 'Capture the recommended choice, rationale, and remaining open questions.',
          fields: [
            { label: 'Top Pick', value: 'TBD' },
            { label: 'Status', value: 'Comparing' }
          ]
        }
      }
    ],
    edges: [
      { sourceIndex: 0, targetIndex: 1, label: 'compares' },
      { sourceIndex: 1, targetIndex: 2, label: 'synthesizes' }
    ]
  },
  {
    id: 'clipping',
    label: 'Web Clipping Board',
    meta: 'Objective, Live Page, Notes',
    icon: 'globe',
    testId: 'work-starter-clipping',
    nodes: [
      {
        kind: 'objective',
        title: 'Clipping Goal',
        data: {
          kind: 'objective',
          prompt: 'Collect reference pages, extract key evidence, and organize takeaways into structured notes.',
          status: 'idle'
        }
      },
      {
        kind: 'live_page',
        title: 'Reference Page',
        data: {
          kind: 'live_page',
          url: 'https://example.com',
          caption: 'Reference slot ready to open in Peek, Split, or New Tab.'
        }
      },
      {
        kind: 'card',
        title: 'Notes Card',
        data: {
          kind: 'card',
          badge: 'Notes',
          summary: 'Record clipped excerpts, source citations, and follow-up links here.',
          fields: [
            { label: 'Topic', value: 'Reference' },
            { label: 'Status', value: 'Collecting' }
          ]
        }
      }
    ],
    edges: [
      { sourceIndex: 0, targetIndex: 1, label: 'source' },
      { sourceIndex: 1, targetIndex: 2, label: 'notes' }
    ]
  },
  {
    id: 'spec',
    label: 'Spec & Review Checklist',
    meta: 'Objective, Draft Spec, Checklist',
    icon: 'checklist',
    testId: 'work-starter-spec',
    nodes: [
      {
        kind: 'objective',
        title: 'Specification Goal',
        data: {
          kind: 'objective',
          prompt: 'Define scope, design decisions, edge cases, and sign-off criteria before implementation.',
          status: 'idle'
        }
      },
      {
        kind: 'draft',
        title: 'Draft Spec',
        data: {
          kind: 'draft',
          format: 'markdown',
          content: '# Overview\n\nDefine goals, scope, and constraints.\n\n## Design\n\n- Core components\n- Interfaces and state flow\n\n## Open Questions\n\n- Track unresolved decisions here'
        }
      },
      {
        kind: 'checklist',
        title: 'Action Checklist',
        data: {
          kind: 'checklist',
          items: [
            { id: 'spec-1', text: 'Confirm scope and acceptance criteria', checked: false, priority: 'high' },
            { id: 'spec-2', text: 'Verify error handling and edge cases', checked: false, priority: 'high' },
            { id: 'spec-3', text: 'Review performance and security impact', checked: false, priority: 'normal' },
            { id: 'spec-4', text: 'Complete final review sign-off', checked: false, priority: 'normal' }
          ]
        }
      }
    ],
    edges: [
      { sourceIndex: 0, targetIndex: 1, label: 'drafts' },
      { sourceIndex: 1, targetIndex: 2, label: 'verifies' }
    ]
  }
]

function sameActiveInstances(
  left: AgyInstanceActivity[] | undefined,
  right: AgyInstanceActivity[]
): boolean {
  const a = left ?? EMPTY_INSTANCES
  if (a === right) return true
  if (a.length !== right.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = right[i]
    if (
      workAgentKey(x) !== workAgentKey(y) ||
      x.status !== y.status ||
      x.workerName !== y.workerName ||
      x.channel !== y.channel ||
      x.runTitle !== y.runTitle ||
      x.taskTitle !== y.taskTitle ||
      x.ownedPaths.length !== y.ownedPaths.length ||
      x.ownedPaths.some((path, idx) => path !== y.ownedPaths[idx])
    ) {
      return false
    }
  }
  return true
}

const NODE_TEMPLATES: { kind: WorkNodeKind; label: string }[] = [
  { kind: 'card', label: 'Card' },
  { kind: 'table', label: 'Table' },
  { kind: 'checklist', label: 'Checklist' },
  { kind: 'draft', label: 'Draft' },
  { kind: 'objective', label: 'Objective' },
  { kind: 'live_page', label: 'Live Page' }
]

const ENTER_ANIM_MS = 260
const FIT_VIEW_OPTIONS: FitViewOptions = {
  padding: { top: '96px', right: '18%', bottom: '18%', left: '18%' },
  maxZoom: 1
}

function buildSampleNode(kind: WorkNodeKind): WorkNodeUpsertInput {
  switch (kind) {
    case 'objective':
      return {
        kind: 'objective',
        title: 'Research Objective',
        data: {
          kind: 'objective',
          prompt: 'Gather key sources, compare findings, and synthesize structured results.',
          status: 'idle',
          logs: ['Initialized objective node']
        }
      }
    case 'card':
      return {
        kind: 'card',
        title: 'Summary Card',
        data: {
          kind: 'card',
          badge: 'Note',
          summary: 'Concise findings or structured metadata.',
          fields: [
            { label: 'Status', value: 'Draft' },
            { label: 'Owner', value: 'Local' }
          ]
        }
      }
    case 'table':
      return {
        kind: 'table',
        title: 'Comparison Table',
        data: {
          kind: 'table',
          columns: [
            { key: 'item', label: 'Item', type: 'text' },
            { key: 'price', label: 'Price', type: 'money' },
            { key: 'rating', label: 'Rating', type: 'rating' }
          ],
          rows: [
            { item: 'Option A', price: 29, rating: 4.5 },
            { item: 'Option B', price: 49, rating: 4.8 }
          ]
        }
      }
    case 'checklist':
      return {
        kind: 'checklist',
        title: 'Action Items',
        data: {
          kind: 'checklist',
          items: [
            { id: 'item-1', text: 'Define requirements', checked: true, priority: 'normal' },
            { id: 'item-2', text: 'Verify primary sources', checked: false, priority: 'high' }
          ]
        }
      }
    case 'draft':
      return {
        kind: 'draft',
        title: 'Working Draft',
        data: {
          kind: 'draft',
          format: 'markdown',
          content: '# Notes\n\nEdit this draft directly inside the node.'
        }
      }
    case 'live_page':
      return {
        kind: 'live_page',
        title: 'Reference Page',
        data: {
          kind: 'live_page',
          url: 'https://example.com',
          caption: 'Reference URL ready to open in Peek, Split, or New Tab.'
        }
      }
  }
}

function pairGroupKey(a: ID, b: ID): string {
  return a < b ? `${a}<->${b}` : `${b}<->${a}`
}

function toFlowEdge(
  edge: WorkEdge,
  runningObjectiveIds: Set<ID>,
  onDeleteEdge: (edgeId: ID) => void,
  onUpdateEdgeLabel: (edgeId: ID, label: string) => Promise<boolean>,
  parallelIndex: number,
  parallelCount: number,
  directionSign: 1 | -1
): WorkFlowEdge {
  const animated = runningObjectiveIds.has(edge.sourceNodeId) || runningObjectiveIds.has(edge.targetNodeId)
  return {
    id: edge.id,
    type: 'work',
    source: edge.sourceNodeId,
    target: edge.targetNodeId,
    label: edge.label || undefined,
    animated,
    data: { onDeleteEdge, onUpdateEdgeLabel, parallelIndex, parallelCount, directionSign },
    markerEnd: {
      type: MarkerType.ArrowClosed,
      width: 11,
      height: 11,
      color: animated ? 'var(--work-accent)' : 'var(--work-edge-stroke)'
    }
  }
}

function isActiveAgent(inst: AgyInstanceActivity): boolean {
  return inst.status === 'working' || inst.status === 'review' || inst.status === 'blocked'
}

function normalizeAgentMatch(value: string): string {
  return value.trim().toLowerCase().replaceAll('\\', '/')
}

function findMatchingCanvasNodeId(inst: AgyInstanceActivity, nodes: WorkNode[], canvasId: ID): ID | undefined {
  if (inst.canvasId && inst.canvasId !== canvasId) return undefined

  for (const title of [inst.taskTitle, inst.runTitle]) {
    if (!title) continue
    const normalized = normalizeAgentMatch(title)
    const match = nodes.find((node) => normalizeAgentMatch(node.title) === normalized)
    if (match) return match.id
  }

  const paths = new Set<string>()
  for (const ownedPath of inst.ownedPaths) {
    const path = normalizeAgentMatch(ownedPath).replace(/^\.\//, '')
    const filename = path.split('/').filter(Boolean).at(-1)
    paths.add(path)
    if (filename) {
      paths.add(filename)
      paths.add(filename.replace(/\.[^.]+$/, '') || filename)
    }
  }
  return nodes.find((node) => paths.has(normalizeAgentMatch(node.title)))?.id
}

function WorkCanvasInner() {
  const appState = useAppState()
  useChromeTheme(appState)
  const [snapshot, setSnapshot] = useState<WorkCanvasSnapshot>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [nodes, setNodes, onNodesChange] = useNodesState<WorkFlowNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<WorkFlowEdge>([])
  const [showMiniMap, setShowMiniMap] = useState(true)
  const [isCompactViewport, setIsCompactViewport] = useState(() => window.innerWidth < 760 || window.innerHeight < 560)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [exportedMd, setExportedMd] = useState(false)
  const [layoutBusy, setLayoutBusy] = useState(false)
  const [isLayouting, setIsLayouting] = useState(false)
  const [enteringIds, setEnteringIds] = useState<Set<ID>>(() => new Set())
  const [titleDraft, setTitleDraft] = useState('')
  const [clusterActivity, setClusterActivity] = useState<ClusterActivitySnapshot | undefined>()
  const [agentPopoverOpen, setAgentPopoverOpen] = useState(false)
  const [runInfo, setRunInfo] = useState<CliRunInfo | null>(null)
  const [splitActive, setSplitActive] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [canvasTool, setCanvasTool] = useState<'pan' | 'select' | 'region'>('pan')
  const [regionDrag, setRegionDrag] = useState<{
    startX: number
    startY: number
    currX: number
    currY: number
    startClientX: number
    startClientY: number
  } | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearBusy, setClearBusy] = useState(false)
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [fitTick, setFitTick] = useState(0)
  const [templateBusy, setTemplateBusy] = useState<StarterTemplateSpec['id'] | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const topBarRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const addMenuRef = useRef<HTMLDivElement>(null)
  const agentPopoverRef = useRef<HTMLDivElement>(null)
  const agentPopoverMenuRef = useRef<HTMLDivElement>(null)
  const agentToggleRef = useRef<HTMLButtonElement>(null)
  const draggingNodeIdsRef = useRef<Set<ID>>(new Set())
  const pendingDeletedNodeIdsRef = useRef<Set<ID>>(new Set())
  const pendingDeletedEdgeIdsRef = useRef<Set<ID>>(new Set())
  const snapshotRef = useRef<WorkCanvasSnapshot | undefined>(snapshot)
  snapshotRef.current = snapshot
  const titleDraftRef = useRef(titleDraft)
  titleDraftRef.current = titleDraft
  const knownNodeIdsRef = useRef<Set<ID> | null>(null)
  const prevNodeCountRef = useRef(0)
  const nodeCountRef = useRef(0)
  const userMovedViewportRef = useRef(false)
  const lastStageWidthRef = useRef<number | null>(null)
  const pendingFitRef = useRef<FitViewOptions | null>(null)
  const layoutTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const resizeFitTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mutationErrorTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const confirmClearTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const enterTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  const nodesInitialized = useNodesInitialized()
  const { fitView, fitBounds, zoomIn, zoomOut, getViewport, setCenter, screenToFlowPosition } = useReactFlow()
  const memoizedNodeTypes = useMemo(() => WORK_NODE_TYPES, [])
  const memoizedEdgeTypes = useMemo(() => WORK_EDGE_TYPES, [])

  const showMutationError = useCallback((err: unknown, fallback: string) => {
    const raw = err instanceof Error && err.message ? err.message : fallback
    let msg = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim() || fallback
    if (msg.includes("No handler registered for 'arc:work-")) {
      msg += ' — restart YARC to load the updated main process.'
    }
    setMutationError(msg)
    clearTimeout(mutationErrorTimerRef.current)
    mutationErrorTimerRef.current = setTimeout(() => setMutationError(null), 5000)
  }, [])

  const filterPendingDeletes = useCallback((next: WorkCanvasSnapshot): WorkCanvasSnapshot => {
    const pendingNodes = pendingDeletedNodeIdsRef.current
    const pendingEdges = pendingDeletedEdgeIdsRef.current
    if (pendingNodes.size === 0 && pendingEdges.size === 0) return next
    return {
      ...next,
      nodes: next.nodes.filter((n) => !pendingNodes.has(n.id)),
      edges: next.edges.filter(
        (e) =>
          !pendingEdges.has(e.id) &&
          !pendingNodes.has(e.sourceNodeId) &&
          !pendingNodes.has(e.targetNodeId)
      )
    }
  }, [])

  useEffect(() => {
    const onResize = () => setIsCompactViewport(window.innerWidth < 760 || window.innerHeight < 560)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    setSplitActive(Boolean(appState?.layout.splitId))
  }, [appState?.layout.splitId])

  useEffect(() => {
    let alive = true
    window.arc.workLoad().then(
      (loaded) => {
        if (!alive) return
        if (loaded) setSnapshot(loaded)
        else setLoadFailed(true)
      },
      () => {
        if (alive) setLoadFailed(true)
      }
    )
    const offWork = window.arc.onWorkUpdate((next) => {
      if (alive) setSnapshot(filterPendingDeletes(next))
    })
    window.arc.workClusterActivity().then(
      (snap) => {
        if (alive) setClusterActivity(snap)
      },
      () => {}
    )
    const offCluster = window.arc.onWorkClusterActivity((snap) => {
      if (alive) setClusterActivity(snap)
    })
    window.arc.workRunStatus().then(
      (status) => {
        if (alive) setRunInfo(status)
      },
      () => {}
    )
    return () => {
      alive = false
      offWork()
      offCluster()
      clearTimeout(layoutTimerRef.current)
      clearTimeout(mutationErrorTimerRef.current)
      clearTimeout(confirmClearTimerRef.current)
      for (const timer of enterTimersRef.current) clearTimeout(timer)
      enterTimersRef.current.clear()
    }
  }, [])

  const syncMessages = useCallback(async () => {
    const targetCanvasId = snapshotRef.current?.canvas.id
    if (!targetCanvasId) return
    try {
      const synced = await window.arc.workSyncMessages()
      setSnapshot((prev) => {
        if (!prev || prev.canvas.id !== targetCanvasId) return prev
        const current = prev.messages ?? EMPTY_MESSAGES
        if (
          current.length === synced.length &&
          current.every(
            (msg, index) =>
              msg.id === synced[index]?.id &&
              msg.updatedAt === synced[index]?.updatedAt &&
              msg.status === synced[index]?.status &&
              msg.text === synced[index]?.text
          )
        ) {
          return prev
        }
        return { ...prev, messages: synced }
      })
    } catch {
      // Ignore message sync failures if run/bridge is idle.
    }
  }, [])

  useEffect(() => {
    if (!snapshot?.canvas.id) return
    void syncMessages()
  }, [snapshot?.canvas.id, runInfo?.status, syncMessages])

  useEffect(() => {
    let alive = true
    window.arc.workRunStatus().then(
      (status: CliRunInfo | null) => {
        if (!alive) return
        setRunInfo((prev) =>
          prev?.runId === status?.runId && prev?.status === status?.status && prev?.endedAt === status?.endedAt
            ? prev
            : status
        )
      },
      () => {}
    )
    return () => {
      alive = false
    }
  }, [snapshot?.canvas.id, clusterActivity])

  useEffect(() => {
    if (snapshot) setTitleDraft(snapshot.canvas.title)
  }, [snapshot?.canvas.title])

  useEffect(() => {
    if (!addMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!addMenuRef.current?.contains(event.target as globalThis.Node)) setAddMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setAddMenuOpen(false)
    }
    const onBlur = () => setAddMenuOpen(false)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [addMenuOpen])

  useEffect(() => {
    if (!agentPopoverOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!agentPopoverRef.current?.contains(event.target as globalThis.Node)) setAgentPopoverOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setAgentPopoverOpen(false)
      agentToggleRef.current?.focus()
    }
    const onBlur = () => setAgentPopoverOpen(false)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [agentPopoverOpen])

  const upsertNode = useCallback(
    async (input: WorkNodeUpsertInput): Promise<WorkNode | null> => {
      try {
        const updated = await window.arc.workUpsertNode(input)
        setSnapshot((prev) => {
          if (!prev) return prev
          const exists = prev.nodes.some((n) => n.id === updated.id)
          const nextNodes = exists ? prev.nodes.map((n) => (n.id === updated.id ? updated : n)) : [...prev.nodes, updated]
          return { ...prev, nodes: nextNodes }
        })
        return updated
      } catch (err) {
        showMutationError(err, 'Failed to save node')
        return null
      }
    },
    [showMutationError]
  )

  const handleUpdateNode = useCallback(
    async (input: WorkNodeUpsertInput): Promise<boolean> => {
      if (input.id) {
        if (pendingDeletedNodeIdsRef.current.has(input.id)) return false
        if (snapshotRef.current && !snapshotRef.current.nodes.some((n) => n.id === input.id)) return false
      }
      const updated = await upsertNode(input)
      return updated !== null
    },
    [upsertNode]
  )

  const performDelete = useCallback(
    async (nodeIds: ID[], edgeIds: ID[]) => {
      if (nodeIds.length === 0 && edgeIds.length === 0) return
      const nodeSet = new Set(nodeIds)
      const edgeSet = new Set(edgeIds)
      for (const id of nodeIds) pendingDeletedNodeIdsRef.current.add(id)
      for (const id of edgeIds) pendingDeletedEdgeIdsRef.current.add(id)
      setSnapshot((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          nodes: prev.nodes.filter((n) => !nodeSet.has(n.id)),
          edges: prev.edges.filter(
            (e) =>
              !edgeSet.has(e.id) &&
              !nodeSet.has(e.sourceNodeId) &&
              !nodeSet.has(e.targetNodeId)
          )
        }
      })
      let needsReload = false
      try {
        if (nodeIds.length > 1) {
          try {
            const batchRes = await window.arc.workDeleteNodes(nodeIds)
            if (batchRes.deletedCount < nodeIds.length) {
              needsReload = true
            }
          } catch (err) {
            needsReload = true
            showMutationError(err, 'Failed to delete nodes')
          }
        } else if (nodeIds.length === 1) {
          try {
            const ok = await window.arc.workDeleteNode(nodeIds[0])
            if (ok === false) needsReload = true
          } catch (err) {
            needsReload = true
            showMutationError(err, 'Failed to delete node')
          }
        }

        if (edgeIds.length > 0) {
          const edgeResults = await Promise.allSettled(edgeIds.map((id) => window.arc.workDeleteEdge(id)))
          let firstEdgeErr: unknown = null
          for (const res of edgeResults) {
            if (res.status === 'rejected') {
              needsReload = true
              if (!firstEdgeErr) firstEdgeErr = res.reason
            } else if (res.value === false) {
              needsReload = true
            }
          }
          if (firstEdgeErr) {
            showMutationError(firstEdgeErr, 'Failed to delete edge')
          }
        }
      } finally {
        for (const id of nodeIds) pendingDeletedNodeIdsRef.current.delete(id)
        for (const id of edgeIds) pendingDeletedEdgeIdsRef.current.delete(id)
      }
      if (needsReload) {
        const reloaded = await window.arc.workLoad().catch(() => null)
        if (reloaded) setSnapshot(filterPendingDeletes(reloaded))
      }
    },
    [filterPendingDeletes, showMutationError]
  )

  const handleDeleteNode = useCallback(
    async (nodeId: ID) => {
      await performDelete([nodeId], [])
    },
    [performDelete]
  )

  const handleSelectNodeCluster = useCallback(
    (nodeId: ID) => {
      const current = snapshotRef.current
      if (!current) return
      const clusterIds = new Set(getConnectedCluster([nodeId], current.nodes, current.edges))
      setNodes((prev) => prev.map((n) => ({ ...n, selected: clusterIds.has(n.id) })))
    },
    [setNodes]
  )

  const handleDeleteNodeCluster = useCallback(
    (nodeId: ID) => {
      const current = snapshotRef.current
      if (!current) return
      const clusterIds = getConnectedCluster([nodeId], current.nodes, current.edges)
      void performDelete(clusterIds, [])
    },
    [performDelete]
  )

  const handleOpenChatLog = useCallback(() => {
    setChatDrawerOpen(true)
  }, [])

  const nodeActions = useMemo(
    () => ({
      onUpdateNode: handleUpdateNode,
      onDeleteNode: handleDeleteNode,
      onSelectCluster: handleSelectNodeCluster,
      onDeleteCluster: handleDeleteNodeCluster,
      onOpenChatLog: handleOpenChatLog
    }),
    [handleUpdateNode, handleDeleteNode, handleSelectNodeCluster, handleDeleteNodeCluster, handleOpenChatLog]
  )

  const handleMoveEnd: OnMoveEnd = useCallback((event) => {
    if (event !== null) {
      userMovedViewportRef.current = true
    }
  }, [])

  useEffect(() => {
    if (!snapshot) return
    const currentIds = new Set(snapshot.nodes.map((n) => n.id))
    if (knownNodeIdsRef.current === null) {
      knownNodeIdsRef.current = currentIds
      return
    }
    const arrived: ID[] = []
    for (const id of currentIds) {
      if (!knownNodeIdsRef.current.has(id)) arrived.push(id)
    }
    knownNodeIdsRef.current = currentIds
    if (arrived.length === 0) return

    setEnteringIds((prev) => {
      const next = new Set(prev)
      for (const id of arrived) next.add(id)
      return next
    })
    const timer = setTimeout(() => {
      enterTimersRef.current.delete(timer)
      setEnteringIds((prev) => {
        const next = new Set(prev)
        for (const id of arrived) next.delete(id)
        return next
      })
    }, ENTER_ANIM_MS)
    enterTimersRef.current.add(timer)
  }, [snapshot])

  const effectiveClusterActivity: ClusterActivitySnapshot | undefined = clusterActivity ?? appState?.clusterActivity

  const canvasId = snapshot?.canvas.id
  const canvasNodes = snapshot?.nodes
  const nodeCount = canvasNodes?.length ?? 0
  nodeCountRef.current = nodeCount
  const hasSnapshot = Boolean(snapshot)
  const instances = effectiveClusterActivity?.instances
  const workInstances = effectiveClusterActivity?.workInstances

  useEffect(() => {
    const root = rootRef.current
    const topBar = topBarRef.current
    if (!root || !topBar || typeof ResizeObserver === 'undefined') return
    const updateTopBarHeight = () => {
      const height = Math.ceil(topBar.getBoundingClientRect().height)
      if (height > 0) root.style.setProperty('--work-top-bar-height', `${height}px`)
    }
    updateTopBarHeight()
    const observer = new ResizeObserver(updateTopBarHeight)
    observer.observe(topBar)
    return () => observer.disconnect()
  }, [hasSnapshot])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || typeof ResizeObserver === 'undefined') return
    lastStageWidthRef.current = stage.getBoundingClientRect().width
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width
      if (typeof nextWidth !== 'number' || nextWidth <= 0) return
      const prevWidth = lastStageWidthRef.current
      if (prevWidth === null) {
        lastStageWidthRef.current = nextWidth
        return
      }
      if (Math.abs(nextWidth - prevWidth) < RESIZE_FIT_WIDTH_DELTA) return
      clearTimeout(resizeFitTimerRef.current)
      resizeFitTimerRef.current = setTimeout(() => {
        const currentWidth = stageRef.current?.getBoundingClientRect().width ?? nextWidth
        if (currentWidth <= 0) return
        const baseline = lastStageWidthRef.current
        if (baseline !== null && Math.abs(currentWidth - baseline) < RESIZE_FIT_WIDTH_DELTA) return
        lastStageWidthRef.current = currentWidth
        if (nodeCountRef.current > 0 && !userMovedViewportRef.current) {
          void fitView({ ...FIT_VIEW_OPTIONS, duration: 220 })
        }
      }, RESIZE_FIT_DEBOUNCE_MS)
    })
    observer.observe(stage)
    return () => {
      observer.disconnect()
      clearTimeout(resizeFitTimerRef.current)
    }
  }, [fitView, hasSnapshot])

  const summaryAgyInstances = useMemo(() => {
    const raw = workInstances
      ? [...workInstances, ...(instances ?? []).filter((inst) => !isActiveAgent(inst))]
      : instances ?? []
    const filtered = raw.filter((inst) => {
      if (inst.source === 'cli-runner' && inst.canvasId && canvasId && inst.canvasId !== canvasId) {
        return false
      }
      return nodeCount > 0 || isActiveAgent(inst)
    })
    const sorted = filtered.sort((a, b) => {
      const cliDiff = (a.source === 'cli-runner' ? 0 : 1) - (b.source === 'cli-runner' ? 0 : 1)
      if (cliDiff !== 0) return cliDiff
      const rankDiff = AGY_STATUS_RANK[a.status] - AGY_STATUS_RANK[b.status]
      if (rankDiff !== 0) return rankDiff
      const timeDiff = b.updatedAt - a.updatedAt
      if (timeDiff !== 0) return timeDiff
      return a.alias.localeCompare(b.alias, undefined, { numeric: true })
    })
    const byAlias = new Map<string, AgyInstanceActivity>()
    for (const inst of sorted) {
      const key = inst.alias.toLowerCase()
      if (!byAlias.has(key)) byAlias.set(key, inst)
    }
    return [...byAlias.values()]
  }, [instances, workInstances, canvasId, nodeCount])

  useLayoutEffect(() => {
    if (!agentPopoverOpen) return
    const popover = agentPopoverMenuRef.current
    if (!popover) return
    const fitPopover = () => {
      popover.style.setProperty('--work-agent-popover-shift-x', '0px')
      const { left, right } = popover.getBoundingClientRect()
      const margin = 12
      const rightLimit = window.innerWidth - margin
      let shiftX = 0
      if (left < margin) {
        shiftX = margin - left
      } else if (right > rightLimit) {
        shiftX = rightLimit - right
      }
      popover.style.setProperty('--work-agent-popover-shift-x', `${Math.round(shiftX)}px`)
    }
    fitPopover()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fitPopover) : null
    observer?.observe(popover)
    if (agentPopoverRef.current) observer?.observe(agentPopoverRef.current)
    window.addEventListener('resize', fitPopover)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', fitPopover)
    }
  }, [agentPopoverOpen, summaryAgyInstances.length])

  const { activeInstancesByNodeId, targetByInstance } = useMemo(() => {
    const activeInstancesByNodeId = new Map<ID, AgyInstanceActivity[]>()
    const targetByInstance = new Map<AgyInstanceActivity, ID>()
    if (!canvasNodes?.length || !canvasId) return { activeInstancesByNodeId, targetByInstance }

    const nodeIds = new Set(canvasNodes.map((node) => node.id))
    const fallbackObjectiveId =
      canvasNodes.find((node) => node.data.kind === 'objective' && node.data.status === 'running')?.id ??
      canvasNodes.find((node) => node.data.kind === 'objective')?.id

    for (const inst of summaryAgyInstances) {
      const active = isActiveAgent(inst)
      const canFallback =
        active &&
        (inst.source === 'cli-runner' ? inst.canvasId === canvasId : !inst.canvasId || inst.canvasId === canvasId)
      const targetId =
        inst.nodeId && nodeIds.has(inst.nodeId)
          ? inst.nodeId
          : findMatchingCanvasNodeId(inst, canvasNodes, canvasId) ?? (canFallback ? fallbackObjectiveId : undefined)
      if (!targetId) continue
      targetByInstance.set(inst, targetId)
      if (!active) continue

      const instances = activeInstancesByNodeId.get(targetId)
      if (instances) instances.push(inst)
      else activeInstancesByNodeId.set(targetId, [inst])
    }
    return { activeInstancesByNodeId, targetByInstance }
  }, [canvasNodes, canvasId, summaryAgyInstances])

  const messages = snapshot?.messages ?? EMPTY_MESSAGES
  const messageCount = messages.length

  const connectedNodeIds = useMemo(() => {
    const set = new Set<ID>()
    for (const edge of snapshot?.edges ?? []) {
      set.add(edge.sourceNodeId)
      set.add(edge.targetNodeId)
    }
    return set
  }, [snapshot?.edges])

  const latestReplyByNodeId = useMemo(() => {
    const byNode = new Map<ID, WorkCanvasMessage>()
    if (!canvasNodes?.length || messages.length === 0) return byNode
    const objectiveNodes = canvasNodes.filter((n) => n.data.kind === 'objective')
    const fallbackObjectiveId =
      objectiveNodes.find((n) => n.data.kind === 'objective' && n.data.status === 'running')?.id ??
      objectiveNodes.at(-1)?.id
    let latestCanvasReply: WorkCanvasMessage | undefined
    for (const msg of messages) {
      if (msg.role !== 'assistant' || msg.text.trim().length === 0) continue
      latestCanvasReply = msg
      if (msg.nodeId) {
        byNode.set(msg.nodeId, msg)
      }
    }
    if (fallbackObjectiveId && !byNode.has(fallbackObjectiveId) && latestCanvasReply) {
      if (!latestCanvasReply.nodeId || objectiveNodes.length === 1) {
        byNode.set(fallbackObjectiveId, latestCanvasReply)
      }
    }
    return byNode
  }, [canvasNodes, messages])

  const clusterContextValue = useMemo(
    () => ({
      connectedNodeIds,
      onSelectCluster: nodeActions.onSelectCluster,
      onDeleteCluster: nodeActions.onDeleteCluster
    }),
    [connectedNodeIds, nodeActions.onSelectCluster, nodeActions.onDeleteCluster]
  )

  const handleFocusNode = useCallback(
    (nodeId: ID) => {
      setNodes((prev) => prev.map((n) => ({ ...n, selected: n.id === nodeId })))
      void fitView({ nodes: [{ id: nodeId }], padding: 0.3, duration: 260, maxZoom: 1.1 })
    },
    [fitView, setNodes]
  )

  useEffect(() => {
    if (!snapshot) return
    if (prevNodeCountRef.current === 0 && snapshot.nodes.length > 0) {
      userMovedViewportRef.current = false
      pendingFitRef.current = { ...FIT_VIEW_OPTIONS, duration: 240 }
    } else if (snapshot.nodes.length === 0) {
      userMovedViewportRef.current = false
    }
    prevNodeCountRef.current = snapshot.nodes.length

    setNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]))
      let changed = prev.length !== snapshot.nodes.length
      const nextNodes = snapshot.nodes.map((workNode, index) => {
        const prevNode = prevMap.get(workNode.id)
        const position =
          draggingNodeIdsRef.current.has(workNode.id) && prevNode
            ? prevNode.position
            : { x: workNode.position.x, y: workNode.position.y }
        const heightBudget = `${estimateWorkNodeSize(workNode).height}px`
        const isEntering = enteringIds.has(workNode.id)
        const nextActiveInstances = activeInstancesByNodeId.get(workNode.id) ?? EMPTY_INSTANCES
        const instancesUnchanged = sameActiveInstances(prevNode?.data.activeInstances, nextActiveInstances)
        const prevStyleBudget = (prevNode?.style as Record<string, string> | undefined)?.['--work-node-height-budget']
        const hasConnectedEdges = connectedNodeIds.has(workNode.id)
        const latestReply = workNode.kind === 'objective' ? latestReplyByNodeId.get(workNode.id) : undefined
        const nodeMessageCount = workNode.kind === 'objective' ? messageCount : undefined

        if (
          prevNode &&
          prevNode.type === workNode.kind &&
          prevNode.position.x === position.x &&
          prevNode.position.y === position.y &&
          prevStyleBudget === heightBudget &&
          prevNode.data.workNode === workNode &&
          prevNode.data.isEntering === isEntering &&
          prevNode.data.hasConnectedEdges === hasConnectedEdges &&
          prevNode.data.latestReply === latestReply &&
          prevNode.data.messageCount === nodeMessageCount &&
          instancesUnchanged &&
          prevNode.data.onUpdateNode === nodeActions.onUpdateNode &&
          prevNode.data.onDeleteNode === nodeActions.onDeleteNode &&
          prevNode.data.onSelectCluster === nodeActions.onSelectCluster &&
          prevNode.data.onDeleteCluster === nodeActions.onDeleteCluster &&
          prevNode.data.onOpenChatLog === nodeActions.onOpenChatLog
        ) {
          if (prev[index] !== prevNode) changed = true
          return prevNode
        }

        changed = true
        return {
          id: workNode.id,
          type: workNode.kind,
          position,
          style: prevStyleBudget === heightBudget && prevNode?.style
            ? prevNode.style
            : ({ '--work-node-height-budget': heightBudget } as CSSProperties),
          selected: prevNode?.selected,
          ...(prevNode?.measured ? { measured: prevNode.measured } : {}),
          ...(prevNode?.dragging !== undefined ? { dragging: prevNode.dragging } : {}),
          data: {
            workNode,
            isEntering,
            activeInstances: instancesUnchanged
              ? (prevNode?.data.activeInstances ?? EMPTY_INSTANCES)
              : nextActiveInstances,
            hasConnectedEdges,
            latestReply,
            messageCount: nodeMessageCount,
            onUpdateNode: nodeActions.onUpdateNode,
            onDeleteNode: nodeActions.onDeleteNode,
            onSelectCluster: nodeActions.onSelectCluster,
            onDeleteCluster: nodeActions.onDeleteCluster,
            onOpenChatLog: nodeActions.onOpenChatLog
          }
        }
      })
      return changed ? nextNodes : prev
    })

    if (snapshot.nodes.length === 0) {
      pendingFitRef.current = null
    } else if (pendingFitRef.current) {
      setFitTick((t) => t + 1)
    }
  }, [snapshot, enteringIds, activeInstancesByNodeId, connectedNodeIds, latestReplyByNodeId, messageCount, nodeActions, setNodes])

  const handleDeleteEdge = useCallback(
    (edgeId: ID) => {
      void performDelete([], [edgeId])
    },
    [performDelete]
  )

  const handleUpdateEdgeLabel = useCallback(
    async (edgeId: ID, nextLabel: string): Promise<boolean> => {
      const existing = snapshotRef.current?.edges.find((e) => e.id === edgeId)
      const previousLabel = existing?.label ?? ''
      setSnapshot((prev) =>
        prev ? { ...prev, edges: prev.edges.map((e) => (e.id === edgeId ? { ...e, label: nextLabel } : e)) } : prev
      )
      try {
        const updated = await window.arc.workUpdateEdge(edgeId, nextLabel)
        if (!updated) {
          const reloaded = await window.arc.workLoad().catch(() => null)
          if (reloaded) setSnapshot(filterPendingDeletes(reloaded))
          showMutationError(null, 'Link no longer exists')
          return false
        }
        setSnapshot((prev) =>
          prev ? { ...prev, edges: prev.edges.map((e) => (e.id === edgeId ? updated : e)) } : prev
        )
        return true
      } catch (err) {
        if (existing) {
          setSnapshot((prev) =>
            prev
              ? { ...prev, edges: prev.edges.map((e) => (e.id === edgeId ? { ...e, label: previousLabel } : e)) }
              : prev
          )
        }
        showMutationError(err, 'Failed to update link label')
        return false
      }
    },
    [filterPendingDeletes, showMutationError]
  )

  useEffect(() => {
    if (!snapshot) return
    const runningObjectiveIds = new Set(
      snapshot.nodes.filter((n) => n.data.kind === 'objective' && n.data.status === 'running').map((n) => n.id)
    )
    const parallelGroups = new Map<string, WorkEdge[]>()
    for (const edge of snapshot.edges) {
      const key = pairGroupKey(edge.sourceNodeId, edge.targetNodeId)
      const group = parallelGroups.get(key)
      if (group) group.push(edge)
      else parallelGroups.set(key, [edge])
    }
    setEdges((prev) => {
      const prevMap = new Map(prev.map((e) => [e.id, e]))
      let changed = prev.length !== snapshot.edges.length
      const nextEdges = snapshot.edges.map((edge, index) => {
        const prevEdge = prevMap.get(edge.id)
        const animated = runningObjectiveIds.has(edge.sourceNodeId) || runningObjectiveIds.has(edge.targetNodeId)
        const label = edge.label || undefined
        const group = parallelGroups.get(pairGroupKey(edge.sourceNodeId, edge.targetNodeId))
        const parallelCount = group ? group.length : 1
        const parallelIndex = group ? group.indexOf(edge) : 0
        const directionSign: 1 | -1 = edge.sourceNodeId <= edge.targetNodeId ? 1 : -1
        if (
          prevEdge &&
          prevEdge.type === 'work' &&
          prevEdge.source === edge.sourceNodeId &&
          prevEdge.target === edge.targetNodeId &&
          prevEdge.label === label &&
          prevEdge.animated === animated &&
          prevEdge.data?.onDeleteEdge === handleDeleteEdge &&
          prevEdge.data?.onUpdateEdgeLabel === handleUpdateEdgeLabel &&
          prevEdge.data?.parallelIndex === parallelIndex &&
          prevEdge.data?.parallelCount === parallelCount &&
          prevEdge.data?.directionSign === directionSign
        ) {
          if (prev[index] !== prevEdge) changed = true
          return prevEdge
        }
        changed = true
        return {
          ...toFlowEdge(
            edge,
            runningObjectiveIds,
            handleDeleteEdge,
            handleUpdateEdgeLabel,
            parallelIndex,
            parallelCount,
            directionSign
          ),
          selected: prevEdge?.selected
        }
      })
      return changed ? nextEdges : prev
    })
  }, [snapshot, setEdges, handleDeleteEdge, handleUpdateEdgeLabel])

  useEffect(() => {
    if (!nodesInitialized || !pendingFitRef.current) return
    const raf = requestAnimationFrame(() => {
      const opts = pendingFitRef.current
      if (!opts) return
      pendingFitRef.current = null
      void fitView(opts)
    })
    return () => cancelAnimationFrame(raf)
  }, [nodesInitialized, fitTick, fitView])

  const commitTitle = useCallback(() => {
    const current = snapshotRef.current
    if (!current) return
    const trimmed = titleDraftRef.current.trim()
    if (!trimmed) {
      setTitleDraft(current.canvas.title)
      return
    }
    if (trimmed !== current.canvas.title) {
      snapshotRef.current = { ...current, canvas: { ...current.canvas, title: trimmed } }
      dispatch({ type: 'workRename', id: current.canvas.id, title: trimmed })
      setSnapshot((prev) => (prev ? { ...prev, canvas: { ...prev.canvas, title: trimmed } } : prev))
    }
  }, [])

  useEffect(() => {
    const onFlush = () => commitTitle()
    window.addEventListener('blur', onFlush)
    window.addEventListener('pagehide', onFlush)
    return () => {
      window.removeEventListener('blur', onFlush)
      window.removeEventListener('pagehide', onFlush)
    }
  }, [commitTitle])

  const handleClearSelection = useCallback(() => {
    setNodes((prev) => (prev.some((n) => n.selected) ? prev.map((n) => (n.selected ? { ...n, selected: false } : n)) : prev))
    setEdges((prev) => (prev.some((e) => e.selected) ? prev.map((e) => (e.selected ? { ...e, selected: false } : e)) : prev))
  }, [setEdges, setNodes])

  useEffect(() => {
    if (!regionDrag) return
    const onBlur = () => setRegionDrag(null)
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [regionDrag])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          !!target.closest('.work-chat-drawer, .work-composer, .work-modal-backdrop, [role="dialog"], .work-agent-popover'))
      ) {
        return
      }

      if (event.key === 'Escape') {
        if (addMenuOpen || agentPopoverOpen || chatDrawerOpen || document.querySelector('.work-agent-popover')) return
        setRegionDrag(null)
        setCanvasTool((curr) => (curr === 'region' || curr === 'select' ? 'pan' : curr))
        setConfirmClear(false)
        clearTimeout(confirmClearTimerRef.current)
        handleClearSelection()
        return
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        const lower = event.key.toLowerCase()
        if (lower === 'v') {
          event.preventDefault()
          setRegionDrag(null)
          setCanvasTool((curr) => (curr === 'select' ? 'pan' : 'select'))
          return
        }
        if (lower === 'h') {
          event.preventDefault()
          setRegionDrag(null)
          setCanvasTool('pan')
          return
        }
        if (lower === 'z') {
          event.preventDefault()
          setRegionDrag(null)
          setCanvasTool((curr) => (curr === 'region' ? 'pan' : 'region'))
          return
        }
      }

      if (event.altKey || !(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() === 'a') {
        event.preventDefault()
        setNodes((prev) => prev.map((n) => (n.selected ? n : { ...n, selected: true })))
        return
      }
      const isZoomIn =
        event.key === '=' ||
        event.key === '+' ||
        event.code === 'NumpadAdd' ||
        (event.code === 'Equal' && (!event.shiftKey || event.metaKey))
      const isZoomOut =
        !event.shiftKey && (event.key === '-' || event.code === 'Minus' || event.code === 'NumpadSubtract')
      const isZoomReset =
        !event.shiftKey && (event.key === '0' || event.code === 'Digit0' || event.code === 'Numpad0')
      if (isZoomIn) {
        event.preventDefault()
        void zoomIn({ duration: 180 })
      } else if (isZoomOut) {
        event.preventDefault()
        void zoomOut({ duration: 180 })
      } else if (isZoomReset) {
        event.preventDefault()
        userMovedViewportRef.current = false
        void fitView(FIT_VIEW_OPTIONS)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [addMenuOpen, agentPopoverOpen, chatDrawerOpen, fitView, handleClearSelection, setNodes, zoomIn, zoomOut])

  const handleAddNode = async (kind: WorkNodeKind) => {
    setAddMenuOpen(false)
    if (!snapshot) return
    const wasNonEmpty = snapshot.nodes.length > 0
    const sample = buildSampleNode(kind)
    const flowCenter = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    const size = estimateWorkNodeSize({ ...sample, position: flowCenter })
    const preferredPosition = findNonOverlappingPosition(snapshot.nodes, kind, sample.data, {
      x: Math.round(flowCenter.x - size.width / 2),
      y: Math.round(flowCenter.y - size.height / 2)
    })
    const created = await upsertNode({ ...sample, preferredPosition })
    if (!created || !wasNonEmpty) return
    const stageRect = stageRef.current?.getBoundingClientRect()
    if (!stageRect || stageRect.width <= 0 || stageRect.height <= 0) return
    const topInset = stageRect.height > 220 ? 72 : 16
    const bottomInset = stageRect.height > 260 ? 110 : 16
    const sideInset = stageRect.width > 120 ? 24 : 8
    const viewTopLeft = screenToFlowPosition({ x: stageRect.left + sideInset, y: stageRect.top + topInset })
    const viewBottomRight = screenToFlowPosition({ x: stageRect.right - sideInset, y: stageRect.bottom - bottomInset })
    const placedSize = estimateWorkNodeSize(created)
    const nodeLeft = created.position.x
    const nodeTop = created.position.y
    const nodeRight = nodeLeft + placedSize.width
    const nodeBottom = nodeTop + placedSize.height
    const outside =
      nodeLeft < viewTopLeft.x ||
      nodeRight > viewBottomRight.x ||
      nodeTop < viewTopLeft.y ||
      nodeBottom > viewBottomRight.y
    if (outside) {
      void setCenter(nodeLeft + placedSize.width / 2, nodeTop + placedSize.height / 2, {
        zoom: getViewport().zoom,
        duration: 220
      })
    }
  }

  const handleAutoLayout = async () => {
    if (!snapshot || snapshot.nodes.length === 0 || layoutBusy) return
    setLayoutBusy(true)
    setIsLayouting(true)
    clearTimeout(layoutTimerRef.current)
    try {
      const next = await window.arc.workAutoLayout()
      if (next) {
        userMovedViewportRef.current = false
        pendingFitRef.current = { ...FIT_VIEW_OPTIONS, duration: 240 }
        setSnapshot(filterPendingDeletes(next))
      }
    } catch (err) {
      showMutationError(err, 'Failed to auto-layout canvas')
    } finally {
      setLayoutBusy(false)
      layoutTimerRef.current = setTimeout(() => setIsLayouting(false), ENTER_ANIM_MS)
    }
  }

  const handleApplyStarterTemplate = useCallback(
    async (template: StarterTemplateSpec) => {
      if (!snapshot || templateBusy || runInfo?.status === 'running' || appState?.incognito) return
      setTemplateBusy(template.id)
      userMovedViewportRef.current = false
      try {
        const createdNodes: WorkNode[] = []
        for (const nodeInput of template.nodes) {
          const created = await window.arc.workUpsertNode(nodeInput)
          createdNodes.push(created)
        }
        for (const edgeSpec of template.edges) {
          const source = createdNodes[edgeSpec.sourceIndex]
          const target = createdNodes[edgeSpec.targetIndex]
          if (!source || !target) continue
          await window.arc.workConnectNodes({
            sourceNodeId: source.id,
            targetNodeId: target.id,
            label: edgeSpec.label
          })
        }
        const laidOut = await window.arc.workAutoLayout()
        if (laidOut) {
          pendingFitRef.current = { ...FIT_VIEW_OPTIONS, duration: 240 }
          setSnapshot(laidOut)
        }
      } catch (err) {
        showMutationError(err, `Failed to create ${template.label} starter`)
      } finally {
        setTemplateBusy(null)
      }
    },
    [appState?.incognito, runInfo?.status, showMutationError, snapshot, templateBusy]
  )

  const handleExportMarkdown = async () => {
    try {
      const ok = await window.arc.workExport('markdown')
      if (ok) {
        setExportedMd(true)
        setTimeout(() => setExportedMd(false), 1600)
      }
    } catch (err) {
      showMutationError(err, 'Failed to export markdown')
    }
  }

  const handleToggleSplit = async () => {
    try {
      const active = await window.arc.workToggleSplit()
      setSplitActive(active)
    } catch {
      // Ignore if window has no active split partner.
    }
  }

  const handleToggleExpand = async () => {
    try {
      const next = await window.arc.workToggleExpand()
      setExpanded(next)
    } catch (err) {
      showMutationError(err, 'Failed to toggle expand')
    }
  }

  const handleClearCanvas = async () => {
    if (nodeCount === 0 || clearBusy) return
    if (!confirmClear) {
      setConfirmClear(true)
      clearTimeout(confirmClearTimerRef.current)
      confirmClearTimerRef.current = setTimeout(() => setConfirmClear(false), 3500)
      return
    }
    clearTimeout(confirmClearTimerRef.current)
    setConfirmClear(false)
    setClearBusy(true)
    const allNodeIds = snapshotRef.current?.nodes.map((n) => n.id) ?? []
    for (const id of allNodeIds) pendingDeletedNodeIdsRef.current.add(id)
    setSnapshot((prev) => (prev ? { ...prev, nodes: [], edges: [] } : prev))
    try {
      await window.arc.workClearCanvas()
    } catch (err) {
      showMutationError(err, 'Failed to clear canvas')
      const reloaded = await window.arc.workLoad().catch(() => null)
      if (reloaded) setSnapshot(filterPendingDeletes(reloaded))
    } finally {
      for (const id of allNodeIds) pendingDeletedNodeIdsRef.current.delete(id)
      setClearBusy(false)
    }
  }

  const handleNodeDragStart: OnNodeDrag<WorkFlowNode> = useCallback((_event, node, draggedNodes) => {
    const moving = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node]
    draggingNodeIdsRef.current = new Set(moving.map((n) => n.id))
  }, [])

  const handleNodeDragStop: OnNodeDrag<WorkFlowNode> = useCallback(
    (_event, node, draggedNodes) => {
      const moving = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node]
      draggingNodeIdsRef.current.clear()
      const movedById = new Map(moving.map((n) => [n.id, n.position]))
      setSnapshot((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          nodes: prev.nodes.map((n) => {
            const pos = movedById.get(n.id)
            return pos ? { ...n, position: { ...n.position, ...pos } } : n
          })
        }
      })
      void Promise.all(moving.map((n) => window.arc.workMoveNode(n.id, n.position))).catch(async (err) => {
        showMutationError(err, 'Failed to move node')
        const reloaded = await window.arc.workLoad().catch(() => null)
        if (reloaded) setSnapshot(filterPendingDeletes(reloaded))
      })
    },
    [filterPendingDeletes, showMutationError]
  )

  const handleConnect = useCallback(
    async (connection: Connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) return
      try {
        const edge = await window.arc.workConnectNodes({
          sourceNodeId: connection.source,
          targetNodeId: connection.target
        })
        setSnapshot((prev) => {
          if (!prev) return prev
          if (prev.edges.some((e) => e.id === edge.id)) return prev
          return { ...prev, edges: [...prev.edges, edge] }
        })
      } catch (err) {
        showMutationError(err, 'Failed to connect nodes')
      }
    },
    [showMutationError]
  )

  const onFlowConnect = useCallback(
    (conn: Connection) => {
      void handleConnect(conn)
    },
    [handleConnect]
  )

  const handleRunStarted = useCallback((run: CliRunInfo) => {
    setRunInfo(run)
  }, [])

  const handleRunStopped = useCallback(() => {
    void window.arc.workRunStatus().then(setRunInfo).catch(() => {})
  }, [])

  const handleDelete = useCallback(
    ({ nodes: deletedNodes, edges: deletedEdges }: { nodes: WorkFlowNode[]; edges: Edge[] }) => {
      const deletedNodeIds = deletedNodes.map((n) => n.id)
      const deletedNodeSet = new Set(deletedNodeIds)
      const standaloneEdgeIds = deletedEdges
        .filter((e) => !deletedNodeSet.has(e.source) && !deletedNodeSet.has(e.target))
        .map((e) => e.id)
      void performDelete(deletedNodeIds, standaloneEdgeIds)
    },
    [performDelete]
  )

  const selectedNodes = useMemo(() => nodes.filter((n) => n.selected), [nodes])
  const selectedEdges = useMemo(() => edges.filter((e) => e.selected), [edges])
  const selectedNodeIds = useMemo(() => selectedNodes.map((n) => n.id), [selectedNodes])
  const selectedEdgeIds = useMemo(() => selectedEdges.map((e) => e.id), [selectedEdges])
  const standaloneSelectedEdgeIds = useMemo(() => {
    const selectedSet = new Set(selectedNodeIds)
    return selectedEdges.filter((e) => !selectedSet.has(e.source) && !selectedSet.has(e.target)).map((e) => e.id)
  }, [selectedEdges, selectedNodeIds])

  const handleSelectBranch = useCallback(() => {
    const current = snapshotRef.current
    if (!current || selectedNodeIds.length === 0) return
    const branchIds = new Set(getDownstreamCluster(selectedNodeIds, current.nodes, current.edges))
    setNodes((prev) => prev.map((n) => ({ ...n, selected: branchIds.has(n.id) })))
  }, [selectedNodeIds, setNodes])

  const handleSelectCluster = useCallback(() => {
    const current = snapshotRef.current
    if (!current || selectedNodeIds.length === 0) return
    const clusterIds = new Set(getConnectedCluster(selectedNodeIds, current.nodes, current.edges))
    setNodes((prev) => prev.map((n) => ({ ...n, selected: clusterIds.has(n.id) })))
  }, [selectedNodeIds, setNodes])

  const handleZoomSelection = useCallback(() => {
    if (selectedNodeIds.length === 0) return
    userMovedViewportRef.current = true
    void fitView({
      nodes: selectedNodeIds.map((id) => ({ id })),
      padding: 0.22,
      duration: 240,
      maxZoom: 1.4
    })
  }, [fitView, selectedNodeIds])

  const handleRegionPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    setRegionDrag({
      startX: x,
      startY: y,
      currX: x,
      currY: y,
      startClientX: event.clientX,
      startClientY: event.clientY
    })
  }, [])

  const handleRegionPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    setRegionDrag((prev) => {
      if (!prev) return prev
      const rect = stageRef.current?.getBoundingClientRect()
      if (!rect) return prev
      return {
        ...prev,
        currX: event.clientX - rect.left,
        currY: event.clientY - rect.top
      }
    })
  }, [])

  const handleRegionPointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!regionDrag) return
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
      const rect = stageRef.current?.getBoundingClientRect()
      const endX = rect ? event.clientX - rect.left : regionDrag.currX
      const endY = rect ? event.clientY - rect.top : regionDrag.currY
      const width = Math.abs(endX - regionDrag.startX)
      const height = Math.abs(endY - regionDrag.startY)
      const startClientX = regionDrag.startClientX
      const startClientY = regionDrag.startClientY
      setRegionDrag(null)
      if (width >= 16 && height >= 16) {
        const p1 = screenToFlowPosition({ x: startClientX, y: startClientY })
        const p2 = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        const bounds = {
          x: Math.min(p1.x, p2.x),
          y: Math.min(p1.y, p2.y),
          width: Math.abs(p2.x - p1.x),
          height: Math.abs(p2.y - p1.y)
        }
        if (bounds.width > 0 && bounds.height > 0) {
          userMovedViewportRef.current = true
          void fitBounds(bounds, { padding: 0.08, duration: 260 })
        }
        setCanvasTool('pan')
      }
    },
    [fitBounds, regionDrag, screenToFlowPosition]
  )

  if (loadFailed) {
    return <div className="work-status-screen">This work canvas could not be loaded.</div>
  }
  if (!snapshot) {
    return <div className="work-status-screen">Loading work canvas...</div>
  }

  const edgeCount = snapshot.edges.length
  const agentPort = appState?.settings.agentPort ?? 47821
  const miniMapVisible = showMiniMap && !isCompactViewport
  const activeCount = summaryAgyInstances.filter(isActiveAgent).length
  const isRunActive = runInfo?.status === 'running'
  const isIncognito = Boolean(appState?.incognito)
  const showStarterTemplates = nodeCount === 0 && !isRunActive && !isIncognito
  const selectionDeleteCount = selectedNodeIds.length + standaloneSelectedEdgeIds.length
  const hasSelection = selectedNodeIds.length > 0 || selectedEdgeIds.length > 0

  return (
    <div
      ref={rootRef}
      className={cx(
        'work-canvas-root',
        isLayouting && 'is-layouting',
        chatDrawerOpen && 'chat-drawer-open',
        miniMapVisible && 'has-minimap'
      )}
    >
      <div ref={topBarRef} className={cx('work-top-bar', appState?.agentBarVisible && 'has-agent-bar')}>
        <div className="work-toolbar">
          <input
            className="work-title-input"
            value={titleDraft}
            maxLength={WORK_MAX_TITLE_CHARS}
            aria-label="Canvas title"
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter') {
                event.currentTarget.blur()
              } else if (event.key === 'Escape') {
                titleDraftRef.current = snapshot.canvas.title
                setTitleDraft(snapshot.canvas.title)
                event.currentTarget.blur()
              }
            }}
          />

          <span className="work-toolbar-sep" />

          <div className="work-add-menu-wrap" ref={addMenuRef}>
            <button
              type="button"
              className="work-toolbar-btn is-accent"
              onClick={() => setAddMenuOpen((open) => !open)}
            >
              <Icon name="plus" size={14} />
              <span>Add Node</span>
            </button>
            {addMenuOpen ? (
              <div className="work-add-dropdown">
                {NODE_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.kind}
                    type="button"
                    className="work-add-option"
                    onClick={() => void handleAddNode(tpl.kind)}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className={cx('work-toolbar-btn', canvasTool === 'select' && 'is-active')}
            data-testid="work-tool-select"
            aria-pressed={canvasTool === 'select'}
            title="Box Select (V)"
            onClick={() => {
              setRegionDrag(null)
              setCanvasTool((curr) => (curr === 'select' ? 'pan' : 'select'))
            }}
          >
            <Icon name="pointer" size={14} />
            <span>Select</span>
          </button>

          <button
            type="button"
            className={cx('work-toolbar-btn', canvasTool === 'region' && 'is-active')}
            data-testid="work-tool-region"
            aria-pressed={canvasTool === 'region'}
            title="Zoom to Region (Z)"
            onClick={() => {
              setRegionDrag(null)
              setCanvasTool((curr) => (curr === 'region' ? 'pan' : 'region'))
            }}
          >
            <Icon name="capture" size={14} />
            <span>Region</span>
          </button>

          <span className="work-toolbar-sep" />

          <button
            type="button"
            className="work-toolbar-btn"
            disabled={nodeCount === 0 || layoutBusy}
            onClick={() => void handleAutoLayout()}
          >
            <span>{layoutBusy ? 'Laying out...' : 'Auto Layout'}</span>
          </button>

          <button
            type="button"
            className="work-toolbar-btn"
            disabled={nodeCount === 0}
            onClick={() => void handleExportMarkdown()}
          >
            <span>{exportedMd ? 'Exported' : 'Export MD'}</span>
          </button>

          <button
            type="button"
            className={cx('work-toolbar-btn', splitActive && 'is-active')}
            data-testid="work-split-toggle"
            onClick={() => void handleToggleSplit()}
            title="Toggle Split View"
          >
            <Icon name="split" size={14} />
            <span>Split</span>
          </button>

          <button
            type="button"
            className={cx('work-toolbar-btn', expanded && 'is-active')}
            data-testid="work-expand-toggle"
            aria-pressed={expanded}
            onClick={() => void handleToggleExpand()}
            title="Toggle Expand Window"
          >
            <Icon name="expand" size={14} />
            <span>{expanded ? 'Expanded' : 'Expand'}</span>
          </button>

          <button
            type="button"
            className={cx('work-toolbar-btn', chatDrawerOpen && 'is-active')}
            data-testid="work-chat-toggle"
            aria-pressed={chatDrawerOpen}
            onClick={() => setChatDrawerOpen((open) => !open)}
            title="Toggle Thread Log"
          >
            {isRunActive ? <span className="work-agy-dot is-working" aria-hidden="true" /> : <Icon name="boardChat" size={14} />}
            <span>{messageCount > 0 ? `Log (${messageCount})` : 'Log'}</span>
          </button>

          <button
            type="button"
            className={cx('work-toolbar-btn', confirmClear && 'is-danger')}
            data-testid="work-clear-canvas"
            disabled={nodeCount === 0 || clearBusy}
            onClick={() => void handleClearCanvas()}
            title="Clear all nodes from this canvas"
          >
            <span>{clearBusy ? 'Clearing...' : confirmClear ? 'Confirm Clear' : 'Clear'}</span>
          </button>

          <div className="work-toolbar-agent-wrap" ref={agentPopoverRef}>
            <button
              type="button"
              ref={agentToggleRef}
              className={cx('work-toolbar-btn', 'work-toolbar-agent-pill', agentPopoverOpen && 'is-active')}
              data-testid="work-cluster-activity"
              aria-expanded={agentPopoverOpen}
              aria-controls={agentPopoverOpen ? 'work-toolbar-agent-popover' : undefined}
              title="Canvas agents"
              onClick={() => setAgentPopoverOpen((open) => !open)}
            >
              {summaryAgyInstances.slice(0, 3).map((inst) => (
                <AgentMiniChip key={workAgentKey(inst)} compact alias={inst.alias} hint={inst.workerName} status={inst.status} />
              ))}
              <span>{activeCount > 0 ? `${activeCount} Live` : 'Agents'}</span>
            </button>
            {agentPopoverOpen ? (
              <div
                ref={agentPopoverMenuRef}
                id="work-toolbar-agent-popover"
                className="work-toolbar-agent-popover"
                data-testid="work-toolbar-agent-popover"
              >
                {summaryAgyInstances.length === 0 ? (
                  <div className="work-toolbar-agent-empty">No active agents on this canvas</div>
                ) : (
                  summaryAgyInstances.map((inst) => {
                    const targetId = targetByInstance.get(inst)
                    const title = inst.taskTitle || inst.runTitle
                    return (
                      <div className="work-toolbar-agent-row" key={workAgentKey(inst)}>
                        <div className="work-toolbar-agent-row-header">
                          <AgentMiniChip alias={inst.alias} hint={inst.workerName} status={inst.status} />
                          <span className="work-toolbar-agent-worker" title={inst.workerName}>{inst.workerName}</span>
                          <span className={cx('work-status-pill', `work-agy-state-${inst.status}`)}>{inst.status}</span>
                          {targetId ? (
                            <button
                              type="button"
                              className="work-toolbar-agent-focus work-btn work-btn-compact"
                              onClick={() => {
                                setAgentPopoverOpen(false)
                                agentToggleRef.current?.focus()
                                handleFocusNode(targetId)
                              }}
                            >
                              Focus
                            </button>
                          ) : null}
                        </div>
                        {title ? <div className="work-toolbar-agent-task" title={title}>{title}</div> : null}
                        <WorkAgentPaths paths={inst.ownedPaths} limit={2} />
                      </div>
                    )
                  })
                )}
              </div>
            ) : null}
          </div>

          <span className="work-toolbar-sep" />

          <span className="work-toolbar-count">
            {nodeCount} {nodeCount === 1 ? 'node' : 'nodes'} · {edgeCount} {edgeCount === 1 ? 'edge' : 'edges'}
          </span>

          <button
            type="button"
            className={`work-toolbar-btn ${showMiniMap ? 'is-active' : ''}`}
            onClick={() => setShowMiniMap((prev) => !prev)}
            title="Toggle MiniMap"
          >
            <span>Map</span>
          </button>
        </div>

        {mutationError ? (
          <div className="work-toast-error" role="alert" data-testid="work-mutation-error">
            <span className="work-toast-error-text">{mutationError}</span>
            <button
              type="button"
              className="work-composer-chip-remove"
              aria-label="Dismiss error"
              onClick={() => setMutationError(null)}
            >
              <Icon name="x" size={10} />
            </button>
          </div>
        ) : null}
      </div>

      <div
        className="work-canvas-stage"
        ref={stageRef}
        onKeyDownCapture={(event) => {
          if (event.key !== 'Backspace' && event.key !== 'Delete') return
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          const target = event.target
          if (target instanceof Element && target.closest('.react-flow__node button')) {
            event.stopPropagation()
          }
        }}
      >
        <WorkNodeClusterContext.Provider value={clusterContextValue}>
          <ReactFlow<WorkFlowNode, WorkFlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={memoizedNodeTypes}
            edgeTypes={memoizedEdgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStart={handleNodeDragStart}
            onNodeDragStop={handleNodeDragStop}
            onMoveEnd={handleMoveEnd}
            onConnect={onFlowConnect}
            onDelete={handleDelete}
            selectionOnDrag={canvasTool === 'select'}
            selectionMode={SelectionMode.Partial}
            selectionKeyCode="Shift"
            panOnDrag={canvasTool === 'select' ? [1, 2] : true}
            connectionLineStyle={{ stroke: 'var(--work-accent)', strokeWidth: 2, strokeDasharray: '4 4' }}
            fitView
            fitViewOptions={FIT_VIEW_OPTIONS}
            minZoom={0.2}
            maxZoom={2}
            deleteKeyCode={DELETE_KEY_CODE}
            proOptions={PRO_OPTIONS}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="var(--work-dot)" />
            <Controls position="bottom-left" showInteractive={false} />
            {miniMapVisible ? (
              <MiniMap
                position="bottom-right"
                pannable
                zoomable
                nodeColor="var(--work-minimap-node)"
                maskColor="var(--work-minimap-mask)"
              />
            ) : null}
          </ReactFlow>
        </WorkNodeClusterContext.Provider>

        {canvasTool === 'region' ? (
          <div
            className="work-region-overlay"
            data-testid="work-region-overlay"
            onPointerDown={handleRegionPointerDown}
            onPointerMove={handleRegionPointerMove}
            onPointerUp={handleRegionPointerUp}
            onPointerCancel={() => setRegionDrag(null)}
          >
            {regionDrag ? (
              <div
                className="work-region-box"
                style={{
                  left: Math.min(regionDrag.startX, regionDrag.currX),
                  top: Math.min(regionDrag.startY, regionDrag.currY),
                  width: Math.abs(regionDrag.currX - regionDrag.startX),
                  height: Math.abs(regionDrag.currY - regionDrag.startY)
                }}
              />
            ) : null}
          </div>
        ) : null}

        <WorkChatDrawer
          open={chatDrawerOpen}
          messages={messages}
          isRunning={isRunActive}
          hasAgentBar={Boolean(appState?.agentBarVisible)}
          onSync={syncMessages}
          onClose={() => setChatDrawerOpen(false)}
          onFocusNode={handleFocusNode}
        />

        {nodeCount === 0 ? (
          <div className={cx('work-empty-overlay', appState?.agentBarVisible && 'has-agent-bar')}>
            <div className="work-empty-state">
              <div className="work-empty-title">Empty Work Canvas</div>
              <p className="work-empty-desc">
                Use <strong>Add Node</strong> above or push structured results via YARC Work MCP at <code>127.0.0.1:{agentPort}/mcp</code>.
              </p>
              {showStarterTemplates ? (
                <div className="work-starter-grid" data-testid="work-starter-templates">
                  {STARTER_TEMPLATES.map((template) => {
                    const isCreating = templateBusy === template.id
                    return (
                      <button
                        key={template.id}
                        type="button"
                        className="work-starter-btn"
                        data-testid={template.testId}
                        disabled={templateBusy !== null}
                        onClick={() => void handleApplyStarterTemplate(template)}
                      >
                        <span className="work-starter-icon" aria-hidden="true">
                          <Icon name={template.icon} size={14} />
                        </span>
                        <span className="work-starter-copy">
                          <span className="work-starter-label">{isCreating ? 'Creating...' : template.label}</span>
                          <span className="work-starter-meta">{template.meta}</span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <div className="work-composer-dock">
        {hasSelection ? (
          <div className="work-selection-bar" data-testid="work-selection-bar" role="toolbar" aria-label="Selection actions">
            <span className="work-selection-count">{selectionDeleteCount} selected</span>
            <button
              type="button"
              className="work-btn work-btn-compact"
              data-testid="work-select-branch"
              disabled={selectedNodeIds.length === 0}
              onClick={handleSelectBranch}
            >
              Branch
            </button>
            <button
              type="button"
              className="work-btn work-btn-compact"
              data-testid="work-select-cluster"
              disabled={selectedNodeIds.length === 0}
              onClick={handleSelectCluster}
            >
              Cluster
            </button>
            <button
              type="button"
              className="work-btn work-btn-compact"
              data-testid="work-zoom-selection"
              disabled={selectedNodeIds.length === 0}
              onClick={handleZoomSelection}
            >
              Zoom
            </button>
            <button
              type="button"
              className="work-btn work-btn-stop work-btn-compact"
              data-testid="work-delete-selected"
              onClick={() => void performDelete(selectedNodeIds, standaloneSelectedEdgeIds)}
            >
              {`Delete (${selectionDeleteCount})`}
            </button>
            <button
              type="button"
              className="work-composer-chip-remove"
              data-testid="work-clear-selection"
              aria-label="Clear selection"
              onClick={handleClearSelection}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        ) : null}
        <WorkComposer
          key={snapshot.canvas.id}
          appState={appState}
          canvasId={snapshot.canvas.id}
          spaceId={snapshot.canvas.spaceId}
          runInfo={runInfo}
          onRunStarted={handleRunStarted}
          onRunStopped={handleRunStopped}
        />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <ReactFlowProvider>
    <WorkCanvasInner />
  </ReactFlowProvider>
)
