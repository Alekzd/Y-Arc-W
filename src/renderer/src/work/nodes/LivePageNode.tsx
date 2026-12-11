import { useEffect, useRef, useState } from 'react'
import type { Node, NodeProps } from '@xyflow/react'
import { WORK_MAX_CAPTION_CHARS, type WorkLivePageData } from '../../../../shared/work'
import { displayHost } from '../../api'
import { Icon } from '../../icons'
import type { WorkFlowNodeData } from '../WorkCanvasApp'
import { WorkInlineText } from './WorkInlineText'
import { WorkNodeShell } from './WorkNodeShell'

type LivePageFlowNode = Node<WorkFlowNodeData, 'live_page'>

function formatUrlPath(rawUrl: string): string {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return rawUrl
  const path = `${parsed.pathname}${parsed.search}`
  return path === '/' ? '' : path
}

function normalizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:(?!\d+(?:[/?#]|$))/.test(trimmed)
  const defaultScheme = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(trimmed) ? 'http://' : 'https://'
  const parsed = URL.parse(hasScheme ? trimmed : `${defaultScheme}${trimmed}`)
  if (!parsed) return null
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!parsed.hostname) return null
  return parsed.toString()
}

export function LivePageNode({ data, selected }: NodeProps<LivePageFlowNode>) {
  const { workNode, isEntering, onUpdateNode, onDeleteNode } = data
  const nodeData = workNode.data as WorkLivePageData
  const validUrl = normalizeHttpUrl(nodeData.url)
  const host = validUrl ? displayHost(validUrl) : (nodeData.url.trim() || 'Invalid URL')
  const path = validUrl ? formatUrlPath(validUrl) : ''
  const [editingUrl, setEditingUrl] = useState(false)
  const [urlDraft, setUrlDraft] = useState(nodeData.url)
  const [urlError, setUrlError] = useState<string | null>(null)
  const skipUrlBlurRef = useRef(false)
  const committingUrlRef = useRef(false)
  const urlInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editingUrl) {
      setUrlDraft(nodeData.url)
      setUrlError(null)
    }
  }, [editingUrl, nodeData.url])

  useEffect(() => {
    if (!editingUrl) return
    const input = urlInputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [editingUrl])

  const commitUrl = async () => {
    const trimmed = urlDraft.trim()
    if (!trimmed) {
      skipUrlBlurRef.current = false
      setUrlError('Enter a valid http:// or https:// URL')
      return
    }
    const normalized = normalizeHttpUrl(trimmed)
    if (!normalized) {
      skipUrlBlurRef.current = false
      setUrlError('URL must use http:// or https://')
      return
    }
    if (normalized === nodeData.url) {
      setUrlError(null)
      setEditingUrl(false)
      return
    }
    if (committingUrlRef.current) return
    committingUrlRef.current = true
    try {
      const ok = await onUpdateNode({
        id: workNode.id,
        kind: 'live_page',
        title: workNode.title,
        expectedRevision: workNode.revision,
        data: { ...nodeData, url: normalized }
      })
      if (ok) {
        setUrlError(null)
        setEditingUrl(false)
      } else {
        skipUrlBlurRef.current = false
        setUrlError('Failed to save URL')
      }
    } catch {
      skipUrlBlurRef.current = false
      setUrlError('Failed to save URL')
    } finally {
      committingUrlRef.current = false
    }
  }

  return (
    <WorkNodeShell
      workNode={workNode}
      selected={selected}
      isEntering={isEntering}
      activeInstances={data.activeInstances}
      kindLabel="Live Page"
      className="work-node-live-page"
      headerActions={
        nodeData.workerId ? (
          <span className="work-worker-badge" title={nodeData.workerId}>
            Worker {nodeData.workerId}
          </span>
        ) : null
      }
      onUpdateNode={onUpdateNode}
      onDeleteNode={onDeleteNode}
    >
      {editingUrl ? (
        <>
          <input
            ref={urlInputRef}
            type="url"
            className="work-inline-url-input nodrag"
            aria-label="Edit page URL"
            aria-invalid={urlError ? true : undefined}
            placeholder="https://example.com"
            value={urlDraft}
            onChange={(event) => {
              setUrlDraft(event.target.value)
              if (urlError) setUrlError(null)
            }}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                skipUrlBlurRef.current = true
                void commitUrl()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                skipUrlBlurRef.current = true
                setUrlError(null)
                setUrlDraft(nodeData.url)
                setEditingUrl(false)
              }
            }}
            onBlur={(event) => {
              if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.work-node-delete')) {
                skipUrlBlurRef.current = false
                setUrlError(null)
                setUrlDraft(nodeData.url)
                setEditingUrl(false)
                return
              }
              if (skipUrlBlurRef.current) {
                skipUrlBlurRef.current = false
                return
              }
              void commitUrl()
            }}
          />
          {urlError ? (
            <div className="work-inline-error" role="alert">
              {urlError}
            </div>
          ) : null}
        </>
      ) : (
        <div className="work-live-url-row">
          <button
            type="button"
            className="work-live-url nodrag nowheel"
            disabled={!validUrl}
            title={validUrl ? `Open ${validUrl} in Peek` : 'Invalid URL'}
            onClick={() => {
              if (!validUrl || window.getSelection()?.toString()) return
              void window.arc.workOpenUrl(validUrl, 'peek')
            }}
          >
            <span className="work-live-url-icon" aria-hidden="true">
              <Icon name="globe" size={13} />
            </span>
            <span className="work-live-url-text">
              <span className="work-live-host">{host}</span>
              {path ? <span className="work-live-path">{path}</span> : null}
            </span>
          </button>
          <button
            type="button"
            className="work-live-url-edit nodrag"
            title="Edit URL"
            aria-label="Edit URL"
            onClick={(event) => {
              event.stopPropagation()
              skipUrlBlurRef.current = false
              setUrlError(null)
              setUrlDraft(nodeData.url)
              setEditingUrl(true)
            }}
          >
            <Icon name="pen" size={12} />
          </button>
        </div>
      )}
      <WorkInlineText
        value={nodeData.caption ?? ''}
        placeholder="Add description..."
        ariaLabel="Edit page description"
        className="work-live-caption"
        maxLength={WORK_MAX_CAPTION_CHARS}
        allowEmpty
        selected={selected}
        onCommit={(next) =>
          onUpdateNode({
            id: workNode.id,
            kind: 'live_page',
            title: workNode.title,
            expectedRevision: workNode.revision,
            data: { ...nodeData, caption: next || undefined }
          })
        }
      />

      <div className="work-node-actions">
        <button
          type="button"
          className="work-btn work-btn-primary nodrag"
          disabled={!validUrl}
          onClick={() => validUrl && void window.arc.workOpenUrl(validUrl, 'peek')}
        >
          Peek
        </button>
        <button
          type="button"
          className="work-btn nodrag"
          disabled={!validUrl}
          onClick={() => validUrl && void window.arc.workOpenUrl(validUrl, 'split')}
        >
          Split
        </button>
        <button
          type="button"
          className="work-btn nodrag"
          disabled={!validUrl}
          onClick={() => validUrl && void window.arc.workOpenUrl(validUrl, 'tab')}
        >
          New Tab
        </button>
      </div>
    </WorkNodeShell>
  )
}
