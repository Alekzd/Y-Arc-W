/** Drops only the app-name token: Google sign-in rejects a Chrome UA without Chrome's client hints (docs/electron-notes.md). */
export function browserUserAgent(fallback: string): string {
  return fallback.replace(/\(KHTML, like Gecko\) .*?Chrome\//, '(KHTML, like Gecko) Chrome/')
}

/**
 * Hosts that MUST keep the Electron token and receive NO forged Sec-CH-UA headers.
 * accounts.google.com compares UA against navigator.userAgentData.brands (which only contains Chromium in Electron)
 * and rejects login with /v3/signin/rejected if Electron/ is stripped.
 */
const EXCLUDED_IDENTITY_HOSTS = new Set(['accounts.google.com'])

/** Exact hostnames (e.g. Google Workspace web apps, keeping accounts.google.com untouched). */
const CHROME_IDENTITY_EXACT_HOSTS = [
  // Google Workspace & AI web apps (excludes accounts.google.com)
  'mail.google.com',
  'drive.google.com',
  'docs.google.com',
  'sheets.google.com',
  'slides.google.com',
  'meet.google.com',
  'calendar.google.com',
  'classroom.google.com',
  'chat.google.com',
  'gemini.google.com',
  'aistudio.google.com',
  'colab.research.google.com',
  'console.cloud.google.com',
  'cloud.google.com',
  // Microsoft Teams / Outlook / OneDrive direct hosts
  'teams.microsoft.com',
  'teams.live.com',
  'teams.cloud.microsoft',
  'outlook.office.com',
  'outlook.office365.com',
  'outlook.live.com',
  'outlook.cloud.microsoft',
  'onedrive.live.com'
]

/** Root domains (exact + all subdomains) that require Chrome UA + Sec-CH-UA Client Hints. */
const CHROME_IDENTITY_DOMAINS = [
  // Microsoft 365, Office, SharePoint, Entra/Azure
  'cloud.microsoft',
  'office.com',
  'office365.com',
  'sharepoint.com',
  'microsoft.com',
  'microsoftonline.com',
  'live.com',
  'azure.com',
  // Meta / Social
  'facebook.com',
  'messenger.com',
  'instagram.com',
  'threads.net',
  'whatsapp.com',
  // Media & Audio
  'soundcloud.com',
  'spotify.com',
  'zingmp3.vn',
  // AI, Dev & Productivity Workflow
  'chatgpt.com',
  'openai.com',
  'claude.ai',
  'anthropic.com',
  'perplexity.ai',
  'github.com',
  'figma.com',
  'notion.so',
  'notion.site',
  'discord.com',
  'slack.com',
  'linear.app',
  'canva.com',
  'coursera.org',
  'vercel.com',
  'cloudflare.com',
  // Vietnam Daily Workflow
  'zalo.me',
  'shopee.vn',
  'lazada.vn',
  'tiki.vn',
  'tiktok.com',
  'momo.vn'
]

const CHROME_IDENTITY_EXACT_SET = new Set(CHROME_IDENTITY_EXACT_HOSTS)

export const CHROME_IDENTITY_URLS = [
  ...CHROME_IDENTITY_EXACT_HOSTS.map((host) => `*://${host}/*`),
  ...CHROME_IDENTITY_DOMAINS.flatMap((domain) => [`*://${domain}/*`, `*://*.${domain}/*`])
]

function wantsChromeIdentity(url: string): boolean {
  const host = URL.parse(url)?.hostname.toLowerCase()
  if (!host) return false
  if (EXCLUDED_IDENTITY_HOSTS.has(host)) return false
  if (CHROME_IDENTITY_EXACT_SET.has(host)) return true
  return CHROME_IDENTITY_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

export function userAgentFor(url: string, ua: string): string {
  return wantsChromeIdentity(url) ? ua.replace(/ Electron\/\S+/, '') : ua
}

const GREASE_CHARACTERS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_']
const GREASE_VERSIONS = ['8', '99', '24']
const PLATFORM_NAMES: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }

/** Chromium's brand list for a major version: a made-up "GREASE" brand, first for even versions and last for odd ones (checked against Chrome 156, 157 and 158). */
export function chromeBrands(major: number): string {
  const grease = `"Not${GREASE_CHARACTERS[major % 11]}A${GREASE_CHARACTERS[(major + 1) % 11]}Brand";v="${GREASE_VERSIONS[major % 3]}"`
  const chromium = `"Chromium";v="${major}"`
  return major % 2 === 0 ? `${grease}, ${chromium}` : `${chromium}, ${grease}`
}

/** Electron sends none of Chrome's client hints; the sites that want Chrome's identity get them, as Chrome sends them. */
export function clientHintsFor(url: string, chromeVersion: string, platform: string): Record<string, string> {
  if (!wantsChromeIdentity(url)) return {}
  return { 'sec-ch-ua': chromeBrands(Number.parseInt(chromeVersion, 10)), 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': `"${PLATFORM_NAMES[platform] ?? platform}"` }
}
