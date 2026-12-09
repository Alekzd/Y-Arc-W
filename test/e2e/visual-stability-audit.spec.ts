import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  app,
  closeOverlay,
  dispatch,
  openCommandBar,
  openTab,
  overlay,
  overlayKind,
  pageWithUrl,
  sidebar,
  space,
  state,
  useApp
} from './app'

useApp()

interface BoxMetric {
  label: string
  x: number
  y: number
  width: number
  height: number
  right: number
  bottom: number
}

interface OverlapFinding {
  scope: string
  a: string
  b: string
  overlapX: number
  overlapY: number
}

interface ClipFinding {
  scope: string
  element: string
  detail: string
}

interface StageMetrics {
  stage: string
  screenshot: string
  viewport: { width: number; height: number }
  contentRect: { x: number; y: number; width: number; height: number }
  overlaps: OverlapFinding[]
  clips: ClipFinding[]
  notes: string[]
}

async function settleFrames(page: Page, delayMs = 220): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )
  if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
}

/**
 * Captures the full composited Electron window (base chrome WebContents + all attached child WebContentsViews
 * in exact z-order, including active tabs, Pure Canvas, Work Canvas, split panes, and transparent overlay.html).
 */
async function captureFullWindow(ui: Page, fileName: string, outputDir: string): Promise<string> {
  mkdirSync(outputDir, { recursive: true })
  await settleFrames(ui, 260)

  const snapshot = await app.evaluate(async () => {
    const browser = (globalThis as any).arcBrowser
    const win = browser.window.win as Electron.BrowserWindow
    const [width, height] = win.getContentSize()
    const baseImg = await win.webContents.capturePage()
    const layers: { x: number; y: number; width: number; height: number; dataUrl: string }[] = [
      { x: 0, y: 0, width, height, dataUrl: baseImg.toDataURL() }
    ]

    type AnyView = Electron.View & { webContents?: Electron.WebContents; children?: AnyView[] }
    const walk = async (parent: AnyView, offsetX: number, offsetY: number): Promise<void> => {
      const children = (parent.children ?? []) as AnyView[]
      for (const child of children) {
        const bounds = child.getBounds()
        const absX = offsetX + bounds.x
        const absY = offsetY + bounds.y
        if (child.webContents && !child.webContents.isDestroyed() && child.webContents.id !== win.webContents.id) {
          if (bounds.width > 0 && bounds.height > 0) {
            try {
              const img = await child.webContents.capturePage()
              if (!img.isEmpty()) {
                layers.push({
                  x: absX,
                  y: absY,
                  width: bounds.width,
                  height: bounds.height,
                  dataUrl: img.toDataURL()
                })
              }
            } catch {
              // Skip detached or transiently destroyed view
            }
          }
        }
        if (child.children && child.children.length > 0) {
          await walk(child, absX, absY)
        }
      }
    }

    await walk(win.contentView as AnyView, 0, 0)
    return { width, height, layers }
  })

  const base64Png = await ui.evaluate(async ({ width, height, layers }) => {
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    const ctx = canvas.getContext('2d')!
    ctx.scale(dpr, dpr)

    for (const layer of layers) {
      const img = new Image()
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve()
        img.onerror = () => reject(new Error('Failed to decode layer image'))
        img.src = layer.dataUrl
      })
      ctx.drawImage(img, layer.x, layer.y, layer.width, layer.height)
    }

    const dataUrl = canvas.toDataURL('image/png')
    return dataUrl.slice('data:image/png;base64,'.length)
  }, snapshot)

  const fullPath = join(outputDir, fileName)
  writeFileSync(fullPath, Buffer.from(base64Png, 'base64'))
  return fullPath
}

function findOverlaps(scope: string, boxes: BoxMetric[], tolerance = 1.5): OverlapFinding[] {
  const findings: OverlapFinding[] = []
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const overlapX = Math.min(a.right, b.right) - Math.max(a.x, b.x)
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)
      if (overlapX > tolerance && overlapY > tolerance) {
        findings.push({
          scope,
          a: a.label,
          b: b.label,
          overlapX: Math.round(overlapX * 10) / 10,
          overlapY: Math.round(overlapY * 10) / 10
        })
      }
    }
  }
  return findings
}

