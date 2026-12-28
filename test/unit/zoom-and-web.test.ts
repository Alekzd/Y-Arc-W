import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MouseNavDedupe } from '../../src/main/core/nav-dedupe.ts'
import { ZOOM_STEPS, normalizeZoomFactor, stepZoomFactor, zoomFactorToPercent, zoomOrigin } from '../../src/shared/zoom.ts'

test('ZOOM_STEPS is strictly ascending from 25% to 500% and includes 100%', () => {
  assert.equal(ZOOM_STEPS[0], 0.25)
  assert.equal(ZOOM_STEPS[ZOOM_STEPS.length - 1], 5)
  assert.ok(ZOOM_STEPS.includes(1))
  for (let i = 1; i < ZOOM_STEPS.length; i++) {
    assert.ok(ZOOM_STEPS[i] > ZOOM_STEPS[i - 1], `expected ${ZOOM_STEPS[i]} > ${ZOOM_STEPS[i - 1]}`)
  }
})

test('stepZoomFactor steps up and down along ZOOM_STEPS and clamps at boundaries', () => {
  let factor = 1
  assert.equal(stepZoomFactor(factor, 1), 1.1)
  assert.equal(stepZoomFactor(1.1, 1), 1.25)
  assert.equal(stepZoomFactor(factor, -1), 0.9)
  assert.equal(stepZoomFactor(0.9, -1), 0.8)

  // Walk all the way up to max and verify clamping
  factor = ZOOM_STEPS[0]
  for (let i = 1; i < ZOOM_STEPS.length; i++) {
    factor = stepZoomFactor(factor, 1)
    assert.equal(factor, ZOOM_STEPS[i])
  }
  assert.equal(stepZoomFactor(5, 1), 5)
  assert.equal(stepZoomFactor(6, 1), 5)

  // Walk all the way down to min and verify clamping
  for (let i = ZOOM_STEPS.length - 2; i >= 0; i--) {
    factor = stepZoomFactor(factor, -1)
    assert.equal(factor, ZOOM_STEPS[i])
  }
  assert.equal(stepZoomFactor(0.25, -1), 0.25)
  assert.equal(stepZoomFactor(0.1, -1), 0.25)
})

test('stepZoomFactor resets to 1 on delta 0 and handles non-step or invalid inputs', () => {
  assert.equal(stepZoomFactor(1.75, 0), 1)
  assert.equal(stepZoomFactor(0.5, 0), 1)
  assert.equal(stepZoomFactor(undefined, 0), 1)
  assert.equal(stepZoomFactor(1.002, 1), 1.1)
  assert.equal(stepZoomFactor(0.998, -1), 0.9)
  assert.equal(stepZoomFactor(1.2, 1), 1.25)
  assert.equal(stepZoomFactor(1.2, -1), 1.1)
  assert.equal(normalizeZoomFactor(NaN), 1)
  assert.equal(normalizeZoomFactor(-2), 1)
  assert.equal(zoomFactorToPercent(1.25), 125)
})

test('zoomOrigin extracts http/https origins and ignores non-web schemes', () => {
  assert.equal(zoomOrigin('https://example.com/path?a=1#hash'), 'https://example.com')
  assert.equal(zoomOrigin('http://localhost:3000/app'), 'http://localhost:3000')
  assert.equal(zoomOrigin('https://Sub.Example.ORG:8443/x'), 'https://sub.example.org:8443')
  assert.equal(zoomOrigin('file:///C:/Users/test/index.html'), undefined)
  assert.equal(zoomOrigin('about:blank'), undefined)
  assert.equal(zoomOrigin('javascript:void(0)'), undefined)
  assert.equal(zoomOrigin('view-source:https://example.com'), undefined)
  assert.equal(zoomOrigin(''), undefined)
  assert.equal(zoomOrigin(undefined), undefined)
})

test('MouseNavDedupe blocks delayed cross-source duplicate even after >500ms SPA stall while allowing intentional rapid clicks', () => {
  const dedupe = new MouseNavDedupe()
  const p0 = 'https://shop.example/search?keyword=a'
  const p1 = 'https://shop.example/search?keyword=b'
  const p2 = 'https://shop.example/item/123'

  // 1. app-command fires first on product page, moves to p1, then mouse-nav arrives 700ms later with stale fromUrl=p2
  assert.equal(dedupe.accept({ source: 'app-command', dir: 'back', currentUrl: p2, now: 1000 }), true)
  assert.equal(dedupe.accept({ source: 'mouse-nav', dir: 'back', fromUrl: p2, currentUrl: p1, now: 1700 }), false)

  // 2. mouse-nav arrives first on p1, then app-command arrives 150ms later -> blocked
  const d2 = new MouseNavDedupe()
  assert.equal(d2.accept({ source: 'mouse-nav', dir: 'back', fromUrl: p1, currentUrl: p1, now: 2000 }), true)
  assert.equal(d2.accept({ source: 'app-command', dir: 'back', currentUrl: p0, now: 2150 }), false)

  // 3. iframe click (no fromUrl) after app-command within 500ms -> blocked
  const d3 = new MouseNavDedupe()
  assert.equal(d3.accept({ source: 'app-command', dir: 'back', currentUrl: p2, now: 3000 }), true)
  assert.equal(d3.accept({ source: 'mouse-nav', dir: 'back', currentUrl: p1, now: 3250 }), false)

  // 4. Intentional double click of same source after 200ms -> allowed; hardware bounce <80ms -> blocked
  const d4 = new MouseNavDedupe()
  assert.equal(d4.accept({ source: 'app-command', dir: 'back', currentUrl: p2, now: 4000 }), true)
  assert.equal(d4.accept({ source: 'app-command', dir: 'back', currentUrl: p1, now: 4040 }), false)
  assert.equal(d4.accept({ source: 'app-command', dir: 'back', currentUrl: p1, now: 4200 }), true)
  assert.equal(d4.accept({ source: 'app-command', dir: 'forward', currentUrl: p0, now: 4230 }), true)
})

test('history echoes use the original input time for identical URLs and allow a later independent gesture', () => {
  const dedupe = new MouseNavDedupe()
  const url = 'https://shop.example/search'
  assert.equal(dedupe.accept({ source: 'app-command', dir: 'back', currentUrl: url, now: 1000 }), true)
  assert.equal(dedupe.accept({ source: 'mouse-nav', dir: 'back', fromUrl: url, currentUrl: url, occurredAt: 1002, now: 1900 }), false)
  assert.equal(dedupe.accept({ source: 'mouse-nav', dir: 'back', fromUrl: url, currentUrl: url, occurredAt: 2000, now: 2002 }), true)
  assert.equal(dedupe.accept({ source: 'wheel-swipe', dir: 'forward', now: 2500 }), true)
  assert.equal(dedupe.accept({ source: 'native-swipe', dir: 'forward', now: 2550 }), false)
  assert.equal(dedupe.accept({ source: 'keyboard', dir: 'forward', now: 2700 }), true)
  assert.equal(dedupe.accept({ source: 'app-command', dir: 'forward', now: 2710 }), false)
  assert.equal(dedupe.accept({ source: 'keyboard', dir: 'forward', now: 2760 }), true)
})
