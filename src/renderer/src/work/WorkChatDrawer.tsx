import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { ID } from '../../../shared/types'
import type { WorkCanvasMessage } from '../../../shared/work'
import { cx } from '../api'
import { Icon } from '../icons'

interface WorkChatDrawerProps {
  open: boolean
  messages: WorkCanvasMessage[]
  isRunning: boolean
  hasAgentBar?: boolean
  onSync: () => Promise<void>
  onClose: () => void
  onFocusNode: (nodeId: ID) => void
}

function formatMessageTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

function roleLabel(role: WorkCanvasMessage['role']): string {
  switch (role) {
    case 'user':
      return 'User'
    case 'assistant':
      return 'Assistant'
    case 'system':
      return 'System'
  }
}

export const WorkChatDrawer = memo(function WorkChatDrawer({
  open,
  messages,
  isRunning,
  hasAgentBar,
  onSync,
  onClose,
  onFocusNode
}: WorkChatDrawerProps) {
  const [syncing, setSyncing] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const orderedMessages = useMemo(
    () =>
      [...messages].sort(
        (a, b) => a.createdAt - b.createdAt || a.updatedAt - b.updatedAt || a.id.localeCompare(b.id)
      ),
    [messages]
  )

  const lastMessage = orderedMessages.at(-1)
  const lastUpdatedAt = lastMessage?.updatedAt ?? 0
  const lastTextLen = lastMessage?.text.length ?? 0

  useEffect(() => {
    if (!open) return
    const el = listRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [open, orderedMessages.length, lastUpdatedAt, lastTextLen])

  useEffect(() => {
    return () => clearTimeout(copyTimerRef.current)
  }, [])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  if (!open) return null

  const handleSync = async () => {
    if (syncing) return
    setSyncing(true)
    try {
      await onSync()
    } finally {
      setSyncing(false)
    }
  }

  const handleCopy = (msg: WorkCanvasMessage) => {
    void navigator.clipboard.writeText(msg.text).then(
      () => {
        setCopiedId(msg.id)
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopiedId((curr) => (curr === msg.id ? null : curr)), 1500)
      },
      () => {}
    )
  }

  return (
    <aside
      className={cx('work-chat-drawer nodrag nowheel', hasAgentBar && 'has-agent-bar')}
      data-testid="work-chat-drawer"
      aria-label="Thread Log"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      <div className="work-chat-drawer-header">
        <div className="work-chat-drawer-title-wrap">
          <strong className="work-chat-drawer-title">Thread Log</strong>
          <span className="work-count-badge">{orderedMessages.length}</span>
          {isRunning ? (
            <span className="work-status-badge status-running">LIVE</span>
          ) : null}
        </div>
        <div className="work-chat-drawer-actions">
          <button
            type="button"
            className="work-btn work-btn-compact"
            data-testid="work-chat-sync"
            disabled={syncing}
            title="Sync thread messages"
            onClick={() => void handleSync()}
          >
            <Icon name="reload" size={12} />
            <span>{syncing ? 'Syncing...' : 'Sync'}</span>
          </button>
          <button
            type="button"
            className="work-node-delete"
            data-testid="work-chat-close"
            title="Close Thread Log"
            aria-label="Close Thread Log"
            onClick={onClose}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      </div>

      <div className="work-chat-drawer-body nowheel" ref={listRef}>
        {orderedMessages.length === 0 ? (
          <div className="work-chat-empty">
            <p>No thread messages recorded on this canvas yet.</p>
            <button
              type="button"
              className="work-btn work-btn-compact"
              disabled={syncing}
              onClick={() => void handleSync()}
            >
              {syncing ? 'Syncing...' : 'Sync Messages'}
            </button>
          </div>
        ) : (
          orderedMessages.map((msg) => {
            const actor = msg.instanceAlias || msg.presetLabel
            const timeLabel = formatMessageTime(msg.createdAt)
            return (
              <article
                key={msg.id}
                className={cx('work-chat-msg', `is-${msg.role}`)}
                data-testid="work-chat-message"
              >
                <header className="work-chat-msg-header">
                  <span className={cx('work-chat-role-badge', `is-${msg.role}`)}>
                    {roleLabel(msg.role)}
                  </span>
                  {actor ? (
                    <span className="work-agy-alias" title={actor}>
                      {actor}
                    </span>
                  ) : null}
                  {msg.status ? (
                    <span className={cx('work-status-badge', `status-${msg.status === 'streaming' ? 'running' : msg.status}`)}>
                      {msg.status.toUpperCase()}
                    </span>
                  ) : null}
                  {timeLabel ? <span className="work-chat-msg-time">{timeLabel}</span> : null}
                </header>

                <div className="work-chat-msg-body">{msg.text || (msg.status === 'streaming' ? '...' : '')}</div>

                <footer className="work-chat-msg-footer">
                  <button
                    type="button"
                    className="work-btn-subtle"
                    onClick={() => handleCopy(msg)}
                  >
                    <Icon name="copy" size={11} />
                    <span>{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                  </button>
                  {msg.nodeId ? (
                    <button
                      type="button"
                      className="work-btn-subtle"
                      onClick={() => onFocusNode(msg.nodeId!)}
                    >
                      <Icon name="target" size={11} />
                      <span>Objective</span>
                    </button>
                  ) : null}
                </footer>
              </article>
            )
          })
        )}
      </div>
    </aside>
  )
})
