import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { matchingRoute, resolvePeekRoute } from '../../src/shared/link-routes.ts'
import {
  CHROME_MOD_ALLOWLIST,
  effectiveArchiveHours,
  MAX_AMBIENT_WEB_SITES,
  validSettingsPatch
} from '../../src/shared/settings.ts'
import {
  matchCustomSiteQuery,
  matchSiteSearch,
  siteSearchOrigin,
  siteSearchUrl,
  validateCustomSiteSearch,
  validCustomSiteSearches
} from '../../src/shared/site-search.ts'
import { buildSplitPreset, layoutPanes, paneIds, planTidyToday, restoreTodayOrder } from '../../src/shared/split.ts'
import type { Settings, Space, Split, SplitNode, TabItem } from '../../src/shared/types.ts'

function shape(node: SplitNode | undefined): string {
  if (!node) return 'none'
  if ('itemId' in node) return node.itemId
  return `${node.dir}(${node.children.map(shape).join(', ')})`
}

describe('buildSplitPreset', () => {
  test('builds horizontal and vertical presets for 2..4 unique tabs', () => {
    const h2 = buildSplitPreset(['a', 'b'], 'horizontal')
    assert.equal(shape(h2), 'row(a, b)')
    assert.deepEqual(h2?.sizes, [0.5, 0.5])

    const v3 = buildSplitPreset(['a', 'b', 'c'], 'vertical')
    assert.equal(shape(v3), 'column(a, b, c)')
    assert.equal(paneIds(v3!).length, 3)

    const h4 = buildSplitPreset(['a', 'b', 'c', 'd'], 'horizontal')
    assert.equal(shape(h4), 'row(a, b, c, d)')
    assert.deepEqual(h4?.sizes, [0.25, 0.25, 0.25, 0.25])
  })

  test('builds balanced grid layouts for 2, 3, and 4 items', () => {
    const g2 = buildSplitPreset(['a', 'b'], 'grid')
    assert.equal(shape(g2), 'row(a, b)')

    const g3 = buildSplitPreset(['a', 'b', 'c'], 'grid')
    assert.equal(shape(g3), 'column(row(a, b), c)')
    assert.deepEqual(paneIds(g3!), ['a', 'b', 'c'])

    const g4 = buildSplitPreset(['a', 'b', 'c', 'd'], 'grid')
    assert.equal(shape(g4), 'column(row(a, b), row(c, d))')
    assert.deepEqual(paneIds(g4!), ['a', 'b', 'c', 'd'])

    const rects = layoutPanes(g4!, { x: 0, y: 0, width: 1006, height: 806 })
    assert.deepEqual(rects, [
      { id: 'a', rect: { x: 0, y: 0, width: 500, height: 400 } },
      { id: 'b', rect: { x: 506, y: 0, width: 500, height: 400 } },
      { id: 'c', rect: { x: 0, y: 406, width: 500, height: 400 } },
      { id: 'd', rect: { x: 506, y: 406, width: 500, height: 400 } }
    ])
  })

  test('rejects fewer than 2, more than 4, empty, duplicate tab IDs, non-array itemIds, or invalid presets', () => {
    assert.equal(buildSplitPreset([], 'grid'), undefined)
    assert.equal(buildSplitPreset(['a'], 'horizontal'), undefined)
    assert.equal(buildSplitPreset(['a', 'b', 'c', 'd', 'e'], 'grid'), undefined)
    assert.equal(buildSplitPreset(['a', 'a'], 'horizontal'), undefined)
    assert.equal(buildSplitPreset(['a', 'b', 'a'], 'grid'), undefined)
    assert.equal(buildSplitPreset(['a', ''], 'vertical'), undefined)
    assert.equal(buildSplitPreset(null as unknown as string[], 'horizontal'), undefined)
    assert.equal(buildSplitPreset('ab' as unknown as string[], 'grid'), undefined)
    assert.equal(buildSplitPreset(['a', 'b'], 'diagonal' as unknown as 'grid'), undefined)
  })
})

