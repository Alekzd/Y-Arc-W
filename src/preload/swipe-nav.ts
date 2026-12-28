// Chromium's two-finger history swipe is Chrome's code, not Electron's: report the page's sideways scrolls to main, which slides the page and decides when the fingers lift.
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { PAGE_IPC } from '../shared/ipc'
import { isNotchedHorizontalWheelDelta, SWIPE_WHOLE_PAGE_PX } from '../shared/swipe-math'

/** The leftover momentum a page loads into needs no lift to end: it stops by itself once packets pause. */
const INITIAL_MOMENTUM_MS = 160
/** Max gap between wheel packets that still belong to the same momentum tail after navigation/end. */
const MOMENTUM_TAIL_GAP_MS = 65
/** Pause after vertical scrolling before a fresh horizontal swipe starts cleanly. */
const VERTICAL_SWITCH_GAP_MS = 45
/** Stale sub-threshold jitter before direction is decided resets after this pause. */
const STALE_UNDECIDED_MS = 450
/** A trackpad's first events are tiny: wait for this much travel before deciding axis and scrollability. */
const DECIDE_PX = 8
/** Rolling window (ms) for computing release flick velocity (matching Zen SwipeTracker). */
const VELOCITY_WINDOW_MS = 60
/** Minimum real elapsed span (ms) before velocity contributes (prevents 0ms synthetic teleport spikes). */
const MIN_VELOCITY_SPAN_MS = 6
/** Cap physical flick velocity in whole-pages/sec (~6600 px/s). */
const MAX_VELOCITY = 12

type RejectReason = 'none' | 'vertical' | 'scrollable' | 'momentum' | 'ended'

interface VelocitySample {
  at: number
  dx: number
}

interface Gesture {
  id: number
  decided: boolean
  rejectReason: RejectReason
  step: 'back' | 'forward' | undefined
  x: number
  y: number
  startAt: number
  at: number
  vel: number
  samples: VelocitySample[]
  reported: boolean
  over: boolean
  gap: number
}

const newGesture = (at: number, decided: boolean, rejectReason: RejectReason, gap = MOMENTUM_TAIL_GAP_MS): Gesture => ({
  id: performance.timeOrigin + at,
  decided,
  rejectReason,
  step: undefined,
  x: 0,
  y: 0,
  startAt: at,
  at,
  vel: 0,
  samples: [],
  reported: false,
  over: false,
  gap
})

let pageShownAt = performance.now()
// A swipe's momentum keeps scrolling the page it lands on: ignore continuous momentum right after load.
let gesture = newGesture(pageShownAt, true, 'momentum', INITIAL_MOMENTUM_MS)
let lastWheelAt = 0

