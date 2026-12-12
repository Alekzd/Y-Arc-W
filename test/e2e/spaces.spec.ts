import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerSaveDialogWith, app, base, captureNextMenu, capturedMenuLabels, dispatch, openTab, overlay, pageWithUrl, scratchFolder, sidebar, space, state, useApp } from './app'

useApp()

const cssVariable = (page: Page, name: string) => page.evaluate((variable) => getComputedStyle(document.documentElement).getPropertyValue(variable), name)

/** The space as saved, without the space editor's preview. */
const saved = (id: string): Promise<{ name: string; color: string; color2?: string; chromeTheme?: { gradient?: { stops?: unknown[] } } }> =>
  app.evaluate((_electron, spaceId) => (globalThis as any).arcBrowser.state.spaces.find((candidate: { id: string }) => candidate.id === spaceId), id)

async function importBookmarksFile(html: string): Promise<void> {
  const file = join(scratchFolder(), 'bookmarks.html')
  writeFileSync(file, html)
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
}

const exportedSpace = (name: string, color: string, path: string) =>
  `<DT><H3 YARC_SPACE="" YARC_COLOR="${color}">${name}</H3><DL><p><DT><A HREF="${base}/${path}">${path}</A></DL><p>`

async function openSpaceEditor(): Promise<Page> {
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: (await space()).id } })
  const editor = await overlay()
  await expect(editor.locator('.space-editor')).toBeVisible()
  return editor
}

test("a new install starts with the Personal space and the sidebar, and clicking the space's icon opens its menu", async () => {
  const ui = await sidebar()

  await expect(ui.locator('.sidebar')).toBeVisible()
  await expect(ui.locator('.space-name')).toContainText('Personal')

  await captureNextMenu('spaceMenu')
  await ui.locator('.space-dot.active').click()

  expect(await capturedMenuLabels('spaceMenu')).toContain('Edit Space…')
})

test("a bookmarks file with only a restyled first space gives the new install's space that look, and says so", async () => {
  await importBookmarksFile(`<DL><p><DT><H3 YARC_SPACE="" YARC_EMOJI="📚" YARC_COLOR="#e8590c">📚 Personal</H3><DL><p></DL><p></DL><p>`)

  expect((await state()).spaces.find((one) => one.name === 'Personal')).toMatchObject({ emoji: '📚', color: '#e8590c' })
  await expect((await sidebar()).locator('.notices .toast'), 'the change is saved and reported, not “Nothing new”').toHaveText('Restored the look of 1 space')
})

test('the space editor stays focused on identity while the single sidebar Theme Colors button saves multi-stop colors', async () => {
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: '' })
  const editor = await openSpaceEditor()
  await expect(editor.locator('[data-testid="space-editor-open-theme-picker"]')).toHaveCount(0)
  await editor.locator('.actions').getByRole('button', { name: 'Cancel' }).click()
  await expect(editor.locator('.space-editor')).toBeHidden()

  const ui = await sidebar()
  await ui.locator('[data-testid="sidebar-theme-btn"]').click()
  const picker = editor.locator('[data-testid="theme-picker"]')
  await expect(picker).toBeVisible()
  const canvas = picker.locator('[data-testid="theme-canvas"]')
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  await canvas.click({ position: { x: Math.round(box!.width * 0.3), y: Math.round(box!.height * 0.35) } })
  await canvas.click({ position: { x: Math.round(box!.width * 0.7), y: Math.round(box!.height * 0.4) } })
  await picker.press('Escape')
  await expect(picker).toBeHidden()

  await expect.poll(async () => (await saved(id)).chromeTheme?.gradient?.stops?.length ?? 0).toBeGreaterThanOrEqual(2)
  await expect.poll(() => cssVariable(ui, '--space')).toBe((await saved(id)).color)
})

test('editing a space name in the space editor can be cancelled via Cancel or clicking the scrim without saving', async () => {
  const { id, name } = await space()
  for (const close of [
    (editor: Page) => editor.locator('.actions').getByRole('button', { name: 'Cancel' }).click(),
    (editor: Page) => editor.locator('.scrim').click({ position: { x: 5, y: 5 } })
  ]) {
    const editor = await openSpaceEditor()
    await editor.locator('.space-editor input').first().fill('Unsaved Space Name')
    await close(editor)
    await expect(editor.locator('.space-editor')).toBeHidden()
    expect((await saved(id)).name).toBe(name)
  }
})