describe('link-routes Peek resolution', () => {
  const spaces: Pick<Space, 'id' | 'name' | 'profileId'>[] = [
    { id: 'personal', name: 'Personal', profileId: 'p-personal' },
    { id: 'work', name: 'Work', profileId: 'p-work' }
  ]
  const routes = [
    { match: 'github.com/org', spaceId: 'work' },
    { match: 'linear.app', spaceId: 'work' },
    { match: 'missing.example', spaceId: 'deleted-space' }
  ]

  test('matchingRoute resolves matching space and ignores routes to missing spaces', () => {
    const hit = matchingRoute(routes, spaces, 'https://github.com/org/repo/issues/1')
    assert.equal(hit?.space.id, 'work')
    assert.equal(hit?.space.profileId, 'p-work')
    assert.equal(matchingRoute(routes, spaces, 'https://missing.example/page'), undefined)
  })

  test('resolvePeekRoute respects routePeekLinks flag and routes cross-profile URLs', () => {
    const off = resolvePeekRoute(routes, spaces, 'https://linear.app/issue/1', false, spaces[0])
    assert.deepEqual(off, { space: spaces[0], routed: false })

    const on = resolvePeekRoute(routes, spaces, 'https://linear.app/issue/1', true, spaces[0])
    assert.deepEqual(on, { space: spaces[1], routed: true })

    const unmatched = resolvePeekRoute(routes, spaces, 'https://example.com', true, spaces[0])
    assert.deepEqual(unmatched, { space: spaces[0], routed: false })
  })
})

describe('custom site search validation and matching', () => {
  test('accepts valid http(s) templates with %s or direct website URLs and rejects dangerous or malformed URLs', () => {
    assert.deepEqual(validateCustomSiteSearch({ keyword: ' GH ', name: ' GitHub ', urlTemplate: 'https://github.com/search?q=%s' }), {
      ok: true,
      value: { keyword: 'gh', name: 'GitHub', urlTemplate: 'https://github.com/search?q=%s' }
    })
    assert.deepEqual(validateCustomSiteSearch({ keyword: ' IG ', name: ' Instagram ', urlTemplate: 'https://www.instagram.com/' }), {
      ok: true,
      value: { keyword: 'ig', name: 'Instagram', urlTemplate: 'https://www.instagram.com/' }
    })

    for (const bad of [
      'javascript:alert(1)%s',
      'JAVASCRIPT:alert(1)//%s',
      'data:text/html,%s',
      'file:///etc/passwd?%s',
      'https://github.com/search?q=%s\n',
      'https://?q=%s',
      'https://',
      'not-a-url',
      'ftp://example.com/%s',
      'ftp://example.com/',
      'https://%s.evil.com/',
      'https://%s@evil.com/s',
      'https://user:%s@evil.com/s',
      'https://user:pass@example.com/search?q=%s',
      'https://user:pass@example.com/',
      'https://evil.com:%s/search'
    ]) {
      const res = validateCustomSiteSearch({ keyword: 'bad', name: 'Bad', urlTemplate: bad })
      assert.equal(res.ok, false, `Expected rejection for ${bad}`)
    }
  })

  test('detects duplicate keywords', () => {
    const existing = new Set(['gh'])
    const dup = validateCustomSiteSearch({ keyword: 'GH', name: 'GitHub', urlTemplate: 'https://github.com/search?q=%s' }, existing)
    assert.equal(dup.ok, false)

    assert.equal(
      validCustomSiteSearches([
        { keyword: 'gh', name: 'GitHub', urlTemplate: 'https://github.com/search?q=%s' },
        { keyword: 'gh', name: 'GitHub 2', urlTemplate: 'https://github.com/search?q=%s&type=code' }
      ]),
      undefined
    )
  })

  test('merges custom site searches with built-in sites and matches both %s search and direct URL shortcuts', () => {
    const custom = [
      { keyword: 'mdn', name: 'MDN Web Docs', urlTemplate: 'https://developer.mozilla.org/en-US/search?q=%s' },
      { keyword: 'ig', name: 'Instagram', urlTemplate: 'https://www.instagram.com/' }
    ]
    const matched = matchSiteSearch('mdn', custom)
    assert.equal(matched?.name, 'MDN Web Docs')
    assert.equal(siteSearchUrl(matched!, 'grid layout'), 'https://developer.mozilla.org/en-US/search?q=grid%20layout')
    assert.equal(siteSearchOrigin(matched!), 'https://developer.mozilla.org')
    assert.equal(matchSiteSearch('ig', custom), undefined)
    assert.equal(matchSiteSearch('go', [{ keyword: 'go', name: 'Go Page', urlTemplate: 'https://example.com/' }]), undefined)
    assert.equal(matchSiteSearch('youtube', custom)?.name, 'YouTube')

    const siteSearch = matchCustomSiteQuery('mdn array map', custom)
    assert.equal(siteSearch?.url, 'https://developer.mozilla.org/en-US/search?q=array%20map')
    assert.equal(siteSearch?.direct, undefined)
    assert.equal(matchCustomSiteQuery('mdn', custom), undefined)

    const direct = matchCustomSiteQuery('ig', custom)
    assert.equal(direct?.url, 'https://www.instagram.com/')
    assert.equal(direct?.direct, true)
    assert.equal(matchCustomSiteQuery('ig reels', custom), undefined)
  })
})

