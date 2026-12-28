// Chromium's two-finger history swipe is Chrome's code, not Electron's: report the page's sideways scrolls to main, which slides the page and decides when the fingers lift.
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

/** The leftover momentum a page loads into needs no lift to end: it stops by itself. */
const MOMENTUM_GAP_MS = 200
/** After gestureScrollEnd (swipeEnd), keep a short guard (< cancel settle 180ms) so the next swipe isn't swallowed. */
const SWIPE_END_GAP_MS = 120
/** Stale sub-threshold jitter before direction is decided resets after this pause. */
const STALE_UNDECIDED_MS = 600
/** A trackpad's first events are tiny and often vertical: wait for this much travel before deciding which way it goes. */
const DECIDE_PX = 10

interface Gesture {
  id: number
  decided: boolean
  step: 'back' | 'forward' | undefined
  x: number
  y: number
  at: number
  reported: boolean
  frame: number
  over: boolean
  gap: number
}

const newGesture = (at: number, decided: boolean, gap: number): Gesture => ({
  id: performance.timeOrigin + at,
  decided,
  step: undefined,
  x: 0,
  y: 0,
  at,
  reported: false,
  frame: 0,
  over: false,
  gap
})
// A swipe's momentum keeps scrolling the page it lands on: that's the end of a gesture already used.
let gesture = newGesture(performance.now(), true, MOMENTUM_GAP_MS)
let lastWheelAt = 0

if (window === window.top) {
  addEventListener('wheel', onWheel, { capture: true, passive: true })
  ipcRenderer.on(PAGE_IPC.swipeEnd, () => {
    if (gesture.frame) {
      cancelAnimationFrame(gesture.frame)
      gesture.frame = 0
    }
    gesture.over = true
    gesture = newGesture(lastWheelAt || performance.now(), true, SWIPE_END_GAP_MS)
  })
  installTargetUrlBubble()
}

window.addEventListener('wheel', onCtrlWheel, { capture: true, passive: true })
window.addEventListener('mouseup', onMouseSideButton, { capture: true })
window.addEventListener('click', onAltClick, { capture: true })
window.addEventListener('keydown', onPageKeyDown, { capture: true })

const PAGE_OVERRIDEABLE_CODES = new Set(['KeyF', 'KeyG', 'KeyK', 'KeyE', 'KeyM', 'KeyO', 'KeyP', 'KeyU', 'KeyS'])

function onPageKeyDown(e: KeyboardEvent): void {
  if (!e.isTrusted || e.isComposing) return
  if (e.code !== 'F6' && e.code !== 'F3' && !((e.ctrlKey || e.metaKey) && PAGE_OVERRIDEABLE_CODES.has(e.code))) return
  const payload = {
    type: 'keyDown' as const,
    key: e.key,
    code: e.code,
    control: e.ctrlKey,
    meta: e.metaKey,
    alt: e.altKey,
    shift: e.shiftKey
  }
  window.setTimeout(() => {
    ipcRenderer.send(PAGE_IPC.pageKey, { ...payload, prevented: e.defaultPrevented })
  }, 0)
}

const promptBridgeKey = '__yarc_prompt_' + Math.random().toString(36).slice(2) + '_' + Date.now().toString(36)
contextBridge.exposeInMainWorld(promptBridgeKey, (message: unknown, defaultValue: unknown) =>
  ipcRenderer.sendSync(PAGE_IPC.jsPrompt, message === undefined ? '' : String(message), defaultValue === undefined ? '' : String(defaultValue))
)
const promptGlobals = globalThis as Record<string, unknown>
if (typeof promptGlobals.__yarcInstallPrompt === 'function') {
  ;(promptGlobals.__yarcInstallPrompt as (key: string) => void)(promptBridgeKey)
  delete promptGlobals.__yarcInstallPrompt
} else {
  promptGlobals.__yarcPromptBridgeKey = promptBridgeKey
}

function onCtrlWheel(e: WheelEvent): void {
  if (!e.isTrusted || !e.ctrlKey || e.altKey || e.deltaY === 0) return
  const direction: 'in' | 'out' = e.deltaY < 0 ? 'in' : 'out'
  // Macrotask runs strictly after every capture/target/bubble listener (including page window listeners) has finished.
  window.setTimeout(() => {
    ipcRenderer.send(PAGE_IPC.wheelZoom, { dir: direction, prevented: e.defaultPrevented })
  }, 0)
}

function onMouseSideButton(e: MouseEvent): void {
  if (!e.isTrusted || e.defaultPrevented || (e.button !== 3 && e.button !== 4)) return
  const direction: 'back' | 'forward' = e.button === 3 ? 'back' : 'forward'
  const fromUrl = location.href
  const occurredAt = performance.timeOrigin + e.timeStamp
  window.setTimeout(() => {
    if (e.defaultPrevented || location.href !== fromUrl) return
    ipcRenderer.send(PAGE_IPC.mouseNav, { dir: direction, occurredAt, fromUrl: window === window.top ? fromUrl : undefined })
  }, 0)
}