test('the welcome imports the ticked browsers, each into a space of its own', async () => {
  // A new install's untouched space would be taken over by the first space imported.
  await openTab('/before-import')
  const folder = scratchFolder()
  const chrome = join(folder, 'chrome', 'Default')
  mkdirSync(chrome, { recursive: true })
  writeFileSync(join(chrome, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { children: [{ type: 'url', name: 'Kept', url: `${base}/bookmarked` }] } } }))
  const arc = join(folder, 'arc')
  mkdirSync(arc)
  writeFileSync(join(arc, 'StorableSidebar.json'), readFileSync('docs/fixtures/StorableSidebar.sample.json'))
  const found = [
    { id: 'arc:Default', browser: 'Arc', name: 'Personal', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Default' },
    { id: 'arc:Profile 1', browser: 'Arc', name: 'Work', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Profile 1' },
    { id: 'chromium:x', browser: 'Chrome', name: '', detail: 'Bookmarks and history', ticked: false, source: 'chromium', path: chrome, profile: 'Default' }
  ]
  // Arc is only looked for on macOS and Windows: say what the search found, and that it has ended.
  await app.evaluate((_electron, choices) => Object.assign((globalThis as any).arcBrowser.imports, { found: choices, scan: Promise.resolve() }), found)
  const before = (await state()).spaces.length
  await dispatch({ type: 'overlay', mode: { kind: 'onboarding', screen: 'import' } })
  const welcome = await overlay()
  const start = welcome.locator('.import-card footer .btn.primary')
  await expect(start).toHaveText('Bring 2 Aboard')
  await welcome.locator('.import-card-list label', { hasText: 'Chrome' }).click()
  await welcome.locator('.import-card-list label', { hasText: 'Arc · Personal' }).click()
  await expect(start).toHaveText('Bring 2 Aboard')

  await start.click()

  await expect(welcome.locator('.all-aboard h1')).toHaveText('All aboard.')
  const snapshot = await state()
  const added = snapshot.spaces.slice(before)
  expect(added.map((addedSpace) => addedSpace.name)).toEqual(['Work', 'Chrome'])
  expect(new Set(snapshot.spaces.map((existing) => existing.profileId)).size).toBe(snapshot.spaces.length)
  expect(added[1].pinned).toMatchObject([{ kind: 'folder', name: 'Bookmarks', children: [{ url: `${base}/bookmarked`, title: 'Kept' }] }])
})

test('a new space with a profile of its own becomes the current space, and shares no storage or cookies with the first', async () => {
  await openTab('/storage')
  const firstPage = await pageWithUrl('/storage')
  await firstPage.evaluate(() => localStorage.setItem('who', 'space-a'))
  const first = await space()

  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#3fa7d6', profileId: 'new' })

  const snapshot = await state()
  expect(snapshot.spaces).toHaveLength(2)
  expect(snapshot.activeSpaceId).not.toBe(first.id)
  expect((await space()).profileId).not.toBe(first.profileId)

  await openTab('/storage-b')

  const secondPage = await pageWithUrl('/storage-b')
  expect(await secondPage.evaluate(() => localStorage.getItem('who'))).toBeNull()
  // Same origin, different profile: cookies are separate too. The cookie store has it once the promise resolves.
  await secondPage.evaluate(() => (window as any).cookieStore.set('k', 'b'))
  expect(await firstPage.evaluate(() => document.cookie)).not.toContain('k=b')
})

test('bookmarks files YARC exported bring back their spaces: two with the same name as two, and of two named like one already here, one joins it', async () => {
  await importBookmarksFile(`<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><H3 YARC_SPACE="" YARC_EMOJI="📚" YARC_COLOR="#e8590c">📚 Reading</H3>
    <DL><p>
        <DT><A HREF="${base}/long-read">Long read</A>
    </DL><p>
</DL><p>`)

  expect((await state()).spaces.find((one) => one.name === 'Reading')).toMatchObject({ emoji: '📚', color: '#e8590c', pinned: [{ savedUrl: `${base}/long-read` }] })

  await importBookmarksFile(`<DL><p>${exportedSpace('Twins', '#3fa7d6', 'twin-one')}${exportedSpace('Twins', '#e0607e', 'twin-two')}</DL><p>`)

  expect((await state()).spaces.filter((one) => one.name === 'Twins').map((one) => one.color)).toEqual(['#3fa7d6', '#e0607e'])

  await importBookmarksFile(`<DL><p>${exportedSpace('Personal', '#3fa7d6', 'personal-one')}${exportedSpace('Personal', '#e0607e', 'personal-two')}</DL><p>`)

  expect((await state()).spaces.filter((one) => one.name === 'Personal')).toHaveLength(2)
})

test('another browser’s bookmarks file lands as one folder, however often it is imported', async () => {
  const html = `<DL><p><DT><H3>Toolbar</H3><DL><p><DT><A HREF="${base}/from-firefox">Firefox</A></DL><p></DL><p>`
  const pinnedFolders = async () => (await space()).pinned.filter((node) => node.kind === 'folder' && node.name === 'Bookmarks from bookmarks')

  await importBookmarksFile(html)
  await importBookmarksFile(html)

  expect(await pinnedFolders()).toHaveLength(1)
  expect(JSON.stringify(await pinnedFolders())).toContain(`${base}/from-firefox`)
})

