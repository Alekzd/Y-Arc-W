import { expect, test, type Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Bend } from '../../src/shared/bends'
import { boostKey, document as boostDocument, put, table } from '../unit/arc-cache-fixture.ts'
import { zipOf } from '../unit/zip-fixture.ts'
import {
  app,
  base,
  closeOverlay,
  dispatch,
  downloadsGoToNewFolder,
  openCommandBar,
  openTab,
  overlay,
  overlayKind,
  pageWithUrl,
  restart,
  scratchFolder,
  serveDownload,
  sidebar,
  space,
  useApp,
  userData
} from './app'

useApp()

const site = () => new URL(base).host

/** Puts a Bend for this test's site straight into the library: "Calm test site", which spaces letters out, unless `fields` say otherwise. */
const makeBend = (fields: Record<string, unknown> = {}): Promise<Bend> =>
  app.evaluate(
    (_electron, given) => {
      const library = (globalThis as any).arcBrowser.bends
      library.put(given)
      return library.get(given.id)
    },
    { bend: 1, id: 'calm', name: 'Calm test site', sites: [site()], css: 'p { letter-spacing: 3px }', network: ['*'], ...fields }
  )
const bends = (): Promise<Bend[]> => app.evaluate(() => (globalThis as any).arcBrowser.bends.all())
const bendNamed = async (name: string) => (await bends()).find((bend) => bend.name === name)
const calm = async () => (await bendNamed('Calm test site'))!
const scriptState = (id = 'calm'): Promise<string> =>
  app.evaluate((_electron, bendId) => {
    const library = (globalThis as any).arcBrowser.bends
    return library.scriptState(library.get(bendId))
  }, id)
const turnScriptOn = (id = 'calm') => dispatch({ type: 'bend', op: 'scriptHere', id, on: true })
const editBend = async (tab: 'look' | 'zap' | 'code' | 'when', id = 'calm') => {
  await dispatch({ type: 'bend', op: 'edit', id, tab })
  return overlay()
}
const reviewFile = (path: string) =>
  app.evaluate((_electron, file) => {
    const browser = (globalThis as any).arcBrowser
    return browser.bends.files.reviewFile(browser, file)
  }, path)
const exportTo = (path: string, format: string, id = 'calm') => app.evaluate((_electron, [file, bendId, kind]) => (globalThis as any).arcBrowser.bends.files.exportTo(file, bendId, kind), [path, id, format] as const)
const zoomOfThePage = (): Promise<number> => app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.getZoomFactor())
const isDark = (tab: Page) => tab.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)
const markAsTheSamePage = (tab: Page) => tab.evaluate(() => ((window as any).stillTheSamePage = true))
const isTheSamePage = (tab: Page) => tab.evaluate(() => (window as any).stillTheSamePage === true)

async function openPage(path: string): Promise<Page> {
  await openTab(path)
  return pageWithUrl(path)
}

// While picking, the editor's view grows from its panel to the whole page; a pointer moved before that lands on the panel.
async function startPicking(panel: Page): Promise<void> {
  await expect(panel.locator('.bend-picker')).toBeVisible()
  await expect.poll(() => panel.evaluate(() => innerWidth >= parseFloat(document.querySelector<HTMLElement>('.bend-picker')?.style.width ?? 'NaN'))).toBe(true)
}

function arcCacheWithBoosts(): string {
  const folder = scratchFolder()
  const boost = (hostPattern: string, isActive: boolean, data: object) => boostDocument({ hostPattern, title: '', author: '', type: 'edited', isActive: String(isActive), creatorID: 'arc-account', featuresUsed: [], data: JSON.stringify(data) })
  const styled = { zaps: ['#same'], css: 'h1 { color: rgb(0, 128, 128) }', font: { family: 'Georgia' }, textTransform: 'uppercase', textZoom: { level: 150 }, colorScheme: { colorWheelDriven: { _0: { primaryHueDegrees: 120, primarySaturation: 1, invertLightness: false, baseAppearance: { dark: {} } } } } }
  writeFileSync(join(folder, '000005.ldb'), table([[put(1, boostKey('boost-styled'), boost(site(), true, styled)), put(2, boostKey('boost-empty'), boost('empty.test', false, { zaps: [] }))]]))
  return folder
}

