import { memo, useEffect, useRef, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, Position, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react'
import type { ID } from '../../../shared/types'
import { WORK_MAX_EDGE_LABEL_CHARS } from '../../../shared/work'
import { cx } from '../api'
import { Icon } from '../icons'

export interface WorkFlowEdgeData extends Record<string, unknown> {
  onDeleteEdge?: (edgeId: ID) => void
  onUpdateEdgeLabel?: (edgeId: ID, label: string) => Promise<boolean>
  parallelIndex?: number
  parallelCount?: number
}

export type WorkFlowEdge = Edge<WorkFlowEdgeData, 'work'>

const HANDLE_EDGE_INSET = 1

function nudgeEndpoint(x: number, y: number, position: Position, inset: number): [number, number] {
  switch (position) {
    case Position.Left:
      return [x + inset, y]
    case Position.Right:
      return [x - inset, y]
    case Position.Top:
      return [x, y + inset]
    case Position.Bottom:
      return [x, y - inset]
  }
}

export const WorkEdgeComponent = memo(function WorkEdgeComponent({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  selected,
  animated,
  markerEnd,
  style,
  data
}: EdgeProps<WorkFlowEdge>) {
  const [adjSourceX, adjSourceY] = nudgeEndpoint(sourceX, sourceY, sourcePosition, HANDLE_EDGE_INSET)
  const [adjTargetX, adjTargetY] = nudgeEndpoint(targetX, targetY, targetPosition, HANDLE_EDGE_INSET)
  const parallelCount = data?.parallelCount ?? 1
  const parallelIndex = data?.parallelIndex ?? 0
  const offsetRank = parallelCount > 1 ? parallelIndex - (parallelCount - 1) / 2 : 0
  const curvature = parallelCount > 1 ? Math.max(0.06, 0.28 + offsetRank * 0.22) : 0.28
  const pillOffsetY = offsetRank * 26
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX: adjSourceX,
    sourceY: adjSourceY,
    sourcePosition,
    targetX: adjTargetX,
    targetY: adjTargetY,
    targetPosition,
    curvature
  })

  const text = typeof label === 'string' && label.trim() ? label.trim() : undefined
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text ?? '')
  const skipBlurCommitRef = useRef(false)
  const savingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) setDraft(text ?? '')
  }, [editing, text])

  useEffect(() => {
    if (!editing) return
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [editing])

  const startEdit = () => {
    if (!data?.onUpdateEdgeLabel) return
    skipBlurCommitRef.current = false
    setDraft(text ?? '')
    setEditing(true)
  }

  const commitEdit = async () => {
    if (savingRef.current) return
    const trimmed = draft.trim()
    if (trimmed === (text ?? '')) {
      setEditing(false)
      return
    }
    savingRef.current = true
    try {
      const ok = await data?.onUpdateEdgeLabel?.(id, trimmed)
      if (ok !== false) {
        setEditing(false)
      } else {
        skipBlurCommitRef.current = false
      }
    } finally {
      savingRef.current = false
    }
  }

  const showLabelPill = Boolean(text) || Boolean(selected) || editing

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={style} interactionWidth={22} />
      {showLabelPill ? (
        <EdgeLabelRenderer>
          <div
            className={cx(
              'work-edge-pill',
              'nodrag',
              'nopan',
              selected && 'is-selected',
              animated && 'is-animated',
              editing && 'is-editing',
              !text && !editing && 'is-action-only'
            )}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + pillOffsetY}px)` }}
          >
            {editing ? (
              <input
                ref={inputRef}
                className="work-edge-pill-input nodrag nopan"
                maxLength={WORK_MAX_EDGE_LABEL_CHARS}
                placeholder="Label..."
                aria-label="Edit link label"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    skipBlurCommitRef.current = true
                    void commitEdit()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    skipBlurCommitRef.current = true
                    setDraft(text ?? '')
                    setEditing(false)
                  }
                }}
                onBlur={() => {
                  if (skipBlurCommitRef.current) {
                    skipBlurCommitRef.current = false
                    return
                  }
                  void commitEdit()
                }}
              />
            ) : text ? (
              <span
                className="work-edge-pill-text"
                title={data?.onUpdateEdgeLabel ? `${text} (double-click to edit)` : text}
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  startEdit()
                }}
              >
                {text}
              </span>
            ) : selected && data?.onUpdateEdgeLabel ? (
              <button
                type="button"
                className="work-edge-pill-add nodrag nopan"
                title="Add link label"
                onClick={(event) => {
                  event.stopPropagation()
                  startEdit()
                }}
              >
                + label
              </button>
            ) : null}
            {!editing && data?.onDeleteEdge ? (
              <button
                type="button"
                className="work-edge-pill-delete"
                title="Remove link"
                aria-label="Remove link"
                onClick={(event) => {
                  event.stopPropagation()
                  data.onDeleteEdge?.(id)
                }}
              >
                <Icon name="x" size={10} />
              </button>
            ) : null}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  )
})
