import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MAX_THEME_PACK_BYTES, MAX_THEME_PACKS, ThemePackStore } from '../../src/main/features/theme-packs.ts'
import { ambientPackCss, matchesAmbientSite, newBend, pageCss, type Bend } from '../../src/shared/bends.ts'
import { applyChromeMods, CHROME_MODS } from '../../src/shared/ipc-types.ts'

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-theme-packs-'))
  try {
    run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const VALID_PACK = {
  schemaVersion: 1,
  id: 'aurora-dusk',
  version: '1.2.0',
  name: 'Aurora Dusk',
  theme: {
    gradient: {
      kind: 'linear',
      angle: 145,
      stops: [
        { color: '#4f46e5', pos: 0 },
        { color: '#0f172a', pos: 1 }
      ]
    },
    grain: 0.18,
    glassOpacity: 0.9,
    backdrop: 'mica'
  },
  defaultMods: ['compact-sidebar', 'ghost-tabs']
}

test('ThemePackStore supports atomic import, list, get, export, exportSpaceAsPack, and delete', () => {
  withTempDir((dir) => {
    const store = new ThemePackStore(dir)
    assert.deepEqual(store.list(), [])

    const imported = store.importJson(JSON.stringify(VALID_PACK))
    assert.equal(imported.ok, true)
    if (!imported.ok) return
    assert.equal(imported.pack.id, 'aurora-dusk')
    assert.deepEqual(imported.pack.defaultMods, ['compact-sidebar', 'ghost-tabs'])

    // Atomic write leaves no stray .tmp files behind
    assert.deepEqual(readdirSync(dir), ['aurora-dusk.json'])

    const fetched = store.get('aurora-dusk')
    assert.deepEqual(fetched, imported.pack)
    assert.equal(store.list().length, 1)
    assert.deepEqual(store.listSummaries(), [
      {
        id: 'aurora-dusk',
        version: '1.2.0',
        name: 'Aurora Dusk',
        defaultMods: ['compact-sidebar', 'ghost-tabs'],
        preview: { kind: 'linear', angle: 145, stops: ['#4f46e5', '#0f172a'] }
      }
    ])

    const exported = store.exportJson('aurora-dusk')
    assert.ok(exported)
    assert.deepEqual(JSON.parse(exported), imported.pack)

    const fromSpace = store.exportSpaceAsPack(
      { id: 's1', name: 'Work Space!', color: '#3b82f6', color2: '#1e1b4b' },
      undefined,
      ['compact-sidebar', 'not-a-real-mod']
    )
    assert.equal(fromSpace.schemaVersion, 1)
    assert.equal(fromSpace.id, 'work-space')
    assert.deepEqual(fromSpace.defaultMods, ['compact-sidebar'])
    assert.equal(fromSpace.theme.gradient?.kind, 'linear')

    assert.equal(store.delete('aurora-dusk'), true)
    assert.equal(store.delete('aurora-dusk'), false)
    assert.equal(store.get('aurora-dusk'), undefined)
    assert.deepEqual(store.list(), [])
  })
})

test('ThemePackStore rejects path-traversal and invalid pack IDs', () => {
  withTempDir((dir) => {
    const store = new ThemePackStore(dir)
    const badIds = ['../evil', '..\\evil', 'a/b', '.hidden', 'UpperCase', '', '-leading-dash']
    for (const id of badIds) {
      const res = store.importJson(JSON.stringify({ ...VALID_PACK, id }))
      assert.equal(res.ok, false, `expected import rejection for id=${id}`)
      assert.equal(store.get(id), undefined)
      assert.equal(store.exportJson(id), undefined)
      assert.equal(store.delete(id), false)
    }
    assert.deepEqual(store.list(), [])
  })
})

test('ThemePackStore rejects oversized JSON payloads', () => {
  withTempDir((dir) => {
    const store = new ThemePackStore(dir)
    const huge = JSON.stringify({ ...VALID_PACK, name: 'x'.repeat(MAX_THEME_PACK_BYTES + 128) })
    const res = store.importJson(huge)
    assert.equal(res.ok, false)
    if (!res.ok) assert.match(res.error, /maximum size/i)
    assert.deepEqual(store.list(), [])
  })
})

test('ThemePackStore rejects prototype pollution, CSS injection, unsupported schemaVersion, and invalid mod IDs', () => {
  withTempDir((dir) => {
    const store = new ThemePackStore(dir)

    const protoPayload = '{"schemaVersion":1,"id":"proto-pack","version":"1.0.0","name":"Proto","__proto__":{"polluted":true},"theme":{"grain":0.2}}'
    assert.equal(store.importJson(protoPayload).ok, false)

    const cssInjection = JSON.stringify({
      ...VALID_PACK,
      id: 'css-inject',
      theme: {
        gradient: {
          kind: 'solid',
          stops: [{ color: '#112233; } body { background: url(https://evil.test) }', pos: 0 }]
        }
      }
    })
    assert.equal(store.importJson(cssInjection).ok, false)

    const badSchema = JSON.stringify({ ...VALID_PACK, id: 'future-pack', schemaVersion: 2 })
    assert.equal(store.importJson(badSchema).ok, false)

    const badMod = JSON.stringify({ ...VALID_PACK, id: 'bad-mod-pack', defaultMods: ['compact-sidebar', 'evil-mod'] })
    assert.equal(store.importJson(badMod).ok, false)

    assert.deepEqual(store.list(), [])
  })
})

test('ThemePackStore preserves last good state when a subsequent import fails', () => {
  withTempDir((dir) => {
    const store = new ThemePackStore(dir)
    const first = store.importJson(JSON.stringify(VALID_PACK))
    assert.equal(first.ok, true)

    const badUpdate = store.importJson(
      JSON.stringify({
        ...VALID_PACK,
        version: '2.0.0',
        defaultMods: ['unknown-mod']
      })
    )
    assert.equal(badUpdate.ok, false)

    const kept = store.get('aurora-dusk')
    assert.ok(kept)
    assert.equal(kept.version, '1.2.0')
    assert.deepEqual(kept.defaultMods, ['compact-sidebar', 'ghost-tabs'])
  })
})

test('applyChromeMods applies only allowlisted Chrome mods and removes disabled ones', () => {
  const attrs = new Map<string, string>()
  const root = {
    setAttribute: (name: string, value: string) => {
      attrs.set(name, value)
    },
    removeAttribute: (name: string) => {
      attrs.delete(name)
    }
  }

  applyChromeMods(['compact-sidebar', 'floating-findbar', 'bogus-mod'], root)
  assert.equal(attrs.get('data-chrome-mod-compact-sidebar'), 'on')
  assert.equal(attrs.get('data-chrome-mod-floating-findbar'), 'on')
  assert.equal(attrs.has('data-chrome-mod-superpins-grid'), false)
  assert.equal(attrs.has('data-chrome-mod-ghost-tabs'), false)
  assert.equal(attrs.has('data-chrome-mod-bogus-mod'), false)

  applyChromeMods([], root)
  for (const mod of CHROME_MODS) {
    assert.equal(attrs.has(`data-chrome-mod-${mod}`), false)
  }
})

test('Ambient Web synthesizes safe Space-tinted CSS, matches exact/wildcard domains, and precedes user Bends', () => {
  const css = ambientPackCss({ color: '#7c6cf2', color2: '#38bdf8', dark: true }, true)
  assert.match(css, /--yarc-ambient-accent:\s*#7c6cf2;/)
  assert.match(css, /--yarc-ambient-accent-2:\s*#38bdf8;/)
  assert.match(css, /accent-color:\s*#7c6cf2;/)

  // Invalid / injected color is rejected
  assert.equal(ambientPackCss({ color: '#7c6cf2; } body { display: none }', dark: true }, true), '')

  // Hostname matching: exact domain, www alias, *.domain wildcard, and safe web URLs only
  assert.equal(matchesAmbientSite(['github.com'], 'https://github.com/org/repo'), true)
  assert.equal(matchesAmbientSite(['github.com'], 'https://www.github.com/org/repo'), true)
  assert.equal(matchesAmbientSite(['github.com'], 'https://gist.github.com/'), false)
  assert.equal(matchesAmbientSite(['*.github.com'], 'https://gist.github.com/'), true)
  assert.equal(matchesAmbientSite(['*.github.com'], 'https://github.com/'), true)
  assert.equal(matchesAmbientSite(['*.github.com'], 'https://notgithub.com/'), false)
  assert.equal(matchesAmbientSite(['github.com'], 'yarc://ui/index.html'), false)
  assert.equal(matchesAmbientSite(['github.com'], 'chrome-extension://abc/index.html'), false)

  // Precedence: ambient pack -> user Bends (user Bend overrides ambient)
  const userBend: Bend = { ...newBend('user-1', 'github.com', 1), css: ':root { accent-color: #ef4444; }' }
  const combined = pageCss([userBend], { color: '#7c6cf2', dark: true }, css)
  const ambientIndex = combined.indexOf('--yarc-ambient-accent: #7c6cf2;')
  const userIndex = combined.indexOf('accent-color: #ef4444;')
  assert.ok(ambientIndex >= 0)
  assert.ok(userIndex > ambientIndex, 'ambient CSS must precede user Bend CSS')

  // Turning off ambient removes ambient CSS cleanly while keeping user Bend intact
  const withoutAmbient = pageCss([userBend], { color: '#7c6cf2', dark: true })
  assert.equal(withoutAmbient.includes('--yarc-ambient-accent'), false)
  assert.equal(withoutAmbient.includes('accent-color: #ef4444;'), true)
})

test('ThemePackStore rejects symlinks, enforces MAX_THEME_PACKS, and caches listSummaries until mutation', () => {
  withTempDir((dir) => {
    const store = new ThemePackStore(dir)

    // Summary cache stays warm across calls and invalidates on importJson/delete.
    const empty1 = store.listSummaries()
    const empty2 = store.listSummaries()
    assert.equal(empty1, empty2)

    assert.equal(store.importJson(JSON.stringify(VALID_PACK)).ok, true)
    const afterImport = store.listSummaries()
    assert.notEqual(afterImport, empty1)
    assert.equal(afterImport.length, 1)
    assert.equal(store.listSummaries(), afterImport)

    // External unlink without store.delete proves listSummaries() is served from memory cache.
    unlinkSync(join(dir, 'aurora-dusk.json'))
    assert.equal(store.listSummaries(), afterImport)

    // Restore file and verify delete invalidates cache.
    assert.equal(store.importJson(JSON.stringify(VALID_PACK)).ok, true)
    assert.equal(store.delete('aurora-dusk'), true)
    assert.deepEqual(store.listSummaries(), [])

    // Symlink rejection (when OS permits file symlink creation).
    const external = join(dir, 'external-target.txt')
    writeFileSync(external, JSON.stringify({ ...VALID_PACK, id: 'sym-pack' }))
    let symlinkCreated = false
    try {
      symlinkSync(external, join(dir, 'sym-pack.json'))
      symlinkCreated = true
    } catch {
      // Unprivileged Windows environments may disallow file symlinks (EPERM).
    }
    if (symlinkCreated) {
      assert.equal(store.get('sym-pack'), undefined)
      unlinkSync(join(dir, 'sym-pack.json'))
    }
    unlinkSync(external)

    // MAX_THEME_PACKS enforcement on new pack import while allowing updates to existing packs.
    for (let i = 0; i < MAX_THEME_PACKS; i++) {
      const id = `pack-${i}`
      writeFileSync(join(dir, `${id}.json`), JSON.stringify({ ...VALID_PACK, id, name: `Pack ${i}` }))
    }
    const cappedStore = new ThemePackStore(dir)
    assert.equal(cappedStore.list().length, MAX_THEME_PACKS)
    const overflow = cappedStore.importJson(JSON.stringify({ ...VALID_PACK, id: 'pack-overflow', name: 'Overflow' }))
    assert.equal(overflow.ok, false)
    const updateExisting = cappedStore.importJson(JSON.stringify({ ...VALID_PACK, id: 'pack-0', name: 'Pack 0 Updated' }))
    assert.equal(updateExisting.ok, true)
  })
})
