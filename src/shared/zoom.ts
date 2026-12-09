/** Normalizes an Electron webContents zoom factor (1.0 = 100%) to a positive finite multiplier. */
export function normalizeZoomFactor(zoomFactor: number | undefined): number {
  return typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1
}

/** Converts a zoom factor (1.0 = 100%) to a whole-number display percentage, never returning 0%. */
export function zoomFactorToPercent(zoomFactor: number | undefined): number {
  return Math.max(1, Math.round(normalizeZoomFactor(zoomFactor) * 100))
}
