// Everything YARC runs inside a web page. In isolated worlds: the page's scripts can't see or replace them, though they share the DOM.
import type { WebContents, WebFrameMain } from 'electron'
import { PRACTICE_EVENT, PRACTICE_VIEW, type PracticeView } from '../../shared/practice'
import { isPracticeUrl } from './ui-origin'

const MEDIA_WORLD = 1099
const PICK_WORLD = 1847
const SCROLL_WORLD = 1848
const MEDIA = 'data-yarc-media'
const FLOAT = 'data-yarc-float'
/** So YARC removes only a popover attribute it added. */
const OWN_POPOVER = 'data-yarc-popover'

/** A popover sits in the top layer, outside every ancestor's transform and overflow, whatever the site's player looks like. */
const FLOAT_CSS = `
video[${FLOAT}]:popover-open {
  position: fixed !important; inset: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important;
  width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important;
  min-width: 0 !important; min-height: 0 !important; transform: none !important; translate: none !important; scale: none !important;
  object-fit: contain !important; background: #000 !important; opacity: 1 !important; visibility: visible !important;
  clip-path: none !important; filter: none !important; overflow: hidden !important;
}
video[${FLOAT}]::backdrop { background: #000 !important; }
html:has(video[${FLOAT}]) { overflow: hidden !important; }
`

const PLAYING_VIDEO = `
const playingVideo = () => {
  const area = (v) => { const r = v.getBoundingClientRect(); return r.width * r.height }
  return [...document.querySelectorAll('video')]
    .filter((v) => !v.paused && !v.ended && v.readyState >= 2 && v.videoWidth > 0 && !v.disablePictureInPicture)
    .sort((a, b) => area(b) - area(a))[0]
}
const playingMedia = () => playingVideo() || [...document.querySelectorAll('video, audio')].find((m) => !m.paused && !m.ended)
const marked = () => document.querySelector('[${MEDIA}]')
`

export interface VideoSize {
  width: number
  height: number
}

const PROBE = `(() => {${PLAYING_VIDEO}
  const media = playingMedia()
  if (!media) return null
  for (const m of document.querySelectorAll('[${MEDIA}]')) if (m !== media) m.removeAttribute('${MEDIA}')
  media.setAttribute('${MEDIA}', '')
  return media instanceof HTMLVideoElement && media === playingVideo() ? { width: media.videoWidth, height: media.videoHeight } : 'audio'
})()`

/** Pages close the popover now and then (YouTube moves its video in the DOM), so it opens again at once. */
const LIFT = `(() => {${PLAYING_VIDEO}
  const old = marked()
  const v = old instanceof HTMLVideoElement && old.isConnected ? old : playingVideo()
  if (!v) return null
  if (v !== old) { old?.removeAttribute('${MEDIA}'); v.setAttribute('${MEDIA}', '') }
  v.setAttribute('${FLOAT}', '')
  if (!v.hasAttribute('popover')) { v.setAttribute('popover', 'manual'); v.setAttribute('${OWN_POPOVER}', '') }
  if (!v.yarcKeepsOpen) {
    v.yarcKeepsOpen = true
    v.addEventListener('toggle', (e) => {
      if (e.newState !== 'closed') return
      requestAnimationFrame(() => {
        try { if (v.isConnected && v.hasAttribute('${FLOAT}') && !v.matches(':popover-open')) v.showPopover() } catch {}
      })
    })
  }
  try { if (!v.matches(':popover-open')) v.showPopover() } catch { return null }
  return { width: v.videoWidth, height: v.videoHeight }
})()`

const LOWER = `(() => {
  for (const v of document.querySelectorAll('[${FLOAT}]')) {
    try { if (v.matches(':popover-open')) v.hidePopover() } catch {}
    if (v.hasAttribute('${OWN_POPOVER}')) { v.removeAttribute('popover'); v.removeAttribute('${OWN_POPOVER}') }
    v.removeAttribute('${FLOAT}')
  }
})()`

const control = (body: string): string => `(() => {${PLAYING_VIDEO}
  const m = marked() || playingMedia()
  if (!m) return null
  ${body}
  return !m.paused
})()`

