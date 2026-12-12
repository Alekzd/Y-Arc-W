/** Standard browser discrete zoom factors (25% to 500%). */
export const ZOOM_STEPS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5
] as const

/** Normalizes an Electron webContents zoom factor (1.0 = 100%) to a positive finite multiplier. */
export function normalizeZoomFactor(zoomFactor: number | undefined): number {
  return typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1
}

/** Steps a zoom factor to the next or previous standard browser stop; `delta === 0` resets to 1. */
export function stepZoomFactor(current: number | undefined, delta: number): number {
  if (delta === 0) return 1
  const cur = normalizeZoomFactor(current)
  if (delta > 0) {
    return ZOOM_STEPS.find((step) => step > cur + 0.005) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < cur - 0.005) return ZOOM_STEPS[i]
  }
  return ZOOM_STEPS[0]
}

/** Returns the http(s) origin key used for per-site zoom persistence, or undefined for non-web URLs. */
export function zoomOrigin(url: string | undefined): string | undefined {
  if (!url) return undefined
  const parsed = URL.parse(url)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return undefined
  return parsed.origin
}

/** Converts a zoom factor (1.0 = 100%) to a whole-number display percentage, never returning 0%. */
export function zoomFactorToPercent(zoomFactor: number | undefined): number {
  return Math.max(1, Math.round(normalizeZoomFactor(zoomFactor) * 100))
}
