import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { BOOKMARK_BAR_HEIGHT, TOP_TOOLBAR_HEIGHT, type BookmarkNode } from '../../shared/bookmarks'
import type { AppState, ID } from '../../shared/types'
import { activeSpace, activeTab, cx, dispatch, displayHost } from './api'
import { Favicon, Icon } from './icons'
import { useBlankWindowDrag } from './useBlankWindowDrag'

const PAD = 8
const ITEM_GAP = 2
const OVERFLOW_BTN_WIDTH = 26
const DRAG_MIME = 'text/x-yarc-bookmark'
const BOOKMARK_BAR_DRAG_IGNORE = '.bookmark-item, .bookmark-overflow, .bookmark-other, .bookmark-add-empty'

type DropHint = { index: number; side: 'before' | 'after' }

function nodeGlyph(node: BookmarkNode) {
  if (node.kind === 'folder') return <Icon name="folder" size={14} />
  return <Favicon url={node.url} favicon={node.favicon} className="bookmark-fav" />
}

function nodeLabel(node: BookmarkNode): string {
  return node.title || (node.kind === 'link' ? displayHost(node.url) : 'Folder')
}

function dropSide(event: DragEvent<HTMLElement>): 'before' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
}

export function BookmarkBar({ state, floating }: { state: AppState; floating?: boolean }) {
  const s = state.settings
  const space = activeSpace(state)
  const profile = state.profiles.find((owner) => owner.id === space.profileId)
  const bookmarks = profile?.bookmarks ?? []
  const { url: activeUrl, title: activeTitle } = activeTab(state, space)

  const trackRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [visibleCount, setVisibleCount] = useState(bookmarks.length)
  const [dragId, setDragId] = useState<ID>()
  const [dropHint, setDropHint] = useState<DropHint>()
  const blankDrag = useBlankWindowDrag({
    disabled: !!floating || state.fullscreen || !!dragId,
    ignoreSelector: BOOKMARK_BAR_DRAG_IGNORE
  })

  const recompute = () => {
    const track = trackRef.current
    const measure = measureRef.current
    if (!track || !measure) return
    const available = track.clientWidth
    if (available <= 0) {
      setVisibleCount((prev) => (prev === 0 ? prev : 0))
      return
    }
    const children = Array.from(measure.children) as HTMLElement[]
    let used = 0
    let count = 0
    for (let i = 0; i < children.length; i++) {
      const w = children[i].offsetWidth
      const next = used + (i > 0 ? ITEM_GAP : 0) + w
      const reserve = i < children.length - 1 ? ITEM_GAP + OVERFLOW_BTN_WIDTH : 0
      if (next + reserve <= available) {
        used = next
        count = i + 1
      } else {
        break
      }
    }
    setVisibleCount((prev) => (prev === count ? prev : count))
  }

  const recomputeRef = useRef(recompute)
  recomputeRef.current = recompute

  useLayoutEffect(() => {
    recomputeRef.current()
  }, [bookmarks])

  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    let rafId: number | undefined
    const observer = new ResizeObserver(() => {
      if (rafId !== undefined) return
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        recomputeRef.current()
      })
    })
    observer.observe(track)
    return () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId)
      observer.disconnect()
    }
  }, [profile?.id])

  if (!profile) return null

  const left = floating && s.sidebarVisible ? (!s.sidebarRight ? s.sidebarWidth : 0) : s.sidebarVisible && !s.sidebarRight ? s.sidebarWidth : PAD
  const right = floating && s.sidebarVisible ? (s.sidebarRight ? s.sidebarWidth : 0) : s.sidebarVisible && s.sidebarRight ? s.sidebarWidth : PAD
  const paddingLeft = floating && s.sidebarVisible && s.sidebarRight ? PAD + 2 : undefined
  const paddingRight = floating && s.sidebarVisible && !s.sidebarRight ? PAD + 2 : undefined
  const top = s.topToolbar ? TOP_TOOLBAR_HEIGHT : Math.max(8, state.layout.content.y - BOOKMARK_BAR_HEIGHT)
  const visible = bookmarks.slice(0, visibleCount)
  const overflowing = visibleCount < bookmarks.length

  const readDraggedId = (event: DragEvent): ID => event.dataTransfer.getData(DRAG_MIME) || dragId || ''

  const handleDropAt = (event: DragEvent, targetRawIndex: number) => {
    event.preventDefault()
    event.stopPropagation()
    const id = readDraggedId(event)
    setDropHint(undefined)
    setDragId(undefined)
    if (!id) return
    const fromIndex = bookmarks.findIndex((item) => item.id === id)
    if (fromIndex < 0) return
    const toIndex = fromIndex < targetRawIndex ? targetRawIndex - 1 : targetRawIndex
    if (toIndex !== fromIndex) {
      dispatch({ type: 'bookmarkMove', profileId: profile.id, id, toIndex, section: 'bar' })
    }
  }

  return (
    <nav
      className={cx('bookmark-bar', floating && 'floating')}
      aria-label="Bookmark bar"
      style={{ top, left, right, paddingLeft, paddingRight }}
      onPointerDown={blankDrag.onPointerDown}
      onDoubleClick={blankDrag.onDoubleClick}
      onContextMenu={(event) => {
        if (event.defaultPrevented) return
        event.preventDefault()
        dispatch({ type: 'bookmarkBarMenu', profileId: profile.id })
      }}
    >
      <div
        ref={trackRef}
        className="bookmark-bar-track"
        onDragOver={(event) => {
          if (readDraggedId(event)) event.preventDefault()
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropHint(undefined)
        }}
        onDrop={(event) => handleDropAt(event, visible.length)}
      >
        <div ref={measureRef} className="bookmark-bar-measure" aria-hidden="true">
          {bookmarks.map((node) => (
            <span key={node.id} className="bookmark-item">
              <span className="bookmark-measure-glyph" />
              <span className="bookmark-item-title">{nodeLabel(node)}</span>
            </span>
          ))}
        </div>

        {bookmarks.length === 0 ? (
          <button
            className="bookmark-add-empty"
            title="Add Bookmark"
            onClick={(event) => {
              const r = event.currentTarget.getBoundingClientRect()
              dispatch({
                type: 'overlay',
                mode: {
                  kind: 'bookmark-editor',
                  profileId: profile.id,
                  section: 'bar',
                  initialTitle: activeTitle,
                  initialUrl: /^https?:/.test(activeUrl) ? activeUrl : '',
                  anchor: { x: r.x, y: r.y, width: r.width, height: r.height }
                }
              })
            }}
          >
            <Icon name="plus" size={13} />
            <span>Add Bookmark</span>
          </button>
        ) : (
          visible.map((node, index) => {
            const hintClass = dropHint?.index === index ? `drop-${dropHint.side}` : undefined
            return (
              <button
                key={node.id}
                className={cx('bookmark-item', hintClass)}
                title={node.kind === 'link' ? `${node.title}\n${node.url}` : node.title}
                draggable
                onDragStart={(event) => {
                  setDragId(node.id)
                  event.dataTransfer.setData(DRAG_MIME, node.id)
                  if (node.kind === 'link' && node.url) {
                    event.dataTransfer.setData('text/uri-list', node.url)
                    event.dataTransfer.setData('text/plain', node.url)
                  }
                  event.dataTransfer.effectAllowed = 'move'
                }}
                onDragEnd={() => {
                  setDragId(undefined)
                  setDropHint(undefined)
                }}
                onDragOver={(event) => {
                  const id = readDraggedId(event)
                  if (!id || id === node.id) return
                  event.preventDefault()
                  event.stopPropagation()
                  const side = dropSide(event)
                  if (dropHint?.index !== index || dropHint?.side !== side) setDropHint({ index, side })
                }}
                onDrop={(event) => {
                  handleDropAt(event, dropSide(event) === 'before' ? index : index + 1)
                }}
                onClick={(event) => {
                  if (node.kind === 'folder') {
                    const r = event.currentTarget.getBoundingClientRect()
                    dispatch({
                      type: 'bookmarksPopover',
                      profileId: profile.id,
                      section: 'bar',
                      folderId: node.id,
                      anchor: { x: r.x, y: r.y, width: r.width, height: r.height }
                    })
                  } else {
                    dispatch({
                      type: 'open',
                      url: node.url,
                      where: event.ctrlKey || event.metaKey ? 'tab' : 'current'
                    })
                  }
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault()
                }}
                onAuxClick={(event) => {
                  if (event.button === 1 && node.kind === 'link') {
                    event.preventDefault()
                    dispatch({ type: 'open', url: node.url, where: 'tab' })
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  dispatch({ type: 'bookmarkMenu', profileId: profile.id, id: node.id, section: 'bar' })
                }}
              >
                {nodeGlyph(node)}
                <span className="bookmark-item-title">{nodeLabel(node)}</span>
              </button>
            )
          })
        )}

        {overflowing ? (
          <button
            className="icon-btn bookmark-overflow"
            title="More bookmarks"
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            onClick={(event) => {
              const r = event.currentTarget.getBoundingClientRect()
              dispatch({
                type: 'bookmarksPopover',
                profileId: profile.id,
                section: 'overflow',
                overflowFrom: visibleCount,
                anchor: { x: r.x, y: r.y, width: r.width, height: r.height }
              })
            }}
          >
            <Icon name="chevron" size={14} />
          </button>
        ) : null}
      </div>

      <button
        className="bookmark-other"
        title="Other Bookmarks"
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
        onClick={(event) => {
          const r = event.currentTarget.getBoundingClientRect()
          dispatch({
            type: 'bookmarksPopover',
            profileId: profile.id,
            section: 'other',
            anchor: { x: r.x, y: r.y, width: r.width, height: r.height }
          })
        }}
      >
        <Icon name="folder" size={14} />
        <span>Other Bookmarks</span>
      </button>
    </nav>
  )
}
