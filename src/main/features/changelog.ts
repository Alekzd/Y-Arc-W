import type { ReleaseNotes } from '../../shared/types'

function parseVersion(text: string): { parts: number[]; preRelease: string } {
  const v = text.trim().replace(/^v/i, '').split('+')[0]
  const dash = v.indexOf('-')
  const core = dash < 0 ? v : v.slice(0, dash)
  const preRelease = dash < 0 ? '' : v.slice(dash + 1)
  return { parts: core.split('.').map((n) => Number.parseInt(n, 10) || 0), preRelease }
}

function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0)
    if (d !== 0) return Math.sign(d)
  }
  if (x.preRelease === y.preRelease) return 0
  if (!x.preRelease) return 1
  if (!y.preRelease) return -1
  return Math.sign(x.preRelease.localeCompare(y.preRelease, 'en', { numeric: true }))
}

/** scripts/changelog.mjs. `changes`: version → the changes for users merged in it; a version may have none. `thanks`: version → the outside contributors whose PRs it has. */
export interface Changelog {
  changes: Record<string, string[]>
  thanks: Record<string, string[]>
}

export const RECENT_VERSIONS = 10

function notes(changelog: Changelog, keep: (version: string) => boolean): ReleaseNotes[] {
  return Object.entries(changelog.changes)
    .filter(([version]) => keep(version))
    .map(([version, changes]) => ({ version, changes, thanks: changelog.thanks[version] ?? [] }))
    .sort((a, b) => compareVersions(b.version, a.version))
}

const hasChanges = (release: ReleaseNotes) => release.changes.length > 0

/** Every version after `since` counts, also ones this changelog doesn't know. Without `since` (older state), only `current`'s changes. */
export function changesSince(changelog: Changelog, since: string | undefined, current: string): ReleaseNotes[] {
  return notes(changelog, (v) => compareVersions(v, current) <= 0 && (since ? compareVersions(v, since) > 0 : compareVersions(v, current) === 0)).filter(hasChanges)
}

export function recentChanges(changelog: Changelog, current: string, count = RECENT_VERSIONS): ReleaseNotes[] {
  return notes(changelog, (v) => compareVersions(v, current) <= 0)
    .filter(hasChanges)
    .slice(0, count)
}

/** Versions without changes for users stay in the list, so the count of updates is honest. */
export function pendingReleases(changelog: Changelog, current: string, target: string): ReleaseNotes[] {
  return notes(changelog, (v) => compareVersions(v, current) > 0 && compareVersions(v, target) <= 0)
}

/** A build that isn't a release has no version of its own to compare with. */
export function newestVersion(changelog: Changelog): string | undefined {
  return notes(changelog, () => true)[0]?.version
}

function listsOfText(json: unknown): Record<string, string[]> {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return {}
  return Object.fromEntries(Object.entries(json).filter(([, list]) => Array.isArray(list) && list.every((item) => typeof item === 'string')))
}

/** The file's versions sit at its top level, next to `thanks`, so apps from before `thanks` skip it. */
export function parseChangelog(json: unknown): Changelog {
  const thanks = json && typeof json === 'object' && 'thanks' in json ? listsOfText(json.thanks) : {}
  return { changes: listsOfText(json), thanks }
}
