import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHROME_IDENTITY_URLS, browserUserAgent, chromeBrands, clientHintsFor, userAgentFor } from '../../src/main/core/useragent.ts'

const electron = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) YARC/0.1.17 Chrome/156.0.8078.75 Electron/45.2.1 Safari/537.36'
const browser = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.75 Electron/45.2.1 Safari/537.36'
const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.75 Safari/537.36'

test('the browser UA drops the app name but keeps Electron, for Google sign-in', () => {
  assert.equal(browserUserAgent(electron), browser)
})

test('Microsoft 365, Outlook, Teams, and Azure get Chrome UA without Electron', () => {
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
    'https://login.microsoftonline.com/common/oauth2',
    'https://portal.azure.com/'
  ]) {
    assert.equal(userAgentFor(url, browser), chrome, url)
  }
})

test('Google Workspace apps get Chrome UA, while accounts.google.com strictly keeps Electron UA', () => {
  for (const url of [
    'https://mail.google.com/mail/u/0/',
    'https://drive.google.com/drive/my-drive',
    'https://docs.google.com/spreadsheets/d/123',
    'https://meet.google.com/abc-defg-hij',
    'https://classroom.google.com/u/0/h',
    'https://gemini.google.com/app'
  ]) {
    assert.equal(userAgentFor(url, browser), chrome, url)
  }
  assert.equal(userAgentFor('https://accounts.google.com/signin', browser), browser)
  assert.equal(userAgentFor('https://accounts.google.com/v3/signin/identifier', browser), browser)
  assert.deepEqual(clientHintsFor('https://accounts.google.com/signin', '156.0.8078.109', 'win32'), {})
})

test('Meta, SoundCloud, AI/Dev, and Vietnam workflow domains get Chrome UA + Client Hints, lookalikes and eBay do not', () => {
  for (const url of [
    'https://www.facebook.com/',
    'https://www.messenger.com/t/123',
    'https://soundcloud.com/discover',
    'https://chatgpt.com/',
    'https://claude.ai/new',
    'https://github.com/Alekzd/Y-Arc-W',
    'https://www.figma.com/files',
    'https://www.notion.so/',
    'https://discord.com/channels/@me',
    'https://chat.zalo.me/',
    'https://shopee.vn/',
    'https://www.tiktok.com/'
  ]) {
    assert.equal(userAgentFor(url, browser), chrome, url)
    assert.equal(clientHintsFor(url, '156.0.8078.109', 'win32')['sec-ch-ua-platform'], '"Windows"', url)
  }

  for (const url of [
    'https://www.ebay.com/sch/i.html?_nkw=laptop',
    'https://teams.microsoft.com.evil.example/',
    'https://notfacebook.com/',
    'https://notshopee.vn/',
    'not a url'
  ]) {
    assert.equal(userAgentFor(url, browser), browser, url)
    assert.deepEqual(clientHintsFor(url, '156.0.8078.109', 'win32'), {}, url)
  }

  assert.equal(CHROME_IDENTITY_URLS.some((pattern) => pattern.includes('accounts.google.com')), false)
  assert.equal(CHROME_IDENTITY_URLS.some((pattern) => pattern.includes('ebay.')), false)
})

test('the brand list matches what Chrome 156, 157 and 158 send', () => {
  assert.equal(chromeBrands(156), '"Not:A-Brand";v="8", "Chromium";v="156"')
  assert.equal(chromeBrands(157), '"Chromium";v="157", "Not-A.Brand";v="99"')
  assert.equal(chromeBrands(158), '"Not.A/Brand";v="24", "Chromium";v="158"')
})

test('sites that want Chrome identity get its client hints, every other site none', () => {
  assert.deepEqual(clientHintsFor('https://soundcloud.com/', '156.0.8078.109', 'darwin'), {
    'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"'
  })
  assert.equal(clientHintsFor('https://teams.microsoft.com/', '156.0.8078.109', 'win32')['sec-ch-ua-platform'], '"Windows"')
  assert.deepEqual(clientHintsFor('https://accounts.google.com/signin', '156.0.8078.109', 'darwin'), {})
})
