import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  applyCuratedChromeTheme,
  buildSpaceThemePackV1,
  contrastRatio,
  CURATED_CHROME_THEMES,
  normalizeHexColor,
  resolveSpaceChromeTheme,
  validateSpaceChromeTheme,
  validateThemePackV1
} from '../../src/shared/chrome-theme.ts'

const readSrc = (rel: string) => readFileSync(join(import.meta.dirname, '../../src', rel), 'utf8')

const LIGHT_TEXT_HEX = '#1d1b22'
const DARK_TEXT_HEX = '#f1eff6'
const WCAG_AA_CONTRAST = 4.5

const EXPECTED_PRESETS = [
  { id: 'obsidian-charcoal', chromeStyle: 'charcoal', appearance: 'dark' },
  { id: 'midnight-indigo', chromeStyle: 'space', appearance: 'dark', grain: 0.18 },
  { id: 'emerald-forest', chromeStyle: 'space', appearance: 'dark', grain: 0.2 },
  { id: 'sunset-amber', chromeStyle: 'space', appearance: 'dark', grain: 0.22 },
  { id: 'nordic-slate', chromeStyle: 'space', appearance: 'dark', grain: 0.14 },
  { id: 'rose-quartz', chromeStyle: 'space', appearance: 'dark', grain: 0.16 },
  { id: 'deep-ocean', chromeStyle: 'space', appearance: 'dark', grain: 0.18 },
  { id: 'paper-light', chromeStyle: 'space', appearance: 'light', grain: 0.08 }
] as const