function installTargetUrlBubble(): void {
  let pointerX = -1
  let pointerY = -1
  let forcedRight: boolean | undefined
  let host: HTMLDivElement | null = null
  let bubble: HTMLDivElement | null = null
  let currentUrl = ''

  const updateSide = (): void => {
    if (!bubble || !host) return
    const flipRight = typeof forcedRight === 'boolean' ? forcedRight : pointerX >= 0 && pointerX < 480 && pointerY > window.innerHeight - 48
    bubble.classList.toggle('right', flipRight)
    const zoom = webFrame.getZoomFactor() || 1
    bubble.style.transform = zoom === 1 ? '' : `scale(${1 / zoom})`
    bubble.style.transformOrigin = flipRight ? 'bottom right' : 'bottom left'
    const rootFilter = document.documentElement ? getComputedStyle(document.documentElement).filter : 'none'
    if (rootFilter && rootFilter !== 'none') {
      host.style.position = 'fixed'
      host.style.inset = 'auto'
      host.style.top = `${window.scrollY}px`
      host.style.left = `${window.scrollX}px`
      host.style.width = `${window.innerWidth}px`
      host.style.height = `${window.innerHeight}px`
    } else {
      host.style.position = 'fixed'
      host.style.top = ''
      host.style.left = ''
      host.style.width = ''
      host.style.height = ''
      host.style.inset = '0'
    }
  }

  const ensureBubble = (): HTMLDivElement | null => {
    if (!(document instanceof HTMLDocument) || !document.documentElement) return null
    const root = document.documentElement
    if (!host || !bubble) {
      host = document.createElement('div')
      host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;'
      const shadow = host.attachShadow({ mode: 'closed' })
      const style = document.createElement('style')
      style.textContent = `
        .bubble {
          position: fixed;
          bottom: 6px;
          left: 6px;
          max-width: min(460px, 50vw);
          padding: 3px 8px;
          border-radius: 6px;
          font: 11px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          color: #1f2328;
          background: rgba(246, 248, 250, 0.94);
          border: 1px solid rgba(31, 35, 40, 0.14);
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          pointer-events: none;
          opacity: 0;
          transition: opacity 120ms ease;
        }
        .bubble.visible { opacity: 1; }
        .bubble.right { left: auto; right: 8px; }
        @media (prefers-color-scheme: dark) {
          .bubble {
            color: #e6edf3;
            background: rgba(28, 31, 38, 0.94);
            border-color: rgba(240, 246, 252, 0.14);
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
          }
        }
      `
      bubble = document.createElement('div')
      bubble.className = 'bubble'
      shadow.append(style, bubble)
    }
    if (!host.isConnected) root.appendChild(host)
    return bubble
  }

  window.addEventListener(
    'pointermove',
    (e: PointerEvent) => {
      pointerX = e.clientX
      pointerY = e.clientY
      if (currentUrl) updateSide()
    },
    { passive: true }
  )

  ipcRenderer.on(PAGE_IPC.targetUrl, (_e, payload: unknown) => {
    let url = ''
    forcedRight = undefined
    if (typeof payload === 'string') {
      url = payload.trim()
    } else if (typeof payload === 'object' && payload !== null) {
      const data = payload as { url?: unknown; right?: unknown }
      if (typeof data.url === 'string') url = data.url.trim()
      if (typeof data.right === 'boolean') forcedRight = data.right
    }
    currentUrl = url
    if (!url) {
      if (bubble) bubble.classList.remove('visible')
      if (host?.isConnected) host.remove()
      return
    }
    const el = ensureBubble()
    if (!el) return
    el.textContent = url
    updateSide()
    requestAnimationFrame(() => {
      if (currentUrl === url && bubble === el) el.classList.add('visible')
    })
  })
}

const isEditableEl = (node: EventTarget | null): boolean =>
  node instanceof HTMLInputElement ||
  node instanceof HTMLTextAreaElement ||
  node instanceof HTMLSelectElement ||
  (node instanceof HTMLElement && node.isContentEditable)

function hasHref(node: HTMLAnchorElement | SVGAElement): boolean {
  return node instanceof SVGAElement ? Boolean(node.href.baseVal) : node.hasAttribute('href')
}

function findAltClickAnchor(target: EventTarget | null, path: EventTarget[]): HTMLAnchorElement | SVGAElement | null {
  let anchor: HTMLAnchorElement | SVGAElement | null = null
  if (path.length > 0) {
    for (const node of path) {
      if (isEditableEl(node)) return null
      if (!anchor && (node instanceof HTMLAnchorElement || node instanceof SVGAElement) && hasHref(node)) anchor = node
    }
    return anchor
  }
  for (let el: Element | null = target instanceof Element ? target : target instanceof Node ? target.parentElement : null; el; el = el.parentElement) {
    if (isEditableEl(el)) return null
    if (!anchor && (el instanceof HTMLAnchorElement || el instanceof SVGAElement) && hasHref(el)) anchor = el
  }
  return anchor
}

