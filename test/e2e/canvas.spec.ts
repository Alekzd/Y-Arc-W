import { expect, test, type Page } from '@playwright/test'
import type { BoardItem } from '../../src/shared/canvas'
import { app, base, captureNextMenu, capturedMenuLabels, openTab, overlayKind, pageWithUrl, useSharedApp } from './app'

useSharedApp()

const CLIP_TYPE = 'application/x-yarc-canvas'
const LONGER_THAN_THE_WINDOW = 'a line that runs on well past the right edge of the window '.repeat(6)

interface OpenCanvas {
  id: string
  board: Page
}

/** A new canvas, shown in the window, holding only its title. */
async function openCanvas(name: string): Promise<OpenCanvas> {
  const id: string = await app.evaluate((_electron, name) => {
    const browser = (globalThis as any).arcBrowser
    const canvas = browser.canvases.create(browser.space, name)
    browser.activate(canvas.id)
    return canvas.id
  }, name)
  const board = await pageWithUrl(id)
  await expect(board.locator('.item.text')).toHaveText(name)
  return { id, board }
}

const savedItems = (canvas: OpenCanvas): Promise<BoardItem[]> => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.canvases.files(id).readScene()?.items ?? [], canvas.id)
const savedTexts = async (canvas: OpenCanvas) => (await savedItems(canvas)).flatMap((item) => (item.kind === 'text' ? [item.text] : []))
const savedImageFiles = (canvas: OpenCanvas): Promise<number> =>
  app.evaluate((_electron, id) => Object.keys((globalThis as any).arcBrowser.canvases.files(id).readImages()).length, canvas.id)
const savedAppearance = (canvas: OpenCanvas): Promise<string | undefined> => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.canvases.files(id).readScene()?.appearance, canvas.id)

/** Loads the canvas's page again and waits until the new page has loaded. */
async function reopen(canvas: OpenCanvas): Promise<void> {
  const loaded = canvas.board.waitForEvent('load')
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.canvases.page(id).wc.reload(), canvas.id)
  await loaded
}

const texts = (board: Page) => board.locator('.item.text')
const textBeingTyped = (board: Page) => board.locator('.item.text.editing')
const boxOf = async (part: ReturnType<Page['locator']>) => (await part.boundingBox())!

/** Starts a new text with the text tool, or a note with the note tool, by default in the empty part of the board left of the title. */
async function startWriting(board: Page, tool: 'text' | 'note', text: string, at = { x: 120, y: 200 }): Promise<void> {
  await board.keyboard.press(tool === 'text' ? 't' : 'n')
  await board.mouse.click(at.x, at.y)
  await expect(textBeingTyped(board)).toBeFocused()
  await board.keyboard.type(text)
}

const clickMiddleOf = async (board: Page, part: ReturnType<Page['locator']>) => {
  const box = await boxOf(part)
  await board.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

/** A note of two lines, selected but not being typed in. */
async function selectedNote(board: Page): Promise<void> {
  await startWriting(board, 'note', 'milk')
  await board.keyboard.press('Enter')
  await board.keyboard.type('eggs')
  await board.keyboard.press('Escape')
  await texts(board).nth(1).click()
}

const savedNote = async (canvas: OpenCanvas) => (await savedItems(canvas)).find((item) => item.kind === 'text' && item.card)

/** What a real paste hands the board, without touching the machine's clipboard. */
const paste = (board: Page, type: string, content: string) =>
  board.evaluate(
    ({ type, content }) => {
      const clipboard = new DataTransfer()
      clipboard.setData(type, content)
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
    },
    { type, content }
  )

const pasteAPicture = (board: Page) =>
  board.evaluate(async () => {
    const picture = document.createElement('canvas')
    picture.width = 320
    picture.height = 200
    picture.getContext('2d')!.fillRect(0, 0, 320, 200)
    const png = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, 'image/png'))
    const clipboard = new DataTransfer()
    clipboard.items.add(new File([png!], 'picture.png', { type: 'image/png' }))
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
  })

