import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applySidebar,
  mergeMaps,
  sidebarValues,
  stampChanges,
  type SidebarMap
} from '../../src/main/sync/sidebar-map.ts'
import {
  contrastRatio,
  DEFAULT_GRAIN_OPACITY,
  resolveSpaceChromeTheme,
  threePointPreset,
  validateSeaPhase,
  validateSpaceChromeTheme,
  validateThemePackV1,
  type SpaceChromeTheme
} from '../../src/shared/chrome-theme.ts'
import type { PersistedState, Settings, Space } from '../../src/shared/types.ts'

let counter = 0
const newId = () => `theme-id-${++counter}`

const SETTINGS: Settings = {
  sidebarVisible: true,
  sidebarWidth: 260,
  devtoolsWidth: 480,
  sidebarRight: false,
  archiveAfterHours: 12,
  searchEngine: 'google',
  littleArcForExternalLinks: true,
  linkRoutes: [],
  littleCloseAfterHours: 1,
  littleArcProfileId: '',
  peekPinnedLinks: true,
  adblock: true,
  adblockAllowlist: [],
  autoUpdate: true,
  floatVideos: true,
  shortcuts: {},
  theme: 'system',
  syncHistory: false,
  syncSpaces: true,
  syncReminderHidden: false,
  agentControl: false,
  agentPort: 47821,
  startSurfaceHidden: false
}