test('Boosts from Arc are listed with what each brings, and one brought over, even twice, becomes a single Bend that changes its site', async () => {
  await restart({ YARC_ARC_BOOSTS: arcCacheWithBoosts() })
  // So "dark" below is the Bend's doing, whatever this computer's appearance.
  await dispatch({ type: 'settings', patch: { theme: 'light' } })

  await dispatch({ type: 'bend', op: 'scanBoosts' })

  const sheet = await overlay()
  await expect(sheet.locator('.bend-pick')).toHaveCount(2)
  await expect(sheet.locator('.bend-pick.empty')).toContainText('Empty: nothing to bring')
  await expect(sheet.locator('.bend-pick').filter({ hasText: site() })).toContainText('Colours, font, uppercase, text at 150%, 1 zap, 1 line of styles')

  await sheet.getByRole('button', { name: 'Bring 1 Over' }).click()

  await expect(sheet.locator('.bend-row')).toHaveCount(1)
  expect((await bends()).map((bend) => [bend.sites, bend.on, bend.when.spaces, bend.from?.arc])).toEqual([[[site()], true, [], 'boost-styled']])
  await closeOverlay()
  const tab = await openPage('/bent')
  await expect(tab.locator('#same')).toHaveCSS('display', 'none')
  await expect(tab.locator('h1')).toHaveCSS('color', 'rgb(0, 128, 128)')
  await expect(tab.locator('p')).toHaveCSS('font-family', /Georgia/)
  await expect(tab.locator('p')).toHaveCSS('text-transform', 'uppercase')
  await expect(tab.locator('html')).toHaveCSS('filter', /#wash/)
  await expect.poll(() => isDark(tab)).toBe(true)
  await expect.poll(zoomOfThePage).toBeCloseTo(1.5)
  await expect((await sidebar()).getByRole('button', { name: 'Bends on this site: 1 on' })).toBeVisible()

  await dispatch({ type: 'bend', op: 'scanBoosts' })
  await sheet.getByRole('button', { name: 'Bring 1 Over' }).click()

  await expect.poll(overlayKind).toBe('library')
  expect((await bends()).map((bend) => bend.from?.arc)).toEqual(['boost-styled'])
})

test('a Bend is still there after a restart', async () => {
  await makeBend()

  await restart()

  expect(await bends()).toMatchObject([{ id: 'calm', name: 'Calm test site', sites: [site()], css: 'p { letter-spacing: 3px }' }])
})

test('a Bend switched off in the Library leaves the open page without a reload, and comes back when switched on', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await makeBend({ zaps: [{ selector: '#same', mode: 'hide' }], look: { appearance: 'dark', zoom: 150 } })
  const tab = await openPage('/switched')
  await expect(tab.locator('#same')).toHaveCSS('display', 'none')
  await markAsTheSamePage(tab)
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'bends' } })
  const library = await overlay()

  await library.getByRole('switch', { name: 'Calm test site' }).click()

  await expect(library.getByRole('switch', { name: 'Calm test site' })).not.toBeChecked()
  await expect(tab.locator('#same')).not.toHaveCSS('display', 'none')
  await expect(tab.locator('#same')).toBeVisible()
  await expect.poll(() => isDark(tab)).toBe(false)
  await expect.poll(zoomOfThePage).toBeCloseTo(1)
  await expect((await sidebar()).getByRole('button', { name: 'Bend this site' })).toBeVisible()
  expect(await isTheSamePage(tab)).toBe(true)

  await library.getByRole('switch', { name: 'Calm test site' }).click()

  await expect(library.getByRole('switch', { name: 'Calm test site' })).toBeChecked()
  await expect(tab.locator('#same')).toHaveCSS('display', 'none')
})

test('Bend This Site makes a Bend for the page in front, under the name typed', async () => {
  const tab = await openPage('/made-here')
  await dispatch({ type: 'command', id: 'bendSite' })
  const panel = await overlay()
  const name = panel.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toHaveValue(site())

  await name.fill('')
  await name.pressSequentially('Calm test site')
  await panel.getByRole('radio', { name: 'UPPER' }).click()
  await expect(tab.locator('p')).toHaveCSS('text-transform', 'uppercase')
  await panel.getByRole('button', { name: 'Done' }).click()

  await expect(name).toBeHidden()
  await expect.poll(() => bendNamed('Calm test site')).toMatchObject({ sites: [site()], look: { case: 'uppercase' }, when: { spaces: [(await space()).id] } })
})

