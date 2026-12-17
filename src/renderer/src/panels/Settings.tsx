import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import logo from '../../../../build/icon.svg'
import { cleanAmbientSite, matchesAmbientSite } from '../../../shared/bends'
import { formatClearedSummary, normalizeClearOrigin, parseClearSiteInput } from '../../../shared/browsing-data'
import { resolveSpaceChromeTheme } from '../../../shared/chrome-theme'
import { sanitizeChromeMods, type ChromeModId } from '../../../shared/ipc-types'
import { cleanMatch, matchingRoute } from '../../../shared/link-routes'
import { permissionLabel, siteName, type SitePermissionRow } from '../../../shared/permissions'
import { THEMES } from '../../../shared/settings'
import { COMPACT_MODE_POLICIES, normalizeCompactModePolicy } from '../../../shared/sidebar-geometry'
import { hasQueryPlaceholder, SITE_SEARCHES, validateCustomSiteSearch } from '../../../shared/site-search'
import type { Action } from '../../../shared/actions'
import { SIDEBAR_WIDTH, type AppState, type CompactModePolicy, type ExtensionInfo, type Profile, type SearchEngine, type SettingsSection as Section } from '../../../shared/types'
import { hostOf, SEARCH_ENGINES, toUrl } from '../../../shared/url'
import { activeSpace, activeTab, arc, cx, dispatch } from '../api'
import { Icon, type IconName } from '../icons'
import { Group, HoursSelect, patch, Row, Select, ToggleRow, type HoursOption } from './settings-controls'
import { AgentSettings } from './AgentSettings'
import { ShortcutSettings } from './ShortcutSettings'
import { SyncSettings } from './SyncSettings'
import './panels.css'
import './settings.css'

const isComposing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229
const onEnter = (fn: (e: KeyboardEvent<HTMLInputElement>) => void) => (e: KeyboardEvent<HTMLInputElement>) => {
  if (!isComposing(e) && e.key === 'Enter') fn(e)
}

const SECTIONS: { id: Section; label: string; icon?: IconName }[] = [
  { id: 'general', label: 'General', icon: 'settings' },
  { id: 'traffic', label: 'Traffic Control', icon: 'link' },
  { id: 'profiles', label: 'Profiles', icon: 'profile' },
  { id: 'sync', label: 'Sync', icon: 'reload' },
  { id: 'sites', label: 'Site Permissions', icon: 'lock' },
  { id: 'import', label: 'Import & Export', icon: 'download' },
  { id: 'extensions', label: 'Extensions', icon: 'puzzle' },
  { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: 'command' },
  { id: 'agents', label: 'AI Apps', icon: 'sparkle' },
  { id: 'about', label: 'About' }
]

const ARCHIVE_OPTIONS: HoursOption[] = [
  { hours: 0, label: 'Never' },
  { hours: 12, label: 'After 12 hours' },
  { hours: 24, label: 'After 24 hours' },
  { hours: 168, label: 'After 7 days' },
  { hours: 720, label: 'After 30 days' }
]

const LITTLE_CLOSE_OPTIONS: HoursOption[] = [
  { hours: 1, label: 'After 1 hour' },
  { hours: 6, label: 'After 6 hours' },
  { hours: 12, label: 'After 12 hours' },
  { hours: 0, label: 'Never' }
]

