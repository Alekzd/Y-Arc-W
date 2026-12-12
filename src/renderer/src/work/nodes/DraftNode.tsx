import { useEffect, useRef, useState } from 'react'
import type { Node, NodeProps } from '@xyflow/react'
import { WORK_MAX_DRAFT_CHARS, type WorkDraftData } from '../../../../shared/work'
import type { WorkFlowNodeData } from '../WorkCanvasApp'
import { WorkNodeShell } from './WorkNodeShell'

type DraftFlowNode = Node<WorkFlowNodeData, 'draft'>

export function DraftNode({ data, selected }: NodeProps<DraftFlowNode>) {
  const { workNode, isEntering, onUpdateNode, onDeleteNode } = data
  const nodeData = workNode.data as WorkDraftData
  const [editing, setEditing] = useState(false)
  const [draftText, setDraftText] = useState(nodeData.content)
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | undefined>(undefined)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const cancelledRef = useRef(false)
  const savingRef = useRef(false)
  const flushedDraftRef = useRef<string | null>(null)
  const latestRef = useRef({
    editing,
    draftText,
    content: nodeData.content,
    id: workNode.id,
    title: workNode.title,
    revision: workNode.revision,
    format: nodeData.format,
    language: nodeData.language,
    onUpdateNode
  })
  latestRef.current = {
    editing,
    draftText,
    content: nodeData.content,
    id: workNode.id,
    title: workNode.title,
    revision: workNode.revision,
    format: nodeData.format,
    language: nodeData.language,
    onUpdateNode
  }

  useEffect(() => {
    if (editing) textareaRef.current?.focus()
    else setDraftText(nodeData.content)
  }, [editing, nodeData.content])

  useEffect(() => {
    const flushDirtyDraft = () => {
      const latest = latestRef.current
      if (!latest.editing || cancelledRef.current || savingRef.current) return
      const nextContent = latest.draftText
      if (nextContent === latest.content || flushedDraftRef.current === nextContent) return
      flushedDraftRef.current = nextContent
      void latest.onUpdateNode({
        id: latest.id,
        kind: 'draft',
        title: latest.title,
        expectedRevision: latest.revision,
        data: {
          kind: 'draft',
          format: latest.format,
          language: latest.language,
          content: nextContent
        }
      })
    }

    window.addEventListener('pagehide', flushDirtyDraft)
    return () => {
      window.removeEventListener('pagehide', flushDirtyDraft)
      flushDirtyDraft()
      if (copiedTimerRef.current !== undefined) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(editing ? draftText : nodeData.content)
      setCopied(true)
      if (copiedTimerRef.current !== undefined) {
        window.clearTimeout(copiedTimerRef.current)
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = undefined
        setCopied(false)
      }, 1600)
    } catch {
    }
  }

  const handleCancel = () => {
    cancelledRef.current = true
    latestRef.current.editing = false
    setDraftText(nodeData.content)
    setEditing(false)
  }

  const handleSave = async () => {
    if (savingRef.current) return
    savingRef.current = true
    try {
      const ok = await onUpdateNode({
        id: workNode.id,
        kind: 'draft',
        title: workNode.title,
        expectedRevision: workNode.revision,
        data: {
          kind: 'draft',
          format: nodeData.format,
          language: nodeData.language,
          content: draftText
        }
      })
      if (ok) {
        latestRef.current.editing = false
        setEditing(false)
      }
    } finally {
      savingRef.current = false
    }
  }

  const tagLabel = nodeData.format === 'code' ? nodeData.language || 'code' : 'markdown'

  return (
    <WorkNodeShell
      workNode={workNode}
      selected={selected}
      isEntering={isEntering}
      editing={editing}
      activeInstances={data.activeInstances}
      kindLabel="Draft"
      className="work-node-draft"
      headerActions={
        <>
          <span className="work-lang-tag">{tagLabel}</span>
          <button type="button" className="work-btn work-btn-compact nodrag" onClick={() => void handleCopy()}>
            {copied ? 'Copied' : 'Copy'}
          </button>
          {!editing ? (
            <button
              type="button"
              className="work-btn work-btn-compact nodrag"
              onClick={() => {
                cancelledRef.current = false
                flushedDraftRef.current = null
                latestRef.current.editing = true
                setDraftText(nodeData.content)
                setEditing(true)
              }}
            >
              Edit
            </button>
          ) : null}
        </>
      }
      onUpdateNode={onUpdateNode}
      onDeleteNode={onDeleteNode}
    >
      {editing ? (
        <div className="work-draft-edit-wrap">
          <textarea
            ref={textareaRef}
            className="work-draft-editor nodrag nowheel"
            aria-label="Draft content"
            maxLength={WORK_MAX_DRAFT_CHARS}
            value={draftText}
            onChange={(event) => {
              const next = event.target.value
              latestRef.current.draftText = next
              flushedDraftRef.current = null
              setDraftText(next)
            }}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Escape') {
                event.preventDefault()
                handleCancel()
              } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                void handleSave()
              }
            }}
            rows={8}
          />
          <div className="work-node-actions">
            <button type="button" className="work-btn work-btn-primary nodrag" onClick={() => void handleSave()}>
              Save Changes
            </button>
            <button type="button" className="work-btn nodrag" onClick={handleCancel}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <pre className={`work-draft-content ${nodeData.format === 'code' ? 'is-code' : ''} nodrag nowheel`}>
          {nodeData.content || '(Empty draft)'}
        </pre>
      )}
    </WorkNodeShell>
  )
}
