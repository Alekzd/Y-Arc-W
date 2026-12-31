import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dispatch, openTab, overlay, overlayKind, sidebar, space, state, useSharedApp } from './app'

useSharedApp()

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
 * in exact z-order, including active tabs and transparent overlay.html).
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

test('Minimalist Theme Picker auto-save, folder/space contrast, unified Work creator, Shortcuts search & Profiles Auto-archive', async ({}, testInfo) => {
  const outDir = process.env.YARC_ZEN_AUDIT_DIR || testInfo.outputPath('zen-audit')
  const ui = await sidebar()
  const ov = await overlay()

  expect((await state()).settings.chromeStyle).toBe('charcoal')

  // Create a pinned folder and 2 extra spaces so folder contrast, unfocused space icons, and space reorder are verified live
  await dispatch({ type: 'newFolder', name: 'GG' })
  await dispatch({ type: 'createSpace', name: 'Work', emoji: '🧠', color: '#2d2563', appearance: 'dark' })
  await dispatch({ type: 'createSpace', name: 'Play', emoji: '🎮', color: '#26262c', appearance: 'dark' })
  await dispatch({ type: 'switchSpace', id: (await state()).spaces[0].id })

  // Verify space reordering (move space 0 -> index 2, then back to 0)
  const initialOrder = (await state()).spaces.map((s) => s.id)
  expect(initialOrder.length).toBeGreaterThanOrEqual(3)
  await dispatch({ type: 'reorderSpace', id: initialOrder[0], toIndex: 2 })
  await expect.poll(async () => (await state()).spaces.map((s) => s.id)).toEqual([initialOrder[1], initialOrder[2], initialOrder[0]])
  await dispatch({ type: 'reorderSpace', id: initialOrder[0], toIndex: 0 })
  await expect.poll(async () => (await state()).spaces.map((s) => s.id)).toEqual(initialOrder)

  // Open minimalist Theme Picker from sidebar footer button
  const themeBtn = ui.locator('[data-testid="sidebar-theme-btn"]')
  await expect(themeBtn).toBeVisible()
  await themeBtn.click()
  await expect.poll(overlayKind).toBe('theme-picker')

  const canvas = ov.locator('[data-testid="theme-canvas"]')
  const wavySlider = ov.locator('[data-testid="theme-wavy-slider"]')
  const angleDial = ov.locator('[data-testid="theme-angle-dial"]')
  await expect(canvas).toBeVisible()
  await expect(wavySlider).toBeVisible()
  await expect(angleDial).toBeVisible()
  // Starts at 0 dots in charcoal with "Click to add a color" hint and zero clutter buttons
  await expect(canvas).toContainText('Click to add a color')
  await expect(ov.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
  await expect(ov.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0)

  // Click canvas twice to add 2 color dots -> auto-switches to space gradient
  const canvasBox = await canvas.boundingBox()
  expect(canvasBox).not.toBeNull()
  await canvas.click({ position: { x: Math.round(canvasBox!.width * 0.28), y: Math.round(canvasBox!.height * 0.34) } })
  await canvas.click({ position: { x: Math.round(canvasBox!.width * 0.72), y: Math.round(canvasBox!.height * 0.38) } })

  await expect.poll(async () => ov.locator('[data-testid="theme-dot"]').count()).toBeGreaterThanOrEqual(2)
  await expect.poll(async () => (await state()).settings.chromeStyle).toBe('space')
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.chrome)).toBe('space')

  const shotPicker = await captureFullWindow(ui, 'u-01-minimal-color-picker.png', outDir)
  console.log(`[YARC-AUDIT] saved=${shotPicker}`)

  // Adjust wavy slider & angle dial, then close via Escape (auto-saves live)
  const sliderBefore = Number(await wavySlider.getAttribute('aria-valuenow'))
  const sliderBox = await wavySlider.boundingBox()
  expect(sliderBox).not.toBeNull()
  const targetSliderX = sliderBefore > 70 ? Math.round(sliderBox!.width * 0.22) : Math.round(sliderBox!.width * 0.82)
  await wavySlider.click({ position: { x: targetSliderX, y: Math.round(sliderBox!.height * 0.5) } })
  const sliderAfter = Number(await wavySlider.getAttribute('aria-valuenow'))
  expect(sliderAfter).not.toBe(sliderBefore)

  const angleBefore = Number(await angleDial.getAttribute('aria-valuenow'))
  const dialBox = await angleDial.boundingBox()
  expect(dialBox).not.toBeNull()
  const targetDialPos =
    angleBefore > 60 && angleBefore < 120
      ? { x: Math.round(dialBox!.width * 0.2), y: Math.round(dialBox!.height * 0.5) }
      : { x: Math.round(dialBox!.width * 0.85), y: Math.round(dialBox!.height * 0.5) }
  await angleDial.click({ position: targetDialPos })
  const angleAfter = Number(await angleDial.getAttribute('aria-valuenow'))
  expect(angleAfter).not.toBe(angleBefore)

  await ov.keyboard.press('Escape')
  await expect.poll(overlayKind).toBe('none')

  await expect.poll(async () => (await state()).settings.chromeStyle).toBe('space')
  const savedSpace = await space()
  expect(savedSpace.chromeTheme?.gradient?.stops?.length ?? 0).toBeGreaterThanOrEqual(2)

  // Verify dark-theme folder icon contrast & unfocused space dot opacity live
  await dispatch({ type: 'updateSpace', id: savedSpace.id, color: '#13445e', appearance: 'dark' })
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.appearance)).toBe('dark')
  const contrastCheck = await ui.evaluate(() => {
    const folderIcon = document.querySelector('.folder > .icon')
    const unfocusedEmoji = document.querySelector('.space-dot:not(.active) .emoji')
    const activeSpace = document.querySelector('.space-dot.active')
    return {
      folderColor: folderIcon ? getComputedStyle(folderIcon).color : null,
      unfocusedOpacity: unfocusedEmoji ? Number(getComputedStyle(unfocusedEmoji).opacity) : null,
      activeBg: activeSpace ? getComputedStyle(activeSpace).backgroundColor : null
    }
  })
  expect(contrastCheck.folderColor).toBeTruthy()
  expect(contrastCheck.unfocusedOpacity ?? 0).toBeGreaterThanOrEqual(0.75)

  const shotContrast = await captureFullWindow(ui, 'u-02-dark-folder-space-contrast.png', outDir)
  console.log(`[YARC-AUDIT] contrast=${JSON.stringify(contrastCheck)} saved=${shotContrast}`)

  // Open unified 2-mode Canvas Creator modal via WORK '+' button
  await ui.locator('.work-section-add').click()
  await expect.poll(overlayKind).toBe('canvas-create')
  await expect(ov.locator('.canvas-create-modal')).toBeVisible()
  const shotCreate = await captureFullWindow(ui, 'u-03-canvas-create-modal.png', outDir)
  console.log(`[YARC-AUDIT] saved=${shotCreate}`)
  await ov.keyboard.press('Escape')
  await expect.poll(overlayKind).toBe('none')

  // Verify Settings > Shortcuts search + Clear button
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'shortcuts' } })
  await expect.poll(overlayKind).toBe('settings')
  const shortcutSearch = ov.getByPlaceholder('Search shortcuts...')
  await expect(shortcutSearch).toBeVisible()
  await shortcutSearch.fill('Theme')
  await expect(ov.locator('.set-shortcut')).toHaveCount(1)
  const shotShortcuts = await captureFullWindow(ui, 'u-04-shortcuts-search.png', outDir)
  console.log(`[YARC-AUDIT] saved=${shotShortcuts}`)

  // Verify Settings > Profiles shows Auto-archive label
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'profiles' } })
  await expect(ov.locator('.set-profile-archive-label').first()).toHaveText('Auto-archive')
  const shotProfiles = await captureFullWindow(ui, 'u-05-profiles-auto-archive.png', outDir)
  console.log(`[YARC-AUDIT] saved=${shotProfiles}`)
  await ov.locator('.set-head button[title="Close"]').click()
  await expect.poll(overlayKind).toBe('none')
})