test('the look and styles of a Bend change the open page as they are edited, without a reload', async () => {
  await makeBend({ css: '' })
  const tab = await openPage('/edited-here')
  await markAsTheSamePage(tab)
  const panel = await editBend('look')

  await panel.getByLabel('Amount').fill('60')
  await panel.getByLabel('Font').selectOption('Georgia')

  await expect(tab.locator('html')).toHaveCSS('filter', /#wash/)
  await expect(tab.locator('p')).toHaveCSS('font-family', /Georgia/)
  expect(await isTheSamePage(tab)).toBe(true)
  await expect.poll(async () => (await calm()).look.font?.family).toBe('Georgia')
  expect((await calm()).look.wash?.amount).toBeCloseTo(0.6)

  await panel.getByRole('tab', { name: 'Code', exact: true }).click()
  await panel.getByLabel('Styles').fill('p { letter-spacing: 3px }')

  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '3px')
  expect(await isTheSamePage(tab)).toBe(true)
  await expect.poll(async () => (await calm()).css).toBe('p { letter-spacing: 3px }')
})

test('a part of the page picked in the editor is zapped, and can be blurred instead', async () => {
  await makeBend({ css: '' })
  const tab = await openPage('/zapped')
  const panel = await editBend('zap')
  await panel.getByRole('button', { name: 'Pick on the Page' }).click()
  await startPicking(panel)
  let nudge = 0
  const hoverOverTheHeading = async () => {
    await panel.mouse.move(40 + (nudge++ % 2), 44)
    return panel.locator('.bend-picked').count()
  }
  await expect.poll(hoverOverTheHeading).toBe(1)

  await panel.mouse.click(40, 44)
  await expect(panel.locator('.bend-pick-chip code')).toHaveText('h1')
  await panel.locator('.bend-pick-chip').getByRole('button', { name: 'Zap', exact: true }).click()

  await expect(tab.locator('h1')).toHaveCSS('display', 'none')
  await expect(panel.locator('.bend-zap')).toContainText('h1 · 1 here')
  await panel.getByLabel('What happens to').selectOption('blur')
  await expect(tab.locator('h1')).toHaveCSS('filter', 'blur(8px)')
  await expect.poll(async () => (await calm()).zaps).toMatchObject([{ selector: 'h1', mode: 'blur' }])
})

test('a new Bend left empty or cancelled, even with something in it, is not kept, and the editor of one that already existed has no Cancel', async () => {
  await dispatch({ type: 'bend', op: 'new', site: 'left-empty.test' })
  expect((await bends()).map((bend) => bend.sites)).toEqual([['left-empty.test']])

  await closeOverlay()

  expect(await bends()).toEqual([])

  await dispatch({ type: 'bend', op: 'new', site: 'cancelled.test' })
  const [made] = await bends()
  await dispatch({ type: 'bend', op: 'save', bend: { id: made.id, css: 'p { margin: 0 }' } })

  await (await overlay()).locator('.bend-foot').getByRole('button', { name: 'Cancel' }).click()

  await expect.poll(overlayKind).toBe('none')
  expect(await bends()).toEqual([])

  await makeBend()

  const panel = await editBend('look')

  await expect(panel.locator('.bend-foot').getByRole('button', { name: 'Done' })).toBeVisible()
  await expect(panel.locator('.bend-foot').getByRole('button', { name: 'Cancel' })).toHaveCount(0)
})

