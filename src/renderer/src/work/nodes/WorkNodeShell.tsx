import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Handle, Position, useOnViewportChange, useUpdateNodeInternals } from '@xyflow/react'
import type { AgyInstanceActivity } from '../../../../shared/cli-presets'
import type { ID } from '../../../../shared/types'
import { WORK_MAX_TITLE_CHARS, type WorkNode, type WorkNodeUpsertInput } from '../../../../shared/work'
import { AgentBrandIcon, AgentMiniChip, resolveAgentBrand } from '../../agent-brand'
import { cx } from '../../api'
import { Icon } from '../../icons'

interface WorkNodeShellProps {
  workNode: WorkNode
  selected?: boolean
  isEntering?: boolean
  isRunning?: boolean
  editing?: boolean
  heightBudget?: number
  activeInstances?: AgyInstanceActivity[]
  hasConnectedEdges?: boolean
  kindLabel: string
  className: string
  bodyClassName?: string
  headerActions?: ReactNode
  onUpdateNode?: (input: WorkNodeUpsertInput) => Promise<boolean>
  onDeleteNode: (nodeId: ID) => Promise<void>
  onSelectCluster?: (nodeId: ID) => void
  children: ReactNode
}

const AGENT_POPOVER_WIDTH = 268
const AGENT_POPOVER_EDGE_MARGIN = 12
const AGENT_POPOVER_FLIP_THRESHOLD = 180
const AGENT_POPOVER_GAP = 8

interface AgentPopoverPosition {
  left: number
  top?: number
  bottom?: number
}

export interface WorkNodeClusterActions {
  connectedNodeIds: Set<ID>
  onSelectCluster: (nodeId: ID) => void
}

export const WorkNodeClusterContext = createContext<WorkNodeClusterActions | null>(null)

function AgentPopoverViewportSync({ onChange }: { onChange: () => void }) {
  useOnViewportChange({ onChange })
  return null
}

export function workAgentKey(inst: AgyInstanceActivity): string {
  return `${inst.alias}:${inst.runId}:${inst.taskId ?? ''}`
}

export const WorkAgentPaths = memo(function WorkAgentPaths({ paths, limit }: { paths: string[]; limit: number }) {
  if (paths.length === 0) return null
  return (
    <div className="work-cluster-popover-paths">
      {paths.slice(0, limit).map((path, index) => (
        <span key={`${path}:${index}`} className="work-cluster-path-chip" title={path}>
          {path.split(/[\\/]/).filter(Boolean).at(-1) ?? path}
        </span>
      ))}
    </div>
  )
})