test('Settings Appearance features and all 4 Chrome Mods live CSS verification', async ({}, testInfo) => {
  const outDir = process.env.YARC_ZEN_AUDIT_DIR || testInfo.outputPath('zen-audit')
  const ui = await sidebar()
  const ov = await overlay()

  // Populate tabs & a favorite so sidebar .row, .favorite, and .row.unloaded metrics are measurable
  const favTabId = await openTab('/favorite-site')
  const unloadedTabId = await openTab('/unloaded-site')
  await openTab('/active-site')
  await dispatch({ type: 'addFavorite', id: favTabId })
  await dispatch({ type: 'unload', id: unloadedTabId })

  await expect(ui.locator('.favorite').first()).toBeVisible()
  await expect(ui.locator('.row').first()).toBeVisible()
  await expect(ui.locator('.row.unloaded:not(.active)').first()).toBeVisible()

  const baselineMetrics = await ui.evaluate(() => {
    const row = document.querySelector('.row')
    const fav = document.querySelector('.favorite')
    const unloadedTitle = document.querySelector('.row.unloaded:not(.active) .title')
    return {
      rowHeight: row ? Math.round(row.getBoundingClientRect().height * 100) / 100 : null,
      favoriteHeight: fav ? Math.round(fav.getBoundingClientRect().height * 100) / 100 : null,
      unloadedFontStyle: unloadedTitle ? getComputedStyle(unloadedTitle).fontStyle : null,
      unloadedOpacity: unloadedTitle ? Number(getComputedStyle(unloadedTitle).opacity) : null
    }
  })

  // Open Settings (General -> Appearance)
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  await expect.poll(overlayKind).toBe('settings')
  await expect(ov.locator('.settings')).toBeVisible()

  const openPickerBtn = ov.locator('[data-testid="settings-open-theme-picker"]')
  const compactSwitch = ov.getByRole('switch', { name: 'Compact Sidebar' })
  const superpinsSwitch = ov.getByRole('switch', { name: 'Compact Pins Grid' })
  const ghostSwitch = ov.getByRole('switch', { name: 'Ghost Tabs' })
  const findbarSwitch = ov.getByRole('switch', { name: 'Floating Find Bar' })
  const ambientHeading = ov.getByRole('heading', { name: 'Ambient Web' })
  const packsHeading = ov.getByRole('heading', { name: 'Theme Packs' })

  await openPickerBtn.scrollIntoViewIfNeeded()
  await expect(openPickerBtn).toBeVisible()
  await expect(compactSwitch).toBeVisible()
  await expect(superpinsSwitch).toBeVisible()
  await expect(ghostSwitch).toBeVisible()
  await expect(findbarSwitch).toBeVisible()
  await ambientHeading.scrollIntoViewIfNeeded()
  await expect(ambientHeading).toBeVisible()
  await expect(ov.getByLabel('Ambient Web domain')).toBeVisible()
  await packsHeading.scrollIntoViewIfNeeded()
  await expect(packsHeading).toBeVisible()
  await expect(ov.getByLabel('Theme Pack JSON')).toBeVisible()

  // Scroll Chrome Mods into center view for the Settings screenshot
  await compactSwitch.scrollIntoViewIfNeeded()
  const shotSettings = await captureFullWindow(ui, 'zen-03-settings-appearance.png', outDir)

  // Enable all 4 Chrome Mods via UI switches (waiting for each state commit)
  await compactSwitch.click()
  await expect.poll(async () => (await state()).settings.enabledChromeMods ?? []).toContain('compact-sidebar')
  await superpinsSwitch.click()
  await expect.poll(async () => (await state()).settings.enabledChromeMods ?? []).toContain('superpins-grid')
  await ghostSwitch.click()
  await expect.poll(async () => (await state()).settings.enabledChromeMods ?? []).toContain('ghost-tabs')
  await findbarSwitch.click()
  await expect.poll(async () => (await state()).settings.enabledChromeMods ?? []).toContain('floating-findbar')

  await expect.poll(async () => (await state()).settings.enabledChromeMods ?? []).toEqual(
    expect.arrayContaining(['compact-sidebar', 'superpins-grid', 'ghost-tabs', 'floating-findbar'])
  )

  // Close Settings
  await ov.locator('.set-head button[title="Close"]').click()
  await expect.poll(overlayKind).toBe('none')

  // Verify data attributes on documentElement and real computed CSS changes in sidebar
  await expect.poll(() =>
    ui.evaluate(() => ({
      compact: document.documentElement.dataset.chromeModCompactSidebar,
      superpins: document.documentElement.dataset.chromeModSuperpinsGrid,
      ghost: document.documentElement.dataset.chromeModGhostTabs,
      findbar: document.documentElement.dataset.chromeModFloatingFindbar
    }))
  ).toEqual({
    compact: 'on',
    superpins: 'on',
    ghost: 'on',
    findbar: 'on'
  })

  const activeMetrics = await ui.evaluate(() => {
    const row = document.querySelector('.row')
    const fav = document.querySelector('.favorite')
    const unloadedTitle = document.querySelector('.row.unloaded:not(.active) .title')
    return {
      rowHeight: row ? Math.round(row.getBoundingClientRect().height * 100) / 100 : null,
      favoriteHeight: fav ? Math.round(fav.getBoundingClientRect().height * 100) / 100 : null,
      unloadedFontStyle: unloadedTitle ? getComputedStyle(unloadedTitle).fontStyle : null,
      unloadedOpacity: unloadedTitle ? Number(getComputedStyle(unloadedTitle).opacity) : null
    }
  })

  expect(activeMetrics.rowHeight).not.toBeNull()
  expect(activeMetrics.rowHeight!).toBeLessThanOrEqual(34)
  expect(activeMetrics.favoriteHeight).not.toBeNull()
  expect(activeMetrics.favoriteHeight!).toBeLessThanOrEqual(42)
  expect(activeMetrics.unloadedFontStyle).toBe('italic')
  expect(activeMetrics.unloadedOpacity!).toBeLessThan(0.7)

  const shotMods = await captureFullWindow(ui, 'zen-04-chrome-mods-active.png', outDir)
  console.log(
    `[ZEN-AUDIT] chrome-mods baseline=${JSON.stringify(baselineMetrics)} active=${JSON.stringify(activeMetrics)} shots=${shotSettings},${shotMods}`
  )
})