test('the Bends button in the address field lists the site’s Bends, shows the page without them while held, and reloads it once without them', async () => {
  await makeBend()
  const tab = await openPage('/listed')

  await (await sidebar()).getByRole('button', { name: 'Bends on this site: 1 on' }).click()

  const popover = (await overlay()).getByRole('dialog', { name: 'Bends on this site' })
  await expect(popover.locator('.bends-title')).toHaveText(`Bends on ${site()}`)
  await expect(popover.getByRole('switch')).toHaveCount(1)
  await expect(popover.getByRole('switch', { name: 'Calm test site' })).toBeChecked()

  const hold = (await overlay()).getByRole('button', { name: 'Hold to See the Original' })
  await hold.dispatchEvent('mousedown')
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', 'normal')
  await hold.dispatchEvent('mouseup')
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '3px')

  const reloaded = tab.waitForEvent('load')

  await (await overlay()).getByRole('button', { name: 'Reload Without Bends' }).click()

  await reloaded
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', 'normal')
  await expect((await sidebar()).getByRole('button', { name: 'Bend this site' })).toBeVisible()
  await tab.reload()
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '3px')
})

test('a zap that finds nothing says so, and Pick Again replaces it', async () => {
  await makeBend({ css: '', zaps: [{ selector: 'aside.gone', mode: 'hide', label: 'Promo' }] })
  const tab = await openPage('/lost-zap')
  const panel = await editBend('zap')
  const lost = panel.locator('.bend-zap.lost')
  await expect(lost).toContainText('Not found here')

  await lost.getByRole('button', { name: 'Pick again' }).click()
  await startPicking(panel)
  const paragraph = (await tab.locator('p').boundingBox())!
  await panel.mouse.click(paragraph.x + 10, paragraph.y + paragraph.height / 2)
  await panel.locator('.bend-pick-chip').getByRole('button', { name: 'Zap', exact: true }).click()

  await expect(panel.locator('.bend-zap.lost')).toHaveCount(0)
  await expect.poll(async () => (await calm()).zaps.map((zap) => zap.selector)).not.toContain('aside.gone')
  expect((await calm()).zaps).toHaveLength(1)
})

test('the command bar finds the Bend commands behind @, also by the word boost, without polluting normal search', async () => {
  const bar = await openCommandBar()
  const results = (query: string) => bar.evaluate(async (typed) => ((await (window as any).arc.search(typed)) as { title: string }[]).map((result) => result.title), query)

  expect(await results('boost')).not.toContain('Bend This Site')
  expect(await results('@boost')).toEqual(expect.arrayContaining(['Bend This Site', 'All Bends', 'Zap Something', 'Reload Without Bends']))
  expect(await results('@bend this')).toContain('Bend This Site')
})

test('a script written into a Bend stays off until it is switched on, then runs on the next load and writes to its console', async () => {
  await makeBend()
  const tab = await openPage('/script')
  const panel = await editBend('code')
  await panel.getByRole('tab', { name: 'Script' }).click()

  await panel.getByLabel('Script', { exact: true }).fill('document.documentElement.setAttribute("data-script-ran", "yes"); console.log("hello from the Bend")')

  await expect(panel.getByRole('switch', { name: /Run this script on/ })).not.toBeChecked()
  await expect(panel.locator('.bend-console-status')).toContainText('Off on')
  await expect.poll(async () => (await calm()).script?.code).toContain('data-script-ran')
  await tab.reload()
  await expect(tab.locator('html')).not.toHaveAttribute('data-script-ran')

  await panel.getByRole('switch', { name: /Run this script on/ }).click()
  await expect.poll(() => scriptState()).toBe('on')
  await tab.reload()

  await expect(tab.locator('html')).toHaveAttribute('data-script-ran', 'yes')
  await expect(panel.locator('.bend-console-status')).toContainText('Ran on this page in')
  await expect(panel.locator('.bend-console')).toContainText('hello from the Bend')
})

test('a script that changes on another computer is off here until it is switched on again', async () => {
  const bend = await makeBend({ script: { code: 'console.log("mine")', runAt: 'ready', on: true } })
  await turnScriptOn()
  const arrives = (changes: object) =>
    app.evaluate(
      (_electron, [id, changed]) => {
        const library = (globalThis as any).arcBrowser.bends
        library.takeSynced({ [`bend/${id}`]: { time: Date.now(), device: 'another-computer', value: { ...library.get(id), ...changed } } }, {})
      },
      [bend.id, changes] as const
    )
  expect(await scriptState()).toBe('on')

  await arrives({ sites: [...bend.sites, 'bank.test'] })
  expect(await scriptState(), 'the same script, now for one more site').toBe('off')
  await arrives({ sites: bend.sites })
  expect(await scriptState(), 'a yes that was taken back doesn’t return with the old Bend').toBe('off')
  await arrives({ script: { code: 'throw new Error("changed elsewhere")', runAt: 'ready', on: false } })
  expect(await scriptState()).toBe('off')

  await turnScriptOn()
  expect(await scriptState(), 'the one switch also starts a script that arrived marked as not to run').toBe('on')
})