function onAltClick(event: MouseEvent): void {
  if (!event.isTrusted || event.defaultPrevented) return
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
  const path = typeof event.composedPath === 'function' ? event.composedPath() : []
  const anchor = findAltClickAnchor(event.target, path)
  if (!anchor) return
  const rawHref = anchor instanceof SVGAElement ? anchor.href.baseVal : anchor.href
  let resolved: URL
  try {
    resolved = new URL(rawHref, window.location.href)
  } catch {
    return
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return
  event.preventDefault()
  event.stopPropagation()
  ipcRenderer.send(PAGE_IPC.peekLink, resolved.href)
}

function onWheel(e: WheelEvent): void {
  if (!e.isTrusted) return
  if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) {
    if (gesture.step) cancel(gesture)
    return
  }
  lastWheelAt = e.timeStamp
  const shouldReset =
    gesture.over ||
    (gesture.decided && !gesture.step && e.timeStamp - gesture.at > gesture.gap) ||
    (!gesture.decided && e.timeStamp - gesture.at > STALE_UNDECIDED_MS)
  if (shouldReset) gesture = newGesture(e.timeStamp, false, MOMENTUM_GAP_MS)
  const g = gesture
  g.at = e.timeStamp
  if (!g.decided && e.deltaX && canScroll(e.composedPath()[0], Math.sign(e.deltaX))) g.decided = true
  g.x += e.deltaX
  g.y += e.deltaY
  if (!g.decided && Math.abs(g.x) + Math.abs(g.y) >= DECIDE_PX) {
    g.decided = true
    const toward = Math.sign(g.x)
    if (Math.abs(g.x) > 1.5 * Math.abs(g.y)) g.step = toward < 0 ? 'back' : 'forward'
  }
  if (g.decided && !g.step) return
  if (Math.abs(g.y) > Math.abs(g.x) && Math.abs(g.y) > 30) return cancel(g)
  // A window listener registered after preload can still preventDefault during bubbling.
  window.setTimeout(() => {
    if (g.over || g !== gesture) return
    if (e.defaultPrevented) return cancel(g)
    if (!g.step) return
    g.frame ||= requestAnimationFrame(() => {
      g.frame = 0
      if (g.over || !g.step || g !== gesture) return
      report(g)
    })
  }, 0)
}

let lastSent: { id: number; step: 'back' | 'forward'; dx: number; cancelled: boolean } | undefined

function sendSwipe(id: number, step: 'back' | 'forward', dx: number, cancelled: boolean): void {
  if (lastSent && lastSent.id === id && lastSent.step === step && lastSent.dx === dx && lastSent.cancelled === cancelled) return
  lastSent = { id, step, dx, cancelled }
  ipcRenderer.send(PAGE_IPC.swipe, lastSent)
}

function report(g: Gesture): void {
  if (g.over || !g.step || g !== gesture) return
  const dx = g.step === 'back' ? -g.x : g.x
  if (!g.reported && dx <= 0) return
  g.reported = true
  sendSwipe(g.id, g.step, dx, false)
}

function cancel(g: Gesture): void {
  if (g.frame) {
    cancelAnimationFrame(g.frame)
    g.frame = 0
  }
  g.over = true
  if (g.reported && g.step) sendSwipe(g.id, g.step, 0, true)
  g.step = undefined
  gesture = newGesture(g.at, true, MOMENTUM_GAP_MS)
}

/** Whether what's under the pointer, or anything around it, can still scroll that way: then the swipe scrolls it. */
function canScroll(target: EventTarget | null, toward: number): boolean {
  const root = document.scrollingElement
  let el: Element | null = target instanceof Element ? target : target instanceof Node ? target.parentElement : root
  if (!el) el = root
  for (; el; el = el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null)) {
    const max = el.scrollWidth - el.clientWidth
    const style = getComputedStyle(el)
    if ((el === root || /auto|scroll|hidden|overlay/.test(style.overflowX)) && style.overscrollBehaviorX !== 'auto') return true
    if (max < 1) continue
    const overflowX = style.overflowX
    const scrollable = el === root ? !/hidden|clip/.test(overflowX) : /auto|scroll|overlay/.test(overflowX)
    if (scrollable && scrollsToward(el, toward, max, style)) return true
  }
  return false
}

function scrollsToward(el: Element, toward: number, max: number, style: CSSStyleDeclaration): boolean {
  const left = style.direction === 'rtl' ? max + el.scrollLeft : el.scrollLeft
  return toward < 0 ? left > 0.5 : left < max - 0.5
}