export function Settings({
  state,
  section: initial = 'general',
  extensionId,
  close
}: {
  state: AppState
  section?: Section
  extensionId?: string
  close: () => void
}) {
  const [section, setSection] = useState<Section>(initial)
  useEffect(() => {
    setSection(initial)
  }, [initial])
  const current = SECTIONS.find((entry) => entry.id === section) ?? SECTIONS[0]
  const onNavKey = (event: KeyboardEvent) => {
    if (isComposing(event) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const currentIndex = SECTIONS.findIndex((entry) => entry.id === section)
    const next = SECTIONS[(currentIndex + (event.key === 'ArrowDown' ? 1 : SECTIONS.length - 1)) % SECTIONS.length]
    setSection(next.id)
    document.getElementById(`set-tab-${next.id}`)?.focus()
  }
  return (
    <div className="panel sheet settings">
      <nav className="set-nav" role="tablist" aria-orientation="vertical" aria-label="Settings" onKeyDown={onNavKey}>
        <div className="set-nav-title">Settings</div>
        {SECTIONS.map((entry) => (
          <button
            key={entry.id}
            id={`set-tab-${entry.id}`}
            role="tab"
            aria-selected={section === entry.id}
            tabIndex={section === entry.id ? 0 : -1}
            className="set-nav-item"
            onClick={() => setSection(entry.id)}
          >
            <span className="set-nav-icon">{entry.icon ? <Icon name={entry.icon} size={15} stroke={2} /> : <img src={logo} alt="" />}</span>
            {entry.label}
          </button>
        ))}
      </nav>
      <section className="set-main" role="tabpanel" aria-labelledby={`set-tab-${section}`}>
        <header className="set-head">
          <h2>{current.label}</h2>
          <button className="icon-btn" title="Close" onClick={close}>
            <Icon name="x" />
          </button>
        </header>
        <div className="set-body" key={section}>
          {section === 'general' && <General state={state} />}
          {section === 'traffic' && <TrafficControl state={state} />}
          {section === 'profiles' && <Profiles state={state} />}
          {section === 'sync' && <SyncSettings state={state} />}
          {section === 'sites' && <SitePermissions state={state} />}
          {section === 'import' && <Import />}
          {section === 'extensions' && <Extensions state={state} focusExtensionId={extensionId} />}
          {section === 'shortcuts' && <ShortcutSettings shortcuts={state.settings.shortcuts} />}
          {section === 'agents' && <AgentSettings state={state} />}
          {section === 'about' && <About />}
        </div>
      </section>
    </div>
  )
}

function General({ state }: { state: AppState }) {
  const settings = state.settings
  // Local value so the slider stays smooth while main catches up.
  const [width, setWidth] = useState(settings.sidebarWidth)
  useEffect(() => {
    setWidth(settings.sidebarWidth)
  }, [settings.sidebarWidth])
  const space = activeSpace(state)
  const spaceProfile = state.profiles.find((profile) => profile.id === space.profileId)
  const pct = ((width - SIDEBAR_WIDTH.min) / (SIDEBAR_WIDTH.max - SIDEBAR_WIDTH.min)) * 100
  const darkAppearance = settings.theme === 'dark' || (settings.theme === 'system' && document.documentElement.dataset.appearance === 'dark')
  const chromeStyle = settings.chromeStyle ?? 'charcoal'
  const spaceSwatch = useMemo(
    () => resolveSpaceChromeTheme(space, chromeStyle, darkAppearance).gradientCss,
    [space, chromeStyle, darkAppearance]
  )
  const compactActive = !settings.sidebarVisible || state.topToolbarRevealed !== undefined
  const compactDisabled = normalizeCompactModePolicy(settings.compactModePolicy) === 'top' && !settings.topToolbar
  return (
    <>
      <Group title="Browsing">
        <Row title="Search engine" hint="Used for searches typed in the command bar.">
          <Select label="Search engine" value={settings.searchEngine} onChange={(engine) => patch({ searchEngine: engine as SearchEngine })}>
            {(Object.keys(SEARCH_ENGINES) as SearchEngine[]).map((engine) => (
              <option key={engine} value={engine}>
                {SEARCH_ENGINES[engine].name}
              </option>
            ))}
          </Select>
        </Row>
        <ToggleRow
          title="Block ads and trackers"
          hint="Built in, using uBlock Origin / EasyList-compatible lists. Turn it off per site from the shield in the URL bar."
          checked={settings.adblock}
          onChange={(on) => patch({ adblock: on })}
        />
        <Row title="Archive unpinned tabs" hint="Tabs in Today that you haven't used for a while move to the Archive.">
          <HoursSelect label="Archive unpinned tabs" value={settings.archiveAfterHours} options={ARCHIVE_OPTIONS} onChange={(hours) => patch({ archiveAfterHours: hours })} />
        </Row>
      </Group>
      <CustomSiteSearchesGroup state={state} />
      <Group title="Appearance">
        <Row title="Theme">
          <div className="set-seg" role="radiogroup" aria-label="Theme">
            {THEMES.map((theme) => (
              <button key={theme.value} role="radio" aria-checked={settings.theme === theme.value} className={settings.theme === theme.value ? 'on' : ''} onClick={() => patch({ theme: theme.value })}>
                {theme.label}
              </button>
            ))}
          </div>
        </Row>
        <Row
          title="Theme Colors"
          hint={`Customize colors, gradients, and backdrop for ${space.emoji ? `${space.emoji} ` : ''}${space.name}.`}
        >
          <span className="swatch set-theme-swatch" aria-hidden="true" style={{ background: spaceSwatch }} />
          <button
            type="button"
            className="btn"
            data-testid="settings-open-theme-picker"
            onClick={() => dispatch({ type: 'overlay', mode: { kind: 'theme-picker', spaceId: space.id } })}
          >
            Edit Colors
          </button>
        </Row>
        <ToggleRow
          title="Show Start Page cards"
          hint="Show feature tips and quick links on the Start Page."
          checked={!settings.startSurfaceHidden}
          onChange={(on) => patch({ startSurfaceHidden: !on })}
        />
        <ToggleRow
          title="Top toolbar"
          hint="Show navigation controls, the address bar, and extensions across the top of the window."
          checked={!!settings.topToolbar}
          onChange={(on) => patch({ topToolbar: on })}
        />
        <label className={cx('set-row', !compactDisabled && 'click')} style={compactDisabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}>
          <div className="set-row-text">
            <span className="set-row-title">Compact Mode</span>
            <small>Hide the sidebar or top toolbar for more screen space. Hover the window edge to reveal.</small>
          </div>
          <div className="set-control">
            <input
              type="checkbox"
              role="switch"
              aria-label="Compact Mode"
              className="switch"
              checked={compactActive}
              disabled={compactDisabled}
              onChange={() => dispatch({ type: 'toggleSidebar' })}
            />
          </div>
        </label>
        <Row title="Compact Mode hides" hint="Choose which chrome hides when you toggle Compact Mode.">
          <Select
            label="Compact Mode hides"
            value={normalizeCompactModePolicy(settings.compactModePolicy)}
            onChange={(value) => patch({ compactModePolicy: value as CompactModePolicy })}
          >
            {COMPACT_MODE_POLICIES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Row>
        <ToggleRow
          title="Bookmark bar"
          hint="Show a horizontal bookmark bar below the top toolbar."
          checked={!!settings.bookmarkBar}
          onChange={(on) => patch({ bookmarkBar: on })}
        />
        <Row title="Sidebar width">
          <input
            type="range"
            className="set-range"
            aria-label="Sidebar width"
            style={{ '--pct': `${pct}%` } as CSSProperties}
            min={SIDEBAR_WIDTH.min}
            max={SIDEBAR_WIDTH.max}
            step={2}
            value={width}
            onChange={(event) => {
              const sidebarWidth = Number(event.target.value)
              setWidth(sidebarWidth)
              patch({ sidebarWidth })
            }}
          />
          <span className="set-value">{width}px</span>
        </Row>
        <ToggleRow title="Sidebar on the right" hint="Put the sidebar on the other side of the window." checked={settings.sidebarRight} onChange={(on) => patch({ sidebarRight: on })} />
      </Group>
      <ChromeModsGroup state={state} />
      <AmbientWebGroup state={state} />
      <ThemePacksGroup state={state} />
      <Group title="Little Window and Peek">
        <ToggleRow
          title="Open links from other apps in a Little Window"
          hint="When off, they open as a new tab in the current space."
          checked={settings.littleArcForExternalLinks}
          onChange={(on) => patch({ littleArcForExternalLinks: on })}
        />
        <Row title="Close Little Windows" hint="A Little Window you leave in the background closes after this long. Its page goes to the Archive.">
          <HoursSelect label="Close Little Windows" value={settings.littleCloseAfterHours} options={LITTLE_CLOSE_OPTIONS} onChange={(hours) => patch({ littleCloseAfterHours: hours })} />
        </Row>
        <Row title="Little Window profile" hint="Which logins and history Little Windows use.">
          <Select label="Little Window profile" value={settings.littleArcProfileId} onChange={(profileId) => patch({ littleArcProfileId: profileId })}>
            <option value="">Current space's profile{spaceProfile ? ` (now: ${spaceProfile.name})` : ''}</option>
            {state.profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </Select>
        </Row>
        <ToggleRow
          title="Open other sites from pinned tabs in Peek"
          hint="Links from pinned tabs and favorites to another site open in a Peek preview."
          checked={settings.peekPinnedLinks}
          onChange={(on) => patch({ peekPinnedLinks: on })}
        />
        <ToggleRow
          title="Float playing videos when you leave their tab"
          hint="The video keeps playing in a small window in front of your other apps. Move it, resize it, double-click it to go back to the tab."
          checked={settings.floatVideos}
          onChange={(on) => patch({ floatVideos: on })}
        />
      </Group>
    </>
  )
}

const CHROME_MOD_ROWS: readonly { id: ChromeModId; title: string; hint: string }[] = [
  { id: 'compact-sidebar', title: 'Compact Sidebar', hint: 'Tighter row heights, headers, and spacing in the sidebar.' },
  { id: 'superpins-grid', title: 'Compact Pins Grid', hint: 'Denser favorite tile grid with compact live indicators.' },
  { id: 'ghost-tabs', title: 'Ghost Tabs', hint: 'Dim and italicize unloaded tabs while keeping hover buttons crisp.' },
  { id: 'floating-findbar', title: 'Floating Find Bar', hint: 'Pill-shaped floating Find Bar over the page.' }
]

function ChromeModsGroup({ state }: { state: AppState }) {
  const syncedMods = useMemo(() => sanitizeChromeMods(state.settings.enabledChromeMods), [state.settings.enabledChromeMods])
  const syncedKey = syncedMods.join(',')
  const [localMods, setLocalMods] = useState<ChromeModId[]>(syncedMods)
  const localModsRef = useRef<ChromeModId[]>(syncedMods)
  const syncedModsRef = useRef<ChromeModId[]>(syncedMods)
  syncedModsRef.current = syncedMods
  const pendingKeyRef = useRef<string | undefined>(undefined)
  const pendingTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (pendingTimerRef.current !== undefined) window.clearTimeout(pendingTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (pendingKeyRef.current !== undefined) {
      if (syncedKey !== pendingKeyRef.current) return
      pendingKeyRef.current = undefined
      if (pendingTimerRef.current !== undefined) {
        window.clearTimeout(pendingTimerRef.current)
        pendingTimerRef.current = undefined
      }
    }
    localModsRef.current = syncedMods
    setLocalMods(syncedMods)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedKey])

  const toggleMod = (mod: ChromeModId, on: boolean) => {
    const current = localModsRef.current
    const next = on ? [...new Set([...current, mod])] : current.filter((id) => id !== mod)
    localModsRef.current = next
    pendingKeyRef.current = next.join(',')
    if (pendingTimerRef.current !== undefined) window.clearTimeout(pendingTimerRef.current)
    pendingTimerRef.current = window.setTimeout(() => {
      pendingTimerRef.current = undefined
      pendingKeyRef.current = undefined
      localModsRef.current = syncedModsRef.current
      setLocalMods(syncedModsRef.current)
    }, 600)
    setLocalMods(next)
    patch({ enabledChromeMods: next })
  }
  return (
    <Group title="Interface">
      {CHROME_MOD_ROWS.map((mod) => (
        <ToggleRow
          key={mod.id}
          title={mod.title}
          hint={mod.hint}
          checked={localMods.includes(mod.id)}
          onChange={(on) => toggleMod(mod.id, on)}
        />
      ))}
    </Group>
  )
}

function AmbientWebGroup({ state }: { state: AppState }) {
  const ambientSites = state.settings.ambientWebSites ?? []
  const [domain, setDomain] = useState('')
  const [error, setError] = useState<string>()
  const space = activeSpace(state)
  const { url: activeUrl } = activeTab(state, space)
  const currentHost = /^https?:/i.test(activeUrl) ? cleanAmbientSite(hostOf(activeUrl)) : ''
  const currentOn = !!currentHost && matchesAmbientSite(ambientSites, activeUrl)

  const addDomain = () => {
    const cleaned = cleanAmbientSite(domain)
    if (!cleaned) {
      setError('Enter a valid domain such as github.com or *.github.com.')
      return
    }
    patch({ ambientWebSites: [...new Set([...ambientSites, cleaned])] })
    setDomain('')
    setError(undefined)
  }

  const toggleCurrent = () => {
    if (!currentHost) return
    const next = currentOn
      ? ambientSites.filter((site) => !matchesAmbientSite([site], activeUrl))
      : [...new Set([...ambientSites, currentHost])]
    patch({ ambientWebSites: next })
  }

  return (
    <Group title="Ambient Web">
      <Row
        title={currentHost ? `Current site: ${currentHost}` : 'Current site'}
        hint={currentHost ? 'Inject Space-tinted Ambient Web CSS on this site before Bends.' : 'Open an http(s) page to toggle Ambient Web for its site.'}
      >
        <button
          type="button"
          className={cx('btn', currentOn && 'primary')}
          disabled={state.incognito || !currentHost}
          onClick={toggleCurrent}
        >
          {currentOn ? 'Disable for site' : 'Enable for site'}
        </button>
      </Row>
      <div className="set-row set-wrap-row">
        <input
          className="set-input"
          aria-label="Ambient Web domain"
          placeholder="github.com or *.github.com"
          spellCheck={false}
          disabled={state.incognito}
          value={domain}
          onChange={(event) => {
            setDomain(event.target.value)
            setError(undefined)
          }}
          onKeyDown={onEnter(addDomain)}
        />
        <button type="button" className="btn primary" disabled={state.incognito || !domain.trim()} onClick={addDomain}>
          Add
        </button>
        {error ? <small className="set-row-error">{error}</small> : null}
        {ambientSites.length > 0 ? (
          <div className="set-chip-list" role="list" aria-label="Ambient Web sites">
            {ambientSites.map((site) => (
              <button
                type="button"
                key={site}
                role="listitem"
                className="chip set-chip-btn"
                disabled={state.incognito}
                title={`Remove ${site}`}
                onClick={() => patch({ ambientWebSites: ambientSites.filter((entry) => entry !== site) })}
              >
                <span>{site}</span>
                <Icon name="x" size={11} />
              </button>
            ))}
          </div>
        ) : (
          <small className="set-row-sub">No Ambient Web sites configured yet.</small>
        )}
      </div>
    </Group>
  )
}

function ThemePacksGroup({ state }: { state: AppState }) {
  const space = activeSpace(state)
  const packs = state.themePacks ?? []
  const [packJson, setPackJson] = useState('')
  const [packStatus, setPackStatus] = useState<string>()

  const runPack = async (fn: () => Promise<string>) => {
    setPackStatus(undefined)
    setPackStatus(await fn())
  }

  const importPack = () =>
    runPack(async () => {
      const res = await arc.themePacksImport(packJson)
      return res.ok ? `Imported "${res.pack.name}" (${res.pack.id}).` : res.error
    })

  const exportSpace = () =>
    runPack(async () => {
      const exported = await arc.themePacksExport(undefined, space.id)
      if (!exported) return 'Could not export active space.'
      setPackJson(exported)
      try {
        await navigator.clipboard?.writeText(exported)
        return 'Exported active space JSON and copied to clipboard.'
      } catch {
        return 'Exported active space JSON.'
      }
    })

  const applyPack = (id: string) =>
    runPack(async () => {
      const res = await arc.themePacksApply(id, space.id)
      return res.ok ? `Applied "${res.pack.name}" to ${space.name}.` : res.error
    })

  const deletePack = (id: string) =>
    runPack(async () => ((await arc.themePacksDelete(id)) ? `Deleted "${id}".` : `Could not delete "${id}".`))

  return (
    <Group title="Theme Packs">
      <div className="set-row set-wrap-row">
        <textarea
          className="set-input set-pack-textarea"
          rows={4}
          aria-label="Theme Pack JSON"
          placeholder='{"schemaVersion":1,"id":"my-pack","version":"1.0.0","name":"My Pack","theme":{...}}'
          disabled={state.incognito}
          value={packJson}
          onChange={(event) => setPackJson(event.target.value)}
        />
        <div className="set-pack-actions">
          <button type="button" className="btn primary" disabled={state.incognito || !packJson.trim()} onClick={() => void importPack()}>
            Import JSON
          </button>
          <button type="button" className="btn" onClick={() => void exportSpace()}>
            Export Active Space JSON
          </button>
          {packStatus ? <small className="set-row-sub">{packStatus}</small> : null}
        </div>
        {state.incognito ? <small className="set-row-sub">Theme pack import, apply, and delete are disabled in Incognito windows.</small> : null}
      </div>
      {packs.length === 0 ? (
        <div className="set-empty">No theme packs installed yet.</div>
      ) : (
        packs.map((pack) => (
          <Row key={pack.id} title={pack.name} hint={`${pack.id} · v${pack.version}`}>
            <button type="button" className="btn" disabled={state.incognito} onClick={() => void applyPack(pack.id)}>
              Apply
            </button>
            <button type="button" className="btn danger" disabled={state.incognito} onClick={() => void deletePack(pack.id)}>
              Delete
            </button>
          </Row>
        ))
      )}
    </Group>
  )
}

const SITE_SEARCH_FIELDS: readonly {
  key: 'keyword' | 'name' | 'urlTemplate'
  label: string
  placeholder: string
  flex: string
  spellCheck?: boolean
  submitOnEnter?: boolean
}[] = [
  { key: 'keyword', label: 'Shortcut keyword', placeholder: 'gh', flex: '0 0 90px', spellCheck: false },
  { key: 'name', label: 'Shortcut name', placeholder: 'GitHub', flex: '0 0 130px' },
  { key: 'urlTemplate', label: 'Shortcut URL or search template', placeholder: 'https://site.com/ or https://site.com/search?q=%s', flex: '1 1 200px', spellCheck: false, submitOnEnter: true }
]

function CustomSiteSearchesGroup({ state }: { state: AppState }) {
  const custom = state.settings.customSiteSearches ?? []
  const [draft, setDraft] = useState({ keyword: '', name: '', urlTemplate: '' })
  const [error, setError] = useState<string>()
  const existing = new Set([...SITE_SEARCHES.map((s) => s.keyword), ...custom.map((c) => c.keyword.toLowerCase())])

  const add = () => {
    const result = validateCustomSiteSearch(draft, existing)
    if (!result.ok) return setError(result.error)
    patch({ customSiteSearches: [...custom, result.value] })
    setDraft({ keyword: '', name: '', urlTemplate: '' })
    setError(undefined)
  }

  return (
    <Group title="Website & site search shortcuts">
      <p className="set-note" style={{ margin: '12px 16px 4px' }}>
        Include <code>%s</code> where your search query goes to search inside a site (e.g. <code>https://github.com/search?q=%s</code> — type <code>gh</code> + Tab or <code>gh query</code>). Omit <code>%s</code> to open a site directly by keyword (e.g. <code>ig</code> → <code>https://www.instagram.com/</code>).
      </p>
      {custom.length === 0 && <div className="set-empty">No custom shortcuts yet.</div>}
      {custom.map((entry, index) => (
        <Row
          key={entry.keyword}
          title={`${entry.keyword} — ${entry.name}`}
          hint={`${hasQueryPlaceholder(entry.urlTemplate) ? 'Search' : 'Open'} · ${entry.urlTemplate}`}
        >
          <button
            className="icon-btn"
            title={`Remove ${entry.keyword}`}
            onClick={() => patch({ customSiteSearches: custom.filter((_item, i) => i !== index) })}
          >
            <Icon name="x" />
          </button>
        </Row>
      ))}
      <div className="set-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        {SITE_SEARCH_FIELDS.map((field) => (
          <input
            key={field.key}
            className="set-input"
            style={{ flex: field.flex }}
            aria-label={field.label}
            placeholder={field.placeholder}
            spellCheck={field.spellCheck}
            value={draft[field.key]}
            onChange={(event) => {
              setDraft((prev) => ({ ...prev, [field.key]: event.target.value }))
              setError(undefined)
            }}
            onKeyDown={field.submitOnEnter ? onEnter(add) : undefined}
          />
        ))}
        <button className="btn primary" disabled={!draft.keyword.trim() || !draft.name.trim() || !draft.urlTemplate.trim()} onClick={add}>
          Add
        </button>
        {error ? (
          <small style={{ flexBasis: '100%', color: 'var(--danger)' }}>{error}</small>
        ) : null}
      </div>
    </Group>
  )
}

