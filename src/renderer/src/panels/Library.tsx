import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { AppState, DownloadItemInfo } from '../../../shared/types'
import { arc, cx, dispatch, displayHost } from '../api'
import { Favicon, Icon, type IconName } from '../icons'
import { Empty, ListHead, Pane, Rows, SearchField } from './library-controls'
import { Bends } from './LibraryBends'
import { History } from './LibraryHistory'
import { countPinned, formatBytes, groupByDay, timeLabel } from './util'
import './panels.css'
import './settings.css'
import './library.css'

type Tab = 'archive' | 'history' | 'downloads' | 'spaces' | 'bends'

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'archive', label: 'Archive', icon: 'archive' },
  { id: 'history', label: 'History', icon: 'clock' },
  { id: 'downloads', label: 'Downloads', icon: 'download' },
  { id: 'spaces', label: 'Spaces', icon: 'sidebar' },
  { id: 'bends', label: 'Bends', icon: 'bend' }
]

export function Library({ state, close, initialTab }: { state: AppState; close: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'archive')
  useEffect(() => {
    if (initialTab) setTab(initialTab)
  }, [initialTab])
  const counts: Partial<Record<Tab, number>> = { archive: state.archive.length, downloads: state.downloads.length, spaces: state.spaces.length, bends: state.bends?.rows?.length }
  const arrowed = useRef(false)
  const onNavKey = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const next = TABS[(TABS.findIndex((entry) => entry.id === tab) + (event.key === 'ArrowDown' ? 1 : TABS.length - 1)) % TABS.length]
    arrowed.current = true
    setTab(next.id)
  }
  // After the list's search field took the keyboard as it mounted, so the next arrow key still moves between lists.
  useEffect(() => {
    if (arrowed.current) document.getElementById(`lib-tab-${tab}`)?.focus()
    arrowed.current = false
  }, [tab])
  return (
    <div className="panel sheet settings library">
      <nav className="set-nav" role="tablist" aria-orientation="vertical" aria-label="Library" onKeyDown={onNavKey}>
        <div className="set-nav-title">Library</div>
        {TABS.map((entry) => (
          <button
            key={entry.id}
            id={`lib-tab-${entry.id}`}
            role="tab"
            aria-selected={tab === entry.id}
            tabIndex={tab === entry.id ? 0 : -1}
            className="set-nav-item"
            onClick={() => setTab(entry.id)}
          >
            <span className="set-nav-icon">
              <Icon name={entry.icon} size={15} stroke={2} />
            </span>
            {entry.label}
            {!!counts[entry.id] && <span className="lib-count">{counts[entry.id]}</span>}
          </button>
        ))}
      </nav>
      <section className="set-main" role="tabpanel" aria-labelledby={`lib-tab-${tab}`} key={tab}>
        {tab === 'archive' && <Archive state={state} close={close} />}
        {tab === 'history' && <History state={state} close={close} />}
        {tab === 'downloads' && <Downloads state={state} close={close} />}
        {tab === 'spaces' && <Spaces state={state} close={close} />}
        {tab === 'bends' && <Bends state={state} close={close} />}
      </section>
    </div>
  )
}

function Archive({ state, close }: { state: AppState; close: () => void }) {
  const [query, setQuery] = useState('')
  const spaces = useMemo(() => new Map(state.spaces.map((space) => [space.id, space])), [state.spaces])
  const days = useMemo(() => {
    const wanted = query.trim().toLowerCase()
    const matching = state.archive
      .filter((tab) => !wanted || tab.title.toLowerCase().includes(wanted) || tab.url.toLowerCase().includes(wanted))
      .sort((one, other) => other.archivedAt - one.archivedAt)
    return groupByDay(matching, (tab) => tab.archivedAt)
  }, [state.archive, query])
  const clear = () => {
    if (window.confirm('Clear the archive? Archived tabs from every space will be removed. This can’t be undone.')) dispatch({ type: 'archiveClear' })
  }
  return (
    <Pane
      title="Archive"
      close={close}
      actions={
        <button className="btn" onClick={clear} disabled={state.archive.length === 0}>
          Clear Archive…
        </button>
      }
      head={
        <ListHead>
          <SearchField placeholder="Search archived tabs" value={query} onChange={setQuery} />
        </ListHead>
      }
    >
      {days.length === 0 &&
        (query ? (
          <Empty icon="search" title="No archived tabs match" />
        ) : (
          <Empty icon="archive" title="Nothing archived yet">
            Tabs you close, and Today tabs you leave untouched, wait here to be opened again.
          </Empty>
        ))}
      {days.map((day) => (
        <Rows key={day.key} title={day.label}>
          {day.items.map((tab) => {
            const space = spaces.get(tab.spaceId)
            const restore = () => dispatch({ type: 'archiveRestore', id: tab.id })
            return (
              <div
                key={tab.id}
                className="lib-row click"
                role="link"
                tabIndex={0}
                title={tab.url}
                onClick={restore}
                onKeyDown={(event) => event.key === 'Enter' && restore()}
              >
                <time>{timeLabel(tab.archivedAt)}</time>
                <Favicon url={tab.url} favicon={tab.favicon} />
                <span className="lib-title">
                  {tab.title || tab.url}
                  <small>{displayHost(tab.url)}</small>
                </span>
                {space && state.spaces.length > 1 && (
                  <span className="lib-chip" title={`Closed in ${space.name}`}>
                    <span className="lib-dot" style={{ background: space.color }} />
                    <span>{space.name}</span>
                  </span>
                )}
              </div>
            )
          })}
        </Rows>
      ))}
    </Pane>
  )
}

