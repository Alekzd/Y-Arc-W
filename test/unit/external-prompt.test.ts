import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeExternalPromptBounds } from '../../src/shared/external-prompt.ts'

test('places the sheet beside either sidebar and reaches the center of a wide window', () => {
  const left = computeExternalPromptBounds({ x: 270, y: 48, width: 1082, height: 780 }, 'left', 326)
  const right = computeExternalPromptBounds({ x: 8, y: 48, width: 1082, height: 780 }, 'right', 326)

  assert.deepEqual(left, { x: 282, y: 168, width: 472, height: 326 })
  assert.deepEqual(right, { x: 606, y: 168, width: 472, height: 326 })
  const center = 1360 / 2
  assert.ok(left.x + left.width - 20 > center)
  assert.ok(right.x + 20 < center)
})

test('clamps the sheet width to the available space while preserving edge gaps', () => {
  const content = { x: 208, y: 32, width: 304, height: 500 }
  for (const side of ['left', 'right'] as const) {
    const bounds = computeExternalPromptBounds(content, side, 259.2)
    assert.deepEqual(bounds, { x: 220, y: 99, width: 280, height: 260 })
    assert.equal(content.x + content.width - (bounds.x + bounds.width), 12)
  }
})

test('keeps the minimum width with an inset in tighter content', () => {
  const content = { x: 208, y: 32, width: 288, height: 500 }
  for (const side of ['left', 'right'] as const) {
    assert.deepEqual(computeExternalPromptBounds(content, side, 260), { x: 212, y: 99, width: 280, height: 260 })
  }
})

test('places the sheet at 28 percent of vertical slack, capped at 120 pixels', () => {
  const content = { x: 0, y: 47, width: 600, height: 500 }
  assert.equal(computeExternalPromptBounds(content, 'left', 260).y, 114)
  assert.equal(computeExternalPromptBounds({ ...content, height: 1000 }, 'left', 260).y, 167)
})

test('clamps oversized heights and stays within the remaining vertical slack', () => {
  const content = { x: 0, y: 47, width: 600, height: 310 }
  assert.deepEqual(computeExternalPromptBounds(content, 'left', 2000), { x: 12, y: 59, width: 472, height: 286 })
  assert.deepEqual(computeExternalPromptBounds({ ...content, height: 169 }, 'left', 80), { x: 12, y: 56, width: 472, height: 160 })
})