test.describe('writing on a canvas', () => {
  test('a text is saved while it is still being typed, its outline grows with it, and Tab indents it', async () => {
    const canvas = await openCanvas('Shopping')

    await startWriting(canvas.board, 'text', 'Buy chairs')

    await expect.poll(() => savedTexts(canvas)).toEqual(['Shopping', 'Buy chairs'])
    await expect(textBeingTyped(canvas.board)).toBeFocused()
    await canvas.board.keyboard.type(' for a sentence of some length')
    const text = await boxOf(textBeingTyped(canvas.board))
    await expect.poll(async () => (await boxOf(canvas.board.locator('.selection'))).width).toBeGreaterThanOrEqual(text.width)

    await canvas.board.keyboard.press('Tab')
    await canvas.board.keyboard.type('oat')

    await expect.poll(() => savedTexts(canvas)).toEqual(['Shopping', 'Buy chairs for a sentence of some length\toat'])
    await expect(textBeingTyped(canvas.board)).toBeFocused()
  })

  test('a text started and left empty is never saved', async () => {
    const canvas = await openCanvas('Empty text')
    await startWriting(canvas.board, 'text', 'x')
    await expect.poll(() => savedTexts(canvas)).toEqual(['Empty text', 'x'])

    await canvas.board.keyboard.press('Backspace')

    await expect.poll(() => savedTexts(canvas)).toEqual(['Empty text'])
  })

  test('typing past the edge of the window moves the view along with the caret, and leaves the board itself where it was', async () => {
    const canvas = await openCanvas('Long line')

    await startWriting(canvas.board, 'text', LONGER_THAN_THE_WINDOW)

    const caretRight = () => canvas.board.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().right)
    const boardEdges = await boxOf(canvas.board.locator('.board'))
    await expect.poll(caretRight).toBeLessThan(boardEdges.x + boardEdges.width)
    expect(await canvas.board.locator('.board').evaluate((board) => board.scrollLeft)).toBe(0)
  })

  test('a text already there is edited by Enter once selected, or by the text tool, which adds no second one', async () => {
    const canvas = await openCanvas('Tables')
    await clickMiddleOf(canvas.board, texts(canvas.board))

    await canvas.board.keyboard.press('Enter')

    await expect(textBeingTyped(canvas.board)).toBeFocused()
    await canvas.board.keyboard.type(' and lamps')
    await expect.poll(() => savedTexts(canvas)).toEqual(['Tables and lamps'])
    await canvas.board.keyboard.press('Escape')
    await expect(textBeingTyped(canvas.board)).toHaveCount(0)

    await canvas.board.keyboard.press('t')
    await clickMiddleOf(canvas.board, texts(canvas.board))

    await expect(textBeingTyped(canvas.board)).toBeFocused()
    await canvas.board.keyboard.type(' to buy')
    await expect.poll(() => savedTexts(canvas)).toEqual(['Tables and lamps to buy'])
  })
})