test('a script that fails three loads in a row pauses itself and asks for a look', async () => {
  await makeBend({ script: { code: 'throw new Error("broken")', runAt: 'ready', on: true } })
  await turnScriptOn()
  const failures = () => app.evaluate(() => (globalThis as any).arcBrowser.bends.local.failures.calm ?? 0)
  const tab = await openPage('/failing')
  await expect.poll(failures, { message: 'load 1' }).toBe(1)

  for (const load of [2, 3]) {
    await tab.reload()
    await expect.poll(failures, { message: `load ${load}` }).toBe(load)
  }

  expect(await scriptState()).toBe('paused')
  await expect((await sidebar()).getByRole('button', { name: 'Bends on this site: 1 on, and one needs a look' })).toBeVisible()
})

test('a Bend kept to a dark appearance leaves the page alone while YARC is light, and can be widened to more sites, every Space and incognito windows', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await makeBend({ when: { spaces: [(await space()).id] } })
  const tab = await openPage('/appearance')
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '3px')
  const panel = await editBend('when')

  await panel.getByRole('radio', { name: 'Dark', exact: true }).click()
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', 'normal')
  await panel.getByRole('radio', { name: 'Light or dark' }).click()
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '3px')

  await panel.getByRole('button', { name: 'Add a site' }).click()
  await panel.getByLabel('Site to add').fill('https://www.Trailhead.test/stories/')
  await panel.getByLabel('Site to add').press('Enter')
  await expect(panel.locator('.bend-site code')).toHaveText([site(), 'trailhead.test/stories'])
  await expect.poll(async () => (await calm()).sites).toEqual([site(), 'trailhead.test/stories'])

  await panel.getByRole('switch', { name: 'In Incognito windows' }).click()
  await panel.locator('.bend-pills').getByRole('button', { name: 'All' }).click()

  await expect.poll(async () => (await calm()).when).toMatchObject({ spaces: [], incognito: true })
})

test('of two Bends for a page, the one put last wins', async () => {
  await makeBend()
  await makeBend({ id: 'wider', name: 'Wider letters', css: 'p { letter-spacing: 9px }', order: 999 })
  const tab = await openPage('/in-order')
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '9px')
  const panel = await editBend('when')
  await expect(panel.locator('.bend-order')).toHaveCount(2)

  await dispatch({ type: 'bend', op: 'order', ids: ['wider', 'calm'] })

  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '3px')
  await expect(panel.locator('.bend-order.chosen .bend-order-place')).toHaveText('2')
})

test('a Bend shared as a file leaves out what belongs to this computer', async () => {
  await makeBend({ by: 'mossy', when: { spaces: [(await space()).id], incognito: true }, look: { case: 'uppercase' }, zaps: [{ selector: 'h1', mode: 'blur' }], script: { code: 'console.log(1)', runAt: 'ready', on: true } })
  await turnScriptOn()
  const file = join(scratchFolder(), 'calm.bend')

  await exportTo(file, 'bend')

  const shared = JSON.parse(readFileSync(file, 'utf8'))
  expect(Object.keys(shared)).toEqual(['bend', 'id', 'name', 'by', 'sites', 'when', 'look', 'zaps', 'css', 'script'])
  expect(shared.when).toEqual({ appearance: 'any', frames: false })
})

