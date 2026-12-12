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

export type SwipeStep = 'back' | 'forward'

/** Draws a swipe in progress; a page it doesn't show (Peek, a Little Window) still goes, just without the slide. */
export interface SwipeStage {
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

let stage: SwipeStage | undefined
const swiping = new WeakMap<WebContents, SwipeReport>()
const ended = new WeakMap<WebContents, number>()
const watched = new WeakSet<WebContents>()
const watchedSessions = new WeakSet<Session>()
const scrolling = new WeakSet<WebContents>()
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
  const r = swiping.get(page)
  if (!r) return
  swiping.delete(page)
  ended.set(page, r.id)
  stage?.hide(page)
  if (!page.isDestroyed()) page.send(PAGE_IPC.swipeEnd)
}

function slideOffset(dx: number): number {
  if (dx <= 0) return 0
  if (dx <= COMMIT_PX) return dx * SLIDE
  return 70 + 35 * (1 - Math.exp(-(dx - COMMIT_PX) / 200))
}

/** Two-finger page swipes go back and forward where the system says so: macOS's "Swipe between pages", always elsewhere. */
export function swipeToNavigate(ses: Session): void {
  ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD })
  watchedSessions.add(ses)
  if (listening) return
  listening = true
  app.on('web-contents-created', (_e, wc) => {
    if (watchedSessions.has(wc.session)) watchLift(wc)
  })
  onPage(PAGE_IPC.swipe, (e, r) => {
    const page = e.sender
    if (e.senderFrame !== page.mainFrame || !isReport(r) || ended.get(page) === r.id) return
    watchLift(page)
    if (nonPrecise.has(page) || !scrolling.has(page)) return
    if (r.cancelled || !canStep(page, r.step)) return release(page, { ...r, dx: 0 })
    swiping.set(page, r)
    stage?.show(page, r.step, slideOffset(r.dx), Math.min(1, Math.max(0, r.dx / COMMIT_PX)))
  })
}

/** Fingers held still keep the swipe where it is: only lifting them, after any momentum, decides. */
function watchLift(page: WebContents): void {
  if (watched.has(page)) return
  watched.add(page)
  // The page can't tell when the fingers leave the trackpad; Chromium ends the scroll gesture then.
  page.on('input-event', (_e, input) => {
    if (input.type === 'gesturePinchBegin') {
      pinching.add(page)
      return
    }
    if (input.type === 'gesturePinchEnd') {
      pinching.delete(page)
      pinchEndedAt.set(page, Date.now())
      return
    }
    if (input.type === 'gestureScrollBegin') {
      scrolling.add(page)
      nonPrecise.delete(page)
      return
    }
    if (input.type === 'mouseWheel') {
      const precise = (input as { hasPreciseScrollingDeltas?: boolean }).hasPreciseScrollingDeltas
      if (precise === true) lastPreciseWheelAt.set(page, Date.now())
      else lastDiscreteWheelAt.set(page, Date.now())
      if (precise === false) {
        nonPrecise.add(page)
      } else {
        nonPrecise.delete(page)
        scrolling.add(page)
      }
      return
    }
    if (input.type !== 'gestureScrollEnd') return
    scrolling.delete(page)
    nonPrecise.delete(page)
    const r = swiping.get(page)
    if (r) {
      release(page, r)
    } else if (!page.isDestroyed()) {
      page.send(PAGE_IPC.swipeEnd)
    }
  })
  page.on('blur', () => abortSwipe(page))
  page.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) abortSwipe(page)
  })
  page.on('render-process-gone', () => abortSwipe(page))
  page.once('destroyed', () => {
    swiping.delete(page)
    scrolling.delete(page)
    nonPrecise.delete(page)
    pinching.delete(page)
    stage?.hide(page)
  })
}

function release(page: WebContents, r: SwipeReport): void {
  swiping.delete(page)
  ended.set(page, r.id)
  if (!page.isDestroyed()) page.send(PAGE_IPC.swipeEnd)
  const commit = r.dx >= COMMIT_PX && canStep(page, r.step)
  const go = () => {
    if (page.isDestroyed() || !canStep(page, r.step)) return
    if (r.step === 'back') page.navigationHistory.goBack()
    else page.navigationHistory.goForward()
  }
  if (!commit) {
    stage?.hide(page)
    return
  }
  const animated = stage?.hide(page, { durationMs: COMMIT_SETTLE_MS, onDone: go }) ?? false
  if (!animated) go()
}

function canStep(page: WebContents, step: SwipeStep): boolean {
  const history = page.navigationHistory
  return twoFingerSwipeOn() && (step === 'back' ? history.canGoBack() : history.canGoForward())
}

function isReport(r: unknown): r is SwipeReport {
  const o = r as Partial<SwipeReport> | null
  return typeof o?.id === 'number' && (o.step === 'back' || o.step === 'forward') && Number.isFinite(o.dx) && typeof o.cancelled === 'boolean'
}

function twoFingerSwipeOn(): boolean {
  return process.platform !== 'darwin' || systemPreferences.isSwipeTrackingFromScrollEventsEnabled()
}