test.describe('notes on a canvas', () => {
  const NOTE_WIDTH = 280
  const PASTED_WIDTH = 420

  test('the note tool places a card that wraps what is typed in it', async () => {
    const canvas = await openCanvas('Notes')
    await startWriting(canvas.board, 'note', 'one line')
    const oneLine = await boxOf(textBeingTyped(canvas.board))

    await canvas.board.keyboard.type(' that goes on for long enough to need a second and a third row on a card this narrow')

    await expect.poll(async () => (await boxOf(textBeingTyped(canvas.board))).height).toBeGreaterThan(oneLine.height)
    expect((await boxOf(textBeingTyped(canvas.board))).width).toBe(NOTE_WIDTH)
    await expect.poll(() => savedNote(canvas)).toMatchObject({ card: true, wrapWidth: NOTE_WIDTH })
  })

  test('dragging with the text tool makes a text as wide as the drag', async () => {
    const { board } = await openCanvas('Drag')
    await board.keyboard.press('t')

    await board.mouse.move(120, 200)
    await board.mouse.down()
    await board.mouse.move(420, 260, { steps: 5 })
    await board.mouse.up()

    await expect(textBeingTyped(board)).toBeFocused()
    expect((await boxOf(textBeingTyped(board))).width).toBe(300)
  })

  test('a pasted paragraph is wrapped, and dragging its left handle makes it narrower and taller while its right side stays', async () => {
    const { board } = await openCanvas('Paragraph')

    await paste(board, 'text/plain', LONGER_THAN_THE_WINDOW)

    const paragraph = texts(board).nth(1)
    await expect.poll(async () => (await boxOf(paragraph)).width).toBe(PASTED_WIDTH)
    const handle = board.locator('.handle-w')
    // The handles are drawn for the size the board last measured, so grab one only once it sits on the paragraph's edge.
    const handleOnLeftEdge = async () => {
      const [text, grip] = [await boxOf(paragraph), await boxOf(handle)]
      return { width: text.width, atLeftEdge: Math.abs(grip.x + grip.width / 2 - text.x) <= 8, halfwayDown: Math.abs(grip.y + grip.height / 2 - (text.y + text.height / 2)) <= 2 }
    }
    await expect.poll(handleOnLeftEdge).toEqual({ width: PASTED_WIDTH, atLeftEdge: true, halfwayDown: true })
    const before = await boxOf(paragraph)
    const grip = await boxOf(handle)
    const grabbedAt = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }

    await board.mouse.move(grabbedAt.x, grabbedAt.y)
    await board.mouse.down()
    await board.mouse.move(grabbedAt.x + 200, grabbedAt.y, { steps: 5 })
    await board.mouse.up()

    await expect.poll(async () => (await boxOf(paragraph)).width).toBe(PASTED_WIDTH - 200)
    const after = await boxOf(paragraph)
    expect(after.height).toBeGreaterThan(before.height)
    expect(after.x + after.width).toBeCloseTo(before.x + before.width)
  })

  test('a click on a checkbox ticks it without starting to type, and undo unticks it', async () => {
    const canvas = await openCanvas('Checklist')
    await startWriting(canvas.board, 'note', '[ ] chairs')
    await canvas.board.keyboard.press('Escape')

    await canvas.board.locator('.item.text .box').click()

    await expect.poll(() => savedTexts(canvas)).toEqual(['Checklist', '[x] chairs'])
    await expect(textBeingTyped(canvas.board)).toHaveCount(0)
    await canvas.board.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => savedTexts(canvas)).toEqual(['Checklist', '[ ] chairs'])
  })

  test('Enter goes on with a list, and Enter on an empty list line ends it', async () => {
    const canvas = await openCanvas('List')
    await startWriting(canvas.board, 'note', '- milk')

    await canvas.board.keyboard.press('Enter')
    await canvas.board.keyboard.type('eggs')
    await canvas.board.keyboard.press('Enter')
    await canvas.board.keyboard.press('Enter')
    await canvas.board.keyboard.type('not on the list')

    await expect.poll(() => savedTexts(canvas)).toEqual(['List', '- milk\n- eggs\nnot on the list'])
  })

  test('Tab puts a list line one level deeper and Shift+Tab takes it back, each with the caret where it was', async () => {
    const canvas = await openCanvas('Levels')
    await startWriting(canvas.board, 'note', '- oat')

    await canvas.board.keyboard.press('Tab')
    await canvas.board.keyboard.type(' milk')

    await expect.poll(() => savedTexts(canvas)).toEqual(['Levels', '\t- oat milk'])
    await canvas.board.keyboard.press('Shift+Tab')
    await canvas.board.keyboard.type(', please')
    await expect.poll(() => savedTexts(canvas)).toEqual(['Levels', '- oat milk, please'])
  })
})

