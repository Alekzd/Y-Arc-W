import { app, systemPreferences, type Session, type WebContents } from 'electron'
import { join } from 'node:path'
import { PAGE_IPC } from '../../shared/ipc'
import { onPage } from './page-ipc'

const PRELOAD = join(__dirname, '../preload/swipe-nav.js')
/** Letting go past this goes back or forward: Chrome's threshold for scroll-wheel swipes. */
const COMMIT_PX = 200
/** At the commit point the page has uncovered half of the 140-point shield behind it, as far as Chrome's comes in. */
const SLIDE = 70 / COMMIT_PX
const COMMIT_SETTLE_MS = 110
// Windows can emit a scroll end per wheel packet, even before its renderer IPC arrives.
const END_GAP_MS = 85
const WHEEL_IDLE_MS = 210
const STALE_SCROLL_MS = 4000

export type SwipeStep = 'back' | 'forward'

/** Draws a swipe in progress; a page it doesn't show (Peek, a Little Window) still goes, just without the slide. */
export interface SwipeStage {
  historyAction(page: WebContents, step: SwipeStep): (() => void) | undefined
  /** `progress` reaches 1 where letting go goes. */
  show(page: WebContents, step: SwipeStep, offset: number, progress: number): void
  /** Returns true if a visible settle animation will run and invoke `onDone` when finished; false if nothing is sliding. */
  hide(page: WebContents, opts?: { durationMs?: number; onDone?: () => void }): boolean
}

interface SwipeReport {
  id: number
  step: SwipeStep
  dx: number
  /** The page saw the swipe turn into a scroll after all. */
  cancelled: boolean
}

interface Scroll {
  timer?: ReturnType<typeof setTimeout>
  native: boolean
}

let stage: SwipeStage | undefined
const swiping = new WeakMap<WebContents, SwipeReport>()
const ended = new WeakMap<WebContents, number>()
const watched = new WeakSet<WebContents>()
const watchedSessions = new WeakSet<Session>()
const scrolling = new WeakMap<WebContents, Scroll>()
const settling = new WeakMap<WebContents, SwipeReport>()
const nonPrecise = new WeakSet<WebContents>()
const pinching = new WeakSet<WebContents>()
const pinchEndedAt = new WeakMap<WebContents, number>()
const lastDiscreteWheelAt = new WeakMap<WebContents, number>()
const lastPreciseWheelAt = new WeakMap<WebContents, number>()
let listening = false

export function isPinchZoomActive(wc: WebContents): boolean {
  const now = Date.now()
  const discreteAt = lastDiscreteWheelAt.get(wc) ?? 0
  const preciseAt = lastPreciseWheelAt.get(wc) ?? 0
  if (preciseAt >= discreteAt && now - preciseAt < 120) return true
  if (discreteAt > preciseAt && now - discreteAt < 120) return false
  return pinching.has(wc) || now - (pinchEndedAt.get(wc) ?? 0) < 250
}

export function setSwipeStage(s: SwipeStage): void {
  stage = s
}

export function abortSwipe(page: WebContents): void {
  const scroll = scrolling.get(page)
  clearTimeout(scroll?.timer)
  scrolling.delete(page)
  const r = swiping.get(page) ?? settling.get(page)
  if (!r && !scroll) return
  swiping.delete(page)
  settling.delete(page)
  if (r) {
    ended.set(page, r.id)
    stage?.hide(page, { durationMs: 0 })
  }
  if (!page.isDestroyed()) page.send(PAGE_IPC.swipeEnd)
}

export function stepHistory(page: WebContents, step: SwipeStep): void {
  if (page.isDestroyed()) return
  abortSwipe(page)
  const history = page.navigationHistory
  if (step === 'back' && history.canGoBack()) history.goBack()
  if (step === 'forward' && history.canGoForward()) history.goForward()
}

function slideOffset(dx: number): number {
  if (dx <= 0) return 0
  if (dx <= COMMIT_PX) return dx * SLIDE
  return 70 + 35 * (1 - Math.exp(-(dx - COMMIT_PX) / 200))
}

/** Two-finger page swipes go back and forward where the system says so: macOS's "Swipe between pages", always elsewhere. */
export function swipeToNavigate(ses: Session): void {
  if (watchedSessions.has(ses)) return
  ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD })
  watchedSessions.add(ses)
  if (listening) return
  listening = true
  app.on('web-contents-created', (_e, wc) => {
    if (watchedSessions.has(wc.session)) watchLift(wc)
  })
  onPage(PAGE_IPC.swipe, (e, r) => {
    const page = e.sender
    if (page.isDestroyed() || e.senderFrame !== page.mainFrame || !isReport(r) || ended.get(page) === r.id) return
    watchLift(page)
    if (nonPrecise.has(page) || pinching.has(page) || !scrolling.has(page) || settling.has(page)) return
    if (r.cancelled || !canStep(page, r.step)) return abortSwipe(page)
    swiping.set(page, r)
    stage?.show(page, r.step, slideOffset(r.dx), Math.min(1, Math.max(0, r.dx / COMMIT_PX)))
  })
}