const run = <T>(wc: WebContents, code: string): Promise<T | null> => {
  if (wc.isDestroyed()) return Promise.resolve(null)
  // A user gesture, so play() is allowed after the page lost its own activation.
  return wc.executeJavaScriptInIsolatedWorld(MEDIA_WORLD, [{ code }], true).then(
    (r) => (r ?? null) as T | null,
    () => null
  )
}

/** Resolves to the key removeInsertedCSS takes. */
export const styleFloatingVideo = (wc: WebContents): Promise<string> => {
  if (wc.isDestroyed()) return Promise.resolve('')
  return wc.insertCSS(FLOAT_CSS, { cssOrigin: 'user' }).catch(() => '')
}
export const probeMedia = (wc: WebContents) => run<VideoSize | 'audio'>(wc, PROBE)
export const liftVideo = (wc: WebContents) => run<VideoSize>(wc, LIFT)
export const lowerVideo = (wc: WebContents) => run<void>(wc, LOWER)
/** Resolve to whether the media now plays (null: no media). */
export const toggleMedia = (wc: WebContents) => run<boolean>(wc, control('if (m.paused) void m.play().catch(() => {}); else m.pause()'))
export const pauseMedia = (wc: WebContents) => run<boolean>(wc, control('m.pause()'))
export const skipMedia = (wc: WebContents, seconds: number) =>
  run<boolean>(wc, control(`m.currentTime = Math.max(0, Math.min(m.duration || Infinity, m.currentTime + (${Number(seconds) || 0})))`))

export const selectedText = (wc: WebContents): Promise<string> => {
  if (wc.isDestroyed()) return Promise.resolve('')
  return wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: 'getSelection().toString()' }]).then(
    (r) => (typeof r === 'string' ? r : ''),
    () => ''
  )
}

export interface PageViewport {
  width: number
  height: number
  x: number
  y: number
}

const EMPTY_VIEWPORT: PageViewport = { width: 0, height: 0, x: 0, y: 0 }

/** `x` and `y` are the scroll position. */
export const viewportOf = (wc: WebContents): Promise<PageViewport> => {
  if (wc.isDestroyed()) return Promise.resolve({ ...EMPTY_VIEWPORT })
  return wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: '({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY })' }]).then(
    (r) => (r as PageViewport | null) ?? { ...EMPTY_VIEWPORT },
    () => ({ ...EMPTY_VIEWPORT })
  )
}

/** In the page's CSS pixels. Skips elements too small to be worth a capture or nearly as big as the page; `depth` steps out to ancestors. */
export function elementBoxAt(wc: WebContents, x: number, y: number, depth: number): Promise<{ x: number; y: number; w: number; h: number } | null> {
  if (wc.isDestroyed()) return Promise.resolve(null)
  const code = `(() => {
      const vw = innerWidth, vh = innerHeight
      const seen = []
      for (let el = document.elementFromPoint(${Number(x)}, ${Number(y)}); el && el !== document.documentElement; el = el.parentElement) {
        const r = el.getBoundingClientRect()
        const left = Math.max(0, r.left), top = Math.max(0, r.top)
        const w = Math.min(vw, r.right) - left, h = Math.min(vh, r.bottom) - top
        if (w < 24 || h < 24 || w * h > vw * vh * 0.85) continue
        const last = seen[seen.length - 1]
        if (last && Math.abs(last.w - w) < 2 && Math.abs(last.h - h) < 2) continue
        seen.push({ x: left, y: top, w, h })
      }
      return seen[Math.min(${Math.max(0, Math.floor(Number(depth) || 0))}, seen.length - 1)] ?? null
    })()`
  return wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code }]).then(
    (r) => (r ?? null) as { x: number; y: number; w: number; h: number } | null,
    () => null
  )
}

