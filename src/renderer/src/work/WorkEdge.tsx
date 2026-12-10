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
  directionSign?: 1 | -1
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
  const directionSign = data?.directionSign ?? 1
  const offsetRank = parallelCount > 1 ? parallelIndex - (parallelCount - 1) / 2 : 0
  const curvatureStep = parallelCount > 1 ? Math.min(0.18, 0.44 / (parallelCount - 1)) : 0
  const curvature = parallelCount > 1 ? Math.max(0.14, 0.36 + offsetRank * curvatureStep) : 0.28
  const [rawEdgePath, rawLabelX, rawLabelY] = getBezierPath({
    sourceX: adjSourceX,
    sourceY: adjSourceY,
    sourcePosition,
    targetX: adjTargetX,
    targetY: adjTargetY,
    targetPosition,
    curvature
  })

  let edgePath = rawEdgePath
  let labelX = rawLabelX
  let labelY = rawLabelY
  if (parallelCount > 1) {
    const dx = adjTargetX - adjSourceX
    const dy = adjTargetY - adjSourceY
    const len = Math.hypot(dx, dy) || 1
    const nx = (-dy * directionSign) / len
    const ny = (dx * directionSign) / len
    const bow = offsetRank * 44
    const ox = nx * bow
    const oy = ny * bow
    const match = /^M([^,]+),([^\s]+)\s+C([^,]+),([^\s]+)\s+([^,]+),([^\s]+)\s+([^,]+),(.+)$/.exec(rawEdgePath)
    if (match) {
      const [, sx, sy, c1x, c1y, c2x, c2y, tx, ty] = match
      edgePath = `M${sx},${sy} C${Number(c1x) + ox},${Number(c1y) + oy} ${Number(c2x) + ox},${Number(c2y) + oy} ${tx},${ty}`
      labelX = rawLabelX + 0.75 * ox
      labelY = rawLabelY + 0.75 * oy
      if (Math.abs(ny) < 0.5) {
        labelY += offsetRank * 26
      }
    } else {
      labelY = rawLabelY + offsetRank * 26
    }
  }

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
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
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
