export function worldIdForExtension(extId: string, worldId = ''): number {
  const key = `${extId}:${worldId}`
  let h = 2166136261
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return 2000 + ((h >>> 0) % 7000)
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function matchesGlob(glob: string, url: string): boolean {
  const pattern = '^' + escapeRegex(glob).replace(/\\\*/g, '.*').replace(/\\\?/g, '.') + '$'
  try {
    return new RegExp(pattern).test(url)
  } catch {
    return false
  }
}

export function matchesPattern(pattern: string, rawUrl: string): boolean {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  if (pattern === '<all_urls>') return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  const m = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern)
  if (!m) return false
  const [, scheme, hostPat, pathPat] = m
  if (scheme === '*') {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  } else if (parsed.protocol !== `${scheme}:`) {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  const targetHost = hostPat.toLowerCase()
  if (targetHost !== '*') {
    if (targetHost.startsWith('*.')) {
      const suffix = targetHost.slice(2)
      if (host !== suffix && !host.endsWith(`.${suffix}`)) return false
    } else if (host !== targetHost) {
      return false
    }
  }
  const pathAndQuery = parsed.pathname + parsed.search
  if (pathPat === '/*') return true
  const re = new RegExp('^' + escapeRegex(pathPat).replace(/\\\*/g, '.*') + '$')
  return re.test(pathAndQuery)
}

export function matchesUserScriptUrl(
  script: { matches: string[]; excludeMatches?: string[]; includeGlobs?: string[]; excludeGlobs?: string[] },
  url: string
): boolean {
  if (!script.matches.some((p) => matchesPattern(p, url))) return false
  if (script.excludeMatches?.some((p) => matchesPattern(p, url))) return false
  if (script.includeGlobs?.length && !script.includeGlobs.some((g) => matchesGlob(g, url))) return false
  if (script.excludeGlobs?.some((g) => matchesGlob(g, url))) return false
  return true
}