test.describe('pasting onto a canvas', () => {
  test('a second pasted text lands beside the first, not on top of it', async () => {
    const { board } = await openCanvas('Pastes')

    await paste(board, 'text/plain', 'first note')
    await paste(board, 'text/plain', 'second note')

    await expect(texts(board)).toHaveCount(3)
    const first = await boxOf(texts(board).nth(1))
    const second = await boxOf(texts(board).nth(2))
    expect(second.y).toBeGreaterThan(first.y)
    expect(second.x).toBeGreaterThan(first.x)
  })

  test('what was copied on another canvas is pasted in view, a live card as its picture, and an item the board can’t draw is left out', async () => {
    const { board } = await openCanvas('From elsewhere')
    const farAway = { x: 9000, y: 9000 }
    const copiedNote = { id: 'copied-note', kind: 'text', ...farAway, width: 120, height: 20, text: 'copied on another canvas', size: 'body', color: 'ink' }
    const onePixel = { mimeType: 'image/png', dataURL: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }
    const liveCard = { id: 'live-card', kind: 'capture', x: 0, y: 0, width: 200, height: 120, fileId: 'one-pixel', live: true, source: { url: 'https://example.com/', title: 'Example' } }
    const drawingWithoutItsPoints = { id: 'scribble', kind: 'draw', x: 0, y: 0, width: 10, height: 10, color: 'ink' }

    await paste(board, CLIP_TYPE, JSON.stringify({ items: [copiedNote], files: {} }))

    await expect(texts(board).nth(1)).toBeInViewport()
    await paste(board, CLIP_TYPE, JSON.stringify({ items: [liveCard], files: { 'one-pixel': onePixel } }))
    await expect(board.locator('.item.capture')).toHaveCount(1)
    await expect(board.locator('.item.capture.live')).toHaveCount(0)
    await paste(board, CLIP_TYPE, JSON.stringify({ items: [drawingWithoutItsPoints], files: {} }))
    await paste(board, 'text/plain', 'still works')
    await expect(texts(board)).toHaveText(['From elsewhere', 'copied on another canvas', 'still works'])
  })

  test('a picture deleted and brought back with undo is still there when the canvas is opened again', async () => {
    const canvas = await openCanvas('Picture')
    await pasteAPicture(canvas.board)
    await expect.poll(() => savedImageFiles(canvas)).toBe(1)
    await canvas.board.keyboard.press('Backspace')
    await expect.poll(() => savedImageFiles(canvas)).toBe(0)

    await canvas.board.keyboard.press('ControlOrMeta+z')

    await expect.poll(() => savedImageFiles(canvas)).toBe(1)
    await reopen(canvas)
    await expect.poll(() => canvas.board.locator('.item.image img').evaluate((picture: HTMLImageElement) => picture.naturalWidth)).toBeGreaterThan(0)
  })
})