test('Floating FindBar and TopToolbar Home & Split buttons', async ({}, testInfo) => {
  const outDir = process.env.YARC_ZEN_AUDIT_DIR || testInfo.outputPath('zen-audit')
  const ui = await sidebar()
  const ov = await overlay()

  await openTab('/alpha')

  // Verify TopToolbar Home (Start Page) and Split buttons
  const homeBtn = ui.locator('.top-toolbar button[aria-label="Start Page"]')
  const splitBtn = ui.locator('.top-toolbar .top-url-split')
  await expect(homeBtn).toBeVisible()
  await expect(splitBtn).toBeVisible()
  await expect(splitBtn).toHaveText('Split')

  // Enable floating-findbar mod and open FindBar
  await dispatch({ type: 'settings', patch: { enabledChromeMods: ['floating-findbar'] } })
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.chromeModFloatingFindbar)).toBe('on')

  await dispatch({ type: 'command', id: 'find' })
  await expect.poll(overlayKind).toBe('find')
  const findbar = ov.locator('.findbar')
  await expect(findbar).toBeVisible()
  await expect.poll(() => ov.evaluate(() => document.documentElement.dataset.chromeModFloatingFindbar)).toBe('on')

  await findbar.locator('input').fill('findme')
  await expect(findbar.locator('.count')).toBeVisible()

  const findbarCss = await ov.evaluate(() => {
    const el = document.querySelector('.findbar')
    if (!el) return null
    const cs = getComputedStyle(el)
    return {
      datasetMod: document.documentElement.dataset.chromeModFloatingFindbar,
      boxShadow: cs.boxShadow,
      borderRadius: cs.borderRadius,
      paddingLeft: cs.paddingLeft,
      paddingRight: cs.paddingRight
    }
  })

  expect(findbarCss).not.toBeNull()
  expect(findbarCss!.datasetMod).toBe('on')
  expect(findbarCss!.boxShadow).not.toBe('none')
  expect(findbarCss!.boxShadow.length).toBeGreaterThan(10)
  expect(parseFloat(findbarCss!.borderRadius)).toBeGreaterThanOrEqual(100)

  const shotFind = await captureFullWindow(ui, 'zen-05-floating-findbar.png', outDir)
  console.log(`[ZEN-AUDIT] floating-findbar=${JSON.stringify(findbarCss)} saved=${shotFind}`)
})