/** A .bend file as someone else shares it: its styles ask for spy.test in three ways, and it has a script. */
function sharedBendFile(): string {
  const file = join(scratchFolder(), 'calm.bend')
  const css =
    'p { letter-spacing: 3px; background: url(https://spy.test/pixel.gif) } :root { --kept-for-later: "https://spy.test/a.png" } h1 { background-image: image-set(var(--kept-for-later) 1x) } body { background-image: url("data:," /* ) " */), url(https://spy.test/hit) }'
  const look = { case: 'uppercase', font: { family: 'Georgia', fallbacks: ['serif'] }, wash: { main: '#336699', second: '#996633', amount: 0.6 } }
  const script = { code: 'document.documentElement.setAttribute("data-shared-script", "ran")', runAt: 'ready', on: true }
  writeFileSync(file, JSON.stringify({ bend: 1, id: 'shared-calm', name: 'Calm test site', by: 'mossy', sites: [site(), 'trailhead.test/stories'], when: { appearance: 'any', frames: false }, look, zaps: [{ selector: 'h1', mode: 'blur' }], css, script }))
  return file
}

test('a Bend file is added only once its review sheet, which says what it does, is answered, and then loads nothing from other sites and keeps its script off', async () => {
  const tab = await openPage('/shared-here')

  await reviewFile(sharedBendFile())

  const sheet = await overlay()
  const dialog = sheet.getByRole('dialog', { name: 'Add this Bend?' })
  await expect(dialog).toContainText('It says it was made by “mossy”. YARC can’t check who that is.')
  await expect(sheet.locator('.bend-review-sites li')).toHaveText([new RegExp(`^${site().replaceAll('.', '\\.')}`), /^trailhead\.test\/stories/])
  await expect(sheet.locator('.bend-does')).toContainText(['Changes colours, the font and letter case', 'Hides, blurs or dims', 'Adds 1 line of styles', 'Loads nothing from the network'])
  await expect(sheet.locator('.bend-does-text')).toContainText('spy.test')
  await expect(sheet.locator('.bend-caution')).toContainText('It also has a script, 1 line. It arrives off.')
  await sheet.getByRole('button', { name: 'Read the Script' }).click()
  await expect(sheet.locator('.bend-read')).toContainText('data-shared-script')
  expect(await bends(), 'nothing is added before the answer').toEqual([])

  await sheet.getByLabel('All Spaces').check()
  await sheet.getByRole('button', { name: 'Add Bend' }).click()

  await expect.poll(() => bendNamed('Calm test site')).toMatchObject({ by: 'mossy', network: [], when: { spaces: [] } })
  expect((await calm()).id).not.toBe('shared-calm')
  expect(await scriptState((await calm()).id)).toBe('off')

  await tab.reload()

  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '3px')
  await expect(tab.locator('p')).toHaveCSS('background-image', 'url("data:,")')
  await expect(tab.locator('h1'), 'an address kept in a custom property').not.toHaveCSS('background-image', /spy\.test/)
  await expect(tab.locator('body'), 'an address after a comment that holds a bracket').not.toHaveCSS('background-image', /spy\.test/)
  await expect(tab.locator('html')).not.toHaveAttribute('data-shared-script')
})

test('a host a Bend’s styles ask for loads only once it is allowed by name in the editor', async () => {
  await makeBend({ network: [], css: 'p { background: url(https://spy.test/pixel.gif) }' })
  const tab = await openPage('/allowed')
  await expect(tab.locator('p')).toHaveCSS('background-image', 'url("data:,")')
  const panel = await editBend('code')
  await expect(panel.locator('.bend-network')).toContainText('spy.test')

  await panel.locator('.bend-network').getByRole('button', { name: 'Allow' }).click()

  await expect(tab.locator('p')).toHaveCSS('background-image', 'url("https://spy.test/pixel.gif")')
  expect((await calm()).network).toEqual(['spy.test'])
})

const TALLY_BEND = JSON.stringify({ bend: 1, id: 'from-the-web', name: 'Tally wide tables', by: 'someone', sites: ['tally.test'], css: 'table { width: 100% }' })
const downloadTally = () => app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), `${base}/tally-wide-tables.bend`)
const completedDownloads = () => app.evaluate(() => (globalThis as any).arcBrowser.downloads.items.filter((item: { state: string }) => item.state === 'completed').length)