function makeState(spaces: Space[]): PersistedState {
  return {
    version: 1,
    profiles: [{ id: 'p1', name: 'Default', favorites: [], syncKey: 'aaaaaaaaaaaaaaaa1111' }],
    spaces,
    activeSpaceId: spaces[0].id,
    settings: structuredClone(SETTINGS),
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

function syncPass(state: PersistedState, base: SidebarMap, others: SidebarMap[], device: string, time: number): SidebarMap {
  const merged = mergeMaps(stampChanges(base, sidebarValues(state, false), device, time), ...others)
  applySidebar(state, merged, false, newId)
  return stampChanges(merged, sidebarValues(state, false), device, time + 0.5)
}

test('legacy fallback resolves identically when chromeTheme is absent', () => {
  const legacySpace: Space = {
    id: 's1',
    name: 'Work',
    color: '#7c6cf2',
    color2: '#3fa7d6',
    profileId: 'p1',
    pinned: [],
    today: [],
    splits: []
  }

  const resolvedSpace = resolveSpaceChromeTheme(legacySpace, 'space', true)
  assert.equal(resolvedSpace.grainOpacity, DEFAULT_GRAIN_OPACITY)
  assert.equal(resolvedSpace.grainOpacity, 0.22)
  assert.equal(resolvedSpace.gradientCss, 'linear-gradient(160deg, var(--bg) 0%, var(--bg-2) 100%)')
  assert.equal(resolvedSpace.backdrop, 'none')
  assert.equal(resolvedSpace.appearance, 'dark')
  assert.equal(resolvedSpace.cssVars['--space-grain-opacity'], '0.22')
  assert.equal(resolvedSpace.cssVars['--space-gradient'], 'linear-gradient(160deg, var(--bg) 0%, var(--bg-2) 100%)')

  const resolvedSea = resolveSpaceChromeTheme({ ...legacySpace, background: 'sea' }, 'space', true)
  assert.equal(resolvedSea.appearance, 'light')

  const resolvedCharcoal = resolveSpaceChromeTheme({ ...legacySpace, chromeTheme: { grain: 0.8, backdrop: 'mica' } }, 'charcoal', false)
  assert.equal(resolvedCharcoal.grainOpacity, 0.22)
  assert.equal(resolvedCharcoal.backdrop, 'none')
  assert.equal(resolvedCharcoal.appearance, 'light')
})

test('multi-stop linear, radial, and solid gradients resolve with contrast safety', () => {
  const linearTheme: SpaceChromeTheme = {
    gradient: {
      kind: 'linear',
      angle: 135,
      stops: [
        { color: '#1b1a20', pos: 0 },
        { color: '#2b2548', pos: 0.5 },
        { color: '#0f172a', pos: 1 }
      ]
    },
    grain: 0.4,
    glassOpacity: 0.85,
    backdrop: 'mica'
  }

  const linear = resolveSpaceChromeTheme(
    { color: '#7c6cf2', chromeTheme: linearTheme },
    'space',
    false
  )
  assert.match(linear.gradientCss, /^linear-gradient\(135deg in oklab, rgb\(.+\/ 0\.85\) 0%, rgb\(.+\/ 0\.85\) 50%, rgb\(.+\/ 0\.85\) 100%\)$/)
  assert.equal(linear.cssVars['--sg-angle'], '135deg')
  assert.match(linear.cssVars['--sg-c0'], /^rgb\(.+\/ 0\.85\)$/)
  assert.match(linear.cssVars['--sg-c2'], /^rgb\(.+\/ 0\.85\)$/)
  assert.equal(linear.grainOpacity, 0.4)
  assert.equal(linear.glassOpacity, 0.85)
  assert.equal(linear.backdrop, 'mica')
  assert.equal(linear.appearance, 'dark')

  const radial = resolveSpaceChromeTheme(
    {
      color: '#7c6cf2',
      appearance: 'light',
      chromeTheme: {
        gradient: {
          kind: 'radial',
          stops: [
            { color: '#808080', pos: 0 },
            { color: '#707070', pos: 1 }
          ]
        }
      }
    },
    'space',
    false
  )
  assert.match(radial.gradientCss, /^radial-gradient\(circle at 50% 50% in oklab, #[0-9a-f]{6} 0%, #[0-9a-f]{6} 100%\)$/)
  assert.equal(radial.appearance, 'light')
  // Contrast safety ensures resolved fallback meets WCAG AA (>= 4.5) against light text (#1d1b22).
  assert.ok(contrastRatio(radial.fallbackColor, '#1d1b22') >= 4.5, `Expected >= 4.5 contrast, got ${contrastRatio(radial.fallbackColor, '#1d1b22')}`)

  const solid = resolveSpaceChromeTheme(
    {
      color: '#7c6cf2',
      chromeTheme: {
        gradient: { kind: 'solid', stops: [{ color: '#112233', pos: 0 }] }
      }
    },
    'space',
    false
  )
  assert.match(solid.gradientCss, /^#[0-9a-f]{6}$/)
  assert.equal(solid.appearance, 'dark')

  const preset = threePointPreset('#7c6cf2')
  assert.equal(preset.kind, 'linear')
  assert.equal(preset.stops.length, 3)
  assert.equal(preset.stops[0].pos, 0)
  assert.equal(preset.stops[1].pos, 0.5)
  assert.equal(preset.stops[2].pos, 1)

  const blackPreset = threePointPreset('#000000')
  assert.deepEqual(
    blackPreset.stops.map((s) => s.color),
    ['#0c0c0f', '#050507', '#000000']
  )

  // Close raw stops are smoothly expanded across 0%..100% without narrow hard stripes.
  const narrow = resolveSpaceChromeTheme(
    {
      color: '#111111',
      appearance: 'dark',
      chromeTheme: {
        gradient: {
          kind: 'linear',
          angle: 160,
          stops: [
            { color: '#101018', pos: 0.45 },
            { color: '#262040', pos: 0.55 }
          ]
        }
      }
    },
    'space',
    true
  )
  assert.match(narrow.gradientCss, /^linear-gradient\(160deg in oklab, #[0-9a-f]{6} 0%, #[0-9a-f]{6} 100%\)$/)

  // Dark charcoal resolves to true deep black transition tokens.
  const darkCharcoal = resolveSpaceChromeTheme({ color: '#000000' }, 'charcoal', true)
  assert.equal(darkCharcoal.cssVars['--sg-c0'], '#09090b')
  assert.equal(darkCharcoal.cssVars['--sg-c2'], '#09090b')
})

test('strict CSS injection and invalid values are rejected', () => {
  assert.equal(
    validateSpaceChromeTheme({
      gradient: {
        kind: 'linear',
        stops: [{ color: 'red; background:url(https://evil.test/x)', pos: 0 }]
      }
    }),
    undefined
  )

  assert.equal(
    validateSpaceChromeTheme({
      gradient: {
        kind: 'linear',
        stops: [{ color: '#fff', pos: 0 }]
      }
    }),
    undefined
  )

  assert.equal(
    validateSpaceChromeTheme({
      resolvedFallback: 'expression(alert(1))'
    }),
    undefined
  )

  assert.equal(
    validateSpaceChromeTheme({
      backdrop: 'blur(99px)'
    }),
    undefined
  )

  assert.equal(
    validateSpaceChromeTheme({
      packId: '../etc/passwd'
    }),
    undefined
  )

  assert.equal(validateSeaPhase('noon'), undefined)
  assert.equal(validateSeaPhase('dawn'), 'dawn')
})

test('prototype pollution payloads are rejected', () => {
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"grain":0.5}')
  assert.equal(validateSpaceChromeTheme(protoPayload), undefined)

  const nestedConstructor = JSON.parse('{"gradient":{"kind":"linear","stops":[{"color":"#112233","pos":0,"constructor":{"prototype":{"x":1}}}]}}')
  assert.equal(validateSpaceChromeTheme(nestedConstructor), undefined)

  const packPollution = JSON.parse('{"schemaVersion":1,"id":"ok","version":"1.0.0","name":"Ok","theme":{"grain":0.3},"prototype":{"evil":true}}')
  assert.equal(validateThemePackV1(packPollution), undefined)
})

test('numeric bounds and stop counts are clamped cleanly', () => {
  const clamped = validateSpaceChromeTheme({
    gradient: {
      kind: 'linear',
      angle: 999,
      stops: [
        { color: '#111111', pos: -0.5 },
        { color: '#222222', pos: 0.2 },
        { color: '#333333', pos: 0.4 },
        { color: '#444444', pos: 0.6 },
        { color: '#555555', pos: 0.8 },
        { color: '#666666', pos: 1.5 },
        { color: '#777777', pos: 1 }
      ]
    },
    lightness: 2,
    contrast: 0.1,
    grain: -3,
    glassOpacity: 0.05,
    backdrop: 'acrylic'
  })

  assert.ok(clamped)
  assert.equal(clamped.gradient?.stops.length, 6)
  assert.equal(clamped.gradient?.stops[0].pos, 0)
  assert.equal(clamped.gradient?.stops[5].pos, 1)
  assert.equal(clamped.gradient?.angle, 360)
  assert.equal(clamped.lightness, 0.5)
  assert.equal(clamped.contrast, 0.5)
  assert.equal(clamped.grain, 0)
  assert.equal(clamped.glassOpacity, 0.2)
  assert.equal(clamped.backdrop, 'acrylic')
})

test('ThemePackV1 validates schemaVersion, metadata, theme, and defaultMods', () => {
  const valid = validateThemePackV1({
    schemaVersion: 1,
    id: 'nord-frost',
    version: '1.2.0',
    name: '  Nord Frost  ',
    theme: {
      gradient: threePointPreset('#3fa7d6'),
      grain: 0.18,
      backdrop: 'mica'
    },
    defaultMods: ['compact-tabs', 'subtle-grain']
  })
  assert.ok(valid)
  assert.equal(valid.name, 'Nord Frost')
  assert.deepEqual(valid.defaultMods, ['compact-tabs', 'subtle-grain'])

  assert.equal(validateThemePackV1({ ...valid, schemaVersion: 2 }), undefined)
  assert.equal(validateThemePackV1({ ...valid, id: 'bad id with spaces' }), undefined)
  assert.equal(validateThemePackV1({ ...valid, defaultMods: ['valid', 'bad/mod'] }), undefined)
})

test('sidebar-map syncs chromeTheme and seaPhase round-trip including reset and older-client preservation', () => {
  const baseSpace: Space = {
    id: 'work',
    name: 'Work',
    color: '#7c6cf2',
    profileId: 'p1',
    pinned: [],
    today: [],
    splits: []
  }

  const one = makeState([structuredClone(baseSpace)])
  const synced = syncPass(one, {}, [], 'one', 1)
  const two = structuredClone(one)

  const customTheme: SpaceChromeTheme = {
    gradient: threePointPreset('#3fa7d6'),
    grain: 0.35,
    lightness: -0.1,
    contrast: 1.15,
    glassOpacity: 0.8,
    backdrop: 'mica'
  }
  one.spaces[0].chromeTheme = customTheme
  one.spaces[0].seaPhase = 'night'

  const afterTheme = syncPass(one, synced, [], 'one', 2)
  const twoAfterTheme = syncPass(two, synced, [afterTheme], 'two', 3)
  assert.deepEqual(two.spaces[0].chromeTheme, customTheme)
  assert.equal(two.spaces[0].seaPhase, 'night')

  // Resetting on device one propagates reset to device two.
  one.spaces[0].chromeTheme = undefined
  one.spaces[0].seaPhase = undefined
  const afterReset = syncPass(one, afterTheme, [], 'one', 4)
  syncPass(two, twoAfterTheme, [afterReset], 'two', 5)
  assert.equal(two.spaces[0].chromeTheme, undefined)
  assert.equal(two.spaces[0].seaPhase, undefined)

  // Older YARC record without chromeTheme/seaPhase preserves local values.
  const local = makeState([{ ...structuredClone(baseSpace), chromeTheme: customTheme, seaPhase: 'dawn' }])
  const olderMap: SidebarMap = {
    'profile/aaaaaaaaaaaaaaaa1111': { time: 10, device: 'older', value: { name: 'Default' } },
    spaces: { time: 10, device: 'older', value: ['work'] },
    'space/work': {
      time: 10,
      device: 'older',
      value: { name: 'Renamed', emoji: null, color: '#7c6cf2', color2: null, appearance: null, profile: 'aaaaaaaaaaaaaaaa1111' }
    }
  }
  applySidebar(local, olderMap, false, newId)
  assert.equal(local.spaces[0].name, 'Renamed')
  assert.deepEqual(local.spaces[0].chromeTheme, customTheme)
  assert.equal(local.spaces[0].seaPhase, 'dawn')
})
