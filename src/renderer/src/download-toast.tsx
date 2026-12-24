import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { DownloadToastItem, DownloadToastState } from '../../shared/download-toast'
import { arc, cx } from './api'
import { Icon } from './icons'
import { formatBytes } from './panels/util'
import './tokens.css'
import './download-toast.css'

function subtitle(item: DownloadToastItem): string {
  if (item.state === 'progressing') {
    const prog = item.total > 0 ? `${formatBytes(item.received)} of ${formatBytes(item.total)}` : formatBytes(item.received)
    return item.paused ? `Paused (${prog})` : prog
  }
  if (item.state === 'completed') {
    const size = item.total || item.received
    return size > 0 ? `${item.message} · ${formatBytes(size)}` : item.message
  }
  return item.message
}

function DownloadToastApp() {
  const [state, setState] = useState<DownloadToastState>({ items: [], appearance: 'dark' })
  const stackRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const off = arc.onDownloadToast((next) => setState(next))
    void arc.downloadToast({ kind: 'sync' }).catch(() => {})
    return off
  }, [])

  useEffect(() => {
    document.documentElement.dataset.appearance = state.appearance
  }, [state.appearance])

  useLayoutEffect(() => {
    const el = stackRef.current
    if (!el) return
    const report = () => {
      const rect = el.getBoundingClientRect()
      const measuredHeight = Math.max(rect.height, el.scrollHeight)
      const height = state.items.length === 0 ? 0 : Math.ceil(measuredHeight + 8)
      const width = Math.ceil(Math.max(352, rect.width + 8))
      void arc.downloadToast({ kind: 'size', width, height }).catch(() => {})
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => observer.disconnect()
  }, [state.items])

  if (state.items.length === 0) return <div ref={stackRef} className="dl-toast-stack" />

  return (
    <div
      ref={stackRef}
      className="dl-toast-stack"
      onMouseEnter={() => void arc.downloadToast({ kind: 'hover', hovered: true }).catch(() => {})}
      onMouseLeave={() => void arc.downloadToast({ kind: 'hover', hovered: false }).catch(() => {})}
    >
      {state.items.map((item) => {
        const isErr = item.state === 'error' || item.state === 'interrupted' || item.state === 'blocked'
        const isCancelled = item.state === 'cancelled'
        const percent = item.total > 0 ? Math.min(100, (item.received / item.total) * 100) : 0
        return (
          <div
            key={item.id}
            className={cx('dl-toast-card', isErr && 'is-error', isCancelled && 'is-cancelled', item.state === 'completed' && 'is-done')}
            role={isErr ? 'alert' : 'status'}
            data-download-id={item.id}
            data-state={item.state}
          >
            <div className="dl-toast-top">
              <div className={cx('dl-toast-badge', isErr && 'is-error')}>
                <Icon name="download" size={15} stroke={2} />
              </div>
              <div className="dl-toast-copy">
                <div className="dl-toast-filename" title={item.filename}>
                  {item.filename}
                </div>
                <div className={cx('dl-toast-msg', isErr && 'is-error')}>{subtitle(item)}</div>
              </div>
              <button
                type="button"
                className="dl-toast-close"
                aria-label="Dismiss notification"
                onClick={() => void arc.downloadToast({ kind: 'dismiss', id: item.id }).catch(() => {})}
              >
                <Icon name="close" size={12} />
              </button>
            </div>

            {item.state === 'progressing' && (
              <div className={cx('dl-toast-bar', item.total <= 0 && 'indeterminate')}>
                <span style={item.total > 0 ? { width: `${percent}%` } : undefined} />
              </div>
            )}

            <div className="dl-toast-actions">
              {(item.state === 'progressing' || (item.state === 'interrupted' && item.canResume)) && (
                <>
                  {item.state === 'progressing' && !item.paused ? (
                    <button
                      type="button"
                      className="dl-toast-btn"
                      onClick={() => void arc.downloadToast({ kind: 'op', id: item.id, op: 'pause' }).catch(() => {})}
                    >
                      Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="dl-toast-btn primary"
                      onClick={() => void arc.downloadToast({ kind: 'op', id: item.id, op: 'resume' }).catch(() => {})}
                    >
                      Resume
                    </button>
                  )}
                  <button
                    type="button"
                    className="dl-toast-btn"
                    onClick={() => void arc.downloadToast({ kind: 'op', id: item.id, op: 'cancel' }).catch(() => {})}
                  >
                    Cancel
                  </button>
                </>
              )}
              {item.canOpen && (
                <button
                  type="button"
                  className="dl-toast-btn primary"
                  onClick={() => void arc.downloadToast({ kind: 'open', id: item.id }).catch(() => {})}
                >
                  Open
                </button>
              )}
              {item.canReveal && (
                <button
                  type="button"
                  className="dl-toast-btn"
                  onClick={() => void arc.downloadToast({ kind: 'open', id: item.id, reveal: true }).catch(() => {})}
                >
                  Show in folder
                </button>
              )}
              {item.canRetry && (
                <button
                  type="button"
                  className="dl-toast-btn primary"
                  onClick={() => void arc.downloadToast({ kind: 'retry', id: item.id }).catch(() => {})}
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                className="dl-toast-btn ghost"
                onClick={() => void arc.downloadToast({ kind: 'openDownloads' }).catch(() => {})}
              >
                Downloads
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<DownloadToastApp />)