/** Fingers held still keep the swipe where it is: only lifting them, after any momentum, decides. */
function watchLift(page: WebContents): void {
  if (watched.has(page)) return
  watched.add(page)
  const finish = () => {
    scrolling.delete(page)
    nonPrecise.delete(page)
    const report = swiping.get(page)
    if (report) release(page, report)
    else if (!page.isDestroyed()) page.send(PAGE_IPC.swipeEnd)
  }

  page.on('input-event', (_e, input) => {
    if (input.type === 'gesturePinchBegin') {
      abortSwipe(page)
      pinching.add(page)
      return
    }
    if (input.type === 'gesturePinchEnd') {
      pinching.delete(page)
      pinchEndedAt.set(page, Date.now())
      return
    }
    if (input.type === 'gestureScrollEnd') {
      const scroll = scrolling.get(page)
      if (!scroll) return
      clearTimeout(scroll.timer)
      scroll.native = false
      scroll.timer = setTimeout(finish, END_GAP_MS)
      return
    }
    if (input.type !== 'mouseWheel' && input.type !== 'gestureScrollBegin') return
    const scroll = scrolling.get(page) ?? { native: false }
    clearTimeout(scroll.timer)
    scrolling.set(page, scroll)
    if (input.type === 'gestureScrollBegin') {
      scroll.native = true
      scroll.timer = setTimeout(() => abortSwipe(page), STALE_SCROLL_MS)
      return
    }
    const precise = (input as { hasPreciseScrollingDeltas?: boolean }).hasPreciseScrollingDeltas
    if (precise === true) lastPreciseWheelAt.set(page, Date.now())
    else lastDiscreteWheelAt.set(page, Date.now())
    if (precise === false) {
      nonPrecise.add(page)
      abortSwipe(page)
      return
    }
    nonPrecise.delete(page)
    // Some devices emit only wheel packets. A real gesture stays open while the fingers rest.
    scroll.timer = scroll.native ? setTimeout(() => abortSwipe(page), STALE_SCROLL_MS) : setTimeout(finish, WHEEL_IDLE_MS)
  })
  page.on('blur', () => {
    pinching.delete(page)
    abortSwipe(page)
  })
  page.on('did-start-navigation', (details) => {
    if (details.isMainFrame) abortSwipe(page)
  })
  page.on('render-process-gone', () => abortSwipe(page))
  page.once('destroyed', () => {
    clearTimeout(scrolling.get(page)?.timer)
    settling.delete(page)
    swiping.delete(page)
    scrolling.delete(page)
    nonPrecise.delete(page)
    pinching.delete(page)
    stage?.hide(page, { durationMs: 0 })
  })
}

function release(page: WebContents, r: SwipeReport): void {
  swiping.delete(page)
  ended.set(page, r.id)
  if (!page.isDestroyed()) page.send(PAGE_IPC.swipeEnd)
  if (r.dx < COMMIT_PX || !canStep(page, r.step)) {
    stage?.hide(page)
    return
  }
  const index = page.navigationHistory.getActiveIndex()
  settling.set(page, r)
  const go = () => {
    if (settling.get(page) !== r) return
    settling.delete(page)
    if (page.isDestroyed() || page.navigationHistory.getActiveIndex() !== index) return
    stage?.historyAction(page, r.step)?.()
  }
  const animated = stage?.hide(page, { durationMs: COMMIT_SETTLE_MS, onDone: go }) ?? false
  if (!animated) go()
}

function canStep(page: WebContents, step: SwipeStep): boolean {
  return twoFingerSwipeOn() && !!stage?.historyAction(page, step)
}

function isReport(r: unknown): r is SwipeReport {
  const o = r as Partial<SwipeReport> | null
  return typeof o?.id === 'number' && Number.isFinite(o.id) && (o.step === 'back' || o.step === 'forward') && Number.isFinite(o.dx) && typeof o.cancelled === 'boolean'
}

function twoFingerSwipeOn(): boolean {
  return process.platform !== 'darwin' || systemPreferences.isSwipeTrackingFromScrollEventsEnabled()
}