test.describe('the bars around the board', () => {
  test('a selection’s colors and text sizes sit right above it, and the tools stay where they are', async () => {
    const { board } = await openCanvas('Style bar')
    const selectTool = board.locator('.toolbar button').first()
    const toolBefore = await boxOf(selectTool)
    const title = await boxOf(texts(board))

    await clickMiddleOf(board, texts(board))

    await expect(board.locator('.stylebar .swatch').first()).toBeVisible()
    expect(await boxOf(selectTool)).toEqual(toolBefore)
    await expect(board.locator('.stylebar .size')).toHaveText(['Body', 'Heading', 'Title'])
    const styleBar = await boxOf(board.locator('.stylebar'))
    const gapAboveTitle = title.y - (styleBar.y + styleBar.height)
    expect(gapAboveTitle).toBeGreaterThan(0)
    expect(gapAboveTitle).toBeLessThan(40)
  })

  test('the Checklist and Bulleted list buttons mark every line of the selected note, and one undo takes a change back', async () => {
    const canvas = await openCanvas('Marks')
    await selectedNote(canvas.board)

    await canvas.board.getByTitle('Checklist').click()

    await expect.poll(() => savedTexts(canvas)).toEqual(['Marks', '[ ] milk\n[ ] eggs'])
    await canvas.board.getByTitle('Checklist').click()
    await expect.poll(() => savedTexts(canvas)).toEqual(['Marks', 'milk\neggs'])
    await canvas.board.getByTitle('Bulleted list').click()
    await expect.poll(() => savedTexts(canvas)).toEqual(['Marks', '- milk\n- eggs'])
    await canvas.board.getByTitle('Checklist').click()
    await expect.poll(() => savedTexts(canvas)).toEqual(['Marks', '[ ] milk\n[ ] eggs'])
    await canvas.board.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => savedTexts(canvas)).toEqual(['Marks', '- milk\n- eggs'])
  })

  test('the link button turns down what is no address, and adds an address typed in the bar as the last line of a note', async () => {
    const canvas = await openCanvas('Links')
    await startWriting(canvas.board, 'note', 'read this')
    await canvas.board.keyboard.press('Escape')
    await texts(canvas.board).nth(1).click()

    await canvas.board.getByTitle('Add a link').click()
    const field = canvas.board.locator('.stylebar .link-field')
    await expect(field).toBeFocused()
    await field.fill('two words')
    await field.press('Enter')

    await expect(field).toHaveClass(/invalid/)
    await expect(field).toBeFocused()
    await field.fill('example.com/docs')
    await field.press('Enter')
    await expect(field).toHaveCount(0)
    await expect.poll(() => savedTexts(canvas)).toEqual(['Links', 'read this\nhttps://example.com/docs'])
    await expect(canvas.board.locator('.item.text .link')).toHaveText('https://example.com/docs')
  })

  test('the light/dark button gives the board the other look, and the canvas keeps it when opened again', async () => {
    const canvas = await openCanvas('Night board')
    const page = canvas.board.locator('.canvas-page')
    const wasDark = await page.evaluate((element) => element.classList.contains('dark'))
    const otherLook = wasDark ? 'canvas-page' : 'canvas-page dark'

    await canvas.board.locator('.appearance-button').click()

    await expect(page).toHaveClass(otherLook)
    await expect.poll(() => savedAppearance(canvas)).toBe(wasDark ? 'light' : 'dark')
    await reopen(canvas)
    await expect(page).toHaveClass(otherLook)
  })
})

test.describe('finding on a canvas', () => {
  const runCommand = (command: string) => app.evaluate((_electron, name) => (globalThis as any).arcBrowser.runCommand(name), command)

  const count = (board: Page) => board.locator('.canvas-find .count')

  async function expectCentred(board: Page, note: string): Promise<void> {
    await expect(board.locator('.item.found-current')).toContainText(note)
    const distanceFromMiddle = async () => {
      const page = await boxOf(board.locator('.canvas-page'))
      const shown = await boxOf(board.locator('.item.found-current'))
      return Math.abs(shown.y + shown.height / 2 - (page.y + page.height / 2))
    }
    await expect.poll(distanceFromMiddle).toBeLessThan(40)
  }

  test('Find on a canvas counts the matches whatever their case, steps and pans through them, says when nothing matches, and Escape closes it', async () => {
    const { board } = await openCanvas('Find me')
    await startWriting(board, 'note', 'chairs and tables')
    await board.keyboard.press('Escape')
    await startWriting(board, 'note', 'more CHAIRS', { x: 120, y: 420 })
    await board.keyboard.press('Escape')

    await runCommand('find')
    const field = board.locator('.canvas-find input')
    await expect(field).toBeFocused()
    expect(await overlayKind(), 'the page find bar stays shut').toBe('none')
    await field.fill('chairs')

    await expect(count(board)).toHaveText('1/2')
    await expectCentred(board, 'chairs and tables')
    await field.press('Enter')
    await expect(count(board)).toHaveText('2/2')
    await expectCentred(board, 'more CHAIRS')
    await field.press('Enter')
    await expect(count(board)).toHaveText('1/2')
    await runCommand('findNext')
    await expect(count(board)).toHaveText('2/2')
    await runCommand('findPrev')
    await expect(count(board)).toHaveText('1/2')
    await field.press('Shift+Enter')
    await expect(count(board)).toHaveText('2/2')

    await field.fill('zebra')
    await expect(count(board)).toHaveText('0/0')
    await expect(board.locator('.item.found-current')).toHaveCount(0)

    await field.fill('chairs')
    await expect(board.locator('.item.found-current')).toHaveCount(1)
    await field.press('Escape')
    await expect(board.locator('.canvas-find')).toHaveCount(0)
    await expect(board.locator('.item.found-current')).toHaveCount(0)
  })
})

