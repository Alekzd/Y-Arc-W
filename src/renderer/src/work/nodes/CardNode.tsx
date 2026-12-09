import type { Node, NodeProps } from '@xyflow/react'
import type { WorkCardData } from '../../../../shared/work'
import { cx, displayHost } from '../../api'
import type { WorkFlowNodeData } from '../WorkCanvasApp'
import { WorkInlineText } from './WorkInlineText'
import { WorkNodeShell } from './WorkNodeShell'

type CardFlowNode = Node<WorkFlowNodeData, 'card'>

export function CardNode({ data, selected }: NodeProps<CardFlowNode>) {
  const { workNode, isEntering, onUpdateNode, onDeleteNode } = data
  const nodeData = workNode.data as WorkCardData
  const isEmpty = !nodeData.summary && !nodeData.fields?.length && !nodeData.sourceUrl

  return (
    <WorkNodeShell
      workNode={workNode}
      selected={selected}
      isEntering={isEntering}
      activeInstances={data.activeInstances}
      kindLabel="Card"
      className={cx('work-node-card', isEmpty && 'is-empty-card')}
      headerActions={nodeData.badge ? <span className="work-card-badge">{nodeData.badge}</span> : null}
      onUpdateNode={onUpdateNode}
      onDeleteNode={onDeleteNode}
    >
      <WorkInlineText
        value={nodeData.summary}
        placeholder="Add description..."
        ariaLabel="Edit card description"
        className="work-card-summary"
        maxLength={2000}
        allowEmpty
        selected={selected || isEmpty}
        onCommit={(next) =>
          onUpdateNode({
            id: workNode.id,
            kind: 'card',
            title: workNode.title,
            expectedRevision: workNode.revision,
            data: { ...nodeData, summary: next }
          })
        }
      />

      {nodeData.fields.length > 0 ? (
        <dl className="work-card-fields nodrag nowheel">
          {nodeData.fields.map((field, index) => (
            <div key={`${field.label}-${index}`} className="work-card-field-row">
              <dt>{field.label}</dt>
              <dd>{field.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {nodeData.sourceUrl ? (
        <div className="work-node-actions">
          <button
            type="button"
            className="work-btn work-btn-primary nodrag"
            title={nodeData.sourceUrl}
            onClick={() => void window.arc.workOpenUrl(nodeData.sourceUrl!, 'peek')}
          >
            {displayHost(nodeData.sourceUrl)}
          </button>
          <button
            type="button"
            className="work-btn nodrag"
            onClick={() => void window.arc.workOpenUrl(nodeData.sourceUrl!, 'split')}
          >
            Split
          </button>
        </div>
      ) : null}
    </WorkNodeShell>
  )
}
