import { useMemo, type CSSProperties } from 'react'
import type { Action } from '../../shared/actions'
import { hasBookmarkUrl } from '../../shared/bookmarks'
import { paneIds } from '../../shared/split'
import { spaceCanvases } from '../../shared/tree'
import type { AppState } from '../../shared/types'
import { isDownloadsUrl, isYouTubeUrl } from '../../shared/url'
import { zoomFactorToPercent } from '../../shared/zoom'
import { activeSpace, activeTab, cx, dispatch, displayHost, isMac, shortcutLabel } from './api'
import { ExtensionBar } from './ExtensionBar'
import { Icon } from './icons'
import { getWorkAgentsByCanvas, hasExternalDrop, readDroppedTargets, WorkAgentChips } from './Sidebar'
import { useBlankWindowDrag } from './useBlankWindowDrag'

const TOP_TOOLBAR_DRAG_IGNORE = '.top-url-pill, .extension-bar, .top-toolbar-caption-spacer'

function formatUrlParts(url: string): { host: string; rest: string } | null {
  if (!url) return null
  const parsed = URL.parse(url)
  if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    const host = parsed.hostname.replace(/^www\./, '') || parsed.host
    const path = parsed.pathname === '/' && !parsed.search && !parsed.hash ? '' : parsed.pathname
    return {
      host,
      rest: `${parsed.port ? `:${parsed.port}` : ''}${path}${parsed.search}${parsed.hash}`
    }
  }
  return { host: displayHost(url), rest: '' }
}

