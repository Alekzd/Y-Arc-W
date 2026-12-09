import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { isPointInAnchorRect, placeExtensionPopup, resolvePopupResize } from '../../src/shared/popup-geometry.ts'
import { normalizeZoomFactor, zoomFactorToPercent } from '../../src/shared/zoom.ts'

describe('extension popup geometry & resize protection', () => {
  test('resolvePopupResize preserves last good size against PopupView.load() 25x25 clobber', () => {
    const first = resolvePopupResize({ width: 600, height: 430 }, undefined)
    assert.deepEqual({ width: first.width, height: first.height }, { width: 600, height: 430 })
    assert.deepEqual(first.nextLastGood, { width: 600, height: 430 })

    // Library load() calls setSize({ width: 25, height: 25 }) after loadURL resolves
    const clobbered = resolvePopupResize({ width: 25, height: 25 }, first.nextLastGood)
    assert.deepEqual({ width: clobbered.width, height: clobbered.height }, { width: 600, height: 430 })

    // One-axis degenerate collapse (e.g. width=0 or 25 while height=600) must also preserve last good size
    const collapsedWidth = resolvePopupResize({ width: 25, height: 600 }, clobbered.nextLastGood)
    assert.deepEqual({ width: collapsedWidth.width, height: collapsedWidth.height }, { width: 600, height: 430 })
    const collapsedHeight = resolvePopupResize({ width: 600, height: 25 }, collapsedWidth.nextLastGood)
    assert.deepEqual({ width: collapsedHeight.width, height: collapsedHeight.height }, { width: 600, height: 430 })

    // Legitimate resize afterward still works
    const resized = resolvePopupResize({ width: 420, height: 520 }, collapsedHeight.nextLastGood)
    assert.deepEqual({ width: resized.width, height: resized.height }, { width: 420, height: 520 })
    assert.deepEqual(resized.nextLastGood, { width: 420, height: 520 })
  })

  test('isPointInAnchorRect accurately detects cursor over extension button with slack and origin', () => {
    const contentBounds = { x: 100, y: 50, width: 1200, height: 800 }
    const anchorRect = { x: 1000, y: 8, width: 24, height: 24 }
    assert.equal(isPointInAnchorRect({ x: 1112, y: 70 }, contentBounds, anchorRect), true)
    assert.equal(isPointInAnchorRect({ x: 1094, y: 52 }, contentBounds, anchorRect), true)
    assert.equal(isPointInAnchorRect({ x: 500, y: 400 }, contentBounds, anchorRect), false)
    assert.equal(isPointInAnchorRect({ x: 1150, y: 110 }, contentBounds, anchorRect, { x: 40, y: 40 }), true)
  })

  test('zoom factor normalization and percent conversion never emit 0%', () => {
    assert.equal(normalizeZoomFactor(1), 1)
    assert.equal(normalizeZoomFactor(0), 1)
    assert.equal(normalizeZoomFactor(-0.5), 1)
    assert.equal(normalizeZoomFactor(Number.NaN), 1)
    assert.equal(normalizeZoomFactor(undefined), 1)
    assert.equal(zoomFactorToPercent(1), 100)
    assert.equal(zoomFactorToPercent(0), 100)
    assert.equal(zoomFactorToPercent(1.2), 120)
    assert.equal(zoomFactorToPercent(Math.pow(1.2, 0.5)), 110)
    assert.equal(zoomFactorToPercent(Math.pow(1.2, -1)), 83)
  })

  test('placeExtensionPopup keeps right-edge TopToolbar popups fully inside maximized workArea', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    // Maximized window contentBounds start at (0, 0) even though outer getBounds() is (-8, -8)
    const contentBounds = { x: 0, y: 0, width: 1920, height: 1040 }
    const anchorRect = { x: 1700, y: 8, width: 24, height: 24 }

    const leftAligned = placeExtensionPopup({
      contentBounds,
      anchorRect,
      popupSize: { width: 600, height: 430 },
      alignment: 'bottom left',
      workArea
    })
    assert.equal(leftAligned.x, 1124)
    assert.equal(leftAligned.y, 37)
    assert.ok(leftAligned.x >= workArea.x + 8)
    assert.ok(leftAligned.x + 600 <= workArea.x + workArea.width - 8)

    // Even if alignment were accidentally 'bottom right', workArea clamping still prevents off-screen clipping
    const clampedRight = placeExtensionPopup({
      contentBounds,
      anchorRect,
      popupSize: { width: 600, height: 430 },
      alignment: 'bottom right',
      workArea
    })
    assert.equal(clampedRight.x, 1920 - 600 - 8)
    assert.ok(clampedRight.x + 600 <= workArea.x + workArea.width - 8)
  })

  test('placeExtensionPopup handles narrow windows and secondary monitor offsets', () => {
    const workArea = { x: 1920, y: 0, width: 1280, height: 720 }
    const contentBounds = { x: 1920, y: 0, width: 540, height: 480 }
    const placed = placeExtensionPopup({
      contentBounds,
      anchorRect: { x: 350, y: 8, width: 24, height: 24 },
      popupSize: { width: 600, height: 430 },
      alignment: 'bottom left',
      workArea
    })
    assert.ok(placed.x >= workArea.x + 8)
    assert.ok(placed.x + 600 <= workArea.x + workArea.width - 8)
    assert.ok(placed.y >= workArea.y + 8)
    assert.ok(placed.y + 430 <= workArea.y + workArea.height - 8)
  })
})