if (window === window.top) {
  addEventListener('wheel', onWheel, { capture: true, passive: true })
  ipcRenderer.on(PAGE_IPC.swipeBegin, () => {
    // Fresh physical touch-down from main: clear any prior vertical/scrollable/ended lockout immediately.
    if (gesture.decided && !gesture.step) {
      if (gesture.rejectReason === 'momentum' && performance.now() - pageShownAt < INITIAL_MOMENTUM_MS) return
      gesture = newGesture(performance.now(), false, 'none')
    }
  })
  ipcRenderer.on(PAGE_IPC.swipeEnd, (_e, endedId?: unknown) => {
    // Never let a delayed swipeEnd from an older gesture kill a newer active gesture.
    if (typeof endedId === 'number' && gesture.id !== endedId && !gesture.over && !gesture.decided) return
    gesture.over = true
    gesture = newGesture(lastWheelAt || performance.now(), true, 'ended', MOMENTUM_TAIL_GAP_MS)
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      pageShownAt = performance.now()
      gesture = newGesture(pageShownAt, true, 'momentum', INITIAL_MOMENTUM_MS)
    }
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

function shouldStartFresh(g: Gesture, e: WheelEvent): boolean {
  if (g.over) return true
  const dt = e.timeStamp - g.at
  if (!g.decided) return dt > STALE_UNDECIDED_MS
  if (g.step) return false
  if (g.rejectReason === 'momentum') {
    return dt > g.gap && performance.now() - pageShownAt >= INITIAL_MOMENTUM_MS
  }
  if (g.rejectReason === 'vertical') {
    const cleanHorizontal = Math.abs(e.deltaX) >= 4 && Math.abs(e.deltaX) > 2 * Math.abs(e.deltaY)
    return dt > VERTICAL_SWITCH_GAP_MS || (cleanHorizontal && dt >= 20)
  }
  return dt > g.gap
}

function updateVelocity(g: Gesture, at: number, dx: number): void {
  const samples = g.samples
  const prev = samples.length > 0 ? samples[samples.length - 1] : undefined
  samples.push({ at, dx })
  while (samples.length > 2 && at - samples[0].at > VELOCITY_WINDOW_MS) samples.shift()
  if (!prev) {
    g.vel = 0
    return
  }
  const dtStepSec = Math.max(0.008, (at - prev.at) / 1000)
  const stepDelta = dx - prev.dx
  const instVel = (stepDelta / SWIPE_WHOLE_PAGE_PX) / dtStepSec
  if (stepDelta < 0) {
    g.vel = Math.max(-MAX_VELOCITY, instVel)
    return
  }
  if (at - g.startAt < MIN_VELOCITY_SPAN_MS) {
    g.vel = 0
    return
  }
  const oldest = samples[0]
  const windowDtSec = Math.max(0.016, (at - oldest.at) / 1000)
  const windowVel = ((dx - oldest.dx) / SWIPE_WHOLE_PAGE_PX) / windowDtSec
  g.vel = Math.min(MAX_VELOCITY, Math.max(0, instVel, windowVel))
}

function onWheel(e: WheelEvent): void {
  if (!e.isTrusted) return
  if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) {
    if (gesture.step) cancel(gesture)
    return
  }
  lastWheelAt = e.timeStamp
  if (shouldStartFresh(gesture, e)) gesture = newGesture(e.timeStamp, false, 'none')
  const g = gesture
  g.at = e.timeStamp
  if (g.decided && !g.step) return
  // Ignore notched discrete horizontal mouse tilt-wheel clicks (exact 100/120px jumps with no prior smooth motion).
  if (!g.decided && g.x === 0 && g.y === 0 && isNotchedHorizontalWheelDelta(e.deltaX, e.deltaY)) {
    g.decided = true
    g.rejectReason = 'scrollable'
    return
  }
  g.x += e.deltaX
  g.y += e.deltaY
  if (!g.decided && Math.abs(g.x) + Math.abs(g.y) >= DECIDE_PX) {
    g.decided = true
    const toward = Math.sign(g.x)
    // Allow natural diagonal touchpad swipes (~40 deg: |x| > 1.2 * |y|) and check scrollability in actual net direction.
    if (toward !== 0 && Math.abs(g.x) > 1.2 * Math.abs(g.y)) {
      if (canScroll(e.composedPath()[0], toward)) {
        g.rejectReason = 'scrollable'
      } else {
        g.step = toward < 0 ? 'back' : 'forward'
        const initDx = g.step === 'back' ? -g.x : g.x
        g.samples.push({ at: g.startAt, dx: 0 })
        if (e.timeStamp > g.startAt) updateVelocity(g, e.timeStamp, initDx)
        else g.samples.push({ at: e.timeStamp, dx: initDx })
      }
    } else {
      g.rejectReason = 'vertical'
    }
  } else if (g.step) {
    const dx = g.step === 'back' ? -g.x : g.x
    updateVelocity(g, e.timeStamp, dx)
  }
  if (g.decided && !g.step) return
  if (Math.abs(g.y) > Math.abs(g.x) && Math.abs(g.y) > 40) return cancel(g)
  // Macrotask runs strictly after every main-world capture/target/bubble wheel listener (including preventDefault),
  // without waiting an extra animation frame (rAF) before reporting to main.
  window.setTimeout(() => {
    if (g.over || g !== gesture) return
    if (e.defaultPrevented) return cancel(g)
    if (!g.step) return
    report(g)
  }, 0)
}

let lastSent: { id: number; step: 'back' | 'forward'; dx: number; vel: number; cancelled: boolean } | undefined

function sendSwipe(id: number, step: 'back' | 'forward', dx: number, vel: number, cancelled: boolean): void {
  if (
    lastSent &&
    lastSent.id === id &&
    lastSent.step === step &&
    lastSent.dx === dx &&
    lastSent.vel === vel &&
    lastSent.cancelled === cancelled
  ) {
    return
  }
  lastSent = { id, step, dx, vel, cancelled }
  ipcRenderer.send(PAGE_IPC.swipe, lastSent)
}

function report(g: Gesture): void {
  if (g.over || !g.step || g !== gesture) return
  const dx = g.step === 'back' ? -g.x : g.x
  if (!g.reported && dx <= 0) return
  g.reported = true
  sendSwipe(g.id, g.step, dx, g.vel, false)
}

function cancel(g: Gesture): void {
  g.over = true
  if (g.reported && g.step) sendSwipe(g.id, g.step, 0, 0, true)
  g.step = undefined
  gesture = newGesture(g.at, true, 'ended', MOMENTUM_TAIL_GAP_MS)
}

/** Whether what's under the pointer, or anything around it, can still scroll that way: then the swipe scrolls it. */
function canScroll(target: EventTarget | null, toward: number): boolean {
  const root = document.scrollingElement
  let el: Element | null = target instanceof Element ? target : target instanceof Node ? target.parentElement : root
  if (!el) el = root
  for (; el; el = el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null)) {
    const style = getComputedStyle(el)
    const overflowX = style.overflowX
    const isScrollContainerX = el === root ? !/hidden|clip/.test(overflowX) : /auto|scroll|overlay/.test(overflowX)
    // overscroll-behavior-x blocks swipe nav on the root viewport or real horizontal scroll containers,
    // not on non-scrolling overflow-x:hidden layout wrappers.
    if ((el === root || isScrollContainerX) && style.overscrollBehaviorX !== 'auto') return true
    const max = el.scrollWidth - el.clientWidth
    if (max < 1) continue
    if (isScrollContainerX && scrollsToward(el, toward, max, style)) return true
  }
  return false
}

function scrollsToward(el: Element, toward: number, max: number, style: CSSStyleDeclaration): boolean {
  const left = style.direction === 'rtl' ? max + el.scrollLeft : el.scrollLeft
  return toward < 0 ? left > 0.5 : left < max - 0.5
}
