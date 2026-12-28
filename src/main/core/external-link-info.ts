/** Windows/macOS/Linux handlers abused for RCE, script/shell execution, network mounts (NTLM leak), and browser-internal schemes. */
const BLOCKED = new Set([
  // Windows RCE / script / shell / installer / store
  'ms-msdt',
  'search-ms',
  'search',
  'ms-cxh',
  'ms-cxh-full',
  'ms-officecmd',
  'ms-appinstaller',
  'ms-help',
  'ms-its',
  'its',
  'mk',
  'hcp',
  'res',
  'shell',
  'ie.http',
  'mhtml',
  'vnd.ms.radio',
  'cmd',
  'powershell',
  'pwsh',
  'mshta',
  'wscript',
  'cscript',
  'rundll32',
  'regsvr32',
  'msiexec',
  'certutil',
  'bitsadmin',
  'ms-dos',
  'ms-appx',
  'ms-appx-web',
  'ms-appdata',
  'ms-uap',
  'ms-get-started',
  'ms-unistore-email',
  'reg',
  // macOS & Linux execution / terminal / package / remote
  'applescript',
  'osascript',
  'script',
  'terminal',
  'iterm2',
  'x-man-page',
  'man',
  'dict',
  'help',
  'vnc',
  'rdp',
  'ssh',
  'sftp',
  'apt',
  'snap',
  'flatpak',
  'xdg-open',
  'desktop',
  'exec',
  'sh',
  'bash',
  'ghelp',
  'info',
  // Network filesystems & legacy cleartext
  'file',
  'smb',
  'cifs',
  'nfs',
  'afp',
  'dav',
  'webdav',
  'disk',
  'disks',
  'ftp',
  'ftps',
  'ldap',
  'ldaps',
  'telnet',
  'rlogin',
  'tn3270',
  'gopher',
  'wais',
  'nntp',
  // Browser-internal / script / pseudo-schemes
  'javascript',
  'vbscript',
  'livescript',
  'mocha',
  'data',
  'blob',
  'filesystem',
  'about',
  'view-source',
  'chrome',
  'chrome-extension',
  'devtools',
  'jar',
  'wyciwyg',
  'wysiwyg',
  'resource',
  'moz-extension',
  'edge',
  'yarc'
])

const OFFICE_URI_SCHEMES = new Set([
  'ms-word',
  'ms-excel',
  'ms-powerpoint',
  'ms-visio',
  'ms-project',
  'ms-access',
  'onenote'
])

const EMBEDDED_URL_CHECK_SCHEMES = new Set(['msteams', 'ms-teams', 'zoommtg', 'zoomus', 'slack', 'discord', 'vscode'])
const NEVER_REMEMBER_SCHEMES = new Set(['ms-settings'])

const APPS: Record<string, string> = {
  mailto: 'your email app',
  tel: 'your phone app',
  sms: 'your messages app',
  msteams: 'Microsoft Teams',
  'ms-teams': 'Microsoft Teams',
  'ms-excel': 'Microsoft Excel',
  'ms-word': 'Microsoft Word',
  'ms-powerpoint': 'Microsoft PowerPoint',
  'ms-outlook': 'Microsoft Outlook',
  'ms-visio': 'Microsoft Visio',
  'ms-project': 'Microsoft Project',
  'ms-access': 'Microsoft Access',
  onenote: 'OneNote',
  zoommtg: 'Zoom',
  zoomus: 'Zoom',
  slack: 'Slack',
  spotify: 'Spotify',
  discord: 'Discord',
  vscode: 'Visual Studio Code',
  cursor: 'Cursor',
  steam: 'Steam',
  figma: 'Figma',
  notion: 'Notion',
  webex: 'Webex',
  facetime: 'FaceTime',
  zalo: 'Zalo',
  tg: 'Telegram',
  whatsapp: 'WhatsApp',
  postman: 'Postman',
  'ms-settings': 'Windows Settings'
}

