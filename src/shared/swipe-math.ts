// Exact Zen / Gecko widget/SwipeTracker.cpp parameters and decision math.
// Kept pure (no Electron/Node imports) so main, preload, and unit tests share one source of truth.

/** Gecko `widget.swipe.pixel-size` in CSS pixels (550 CSS px; 0.25 * 550 = 137.5 CSS px static drag). */
export const SWIPE_WHOLE_PAGE_PX = 550
/** Gecko `SwipeTracker.cpp` `kSwipeSuccessThreshold`. */
export const SWIPE_SUCCESS_THRESHOLD = 0.25
/** Gecko `widget.swipe.success-velocity-contribution` (seconds of velocity lookahead). */
export const SWIPE_VELOCITY_CONTRIBUTION = 0.05
/** Gecko `widget.swipe.velocity-twitch-tolerance`. */
export const SWIPE_VELOCITY_TWITCH_TOLERANCE = 1e-7
/** Static drag distance required when lifted with zero velocity (137.5 CSS px). */
export const SWIPE_COMMIT_PX = SWIPE_WHOLE_PAGE_PX * SWIPE_SUCCESS_THRESHOLD

/** Dwell window (ms) between last finger movement and lift where release velocity decays to 0. */
const DWELL_FULL_VEL_MS = 30
const DWELL_ZERO_VEL_MS = 65

/**
 * Zen / Gecko `SwipeTracker::ComputeSwipeSuccess()` equivalent:
 * - Aborts immediately if fingers were moving back away from the target direction on lift.
 * - Succeeds when `amount + velocity * 0.05 >= 0.25` (distance + 50 ms velocity lookahead).
 * - Decays velocity to 0 when fingers paused stationary on the touchpad before lifting.
 */
export function computeSwipeSuccess(dx: number, velocity: number, dwellMs = 0): boolean {
  if (!Number.isFinite(dx) || dx <= 0) return false
  const amount = Math.max(0, Math.min(1, dx / SWIPE_WHOLE_PAGE_PX))
  const safeVel = Number.isFinite(velocity) ? velocity : 0
  const dwellFactor =
    dwellMs <= DWELL_FULL_VEL_MS
      ? 1
      : dwellMs >= DWELL_ZERO_VEL_MS
        ? 0
        : (DWELL_ZERO_VEL_MS - dwellMs) / (DWELL_ZERO_VEL_MS - DWELL_FULL_VEL_MS)
  const effectiveVel = safeVel * dwellFactor
  if (effectiveVel < -SWIPE_VELOCITY_TWITCH_TOLERANCE) return false
  return amount + effectiveVel * SWIPE_VELOCITY_CONTRIBUTION >= SWIPE_SUCCESS_THRESHOLD
}

/**
 * Normalized 0..1 progress for the edge swipe shield, matching Zen/Gecko `SwipeTracker.cpp`:
 * reaches 1 at `kSwipeSuccessThreshold` (0.25), but caps at 0.999 if fingers are currently
 * moving back away from target so the UI never falsely signals "ready to navigate".
 */
export function swipeVisualProgress(dx: number, velocity: number): number {
  if (!Number.isFinite(dx) || dx <= 0) return 0
  const amount = Math.max(0, Math.min(1, dx / SWIPE_WHOLE_PAGE_PX))
  const raw = Math.min(1, amount / SWIPE_SUCCESS_THRESHOLD)
  if (raw >= 1 && !computeSwipeSuccess(dx, velocity, 0)) return 0.999
  return raw
}

export function slideOffset(dx: number): number {
  if (!Number.isFinite(dx) || dx <= 0) return 0
  if (dx <= SWIPE_COMMIT_PX) return (dx * 70) / SWIPE_COMMIT_PX
  return 70 + 35 * (1 - Math.exp(-(dx - SWIPE_COMMIT_PX) / 200))
}

export interface WheelPrecisionInput {
  hasPreciseScrollingDeltas?: boolean
  deltaX?: number
  deltaY?: number
  wheelTicksX?: number
  wheelTicksY?: number
}

/**
 * Distinguishes discrete notched mouse wheels from Windows Precision Touchpad high-res WM_MOUSEHWHEEL
 * streams (which Chromium may mark `hasPreciseScrollingDeltas: false` while emitting fractional ticks
 * and small continuous pixel deltas).
 */
export function isDiscreteMouseWheel(input: WheelPrecisionInput): boolean {
  if (input.hasPreciseScrollingDeltas !== false) return false
  const hasDelta = typeof input.deltaX === 'number' || typeof input.deltaY === 'number'
  const hasTicks = typeof input.wheelTicksX === 'number' || typeof input.wheelTicksY === 'number'
  if (!hasDelta && !hasTicks) return true
  const tx = Math.abs(input.wheelTicksX ?? 0)
  const ty = Math.abs(input.wheelTicksY ?? 0)
  const dx = Math.abs(input.deltaX ?? 0)
  const dy = Math.abs(input.deltaY ?? 0)
  const fractionalX = tx > 0 && (tx < 0.99 || Math.abs(tx - Math.round(tx)) >= 0.02) && dx < 80
  const smoothSmallX = dx > 0 && dx < 80 && tx < 0.99 && dy < 80 && ty < 0.99
  return !(fractionalX || smoothSmallX)
}

/**
 * DOM WheelEvent fallback check for notched mouse horizontal tilt-wheels on Windows,
 * where Electron's main-process `input-event` does not expose `hasPreciseScrollingDeltas`/`deltaX`.
 * Notched tilt wheels emit exact multiples of 100 or 120 CSS px with zero vertical delta.
 */
export function isNotchedHorizontalWheelDelta(deltaX: number, deltaY: number): boolean {
  const ax = Math.abs(deltaX)
  if (ax < 100 || deltaY !== 0) return false
  return ax % 100 === 0 || ax % 120 === 0
}