/** The page only draws what's near its viewport, so a crop of the document needs its scroll kept. */
export function holdScrollAt(wc: WebContents, x: number, y: number): Promise<void> {
  if (wc.isDestroyed()) return Promise.resolve()
  const targetX = Number(x) || 0
  const targetY = Number(y) || 0
  const code = `(() => {
    const state = globalThis.__yarcHoldScroll ?? (globalThis.__yarcHoldScroll = { x: ${targetX}, y: ${targetY}, listener: null })
    state.x = ${targetX}
    state.y = ${targetY}
    if (!state.listener) {
      state.listener = () => scrollTo(state.x, state.y)
      addEventListener('scroll', state.listener, { passive: true })
    }
    scrollTo(state.x, state.y)
  })()`
  return wc.executeJavaScriptInIsolatedWorld(SCROLL_WORLD, [{ code }]).then(
    () => undefined,
    () => undefined
  )
}

export interface ZapTarget {
  box: { x: number; y: number; width: number; height: number }
  candidates: { selector: string; count: number }[]
  alike?: { selector: string; count: number }
  label: string
  anchors: { role?: string; tag?: string; text?: string }
}

// Build tools generate class names nobody recognises, so readable names come first.
const ZAP_TARGET = (x: number, y: number, depth: number): string => `(() => {
  const chain = []
  for (let element = document.elementFromPoint(${x}, ${y}); element && element !== document.documentElement && element !== document.body; element = element.parentElement) {
    const rect = element.getBoundingClientRect()
    if (rect.width < 4 || rect.height < 4) continue
    const inner = chain[chain.length - 1]
    if (inner && Math.abs(inner.rect.width - rect.width) < 2 && Math.abs(inner.rect.height - rect.height) < 2) chain.pop()
    chain.push({ element, rect })
  }
  const hit = chain[Math.min(${depth}, chain.length - 1)]
  if (!hit) return null
  const target = hit.element
  const tag = target.localName
  const readable = (name) => /^[a-zA-Z][\\w-]{1,40}$/.test(name) && !/\\d{3,}|[0-9a-f]{6,}|^(css|sc|jsx|svelte|emotion|chakra|mui|tw)-|__[\\w-]{5,}$|^_|[a-z][A-Z][a-z]*[A-Z0-9]{2,}/.test(name)
  const count = (selector) => { try { return document.querySelectorAll(selector).length } catch { return 0 } }
  const quoted = (value) => '"' + value.replace(/["\\\\]/g, '\\\\$&') + '"'
  const named = (element) => {
    const names = []
    if (element.id && readable(element.id)) names.push('#' + CSS.escape(element.id))
    for (const attribute of ['data-testid', 'data-test', 'data-qa', 'aria-label', 'role', 'name']) {
      const value = element.getAttribute(attribute)
      if (value && value.length <= 60 && !/[\\n\\r\\f]/.test(value)) names.push(element.localName + '[' + attribute + '=' + quoted(value) + ']')
    }
    const classes = [...element.classList].filter(readable).slice(0, 3)
    if (classes.length > 1) names.push(element.localName + '.' + classes.map((name) => CSS.escape(name)).join('.'))
    for (const name of classes) names.push(element.localName + '.' + CSS.escape(name))
    return names
  }
  const place = (element) => {
    const twins = [...(element.parentElement?.children ?? [])].filter((sibling) => sibling.localName === element.localName)
    return element.localName + (twins.length > 1 ? ':nth-of-type(' + (twins.indexOf(element) + 1) + ')' : '')
  }
  const path = () => {
    const steps = []
    for (let element = target; element && element !== document.body && steps.length < 6; element = element.parentElement) {
      const known = named(element).find((selector) => count(selector) === 1)
      steps.unshift(known && element !== target ? known : place(element))
      if (known && element !== target) break
    }
    return steps.join(' > ')
  }
  const own = named(target)
  const parents = target.parentElement ? named(target.parentElement).slice(0, 2) : []
  const selectors = [...own, ...parents.flatMap((parent) => own.slice(0, 3).map((selector) => parent + ' > ' + selector)), ...parents.map((parent) => parent + ' > ' + place(target)), path(), tag]
  const candidates = [...new Set(selectors)].map((selector) => ({ selector, count: count(selector) })).filter((candidate) => candidate.count > 0 && target.matches(candidate.selector)).slice(0, 15)
  const alone = candidates.filter((candidate) => candidate.count === 1)
  const shared = candidates.filter((candidate) => candidate.count > 1 && candidate.selector !== tag).sort((one, other) => one.count - other.count)
  const text = (target.getAttribute('aria-label') || target.querySelector('h1, h2, h3, h4, strong, [role="heading"]')?.textContent || target.textContent || '').trim().replace(/\\s+/g, ' ')
  const role = target.getAttribute('role')
  const left = Math.max(0, hit.rect.left), top = Math.max(0, hit.rect.top)
  return {
    box: { x: left, y: top, width: Math.min(innerWidth, hit.rect.right) - left, height: Math.min(innerHeight, hit.rect.bottom) - top },
    candidates: [...alone, ...shared, ...candidates.filter((candidate) => candidate.selector === tag && candidate.count > 1)],
    alike: shared[0],
    label: text.slice(0, 40) || tag,
    anchors: { ...(role ? { role } : {}), tag, ...(text ? { text: text.slice(0, 40) } : {}) }
  }
})()`