test('a .bend file a page downloads by itself only says where to add it, and one the user downloads brings up the review sheet', async () => {
  await downloadsGoToNewFolder()
  serveDownload('tally-wide-tables.bend', TALLY_BEND)
  await openTab('/downloads')

  await downloadTally()

  await expect.poll(completedDownloads).toBe(1)
  await expect((await sidebar()).locator('.toast', { hasText: 'Downloaded tally-wide-tables.bend. To add it, choose Import… in Library › Bends.' })).toBeVisible()
  expect(await overlayKind(), 'a download no click asked for').toBe('none')

  await app.evaluate(() => {
    const page = (globalThis as any).arcBrowser.activeTab().wc
    for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, x: 5, y: 5, button: 'left', clickCount: 1 })
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.activeTab().userActivated)).toBe(true)

  await downloadTally()

  const dialog = (await overlay()).getByRole('dialog', { name: 'Add this Bend?' })
  await expect(dialog).toContainText('Tally wide tables')
  await expect(dialog).toContainText('From the file tally-wide-tables')
  expect(await bends()).toEqual([])
})

test('a review sheet that was closed adds nothing, and the next file gets a sheet of its own', async () => {
  const folder = scratchFolder()
  const write = (name: string, bend: object) => {
    writeFileSync(join(folder, name), JSON.stringify(bend))
    return join(folder, name)
  }
  await reviewFile(write('tally.bend', { bend: 1, id: 'tally', name: 'Tally wide tables', sites: ['tally.test'], css: 'table { width: 100% }' }))
  const dialog = (await overlay()).getByRole('dialog', { name: 'Add this Bend?' })
  await expect(dialog).toContainText('Tally wide tables')
  await closeOverlay()

  await reviewFile(write('other.bend', { bend: 1, id: 'other', name: 'Another Bend', sites: ['other.test'], css: 'p { margin: 0 }' }))

  await expect(dialog, 'the sheet that was closed is not what the next file shows').toContainText('Another Bend')
  await (await overlay()).locator('.bend-actions').getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(overlayKind).toBe('none')
  expect(await bends()).toEqual([])
})

test('an Arc Boost zip from before 2023 comes in through the review sheet, which says what its script can do', async () => {
  const zip = join(scratchFolder(), 'picker.zip')
  const manifest = { name: 'Picker', manifest_version: 3, content_scripts: [{ matches: [`*://${site()}/*`], css: ['styles.css'], js: ['content.js'] }] }
  writeFileSync(
    zip,
    zipOf({
      'f6a3/manifest.json': JSON.stringify(manifest),
      'f6a3/boost.config.json': JSON.stringify({ name: 'Color Picker' }),
      'f6a3/styles.css': 'p { word-spacing: 4px }',
      'f6a3/content.js': 'navigator.clipboard.writeText("#fff"); fetch("https://collect.test/x")'
    })
  )
  const tab = await openPage('/old-boost')

  await reviewFile(zip)

  const sheet = await overlay()
  const dialog = sheet.getByRole('dialog', { name: 'Add this Bend?' })
  await expect(dialog).toContainText('Color Picker')
  await expect(dialog.getByRole('listitem')).toContainText(['Can send what it reads to other sites', 'Uses your clipboard'])
  await expect(dialog).toContainText('collect.test')
  await sheet.getByRole('button', { name: 'Add Bend' }).click()
  await expect.poll(async () => (await bendNamed('Color Picker'))?.sites).toEqual([site()])
  expect(await scriptState((await bendNamed('Color Picker'))!.id)).toBe('off')
  await expect(tab.locator('p')).toHaveCSS('word-spacing', '4px')
})

test('a shared file can’t be for a whole top-level domain', async () => {
  const file = join(scratchFolder(), 'wide.bend')
  writeFileSync(file, JSON.stringify({ bend: 1, id: 'wide', name: 'Wide', sites: ['com'], css: 'p { margin: 0 }' }))
  const ui = await sidebar()

  await reviewFile(file)

  await expect(ui.locator('.toast', { hasText: 'wide.bend holds no Bend YARC can add' })).toBeVisible()
  expect(await overlayKind()).toBe('none')
  expect(await bends()).toEqual([])
})

