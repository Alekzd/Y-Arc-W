import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Splits } from '../../src/main/features/splits.ts'
import { cleanAmbientSite, matchesAmbientSite } from '../../src/shared/bends.ts'
import {
  buildSpaceThemePackV1,
  DEFAULT_GRAIN_OPACITY,
  resolveSpaceChromeTheme,
  THEME_PACK_ID_RE,
  validateSpaceChromeTheme
} from '../../src/shared/chrome-theme.ts'
import {
  applyHarmony,
  chromeThemeToDraft,
  colorFromCanvasPoint,
  draftToChromeTheme,
  grainContrastToIntensity,
  HARMONY_MODES,
  intensityToGrainContrast,
  pointFromHexColor,
  ZEN_QUICK_SWATCHES,
  type ThemeDot,
  type ThemePickerDraft
} from '../../src/shared/theme-picker.ts'
import type { Space } from '../../src/shared/types.ts'

describe('theme-picker pure helpers', () => {
  test('ZEN_QUICK_SWATCHES exports 9 valid vibrant hex swatches', () => {
    assert.equal(ZEN_QUICK_SWATCHES.length, 9)
    assert.equal(new Set(ZEN_QUICK_SWATCHES).size, 9)
    for (const swatch of ZEN_QUICK_SWATCHES) {
      assert.match(swatch, /^#[0-9a-f]{6}$/)
    }
  })

  test('colorFromCanvasPoint and pointFromHexColor clamp bounds and round-trip hue/lightness', () => {
    for (const [x, y] of [
      [0.15, 0.25],
      [0.42, 0.5],
      [0.75, 0.78]
    ]) {
      const hex = colorFromCanvasPoint(x, y, false)
      assert.match(hex, /^#[0-9a-f]{6}$/)
      const pt = pointFromHexColor(hex)
      assert.ok(Math.abs(pt.x - x) < 0.02, `x round-trip mismatch: ${pt.x} vs ${x}`)
      assert.ok(Math.abs(pt.y - y) < 0.03, `y round-trip mismatch: ${pt.y} vs ${y}`)
    }

    // Dark mode produces darker colors and reaches pure black (#000000) at bottom edge.
    const lightHex = colorFromCanvasPoint(0.5, 0.5, false)
    const darkHex = colorFromCanvasPoint(0.5, 0.5, true)
    assert.notEqual(lightHex, darkHex)
    assert.equal(colorFromCanvasPoint(0.5, 1, true), '#000000')
    assert.equal(pointFromHexColor('#000000', true).y, 1)

    // Out-of-bounds and non-finite inputs clamp cleanly.
    assert.equal(colorFromCanvasPoint(-2, -1), colorFromCanvasPoint(0, 0))
    assert.equal(colorFromCanvasPoint(5, 3), colorFromCanvasPoint(1, 1))
    assert.equal(colorFromCanvasPoint(Number.NaN, Number.POSITIVE_INFINITY), colorFromCanvasPoint(0.5, 0.5))
    assert.deepEqual(pointFromHexColor('not-a-color'), { x: 0.5, y: 0.5 })
  })

  test('applyHarmony generates complementary, analogous, and triadic dot palettes', () => {
    assert.deepEqual(HARMONY_MODES, ['complementary', 'analogous', 'triadic'])
    assert.deepEqual(applyHarmony([], 'complementary'), [])

    const single: ThemeDot[] = [{ id: 'dot-1', color: colorFromCanvasPoint(0.1, 0.4), x: 0.1, y: 0.4 }]

    const comp = applyHarmony(single, 'complementary')
    assert.equal(comp.length, 2)
    assert.equal(comp[0].id, 'dot-1')
    assert.ok(Math.abs(comp[1].x - 0.6) < 0.002)

    const compThree = applyHarmony(
      [...single, { id: 'a', color: '#111111', x: 0.2, y: 0.5 }, { id: 'b', color: '#222222', x: 0.3, y: 0.6 }],
      'complementary'
    )
    assert.equal(compThree.length, 3)
    assert.equal(compThree[1].id, 'a')
    assert.equal(compThree[2].id, 'b')

    const analogous = applyHarmony(single, 'analogous')
    assert.equal(analogous.length, 3)
    assert.ok(Math.abs(analogous[1].x - (0.1 + 1 / 12)) < 0.002)
    assert.ok(Math.abs(analogous[2].x - (0.1 + 11 / 12 - 1)) < 0.002)

    const triadic = applyHarmony(single, 'triadic')
    assert.equal(triadic.length, 3)
    assert.ok(Math.abs(triadic[1].x - (0.1 + 1 / 3)) < 0.002)
    assert.ok(Math.abs(triadic[2].x - (0.1 + 2 / 3)) < 0.002)

    // darkMode = true uses the dark lightness curve for generated harmony dots.
    const darkAnchor: ThemeDot[] = [{ id: 'dot-1', color: colorFromCanvasPoint(0.2, 0.5, true), x: 0.2, y: 0.5 }]
    const lightHarmony = applyHarmony(darkAnchor, 'complementary', false)
    const darkHarmony = applyHarmony(darkAnchor, 'complementary', true)
    assert.equal(darkHarmony[1].color, colorFromCanvasPoint(darkHarmony[1].x, darkHarmony[1].y, true))
    assert.notEqual(darkHarmony[1].color, lightHarmony[1].color)
  })

  test('intensityToGrainContrast and grainContrastToIntensity map [0, 1] accurately', () => {
    assert.deepEqual(intensityToGrainContrast(0), { grain: 0, contrast: 0.9 })
    assert.deepEqual(intensityToGrainContrast(0.5), { grain: 0.3, contrast: 1 })
    assert.deepEqual(intensityToGrainContrast(1), { grain: 0.6, contrast: 1.1 })
    assert.deepEqual(intensityToGrainContrast(-3), { grain: 0, contrast: 0.9 })
    assert.deepEqual(intensityToGrainContrast(9), { grain: 0.6, contrast: 1.1 })

    for (const t of [0, 0.25, 0.5, 0.72, 1]) {
      const { grain, contrast } = intensityToGrainContrast(t)
      const back = grainContrastToIntensity(grain, contrast)
      assert.ok(Math.abs(back - t) <= 0.002, `expected ${t}, got ${back}`)
    }

    assert.equal(grainContrastToIntensity(0.3, undefined), 0.5)
    assert.equal(grainContrastToIntensity(undefined, 1.1), 1)
    assert.ok(Math.abs(grainContrastToIntensity(undefined, undefined) - DEFAULT_GRAIN_OPACITY / 0.6) < 0.002)
  })

  test('draftToChromeTheme projects stops along angle, handles 1-dot solid, and clamps picker dots', () => {
    const oneDotDraft: ThemePickerDraft = {
      chromeStyle: 'space',
      appearance: 'dark',
      gradientKind: 'linear',
      dots: [{ id: 'dot-1', color: '#4f46e5', x: 0.2, y: 0.8 }],
      angle: 120,
      intensity: 0.5,
      lightness: 0,
      glassOpacity: 0.9,
      backdrop: 'mica'
    }
    const solidTheme = draftToChromeTheme(oneDotDraft)
    assert.equal(solidTheme.gradient?.kind, 'solid')
    assert.deepEqual(solidTheme.gradient?.stops, [{ color: '#4f46e5', pos: 0 }])
    assert.deepEqual(solidTheme.picker, { dots: [{ x: 0.2, y: 0.8 }] })
    assert.ok(validateSpaceChromeTheme(solidTheme))

    // 2 dots with gradientKind: 'solid' promotes to 'linear', angle 180 reverses x projection.
    const twoDotDraft: ThemePickerDraft = {
      chromeStyle: 'space',
      appearance: '',
      gradientKind: 'solid',
      dots: [
        { id: 'dot-1', color: '#ff0000', x: 0.0, y: 0.5 },
        { id: 'dot-2', color: '#0000ff', x: 0.8, y: 0.5 }
      ],
      angle: 180,
      intensity: 0.7,
      lightness: -0.1,
      glassOpacity: 0.85,
      backdrop: 'acrylic'
    }
    const linearTheme = draftToChromeTheme(twoDotDraft)
    assert.equal(linearTheme.gradient?.kind, 'linear')
    assert.equal(linearTheme.gradient?.angle, 180)
    assert.deepEqual(linearTheme.gradient?.stops, [
      { color: '#0000ff', pos: 0.2 },
      { color: '#ff0000', pos: 1 }
    ])
    assert.deepEqual(linearTheme.picker, {
      dots: [
        { x: 0, y: 0.5 },
        { x: 0.8, y: 0.5 }
      ]
    })
    assert.ok(validateSpaceChromeTheme(linearTheme))
  })

  test('chromeThemeToDraft round-trips custom drafts and falls back cleanly for legacy spaces', () => {
    const draft: ThemePickerDraft = {
      chromeStyle: 'space',
      appearance: 'dark',
      gradientKind: 'radial',
      dots: [
        { id: 'dot-1', color: '#ef4444', x: 0.1, y: 0.3 },
        { id: 'dot-2', color: '#38bdf8', x: 0.6, y: 0.4 },
        { id: 'dot-3', color: '#22c55e', x: 0.9, y: 0.8 }
      ],
      angle: 215,
      intensity: 0.75,
      lightness: 0.12,
      glassOpacity: 0.82,
      backdrop: 'mica',
      packId: 'custom-zen'
    }

    const theme = draftToChromeTheme(draft)
    const space: Pick<Space, 'color' | 'color2' | 'appearance' | 'chromeTheme'> = {
      color: '#ef4444',
      color2: '#38bdf8',
      appearance: 'dark',
      chromeTheme: theme
    }
    const roundTripped = chromeThemeToDraft(space, 'space')
    assert.equal(roundTripped.chromeStyle, 'space')
    assert.equal(roundTripped.appearance, 'dark')
    assert.equal(roundTripped.gradientKind, 'radial')
    assert.equal(roundTripped.angle, 215)
    assert.ok(Math.abs(roundTripped.intensity - 0.75) < 0.002)
    assert.equal(roundTripped.lightness, 0.12)
    assert.equal(roundTripped.glassOpacity, 0.82)
    assert.equal(roundTripped.backdrop, 'mica')
    assert.equal(roundTripped.packId, 'custom-zen')
    assert.deepEqual(roundTripped.dots, draft.dots)

    // Legacy space without chromeTheme
    const legacyDraft = chromeThemeToDraft({ color: '#7c6cf2', color2: '#3fa7d6' }, 'charcoal')
    assert.equal(legacyDraft.chromeStyle, 'charcoal')
    assert.equal(legacyDraft.gradientKind, 'linear')
    assert.equal(legacyDraft.dots.length, 2)
    assert.equal(legacyDraft.dots[0].color, '#7c6cf2')
    assert.equal(legacyDraft.dots[1].color, '#3fa7d6')

    // Reopening a dark theme without picker.dots maps stop colors using darkMode curve.
    const darkColor = colorFromCanvasPoint(0.4, 0.5, true)
    const reopenedDark = chromeThemeToDraft(
      {
        color: darkColor,
        chromeTheme: {
          gradient: { kind: 'solid', stops: [{ color: darkColor, pos: 0 }] }
        }
      },
      'space',
      true
    )
    assert.ok(Math.abs(reopenedDark.dots[0].y - 0.5) < 0.03, `expected y ~0.5 in darkMode, got ${reopenedDark.dots[0].y}`)

    // Mica / Acrylic cap default opaque stop alpha for translucency while preserving explicit < 1 glassOpacity.
    const micaDefault = resolveSpaceChromeTheme(
      {
        color: '#221f42',
        appearance: 'dark',
        chromeTheme: {
          gradient: {
            kind: 'linear',
            angle: 160,
            stops: [
              { color: '#292352', pos: 0 },
              { color: '#0e1022', pos: 1 }
            ]
          },
          backdrop: 'mica'
        }
      },
      'space',
      true
    )
    assert.match(micaDefault.gradientCss, /\/ 0\.88\)/)
    assert.match(micaDefault.cssVars['--sg-c0'], /\/ 0\.88\)/)

    const acrylicDefault = resolveSpaceChromeTheme(
      {
        color: '#221f42',
        appearance: 'dark',
        chromeTheme: {
          gradient: { kind: 'solid', stops: [{ color: '#292352', pos: 0 }] },
          backdrop: 'acrylic'
        }
      },
      'space',
      true
    )
    assert.match(acrylicDefault.gradientCss, /\/ 0\.78\)/)
    assert.match(acrylicDefault.cssVars['--sg-c0'], /\/ 0\.78\)/)

    const micaLightDefault = resolveSpaceChromeTheme(
      {
        color: '#dfe3f8',
        appearance: 'light',
        chromeTheme: {
          gradient: { kind: 'solid', stops: [{ color: '#dfe3f8', pos: 0 }] },
          backdrop: 'mica'
        }
      },
      'space',
      false
    )
    assert.match(micaLightDefault.gradientCss, /\/ 0\.78\)/)
  })
})

