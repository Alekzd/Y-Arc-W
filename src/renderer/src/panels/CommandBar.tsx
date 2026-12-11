import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { WORTH_KNOWING } from '../../../shared/get-started'
import type { CommandId } from '../../../shared/keymap'
import { matchSiteSearch, siteSearchOrigin, siteSearchUrl, type SiteSearch } from '../../../shared/site-search'
import type { AppState, OverlayMode, SearchResult } from '../../../shared/types'
import { arc, cx, dispatch, displayHost, shortcutLabel } from '../api'
import { Favicon, Icon, type IconName } from '../icons'
import './command-bar.css'

const MAX_RESULTS = 5

const PLACEHOLDER = { tab: 'Search or Enter URL…', split: 'Open in split view…', current: 'Edit URL or search…' }

const completionText = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')

const KIND_ICON: Partial<Record<SearchResult['kind'], IconName>> = {
  suggestion: 'search',
  history: 'clock',
  pastSearch: 'clock',
  command: 'command',
  url: 'globe',
  archive: 'archive',
  canvas: 'canvas',
  work: 'work'
}

const isTabResult = (result: SearchResult) => result.kind === 'tab' || result.kind === 'pinned' || result.kind === 'favorite'

export function CommandBar({ state, mode, close }: { state: AppState; mode: Extract<OverlayMode, { kind: 'command' }>; close: () => void }) {
  const [query, setQuery] = useState(mode.initial ?? '')
  const [local, setLocal] = useState<SearchResult[]>([])
  const [suggestions, setSuggestions] = useState<{ query: string; items: string[] }>({ query: '', items: [] })
  const [sel, setSel] = useState(0)
  const [suffix, setSuffix] = useState('')
  const [site, setSite] = useState<{ site: SiteSearch; backspaceRestores: string }>()
  const typing = useRef(false)
  const composing = useRef(false)
  const prevResultsLen = useRef(0)
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const target = mode.target ?? 'tab'

  useEffect(() => {
    input.current?.focus()
    if (mode.editCurrent) input.current?.select()
  }, [mode.editCurrent])

  useEffect(() => {
    if (site) return
    let alive = true
    void arc.search(query).then((found) => {
      if (!alive) return
      setLocal(found)
      setSel(0)
    })
    const suggestTimer = setTimeout(() => void arc.suggest(query).then((items) => alive && setSuggestions({ query, items })), 120)
    return () => {
      alive = false
      clearTimeout(suggestTimer)
    }
  }, [query, site])

  const results = useMemo(() => {
    if (site) {
      const words = query.trim()
      return words ? [{ kind: 'suggestion', id: 'site', title: words, subtitle: `Search ${site.site.name}`, url: siteSearchUrl(site.site, words) } satisfies SearchResult] : []
    }
    const seen = new Set(local.map((result) => result.title.toLowerCase()))
    const extra: SearchResult[] =
      suggestions.query === query
        ? suggestions.items
            .filter((suggestion) => !seen.has(suggestion.toLowerCase()))
            .map((suggestion) => ({ kind: 'suggestion', id: `sug:${suggestion}`, title: suggestion, url: suggestion, subtitle: '' }))
        : []
    const suggested = local.filter((result) => result.section).length
    return [...local, ...extra].slice(0, MAX_RESULTS + suggested)
  }, [local, suggestions, site, query])

  const tabSite = site ? undefined : matchSiteSearch(query, state.settings.customSiteSearches)

  useEffect(() => {
    const top = results[0]
    if (composing.current || site || !typing.current || !query || !top?.url || !/^https?:/i.test(top.url)) return setSuffix('')
    const shown = completionText(top.url)
    setSuffix(shown.toLowerCase().startsWith(query.toLowerCase()) ? shown.slice(query.length) : '')
  }, [results, query, site])

  useLayoutEffect(() => {
    if (suffix && !composing.current) input.current?.setSelectionRange(query.length, query.length + suffix.length)
  }, [suffix, query])

  const activeSel = results.length > 0 ? Math.max(0, Math.min(sel, results.length - 1)) : 0

  useEffect(() => {
    if (results.length === 0 || prevResultsLen.current === 0) {
      setSel(0)
    } else {
      setSel((selected) => Math.max(0, Math.min(results.length - 1, selected)))
    }
    prevResultsLen.current = results.length
  }, [results.length])

  useEffect(() => {
    listRef.current?.querySelector('.result.sel')?.scrollIntoView({ block: 'nearest' })
  }, [activeSel])

  const run = (result: SearchResult | undefined, opts: { split?: boolean; newTab?: boolean } = {}) => {
    const where = opts.newTab ? 'tab' : opts.split ? 'split' : target
    const splitAt = where === 'split' && target === 'split' ? mode.splitAt : undefined
    if (!result) {
      const url = site ? siteSearchOrigin(site.site) : query.trim() ? query : ''
      if (url) dispatch({ type: 'open', url, where, splitAt })
      return
    }
    if (isTabResult(result) && result.target) {
      close()
      dispatch(where === 'split' ? { type: 'splitWith', id: result.target, at: splitAt } : { type: 'activate', id: result.target })
      return
    }
    if (result.kind === 'command' && result.target) {
      if (result.target.startsWith('space:')) {
        close()
        dispatch({ type: 'switchSpace', id: result.target.slice(6) })
      } else dispatch({ type: 'command', id: result.target })
      return
    }
    if ((result.kind === 'canvas' || result.kind === 'work') && result.target) {
      close()
      dispatch({ type: 'activate', id: result.target })
      return
    }
    if (result.kind === 'archive' && result.target) return dispatch({ type: 'archiveRestore', id: result.target })
    dispatch({ type: 'open', url: result.url ?? result.title, where, splitAt })
  }

  const placeholder = site ? `Search ${site.site.name}…` : PLACEHOLDER[target]

  return (
    <div
      className={cx('panel command', mode.place && 'placed')}
      style={mode.place ? ({ left: mode.place.x, top: Math.max(8, mode.place.y), width: mode.place.width, '--bar-top': `${Math.max(8, mode.place.y)}px` } as CSSProperties) : undefined}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="field">
        <Icon name="search" size={18} />
        {site ? (
          <span className="site-chip">
            <Favicon url={siteSearchOrigin(site.site)} favicon={site.site.favicon} />
            {site.site.name}
          </span>
        ) : null}
        <input
          ref={input}
          value={query + suffix}
          placeholder={placeholder}
          spellCheck={false}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            composing.current = false
          }}
          onMouseDown={() => {
            typing.current = false
            if (suffix) setSuffix('')
          }}
          onChange={(event) => {
            const value = event.target.value
            typing.current = !composing.current && ((event.nativeEvent as InputEvent).inputType?.startsWith('insert') ?? false)
            const shown = query + suffix
            const typedThroughCompletion = !composing.current && typing.current && suffix && shown.toLowerCase().startsWith(value.toLowerCase())
            setSuffix(typedThroughCompletion ? shown.slice(value.length) : '')
            setQuery(value)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return
            if (event.key === 'Tab' && !event.shiftKey && tabSite) {
              event.preventDefault()
              typing.current = false
              setSite({ site: tabSite, backspaceRestores: query })
              setQuery('')
              setSuffix('')
              setSel(0)
            } else if (event.key === 'Tab' && site) {
              event.preventDefault()
            } else if (event.key === 'Tab') {
              event.preventDefault()
              typing.current = false
              if (suffix) setSuffix('')
              if (results.length) setSel((selected) => (Math.max(0, selected) + (event.shiftKey ? -1 : 1) + results.length) % results.length)
            } else if (event.key === 'Backspace' && site && !query) {
              event.preventDefault()
              typing.current = false
              setQuery(site.backspaceRestores)
              setSite(undefined)
            } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && suffix) {
              typing.current = false
              setQuery(query + suffix)
              setSuffix('')
            } else if ((event.key === 'ArrowRight' || event.key === 'End') && !event.shiftKey && suffix) {
              typing.current = false
              const accepted = query + suffix
              if (input.current?.selectionEnd === accepted.length) {
                event.preventDefault()
                setQuery(accepted)
                setSuffix('')
                input.current.setSelectionRange(accepted.length, accepted.length)
              } else {
                setSuffix('')
              }
            } else if (event.key === 'ArrowLeft' || event.key === 'Home') {
              typing.current = false
              if (suffix) setSuffix('')
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              typing.current = false
              if (suffix) setSuffix('')
              if (results.length > 0) setSel((selected) => Math.min(results.length - 1, Math.max(0, selected) + 1))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              typing.current = false
              if (suffix) setSuffix('')
              setSel((selected) => Math.max(0, selected - 1))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              run(results[activeSel], { split: event.shiftKey, newTab: event.altKey })
            } else if (event.key === 'Escape') {
              event.preventDefault()
              close()
            }
          }}
        />
        {tabSite ? (
          <span className="tab-hint">
            Search {tabSite.name} <kbd className="kbd">Tab</kbd>
          </span>
        ) : null}
        {target === 'split' ? <span className="target">Split View</span> : null}
      </div>
      {results.length > 0 ? (
        <div className="results" ref={listRef}>
          {results.map((result, index) => (
            <Fragment key={result.id}>
              {result.section && result.section !== results[index - 1]?.section ? <h2 className="section">{result.section}</h2> : null}
              <ResultRow result={result} selected={index === activeSel} activeSpaceId={state.activeSpaceId} onHover={() => setSel(index)} onClick={(event) => run(result, { split: event.shiftKey, newTab: event.altKey })} />
            </Fragment>
          ))}
        </div>
      ) : null}
      {!query && !site ? <WorthKnowing /> : null}
    </div>
  )
}

