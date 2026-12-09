import { useEffect, useState, type FormEvent } from 'react'
import { findBookmark, hasBookmarkUrl, normalizeBookmarkUrl, type BookmarkFolder, type BookmarkNode, type BookmarkSection } from '../../../shared/bookmarks'
import type { AppState, ID, OverlayMode } from '../../../shared/types'
import { activeTab, dispatch, displayHost } from '../api'
import { Favicon, Icon } from '../icons'
import '../top-chrome.css'

const POPOVER_WIDTH = 280
const EDITOR_WIDTH = 320
const GAP = 4
const EDGE = 8

type BookmarksPopoverMode = Extract<OverlayMode, { kind: 'bookmarks-popover' }>
type BookmarkEditorMode = Extract<OverlayMode, { kind: 'bookmark-editor' }>

export function BookmarksPopover({ state, mode, close }: { state: AppState; mode: BookmarksPopoverMode | BookmarkEditorMode; close: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close])
  if (mode.kind === 'bookmark-editor') {
    return <BookmarkEditorCard state={state} mode={mode} close={close} />
  }
  return <BookmarksListPopover state={state} mode={mode} close={close} />
}

function BookmarksListPopover({ state, mode, close }: { state: AppState; mode: BookmarksPopoverMode; close: () => void }) {
  const [path, setPath] = useState<ID[]>([])
  const [addingFolder, setAddingFolder] = useState(false)
  const [folderTitle, setFolderTitle] = useState('')

  useEffect(() => {
    setPath([])
    setAddingFolder(false)
    setFolderTitle('')
  }, [mode.section, mode.folderId])

  const profile = state.profiles.find((owner) => owner.id === mode.profileId)
  const targetSection: BookmarkSection = mode.section === 'other' ? 'other' : 'bar'
  const sectionNodes: BookmarkNode[] = targetSection === 'other' ? (profile?.otherBookmarks ?? []) : (profile?.bookmarks ?? [])

  let rootTitle = 'Bookmarks'
  let rootItems: BookmarkNode[] = sectionNodes
  if (mode.section === 'overflow') {
    rootTitle = 'More Bookmarks'
    rootItems = (profile?.bookmarks ?? []).slice(mode.overflowFrom ?? 0)
  } else if (mode.section === 'other' && !mode.folderId) {
    rootTitle = 'Other Bookmarks'
  } else if (mode.folderId) {
    const hit = findBookmark(sectionNodes, mode.folderId)
    if (hit?.node.kind === 'folder') {
      rootTitle = hit.node.title
      rootItems = hit.node.children
    }
  }

  let currentTitle = rootTitle
  let currentItems = rootItems
  let currentFolderId: ID | undefined = mode.folderId

  for (const id of path) {
    const folder = currentItems.find((item): item is BookmarkFolder => item.kind === 'folder' && item.id === id)
    if (!folder) break
    currentTitle = folder.title
    currentItems = folder.children
    currentFolderId = folder.id
  }

  const { item: activeItem, live, url: activeUrl, title: activeTitle } = activeTab(state)
  const canBookmarkCurrent =
    /^https?:/.test(activeUrl) && !hasBookmarkUrl(profile?.bookmarks, profile?.otherBookmarks, activeUrl)

  const preferRight = mode.section === 'other' || mode.section === 'overflow' || mode.anchor.x > window.innerWidth / 2
  const wantedX = preferRight ? mode.anchor.x + mode.anchor.width - POPOVER_WIDTH : mode.anchor.x
  const left = Math.max(EDGE, Math.min(wantedX, window.innerWidth - POPOVER_WIDTH - EDGE))
  const top = Math.min(mode.anchor.y + mode.anchor.height + GAP, Math.max(EDGE, window.innerHeight - 160))
  const maxHeight = Math.max(140, window.innerHeight - top - EDGE)

  const submitFolder = (event: FormEvent) => {
    event.preventDefault()
    const title = folderTitle.trim()
    if (!title) return
    dispatch({
      type: 'bookmarkAddFolder',
      profileId: mode.profileId,
      title,
      section: targetSection,
      folderId: currentFolderId
    })
    setFolderTitle('')
    setAddingFolder(false)
  }

  return (
    <>
      <div className="scrim clear" onMouseDown={close} />
      <div
        className="bookmarks-popover"
        role="dialog"
        aria-label={currentTitle}
        style={{ left, top, width: POPOVER_WIDTH, maxHeight }}
      >
        <div className="bookmarks-popover-head">
          {path.length > 0 ? (
            <button
              className="icon-btn"
              title="Back"
              onClick={() => setPath((prev) => prev.slice(0, -1))}
            >
              <Icon name="back" size={14} />
            </button>
          ) : null}
          <span className="bookmarks-popover-title">{currentTitle}</span>
        </div>

        <div className="bookmarks-popover-list">
          {currentItems.length === 0 ? (
            <div className="bookmarks-popover-empty">No bookmarks yet.</div>
          ) : (
            currentItems.map((node) =>
              node.kind === 'folder' ? (
                <button
                  key={node.id}
                  className="bookmarks-popover-row"
                  onClick={() => setPath((prev) => [...prev, node.id])}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    dispatch({ type: 'bookmarkMenu', profileId: mode.profileId, id: node.id, section: targetSection })
                  }}
                >
                  <Icon name="folder" size={14} />
                  <span className="bookmarks-popover-row-title">{node.title}</span>
                  <Icon name="chevron" size={13} />
                </button>
              ) : (
                <button
                  key={node.id}
                  className="bookmarks-popover-row"
                  title={`${node.title}\n${node.url}`}
                  onClick={(event) => {
                    dispatch({
                      type: 'open',
                      url: node.url,
                      where: event.ctrlKey || event.metaKey || event.button === 1 ? 'tab' : 'current'
                    })
                    close()
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault()
                      dispatch({ type: 'open', url: node.url, where: 'tab' })
                      close()
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    dispatch({ type: 'bookmarkMenu', profileId: mode.profileId, id: node.id, section: targetSection })
                  }}
                >
                  <Favicon url={node.url} favicon={node.favicon} className="bookmark-fav" />
                  <span className="bookmarks-popover-row-title">{node.title || displayHost(node.url)}</span>
                </button>
              )
            )
          )}
        </div>

        <div className="bookmarks-popover-line" />

        {addingFolder ? (
          <form className="bookmarks-popover-new-folder" onSubmit={submitFolder}>
            <input
              className="text-input"
              autoFocus
              placeholder="Folder name"
              value={folderTitle}
              onChange={(event) => setFolderTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setAddingFolder(false)
                  setFolderTitle('')
                }
              }}
            />
            <button type="submit" className="btn primary small" disabled={!folderTitle.trim()}>
              Add
            </button>
          </form>
        ) : (
          <>
            <button
              className="bookmarks-popover-row"
              disabled={!canBookmarkCurrent}
              onClick={() => {
                if (!canBookmarkCurrent) return
                dispatch({
                  type: 'bookmarkAdd',
                  profileId: mode.profileId,
                  title: activeTitle || displayHost(activeUrl),
                  url: activeUrl,
                  favicon: live?.favicon ?? activeItem?.favicon,
                  section: targetSection,
                  folderId: currentFolderId
                })
              }}
            >
              <Icon name="star" size={14} />
              <span className="bookmarks-popover-row-title">Bookmark Current Page</span>
            </button>
            <button className="bookmarks-popover-row" onClick={() => setAddingFolder(true)}>
              <Icon name="plus" size={14} />
              <span className="bookmarks-popover-row-title">New Folder</span>
            </button>
          </>
        )}
      </div>
    </>
  )
}