test.describe('quotes from a page', () => {
  /** Opens a test page with its paragraph selected. */
  async function pageWithSelection(pageName: string): Promise<Page> {
    await openTab(`/${pageName}`)
    const page = await pageWithUrl(`/${pageName}`)
    await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!))
    return page
  }

  const showCanvas = async (canvas: OpenCanvas) => {
    await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.activate(id), canvas.id)
    return pageWithUrl(canvas.id)
  }

  test('Add Selection to Canvas in a page’s menu puts the selected text on a note with the page as its footer, and the quote can be edited like any note', async () => {
    const canvas = await openCanvas('Quotes')
    const page = await pageWithSelection('quote-first')
    await captureNextMenu('selectionMenu')
    await page.locator('p').click({ button: 'right' })
    expect(await capturedMenuLabels('selectionMenu')).toContain('Add Selection to Canvas')
    const offered: string[] = await app.evaluate(() => {
      const add = (globalThis as any).selectionMenu.items.find((item: Electron.MenuItem) => item.label === 'Add Selection to Canvas')
      return add.submenu.items.map((item: Electron.MenuItem) => item.label)
    })
    expect(offered).toContain('Quotes')
    expect(offered.at(-1)).toBe('New Canvas')

    await app.evaluate(() => {
      const add = (globalThis as any).selectionMenu.items.find((item: Electron.MenuItem) => item.label === 'Add Selection to Canvas')
      add.submenu.items.find((item: Electron.MenuItem) => item.label === 'Quotes').click()
    })

    const board = await showCanvas(canvas)
    const note = board.locator('.item.text.note')
    await expect(note).toContainText('findme findme findme')
    await expect(note.locator('.footer .title')).toHaveText('Page quote-first')
    await expect(note.locator('.footer')).toBeVisible()
    await expect.poll(() => savedNote(canvas)).toMatchObject({ card: true, wrapWidth: 280, text: 'findme findme findme', source: { url: `${base}/quote-first`, title: 'Page quote-first' } })

    await note.dblclick()
    await expect(textBeingTyped(board)).toBeFocused()
    await board.keyboard.type('!')
    await board.keyboard.press('Escape')

    await expect(note.locator('.footer')).toBeVisible()
    await expect.poll(() => savedNote(canvas)).toMatchObject({ text: 'findme findme findme!', source: { title: 'Page quote-first' } })
  })
})