export function zapTargetAt(wc: WebContents, x: number, y: number, depth: number): Promise<ZapTarget | null> {
  if (wc.isDestroyed()) return Promise.resolve(null)
  return wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: ZAP_TARGET(Number(x) || 0, Number(y) || 0, Math.max(0, Math.floor(Number(depth) || 0))) }]).then(
    (r) => (r ?? null) as ZapTarget | null,
    () => null
  )
}

/** The practice page has no preload: this is the only thing YARC says to it, and only while it is the practice page. */
export function tellPracticePage(wc: WebContents, view: PracticeView): void {
  if (wc.isDestroyed() || !isPracticeUrl(wc.getURL())) return
  void wc
    .executeJavaScript(`window.${PRACTICE_VIEW} = ${JSON.stringify(view)}; window.dispatchEvent(new CustomEvent('${PRACTICE_EVENT}', { detail: window.${PRACTICE_VIEW} }))`)
    .catch(() => {})
}

export function exitPageFullscreen(wc: WebContents): void {
  if (wc.isDestroyed()) return
  void wc.executeJavaScript('document.fullscreenElement && document.exitFullscreen().catch(() => {})', true).catch(() => {})
}

export function controlMediaAt(
  wc: WebContents,
  x: number,
  y: number,
  op: 'togglePlay' | 'toggleMute' | 'toggleLoop' | 'pip',
  opts?: { frame?: WebFrameMain | null; mediaType?: 'video' | 'audio'; srcUrl?: string }
): Promise<void> {
  if (wc.isDestroyed()) return Promise.resolve()
  const frame = opts?.frame && !opts.frame.isDestroyed() ? opts.frame : null
  const zoom = wc.getZoomFactor() || 1
  const cx = Math.round((Number(x) || 0) / zoom)
  const cy = Math.round((Number(y) || 0) / zoom)
  const action = JSON.stringify(op)
  const expectedTag = JSON.stringify(opts?.mediaType === 'video' ? 'VIDEO' : opts?.mediaType === 'audio' ? 'AUDIO' : null)
  const srcUrl = JSON.stringify(opts?.srcUrl ?? '')
  const code = `(() => {
    const expectedTag = ${expectedTag}
    const targetSrc = ${srcUrl}
    const isMatch = (node) => {
      if (!(node instanceof HTMLVideoElement || node instanceof HTMLAudioElement)) return false
      return !expectedTag || node.tagName === expectedTag
    }
    const collectFromPoint = (root, px, py, out, visited) => {
      if (!root || visited.has(root) || typeof root.elementsFromPoint !== 'function') return
      visited.add(root)
      for (const node of root.elementsFromPoint(px, py)) {
        out.push(node)
        if (node instanceof Element && node.shadowRoot) {
          collectFromPoint(node.shadowRoot, px, py, out, visited)
        }
      }
    }
    const collectAllMedia = (root, out, visited) => {
      if (!root || visited.has(root)) return
      visited.add(root)
      const selector = expectedTag === 'VIDEO' ? 'video' : expectedTag === 'AUDIO' ? 'audio' : 'video, audio'
      for (const node of root.querySelectorAll(selector)) {
        if (isMatch(node)) out.push(node)
      }
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) collectAllMedia(el.shadowRoot, out, visited)
      }
    }
    const stack = []
    collectFromPoint(document, ${cx}, ${cy}, stack, new Set())
    let el = stack.find(isMatch) ?? null
    if (!el) {
      const selector = expectedTag === 'VIDEO' ? 'video' : expectedTag === 'AUDIO' ? 'audio' : 'video, audio'
      for (const node of stack) {
        if (node instanceof Element) {
          const found = node.closest(selector) || node.querySelector(selector)
          if (isMatch(found)) {
            el = found
            break
          }
        }
      }
    }
    if (!el) {
      const all = []
      collectAllMedia(document, all, new Set())
      if (targetSrc) {
        el = all.find((m) => m.currentSrc === targetSrc || m.src === targetSrc) ?? null
      }
      if (!el) el = all[0] ?? null
    }
    if (!isMatch(el)) return
    const op = ${action}
    if (op === 'togglePlay') {
      if (el.paused) void el.play().catch(() => {})
      else el.pause()
    } else if (op === 'toggleMute') {
      el.muted = !el.muted
    } else if (op === 'toggleLoop') {
      el.loop = !el.loop
    } else if (op === 'pip' && el instanceof HTMLVideoElement) {
      if (document.pictureInPictureElement === el) void document.exitPictureInPicture().catch(() => {})
      else void el.requestPictureInPicture().catch(() => {})
    }
  })()`
  if (frame && frame !== wc.mainFrame) {
    return frame.executeJavaScript(code, true).then(
      () => undefined,
      () => undefined
    )
  }
  return run<void>(wc, code).then(() => undefined)
}