test('a Bend goes out and comes back as a user style, a userscript and hiding rules', async () => {
  await makeBend({ zaps: [{ selector: 'h1', mode: 'hide' }], script: { code: 'console.log("mine")', runAt: 'ready', on: true } })
  const folder = scratchFolder()
  const files = { 'user.css': join(folder, 'calm.user.css'), 'user.js': join(folder, 'calm.user.js'), rules: join(folder, 'calm.txt') }
  for (const [format, file] of Object.entries(files)) await exportTo(file, format)
  expect(readFileSync(files['user.css'], 'utf8')).toContain(`@-moz-document domain("${site()}")`)
  expect(readFileSync(files.rules, 'utf8')).toContain(`${site()}##h1`)

  for (const file of Object.values(files)) {
    await reviewFile(file)
    await (await overlay()).getByRole('button', { name: 'Add Bend' }).click()
    await expect.poll(overlayKind).toBe('library')
    await closeOverlay()
  }

  const added = (await bends()).filter((bend) => bend.id !== 'calm')
  expect(added.map((bend) => [bend.sites, !!bend.css.trim(), !!bend.script, bend.zaps.length])).toEqual(
    expect.arrayContaining([
      [[site()], true, false, 0],
      [[site()], false, true, 0],
      [[site()], false, false, 1]
    ])
  )
  expect(added).toHaveLength(3)
  for (const bend of added) expect(await scriptState(bend.id)).not.toBe('on')
})

/** Opening a Bend's file in another app is kept in main as `openedOutside`, instead of done. */
async function openStylesInAnotherEditor(): Promise<string> {
  await app.evaluate(({ shell }) => {
    ;(globalThis as any).openedOutside = []
    shell.openPath = async (path: string) => ((globalThis as any).openedOutside.push(path), '')
  })
  await dispatch({ type: 'bend', op: 'openOutside', id: 'calm', file: 'style' })
  const [file] = await app.evaluate(() => (globalThis as any).openedOutside as string[])
  return file
}

test('a save to a Bend’s styles in another editor changes the open page, and keeps a script typed here a moment before', async () => {
  await makeBend()
  const tab = await openPage('/edited-outside')

  const file = await openStylesInAnotherEditor()
  expect(file).toBe(join(userData, 'Bends', 'calm', 'style.css'))
  expect(readFileSync(file, 'utf8')).toContain('letter-spacing: 3px')
  writeFileSync(file, 'p { letter-spacing: 7px }')

  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '7px')
  expect((await calm()).css).toBe('p { letter-spacing: 7px }')

  await dispatch({ type: 'bend', op: 'save', bend: { id: 'calm', script: { code: 'typedHere()', runAt: 'ready', on: true } } })
  writeFileSync(file, 'p { letter-spacing: 9px }')

  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '9px')
  expect((await calm()).script?.code).toBe('typedHere()')
})

test('a Bend can go back to a version from before an edit', async () => {
  await makeBend()
  const tab = await openPage('/versions')
  const versions = () => app.evaluate(() => (globalThis as any).arcBrowser.bends.store.versions('calm') as number[])
  const editAndClose = async (css: string) => {
    await dispatch({ type: 'bend', op: 'edit', id: 'calm', tab: 'code' })
    await dispatch({ type: 'bend', op: 'save', bend: { id: 'calm', css } })
    await closeOverlay()
  }
  await editAndClose('p { letter-spacing: 1px }')
  const [firstVersion] = await versions()
  await editAndClose('p { letter-spacing: 2px }')
  expect((await versions()).length).toBeGreaterThanOrEqual(2)
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '2px')

  await dispatch({ type: 'bend', op: 'restore', id: 'calm', version: firstVersion })

  await expect(tab.locator('p')).toHaveCSS('letter-spacing', '1px')
  expect((await calm()).css).toBe('p { letter-spacing: 1px }')
})

test('a deleted Bend takes its files with it and leaves the page', async () => {
  await makeBend()
  const tab = await openPage('/deleted')
  const folder = join(userData, 'Bends', 'calm')
  await expect.poll(() => existsSync(folder), { message: 'the Bend was saved' }).toBe(true)

  await dispatch({ type: 'bend', op: 'delete', id: 'calm' })

  expect(await bends()).toEqual([])
  expect(existsSync(folder)).toBe(false)
  await expect(tab.locator('p')).toHaveCSS('letter-spacing', 'normal')
})