describe('chrome-theme & ambient site contracts', () => {
  test('validateSpaceChromeTheme clamps picker dots and omits picker when absent', () => {
    const withoutPicker = validateSpaceChromeTheme({ grain: 0.2 })
    assert.ok(withoutPicker)
    assert.equal('picker' in withoutPicker, false)

    const clamped = validateSpaceChromeTheme({
      picker: {
        dots: [
          { x: -0.5, y: 1.5 },
          { x: 0.25, y: 0.75 },
          { x: 0.5, y: 0.5 },
          { x: 0.9, y: 0.9 }
        ]
      }
    })
    assert.deepEqual(clamped?.picker, {
      dots: [
        { x: 0, y: 1 },
        { x: 0.25, y: 0.75 },
        { x: 0.5, y: 0.5 }
      ]
    })

    assert.equal(validateSpaceChromeTheme({ picker: { dots: [{ x: Number.NaN, y: 0.5 }] } }), undefined)
  })

  test('buildSpaceThemePackV1 slugifies dots and leading non-alphanumeric names to THEME_PACK_ID_RE', () => {
    for (const name of ['v1.0.2 Release', '___Leading.Dots!', '---', 'Zen & Arc 2.0']) {
      const pack = buildSpaceThemePackV1({ name, color: '#7c6cf2' })
      assert.ok(pack, `expected pack for "${name}"`)
      assert.match(pack.id, THEME_PACK_ID_RE, `id "${pack.id}" must match THEME_PACK_ID_RE`)
    }
  })

  test('cleanAmbientSite and matchesAmbientSite support localhost and single-label hosts', () => {
    assert.equal(cleanAmbientSite('localhost'), 'localhost')
    assert.equal(cleanAmbientSite('http://localhost:3000/app'), 'localhost')
    assert.equal(cleanAmbientSite('intranet'), 'intranet')
    assert.equal(cleanAmbientSite('*.localhost'), '*.localhost')
    assert.equal(matchesAmbientSite(['localhost'], 'http://localhost:5173/dashboard'), true)
    assert.equal(matchesAmbientSite(['*.localhost'], 'http://app.localhost:8080/'), true)
    assert.equal(matchesAmbientSite(['intranet'], 'https://intranet/wiki'), true)
  })
})