function downloadStatus(download: DownloadItemInfo): string {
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

function Downloads({ state, close }: { state: AppState; close: () => void }) {
  const downloads = useMemo(() => [...state.downloads].sort((one, other) => other.startedAt - one.startedAt), [state.downloads])
  const anyDone = downloads.some((download) => download.state !== 'progressing')
  return (
    <Pane
      title="Downloads"
      summary="since YARC opened"
      close={close}
      actions={
        <button className="btn" disabled={!anyDone} onClick={() => dispatch({ type: 'downloadsClear' })}>
          Clear List
        </button>
      }
    >
      {downloads.length === 0 && (
        <Empty icon="download" title="No downloads yet">
          Files you download show up here, ready to open or drag out.
        </Empty>
      )}
      {downloads.length > 0 && (
        <Rows>
          {downloads.map((download) => {
            const done = download.state === 'completed'
            const percent = download.total > 0 ? Math.min(100, (download.received / download.total) * 100) : 0
            const open = () => done && dispatch({ type: 'downloadOpen', id: download.id })
            return (
              <div
                key={download.id}
                className={cx('lib-row tall', done && 'click')}
                role={done ? 'link' : undefined}
                tabIndex={done ? 0 : undefined}
                title={download.path || download.url}
                draggable={done}
                onDragStart={(event) => {
                  event.preventDefault()
                  arc.dragDownload(download.id)
                }}
                onClick={open}
                onKeyDown={(event) => event.key === 'Enter' && event.target === event.currentTarget && open()}
              >
                <span className={cx('lib-tile', download.state === 'interrupted' && 'failed')}>
                  <Icon name="download" size={15} stroke={2} />
                </span>
                <span className="lib-text">
                  <span className="lib-title">{download.filename}</span>
                  {download.state === 'progressing' ? (
                    <span className={cx('progress', download.total <= 0 && 'indeterminate')}>
                      <span style={download.total > 0 ? { width: `${percent}%` } : undefined} />
                    </span>
                  ) : (
                    <small>{displayHost(download.url)}</small>
                  )}
                </span>
                <span className="lib-meta">{downloadStatus(download)}</span>
                {download.active && (
                  <>
                    {download.state === 'progressing' && !download.paused ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={(event) => {
                          event.stopPropagation()
                          dispatch({ type: 'downloadOp', id: download.id, op: 'pause' })
                        }}
                      >
                        Pause
                      </button>
                    ) : download.paused || download.canResume ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={(event) => {
                          event.stopPropagation()
                          dispatch({ type: 'downloadOp', id: download.id, op: 'resume' })
                        }}
                      >
                        Resume
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn"
                      onClick={(event) => {
                        event.stopPropagation()
                        dispatch({ type: 'downloadOp', id: download.id, op: 'cancel' })
                      }}
                    >
                      Cancel
                    </button>
                  </>
                )}
                {done && (
                  <button
                    className="btn"
                    onClick={(event) => {
                      event.stopPropagation()
                      dispatch({ type: 'downloadOpen', id: download.id, reveal: true })
                    }}
                  >
                    Show in Folder
                  </button>
                )}
              </div>
            )
          })}
        </Rows>
      )}
    </Pane>
  )
}

function Spaces({ state, close }: { state: AppState; close: () => void }) {
  const profiles = useMemo(() => new Map(state.profiles.map((profile) => [profile.id, profile.name])), [state.profiles])
  return (
    <Pane
      title="Spaces"
      close={close}
      actions={
        <button className="btn primary" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })}>
          New Space
        </button>
      }
    >
      <Rows>
        {state.spaces.map((space) => {
          const current = space.id === state.activeSpaceId
          const pinned = countPinned(space.pinned)
          const switchTo = () => {
            dispatch({ type: 'switchSpace', id: space.id })
            close()
          }
          return (
            <div
              key={space.id}
              className="lib-row tall click"
              role="link"
              tabIndex={0}
              onClick={switchTo}
              onKeyDown={(event) => event.key === 'Enter' && event.target === event.currentTarget && switchTo()}
            >
              <span className="lib-tile space" style={{ background: `color-mix(in oklab, ${space.color} 22%, transparent)` }}>
                {space.emoji ? space.emoji : <span className="lib-dot" style={{ background: space.color }} />}
              </span>
              <span className="lib-text">
                <span className="lib-title">{space.name}</span>
                <small>
                  {profiles.get(space.profileId) ?? 'Unknown profile'} · {pinned} pinned · {space.today.length} today
                </small>
              </span>
              {current && <span className="lib-chip current">Current</span>}
              <button
                className="btn"
                onClick={(event) => {
                  event.stopPropagation()
                  dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: space.id } })
                }}
              >
                Edit
              </button>
            </div>
          )
        })}
      </Rows>
    </Pane>
  )
}
