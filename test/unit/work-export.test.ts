import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  escapeCsvCell,
  workCanvasToMarkdown,
  workTableToCsv,
  type WorkCanvasSnapshot,
  type WorkTableData
} from '../../src/shared/work.ts'

describe('workTableToCsv', () => {
  test('escapes commas, quotes, newlines, and handles null/missing/boolean/number cells', () => {
    const table: WorkTableData = {
      kind: 'table',
      columns: [
        { key: 'name', label: 'Product, Name', type: 'text' },
        { key: 'quote', label: 'Review "Quote"', type: 'text' },
        { key: 'notes', label: 'Notes', type: 'text' },
        { key: 'price', label: 'Price', type: 'money' },
        { key: 'inStock', label: 'In Stock', type: 'text' }
      ],
      rows: [
        {
          name: 'Widget, Pro',
          quote: 'Best "value" yet',
          notes: 'Line 1\nLine 2',
          price: 199.5,
          inStock: true
        },
        {
          name: 'Plain',
          quote: null,
          notes: 'Has\r\nCRLF',
          price: 0,
          inStock: false
        },
        {
          name: 'Missing fields'
        }
      ]
    }

    const csv = workTableToCsv(table)
    assert.equal(
      csv,
      [
        '"Product, Name","Review ""Quote""",Notes,Price,In Stock',
        '"Widget, Pro","Best ""value"" yet","Line 1\nLine 2",199.5,true',
        'Plain,,"Has\r\nCRLF",0,false',
        'Missing fields,,,,'
      ].join('\n')
    )
  })

  test('neutralizes CSV formula injection prefixes before quoting', () => {
    assert.equal(escapeCsvCell('=1+1'), "'=1+1")
    assert.equal(escapeCsvCell('+cmd|calc'), "'+cmd|calc")
    assert.equal(escapeCsvCell('-2+3'), "'-2+3")
    assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)")
    assert.equal(escapeCsvCell('\tleading'), "'\tleading")
    assert.equal(escapeCsvCell('\rleading'), "\"'\rleading\"")
    assert.equal(escapeCsvCell('=HYPERLINK("https://x.test","click")'), '"\'=HYPERLINK(""https://x.test"",""click"")"')

    const table: WorkTableData = {
      kind: 'table',
      columns: [
        { key: 'formula', label: '=Header', type: 'text' },
        { key: 'note', label: 'Note', type: 'text' }
      ],
      rows: [
        { formula: '=SUM(A1:A5)', note: '+safe, "quoted"' },
        { formula: '-10', note: '@mention' }
      ]
    }
    assert.equal(
      workTableToCsv(table),
      [
        "'=Header,Note",
        '\'=SUM(A1:A5),"\'+safe, ""quoted"""',
        "'-10,'@mention"
      ].join('\n')
    )
  })
})

describe('workCanvasToMarkdown', () => {
  test('renders canvas title and all 6 node kinds', () => {
    const snapshot: WorkCanvasSnapshot = {
      canvas: {
        id: 'wc-1',
        spaceId: 'space-1',
        profileId: 'prof-1',
        title: 'Laptop Research',
        createdAt: 1000,
        updatedAt: 2000,
        revision: 3
      },
      edges: [],
      nodes: [
        {
          id: 'n-obj',
          canvasId: 'wc-1',
          kind: 'objective',
          title: 'Goal',
          position: { x: 40, y: 40 },
          createdAt: 1000,
          updatedAt: 1000,
          revision: 1,
          data: {
            kind: 'objective',
            prompt: 'Compare lightweight developer laptops',
            status: 'running',
            logs: ['step 1']
          }
        },
        {
          id: 'n-card',
          canvasId: 'wc-1',
          kind: 'card',
          title: 'ThinkPad X1',
          position: { x: 460, y: 40 },
          createdAt: 1000,
          updatedAt: 1000,
          revision: 1,
          data: {
            kind: 'card',
            summary: 'Carbon chassis with strong keyboard.',
            fields: [
              { label: 'RAM', value: '32GB' },
              { label: 'Weight', value: '1.12kg' }
            ],
            sourceUrl: 'https://example.com/x1',
            badge: 'Shortlist'
          }
        },
        {
          id: 'n-table',
          canvasId: 'wc-1',
          kind: 'table',
          title: 'Specs Matrix',
          position: { x: 460, y: 320 },
          createdAt: 1000,
          updatedAt: 1000,
          revision: 1,
          data: {
            kind: 'table',
            columns: [
              { key: 'model', label: 'Model | Trim', type: 'text' },
              { key: 'price', label: 'Price', type: 'money' }
            ],
            rows: [
              { model: 'X1 | Gen 12', price: 1899 },
              { model: 'Air M4', price: null }
            ],
            sourceUrl: 'https://example.com/matrix'
          }
        },
        {
          id: 'n-check',
          canvasId: 'wc-1',
          kind: 'checklist',
          title: 'Verification',
          position: { x: 880, y: 40 },
          createdAt: 1000,
          updatedAt: 1000,
          revision: 1,
          data: {
            kind: 'checklist',
            items: [
              { id: 'c1', text: 'Verify Linux support', checked: true, priority: 'high' },
              { id: 'c2', text: 'Check return policy', checked: false, priority: 'normal' }
            ]
          }
        },
        {
          id: 'n-draft-md',
          canvasId: 'wc-1',
          kind: 'draft',
          title: 'Summary Note',
          position: { x: 880, y: 320 },
          createdAt: 1000,
          updatedAt: 1000,
          revision: 1,
          data: {
            kind: 'draft',
            format: 'markdown',
            content: 'Recommend **ThinkPad X1** for Linux workflows.'
          }
        },
        {
          id: 'n-draft-code',
          canvasId: 'wc-1',
          kind: 'draft',
          title: 'Filter Script',
          position: { x: 880, y: 600 },
          createdAt: 1000,
          updatedAt: 1000,
          revision: 1,
          data: {
            kind: 'draft',
            format: 'code',
            language: 'ts',
            content: 'const maxPrice = 2000'
          }
        },
        {
          id: 'n-live',
          canvasId: 'wc-1',
          kind: 'live_page',
          title: 'Vendor Store',
          position: { x: 40, y: 320 },
          createdAt: 1000,
          updatedAt: 1000,
          revision: 1,
          data: {
            kind: 'live_page',
            url: 'https://example.com/store',
            caption: 'Live pricing page',
            workerId: 'work_1'
          }
        }
      ]
    }

    const md = workCanvasToMarkdown(snapshot)
    assert.equal(
      md,
      [
        '# Laptop Research',
        '## Goal (objective)',
        'Status: running\n\nCompare lightweight developer laptops',
        '## ThinkPad X1 (card)',
        'Carbon chassis with strong keyboard.\n- **RAM:** 32GB\n- **Weight:** 1.12kg\nSource: https://example.com/x1',
        '## Specs Matrix (table)',
        '| Model \\| Trim | Price |\n| --- | --- |\n| X1 \\| Gen 12 | 1899 |\n| Air M4 |  |\n\nSource: https://example.com/matrix',
        '## Verification (checklist)',
        '- [x] [HIGH] Verify Linux support\n- [ ] Check return policy',
        '## Summary Note (draft)',
        'Recommend **ThinkPad X1** for Linux workflows.',
        '## Filter Script (draft)',
        '```ts\nconst maxPrice = 2000\n```',
        '## Vendor Store (live_page)',
        'Live pricing page\n\nhttps://example.com/store'
      ].join('\n\n')
    )
  })
})
