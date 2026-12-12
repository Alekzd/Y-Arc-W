// Chromium's two-finger history swipe is Chrome's code, not Electron's: report the page's sideways scrolls to main, which slides the page and decides when the fingers lift.
import { ipcRenderer } from 'electron'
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
  addEventListener('wheel', onWheel, { passive: true })
  ipcRenderer.on(PAGE_IPC.swipeEnd, () => {
    if (gesture.frame) {
      cancelAnimationFrame(gesture.frame)
      gesture.frame = 0
    }
    gesture.over = true
    gesture = newGesture(lastWheelAt || performance.now(), true, SWIPE_END_GAP_MS)
  })
}

window.addEventListener('click', onAltClick, { capture: true })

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
  if (!e.isTrusted || e.ctrlKey || e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return
  lastWheelAt = e.timeStamp
  const shouldReset =
    gesture.over ||
    (gesture.decided && !gesture.step && e.timeStamp - gesture.at > gesture.gap) ||
    (!gesture.decided && e.timeStamp - gesture.at > STALE_UNDECIDED_MS)
  if (shouldReset) gesture = newGesture(e.timeStamp, false, MOMENTUM_GAP_MS)
  const g = gesture
  g.at = e.timeStamp
  g.x += e.deltaX
  g.y += e.deltaY
  if (!g.decided && Math.abs(g.x) + Math.abs(g.y) >= DECIDE_PX) {
    g.decided = true
    const toward = Math.sign(g.x)
    if (Math.abs(g.x) > Math.abs(g.y) && !canScroll(e.target, toward)) g.step = toward < 0 ? 'back' : 'forward'
  }
  if (!g.step) return
  // Chrome's rule for scroll-wheel swipes: one that turns mostly vertical is a scroll after all.
  if (Math.abs(g.y) > 1.5 * Math.abs(g.x) && Math.abs(g.y) > 30) return cancel(g)
  // After the page's own handlers: one that cancels the scroll keeps the gesture for itself.
  queueMicrotask(() => {
    if (g.over || !g.step || g !== gesture) return
    if (e.defaultPrevented) return cancel(g)
    g.frame ||= requestAnimationFrame(() => {
      g.frame = 0
      if (g.over || !g.step || g !== gesture) return
      report(g)
    })
  })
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
}

/** Whether what's under the pointer, or anything around it, can still scroll that way: then the swipe scrolls it. */
function canScroll(target: EventTarget | null, toward: number): boolean {
  const root = document.scrollingElement
  let el: Element | null = target instanceof Element ? target : target instanceof Node ? target.parentElement : root
  if (!el) el = root
  for (; el; el = el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null)) {
    const max = el.scrollWidth - el.clientWidth
    if (max < 1) continue
    const style = getComputedStyle(el)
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