test.describe('Canvas AI multi-source (T3 Code / Local CLI agy1..5 / Direct API)', () => {
  test('auto-selects enabled Local CLI agy presets, executes a prompt, and pins the reply to the board', async () => {
    const canvas = await openCanvas('AD workflow')
    const { board } = canvas

    // Add a mock enabled Local CLI preset alongside default agy-1..agy-5 so we can verify real IPC execution without external network/auth.
    await app.evaluate(() => {
      const browser = (globalThis as any).arcBrowser
      const current = browser.cliRunner.loadPresets()
      const mockPreset = {
        id: 'mock-agy-canvas',
        label: 'Mock Antigravity CLI (agy1)',
        enabled: true,
        command: 'node',
        argsTemplate: [
          '-e',
          'console.log("## AD Plan\\n- Verify agy canvas routing\\n\\n<svg viewBox=\\"0 0 240 120\\" width=\\"240\\" height=\\"120\\" xmlns=\\"http://www.w3.org/2000/svg\\"><rect width=\\"240\\" height=\\"120\\" rx=\\"8\\" fill=\\"#1e293b\\"/><text x=\\"20\\" y=\\"66\\" fill=\\"#f8fafc\\">Pipeline</text></svg>")'
        ],
        mcpInjection: 'none',
        outputMode: 'text',
        instanceAlias: 'agy1'
      }
      browser.cliRunner.savePresets({
        version: 1,
        defaultPresetId: current.defaultPresetId,
        presets: [...current.presets.filter((p: any) => p.id !== 'mock-agy-canvas'), mockPreset]
      })
    })

    try {
      await board.locator('.ai-chat-button').click()
      const drawer = board.locator('.canvas-ai-drawer')
      await expect(drawer).toBeVisible()

      // Local CLI preset pill is auto-selected because agy-1..agy-5 are enabled while T3/Direct API are unconfigured in YARC_TEST=1.
      const cliPicker = drawer.getByTestId('canvas-cli-preset-picker')
      await expect(cliPicker).toBeVisible()
      await cliPicker.click()

      const cliPopover = drawer.getByTestId('canvas-cli-preset-popover')
      await expect(cliPopover).toBeVisible()
      await expect(cliPopover).toContainText('Antigravity CLI (agy1)')
      await expect(cliPopover).toContainText('Antigravity CLI (agy5)')

      // Switch to Direct API via Work Canvas ComposerModeSwitch inside the popover -> shows Direct API pill and notice, then switch back to Local CLI.
      await cliPopover.getByRole('button', { name: 'Switch to Direct API' }).click()
      const apiPicker = drawer.getByTestId('canvas-api-provider-picker')
      await expect(apiPicker).toBeVisible()
      await expect(drawer.locator('.canvas-ai-notice')).toContainText('Direct API')

      await apiPicker.click()
      const apiPopover = drawer.getByTestId('canvas-api-provider-popover')
      await expect(apiPopover).toBeVisible()
      await apiPopover.getByRole('button', { name: 'Switch to Local CLI' }).click()
      await expect(drawer.locator('.canvas-ai-notice')).toHaveCount(0)

      // Open CLI popover, select the mock agy preset, and send a prompt.
      await cliPicker.click()
      await drawer.getByTestId('canvas-cli-preset-popover').getByRole('menuitemradio', { name: /Mock Antigravity CLI \(agy1\)/ }).click()
      await expect(cliPicker).toContainText('Mock Antigravity CLI (agy1)')

      const composer = drawer.locator('textarea')
      await composer.fill('Draft an AD workflow summary')
      await drawer.locator('.canvas-ai-send-btn').click()

      const assistantBubble = drawer.locator('.canvas-ai-bubble.assistant:not(.is-loading)')
      await expect(assistantBubble).toContainText('Verify agy canvas routing', { timeout: 15_000 })
      await expect(assistantBubble.locator('.canvas-ai-msg-meta')).toContainText('Mock Antigravity CLI (agy1)')

      // Raw unfenced <svg> is parsed into a preview card AND automatically drawn onto the canvas board as an image item.
      await expect(assistantBubble.locator('.canvas-ai-svg-card img')).toBeVisible()
      await expect(board.locator('.item.image')).toHaveCount(1, { timeout: 10_000 })
      await expect.poll(() => savedImageFiles(canvas)).toBe(1)

      // Pin text reply to the Interactive Canvas board (raw <svg> stripped cleanly).
      await assistantBubble.getByRole('button', { name: 'Pin to Board' }).click()
      await expect.poll(async () => (await savedTexts(canvas)).some((t) => t.includes('Verify agy canvas routing'))).toBe(true)
    } finally {
      await app.evaluate(() => {
        const browser = (globalThis as any).arcBrowser
        const current = browser.cliRunner.loadPresets()
        browser.cliRunner.savePresets({
          version: 1,
          defaultPresetId: current.defaultPresetId,
          presets: current.presets.filter((p: any) => p.id !== 'mock-agy-canvas')
        })
      })
    }
  })
})
