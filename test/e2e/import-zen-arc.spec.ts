import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app, state, useApp, userData } from './app'

useApp()

/** Encodes a UTF-8 JSON string as a minimal valid Firefox/Zen mozLz40 buffer (all literals). */
function encodeMozLz4(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8')
  const lengths: number[] = []
  let token = bytes.length
  if (token >= 15) {
    for (let rest = bytes.length - 15; ; rest -= 255) {
      lengths.push(Math.min(rest, 255))
      if (rest < 255) break
    }
    token = 15
  }
  const header = Buffer.alloc(12)
  header.write('mozLz40\0', 0, 'latin1')
  header.writeUInt32LE(bytes.length, 8)
  return Buffer.concat([header, Buffer.from([token << 4, ...lengths]), bytes])
}

test('Zen import splits container cookies into separate Electron sessions and populates BookmarkBar / Other Bookmarks', async () => {
  const zenDir = join(userData, 'fake-zen-profile')
  mkdirSync(zenDir, { recursive: true })

  // 1. containers.json + zen-sessions.jsonlz4 (2 spaces on 2 separate containers: 1=Personal, 2=Work)
  writeFileSync(
    join(zenDir, 'containers.json'),
    JSON.stringify({
      identities: [
        { userContextId: 1, name: 'Personal', public: true },
        { userContextId: 2, name: 'Work', public: true }
      ]
    })
  )
  const zenSession = {
    spaces: [
      { uuid: '{space-personal}', name: 'Personal Space', containerTabId: 1, theme: { gradientColors: [] } },
      { uuid: '{space-work}', name: 'Work Space', containerTabId: 2, theme: { gradientColors: [] } }
    ],
    folders: [],
    tabs: [
      {
        entries: [{ url: 'https://personal.example.com/', title: 'Personal Home' }],
        index: 1,
        pinned: true,
        zenWorkspace: '{space-personal}',
        userContextId: 1
      },
      {
        entries: [{ url: 'https://work.example.com/', title: 'Work Portal' }],
        index: 1,
        pinned: true,
        zenWorkspace: '{space-work}',
        userContextId: 2
      }
    ]
  }
  writeFileSync(join(zenDir, 'zen-sessions.jsonlz4'), encodeMozLz4(JSON.stringify(zenSession)))

  // 2. places.sqlite with moz_bookmarks
  const places = new DatabaseSync(join(zenDir, 'places.sqlite'))
  try {
    places.exec(`
      CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT, hidden INTEGER DEFAULT 0);
      CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, place_id INTEGER, visit_date INTEGER, visit_type INTEGER);
      CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER NOT NULL, fk INTEGER, parent INTEGER NOT NULL, position INTEGER NOT NULL, title TEXT, guid TEXT);
      INSERT INTO moz_places (id, url, title) VALUES
        (1, 'https://docs.example.com/', 'Docs'),
        (2, 'https://later.example.com/', 'Read Later');
      INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid) VALUES
        (1, 2, NULL, 0, 0, '', 'root________'),
        (3, 2, NULL, 1, 0, 'Toolbar', 'toolbar_____'),
        (5, 2, NULL, 1, 1, 'Unfiled', 'unfiled_____'),
        (10, 1, 1, 3, 0, 'Docs Bar', 'bm1'),
        (11, 1, 2, 5, 0, 'Later Item', 'bm2');
    `)
  } finally {
    places.close()
  }

  // 3. cookies.sqlite with isolated container cookies (userContextId=1 vs userContextId=2)
  const futureSec = Math.floor(Date.now() / 1000) + 86_400
  const cookiesDb = new DatabaseSync(join(zenDir, 'cookies.sqlite'))
  try {
    cookiesDb.exec(`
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
      INSERT INTO moz_cookies (originAttributes, name, value, host, path, expiry, isSecure, isHttpOnly, sameSite) VALUES
        ('^userContextId=1', 'acct_sid', 'personal-token-111', '.example.com', '/', ${futureSec}, 1, 1, 1),
        ('^userContextId=2', 'acct_sid', 'work-token-222', '.example.com', '/', ${futureSec}, 1, 1, 1);
    `)
  } finally {
    cookiesDb.close()
  }

  // Run Zen import via Browser action and capture toast summary
  const zenSummary = await app.evaluate(async (_electron, dir) => {
    const browser = (globalThis as any).arcBrowser
    let captured = ''
    const orig = browser.toast.bind(browser)
    browser.toast = (msg: string) => {
      captured = msg
      orig(msg)
    }
    try {
      await browser.dispatch({ type: 'import', source: 'zen', path: dir })
    } finally {
      browser.toast = orig
    }
    return captured
  }, zenDir)

  expect(zenSummary).toContain('2 spaces')
  expect(zenSummary).toContain('2 bookmarks')
  expect(zenSummary).toContain('2 cookies')

  const s = await state()
  const personalSpace = s.spaces.find((sp) => sp.name === 'Personal Space')
  const workSpace = s.spaces.find((sp) => sp.name === 'Work Space')
  expect(personalSpace).toBeTruthy()
  expect(workSpace).toBeTruthy()
  expect(personalSpace!.profileId).not.toBe(workSpace!.profileId)

  const personalProfile = s.profiles.find((p) => p.id === personalSpace!.profileId)!
  const workProfile = s.profiles.find((p) => p.id === workSpace!.profileId)!
  expect(personalProfile.bookmarks?.[0]).toMatchObject({ kind: 'link', title: 'Docs Bar', url: 'https://docs.example.com/' })
  expect(personalProfile.otherBookmarks?.[0]).toMatchObject({ kind: 'link', title: 'Later Item', url: 'https://later.example.com/' })
  expect(workProfile.bookmarks?.[0]).toMatchObject({ kind: 'link', title: 'Docs Bar', url: 'https://docs.example.com/' })
  expect(workProfile.bookmarks?.[0].id).not.toBe(personalProfile.bookmarks?.[0].id)

  // Verify real Electron session cookie isolation between Personal and Work profiles
  const cookiePair = await app.evaluate(
    async (_electron, ids) => {
      const browser = (globalThis as any).arcBrowser
      const personalCookies = await browser.profiles.get(ids.personal).session.cookies.get({ domain: 'example.com' })
      const workCookies = await browser.profiles.get(ids.work).session.cookies.get({ domain: 'example.com' })
      return {
        personal: personalCookies.map((c: { name: string; value: string }) => `${c.name}=${c.value}`),
        work: workCookies.map((c: { name: string; value: string }) => `${c.name}=${c.value}`)
      }
    },
    { personal: personalSpace!.profileId, work: workSpace!.profileId }
  )

  expect(cookiePair.personal).toEqual(['acct_sid=personal-token-111'])
  expect(cookiePair.work).toEqual(['acct_sid=work-token-222'])

  // 4. Also verify Arc Bookmarks import into profile.bookmarks / profile.otherBookmarks
  const arcDir = join(userData, 'fake-arc-bm')
  mkdirSync(join(arcDir, 'User Data', 'Profile 1'), { recursive: true })
  writeFileSync(join(arcDir, 'StorableSidebar.json'), readFileSync('docs/fixtures/StorableSidebar.sample.json'))
  writeFileSync(
    join(arcDir, 'User Data', 'Profile 1', 'Bookmarks'),
    JSON.stringify({
      roots: {
        bookmark_bar: { children: [{ type: 'url', name: 'Arc Bar Link', url: 'https://arc-bar.example.com/' }] },
        other: { children: [{ type: 'url', name: 'Arc Other Link', url: 'https://arc-other.example.com/' }] }
      }
    })
  )

  const arcSummary = await app.evaluate(async (_electron, dir) => {
    const browser = (globalThis as any).arcBrowser
    let captured = ''
    const orig = browser.toast.bind(browser)
    browser.toast = (msg: string) => {
      captured = msg
      orig(msg)
    }
    try {
      await browser.dispatch({ type: 'import', source: 'arc', path: dir })
    } finally {
      browser.toast = orig
    }
    return captured
  }, arcDir)

  expect(arcSummary).toContain('2 bookmarks')
  const afterArc = await state()
  const arcProfile = afterArc.profiles.find((p) => p.bookmarks?.some((b) => b.kind === 'link' && b.title === 'Arc Bar Link'))
  expect(arcProfile).toBeTruthy()
  expect(arcProfile!.otherBookmarks).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: 'link', title: 'Arc Other Link', url: 'https://arc-other.example.com/' })])
  )
})