export function TopToolbar({ state, floating }: { state: AppState; floating?: boolean }) {
  const s = state.settings
  const space = activeSpace(state)
  const profile = state.profiles.find((owner) => owner.id === space.profileId)
  const { live, url } = activeTab(state, space)
  const isWebUrl = /^https?:/.test(url)
  const bookmarked = useMemo(
    () => isWebUrl && hasBookmarkUrl(profile?.bookmarks, profile?.otherBookmarks, url),
    [isWebUrl, profile?.bookmarks, profile?.otherBookmarks, url]
  )
  const topToolbarAutoHidden = !floating && state.topToolbarRevealed !== undefined
  const blankDrag = useBlankWindowDrag({
    disabled: !!floating || state.fullscreen,
    ignoreSelector: TOP_TOOLBAR_DRAG_IGNORE
  })
  if (topToolbarAutoHidden) {
    const left = s.sidebarVisible && !s.sidebarRight ? state.layout.content.x : 0
    return (
      <>
        <div
          className="top-toolbar-hidden-anchor no-drag"
          aria-hidden="true"
          onPointerDown={blankDrag.onPointerDown}
          onDoubleClick={blankDrag.onDoubleClick}
        />
        {!isMac && !state.fullscreen ? (
          <div
            className="caption-strip no-drag"
            style={{ left, right: 0, height: state.layout.content.y }}
            onPointerDown={blankDrag.onPointerDown}
            onDoubleClick={blankDrag.onDoubleClick}
          />
        ) : null}
        {isMac && !state.fullscreen ? (
          <div
            className="drag-strip no-drag"
            onPointerDown={blankDrag.onPointerDown}
            onDoubleClick={blankDrag.onDoubleClick}
          />
        ) : null}
      </>
    )
  }
  const activeWork = space.activeItemId ? state.workCanvases?.find((canvas) => canvas.id === space.activeItemId) : undefined
  const splitWork = state.layout.splitId ? state.workCanvases?.find((canvas) => canvas.id === state.layout.splitId) : undefined
  const effectiveWork = activeWork ?? splitWork
  const activeCanvas = !activeWork && space.activeItemId ? spaceCanvases(space).find((canvas) => canvas.id === space.activeItemId) : undefined
  const workLabel = activeWork ? `Work: ${activeWork.title}` : ''
  const canvasLabel = activeCanvas ? `Canvas: ${activeCanvas.name}` : ''
  const isWorkSplit = !!effectiveWork && state.layout.splitId === effectiveWork.id && state.layout.views.length >= 2
  const isTabSplit = !effectiveWork && !!space.activeItemId && space.splits.some((sp) => paneIds(sp.root).includes(space.activeItemId!))
  const canSplitTab = !effectiveWork && !state.peek && !!live && !!space.activeItemId && !activeWork && !activeCanvas
  const urlParts = formatUrlParts(url)
  const workAgents = activeWork && !urlParts
    ? getWorkAgentsByCanvas(state.workCanvases ?? [], activeWork.id, state.clusterActivity).get(activeWork.id)
    : undefined
  const zoomPct = live ? zoomFactorToPercent(live.zoom) : 100
  const downloading = state.downloads.some((download) => download.state === 'progressing')
  const alignNavToContent = s.sidebarVisible && !s.sidebarRight
  const toggleShortcut = shortcutLabel('toggleSidebar') || (isMac ? 'Cmd+S' : 'Ctrl+S')
  const leadStyle = alignNavToContent ? ({ '--toolbar-lead-width': `${Math.max(44, s.sidebarWidth - 6)}px` } as CSSProperties) : undefined

  return (
    <header
      className={cx('top-toolbar', floating && 'floating')}
      data-testid={floating ? 'top-toolbar-floating' : undefined}
      onPointerDown={blankDrag.onPointerDown}
      onDoubleClick={blankDrag.onDoubleClick}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement | null
        if (target?.closest('input, textarea, [contenteditable="true"]')) return
        if (event.defaultPrevented) return
        event.preventDefault()
        dispatch({ type: 'topToolbarMenu' } as unknown as Action)
      }}
      onMouseEnter={floating ? () => dispatch({ type: 'command', id: 'topToolbarReveal', keepOverlay: true }) : undefined}
      onFocus={floating ? () => dispatch({ type: 'command', id: 'topToolbarPin', keepOverlay: true }) : undefined}
      onBlur={
        floating
          ? (event) => {
              const related = event.relatedTarget as Node | null
              if (
                !event.currentTarget.contains(related) &&
                !event.currentTarget.closest('.floating-top-chrome')?.contains(related) &&
                !event.currentTarget.closest('[inert]') &&
                !(related instanceof Element && related.closest('.popover, .panel.command')) &&
                !document.querySelector('.popover, .panel.command')
              ) {
                dispatch({ type: 'command', id: 'topToolbarUnpin', keepOverlay: true })
              }
            }
          : undefined
      }
    >
      <div className={cx('top-toolbar-lead', alignNavToContent && 'aligned')} style={leadStyle}>
        <button
          className="icon-btn sidebar-toggle"
          title={`Toggle sidebar (${toggleShortcut})`}
          onClick={() => dispatch({ type: 'toggleSidebar' })}
        >
          <Icon name="sidebar" size={18} />
        </button>
      </div>

      <div className="top-toolbar-nav">
        <button className="icon-btn" title="Back" disabled={!live?.canGoBack} onClick={() => dispatch({ type: 'back' })}>
          <Icon name="back" size={15} />
        </button>
        <button className="icon-btn" title="Forward" disabled={!live?.canGoForward} onClick={() => dispatch({ type: 'forward' })}>
          <Icon name="forward" size={15} />
        </button>
        <button
          className="icon-btn"
          title={live?.loading ? 'Stop' : 'Reload'}
          disabled={!live}
          onClick={(event) => dispatch(live?.loading ? { type: 'stop' } : { type: 'reload', hard: event.shiftKey })}
        >
          <Icon name={live?.loading ? 'x' : 'reload'} size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title={`Start Page (${shortcutLabel('showStart') || (isMac ? '⌘⇧H' : 'Alt+Home')})`}
          aria-label="Start Page"
          onClick={() => dispatch({ type: 'showStart' })}
        >
          <Icon name="home" size={15} />
        </button>
      </div>

      <div className="top-toolbar-center">
        <div
          className="top-url-pill"
          onDragOver={(event) => {
            if (!hasExternalDrop(event.dataTransfer)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={(event) => {
            if (!hasExternalDrop(event.dataTransfer)) return
            event.preventDefault()
            event.stopPropagation()
            for (const target of readDroppedTargets(event.dataTransfer)) {
              dispatch({ type: 'open', url: target, where: 'tab' })
            }
          }}
        >
          <button
            type="button"
            className="top-url-trigger"
            title={url || workLabel || canvasLabel || 'Search or Enter URL...'}
            onClick={() => dispatch({ type: 'command', id: 'editUrl', keepOverlay: !!floating })}
          >
            <span className="top-url-icon">
              <Icon name={isDownloadsUrl(url) ? 'download' : !urlParts && activeWork ? 'work' : !urlParts && activeCanvas ? 'canvas' : !url ? 'link' : url.startsWith('https:') ? 'lock' : 'globe'} size={13} />
            </span>

            {urlParts ? (
              <span className="top-url-text">
                <span className="top-url-host">{urlParts.host}</span>
                {urlParts.rest ? <span className="top-url-rest">{urlParts.rest}</span> : null}
              </span>
            ) : activeWork ? (
              <span className="top-url-text">
                <span className="top-url-host">{workLabel}</span>
              </span>
            ) : activeCanvas ? (
              <span className="top-url-text">
                <span className="top-url-host">{canvasLabel}</span>
              </span>
            ) : (
              <span className="top-url-placeholder">Search or Enter URL...</span>
            )}
          </button>

          {workAgents ? (
            <span className="top-url-agents" data-testid="top-url-agents">
              <WorkAgentChips agents={workAgents} />
            </span>
          ) : null}

          <div className="top-url-controls">
            {effectiveWork ? (
              <button
                type="button"
                className={cx('top-url-split', isWorkSplit && 'active')}
                title={isWorkSplit ? 'Close Work Split View' : 'Split Work Canvas with recent tab'}
                aria-pressed={isWorkSplit}
                onClick={() => dispatch({ type: 'workToggleSplit', canvasId: effectiveWork.id })}
              >
                Split
              </button>
            ) : canSplitTab ? (
              <button
                type="button"
                className={cx('top-url-split', isTabSplit && 'active')}
                title={isTabSplit ? 'Split View Options' : `Add Split View (${shortcutLabel('splitAdd') || 'Ctrl+Shift+='})`}
                aria-pressed={isTabSplit}
                onClick={(event) => {
                  if (isTabSplit && space.activeItemId) {
                    const rect = event.currentTarget.getBoundingClientRect()
                    dispatch({ type: 'splitMenu', id: space.activeItemId, x: rect.left, y: rect.bottom + 4 })
                  } else {
                    dispatch({ type: 'command', id: 'splitAdd', keepOverlay: !!floating })
                  }
                }}
              >
                Split
              </button>
            ) : null}

            {live && !state.peek && space.activeItemId && isYouTubeUrl(url) && (
              <button
                type="button"
                className={cx('top-url-split top-url-pip', state.media.floating === space.activeItemId && 'active')}
                title="Picture in Picture"
                aria-label="Picture in Picture"
                aria-pressed={state.media.floating === space.activeItemId}
                onClick={() => dispatch({ type: 'media', id: space.activeItemId!, op: 'float' })}
              >
                <Icon name="pip" size={13} />
                <span>PiP</span>
              </button>
            )}

            {live && zoomPct !== 100 ? (
              <button
                type="button"
                className="top-url-zoom"
                title="Reset zoom to 100%"
                onClick={() => dispatch({ type: 'zoom', delta: 0 })}
              >
                {zoomPct}%
              </button>
            ) : null}

            <button
              type="button"
              className={cx('icon-btn top-url-star', bookmarked && 'bookmarked')}
              title={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
              disabled={!isWebUrl}
              onClick={() => dispatch({ type: 'bookmarkToggleCurrent' })}
            >
              <Icon name={bookmarked ? 'starFilled' : 'star'} size={14} />
            </button>

            {live && state.adblockOn && isWebUrl ? (
              <button
                type="button"
                className={cx('icon-btn shield', !live.shielded && 'off')}
                title={live.shielded ? `${live.blocked} ads & trackers blocked` : 'Ads allowed on this site'}
                onClick={(event) => {
                  event.stopPropagation()
                  const { x, y, width, height } = event.currentTarget.getBoundingClientRect()
                  dispatch({ type: 'adblockPopover', anchor: { x, y, width, height } })
                }}
              >
                <Icon name="shield" size={14} />
                {live.shielded && live.blocked > 0 ? <span className="count">{live.blocked > 99 ? '99+' : live.blocked}</span> : null}
              </button>
            ) : null}

            {live && isWebUrl ? (
              <button
                type="button"
                className={cx('icon-btn bend-button', live.bends > 0 && 'on')}
                aria-label="Bends"
                title={live.bends ? `Bends on this site: ${live.bends} on${live.bendsAttention ? ', and one needs a look' : ''}` : 'Bend this site'}
                onClick={(event) => {
                  const { x, y, width, height } = event.currentTarget.getBoundingClientRect()
                  dispatch({ type: 'bend', op: 'popover', anchor: { x, y, width, height } })
                }}
              >
                <Icon name="bend" size={14} />
                {live.bendsAttention ? <span className="bend-dot" /> : null}
              </button>
            ) : null}

            {live && isWebUrl ? (
              <button
                type="button"
                className="icon-btn top-url-permissions"
                aria-label="Permissions for this site"
                title="Permissions for this site"
                onClick={() => dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sites' } })}
              >
                <Icon name="sliders" size={13} />
              </button>
            ) : null}

            {live && !state.incognito ? (
              <button
                type="button"
                className="icon-btn top-url-capture"
                aria-label="Capture…"
                title={`Capture… (${shortcutLabel('capture') || (isMac ? '⌘⇧2' : 'Ctrl+Shift+2')})`}
                onClick={() => dispatch({ type: 'command', id: 'capture' })}
              >
                <Icon name="capture" size={14} />
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="top-toolbar-right">
        <span className="extension-bar">
          <ExtensionBar state={state} profileId={space.profileId} tab={live?.wcId} alignment="bottom left" />
        </span>
        <button
          type="button"
          className={cx('icon-btn top-toolbar-downloads', downloading && 'downloading')}
          title={`Downloads (${shortcutLabel('downloads') || (isMac ? '⌘⇧J' : 'Ctrl+J')})`}
          aria-label="Downloads"
          onClick={() => dispatch({ type: 'openDownloads' })}
        >
          <Icon name="download" size={16} />
          {downloading ? <span className="download-progress-dot" /> : null}
        </button>
        {!isMac ? (
          <button
            className="icon-btn"
            title="Menu"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              dispatch({ type: 'appMenu', x: rect.left, y: rect.bottom + 4 })
            }}
          >
            <Icon name="more" size={16} />
          </button>
        ) : null}
        {!isMac && !state.fullscreen ? <div className="top-toolbar-caption-spacer" aria-hidden="true" /> : null}
      </div>
    </header>
  )
}
