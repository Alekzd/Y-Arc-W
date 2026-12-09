import { createContext, memo, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Handle, Position, useUpdateNodeInternals } from '@xyflow/react'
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
  activeInstances?: AgyInstanceActivity[]
  hasConnectedEdges?: boolean
  kindLabel: string
  className: string
  bodyClassName?: string
  headerActions?: ReactNode
  onUpdateNode?: (input: WorkNodeUpsertInput) => Promise<boolean>
  onDeleteNode: (nodeId: ID) => Promise<void>
  onSelectCluster?: (nodeId: ID) => void
  onDeleteCluster?: (nodeId: ID) => void
  children: ReactNode
}

export interface WorkNodeClusterActions {
  connectedNodeIds: Set<ID>
  onSelectCluster: (nodeId: ID) => void
  onDeleteCluster?: (nodeId: ID) => void
}

export const WorkNodeClusterContext = createContext<WorkNodeClusterActions | null>(null)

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
  activeInstances,
  hasConnectedEdges,
  kindLabel,
  className,
  bodyClassName,
  headerActions,
  onUpdateNode,
  onDeleteNode,
  onSelectCluster,
  onDeleteCluster: _onDeleteCluster,
  children
}: WorkNodeShellProps) {
  const clusterCtx = useContext(WorkNodeClusterContext)
  const effectiveHasConnectedEdges = hasConnectedEdges ?? (clusterCtx ? clusterCtx.connectedNodeIds.has(workNode.id) : false)
  const effectiveOnSelectCluster = onSelectCluster ?? clusterCtx?.onSelectCluster
  const [openAgentKey, setOpenAgentKey] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(workNode.title)
  const skipTitleBlurRef = useRef(false)
  const committingTitleRef = useRef(false)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const crownRef = useRef<HTMLDivElement>(null)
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
  }, [isEntering, updateNodeInternals, workNode.id])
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

  useEffect(() => {
    if (openAgentKey === null) return
    const onPointerDown = (event: PointerEvent) => {
      if (!crownRef.current?.contains(event.target as Node)) setOpenAgentKey(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpenAgentKey(null)
    }
    const onBlur = () => setOpenAgentKey(null)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [openAgentKey])

  return (
    <div
      className={cx(
        'work-node',
        className,
        selected && 'is-selected',
        isEntering && 'is-entering',
        isRunning && 'is-running',
        leadInstance && 'has-active-instance',
        activeInstances?.some((inst) => inst.status === 'working') && 'is-instance-working'
      )}
      style={leadBrand ? ({ '--node-agent-color': leadBrand.color } as CSSProperties) : undefined}
    >
      <Handle type="target" position={Position.Left} className="work-handle" />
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
                  setOpenAgentKey((current) => (current === key ? null : key))
                }}
              />
            )
          })}
          {activeInstances.length > 3 ? (
            <span className="work-crown-overflow">+{activeInstances.length - 3}</span>
          ) : null}
          {inspected && inspectedBrand ? (
            <div
              className="work-agent-popover nodrag nowheel"
              data-testid="work-agent-popover"
              style={{ '--node-agent-color': inspectedBrand.color } as CSSProperties}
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
                  onClick={() => setOpenAgentKey(null)}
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
            </div>
          ) : null}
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
      <div className={cx('work-node-body', 'nowheel', bodyClassName)}>{children}</div>
      <Handle type="source" position={Position.Right} className="work-handle" />
    </div>
  )
})