async function auditTopToolbar(
  page: Page,
  scope: string,
  selector = '.top-toolbar'
): Promise<{ overlaps: OverlapFinding[]; clips: ClipFinding[]; notes: string[] }> {
  const result = await page.evaluate((rootSel) => {
    const root = document.querySelector(rootSel)
    if (!root) return null
    const rr = root.getBoundingClientRect()
    const winW = window.innerWidth

    const toBox = (el: Element, label: string): BoxMetric | null => {
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return null
      return {
        label,
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
        right: r.right,
        bottom: r.bottom
      }
    }

    const topItems: BoxMetric[] = []
    const addIf = (sel: string, label: string) => {
      const el = root.querySelector(sel)
      if (el) {
        const b = toBox(el, label)
        if (b) topItems.push(b)
      }
    }
    addIf('.sidebar-toggle', 'sidebar-toggle')
    root.querySelectorAll('.top-toolbar-nav button').forEach((btn, idx) => {
      const b = toBox(btn, `nav-${idx}:${btn.getAttribute('title') ?? ''}`)
      if (b) topItems.push(b)
    })
    addIf('.top-url-pill', 'top-url-pill')
    root.querySelectorAll('.top-toolbar-right button').forEach((btn, idx) => {
      const b = toBox(btn, `right-${idx}:${btn.getAttribute('title') ?? btn.getAttribute('aria-label') ?? ''}`)
      if (b) topItems.push(b)
    })
    addIf('.top-toolbar-caption-spacer', 'caption-spacer')

    const pillEl = root.querySelector('.top-url-pill')
    const pillRect = pillEl?.getBoundingClientRect()
    const pillItems: BoxMetric[] = []
    if (pillEl) {
      const trigger = pillEl.querySelector('.top-url-trigger')
      if (trigger) {
        const b = toBox(trigger, 'url-trigger')
        if (b) pillItems.push(b)
      }
      const agents = pillEl.querySelector('.top-url-agents')
      if (agents) {
        const b = toBox(agents, 'url-agents')
        if (b) pillItems.push(b)
      }
      pillEl.querySelectorAll('.top-url-controls button').forEach((btn, idx) => {
        const b = toBox(btn, `url-ctrl-${idx}:${btn.getAttribute('title') ?? btn.textContent?.trim() ?? ''}`)
        if (b) pillItems.push(b)
      })
    }

    return {
      winW,
      toolbar: { top: rr.top, bottom: rr.bottom, left: rr.left, right: rr.right, height: rr.height },
      topItems,
      pillRect: pillRect
        ? { left: pillRect.left, right: pillRect.right, top: pillRect.top, bottom: pillRect.bottom, width: pillRect.width }
        : null,
      pillItems
    }
  }, selector)

  const overlaps: OverlapFinding[] = []
  const clips: ClipFinding[] = []
  const notes: string[] = []

  if (!result) {
    clips.push({ scope, element: selector, detail: 'TopToolbar element not found' })
    return { overlaps, clips, notes }
  }

  overlaps.push(...findOverlaps(`${scope}:toolbar`, result.topItems))
  overlaps.push(...findOverlaps(`${scope}:url-pill`, result.pillItems))

  if (Math.abs(result.toolbar.height - 40) > 2) {
    clips.push({ scope, element: selector, detail: `Unexpected toolbar height ${result.toolbar.height}px (expected ~40px)` })
  }

  for (const item of result.topItems) {
    if (item.x < -1 || item.right > result.winW + 1) {
      clips.push({
        scope,
        element: item.label,
        detail: `Horizontal overflow [${item.x.toFixed(1)}, ${item.right.toFixed(1)}] outside [0, ${result.winW}]`
      })
    }
  }

  if (result.pillRect) {
    notes.push(`urlPill=${Math.round(result.pillRect.width)}px`)
    if (result.pillRect.width < 75) {
      clips.push({ scope, element: '.top-url-pill', detail: `URL pill width too narrow (${result.pillRect.width.toFixed(1)}px < 75px)` })
    }
    for (const item of result.pillItems) {
      if (item.right > result.pillRect.right + 1.5 || item.x < result.pillRect.left - 1.5) {
        clips.push({
          scope,
          element: item.label,
          detail: `Clipped outside url-pill [${result.pillRect.left.toFixed(1)}, ${result.pillRect.right.toFixed(1)}]`
        })
      }
    }
  }

  return { overlaps, clips, notes }
}