describe('Splits guards', () => {
  test('Splits.unsplit(undefined) returns early without wiping existing splits', () => {
    const existingSplit = {
      id: 'sp1',
      root: { dir: 'row' as const, children: [{ itemId: 't1' }, { itemId: 't2' }], sizes: [0.5, 0.5] }
    }
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#7c6cf2',
      profileId: 'p1',
      pinned: [],
      today: [
        { id: 't1', url: 'https://a.example', title: 'A', lastActive: 1 },
        { id: 't2', url: 'https://b.example', title: 'B', lastActive: 2 }
      ],
      splits: [existingSplit],
      activeItemId: undefined
    }
    let relayoutCalls = 0
    const fakeBrowser = {
      space,
      state: { spaces: [space], profiles: [{ id: 'p1', name: 'Default', favorites: [] }] },
      workPages: { clearSplit: () => {}, clearSplitForTab: () => {} },
      relayout: () => {
        relayoutCalls++
      }
    }
    const splits = new Splits(fakeBrowser as never)
    splits.unsplit(undefined)
    assert.equal(space.splits.length, 1)
    assert.equal(space.splits[0].id, 'sp1')
    assert.equal(relayoutCalls, 0)
  })

  test('Splits.splitWith and placeInSplit enforce MAX_PANES=4 and toast', () => {
    const tabs = ['t1', 't2', 't3', 't4', 't5'].map((id, i) => ({
      id,
      url: `https://${id}.example`,
      title: id,
      lastActive: i + 1
    }))
    const space: Space = {
      id: 's1',
      name: 'Work',
      color: '#7c6cf2',
      profileId: 'p1',
      pinned: [],
      today: tabs,
      splits: [
        {
          id: 'sp1',
          root: {
            dir: 'row',
            children: [{ itemId: 't1' }, { itemId: 't2' }, { itemId: 't3' }, { itemId: 't4' }],
            sizes: [0.25, 0.25, 0.25, 0.25]
          }
        }
      ],
      activeItemId: 't1'
    }
    const toasts: string[] = []
    const fakeBrowser = {
      space,
      state: { spaces: [space], profiles: [{ id: 'p1', name: 'Default', favorites: [] }] },
      workPages: { clearSplit: () => {}, clearSplitForTab: () => {} },
      toast: (msg: string) => toasts.push(msg),
      activate: () => {},
      relayout: () => {},
      tourEvent: () => {}
    }
    const splits = new Splits(fakeBrowser as never)
    splits.splitWith('t5')
    assert.deepEqual(toasts, ['Split View holds up to 4 tabs'])

    splits.placeInSplit('t5', 't2', 'right')
    assert.deepEqual(toasts, ['Split View holds up to 4 tabs', 'Split View holds up to 4 tabs'])
  })
})
