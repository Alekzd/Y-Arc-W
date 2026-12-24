/** Drops only the app-name token: sites checking UA/client-hint consistency reject forged Chrome headers without Chrome's navigator.userAgentData (docs/electron-notes.md). */
export function browserUserAgent(fallback: string): string {
  return fallback.replace(/\(KHTML, like Gecko\) .*?Chrome\//, '(KHTML, like Gecko) Chrome/')
}

/**
 * Only hosts whose web app misdetects "Electron/" as their own native desktop client
 * (e.g. Microsoft Teams/M365 redirecting meeting/web routes to desktop-only assets, or
 * Electron-based web apps like Notion/Figma/Slack/Discord/Linear gating browser features).
 * Never add sites protected by strict UA/Client-Hints consistency checks (Google sign-in,
 * SoundCloud/DataDome, Cloudflare, social/e-commerce WAFs), where partial spoofing breaks
 * consistency between first-party and third-party requests.
 */
const EXCLUDED_IDENTITY_HOSTS = new Set(['accounts.google.com'])

const CHROME_IDENTITY_EXACT_HOSTS = [
  'teams.microsoft.com',
  'teams.live.com',
  'teams.cloud.microsoft',
  'outlook.office.com',
  'outlook.office365.com',
  'outlook.live.com',
  'outlook.cloud.microsoft',
  'onedrive.live.com'
]

const CHROME_IDENTITY_DOMAINS = [
  // Microsoft 365 / Office web apps
  'cloud.microsoft',
  'office.com',
  'office365.com',
  'sharepoint.com',
  // Web apps that ship an Electron desktop client and branch on "Electron/" in UA
  'figma.com',
  'notion.so',
  'notion.site',
  'discord.com',
  'slack.com',
  'linear.app'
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

/** Electron sends none of Chrome's client hints; only Electron-app web hosts that branch on UA get them. */
export function clientHintsFor(url: string, chromeVersion: string, platform: string): Record<string, string> {
  if (!wantsChromeIdentity(url)) return {}
  return { 'sec-ch-ua': chromeBrands(Number.parseInt(chromeVersion, 10)), 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': `"${PLATFORM_NAMES[platform] ?? platform}"` }
}
