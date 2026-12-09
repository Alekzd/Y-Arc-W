import { useEffect, useMemo, useRef, useState } from 'react'
import type { Node, NodeProps } from '@xyflow/react'
import type { WorkTableCell, WorkTableColumn, WorkTableData } from '../../../../shared/work'
import { displayHost } from '../../api'
import type { WorkFlowNodeData } from '../WorkCanvasApp'
import { WorkNodeShell } from './WorkNodeShell'

type TableFlowNode = Node<WorkFlowNodeData, 'table'>

type SortState = { key: string; dir: 'asc' | 'desc' } | null

function isHttpUrl(value: WorkTableCell): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim())
}

function numericValue(value: WorkTableCell): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.-]+/g, '')
    if (cleaned === '' || !/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) {
      return Number.NaN
    }
    const parsed = Number(cleaned)
    return Number.isFinite(parsed) ? parsed : Number.NaN
  }
  return Number.NaN
}

function formatCell(col: WorkTableColumn, value: WorkTableCell): string {
  if (value === null || value === undefined || value === '') return '-'
  if (col.type === 'money') {
    if (typeof value === 'number') {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value)
    }
    return String(value)
  }
  if (col.type === 'number' && typeof value === 'number') {
    return new Intl.NumberFormat('en-US').format(value)
  }
  if (col.type === 'rating') {
    if (typeof value === 'number') return `${value}/5`
    return String(value)
  }
  return String(value)
}

export function TableNode({ data, selected }: NodeProps<TableFlowNode>) {
  const { workNode, isEntering, onUpdateNode, onDeleteNode } = data
  const nodeData = workNode.data as WorkTableData
  const [sort, setSort] = useState<SortState>(null)
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== undefined) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  const sortedRows = useMemo(() => {
    if (!sort) return nodeData.rows
    const col = nodeData.columns.find((c) => c.key === sort.key)
    if (!col) return nodeData.rows
    const dir = sort.dir === 'asc' ? 1 : -1
    return [...nodeData.rows].sort((a, b) => {
      const av = a[col.key] ?? null
      const bv = b[col.key] ?? null
      if (av === bv) return 0
      if (av === null) return 1
      if (bv === null) return -1
      if (col.type === 'number' || col.type === 'money' || col.type === 'rating') {
        const an = numericValue(av)
        const bn = numericValue(bv)
        if (!Number.isNaN(an) && !Number.isNaN(bn)) return (an - bn) * dir
      }
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir
    })
  }, [nodeData.columns, nodeData.rows, sort])

  const toggleSort = (key: string) => {
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: 'asc' }
      if (prev.dir === 'asc') return { key, dir: 'desc' }
      return null
    })
  }

  const handleCopyCsv = async () => {
    try {
      const ok = await window.arc.workExport('csv', workNode.id)
      if (ok) {
        setCopied(true)
        if (copiedTimerRef.current !== undefined) {
          window.clearTimeout(copiedTimerRef.current)
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = undefined
          setCopied(false)
        }, 1600)
      }
    } catch {
      // Clipboard write may fail if document lacks focus.
    }
  }

  return (
    <WorkNodeShell
      workNode={workNode}
      selected={selected}
      isEntering={isEntering}
      activeInstances={data.activeInstances}
      kindLabel="Table"
      className="work-node-table"
      bodyClassName="work-table-body"
      headerActions={
        <>
          <span className="work-count-badge">
            {nodeData.rows.length} {nodeData.rows.length === 1 ? 'row' : 'rows'}
          </span>
          <button type="button" className="work-btn work-btn-compact nodrag" onClick={() => void handleCopyCsv()}>
            {copied ? 'Copied' : 'Copy CSV'}
          </button>
        </>
      }
      onUpdateNode={onUpdateNode}
      onDeleteNode={onDeleteNode}
    >
      <div className="work-table-scroll nodrag nowheel">
        <table className="work-table">
          <thead>
            <tr>
              {nodeData.columns.map((col) => {
                const active = sort?.key === col.key
                const ariaSort = active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'
                return (
                  <th
                    key={col.key}
                    className={`col-${col.type} ${active ? `sorted-${sort.dir}` : ''}`}
                    aria-sort={ariaSort}
                    title={`Sort by ${col.label} (${col.type})`}
                  >
                    <button
                      type="button"
                      className="work-table-sort-btn nodrag"
                      onClick={() => toggleSort(col.key)}
                    >
                      <span>{col.label}</span>
                      {active ? <span className="work-sort-tag">{sort.dir.toUpperCase()}</span> : null}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {sortedRows.length === 0 ? (
              <tr>
                <td colSpan={nodeData.columns.length} className="work-table-empty">
                  No rows
                </td>
              </tr>
            ) : (
              sortedRows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {nodeData.columns.map((col) => {
                    const cell = row[col.key] ?? null
                    const url = col.type === 'link' && isHttpUrl(cell) ? cell.trim() : undefined
                    return (
                      <td key={col.key} className={`col-${col.type}`}>
                        {url ? (
                          <button
                            type="button"
                            className="work-table-link nodrag"
                            title={url}
                            onClick={() => void window.arc.workOpenUrl(url, 'peek')}
                          >
                            {displayHost(url)}
                          </button>
                        ) : (
                          formatCell(col, cell)
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {nodeData.sourceUrl ? (
        <div className="work-node-actions">
          <button
            type="button"
            className="work-btn nodrag"
            title={nodeData.sourceUrl}
            onClick={() => void window.arc.workOpenUrl(nodeData.sourceUrl!, 'peek')}
          >
            Source: {displayHost(nodeData.sourceUrl)}
          </button>
        </div>
      ) : null}
    </WorkNodeShell>
  )
}