function TrafficControl({ state }: { state: AppState }) {
  const routes = state.settings.linkRoutes
  const [match, setMatch] = useState('')
  const [spaceId, setSpaceId] = useState(activeSpace(state).id)
  const resolvedSpaceId = state.spaces.some((space) => space.id === spaceId) ? spaceId : activeSpace(state).id
  useEffect(() => {
    if (!state.spaces.some((space) => space.id === spaceId)) setSpaceId(activeSpace(state).id)
  }, [state, spaceId])
  const [testUrl, setTestUrl] = useState('')
  const site = cleanMatch(match)
  const add = () => {
    if (!site) return
    patch({ linkRoutes: [...routes.filter((route) => route.match !== site), { match: site, spaceId: resolvedSpaceId }] })
    setMatch('')
  }
  const spaceSelect = (label: string, value: string, onChange: (id: string) => void) => (
    <Select label={label} value={value} onChange={onChange}>
      {state.spaces.map((space) => (
        <option key={space.id} value={space.id}>
          {space.emoji ? `${space.emoji} ` : ''}
          {space.name}
        </option>
      ))}
    </Select>
  )
  const trimmedTest = testUrl.trim()
  const candidateUrl = trimmedTest ? (toUrl(trimmedTest) ?? trimmedTest) : ''
  const parsedTest = candidateUrl ? URL.parse(candidateUrl) : undefined
  const isHttpTest = parsedTest?.protocol === 'http:' || parsedTest?.protocol === 'https:'
  const matched = isHttpTest ? matchingRoute(routes, state.spaces, candidateUrl) : undefined
  const matchedProfile = matched ? state.profiles.find((p) => p.id === matched.space.profileId) : undefined

  return (
    <>
      <p className="set-note">
        Links you open from other apps go to the space of the first rule they match. A site also covers its subdomains; a site with a path (
        <code>github.com/team</code>) only the pages under it. Other links {state.settings.littleArcForExternalLinks ? 'open in a Little Window' : 'open in the current space'}.
      </p>
      <Group>
        <ToggleRow
          title="Apply link routes to Peek links"
          hint="Use Traffic Control rules when opening or promoting Peek previews, switching Space and Profile if matched."
          checked={!!state.settings.routePeekLinks}
          onChange={(on) => patch({ routePeekLinks: on })}
        />
      </Group>
      <Group>
        {routes.length === 0 && <div className="set-empty">No rules yet.</div>}
        {routes.map((route, index) => (
          <Row key={route.match} title={route.match}>
            {spaceSelect(`Space for ${route.match}`, route.spaceId, (id) => patch({ linkRoutes: routes.map((other, otherIndex) => (otherIndex === index ? { ...other, spaceId: id } : other)) }))}
            <button className="icon-btn" title={`Remove the rule for ${route.match}`} onClick={() => patch({ linkRoutes: routes.filter((_route, otherIndex) => otherIndex !== index) })}>
              <Icon name="x" />
            </button>
          </Row>
        ))}
      </Group>
      <Group title="New rule">
        <div className="set-row set-new-rule">
          <input
            className="set-input"
            aria-label="Site or address"
            placeholder="figma.com"
            spellCheck={false}
            value={match}
            onChange={(event) => setMatch(event.target.value)}
            onKeyDown={onEnter(add)}
          />
          <div className="set-control">
            {spaceSelect('Space for the new rule', resolvedSpaceId, setSpaceId)}
            <button className="btn primary" disabled={!site} onClick={add}>
              Add
            </button>
          </div>
        </div>
      </Group>
      <Group title="Test URL">
        <div className="set-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input
            className="set-input"
            aria-label="Test URL"
            placeholder="https://github.com/team/repo"
            spellCheck={false}
            value={testUrl}
            onChange={(event) => setTestUrl(event.target.value)}
          />
          <small style={{ flexBasis: '100%', color: 'var(--text-2)' }}>
            {!trimmedTest
              ? 'Enter an http(s) URL to check which Space and Profile it matches.'
              : !isHttpTest
                ? 'Only http:// and https:// URLs are routed.'
                : matched
                  ? `Matches "${matched.route.match}" -> ${matched.space.emoji ? `${matched.space.emoji} ` : ''}${matched.space.name} (${matchedProfile?.name ?? 'Default'})`
                  : `No rule matched — falls back to ${state.settings.littleArcForExternalLinks ? 'Little Window' : 'current space'}.`}
          </small>
        </div>
      </Group>
    </>
  )
}