describe('CURATED_CHROME_THEMES and applyCuratedChromeTheme', () => {
  test('exports exactly 8 curated presets with unique IDs and expected configurations', () => {
    assert.equal(CURATED_CHROME_THEMES.length, 8)

    const ids = CURATED_CHROME_THEMES.map((preset) => preset.id)
    assert.equal(new Set(ids).size, 8)
    assert.deepEqual(
      ids,
      EXPECTED_PRESETS.map((expected) => expected.id)
    )

    for (const expected of EXPECTED_PRESETS) {
      const preset = CURATED_CHROME_THEMES.find((item) => item.id === expected.id)
      assert.ok(preset, `missing preset ${expected.id}`)
      assert.equal(preset.chromeStyle, expected.chromeStyle)
      assert.equal(preset.appearance, expected.appearance)
      if ('grain' in expected) {
        assert.equal(preset.chromeTheme.grain, expected.grain)
      }
    }
  })

  test('every curated preset has valid hex stops, passes validateSpaceChromeTheme, resolves cleanly, and preserves WCAG AA contrast', () => {
    for (const preset of CURATED_CHROME_THEMES) {
      assert.ok(normalizeHexColor(preset.color), `${preset.id}: valid primary color`)
      assert.ok(normalizeHexColor(preset.color2), `${preset.id}: valid secondary color`)

      const validated = validateSpaceChromeTheme(preset.chromeTheme)
      assert.ok(validated, `${preset.id}: passes validateSpaceChromeTheme`)
      assert.ok(validated.gradient, `${preset.id}: includes gradient`)
      assert.ok(validated.gradient.stops.length >= 2, `${preset.id}: at least 2 gradient stops`)

      const fgHex = preset.appearance === 'dark' ? DARK_TEXT_HEX : LIGHT_TEXT_HEX

      for (const stop of validated.gradient.stops) {
        assert.ok(normalizeHexColor(stop.color), `${preset.id}: valid stop hex ${stop.color}`)
        const stopRatio = contrastRatio(stop.color, fgHex)
        assert.ok(
          stopRatio >= WCAG_AA_CONTRAST,
          `${preset.id}: stop ${stop.color} contrast ${stopRatio.toFixed(2)} must be >= ${WCAG_AA_CONTRAST}`
        )
      }

      const resolvedForPreview = resolveSpaceChromeTheme(
        {
          color: preset.color,
          color2: preset.color2,
          appearance: preset.appearance,
          chromeTheme: validated
        },
        'space',
        preset.appearance === 'dark'
      )

      assert.equal(resolvedForPreview.appearance, preset.appearance)
      assert.match(resolvedForPreview.gradientCss, /^linear-gradient\(\d+(\.\d+)?deg in oklab,/)
      const fallbackRatio = contrastRatio(resolvedForPreview.fallbackColor, fgHex)
      assert.ok(
        fallbackRatio >= WCAG_AA_CONTRAST,
        `${preset.id}: resolved fallback ${resolvedForPreview.fallbackColor} contrast ${fallbackRatio.toFixed(2)} must be >= ${WCAG_AA_CONTRAST}`
      )

      const resolvedNative = resolveSpaceChromeTheme(
        {
          color: preset.color,
          color2: preset.color2,
          appearance: preset.appearance,
          chromeTheme: validated
        },
        preset.chromeStyle,
        preset.appearance === 'dark'
      )
      assert.equal(resolvedNative.appearance, preset.appearance)
      assert.ok(contrastRatio(resolvedNative.fallbackColor, fgHex) >= WCAG_AA_CONTRAST)
    }
  })

  test('applyCuratedChromeTheme returns validated cloned theme payload and undefined for unknown IDs', () => {
    assert.equal(applyCuratedChromeTheme('non-existent-theme'), undefined)

    for (const preset of CURATED_CHROME_THEMES) {
      const applied = applyCuratedChromeTheme(preset.id)
      assert.ok(applied, `expected payload for ${preset.id}`)
      assert.equal(applied.color, preset.color)
      assert.equal(applied.color2, preset.color2)
      assert.equal(applied.appearance, preset.appearance)
      assert.equal(applied.chromeStyle, preset.chromeStyle)
      assert.ok(validateSpaceChromeTheme(applied.chromeTheme))

      // Mutating the returned object must not mutate the source preset.
      applied.chromeTheme.grain = 0.99
      assert.notEqual(preset.chromeTheme.grain, 0.99)
    }
  })

  test('buildSpaceThemePackV1 builds a validated ThemePackV1 from curated and custom themes', () => {
    const midnight = applyCuratedChromeTheme('midnight-indigo')
    assert.ok(midnight)
    const pack = buildSpaceThemePackV1({
      name: 'Work Space',
      color: midnight.color,
      color2: midnight.color2,
      chromeTheme: midnight.chromeTheme,
      defaultMods: ['compact-sidebar']
    })
    assert.ok(pack)
    assert.ok(validateThemePackV1(pack))
    assert.equal(pack.schemaVersion, 1)
    assert.equal(pack.name, 'Work Space')
    assert.deepEqual(pack.defaultMods, ['compact-sidebar'])
  })
})

describe('Minimalist ThemePicker & focused SpaceEditor', () => {
  test('SpaceEditor.tsx stays focused on identity and delegates color editing to the single ThemePicker', () => {
    const editor = readSrc('renderer/src/panels/SpaceEditor.tsx')
    const sidebar = readSrc('renderer/src/Sidebar.tsx')
    const picker = readSrc('renderer/src/panels/ThemePicker.tsx')

    assert.doesNotMatch(editor, /Theme Colors/)
    assert.doesNotMatch(editor, /kind:\s*'theme-picker'/)
    assert.doesNotMatch(editor, /Theme Presets/)
    assert.doesNotMatch(editor, /CURATED_CHROME_THEMES/)
    assert.match(sidebar, /data-testid="sidebar-theme-btn"/)
    assert.match(sidebar, /kind:\s*'theme-picker'/)

    assert.match(picker, /data-testid="theme-picker"/)
    assert.match(picker, /data-testid="theme-canvas"/)
    assert.match(picker, /data-testid="theme-wavy-slider"/)
    assert.match(picker, /data-testid="theme-angle-dial"/)
    assert.doesNotMatch(picker, /\bZen\b/i)
  })

  test('editors.css styles the single Theme Colors launcher button', () => {
    const css = readSrc('renderer/src/panels/editors.css')

    assert.match(css, /\.theme-colors-btn/)
    assert.match(css, /\.theme-colors-swatch/)
  })
})
