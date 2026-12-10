import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  buildClearDataTypes,
  cookieMatchesHost,
  formatClearedSummary,
  normalizeClearOrigin,
  parseClearSiteInput,
  validateClearBrowsingDataRequest
} from '../../src/shared/browsing-data.ts'
import { SessionCookieJar } from '../../src/main/core/session-cookies.ts'

describe('Clear Browsing Data validation and cookie host scoping', () => {
  test('normalizeClearOrigin accepts canonical http(s) origins and rejects unsafe or malformed inputs', () => {
    assert.equal(normalizeClearOrigin(undefined), undefined)
    assert.equal(normalizeClearOrigin(''), undefined)
    assert.equal(normalizeClearOrigin('   '), undefined)
    assert.equal(normalizeClearOrigin('https://Example.COM:8443/path?q=1#hash'), 'https://example.com:8443')
    assert.equal(normalizeClearOrigin('http://localhost:3000/app'), 'http://localhost:3000')

    assert.equal(normalizeClearOrigin('chrome-extension://abcdef/popup.html'), null)
    assert.equal(normalizeClearOrigin('file:///C:/Windows/win.ini'), null)
    assert.equal(normalizeClearOrigin('javascript:alert(1)'), null)
    assert.equal(normalizeClearOrigin('about:blank'), null)
    assert.equal(normalizeClearOrigin('data:text/html,hi'), null)
    assert.equal(normalizeClearOrigin('https://user:pass@example.com'), null)
    assert.equal(normalizeClearOrigin('not a url'), null)
    assert.equal(normalizeClearOrigin(123), null)
  })

  test('parseClearSiteInput normalizes bare domains, localhost, and full URLs while blocking unsafe inputs', () => {
    assert.equal(parseClearSiteInput(''), undefined)
    assert.equal(parseClearSiteInput('   '), undefined)
    assert.equal(parseClearSiteInput('github.com'), 'https://github.com')
    assert.equal(parseClearSiteInput('entra.microsoft.com/path?x=1'), 'https://entra.microsoft.com')
    assert.equal(parseClearSiteInput('localhost:3000'), 'http://localhost:3000')
    assert.equal(parseClearSiteInput('http://127.0.0.1:8080/test'), 'http://127.0.0.1:8080')
    assert.equal(parseClearSiteInput('https://portal.azure.com/#home'), 'https://portal.azure.com')

    assert.equal(parseClearSiteInput('chrome-extension://abcdef'), null)
    assert.equal(parseClearSiteInput('file:///C:/test.txt'), null)
    assert.equal(parseClearSiteInput('javascript:alert(1)'), null)
    assert.equal(parseClearSiteInput('foo bar.com'), null)
    assert.equal(parseClearSiteInput('singleword'), null)
    assert.equal(parseClearSiteInput('https://user:pass@example.com'), null)
  })

  test('validateClearBrowsingDataRequest enforces profile membership, boolean flags, non-empty selection, and origin+history guard', () => {
    const profiles = new Set(['p1', 'p2'])

    assert.equal(validateClearBrowsingDataRequest(null, profiles).ok, false)
    assert.equal(validateClearBrowsingDataRequest([], profiles).ok, false)
    assert.equal(
      validateClearBrowsingDataRequest({ profileId: 'unknown', cache: true, cookies: false, siteData: false, history: false }, profiles).ok,
      false
    )
    assert.equal(
      validateClearBrowsingDataRequest({ profileId: 'p1', cache: 'true', cookies: false, siteData: false, history: false }, profiles).ok,
      false
    )
    assert.equal(
      validateClearBrowsingDataRequest({ profileId: 'p1', cache: false, cookies: false, siteData: false, history: false }, profiles).ok,
      false
    )
    assert.equal(
      validateClearBrowsingDataRequest(
        { profileId: 'p1', cache: true, cookies: false, siteData: false, history: false, origin: 'chrome-extension://xyz' },
        profiles
      ).ok,
      false
    )
    assert.equal(
      validateClearBrowsingDataRequest(
        { profileId: 'p1', cache: false, cookies: false, siteData: false, history: true, origin: 'https://example.com' },
        profiles
      ).ok,
      false
    )

    const whole = validateClearBrowsingDataRequest(
      { profileId: ' p1 ', cache: true, cookies: true, siteData: false, history: true },
      profiles
    )
    assert.deepEqual(whole, {
      ok: true,
      value: { profileId: 'p1', cache: true, cookies: true, siteData: false, history: true }
    })

    const scoped = validateClearBrowsingDataRequest(
      { profileId: 'p2', cache: true, cookies: true, siteData: true, history: false, origin: 'https://app.example.com/dashboard?x=1' },
      profiles
    )
    assert.deepEqual(scoped, {
      ok: true,
      value: { profileId: 'p2', cache: true, cookies: true, siteData: true, history: false, origin: 'https://app.example.com' }
    })
  })

  test('buildClearDataTypes and formatClearedSummary map options accurately', () => {
    assert.deepEqual(buildClearDataTypes({ cache: true, cookies: false, siteData: false }), ['cache'])
    assert.deepEqual(buildClearDataTypes({ cache: true, cookies: true, siteData: true }), [
      'cache',
      'cookies',
      'localStorage',
      'indexedDB',
      'serviceWorkers',
      'fileSystems',
      'webSQL'
    ])
    assert.equal(formatClearedSummary(['cache', 'cookies'], 'example.com'), 'Cleared cache, cookies for example.com.')
  })

  test('cookieMatchesHost and SessionCookieJar.clear scope removals accurately without affecting unrelated domains', () => {
    assert.equal(cookieMatchesHost('.example.com', 'app.example.com'), true)
    assert.equal(cookieMatchesHost('example.com', 'example.com'), true)
    assert.equal(cookieMatchesHost('notexample.com', 'example.com'), false)
    assert.equal(cookieMatchesHost('example.com', 'notexample.com'), false)

    const jar = new SessionCookieJar()
    jar.apply({ name: 'sid', value: '1', domain: '.example.com', path: '/', session: true, sameSite: 'lax' }, false)
    jar.apply({ name: 'host', value: '2', domain: 'app.example.com', path: '/', session: true, sameSite: 'lax' }, false)
    jar.apply({ name: 'other', value: '3', domain: 'other.org', path: '/', session: true, sameSite: 'lax' }, false)

    assert.equal(jar.clear('app.example.com'), true)
    assert.deepEqual(
      jar.list().map((c) => c.name),
      ['other']
    )
    assert.equal(jar.clear('app.example.com'), false)
    assert.equal(jar.clear(), true)
    assert.deepEqual(jar.list(), [])
  })
})
