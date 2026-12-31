import assert from 'node:assert/strict'
import { test } from 'node:test'
import { externalLinkInfo, sanitizeExternalDisplay } from '../../src/main/core/external-link-info.ts'

test('names the app and the site asking', () => {
  const info = externalLinkInfo('msteams:/l/meetup-join/19%3ameeting', 'https://teams.microsoft.com/l/meetup-join/x')
  assert.equal(info.scheme, 'msteams')
  assert.equal(info.app, 'Microsoft Teams')
  assert.equal(info.site, 'teams.microsoft.com')
  assert.equal(info.origin, 'https://teams.microsoft.com')
  assert.equal(info.blocked, false)
  assert.equal(info.allowRemember, true)
})

test('Office 365, Teams, Zoom, Zalo, and Telegram protocols are recognized and allowed with safe URLs', () => {
  const cases: Array<[string, string]> = [
    ['ms-teams:/l/meetup-join/123', 'Microsoft Teams'],
    ['ms-excel:ofe|u|https://contoso.sharepoint.com/sites/hr/sheet.xlsx', 'Microsoft Excel'],
    ['ms-word:ofe|u|https://contoso.sharepoint.com/sites/hr/doc.docx', 'Microsoft Word'],
    ['ms-powerpoint:ofv|u|https://contoso.sharepoint.com/sites/hr/deck.pptx', 'Microsoft PowerPoint'],
    ['ms-outlook://compose?to=a@b.com', 'Microsoft Outlook'],
    ['zalo://conversation?phone=0900000000', 'Zalo'],
    ['tg://resolve?domain=example', 'Telegram']
  ]
  for (const [url, expectedApp] of cases) {
    const info = externalLinkInfo(url, 'https://outlook.office.com/mail/')
    assert.equal(info.blocked, false, url)
    assert.equal(info.app, expectedApp, url)
  }
})

test('unknown schemes are named by their scheme', () => {
  assert.equal(externalLinkInfo('obsidian://open?vault=x', 'https://example.com/').app, 'the obsidian: app')
})

test('Windows, macOS, and Linux handlers abused for RCE or remote execution are refused', () => {
  for (const url of [
    'ms-msdt:/id PCWDiagnostic',
    'search-ms:query=x&crumb=location:\\\\evil\\share',
    'SEARCH:query=x',
    'cmd:/c calc',
    'powershell:-enc AAA',
    'mshta:http://evil.example/a.hta',
    'wscript:evil.vbs',
    'rundll32:shell32.dll',
    'applescript://com.apple.scripteditor',
    'terminal://run',
    'ssh://user@host',
    'rdp://host',
    'ms-appx://pkg/a',
    'wyciwyg://0/http://example.com/'
  ]) {
    assert.equal(externalLinkInfo(url, 'https://evil.example/').blocked, true, url)
  }
})

test('Chrome\'s refused schemes, network shares and YARC\'s own scheme are refused', () => {
  for (const url of [
    'shell:startup',
    'vbscript:msgbox(1)',
    'hcp://system/x',
    'smb://evil.example/share',
    'afp://evil.example/x',
    'dav://evil.example/share',
    'ftp://evil.example/file',
    'yarc://ui/index.html'
  ]) {
    assert.equal(externalLinkInfo(url, 'https://evil.example/').blocked, true, url)
  }
})

test('Office URI payloads pointing to file:, smb:, or UNC shares are refused', () => {
  for (const url of [
    'ms-excel:ofe|u|file:///C:/Windows/System32/cmd.exe',
    'ms-word:ofe|u|smb://evil.example/share/doc.docx',
    'ms-powerpoint:ofv|u|\\\\evil.example\\share\\deck.pptx',
    'ms-word:ofe|u|javascript:alert(1)'
  ]) {
    assert.equal(externalLinkInfo(url, 'https://evil.example/').blocked, true, url)
  }
})

test('control chars, bidi overrides, shell quotes, null bytes, embedded blocked URLs, and oversized URLs are refused', () => {
  for (const url of [
    'vscode://file/c:/a" --gpu-launcher=calc',
    'slack://open`whoami`',
    'msteams:/l/chat\r\nInjected',
    'msteams:/l/chat?url=file:///C:/Windows/win.ini',
    'msteams:/l/chat?x=%00',
    `msteams:/l/chat?x=\u202eevil`,
    `msteams:/l/chat?pad=${'a'.repeat(4200)}`
  ]) {
    assert.equal(externalLinkInfo(url, 'https://teams.microsoft.com/').blocked, true, url)
  }
  assert.equal(sanitizeExternalDisplay('abc\u202edef\r\nghi'), 'abcdefghi')
})

test('the sheet receives the entire sanitized destination up to the external URL limit', () => {
  const prefix = 'msteams:/l/chat?pad='
  const url = prefix + 'a'.repeat(4096 - prefix.length)
  const info = externalLinkInfo(url, 'https://example.com/')
  assert.equal(info.blocked, false)
  assert.equal(info.displayUrl, url)
  assert.equal(externalLinkInfo(url + 'a', '').blocked, true)
  const unsafe = externalLinkInfo(prefix + 'a'.repeat(200) + '\u202eend\n', '')
  assert.equal(unsafe.blocked, true)
  assert.equal(unsafe.displayUrl, prefix + 'a'.repeat(200) + 'end')
})

test('ms-settings never permits always-allow remembering', () => {
  const info = externalLinkInfo('ms-settings:defaultapps', 'https://example.com/')
  assert.equal(info.blocked, false)
  assert.equal(info.allowRemember, false)
})

test('pages without a web origin (file:, about:) show no site and are never always-allowed', () => {
  const info = externalLinkInfo('mailto:a@b.c', 'file:///C:/page.html')
  assert.equal(info.site, '')
  assert.equal(info.origin, '')
  assert.equal(info.blocked, false)
  assert.equal(info.allowRemember, false)
})

test('malformed links are refused', () => {
  assert.equal(externalLinkInfo('not a url', 'https://example.com/').blocked, true)
})