test('Export Everything writes bookmarks with open tabs, history, extensions and a note into one folder', async () => {
  await openTab('/leaving')
  const folder = join(scratchFolder(), 'leaving-export')
  await answerSaveDialogWith(folder)

  await dispatch({ type: 'exportEverything' })

  expect(readFileSync(join(folder, 'Read me.txt'), 'utf8')).toContain('Everything YARC keeps')
  expect(readFileSync(join(folder, 'Bookmarks.html'), 'utf8')).toMatch(new RegExp(`YARC_TODAY="">Open tabs</H3>[\\s\\S]*${base}/leaving`))
  expect(readFileSync(join(folder, 'History.csv'), 'utf8')).toContain(`"${base}/leaving"`)
  expect(readFileSync(join(folder, 'Extensions.html'), 'utf8')).toContain('<TITLE>Extensions</TITLE>')
})

type Shade = 'white' | 'dark'
// From each clamped fill's oklch lightness: dark text from 0.55 up, white below.
// Light --accent/--set-fill clamp l to 0.32..0.50 (always white); dark --accent clamps 0.56..0.72 and --set-fill 0.55..0.72 (hover darkens 12%).
const READABLE_ON: { color: string; light: Record<'page' | 'settings' | 'settingsHover', Shade>; dark: Record<'page' | 'settings' | 'settingsHover', Shade> }[] = [
  { color: '#eeeeee', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'dark' } },
  { color: '#dcdddc', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'dark' } },
  { color: '#a0a0a0', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'dark' } },
  { color: '#787778', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'white' } },
  { color: '#1f2f80', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'white' } }
]

const shadeOf = (color: string) => {
  const [first, second, third] = color.match(/[\d.]+/g)!.map(Number)
  const lightness = color.startsWith('oklch') || color.startsWith('oklab') ? first : (first + second + third) / 765
  return lightness > 0.95 ? 'white' : lightness < 0.3 ? 'dark' : `grey ${color}`
}

async function paintSpace(color: string, appearance: 'light' | 'dark', ...pages: Page[]): Promise<void> {
  await dispatch({ type: 'settings', patch: { chromeStyle: 'space' } })
  await dispatch({ type: 'updateSpace', id: (await space()).id, color, appearance, background: '' })
  for (const page of pages)
    await expect
      .poll(() => page.evaluate(() => [getComputedStyle(document.documentElement).getPropertyValue('--space'), document.documentElement.dataset.appearance]))
      .toEqual([color, appearance])
}

async function filledButtonIn(page: Page, holder: string) {
  await page.evaluate((selector) => {
    document.getElementById('test-button')?.remove()
    const button = document.querySelector(selector)!.appendChild(document.createElement('button'))
    button.id = 'test-button'
    button.className = 'btn primary'
    button.textContent = 'Continue'
  }, holder)
  const button = page.locator('#test-button')
  return async (hovered: boolean) => {
    if (hovered) await button.hover()
    else await page.mouse.move(0, 0)
    return shadeOf(
      await button.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished))
        return getComputedStyle(element).color
      })
    )
  }
}

async function openSettings(appearance: 'light' | 'dark'): Promise<Page> {
  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  const settings = await overlay()
  // Panels follow the system's appearance, not the space's.
  await settings.emulateMedia({ colorScheme: appearance })
  await expect(settings.locator('.panel.sheet.settings')).toBeVisible()
  return settings
}

for (const appearance of ['light', 'dark'] as const)
  test(`filled buttons in the sidebar and in Settings, and switches that are on, stay readable on any space color, also on hover, in ${appearance} appearance`, async () => {
    const ui = await sidebar()
    const settings = await openSettings(appearance)
    for (const { color, ...expected } of READABLE_ON) {
      await paintSpace(color, appearance, ui, settings)

      const textInSidebar = await filledButtonIn(ui, 'body')
      const textInSettings = await filledButtonIn(settings, '.panel.sheet.settings')

      expect(await textInSidebar(false), `${color}, in the sidebar`).toBe(expected[appearance].page)
      expect(await textInSettings(false), color).toBe(expected[appearance].settings)
      expect(await textInSettings(true), `${color}, hovered`).toBe(expected[appearance].settingsHover)

      const knob = await settings.evaluate(() => {
        const toggle = document.querySelector('.panel.sheet.settings')!.appendChild(document.createElement('input'))
        toggle.type = 'checkbox'
        toggle.className = 'switch'
        toggle.checked = true
        return getComputedStyle(toggle, '::before').backgroundColor
      })

      expect(shadeOf(knob), `${color}, a switch`).toBe(expected[appearance].page)
    }
  })

test("a space's Sea background is drawn behind the sidebar until it's turned off, then the start surface shows the sea; its waves move while the window is in front, and stop once it is hidden", async () => {
  const ui = await sidebar()
  const { id } = await space()
  await dispatch({ type: 'settings', patch: { chromeStyle: 'space' } })
  await expect(ui.locator('.start-surface')).toBeVisible()
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.focus())
  await dispatch({ type: 'updateSpace', id, background: 'sea' })
  await expect(ui.locator('body')).toHaveClass(/\bsea-space\b/)
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(1)

  await dispatch({ type: 'updateSpace', id, background: '' })

  await expect(ui.locator('body')).not.toHaveClass(/\bsea-space\b/)
  await expect(ui.locator('.start-surface .sea')).toHaveCount(1)
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(1)

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.hide())
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(0)
})