async function auditSidebar(
  page: Page,
  scope: string,
  selector = '.sidebar'
): Promise<{ overlaps: OverlapFinding[]; clips: ClipFinding[]; notes: string[] }> {
  const result = await page.evaluate((rootSel) => {
    const sb = document.querySelector(rootSel)
    if (!sb) return null
    const sr = sb.getBoundingClientRect()

    const toBox = (el: Element, label: string): BoxMetric | null => {
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return null
      return { label, x: r.left, y: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
    }

    const headerGroups = [
      { name: 'space-name', sel: '.space-name > *' },
      { name: 'pinned-header', sel: '.pinned-header .pinned-header-label, .pinned-header button' },
      { name: 'canvas-header', sel: '.canvas-section-header button' },
      { name: 'work-header', sel: '.work-section-header button, .work-section-header .work-agy-pill' },
      { name: 'today-divider', sel: '.divider button' }
    ]

    const groups: { name: string; items: BoxMetric[] }[] = []
    for (const g of headerGroups) {
      const items: BoxMetric[] = []
      sb.querySelectorAll(g.sel).forEach((el, idx) => {
        const b = toBox(el, `${g.name}[${idx}]:${(el.textContent ?? '').trim() || el.getAttribute('title') || el.tagName}`)
        if (b) items.push(b)
      })
      groups.push({ name: g.name, items })
    }

    return {
      rect: { left: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom, width: sr.width, height: sr.height },
      groups
    }
  }, selector)

  const overlaps: OverlapFinding[] = []
  const clips: ClipFinding[] = []
  const notes: string[] = []

  if (!result) {
    clips.push({ scope, element: selector, detail: 'Sidebar element not found' })
    return { overlaps, clips, notes }
  }

  notes.push(`sidebar=${Math.round(result.rect.width)}x${Math.round(result.rect.height)}@(${Math.round(result.rect.left)},${Math.round(result.rect.top)})`)

  for (const group of result.groups) {
    overlaps.push(...findOverlaps(`${scope}:${group.name}`, group.items))
    for (const item of group.items) {
      if (item.right > result.rect.right + 1.5 || item.x < result.rect.left - 1.5) {
        clips.push({
          scope,
          element: item.label,
          detail: `Exceeds sidebar bounds [${result.rect.left.toFixed(1)}, ${result.rect.right.toFixed(1)}]`
        })
      }
    }
  }

  return { overlaps, clips, notes }
}

async function auditWorkComposer(
  workPage: Page,
  scope: string
): Promise<{ overlaps: OverlapFinding[]; clips: ClipFinding[]; notes: string[] }> {
  const result = await workPage.evaluate(() => {
    const winW = window.innerWidth
    const winH = window.innerHeight
    const composer = document.querySelector('[data-testid="work-composer"]')
    if (!composer) return null
    const cr = composer.getBoundingClientRect()
    const textarea = composer.querySelector('[data-testid="work-composer-input"]')
    const tr = textarea?.getBoundingClientRect()
    const popover = composer.querySelector('.work-composer-popover')
    const pr = popover?.getBoundingClientRect()

    const footerButtons: BoxMetric[] = []
    composer.querySelectorAll('.work-composer-footer button').forEach((btn, idx) => {
      if (btn.closest('.work-composer-popover')) return
      const r = btn.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return
      footerButtons.push({
        label: `composer-btn[${idx}]:${(btn.textContent ?? '').trim()}`,
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
        right: r.right,
        bottom: r.bottom
      })
    })

    return {
      winW,
      winH,
      composer: { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, width: cr.width, height: cr.height },
      textarea: tr ? { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom } : null,
      popover: pr ? { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, width: pr.width, height: pr.height } : null,
      footerButtons
    }
  })

  const overlaps: OverlapFinding[] = []
  const clips: ClipFinding[] = []
  const notes: string[] = []

  if (!result) {
    clips.push({ scope, element: '[data-testid="work-composer"]', detail: 'WorkComposer not found' })
    return { overlaps, clips, notes }
  }

  notes.push(`workViewport=${result.winW}x${result.winH}`, `composer=${Math.round(result.composer.width)}x${Math.round(result.composer.height)}`)

  overlaps.push(...findOverlaps(`${scope}:composer-footer`, result.footerButtons))

  if (result.composer.left < -1 || result.composer.right > result.winW + 1) {
    clips.push({
      scope,
      element: 'work-composer',
      detail: `Composer horizontal clip [${result.composer.left.toFixed(1)}, ${result.composer.right.toFixed(1)}] vs [0, ${result.winW}]`
    })
  }
  if (result.composer.bottom > result.winH + 1) {
    clips.push({
      scope,
      element: 'work-composer',
      detail: `Composer bottom ${result.composer.bottom.toFixed(1)} exceeds viewport ${result.winH}`
    })
  }

  for (const btn of result.footerButtons) {
    if (btn.right > result.composer.right + 1.5 || btn.x < result.composer.left - 1.5) {
      clips.push({
        scope,
        element: btn.label,
        detail: `Footer button clipped outside composer [${result.composer.left.toFixed(1)}, ${result.composer.right.toFixed(1)}]`
      })
    }
  }

  if (result.popover) {
    notes.push(`popover=${Math.round(result.popover.width)}x${Math.round(result.popover.height)}@y=${Math.round(result.popover.top)}..${Math.round(result.popover.bottom)}`)
    if (result.textarea && result.popover.bottom > result.textarea.top + 1.5) {
      overlaps.push({
        scope: `${scope}:popover-vs-textarea`,
        a: 'work-composer-popover',
        b: 'work-composer-input',
        overlapX: Math.round(Math.min(result.popover.right, result.textarea.right) - Math.max(result.popover.left, result.textarea.left)),
        overlapY: Math.round((result.popover.bottom - result.textarea.top) * 10) / 10
      })
    }
    if (result.popover.top < -1 || result.popover.left < -1 || result.popover.right > result.winW + 1) {
      clips.push({
        scope,
        element: 'work-composer-popover',
        detail: `Popover clipped outside viewport (${result.popover.left.toFixed(1)}, ${result.popover.top.toFixed(1)}, ${result.popover.right.toFixed(1)}) vs ${result.winW}x${result.winH}`
      })
    }
  }

  return { overlaps, clips, notes }
}

test('Live Electron Visual & Stability Audit (10 full-window scenarios)', async ({}, testInfo) => {
  test.setTimeout(180_000)

  const outputDir = process.env.YARC_VISUAL_AUDIT_DIR || testInfo.outputPath('visual-stability-audit')

  const ui = await sidebar()
  const ov = await overlay()

  const pageErrors: { source: string; message: string }[] = []
  const consoleErrors: { source: string; message: string }[] = []
  const attachListeners = (page: Page, source: string) => {
    page.on('pageerror', (err) => pageErrors.push({ source, message: err.message }))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push({ source, message: msg.text() })
    })
  }

  attachListeners(ui, 'index.html')
  attachListeners(ov, 'overlay.html')

  const allMetrics: StageMetrics[] = []
  const violations: string[] = []

  const recordStage = async (
    stage: string,
    fileName: string,
    audits: { overlaps: OverlapFinding[]; clips: ClipFinding[]; notes: string[] }[]
  ) => {
    const screenshot = await captureFullWindow(ui, fileName, outputDir)
    const s = await state()
    const viewport = await ui.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
    const contentRect = s.layout.content

    const overlaps = audits.flatMap((a) => a.overlaps)
    const clips = audits.flatMap((a) => a.clips)
    const notes = audits.flatMap((a) => a.notes)

    if (contentRect.x < 0 || contentRect.y < 0 || contentRect.x + contentRect.width > viewport.width + 1 || contentRect.y + contentRect.height > viewport.height + 1) {
      clips.push({
        scope: stage,
        element: 'layout.content',
        detail: `Content rect (${contentRect.x},${contentRect.y},${contentRect.width}x${contentRect.height}) exceeds viewport ${viewport.width}x${viewport.height}`
      })
    }

    for (const o of overlaps) {
      violations.push(`[OVERLAP] ${o.scope}: ${o.a} vs ${o.b} (${o.overlapX}x${o.overlapY}px)`)
    }
    for (const c of clips) {
      violations.push(`[CLIP] ${c.scope}: ${c.element} - ${c.detail}`)
    }

    allMetrics.push({ stage, screenshot, viewport, contentRect, overlaps, clips, notes })
  }

  // Normalize initial desktop window size
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(1280, 800)
  })
  await expect.poll(() => ui.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1260)

  // Ensure Start Surface is visible in Dark Charcoal
  await dispatch({ type: 'settings', patch: { theme: 'dark', chromeStyle: 'charcoal', topToolbar: true, bookmarkBar: true } })
  await dispatch({ type: 'showStart' })
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.appearance)).toBe('dark')
  await expect(ui.locator('.start-surface')).toBeVisible()

  // =========================================================================
  // 01: StartSurface Dark + Sidebar 4 sections (Pinned, CANVAS, WORK, Today)
  // =========================================================================
  await expect(ui.locator('.start-quick-btn', { hasText: 'New Work Canvas' })).toBeVisible()
  await expect(ui.locator('.start-quick-btn', { hasText: 'New Canvas' })).toBeVisible()
  await expect(ui.locator('.pinned-header-label')).toHaveText('Pinned')
  await expect(ui.locator('.canvas-section-label')).toHaveText('Canvas')
  await expect(ui.locator('.work-section-label')).toHaveText('Work')
  await expect(ui.locator('.row.newtab')).toBeVisible()

  await recordStage('01-start-surface-dark', '01-start-surface-dark.png', [
    await auditTopToolbar(ui, '01-start-surface-dark'),
    await auditSidebar(ui, '01-start-surface-dark')
  ])

  // =========================================================================
  // 02: StartSurface Light Theme
  // =========================================================================
  await dispatch({ type: 'settings', patch: { theme: 'light', chromeStyle: 'charcoal' } })
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.appearance)).toBe('light')

  await recordStage('02-start-surface-light', '02-start-surface-light.png', [
    await auditTopToolbar(ui, '02-start-surface-light'),
    await auditSidebar(ui, '02-start-surface-light')
  ])

  // Return to Dark Charcoal for remaining checks
  await dispatch({ type: 'settings', patch: { theme: 'dark', chromeStyle: 'charcoal' } })
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.appearance)).toBe('dark')

  // =========================================================================
  // 03: Pure Canvas + Sidebar CANVAS section + TopToolbar "Canvas: ..." + drawing/note
  // =========================================================================
  await ui.locator('.canvas-section .canvas-section-add').click()
  await expect.poll(async () => {
    const sp = await space()
    return sp.pinned.some((n) => n.kind === 'canvas')
  }).toBe(true)

  const spAfterCanvas = await space()
  const pureCanvasNode = spAfterCanvas.pinned.find((n) => n.kind === 'canvas')!
  const renameInput = ui.locator('.canvas-section .row.active input')
  await expect(renameInput).toBeVisible({ timeout: 5000 })
  await renameInput.fill('Audit Sketch Canvas')
  await renameInput.press('Enter')
  await expect(renameInput).toHaveCount(0)
  await expect(ui.locator('.top-url-pill')).toContainText('Canvas: Audit Sketch Canvas')
  await expect(ui.locator('.canvas-section .row.active')).toContainText('Audit Sketch Canvas')

  const canvasPage = await pageWithUrl(pureCanvasNode.id)
  attachListeners(canvasPage, 'canvas.html')
  await expect(canvasPage.locator('.board')).toBeVisible()

  // Add a Note card and a freehand Drawing stroke on Pure Canvas
  await canvasPage.locator('.toolbar button[title^="Note"]').click()
  await canvasPage.mouse.click(220, 220)
  await expect(canvasPage.locator('.item.text.editing')).toBeFocused()
  await canvasPage.keyboard.type('Visual Audit Note\nPure Canvas board check')
  await canvasPage.keyboard.press('Escape')

  await canvasPage.locator('.toolbar button[title^="Draw"]').click()
  await canvasPage.mouse.move(560, 210)
  await canvasPage.mouse.down()
  await canvasPage.mouse.move(660, 260, { steps: 8 })
  await canvasPage.mouse.move(740, 200, { steps: 8 })
  await canvasPage.mouse.up()
  await canvasPage.locator('.toolbar button[title^="Select"]').click()

  await recordStage('03-pure-canvas-and-sidebar', '03-pure-canvas-and-sidebar.png', [
    await auditTopToolbar(ui, '03-pure-canvas-and-sidebar'),
    await auditSidebar(ui, '03-pure-canvas-and-sidebar')
  ])

  // =========================================================================
  // 04: Work Canvas + 3+ nodes + TopToolbar Work: ... + Split + Composer Popover
  // =========================================================================
  // Open a real web tab first so Today has an item and Split View has a tab target
  const webTabId = await openTab('/alpha')
  await expect(ui.locator('.row', { hasText: 'Page alpha' })).toBeVisible()

  await ui.locator('.work-section .work-section-add').click()
  await expect.poll(async () => (await state()).workCanvases?.length ?? 0).toBe(1)
  const workMeta = (await state()).workCanvases![0]
  await dispatch({ type: 'workRename', id: workMeta.id, title: 'Audit Work Canvas' })

  const workPage = await pageWithUrl(`work.html?id=${workMeta.id}`)
  attachListeners(workPage, 'work.html')
  await expect(workPage.locator('[data-testid="work-composer"]')).toBeVisible()
  await expect(ui.locator('.top-url-pill')).toContainText('Work: Audit Work Canvas')
  await expect(ui.locator('.top-url-split')).toBeVisible()
  await expect(ui.locator('.work-section .work-row.active')).toContainText('Audit Work Canvas')

  // Populate 4 diverse nodes and edges
  await workPage.evaluate(async () => {
    const objective = await window.arc.workUpsertNode({
      kind: 'objective',
      title: 'Visual & Stability Audit',
      position: { x: 60, y: 110 },
      data: {
        kind: 'objective',
        prompt: 'Verify layout geometry, theme contrast, split panes, and composer popovers across 10 Electron views.',
        presetId: 'agy-1',
        status: 'running',
        logs: ['Launched Electron audit harness', 'Populated 4 structured nodes']
      }
    })
    const card = await window.arc.workUpsertNode({
      kind: 'card',
      title: 'Chrome Geometry Metrics',
      position: { x: 460, y: 110 },
      data: {
        kind: 'card',
        badge: 'LIVE',
        summary: 'TopToolbar, Sidebar 4 sections, and WorkComposer verified against bounding-box overlap.',
        fields: [
          { label: 'Desktop', value: '1280x800' },
          { label: 'Narrow', value: '720x560' }
        ]
      }
    })
    const checklist = await window.arc.workUpsertNode({
      kind: 'checklist',
      title: 'Audit Scenarios',
      position: { x: 60, y: 360 },
      data: {
        kind: 'checklist',
        items: [
          { id: 'c1', text: 'StartSurface Dark & Light', checked: true, priority: 'high' },
          { id: 'c2', text: 'Pure Canvas vs Work Canvas separation', checked: true },
          { id: 'c3', text: 'Composer popover clearance above textarea', checked: false, priority: 'high' }
        ]
      }
    })
    const table = await window.arc.workUpsertNode({
      kind: 'table',
      title: 'Surface Matrix',
      position: { x: 460, y: 360 },
      data: {
        kind: 'table',
        columns: [
          { key: 'surface', label: 'Surface', type: 'text' },
          { key: 'status', label: 'Status', type: 'text' }
        ],
        rows: [
          { surface: 'TopToolbar', status: 'Checked' },
          { surface: 'WorkComposer', status: 'Checked' },
          { surface: 'Sidebar', status: 'Checked' }
        ]
      }
    })
    await window.arc.workConnectNodes({ sourceNodeId: objective.id, targetNodeId: card.id, label: 'reports' })
    await window.arc.workConnectNodes({ sourceNodeId: objective.id, targetNodeId: checklist.id, label: 'tracks' })
    await window.arc.workConnectNodes({ sourceNodeId: card.id, targetNodeId: table.id, label: 'summarizes' })
  })

  await expect(workPage.locator('.work-node')).toHaveCount(4)
  await settleFrames(workPage, 350)

  const hiddenBeforeLayout = await workPage.evaluate(() => {
    return [...document.querySelectorAll('.react-flow__node')].map((el) => ({
      id: el.getAttribute('data-id') ?? '',
      text: (el.querySelector('.work-node-title')?.textContent ?? '').trim(),
      visibility: getComputedStyle(el).visibility
    }))
  })

  await workPage.locator('.work-toolbar-btn', { hasText: 'Auto Layout' }).click()
  await settleFrames(workPage, 400)

  const hiddenAfterLayout = await workPage.evaluate(() => {
    return [...document.querySelectorAll('.react-flow__node')].map((el) => ({
      id: el.getAttribute('data-id') ?? '',
      text: (el.querySelector('.work-node-title')?.textContent ?? '').trim(),
      visibility: getComputedStyle(el).visibility
    }))
  })

  const stuckHidden = hiddenAfterLayout.filter((n) => n.visibility === 'hidden')
  const nodeVisibilityAudit = {
    overlaps: [] as OverlapFinding[],
    clips: stuckHidden.map((n) => ({
      scope: '04-work-canvas-composer-popovers:react-flow-node-visibility',
      element: `node:${n.text || n.id}`,
      detail: `ReactFlow node stuck visibility:hidden after rapid workUpsertNode + Auto Layout (beforeLayout hidden=${hiddenBeforeLayout.filter((x) => x.visibility === 'hidden').length}/4, afterLayout hidden=${stuckHidden.length}/4)`
    })),
    notes: [
      `nodesBeforeLayoutHidden=${hiddenBeforeLayout.filter((x) => x.visibility === 'hidden').length}/4`,
      `nodesAfterLayoutHidden=${stuckHidden.length}/4`
    ]
  }

  // Open model/preset popover (works in both T3 mode and CLI mode)
  const t3Picker = workPage.locator('[data-testid="work-t3-model-picker"]')
  const cliPicker = workPage.locator('[data-testid="work-composer-preset"]')
  if ((await t3Picker.count()) > 0 && (await t3Picker.isVisible())) {
    await t3Picker.click()
  } else {
    await cliPicker.click()
  }
  await expect(workPage.locator('.work-composer-popover')).toBeVisible()

  await recordStage('04-work-canvas-composer-popovers', '04-work-canvas-composer-popovers.png', [
    await auditTopToolbar(ui, '04-work-canvas-composer-popovers'),
    await auditSidebar(ui, '04-work-canvas-composer-popovers'),
    await auditWorkComposer(workPage, '04-work-canvas-composer-popovers'),
    nodeVisibilityAudit
  ])

  // Close popover cleanly
  await workPage.keyboard.press('Escape')
  await expect(workPage.locator('.work-composer-popover')).toHaveCount(0)

  // =========================================================================
  // 05: Work Canvas Split View (via TopToolbar Split toggle)
  // =========================================================================
  await ui.locator('.top-url-split').click()
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  await expect(ui.locator('.top-url-split.active')).toBeVisible()
  await settleFrames(workPage, 350)

  await recordStage('05-work-split-view', '05-work-split-view.png', [
    await auditTopToolbar(ui, '05-work-split-view'),
    await auditSidebar(ui, '05-work-split-view'),
    await auditWorkComposer(workPage, '05-work-split-view')
  ])

  // Unsplit back to single pane
  await ui.locator('.top-url-split').click()
  await expect.poll(async () => (await state()).layout.views.length).toBe(1)

  // =========================================================================
  // 06: Sidebar Collapsed Sections (both CANVAS and WORK collapsed with count pills)
  // =========================================================================
  // Activate the web tab so neither Canvas nor Work auto-re-expands due to activeItemId
  await dispatch({ type: 'activate', id: webTabId })
  await expect.poll(async () => (await space()).activeItemId).toBe(webTabId)

  const canvasToggle = ui.locator('.canvas-section-toggle')
  const workToggle = ui.locator('.work-section-toggle')
  if ((await canvasToggle.getAttribute('aria-expanded')) === 'true') {
    await canvasToggle.click()
  }
  if ((await workToggle.getAttribute('aria-expanded')) === 'true') {
    await workToggle.click()
  }
  await expect(canvasToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(workToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(ui.locator('.canvas-section .section-count')).toHaveText('1')
  await expect(ui.locator('.work-section .section-count')).toHaveText('1')

  await recordStage('06-sidebar-collapsed-sections', '06-sidebar-collapsed-sections.png', [
    await auditTopToolbar(ui, '06-sidebar-collapsed-sections'),
    await auditSidebar(ui, '06-sidebar-collapsed-sections')
  ])

  // Re-expand both sections
  await canvasToggle.click()
  await workToggle.click()
  await expect(canvasToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(workToggle).toHaveAttribute('aria-expanded', 'true')

  // =========================================================================
  // 07: Narrow Window 720x560 (TopToolbar + Sidebar + WorkComposer geometry)
  // =========================================================================
  await dispatch({ type: 'workOpen', id: workMeta.id })
  await expect.poll(async () => (await space()).activeItemId).toBe(workMeta.id)

  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(720, 560)
  })
  await expect.poll(() => ui.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(730)
  await expect.poll(() => ui.evaluate(() => window.innerHeight)).toBeLessThanOrEqual(570)
  await settleFrames(workPage, 350)

  await recordStage('07-narrow-window-720x560', '07-narrow-window-720x560.png', [
    await auditTopToolbar(ui, '07-narrow-window-720x560'),
    await auditSidebar(ui, '07-narrow-window-720x560'),
    await auditWorkComposer(workPage, '07-narrow-window-720x560')
  ])

  // Restore desktop size 1280x800
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(1280, 800)
  })
  await expect.poll(() => ui.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1260)

  // =========================================================================
  // 08: Compact Mode + Floating Sidebar & Floating Top Toolbar
  // =========================================================================
  await dispatch({ type: 'settings', patch: { compactModePolicy: 'both' } })
  await dispatch({ type: 'toggleSidebar' })
  await expect.poll(async () => (await state()).settings.sidebarVisible).toBe(false)

  await dispatch({ type: 'sidebarReveal', show: true })
  await dispatch({ type: 'command', id: 'topToolbarReveal', keepOverlay: true })
  await expect.poll(overlayKind).toBe('sidebar')
  await expect(ov.locator('.sidebar.floating')).toBeVisible()
  await expect(ov.locator('[data-testid="top-toolbar-floating"]')).toBeVisible()
  await settleFrames(ov, 300)

  // Check floating sidebar vs floating top toolbar overlap explicitly
  const floatingAudits = [
    await auditTopToolbar(ov, '08-compact-floating-chrome', '[data-testid="top-toolbar-floating"]'),
    await auditSidebar(ov, '08-compact-floating-chrome', '.sidebar.floating')
  ]
  const floatingLayerOverlap = await ov.evaluate(() => {
    const tb = document.querySelector('[data-testid="top-toolbar-floating"]')?.getBoundingClientRect()
    const sb = document.querySelector('.sidebar.floating')?.getBoundingClientRect()
    if (!tb || !sb) return null
    const overlapY = Math.min(tb.bottom, sb.bottom) - Math.max(tb.top, sb.top)
    const overlapX = Math.min(tb.right, sb.right) - Math.max(tb.left, sb.left)
    return {
      tb: { top: tb.top, bottom: tb.bottom, left: tb.left, right: tb.right },
      sb: { top: sb.top, bottom: sb.bottom, left: sb.left, right: sb.right },
      overlapX,
      overlapY
    }
  })
  if (floatingLayerOverlap && floatingLayerOverlap.overlapX > 1.5 && floatingLayerOverlap.overlapY > 1.5) {
    floatingAudits.push({
      overlaps: [
        {
          scope: '08-compact-floating-chrome:layers',
          a: 'top-toolbar-floating',
          b: 'sidebar.floating',
          overlapX: Math.round(floatingLayerOverlap.overlapX * 10) / 10,
          overlapY: Math.round(floatingLayerOverlap.overlapY * 10) / 10
        }
      ],
      clips: [],
      notes: []
    })
  } else if (floatingLayerOverlap) {
    floatingAudits.push({
      overlaps: [],
      clips: [],
      notes: [
        `floatingToolbarBottom=${Math.round(floatingLayerOverlap.tb.bottom)}`,
        `floatingSidebarTop=${Math.round(floatingLayerOverlap.sb.top)}`
      ]
    })
  }

  await recordStage('08-compact-floating-chrome', '08-compact-floating-chrome.png', floatingAudits)

  // Exit compact floating mode cleanly
  await dispatch({ type: 'command', id: 'topToolbarDismissAll', keepOverlay: true })
  await expect.poll(overlayKind).toBe('none')
  await dispatch({ type: 'toggleSidebar' })
  await expect.poll(async () => (await state()).settings.sidebarVisible).toBe(true)
  await dispatch({ type: 'settings', patch: { compactModePolicy: 'sidebar' } })

  // =========================================================================
  // 09: Command Bar Open Searching Canvas vs Work Items
  // =========================================================================
  const bar = await openCommandBar()
  await bar.locator('.command input').fill('Audit')
  await expect(bar.locator('.result', { hasText: 'Audit Sketch Canvas' })).toBeVisible()
  await expect(bar.locator('.result', { hasText: 'Audit Work Canvas' })).toBeVisible()
  await settleFrames(bar, 250)

  const cmdAudit = await bar.evaluate(() => {
    const panel = document.querySelector('.panel.command')
    if (!panel) return null
    const r = panel.getBoundingClientRect()
    const rows = [...panel.querySelectorAll('.result')].map((el) => (el.textContent ?? '').trim())
    return {
      winW: window.innerWidth,
      winH: window.innerHeight,
      rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
      rowCount: rows.length
    }
  })
  const cmdClips: ClipFinding[] = []
  if (!cmdAudit) {
    cmdClips.push({ scope: '09-command-bar-canvas-vs-work', element: '.panel.command', detail: 'Command bar not found' })
  } else if (cmdAudit.rect.left < 0 || cmdAudit.rect.right > cmdAudit.winW + 1 || cmdAudit.rect.bottom > cmdAudit.winH + 1) {
    cmdClips.push({
      scope: '09-command-bar-canvas-vs-work',
      element: '.panel.command',
      detail: `Command bar clipped outside ${cmdAudit.winW}x${cmdAudit.winH}`
    })
  }

  await recordStage('09-command-bar-canvas-vs-work', '09-command-bar-canvas-vs-work.png', [
    { overlaps: [], clips: cmdClips, notes: cmdAudit ? [`commandBarRows=${cmdAudit.rowCount}`] : [] }
  ])

  await closeOverlay()
  await expect.poll(overlayKind).toBe('none')

  // =========================================================================
  // 10: Settings -> AI Apps Overlay
  // =========================================================================
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'agents' } })
  await expect.poll(overlayKind).toBe('settings')
  await expect(ov.locator('.settings h2')).toHaveText('AI Apps')
  await settleFrames(ov, 250)

  const settingsAudit = await ov.evaluate(() => {
    const panel = document.querySelector('.panel.settings')
    if (!panel) return null
    const r = panel.getBoundingClientRect()
    return {
      winW: window.innerWidth,
      winH: window.innerHeight,
      rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
  })
  const settingsClips: ClipFinding[] = []
  if (!settingsAudit) {
    settingsClips.push({ scope: '10-settings-ai-apps', element: '.panel.settings', detail: 'Settings panel not found' })
  } else if (
    settingsAudit.rect.left < 0 ||
    settingsAudit.rect.right > settingsAudit.winW + 1 ||
    settingsAudit.rect.top < 0 ||
    settingsAudit.rect.bottom > settingsAudit.winH + 1
  ) {
    settingsClips.push({
      scope: '10-settings-ai-apps',
      element: '.panel.settings',
      detail: `Settings panel clipped outside ${settingsAudit.winW}x${settingsAudit.winH}`
    })
  }

  await recordStage('10-settings-ai-apps', '10-settings-ai-apps.png', [
    {
      overlaps: [],
      clips: settingsClips,
      notes: settingsAudit
        ? [`settingsPanel=${Math.round(settingsAudit.rect.width)}x${Math.round(settingsAudit.rect.height)}`]
        : []
    }
  ])

  await closeOverlay()
  await expect.poll(overlayKind).toBe('none')

  // Save full audit telemetry for exact reporting
  mkdirSync(outputDir, { recursive: true })
  writeFileSync(
    join(outputDir, 'geometry-metrics.json'),
    JSON.stringify({ pageErrors, consoleErrors, violations, stages: allMetrics }, null, 2)
  )

  expect(pageErrors, `Unexpected page errors: ${JSON.stringify(pageErrors)}`).toEqual([])
  expect(consoleErrors, `Unexpected console errors: ${JSON.stringify(consoleErrors)}`).toEqual([])
  expect(violations, `Geometry overlap/clip violations:\n${violations.join('\n')}`).toEqual([])
})