export function showDevToolsPanel(dtWc: WebContents | null | undefined, panel: 'console'): Promise<void> {
  if (!dtWc || dtWc.isDestroyed()) return Promise.resolve()
  return dtWc.executeJavaScript(`window.DevToolsAPI?.showPanel?.(${JSON.stringify(panel)})`).then(
    () => undefined,
    () => undefined
  )
}

const EXTRACT_PAGE_FAVICONS = `(() => {
  const out = []
  const seen = new Set()
  const add = (href, priority) => {
    if (typeof href !== 'string') return
    const raw = href.trim()
    if (!raw) return
    let resolved = raw
    if (!/^data:image\\//i.test(raw)) {
      try { resolved = new URL(raw, document.baseURI).href } catch { return }
      if (!/^https?:/i.test(resolved)) return
    }
    if (seen.has(resolved)) return
    seen.add(resolved)
    out.push({ url: resolved, priority })
  }
  for (const el of document.querySelectorAll('link[href]')) {
    const rel = (el.getAttribute('rel') || '').toLowerCase().split(/\\s+/).filter(Boolean)
    const isIcon = rel.includes('icon')
    const isTouch = rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')
    if (!isIcon && !isTouch) continue
    const type = (el.getAttribute('type') || '').toLowerCase()
    const sizes = (el.getAttribute('sizes') || '').toLowerCase()
    let p = isIcon ? 100 : 40
    if (type.includes('svg')) p += 30
    else if (type.includes('png')) p += 20
    if (/(?:^|\\s)(?:32x32|48x48|64x64|any)(?:\\s|$)/.test(sizes)) p += 15
    add(el.getAttribute('href'), p)
  }
  for (const meta of document.querySelectorAll('meta[name="msapplication-TileImage" i][content]')) {
    add(meta.getAttribute('content'), 30)
  }
  out.sort((a, b) => b.priority - a.priority)
  return out.slice(0, 10).map((x) => x.url)
})()`

/** Reads icon candidates from the live hydrated DOM (handles SPAs whose /favicon.ico is 404 or a legacy placeholder). */
export function extractPageFavicons(wc: WebContents): Promise<string[]> {
  if (wc.isDestroyed()) return Promise.resolve([])
  return wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: EXTRACT_PAGE_FAVICONS }]).then(
    (r) => (Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : []),
    () => []
  )
}