function Profiles({ state }: { state: AppState }) {
  return (
    <>
      <p className="set-note">
        A profile keeps its own logins, cookies, history, favorites and extensions. Each space uses one profile; several spaces can share one. Change a
        space's profile from its Edit sheet.
      </p>
      <Group>
        {state.profiles.map((profile) => (
          <ProfileRow key={profile.id} profile={profile} state={state} />
        ))}
      </Group>
      <ClearBrowsingDataGroup state={state} />
    </>
  )
}

function ClearBrowsingDataGroup({ state }: { state: AppState }) {
  const space = activeSpace(state)
  const currentTab = activeTab(state, space)
  const activeOrigin = useMemo(() => {
    const normalized = normalizeClearOrigin(currentTab.url)
    return typeof normalized === 'string' ? normalized : undefined
  }, [currentTab.url])
  const [profileId, setProfileId] = useState(space.profileId)
  const [scope, setScope] = useState<'profile' | 'origin' | 'custom'>('profile')
  const [customSite, setCustomSite] = useState('')
  const [cache, setCache] = useState(true)
  const [cookies, setCookies] = useState(true)
  const [siteData, setSiteData] = useState(false)
  const [history, setHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string }>()

  const resolvedProfileId = state.profiles.some((p) => p.id === profileId) ? profileId : space.profileId
  const canScopeToActiveOrigin = !!activeOrigin && resolvedProfileId === space.profileId
  const effectiveScope: 'profile' | 'origin' | 'custom' = scope === 'origin' && !canScopeToActiveOrigin ? 'profile' : scope
  const parsedCustomOrigin = effectiveScope === 'custom' ? parseClearSiteInput(customSite) : undefined
  const resolvedOrigin =
    effectiveScope === 'origin'
      ? activeOrigin
      : effectiveScope === 'custom' && typeof parsedCustomOrigin === 'string'
        ? parsedCustomOrigin
        : undefined
  const isSiteScoped = effectiveScope !== 'profile'
  const effectiveHistory = !isSiteScoped && history
  const selectedProfile = state.profiles.find((p) => p.id === resolvedProfileId)
  const targetLabel = resolvedOrigin ? (URL.parse(resolvedOrigin)?.host ?? resolvedOrigin) : (selectedProfile?.name ?? 'this profile')
  const customSiteInvalid = effectiveScope === 'custom' && parsedCustomOrigin === null
  const canRun = !busy && (cache || cookies || siteData || effectiveHistory) && (!isSiteScoped || !!resolvedOrigin)
  const destructive = cookies || siteData || effectiveHistory

  const runClear = async () => {
    if (!canRun) return
    if (destructive) {
      const parts = [cache && 'cache', cookies && 'cookies', siteData && 'site storage', effectiveHistory && 'browsing history'].filter(Boolean).join(', ')
      if (!window.confirm(`Clear ${parts} for ${targetLabel}? This cannot be undone.`)) return
    }
    setBusy(true)
    setStatus(undefined)
    try {
      const res = await arc.clearBrowsingData({
        profileId: resolvedProfileId,
        cache,
        cookies,
        siteData,
        history: effectiveHistory,
        ...(resolvedOrigin ? { origin: resolvedOrigin } : undefined)
      })
      setStatus(
        res.ok
          ? { kind: 'ok', text: formatClearedSummary(res.cleared, targetLabel) }
          : { kind: 'error', text: res.error ?? 'Could not clear browsing data.' }
      )
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : 'Could not clear browsing data.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Group title="Clear Browsing Data">
      {state.profiles.length > 1 ? (
        <Row title="Profile" hint="Only data inside this profile's isolated session is affected.">
          <Select
            label="Profile to clear"
            value={resolvedProfileId}
            onChange={(next) => {
              setProfileId(next)
              if (next !== space.profileId && scope === 'origin') setScope('profile')
              setStatus(undefined)
            }}
          >
            {state.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Row>
      ) : null}
      <Row
        title="Scope"
        hint={
          effectiveScope === 'custom'
            ? 'Clear cache, cookies, or site storage for one specific website.'
            : effectiveScope === 'origin'
              ? `Only data for ${targetLabel} will be cleared.`
              : 'Choose Entire profile or target a single website.'
        }
      >
        <Select
          label="Clear scope"
          value={effectiveScope}
          onChange={(next) => {
            const nextScope = next === 'origin' || next === 'custom' ? next : 'profile'
            setScope(nextScope)
            if (nextScope === 'custom' && !customSite.trim() && activeOrigin) {
              setCustomSite(activeOrigin.startsWith('http://') ? activeOrigin : (URL.parse(activeOrigin)?.host ?? activeOrigin))
            }
            setStatus(undefined)
          }}
        >
          <option value="profile">Entire profile ({selectedProfile?.name ?? 'Default'})</option>
          {canScopeToActiveOrigin && activeOrigin ? (
            <option value="origin">Current site ({URL.parse(activeOrigin)?.host ?? activeOrigin})</option>
          ) : null}
          <option value="custom">Specific site…</option>
        </Select>
      </Row>
      {effectiveScope === 'custom' ? (
        <Row
          title="Website"
          hint={
            customSiteInvalid
              ? 'Enter a valid http(s) website or domain (no file:// or chrome-extension://).'
              : resolvedOrigin
                ? `Target origin: ${resolvedOrigin}`
                : 'Enter a domain (e.g. github.com) or full http(s) URL.'
          }
        >
          <input
            type="text"
            className="set-input"
            aria-label="Specific website to clear"
            placeholder="github.com or https://example.com"
            value={customSite}
            onChange={(event) => {
              setCustomSite(event.target.value)
              setStatus(undefined)
            }}
          />
        </Row>
      ) : null}
      {[
        { title: 'Cache', hint: 'Cached images, scripts, and HTTP responses.', checked: cache, set: setCache },
        { title: 'Cookies', hint: 'Signs you out of sites in the selected scope, including persisted session cookies.', checked: cookies, set: setCookies },
        { title: 'Site storage', hint: 'LocalStorage, IndexedDB, and service workers. Installed extension data is preserved.', checked: siteData, set: setSiteData },
        {
          title: 'Browsing history',
          hint: isSiteScoped ? 'Switch scope to Entire profile to clear browsing history.' : 'Clears saved visits for this profile.',
          checked: effectiveHistory,
          disabled: isSiteScoped,
          set: setHistory
        }
      ].map((item) => (
        <ToggleRow
          key={item.title}
          title={item.title}
          hint={item.hint}
          checked={item.checked}
          disabled={item.disabled}
          onChange={(v) => {
            item.set(v)
            setStatus(undefined)
          }}
        />
      ))}
      <Row
        title="Action"
        hint={
          status
            ? status.text
            : isSiteScoped && !resolvedOrigin
              ? 'Enter a valid website above to enable clearing.'
              : `Target: ${targetLabel}. No keyboard shortcut is bound.`
        }
      >
        <button
          type="button"
          className={cx('btn', destructive ? 'danger' : 'primary')}
          disabled={!canRun}
          onClick={() => void runClear()}
        >
          {busy ? 'Clearing…' : 'Clear Data'}
        </button>
      </Row>
    </Group>
  )
}

const PROFILE_ARCHIVE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'Inherit global' },
  { value: '0', label: 'Never' },
  { value: '12', label: '12h' },
  { value: '24', label: '24h' },
  { value: '168', label: '7d' },
  { value: '720', label: '30d' }
]