const MAX_EXTERNAL_URL_LENGTH = 4096
const CONTROL_OR_BIDI_RE = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
const DANGEROUS_SHELL_CHARS_RE = /["'`<>]/
const ENCODED_NULL_RE = /%00/i

export function sanitizeExternalDisplay(text: string): string {
  return text.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
}

function isSafeOfficeUri(url: string): boolean {
  const afterScheme = url.slice(url.indexOf(':') + 1)
  if (!afterScheme) return false
  // Standard Office URI commands use pipe-delimited segments such as `ofe|u|https://...` or `ofv|u|https://...`
  const parts = afterScheme.split('|')
  let sawUrlDescriptor = false
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].toLowerCase() === 'u' && i + 1 < parts.length) {
      sawUrlDescriptor = true
      const target = parts[i + 1]
      const parsed = URL.parse(target)
      if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return false
    }
  }
  if (sawUrlDescriptor) return true
  // Direct `ms-word://...` or `onenote:https://...` must still not reference local/UNC/blocked schemes.
  if (/^\\\\/.test(afterScheme) || /^[a-z]:[\\/]/i.test(afterScheme)) return false
  const innerScheme = (/^([a-z][a-z0-9+.-]*):/i.exec(afterScheme)?.[1] ?? '').toLowerCase()
  if (innerScheme && innerScheme !== 'https' && innerScheme !== 'http') return false
  return true
}

function hasBlockedEmbeddedUrl(url: string): boolean {
  const parsed = URL.parse(url)
  if (!parsed) return false
  for (const key of ['url', 'weburl', 'href', 'redirect']) {
    for (const [paramKey, value] of parsed.searchParams.entries()) {
      if (paramKey.toLowerCase() !== key) continue
      const trimmed = value.trim()
      if (!trimmed) continue
      if (trimmed.startsWith('\\\\') || /^[a-z]:[\\/]/i.test(trimmed)) return true
      const innerScheme = (/^([a-z][a-z0-9+.-]*):/i.exec(trimmed)?.[1] ?? '').toLowerCase()
      if (innerScheme && BLOCKED.has(innerScheme)) return true
    }
  }
  return false
}

function isUnsafeExternalUrl(url: string, scheme: string): boolean {
  if (!url || url.length > MAX_EXTERNAL_URL_LENGTH) return true
  if (CONTROL_OR_BIDI_RE.test(url) || ENCODED_NULL_RE.test(url)) return true
  if (DANGEROUS_SHELL_CHARS_RE.test(url)) return true
  if (/\\\\/.test(url)) return true
  if (OFFICE_URI_SCHEMES.has(scheme) && !isSafeOfficeUri(url)) return true
  if (EMBEDDED_URL_CHECK_SCHEMES.has(scheme) && hasBlockedEmbeddedUrl(url)) return true
  return false
}

export interface ExternalLinkInfo {
  scheme: string
  app: string
  origin: string
  site: string
  blocked: boolean
  allowRemember: boolean
  displayUrl: string
}

export function externalLinkInfo(url: string, pageUrl: string): ExternalLinkInfo {
  const scheme = (/^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1] ?? '').toLowerCase()
  const page = URL.parse(pageUrl)
  const web = page && /^https?:$/.test(page.protocol)
  const origin = web ? page.origin : ''
  const site = web ? page.host : ''
  const blocked = !scheme || BLOCKED.has(scheme) || isUnsafeExternalUrl(url, scheme)
  const cleanUrl = sanitizeExternalDisplay(url)
  return {
    scheme,
    app: APPS[scheme] ?? `the ${scheme}: app`,
    origin,
    site,
    blocked,
    allowRemember: Boolean(origin) && !NEVER_REMEMBER_SCHEMES.has(scheme),
    displayUrl: cleanUrl.length > 160 ? `${cleanUrl.slice(0, 160)}…` : cleanUrl
  }
}
