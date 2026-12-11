import { useRef, useState } from 'react'
import type { Node, NodeProps } from '@xyflow/react'
import type { WorkObjectiveData } from '../../../../shared/work'
import { estimateWorkNodeSize } from '../../../../shared/work'
import type { WorkFlowNodeData } from '../WorkCanvasApp'
import { WorkInlineText } from './WorkInlineText'
import { WorkNodeShell } from './WorkNodeShell'

type ObjectiveFlowNode = Node<WorkFlowNodeData, 'objective'>

export function ObjectiveNode({ data, selected }: NodeProps<ObjectiveFlowNode>) {
  const {
    workNode,
    isEntering,
    hasConnectedEdges,
    latestReply,
    messageCount,
    onUpdateNode,
    onDeleteNode,
    onSelectCluster,
    onDeleteCluster,
    onOpenChatLog
  } = data
  const nodeData = workNode.data as WorkObjectiveData
  const [logsOpen, setLogsOpen] = useState(false)
  const [stopping, setStopping] = useState(false)
  const latestRevisionRef = useRef(workNode.revision)
  latestRevisionRef.current = workNode.revision
  const logs = nodeData.logs ?? []
  const tailLogs = logs.slice(-20)
  const isRunning = nodeData.status === 'running'
  const hasReply = Boolean(latestReply && latestReply.text.trim().length > 0)
  const logCount = messageCount ?? (hasReply ? 1 : 0)
  const hasActions = Boolean(isRunning || logs.length > 0 || (onOpenChatLog && (logCount > 0 || hasReply)))
  const heightBudget = estimateWorkNodeSize(workNode, {
    latestReplyText: hasReply ? latestReply?.text : undefined,
    hasActions
  }).height

  const handleStop = async () => {
    if (stopping) return
    setStopping(true)
    try {
      const stopped = await window.arc.workStopCli()
      if (!stopped && nodeData.status === 'running') {
        await onUpdateNode({
          id: workNode.id,
          kind: 'objective',
          title: workNode.title,
          expectedRevision: latestRevisionRef.current,
          data: { ...nodeData, status: 'stopped' }
        })
      }
    } catch {
      if (nodeData.status === 'running') {
        await onUpdateNode({
          id: workNode.id,
          kind: 'objective',
          title: workNode.title,
          expectedRevision: latestRevisionRef.current,
          data: { ...nodeData, status: 'stopped' }
        }).catch(() => {})
      }
    } finally {
      setStopping(false)
    }
  }

  return (
    <WorkNodeShell
      workNode={workNode}
      selected={selected}
      isEntering={isEntering}
      isRunning={isRunning}
      heightBudget={heightBudget}
      activeInstances={data.activeInstances}
      hasConnectedEdges={hasConnectedEdges}
      kindLabel="Objective"
      className="work-node-objective"
      headerActions={<span className={`work-status-badge status-${nodeData.status}`}>{nodeData.status.toUpperCase()}</span>}
      onUpdateNode={onUpdateNode}
      onDeleteNode={onDeleteNode}
      onSelectCluster={onSelectCluster}
      onDeleteCluster={onDeleteCluster}
    >
      {isRunning ? <div className="work-objective-stream" aria-hidden="true" /> : null}
      {nodeData.presetId ? <div className="work-meta-tag">Preset: {nodeData.presetId}</div> : null}
      <WorkInlineText
        value={nodeData.prompt}
        placeholder="Enter objective..."
        ariaLabel="Edit objective description"
        className="work-objective-prompt"
        maxLength={2000}
        allowEmpty={false}
        editable={!isRunning}
        selected={selected}
        onCommit={(next) =>
          onUpdateNode({
            id: workNode.id,
            kind: 'objective',
            title: workNode.title,
            expectedRevision: workNode.revision,
            data: { ...nodeData, prompt: next }
          })
        }
      />

      {hasReply && latestReply ? (
        <div className="work-objective-reply nodrag nowheel" data-testid="work-objective-reply">
          <div className="work-objective-reply-header">
            <span className="work-objective-reply-title">AI Reply</span>
            {latestReply.instanceAlias || latestReply.presetLabel ? (
              <span className="work-agy-alias">{latestReply.instanceAlias || latestReply.presetLabel}</span>
            ) : null}
            {latestReply.status && latestReply.status !== 'done' ? (
              <span className={`work-reply-status-badge status-${latestReply.status === 'streaming' ? 'running' : latestReply.status}`}>
                {latestReply.status.toUpperCase()}
              </span>
            ) : null}
          </div>
          <div className="work-objective-reply-body">{latestReply.text}</div>
        </div>
      ) : null}

      {hasActions ? (
        <div className="work-node-actions">
          {isRunning ? (
            <button
              type="button"
              className="work-btn work-btn-stop work-btn-compact nodrag"
              data-testid="work-objective-stop"
              disabled={stopping}
              onClick={() => void handleStop()}
            >
              {stopping ? 'Stopping...' : 'Stop Run'}
            </button>
          ) : null}
          {onOpenChatLog && (logCount > 0 || hasReply) ? (
            <button
              type="button"
              className="work-btn work-btn-compact nodrag"
              data-testid="work-objective-open-log"
              onClick={onOpenChatLog}
            >
              {`Thread Log (${logCount})`}
            </button>
          ) : null}
          {logs.length > 0 ? (
            <button
              type="button"
              className="work-btn-subtle nodrag"
              onClick={() => setLogsOpen((open) => !open)}
            >
              {logsOpen ? `Hide Logs (${logs.length})` : `Logs (${logs.length})`}
            </button>
          ) : null}
        </div>
      ) : null}

      {logsOpen && logs.length > 0 ? <pre className="work-logs-tail nodrag nowheel">{tailLogs.join('\n')}</pre> : null}
    </WorkNodeShell>
  )
}
