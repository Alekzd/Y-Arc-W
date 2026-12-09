import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, test } from 'node:test'
import { cloneBookmarkNodes, countBookmarkLinks, mergeBookmarkNodes } from '../../src/shared/bookmarks.ts'
import { readProfileBookmarks } from '../../src/main/importers/chromium.ts'
import { parseZenOriginAttributes, readZenBookmarks, readZenCookies, zenCookieToSetDetails } from '../../src/main/importers/zen.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

describe('Chromium / Arc readProfileBookmarks', () => {
  test('splits bookmark_bar, other, and synced into bar/other, deduplicates, and drops unsafe schemes', () => {
    const dir = makeTempDir('yarc-arc-bm-')
    writeFileSync(
      join(dir, 'Bookmarks'),
      JSON.stringify({
        roots: {
          bookmark_bar: {
            children: [
              { type: 'url', name: 'GitHub', url: 'https://github.com/' },
              { type: 'url', name: 'Bad JS', url: 'javascript:alert(1)' },
              { type: 'url', name: 'Local File', url: 'file:///C:/Windows/win.ini' },
              {
                type: 'folder',
                name: 'Docs',
                children: [{ type: 'url', name: 'MDN', url: 'https://developer.mozilla.org/' }]
              }
            ]
          },
          other: {
            children: [{ type: 'url', name: 'Other Site', url: 'https://example.org/other' }]
          },
          synced: {
            name: 'Mobile Bookmarks',
            children: [{ type: 'url', name: 'Phone Link', url: 'https://m.example.com/' }]
          }
        }
      })
    )
    writeFileSync(
      join(dir, 'AccountBookmarks'),
      JSON.stringify({
        roots: {
          bookmark_bar: {
            children: [
              { type: 'url', name: 'GitHub Duplicate', url: 'https://github.com/' },
              { type: 'url', name: 'Linear', url: 'https://linear.app/' }
            ]
          }
        }
      })
    )

    const result = readProfileBookmarks(dir)
    assert.equal(countBookmarkLinks(result.bar), 3)
    assert.equal(result.bar[0].kind, 'link')
    assert.equal(result.bar[0].title, 'GitHub')
    assert.equal(result.bar[1].kind, 'folder')
    assert.equal(result.bar[1].title, 'Docs')
    assert.equal(result.bar[2].kind, 'link')
    assert.equal(result.bar[2].title, 'Linear')

    assert.equal(countBookmarkLinks(result.other), 2)
    assert.equal(result.other[0].kind, 'link')
    assert.equal(result.other[0].title, 'Other Site')
    assert.equal(result.other[1].kind, 'folder')
    assert.equal(result.other[1].title, 'Mobile Bookmarks')
  })
})

describe('Zen readZenBookmarks', () => {
  test('reads moz_bookmarks from places.sqlite into bar and other, skipping smart place: queries', async () => {
    const dir = makeTempDir('yarc-zen-bm-')
    const db = new DatabaseSync(join(dir, 'places.sqlite'))
    try {
      db.exec(`
        CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT, hidden INTEGER DEFAULT 0);
        CREATE TABLE moz_bookmarks (
          id INTEGER PRIMARY KEY,
          type INTEGER NOT NULL,
          fk INTEGER,
          parent INTEGER NOT NULL,
          position INTEGER NOT NULL,
          title TEXT,
          guid TEXT
        );
      `)
      db.exec(`
        INSERT INTO moz_places (id, url, title) VALUES
          (1, 'https://zen-browser.app/', 'Zen'),
          (2, 'https://news.ycombinator.com/', 'HN'),
          (3, 'place:sort=8&maxResults=10', 'Most Visited'),
          (4, 'https://menu.example.com/', 'Menu Link'),
          (5, 'https://unfiled.example.com/', 'Unfiled Link'),
          (6, 'javascript:void(0)', 'Unsafe');

        INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid) VALUES
          (1, 2, NULL, 0, 0, '', 'root________'),
          (2, 2, NULL, 1, 0, 'Bookmarks Menu', 'menu________'),
          (3, 2, NULL, 1, 1, 'Bookmarks Toolbar', 'toolbar_____'),
          (5, 2, NULL, 1, 2, 'Other Bookmarks', 'unfiled_____'),
          (6, 2, NULL, 1, 3, 'Mobile Bookmarks', 'mobile______'),
          (10, 1, 1, 3, 0, 'Zen Home', 'item1'),
          (11, 2, NULL, 3, 1, 'Reading', 'folder1'),
          (12, 1, 2, 11, 0, 'Hacker News', 'item2'),
          (13, 2, NULL, 3, 2, 'Smart Empty', 'folder2'),
          (14, 1, 3, 13, 0, 'Most Visited', 'item3'),
          (15, 1, 6, 3, 3, 'Unsafe', 'item4'),
          (16, 1, 4, 2, 0, 'From Menu', 'item5'),
          (17, 1, 5, 5, 0, 'From Unfiled', 'item6');
      `)
    } finally {
      db.close()
    }

    const result = await readZenBookmarks(dir)
    assert.equal(countBookmarkLinks(result.bar), 2)
    assert.equal(result.bar.length, 2)
    assert.equal(result.bar[0].kind, 'link')
    assert.equal(result.bar[0].title, 'Zen Home')
    assert.equal(result.bar[1].kind, 'folder')
    assert.equal(result.bar[1].title, 'Reading')

    assert.equal(countBookmarkLinks(result.other), 2)
    assert.equal(result.other[0].kind, 'link')
    assert.equal(result.other[0].title, 'From Unfiled')
    assert.equal(result.other[1].kind, 'folder')
    assert.equal(result.other[1].title, 'Bookmarks Menu')

    let seq = 0
    const cloned = cloneBookmarkNodes(result.bar, () => `clone-${++seq}`)
    assert.notEqual(cloned[0].id, result.bar[0].id)
    assert.equal(mergeBookmarkNodes(cloned, result.bar), 0)
  })
})

