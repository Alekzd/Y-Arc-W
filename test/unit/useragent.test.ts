import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHROME_IDENTITY_URLS, browserUserAgent, chromeBrands, clientHintsFor, userAgentFor } from '../../src/main/core/useragent.ts'

const electron = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) YARC/0.1.17 Chrome/156.0.8078.75 Electron/45.2.1 Safari/537.36'
const browser = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.75 Electron/45.2.1 Safari/537.36'
const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.75 Safari/537.36'

test('the browser UA drops the app name but keeps Electron, for consistent identity', () => {
  assert.equal(browserUserAgent(electron), browser)
})

test('Microsoft 365, Outlook, Teams, and Electron-based web apps get Chrome UA without Electron', () => {
  for (const url of [
    'https://teams.microsoft.com/meet/283207184529638?p=abc',
    'https://teams.live.com/meet/9876',
    'https://teams.cloud.microsoft/v2/',
    'https://outlook.office.com/mail/',
    'https://outlook.office365.com/mail/',
    'https://outlook.live.com/mail/0/',
    'https://outlook.cloud.microsoft/mail/',
    'https://www.office.com/',
    'https://tenant.sharepoint.com/sites/work',
    'https://www.figma.com/files',
    'https://www.notion.so/',
    'https://discord.com/channels/@me',
    'https://app.slack.com/client/T1',
    'https://linear.app/'
  ]) {
    assert.equal(userAgentFor(url, browser), chrome, url)
    assert.equal(clientHintsFor(url, '156.0.8078.109', 'win32')['sec-ch-ua-platform'], '"Windows"', url)
  }
})

test('SoundCloud, Google, Cloudflare, social/e-commerce WAFs, eBay, and lookalikes keep consistent native UA with zero forged client hints', () => {
  for (const url of [
    'https://soundcloud.com/discover',
    'https://api-v2.soundcloud.com/tracks',
    'https://accounts.google.com/signin',
    'https://mail.google.com/mail/u/0/',
    'https://login.microsoftonline.com/common/oauth2',
    'https://www.facebook.com/',
    'https://chatgpt.com/',
    'https://claude.ai/new',
    'https://shopee.vn/',
    'https://www.ebay.com/sch/i.html?_nkw=laptop',
    'https://teams.microsoft.com.evil.example/',
    'https://notfigma.com/',
    'not a url'
  ]) {
    assert.equal(userAgentFor(url, browser), browser, url)
    assert.deepEqual(clientHintsFor(url, '156.0.8078.109', 'win32'), {}, url)
  }

  assert.equal(CHROME_IDENTITY_URLS.some((pattern) => pattern.includes('soundcloud.com')), false)
  assert.equal(CHROME_IDENTITY_URLS.some((pattern) => pattern.includes('accounts.google.com')), false)
  assert.equal(CHROME_IDENTITY_URLS.some((pattern) => pattern.includes('ebay.')), false)
})

test('the brand list matches what Chrome 156, 157 and 158 send', () => {
  assert.equal(chromeBrands(156), '"Not:A-Brand";v="8", "Chromium";v="156"')
  assert.equal(chromeBrands(157), '"Chromium";v="157", "Not-A.Brand";v="99"')
  assert.equal(chromeBrands(158), '"Not.A/Brand";v="24", "Chromium";v="158"')
})

test('only configured Electron-app web hosts get client hints', () => {
  assert.deepEqual(clientHintsFor('https://www.figma.com/', '156.0.8078.109', 'darwin'), {
    'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"'
  })
  assert.equal(clientHintsFor('https://teams.microsoft.com/', '156.0.8078.109', 'win32')['sec-ch-ua-platform'], '"Windows"')
  assert.deepEqual(clientHintsFor('https://soundcloud.com/', '156.0.8078.109', 'darwin'), {})
})