export const WorkNodeShell = memo(function WorkNodeShell({
  workNode,
  selected,
  isEntering,
  isRunning,
  editing,
  heightBudget,
  activeInstances,
  hasConnectedEdges,
  kindLabel,
  className,
  bodyClassName,
  headerActions,
  onUpdateNode,
  onDeleteNode,
  onSelectCluster,
  children
}: WorkNodeShellProps) {
  const clusterCtx = useContext(WorkNodeClusterContext)
  const effectiveHasConnectedEdges = hasConnectedEdges ?? (clusterCtx ? clusterCtx.connectedNodeIds.has(workNode.id) : false)
  const effectiveOnSelectCluster = onSelectCluster ?? clusterCtx?.onSelectCluster
  const [openAgentKey, setOpenAgentKey] = useState<string | null>(null)
  const [popoverPos, setPopoverPos] = useState<AgentPopoverPosition | null>(null)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(workNode.title)
  const skipTitleBlurRef = useRef(false)
  const committingTitleRef = useRef(false)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const crownRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const updateNodeInternals = useUpdateNodeInternals()

  useEffect(() => {
    if (!editingTitle) setTitleDraft(workNode.title)
  }, [editingTitle, workNode.title])

  useEffect(() => {
    if (!editingTitle) return
    const input = titleInputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [editingTitle])

  const startTitleEdit = () => {
    if (!onUpdateNode) return
    skipTitleBlurRef.current = false
    setTitleDraft(workNode.title)
    setEditingTitle(true)
  }

  const commitTitleEdit = async () => {
    const trimmed = titleDraft.trim()
    if (!trimmed || trimmed === workNode.title) {
      setTitleDraft(workNode.title)
      setEditingTitle(false)
      return
    }
    if (!onUpdateNode) {
      setEditingTitle(false)
      return
    }
    if (committingTitleRef.current) return
    committingTitleRef.current = true
    try {
      const ok = await onUpdateNode({
        id: workNode.id,
        kind: workNode.kind,
        title: trimmed,
        expectedRevision: workNode.revision,
        data: workNode.data
      })
      if (ok) {
        setEditingTitle(false)
      } else {
        skipTitleBlurRef.current = false
      }
    } catch {
      skipTitleBlurRef.current = false
    } finally {
      committingTitleRef.current = false
    }
  }

  useEffect(() => {
    updateNodeInternals(workNode.id)
  }, [updateNodeInternals, workNode.id])
  const leadInstance = activeInstances?.[0]
  const leadBrand = leadInstance ? resolveAgentBrand(leadInstance.alias, leadInstance.workerName) : undefined
  const visibleInstances = activeInstances?.slice(0, 3)
  const inspected = visibleInstances?.find((inst) => workAgentKey(inst) === openAgentKey)
  const inspectedBrand = inspected ? resolveAgentBrand(inspected.alias, inspected.workerName) : undefined
  const handleDelete = useCallback(() => {
    void onDeleteNode(workNode.id)
  }, [onDeleteNode, workNode.id])

  useEffect(() => {
    if (openAgentKey !== null && !inspected) {
      setOpenAgentKey(null)
    }
  }, [openAgentKey, inspected])

  const computePopoverPos = useCallback((triggerEl: HTMLElement | null): AgentPopoverPosition | null => {
    if (!triggerEl) return null
    const rect = triggerEl.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return null
    const maxLeft = Math.max(AGENT_POPOVER_EDGE_MARGIN, window.innerWidth - AGENT_POPOVER_WIDTH - AGENT_POPOVER_EDGE_MARGIN)
    const left = Math.max(AGENT_POPOVER_EDGE_MARGIN, Math.min(rect.right - AGENT_POPOVER_WIDTH, maxLeft))
    if (rect.top < AGENT_POPOVER_FLIP_THRESHOLD) {
      return { left, top: Math.max(AGENT_POPOVER_EDGE_MARGIN, rect.bottom + AGENT_POPOVER_GAP) }
    }
    return { left, bottom: Math.max(AGENT_POPOVER_EDGE_MARGIN, window.innerHeight - rect.top + AGENT_POPOVER_GAP) }
  }, [])

  const closeAgentPopover = useCallback(() => {
    setOpenAgentKey(null)
    setPopoverPos(null)
  }, [])

  const repositionAgentPopover = useCallback(() => {
    if (openAgentKey === null) return
    const next = computePopoverPos(triggerRef.current)
    if (next) setPopoverPos(next)
  }, [openAgentKey, computePopoverPos])

  useLayoutEffect(() => {
    if (openAgentKey === null || !inspected) {
      setPopoverPos(null)
      return
    }
    setPopoverPos(computePopoverPos(triggerRef.current))
  }, [openAgentKey, inspected, computePopoverPos])

  useEffect(() => {
    if (openAgentKey === null) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (crownRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      closeAgentPopover()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeAgentPopover()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', repositionAgentPopover)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', repositionAgentPopover)
    }
  }, [openAgentKey, closeAgentPopover, repositionAgentPopover])

  const shellStyle: CSSProperties | undefined =
    leadBrand || heightBudget !== undefined
      ? ({
          ...(leadBrand ? { '--node-agent-color': leadBrand.color } : undefined),
          ...(heightBudget !== undefined ? { '--work-node-height-budget': `${heightBudget}px` } : undefined)
        } as CSSProperties)
      : undefined

  return (
    <div
      className={cx(
        'work-node',
        className,
        selected && 'is-selected',
        isEntering && 'is-entering',
        isRunning && 'is-running',
        editing && 'is-editing',
        leadInstance && 'has-active-instance',
        activeInstances?.some((inst) => inst.status === 'working') && 'is-instance-working'
      )}
      style={shellStyle}
    >
      <Handle type="target" position={Position.Left} className="work-handle" />
      {openAgentKey !== null ? <AgentPopoverViewportSync onChange={repositionAgentPopover} /> : null}
      {activeInstances && activeInstances.length > 0 ? (
        <div className="work-node-agent-crown nodrag" data-testid="work-node-agent-crown" ref={crownRef}>
          {visibleInstances?.map((inst) => {
            const key = workAgentKey(inst)
            return (
              <AgentMiniChip
                key={key}
                alias={inst.alias}
                hint={inst.workerName}
                status={inst.status}
                testId="work-node-presence"
                className="work-crown-chip"
                title={`${inst.alias} (${inst.status})${inst.taskTitle ? ` - ${inst.taskTitle}` : ''}`}
                onClick={(event) => {
                  event.stopPropagation()
                  triggerRef.current = event.currentTarget
                  setOpenAgentKey((current) => {
                    if (current === key) {
                      setPopoverPos(null)
                      return null
                    }
                    setPopoverPos(computePopoverPos(event.currentTarget))
                    return key
                  })
                }}
              />
            )
          })}
          {activeInstances.length > 3 ? (
            <span className="work-crown-overflow">+{activeInstances.length - 3}</span>
          ) : null}
          {inspected && inspectedBrand && popoverPos
            ? createPortal(
                <div
                  ref={popoverRef}
                  className="work-agent-popover nodrag nowheel"
                  data-testid="work-agent-popover"
                  style={
                    {
                      '--node-agent-color': inspectedBrand.color,
                      position: 'fixed',
                      left: `${popoverPos.left}px`,
                      top: popoverPos.top !== undefined ? `${popoverPos.top}px` : 'auto',
                      bottom: popoverPos.bottom !== undefined ? `${popoverPos.bottom}px` : 'auto',
                      right: 'auto',
                      zIndex: 1200
                    } as CSSProperties
                  }
                  onClick={(event) => event.stopPropagation()}
                >
                  <div className="work-agent-popover-header">
                    <AgentBrandIcon provider={inspectedBrand.provider} />
                    <strong>{inspected.alias}</strong>
                    <span className="work-agent-popover-worker" title={inspected.workerName}>
                      {inspected.workerName}
                    </span>
                    <span className={cx('work-status-pill', `work-agy-state-${inspected.status}`)}>
                      {inspected.status}
                    </span>
                    <button
                      type="button"
                      className="work-agent-popover-close work-btn-subtle nodrag"
                      onClick={closeAgentPopover}
                    >
                      Close
                    </button>
                  </div>
                  {inspected.channel || inspected.runTitle ? (
                    <div className="work-agent-popover-meta">
                      {inspected.channel ? <span className="work-agy-channel-tag">#{inspected.channel}</span> : null}
                      {inspected.runTitle ? (
                        <span className="work-agy-run-tag" title={inspected.runTitle}>
                          {inspected.runTitle}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {inspected.taskTitle ? (
                    <div className="work-agent-popover-task" title={inspected.taskTitle}>{inspected.taskTitle}</div>
                  ) : null}
                  <WorkAgentPaths paths={inspected.ownedPaths} limit={3} />
                </div>,
                document.body
              )
            : null}
        </div>
      ) : null}
      <div className="work-node-header">
        <span className="work-node-kind">{kindLabel}</span>
        {editingTitle ? (
          <input
            ref={titleInputRef}
            className="work-node-title-input nodrag nowheel"
            maxLength={WORK_MAX_TITLE_CHARS}
            aria-label="Edit node title"
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                skipTitleBlurRef.current = true
                void commitTitleEdit()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                skipTitleBlurRef.current = true
                setTitleDraft(workNode.title)
                setEditingTitle(false)
              }
            }}
            onBlur={() => {
              if (skipTitleBlurRef.current) {
                skipTitleBlurRef.current = false
                return
              }
              void commitTitleEdit()
            }}
          />
        ) : (
          <span
            className={cx('work-node-title', onUpdateNode && 'is-editable')}
            title={onUpdateNode ? `${workNode.title} (double-click to edit)` : workNode.title}
            onDoubleClick={
              onUpdateNode
                ? (event) => {
                    event.stopPropagation()
                    startTitleEdit()
                  }
                : undefined
            }
          >
            {workNode.title}
          </span>
        )}
        {headerActions}
        {selected && effectiveHasConnectedEdges && effectiveOnSelectCluster ? (
          <button
            type="button"
            className="work-node-cluster-btn nodrag"
            data-testid="work-node-select-cluster"
            title="Select connected cluster"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              effectiveOnSelectCluster(workNode.id)
            }}
          >
            Cluster
          </button>
        ) : null}
        <button
          type="button"
          className="work-node-delete nodrag"
          title="Delete node"
          aria-label="Delete node"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleDelete}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      <div
        className={cx('work-node-body', 'nowheel', bodyClassName)}
        style={editing ? { maxHeight: 'none' } : undefined}
      >
        {children}
      </div>
      <Handle type="source" position={Position.Right} className="work-handle" />
    </div>
  )
})