describe('Zen cookies parsing and container isolation', () => {
  test('parseZenOriginAttributes extracts userContextId and skips private/partitioned cookies', () => {
    assert.deepEqual(parseZenOriginAttributes(''), { userContextId: 0, skip: false })
    assert.deepEqual(parseZenOriginAttributes('^userContextId=2'), { userContextId: 2, skip: false })
    assert.deepEqual(parseZenOriginAttributes('^userContextId=1&partitionKey=%28https%2Cexample.com%29'), {
      userContextId: 0,
      skip: true
    })
    assert.deepEqual(parseZenOriginAttributes('^privateBrowsingId=1'), { userContextId: 0, skip: true })
  })

  test('zenCookieToSetDetails validates prefixes, sameSite, hostOnly, and expiry', () => {
    const now = 1_800_000_000
    const domainCookie = zenCookieToSetDetails(
      {
        name: 'session',
        value: 'abc',
        host: '.github.com',
        path: '/',
        expiry: now + 3600,
        isSecure: 1,
        isHttpOnly: 1,
        sameSite: 1
      },
      now
    )
    assert.deepEqual(domainCookie, {
      url: 'https://github.com/',
      name: 'session',
      value: 'abc',
      domain: '.github.com',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      expirationDate: now + 3600
    })

    const hostOnlySession = zenCookieToSetDetails(
      {
        name: '__Host-token',
        value: 'xyz',
        host: 'app.example.com',
        path: '/',
        expiry: 0,
        isSecure: 1,
        isHttpOnly: 1,
        sameSite: 2
      },
      now
    )
    assert.equal(hostOnlySession?.domain, undefined)
    assert.equal(hostOnlySession?.expirationDate, undefined)
    assert.equal(hostOnlySession?.sameSite, 'strict')

    // Expired cookie skipped
    assert.equal(
      zenCookieToSetDetails({ name: 'old', value: '1', host: 'a.com', expiry: now - 10, isSecure: 1 }, now),
      undefined
    )
    // Invalid __Host- cookie with leading dot skipped
    assert.equal(
      zenCookieToSetDetails({ name: '__Host-bad', value: '1', host: '.a.com', path: '/', isSecure: 1 }, now),
      undefined
    )
    // Insecure sameSite=0 falls back to unspecified
    const insecureNone = zenCookieToSetDetails(
      { name: 'plain', value: '1', host: 'a.com', path: '/', isSecure: 0, sameSite: 0 },
      now
    )
    assert.equal(insecureNone?.sameSite, 'unspecified')
  })

  test('readZenCookies groups moz_cookies by container userContextId', async () => {
    const dir = makeTempDir('yarc-zen-cookies-')
    const now = 1_800_000_000
    const db = new DatabaseSync(join(dir, 'cookies.sqlite'))
    try {
      db.exec(`
        CREATE TABLE moz_cookies (
          id INTEGER PRIMARY KEY,
          originAttributes TEXT NOT NULL DEFAULT '',
          name TEXT,
          value TEXT,
          host TEXT,
          path TEXT,
          expiry INTEGER,
          isSecure INTEGER,
          isHttpOnly INTEGER,
          sameSite INTEGER
        );
      `)
      db.exec(`
        INSERT INTO moz_cookies (originAttributes, name, value, host, path, expiry, isSecure, isHttpOnly, sameSite) VALUES
          ('', 'default_sid', 'd0', '.example.com', '/', ${now + 7200}, 1, 1, 1),
          ('^userContextId=1', 'personal_sid', 'p1', 'mail.example.com', '/', ${now + 7200}, 1, 1, 1),
          ('^userContextId=2', 'work_sid', 'w2', '.corp.example.com', '/', ${now + 7200}, 1, 1, 2),
          ('^userContextId=2&partitionKey=%28https%2Ctracker.test%29', 'part', 'x', '.tracker.test', '/', ${now + 7200}, 1, 0, 0),
          ('^userContextId=2', 'expired', 'old', '.corp.example.com', '/', ${now - 60}, 1, 1, 1);
      `)
    } finally {
      db.close()
    }

    const grouped = await readZenCookies(dir, now)
    assert.deepEqual([...grouped.keys()].sort(), [0, 1, 2])
    assert.deepEqual(
      grouped.get(0)?.map((c) => c.name),
      ['default_sid']
    )
    assert.deepEqual(
      grouped.get(1)?.map((c) => c.name),
      ['personal_sid']
    )
    assert.deepEqual(
      grouped.get(2)?.map((c) => c.name),
      ['work_sid']
    )
  })
})
