import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { matchesGlob, matchesPattern, matchesUserScriptUrl, worldIdForExtension } from '../../src/main/net/user-scripts-match.ts'

describe('chrome.userScripts match patterns, globs, and world IDs', () => {
  test('matches <all_urls> only for http/https', () => {
    assert.equal(matchesPattern('<all_urls>', 'https://youtube.com/watch?v=1'), true)
    assert.equal(matchesPattern('<all_urls>', 'http://127.0.0.1:8080/page'), true)
    assert.equal(matchesPattern('<all_urls>', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/popup.html'), false)
    assert.equal(matchesPattern('<all_urls>', 'file:///tmp/test.html'), false)
  })

  test('matches wildcard scheme, subdomain, and path patterns', () => {
    assert.equal(matchesPattern('*://*.example.com/*', 'https://example.com/a'), true)
    assert.equal(matchesPattern('*://*.example.com/*', 'http://sub.example.com/b?c=1'), true)
    assert.equal(matchesPattern('*://*.example.com/*', 'https://notexample.com/a'), false)
    assert.equal(matchesPattern('https://example.com/app/*', 'https://example.com/app/123'), true)
    assert.equal(matchesPattern('https://example.com/app/*', 'http://example.com/app/123'), false)
    assert.equal(matchesPattern('https://example.com/app/*', 'https://example.com/other'), false)
  })

  test('evaluates excludeMatches, includeGlobs, and excludeGlobs', () => {
    assert.equal(matchesGlob('*://*.example.com/item/?*', 'https://shop.example.com/item/42'), true)
    assert.equal(matchesGlob('*://*.example.com/item/?', 'https://shop.example.com/item/42'), false)
    const script = {
      matches: ['<all_urls>'],
      excludeMatches: ['*://blocked.example/*'],
      includeGlobs: ['*/watch*'],
      excludeGlobs: ['*private=1*']
    }
    assert.equal(matchesUserScriptUrl(script, 'https://video.example/watch?v=9'), true)
    assert.equal(matchesUserScriptUrl(script, 'https://blocked.example/watch?v=9'), false)
    assert.equal(matchesUserScriptUrl(script, 'https://video.example/home'), false)
    assert.equal(matchesUserScriptUrl(script, 'https://video.example/watch?v=9&private=1'), false)
  })

  test('assigns deterministic isolated world IDs in [2000, 8999] per extension and worldId', () => {
    const a = worldIdForExtension('agjnjboanicjcpenljmaaigopkgdnihi', '')
    const b = worldIdForExtension('agjnjboanicjcpenljmaaigopkgdnihi', '')
    const c = worldIdForExtension('agjnjboanicjcpenljmaaigopkgdnihi', 'custom')
    assert.equal(a, b)
    assert.ok(a >= 2000 && a < 9000)
    assert.ok(c >= 2000 && c < 9000)
    assert.notEqual(a, c)
  })
})