function WorthKnowing() {
  return (
    <section className="worth-knowing" aria-labelledby="worth-knowing">
      <h2 id="worth-knowing" className="section">
        Worth knowing
      </h2>
      <div className="worth-knowing-keys">
        {WORTH_KNOWING.map(({ id, label }) => (
          <span key={id} className="worth-knowing-key">
            <kbd className="kbd">{shortcutLabel(id)}</kbd>
            {label}
          </span>
        ))}
      </div>
    </section>
  )
}

function hintFor(result: SearchResult, activeSpaceId: string) {
  if (isTabResult(result)) return result.spaceId && result.spaceId !== activeSpaceId ? 'Switch to Space & Tab' : 'Switch to Tab'
  if (result.kind === 'command' && result.target && !result.target.startsWith('space:')) return shortcutLabel(result.target as CommandId)
  if (result.kind === 'canvas') return result.spaceId && result.spaceId !== activeSpaceId ? 'Switch to Space & Canvas' : 'Open Canvas'
  if (result.kind === 'work') return result.spaceId && result.spaceId !== activeSpaceId ? 'Switch to Space & Work' : 'Open Work Canvas'
  if (result.kind === 'archive') return 'Restore'
  return ''
}

function ResultRow({
  result,
  selected,
  activeSpaceId,
  onHover,
  onClick
}: {
  result: SearchResult
  selected: boolean
  activeSpaceId: string
  onHover: () => void
  onClick: (event: React.MouseEvent) => void
}) {
  const icon = KIND_ICON[result.kind]
  const hint = hintFor(result, activeSpaceId)
  const isTab = isTabResult(result)
  const subtitle = isTab ? '' : result.kind === 'history' && result.url ? `— ${displayHost(result.url)}` : result.subtitle
  return (
    <div className={cx('result', selected && 'sel')} onMouseMove={selected ? undefined : onHover} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      <span className="ico">{icon ? <Icon name={icon} /> : <Favicon url={result.url ?? ''} favicon={result.favicon} />}</span>
      <span className="text">
        <span className="t">{result.title}</span>
        {subtitle ? <span className="s">{subtitle}</span> : null}
      </span>
      {hint ? <span className="hint">{hint}</span> : null}
      {isTab ? (
        <span className="go">
          <Icon name="forward" size={14} />
        </span>
      ) : null}
    </div>
  )
}