describe('settings validation for Phase P2/P3-B', () => {
  const current = {
    theme: 'dark',
    searchEngine: 'google',
    archiveAfterHours: 12,
    adblock: true,
    adblockAllowlist: []
  } as unknown as Settings

  test('validates enabledChromeMods allowlist, ambientWebSites, customSiteSearches, and routePeekLinks', () => {
    const valid = validSettingsPatch(
      current,
      {
        enabledChromeMods: [...CHROME_MOD_ALLOWLIST, 'unknown-mod', 'compact-sidebar'],
        ambientWebSites: ['  https://IgnoreScheme.com ', 'GitHub.com', 'docs.google.com', 'javascript:alert(1)', 'bad host'],
        customSiteSearches: [{ keyword: 'npm', name: 'npm', urlTemplate: 'https://www.npmjs.com/search?q=%s' }],
        routePeekLinks: true
      },
      true
    )

    assert.deepEqual(valid.enabledChromeMods, [...CHROME_MOD_ALLOWLIST])
    assert.deepEqual(valid.ambientWebSites, ['github.com', 'docs.google.com'])
    assert.deepEqual(valid.customSiteSearches, [{ keyword: 'npm', name: 'npm', urlTemplate: 'https://www.npmjs.com/search?q=%s' }])
    assert.equal(valid.routePeekLinks, true)
  })

  test('caps ambientWebSites and rejects malicious customSiteSearches or non-boolean routePeekLinks', () => {
    const many = Array.from({ length: MAX_AMBIENT_WEB_SITES + 25 }, (_, i) => `site${i}.example.com`)
    const res = validSettingsPatch(
      current,
      {
        ambientWebSites: many,
        customSiteSearches: [{ keyword: 'xss', name: 'XSS', urlTemplate: 'javascript:alert(1)%s' }],
        routePeekLinks: 'yes'
      },
      true
    )

    assert.equal(res.ambientWebSites?.length, MAX_AMBIENT_WEB_SITES)
    assert.equal(res.customSiteSearches, undefined)
    assert.equal(res.routePeekLinks, undefined)

    assert.equal(validSettingsPatch(current, { compactModePolicy: 'top' }, true).compactModePolicy, 'top')
    assert.equal(validSettingsPatch(current, { compactModePolicy: 'invalid' }, true).compactModePolicy, undefined)
  })
})

describe('per-profile auto-archive override', () => {
  test('resolves undefined to global, 0 to never, and custom hours over global', () => {
    assert.equal(effectiveArchiveHours({ archiveAfterHours: undefined }, { archiveAfterHours: 12 }), 12)
    assert.equal(effectiveArchiveHours({ archiveAfterHours: 0 }, { archiveAfterHours: 12 }), 0)
    assert.equal(effectiveArchiveHours({ archiveAfterHours: 24 }, { archiveAfterHours: 0 }), 24)
    assert.equal(effectiveArchiveHours(undefined, { archiveAfterHours: 168 }), 168)
  })
})

describe('tidyToday and undoTidyToday', () => {
  const tab = (id: string, url: string, savedTitle?: string): TabItem => ({
    id,
    url,
    title: id,
    savedTitle,
    lastActive: 100
  })

  test('groups unsplit Today tabs by domain, preserves split groups/titles/IDs, and restores exact prior order on undo', () => {
    const t1 = tab('t1', 'https://zebra.com/2', 'Custom Zebra 2')
    const s1 = tab('s1', 'https://split-a.org/1')
    const s2 = tab('s2', 'https://split-b.org/2')
    const t2 = tab('t2', 'https://docs.alpha.com/guide')
    const t3 = tab('t3', 'https://zebra.com/1')
    const t4 = tab('t4', 'https://alpha.com/home', 'Alpha Home')
    const splits: Split[] = [{ id: 'sp1', root: { dir: 'row', children: [{ itemId: 's1' }, { itemId: 's2' }], sizes: [0.5, 0.5] } }]

    const today = [t1, s1, s2, t2, t3, t4]
    const plan = planTidyToday(today, splits)

    assert.equal(plan.changed, true)
    assert.deepEqual(plan.previousOrder, ['t1', 's1', 's2', 't2', 't3', 't4'])
    assert.deepEqual(
      plan.items.map((item) => item.id),
      ['s1', 's2', 't2', 't4', 't1', 't3']
    )
    assert.equal(plan.items.find((item) => item.id === 't1')?.savedTitle, 'Custom Zebra 2')
    assert.equal(plan.items.find((item) => item.id === 't4')?.savedTitle, 'Alpha Home')

    // Undo restores exact prior order
    const undone = restoreTodayOrder(plan.items, plan.previousOrder)
    assert.deepEqual(
      undone.map((item) => item.id),
      ['t1', 's1', 's2', 't2', 't3', 't4']
    )
  })
})