function BookmarkEditorCard({ state, mode, close }: { state: AppState; mode: BookmarkEditorMode; close: () => void }) {
  const profile = state.profiles.find((owner) => owner.id === mode.profileId)
  const existing = mode.bookmarkId
    ? (findBookmark(profile?.bookmarks ?? [], mode.bookmarkId)?.node ?? findBookmark(profile?.otherBookmarks ?? [], mode.bookmarkId)?.node)
    : undefined
  const isFolder = existing?.kind === 'folder'

  const [title, setTitle] = useState(existing?.title ?? mode.initialTitle ?? '')
  const [url, setUrl] = useState(existing?.kind === 'link' ? existing.url : (mode.initialUrl ?? ''))

  const resolvedUrl = isFolder
    ? ''
    : normalizeBookmarkUrl(url) || (!url.trim().includes('://') ? normalizeBookmarkUrl(`https://${url.trim()}`) : '')

  const canSave = isFolder ? title.trim().length > 0 : resolvedUrl.length > 0

  const alignRight = mode.anchor.x > window.innerWidth / 2
  const wantedX = alignRight ? mode.anchor.x + mode.anchor.width - EDITOR_WIDTH : mode.anchor.x
  const left = Math.max(EDGE, Math.min(wantedX, window.innerWidth - EDITOR_WIDTH - EDGE))
  const top = Math.min(mode.anchor.y + mode.anchor.height + GAP, Math.max(EDGE, window.innerHeight - 220))
  const maxHeight = Math.max(140, window.innerHeight - top - EDGE)

  const handleSave = (event: FormEvent) => {
    event.preventDefault()
    if (!canSave) return
    if (mode.bookmarkId) {
      dispatch({
        type: 'bookmarkUpdate',
        profileId: mode.profileId,
        id: mode.bookmarkId,
        title: title.trim() || resolvedUrl,
        ...(isFolder ? {} : { url: resolvedUrl })
      })
    } else {
      dispatch({
        type: 'bookmarkAdd',
        profileId: mode.profileId,
        title: title.trim() || displayHost(resolvedUrl) || resolvedUrl,
        url: resolvedUrl,
        section: mode.section,
        folderId: mode.folderId
      })
    }
    close()
  }

  return (
    <>
      <div className="scrim clear" onMouseDown={close} />
      <form className="bookmark-editor" style={{ left, top, width: EDITOR_WIDTH, maxHeight, overflowY: 'auto' }} onSubmit={handleSave}>
        <div className="bookmark-editor-title">{mode.bookmarkId ? (isFolder ? 'Edit Folder' : 'Edit Bookmark') : 'Add Bookmark'}</div>

        <label className="bookmark-editor-field">
          <span>Title</span>
          <input
            className="text-input"
            autoFocus
            value={title}
            placeholder={isFolder ? 'Folder name' : 'Bookmark title'}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        {!isFolder ? (
          <label className="bookmark-editor-field">
            <span>URL</span>
            <input
              className="text-input"
              value={url}
              placeholder="https://example.com"
              spellCheck={false}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
        ) : null}

        <div className="bookmark-editor-actions">
          {mode.bookmarkId ? (
            <button
              type="button"
              className="btn danger small"
              onClick={() => {
                dispatch({ type: 'bookmarkDelete', profileId: mode.profileId, id: mode.bookmarkId! })
                close()
              }}
            >
              Delete
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn small" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary small" disabled={!canSave}>
            Save
          </button>
        </div>
      </form>
    </>
  )
}
