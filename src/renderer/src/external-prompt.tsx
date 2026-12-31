import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import {
  EXTERNAL_PROMPT_CARD_WIDTH,
  EXTERNAL_PROMPT_SHADOW_MARGIN,
  type ExternalPromptRequest
} from '../../shared/external-prompt'
import { arc, useAppState, useChromeTheme } from './api'
import { Icon } from './icons'
import './tokens.css'
import './external-prompt.css'

const EXIT_GRACE_MS = 185
const dimensions = {
  '--external-prompt-width': `${EXTERNAL_PROMPT_CARD_WIDTH}px`,
  '--external-prompt-margin': `${EXTERNAL_PROMPT_SHADOW_MARGIN}px`
} as CSSProperties

function ExternalPromptSheet({ req, active }: { req: ExternalPromptRequest; active: boolean }) {
  const [entered, setEntered] = useState(false)
  const [armedId, setArmedId] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [rememberId, setRememberId] = useState<string | null>(null)
  const [linkClipped, setLinkClipped] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const layout = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const url = useRef<HTMLElement>(null)
  const { id, userActivated } = req
  const armed = armedId === id
  const expanded = expandedId === id
  const canRemember = req.allowRemember && Boolean(req.site)
  const remember = canRemember && rememberId === id
  const siteLabel = req.site || 'An unknown or sandboxed page'

  useLayoutEffect(() => {
    let secondFrame = 0
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => setEntered(true))
    })
    return () => {
      cancelAnimationFrame(firstFrame)
      cancelAnimationFrame(secondFrame)
    }
  }, [])

  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setArmedId(id), userActivated ? 180 : 450)
    return () => clearTimeout(timer)
  }, [active, id, userActivated])

  useLayoutEffect(() => {
    if (!active) return
    viewport.current?.scrollTo(0, 0)
    dialog.current?.focus({ preventScroll: true })
  }, [active, id])

  useLayoutEffect(() => {
    const cardEl = layout.current
    const linkEl = url.current
    if (!active || !cardEl || !linkEl) return
    let lastHeight = 0
    const report = () => {
      if (!expanded) setLinkClipped(linkEl.scrollHeight > linkEl.clientHeight)
      // The layout wrapper measures the sheet at full size throughout its transition.
      const height = Math.ceil(cardEl.getBoundingClientRect().height) + 2 * EXTERNAL_PROMPT_SHADOW_MARGIN
      if (height === lastHeight) return
      lastHeight = height
      void arc.externalPrompt({ kind: 'size', id, height }).catch(() => {})
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(cardEl)
    return () => observer.disconnect()
  }, [active, id, expanded])

  const answer = useCallback((open: boolean) => {
    if (!active || (open && !armed)) return
    void arc.externalPrompt({ kind: 'answer', id, open, remember: open && remember }).catch(() => {})
  }, [active, armed, id, remember])

  useLayoutEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      const card = dialog.current
      if (!card || event.defaultPrevented || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        answer(false)
      } else if (event.key === 'Tab') {
        event.preventDefault()
        const controls = Array.from(card.querySelectorAll<HTMLElement>('button:enabled, input:enabled'))
        const currentIndex = controls.findIndex((control) => control === document.activeElement)
        const nextIndex = event.shiftKey
          ? (currentIndex <= 0 ? controls.length - 1 : currentIndex - 1)
          : (currentIndex + 1) % controls.length
        controls[nextIndex]?.focus()
      } else if (event.key === 'Enter' && !event.repeat && !document.activeElement?.matches('button, input')) {
        event.preventDefault()
        answer(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, answer])

  return (
    <div ref={viewport} className="external-prompt-viewport" data-side={req.side} style={dimensions}>
      <div ref={layout} className="external-prompt-layout">
        <section
          ref={dialog}
          className="external-prompt"
          data-testid="external-prompt-sheet"
          data-side={req.side}
          data-open={active && entered}
          inert={!active}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="external-prompt-title"
          aria-describedby="external-prompt-description"
          tabIndex={-1}
        >
          <div className="external-prompt-top">
            <span className="external-prompt-eyebrow">External Application</span>
            <code className="external-prompt-scheme" dir="ltr">{req.scheme}:</code>
            <button type="button" className="external-prompt-close" aria-label="Cancel" onClick={() => answer(false)}>
              <Icon name="x" size={18} />
            </button>
          </div>

          <header className="external-prompt-handoff">
            <span className="external-prompt-glyph"><Icon name="external" size={22} /></span>
            <div>
              <h1 id="external-prompt-title">Open {req.app}?</h1>
              <p id="external-prompt-description">
                <bdi>{siteLabel}</bdi> wants to hand off this link to an app on your device.
              </p>
            </div>
          </header>

          <div className="external-prompt-destination">
            <code
              ref={url}
              id="external-prompt-url"
              data-testid="external-prompt-url"
              className="external-prompt-url"
              data-expanded={expanded}
              dir="ltr"
            >
              {req.displayUrl}
            </code>
            {(req.displayUrl.length > 96 || linkClipped || expanded) && (
              <button
                type="button"
                className="external-prompt-link-toggle"
                aria-controls="external-prompt-url"
                aria-expanded={expanded}
                onClick={() => setExpandedId(expanded ? null : id)}
              >
                {expanded ? 'Hide full link' : 'Show full link'}
              </button>
            )}
          </div>

          {canRemember && (
            <label className="external-prompt-remember">
              <input
                type="checkbox"
                data-testid="external-prompt-remember"
                checked={remember}
                onChange={(event) => setRememberId(event.currentTarget.checked ? id : null)}
              />
              <span className="external-prompt-check"><Icon name="check" size={13} stroke={2.5} /></span>
              <span>Always allow <bdi>{req.site}</bdi> to open <bdi>{req.scheme}:</bdi> links</span>
            </label>
          )}

          <footer className="external-prompt-actions">
            <button type="button" data-testid="external-prompt-cancel" onClick={() => answer(false)}>Cancel</button>
            <button
              type="button"
              className="external-prompt-primary"
              data-testid="external-prompt-open"
              disabled={!armed}
              onClick={() => answer(true)}
            >
              Open {req.app}
            </button>
          </footer>
        </section>
      </div>
    </div>
  )
}

function ExternalPromptApp() {
  useChromeTheme(useAppState())
  const [{ active, visibleReq }, setRequest] = useState({ active: false, visibleReq: null as ExternalPromptRequest | null })

  useEffect(() => {
    const unsubscribe = arc.onExternalPrompt((req) => {
      setRequest((previous) => req ? { active: true, visibleReq: req } : { ...previous, active: false })
    })
    void arc.externalPrompt({ kind: 'sync' }).catch(() => {})
    return unsubscribe
  }, [])

  useEffect(() => {
    if (visibleReq) document.documentElement.dataset.appearance = visibleReq.appearance
  })

  useEffect(() => {
    if (active || !visibleReq) return
    const timer = setTimeout(() => {
      setRequest((previous) => previous.active ? previous : { active: false, visibleReq: null })
    }, EXIT_GRACE_MS)
    return () => clearTimeout(timer)
  }, [active, visibleReq])

  return visibleReq && <ExternalPromptSheet req={visibleReq} active={active} />
}

createRoot(document.getElementById('root')!).render(<ExternalPromptApp />)
