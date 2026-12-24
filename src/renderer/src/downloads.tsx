import { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AppState, DownloadItemInfo } from '../../shared/types'
import { arc, cx, dispatch, displayHost } from './api'
import { Icon } from './icons'
import { formatBytes, groupByDay, timeLabel } from './panels/util'
import './tokens.css'
import './downloads.css'

function downloadStatus(download: DownloadItemInfo): string {
  if (download.error) return download.error
  switch (download.state) {
    case 'progressing': {
      const progress = download.total > 0 ? `${formatBytes(download.received)} of ${formatBytes(download.total)}` : formatBytes(download.received)
      return download.paused ? `Paused (${progress})` : progress
    }
    case 'completed':
      return formatBytes(download.total || download.received)
    case 'cancelled':
      return 'Cancelled'
    case 'interrupted':
      return 'Failed'
  }
}

function canRetryDownload(download: DownloadItemInfo): boolean {
  return !download.active && (download.state === 'interrupted' || download.state === 'cancelled') && /^https?:\/\//i.test(download.url)
}

function DownloadsPage() {
  const [state, setState] = useState<AppState>()
  const [query, setQuery] = useState('')

  useEffect(() => {
    let alive = true
    void arc
      .getState()
      .then((snap) => alive && setState(snap))
      .catch(() => {})
    const off = arc.onState((snap) => alive && setState(snap))
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    const theme = state?.settings.theme ?? 'system'
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      document.documentElement.dataset.appearance = dark ? 'dark' : 'light'
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [state?.settings.theme])

  const downloads = state?.downloads ?? []
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const sorted = [...downloads].sort((a, b) => b.startedAt - a.startedAt)
    if (!q) return sorted
    return sorted.filter(
      (d) =>
        d.filename.toLowerCase().includes(q) ||
        d.url.toLowerCase().includes(q) ||
        (d.path && d.path.toLowerCase().includes(q)) ||
        (d.error && d.error.toLowerCase().includes(q))
    )
  }, [downloads, query])

  const days = useMemo(() => groupByDay(filtered, (d) => d.startedAt), [filtered])
  const anyClearable = downloads.some((d) => !d.active)

  return (
    <div className="dl-page">
      <header className="dl-header">
        <div className="dl-header-inner">
          <div className="dl-brand">
            <Icon name="download" size={20} stroke={2} />
            <h1>Downloads</h1>
          </div>
          <label className="dl-search">
            <Icon name="search" size={15} />
            <input
              type="search"
              placeholder="Search downloads"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </label>
          <div className="dl-header-actions">
            <button
              type="button"
              className="dl-btn"
              disabled={!anyClearable}
              onClick={() => dispatch({ type: 'downloadsClear' })}
            >
              Clear all
            </button>
          </div>
        </div>
      </header>

      <main className="dl-main">
        {days.length === 0 ? (
          <div className="dl-empty">
            <Icon name={query ? 'search' : 'download'} size={36} stroke={1.5} />
            <h2>{query ? 'No downloads match your search' : 'Files you download appear here'}</h2>
            {!query && <p>Downloaded files can be opened, revealed in folder, or dragged into other apps.</p>}
          </div>
        ) : (
          days.map((day) => (
            <section key={day.key} className="dl-day">
              <h2 className="dl-day-title">{day.label}</h2>
              <div className="dl-list">
                {day.items.map((download) => {
                  const done = download.state === 'completed'
                  const failed = download.state === 'interrupted' || download.state === 'cancelled' || !!download.missing
                  const hasErr = !!download.error || download.state === 'interrupted'
                  const percent = download.total > 0 ? Math.min(100, (download.received / download.total) * 100) : 0
                  const open = () => done && dispatch({ type: 'downloadOpen', id: download.id })
                  return (
                    <div
                      key={download.id}
                      className={cx('dl-card', done && !download.missing && 'clickable', failed && 'muted')}
                      data-download-id={download.id}
                      data-state={download.state}
                      title={download.path || download.url}
                      draggable={done && !download.missing}
                      onDragStart={(event) => {
                        event.preventDefault()
                        arc.dragDownload(download.id)
                      }}
                    >
                      <div className={cx('dl-icon', hasErr && 'failed')}>
                        <Icon name="download" size={18} stroke={2} />
                      </div>
                      <div className="dl-info">
                        <div className="dl-name-row">
                          {done ? (
                            <button type="button" className="dl-filename link" onClick={open}>
                              {download.filename}
                            </button>
                          ) : (
                            <span className="dl-filename">{download.filename}</span>
                          )}
                          <span className="dl-time">{timeLabel(download.startedAt)}</span>
                        </div>
                        <div className="dl-url">{displayHost(download.url) || download.url}</div>
                        {download.active && (download.state === 'progressing' || download.canResume) ? (
                          <div className="dl-progress-wrap">
                            <div className={cx('dl-progress', download.total <= 0 && 'indeterminate')}>
                              <span style={download.total > 0 ? { width: `${percent}%` } : undefined} />
                            </div>
                            <span className={cx('dl-status', hasErr && 'error')}>{downloadStatus(download)}</span>
                          </div>
                        ) : (
                          <div className={cx('dl-status', hasErr && 'error')}>{downloadStatus(download)}</div>
                        )}
                      </div>
                      <div className="dl-actions">
                        {download.active && (
                          <>
                            {download.state === 'progressing' && !download.paused ? (
                              <button
                                type="button"
                                className="dl-btn"
                                onClick={() => dispatch({ type: 'downloadOp', id: download.id, op: 'pause' })}
                              >
                                Pause
                              </button>
                            ) : download.paused || download.canResume ? (
                              <button
                                type="button"
                                className="dl-btn primary"
                                onClick={() => dispatch({ type: 'downloadOp', id: download.id, op: 'resume' })}
                              >
                                Resume
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="dl-btn"
                              onClick={() => dispatch({ type: 'downloadOp', id: download.id, op: 'cancel' })}
                            >
                              Cancel
                            </button>
                          </>
                        )}
                        {done && (
                          <>
                            <button type="button" className="dl-btn" onClick={open}>
                              Open
                            </button>
                            <button
                              type="button"
                              className="dl-btn"
                              onClick={() => dispatch({ type: 'downloadOpen', id: download.id, reveal: true })}
                            >
                              Show in folder
                            </button>
                          </>
                        )}
                        {canRetryDownload(download) && (
                          <button
                            type="button"
                            className="dl-btn primary"
                            onClick={() => dispatch({ type: 'downloadRetry', id: download.id })}
                          >
                            Retry
                          </button>
                        )}
                        {!download.active && (
                          <button
                            type="button"
                            className="dl-btn icon-only"
                            aria-label={`Remove ${download.filename}`}
                            title="Remove from list"
                            onClick={() => dispatch({ type: 'downloadRemove', id: download.id })}
                          >
                            <Icon name="close" size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))
        )}
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<DownloadsPage />)