function ProfileRow({ profile, state }: { profile: Profile; state: AppState }) {
  const [draft, setDraft] = useState(profile.name)
  useEffect(() => {
    setDraft(profile.name)
  }, [profile.name])
  const spaces = state.spaces.filter((space) => space.profileId === profile.id)
  const archiveValue = profile.archiveAfterHours === undefined ? '' : String(profile.archiveAfterHours)
  const commit = () => {
    const name = draft.trim()
    if (!name) return setDraft(profile.name)
    if (name !== profile.name) dispatch({ type: 'renameProfile', id: profile.id, name })
  }
  return (
    <div className="set-row set-profile">
      <span className="set-avatar" style={spaces[0] ? ({ '--avatar': spaces[0].color } as CSSProperties) : undefined}>
        {(draft.trim() || profile.name).charAt(0).toUpperCase()}
      </span>
      <input
        className="set-name"
        aria-label="Profile name"
        title="Rename"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={onEnter((event) => event.currentTarget.blur())}
      />
      <div className="used-by">
        {spaces.length === 0 && <span className="muted">Not used by any space</span>}
        {spaces.map((space) => (
          <span key={space.id} className="chip">
            {space.emoji ? <span>{space.emoji}</span> : <span className="swatch" style={{ background: space.color, width: 8, height: 8 }} />}
            {space.name}
          </span>
        ))}
      </div>
      <div className="set-profile-archive">
        <span className="set-profile-archive-label">Auto-archive</span>
        <Select
          label={`Auto-archive for ${profile.name}`}
          value={archiveValue}
          onChange={(raw) => dispatch({ type: 'setProfileArchive', id: profile.id, hours: raw === '' ? null : Number(raw) })}
        >
          {archiveValue !== '' && !PROFILE_ARCHIVE_OPTIONS.some((opt) => opt.value === archiveValue) ? (
            <option value={archiveValue}>{archiveValue}h</option>
          ) : null}
          {PROFILE_ARCHIVE_OPTIONS.map((opt) => (
            <option key={opt.value || 'inherit'} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </Select>
      </div>
    </div>
  )
}

function SitePermissions({ state }: { state: AppState }) {
  const groups = state.profiles.map((profile) => ({ profile, rows: state.sitePermissions?.[profile.id] ?? [] }))
  const any = groups.some((group) => group.rows.length)
  return (
    <>
      <p className="set-note">
        What you told sites that asked for notifications, your camera, microphone or location. Each profile keeps its own answers. After three Not
        Nows a site isn't asked again for a week. Forget an answer to be asked again.
      </p>
      {!any && (
        <Group>
          <div className="set-empty">No site has asked yet.</div>
        </Group>
      )}
      {groups.map(({ profile, rows }) =>
        rows.length ? (
          <Group key={profile.id} title={state.profiles.length > 1 ? profile.name : undefined}>
            {rows.map((row) => (
              <SitePermissionLine key={`${row.origin}|${row.key}`} profileId={profile.id} row={row} />
            ))}
          </Group>
        ) : null
      )}
    </>
  )
}

function SitePermissionLine({ profileId, row }: { profileId: string; row: SitePermissionRow }) {
  const send = (setting: 'allow' | 'block' | 'reset') => dispatch({ type: 'sitePermission', profileId, origin: row.origin, key: row.key, setting })
  const until = row.until ? new Date(row.until).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''
  const label = `${permissionLabel(row.key)} for ${siteName(row.origin)}`
  return (
    <Row title={siteName(row.origin)} hint={row.setting === 'quiet' ? `${permissionLabel(row.key)} · not asking until ${until}` : permissionLabel(row.key)}>
      <Select label={label} value={row.setting} onChange={(setting) => send(setting as 'allow' | 'block')}>
        {row.setting === 'quiet' && <option value="quiet">Blocked for now</option>}
        <option value="allow">Allow</option>
        <option value="block">Block</option>
      </Select>
      <button className="btn" title="Forget this answer: the site asks again next time" onClick={() => send('reset')}>
        Forget
      </button>
    </Row>
  )
}

const IMPORT_ROWS: { title: string; hint: string; label: string; primary?: boolean; action: Action }[] = [
  { title: 'Arc', hint: 'Spaces, pinned tabs, folders, favorites, bookmarks and history.', label: 'Import from Arc…', primary: true, action: { type: 'import', source: 'arc' } },
  { title: 'Boosts from Arc', hint: 'Each Boost becomes a Bend: its zaps, styles, font, text size and colours. Read from the copy Arc keeps on this Mac.', label: 'Import Arc Boosts…', action: { type: 'bend', op: 'scanBoosts' } },
  { title: 'Zen', hint: 'Spaces, pinned tabs, folders, essentials, bookmarks, container cookies and history.', label: 'Import from Zen…', action: { type: 'import', source: 'zen' } },
  { title: 'Chromium browsers', hint: 'History and bookmarks from Chrome, Edge or Brave.', label: 'Import from Chrome / Edge / Brave…', action: { type: 'import', source: 'chrome' } },
  { title: 'Bookmarks file', hint: 'Exported from any browser, such as Safari or Firefox. A file YARC exported brings back its spaces.', label: 'Import Bookmarks File…', action: { type: 'import', source: 'bookmarks' } }
]

const EXPORT_ROWS: { title: string; hint: string; label: string; action: Action }[] = [
  { title: 'Export', hint: "Every space's pinned tabs and folders, and your favorites, as a bookmarks file any browser can import.", label: 'Export as Bookmarks…', action: { type: 'exportBookmarks' } },
  { title: 'Everything', hint: 'Bookmarks, history, your extensions and Bends in one folder, with a note on where each goes in another browser.', label: 'Export Everything…', action: { type: 'exportEverything' } }
]

function Import() {
  const renderRows = (rows: typeof IMPORT_ROWS) =>
    rows.map((row) => (
      <Row key={row.title} title={row.title} hint={row.hint}>
        <button className={cx('btn', row.primary && 'primary')} onClick={() => dispatch(row.action)}>
          {row.label}
        </button>
      </Row>
    ))
  return (
    <>
      <p className="set-note">
        Arc shuts down on 22 Dec 2026. Bring your spaces, pinned tabs, favorites and history over now. You can also pick an Arc folder copied from a Mac
        (<code>~/Library/Application Support/Arc</code>).
      </p>
      <Group>{renderRows(IMPORT_ROWS)}</Group>
      <Group>{renderRows(EXPORT_ROWS)}</Group>
    </>
  )
}

const nameAndId = (extension: ExtensionInfo) => `${extension.name}\n${extension.id}`

function Extensions({ state, focusExtensionId }: { state: AppState; focusExtensionId?: string }) {
  const space = activeSpace(state)
  const profile = state.profiles.find((profile) => profile.id === space.profileId)
  const list = state.extensions[space.profileId] ?? []
  const pins = profile?.pinnedExtensions ?? []
  const remove = (extension: ExtensionInfo) => {
    const asked = `Remove “${extension.name}”? It is removed from the profile “${profile?.name ?? 'this profile'}”, along with its data.`
    if (window.confirm(asked)) dispatch({ type: 'removeExtension', profileId: space.profileId, id: extension.id })
  }
  return (
    <>
      <Group>
        <Row title="Chrome Web Store" hint="Install Chrome extensions into this profile.">
          <button className="btn primary" onClick={() => dispatch({ type: 'extensionsStore' })}>
            Get extensions
          </button>
        </Row>
      </Group>
      <p className="set-note">
        Extensions are installed per profile, so they only show up in spaces that use the same profile. Showing{' '}
        <strong>{profile?.name ?? 'this profile'}</strong> (used by {space.emoji ? `${space.emoji} ` : ''}
        {space.name}).
      </p>
      <Group title="Installed">
        {list.length === 0 && <div className="set-empty">No extensions installed in this profile yet.</div>}
        {list.map((extension) => {
          const pinned = pins.includes(extension.id)
          const highlighted = !!focusExtensionId && focusExtensionId === extension.id
          return (
            <div key={extension.id} className={cx('set-row set-ext', highlighted && 'highlighted')}>
              {extension.icon ? <img className="set-ext-icon" src={extension.icon} alt="" /> : <span className="set-ext-icon"><Icon name="puzzle" /></span>}
              <span className="set-row-title" title={nameAndId(extension)}>{extension.name}</span>
              <span className="set-ext-id" title={nameAndId(extension)}>{extension.id}</span>
              {extension.requestsUserScripts && (
                <button
                  type="button"
                  data-testid="ext-user-scripts-toggle"
                  className={cx('btn', extension.userScriptsAllowed && 'primary')}
                  aria-pressed={!!extension.userScriptsAllowed}
                  title="Allow this extension to register and run User Scripts"
                  onClick={() =>
                    dispatch({
                      type: 'extensionUserScripts',
                      profileId: space.profileId,
                      extensionId: extension.id,
                      allowed: !extension.userScriptsAllowed
                    })
                  }
                >
                  {extension.userScriptsAllowed ? 'User Scripts: On' : 'User Scripts: Off'}
                </button>
              )}
              {extension.optionsUrl && (
                <button className="btn" onClick={() => dispatch({ type: 'extensionOptions', profileId: space.profileId, id: extension.id })}>
                  Options
                </button>
              )}
              <button
                type="button"
                className={cx('btn', pinned && 'primary')}
                aria-pressed={pinned}
                onClick={() => dispatch({ type: 'extensionPin', profileId: space.profileId, extensionId: extension.id, pinned: !pinned })}
              >
                {pinned ? 'Unpin' : 'Pin'}
              </button>
              <button className="btn" onClick={() => remove(extension)}>
                Remove
              </button>
            </div>
          )
        })}
      </Group>
    </>
  )
}

function About() {
  return (
    <div className="set-about">
      <img className="logo" src={logo} alt="" />
      <h2>YARC</h2>
      <p>Yarrr! An open-source browser for people who liked Arc. Not affiliated with The Browser Company.</p>
    </div>
  )
}
