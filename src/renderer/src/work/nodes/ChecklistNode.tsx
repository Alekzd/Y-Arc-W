import { useEffect, useRef, useState } from 'react'
import type { Node, NodeProps } from '@xyflow/react'
import type { WorkChecklistData, WorkChecklistItem } from '../../../../shared/work'
import type { WorkFlowNodeData } from '../WorkCanvasApp'
import { WorkNodeShell } from './WorkNodeShell'

type ChecklistFlowNode = Node<WorkFlowNodeData, 'checklist'>

export function ChecklistNode({ data, selected }: NodeProps<ChecklistFlowNode>) {
  const { workNode, isEntering, onUpdateNode, onDeleteNode } = data
  const nodeData = workNode.data as WorkChecklistData
  const [items, setItems] = useState<WorkChecklistItem[]>(nodeData.items)
  const latestItemsRef = useRef<WorkChecklistItem[]>(nodeData.items)
  const latestPropItemsRef = useRef<WorkChecklistItem[]>(nodeData.items)
  const pendingCountRef = useRef(0)
  const pendingQueueRef = useRef<Promise<void>>(Promise.resolve())
  const titleRef = useRef(workNode.title)

  latestPropItemsRef.current = nodeData.items
  titleRef.current = workNode.title

  useEffect(() => {
    if (pendingCountRef.current === 0) {
      latestItemsRef.current = nodeData.items
      setItems(nodeData.items)
    }
  }, [workNode.revision, nodeData.items])

  const doneCount = items.filter((item) => item.checked).length
  const pct = items.length > 0 ? (doneCount / items.length) * 100 : 0

  const toggleItem = (itemId: string) => {
    const nextItems = latestItemsRef.current.map((item) =>
      item.id === itemId ? { ...item, checked: !item.checked } : item
    )
    latestItemsRef.current = nextItems
    setItems(nextItems)
    pendingCountRef.current += 1
    pendingQueueRef.current = pendingQueueRef.current
      .then(async () => {
        const ok = await onUpdateNode({
          id: workNode.id,
          kind: 'checklist',
          title: titleRef.current,
          data: { kind: 'checklist', items: nextItems }
        })
        if (!ok && pendingCountRef.current === 1) {
          latestItemsRef.current = latestPropItemsRef.current
          setItems(latestPropItemsRef.current)
        }
      })
      .catch(() => {
        if (pendingCountRef.current === 1) {
          latestItemsRef.current = latestPropItemsRef.current
          setItems(latestPropItemsRef.current)
        }
      })
      .finally(() => {
        pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
      })
  }

  return (
    <WorkNodeShell
      workNode={workNode}
      selected={selected}
      isEntering={isEntering}
      activeInstances={data.activeInstances}
      kindLabel="Checklist"
      className="work-node-checklist"
      headerActions={
        <span className="work-count-badge">
          {doneCount}/{items.length}
        </span>
      }
      onUpdateNode={onUpdateNode}
      onDeleteNode={onDeleteNode}
    >
      <div className="work-checklist-progress" aria-hidden="true">
        <div className="work-checklist-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      {items.length === 0 ? (
        <div className="work-empty-text">No checklist items</div>
      ) : (
        <ul className="work-checklist-list nodrag nowheel">
          {items.map((item) => (
            <li
              key={item.id}
              className={`work-checklist-item ${item.checked ? 'is-checked' : ''} ${item.priority === 'high' ? 'is-high' : ''}`}
            >
              <label
                className="work-checklist-label"
                onClick={(event) => {
                  if (window.getSelection()?.toString()) {
                    event.preventDefault()
                    return
                  }
                }}
              >
                <input
                  type="checkbox"
                  className="nodrag"
                  checked={item.checked}
                  onChange={() => toggleItem(item.id)}
                />
                <span className="work-checklist-text">{item.text}</span>
              </label>
              {item.priority === 'high' ? <span className="work-priority-tag">HIGH</span> : null}
            </li>
          ))}
        </ul>
      )}
    </WorkNodeShell>
  )
}
