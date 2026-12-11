import { app, Menu, nativeTheme, type WebContents } from 'electron'
import { join } from 'node:path'
import { FILE_KINDS } from '../../shared/bend-formats'
import type { BendEditorTab, BendOp, ScriptState } from '../../shared/bend-views'
import { ambientPackCss, appliesTo, bendParts, cleanSite, EVERY_SITE, hostChain, inOrder, LARGEST_CODE, matchesAmbientSite, matchesSite, mergedLook, newBend, NOTHING_YET, pageCss, siteHost, validBend, ZAP_MODES, type Bend, type SpaceColors } from '../../shared/bends'
import { resolveSpaceChromeTheme } from '../../shared/chrome-theme'
import { findItem } from '../../shared/tree'
import type { OverlayMode } from '../../shared/types'
import type { Browser } from '../browser'
import { BendStore, scriptApproval, type LocalBends } from '../core/bend-store'
import { bendable, refreshBends, releaseWorld, serveBends, type BendAsk, type BendHost, type ConsoleLine, type PageBends, type ScriptReport } from '../core/page-bends'
import { newId } from '../core/store'
import { syncedBends, type SidebarMap } from '../sync/sidebar-map'
import { BoostImport } from './bend-boosts'
import { BendFiles } from './bend-files'
import { BendScreens } from './bend-screens'

const MAX_FAILURES = 3
const SAVE_DELAY_MS = 400
const REMEMBERED_HOSTS = 2000
const CONSOLE_LINES = 50
const READS: readonly BendOp['op'][] = ['popover', 'original', 'reloadWithout']
const INCOGNITO_IS_DARK = true
export const BEND_SCREENS: OverlayMode['kind'][] = ['library', 'bends', 'bend-editor', 'bend-import', 'bend-review']

interface PageContext {
  spaceId?: string
  dark: boolean
  incognito: boolean
  colors?: SpaceColors
}

const pageHost = (url: string): string => URL.parse(url)?.host.toLowerCase().replace(/^www\./, '') ?? ''

export class Bends implements BendHost {
  readonly store: BendStore
  readonly files = new BendFiles(this)
  readonly boosts = new BoostImport(this)
  readonly screens = new BendScreens(this)
  local: LocalBends
  private readonly library = new Map<string, Bend>()
  private byRuleHost = new Map<string, Bend[]>()
  private byPageHost = new Map<string, Bend[]>()
  private readonly pages = new Set<WebContents>()
  private readonly shown = new WeakMap<WebContents, string[]>()
  private readonly unsaved = new Map<string, NodeJS.Timeout>()
  private readonly original = new WeakSet<WebContents>()
  private readonly unbent = new WeakMap<WebContents, 'next' | 'this'>()
  private readonly fresh = new Set<string>()
  private readonly consoles = new Map<string, ConsoleLine[]>()
  private readonly lastRuns = new Map<string, { ok: boolean; ms: number; error?: string }>()
  private readonly approvals = new WeakMap<Bend, string>()
  private readonly onThemeUpdated = (): void => this.refresh()

  constructor(readonly browser: Browser) {
    this.store = new BendStore(join(app.getPath('userData'), 'Bends'))
    for (const bend of this.store.load()) this.library.set(bend.id, bend)
    this.local = this.store.local()
    this.index()
    serveBends(this)
    nativeTheme.on('updated', this.onThemeUpdated)
  }

  public dispose(): void {
    nativeTheme.off('updated', this.onThemeUpdated)
    this.flush()
  }

  all(): Bend[] {
    return [...this.library.values()]
  }

  get(id: string): Bend | undefined {
    return this.library.get(id)
  }

  isFresh(id: string): boolean {
    return this.fresh.has(id)
  }

  consoleOf(id: string): ConsoleLine[] {
    return this.consoles.get(id) ?? []
  }

  lastRunOf(id: string): { ok: boolean; ms: number; error?: string } | undefined {
    return this.lastRuns.get(id)
  }

  private index(): void {
    this.byPageHost = new Map()
    this.byRuleHost = new Map()
    for (const bend of this.library.values()) {
      for (const host of new Set(bend.sites.map(siteHost))) this.byRuleHost.set(host, [...(this.byRuleHost.get(host) ?? []), bend])
    }
  }

  private candidatesFor(url: string): Bend[] {
    const host = pageHost(url)
    const known = this.byPageHost.get(host)
    if (known) return known
    const found = [...new Set([...hostChain(host), EVERY_SITE].flatMap((rule) => this.byRuleHost.get(rule) ?? []))]
    if (this.byPageHost.size >= REMEMBERED_HOSTS) this.byPageHost.clear()
    this.byPageHost.set(host, found)
    return found
  }

  forPage(browser: Browser): Bend[] {
    const url = browser.activeTab()?.wc.getURL() ?? ''
    return bendable(url) ? inOrder(this.candidatesFor(url).filter((bend) => matchesSite(bend.sites, url))) : []
  }

  private contextOf(page: WebContents): PageContext {
    if (!page.session.isPersistent()) return { dark: INCOGNITO_IS_DARK, incognito: true }
    const browser = this.browser
    const itemId = browser.itemIdFor(page)
    const found = itemId ? findItem(browser.state, itemId) : undefined
    const space = (found && found.loc.kind !== 'favorite' && browser.store.space(found.loc.spaceId)) || browser.space
    const chromeStyle = browser.state.settings.chromeStyle ?? 'charcoal'
    if (chromeStyle === 'space') {
      const resolved = resolveSpaceChromeTheme(space, 'space', nativeTheme.shouldUseDarkColors)
      const stops = space.chromeTheme?.gradient?.stops
      const primary = resolved.fallbackColor || stops?.[0]?.color || space.color
      const secondary = stops && stops.length > 1 ? stops[stops.length - 1].color : stops?.length === 1 ? primary : space.color2
      const dark = resolved.appearance === 'dark'
      return { spaceId: space.id, dark, incognito: false, colors: { color: primary, color2: secondary, dark } }
    }
    const dark = (space.appearance ?? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')) === 'dark'
    return { spaceId: space.id, dark, incognito: false, colors: { color: space.color, color2: space.color2, dark } }
  }

  private watch(page: WebContents): void {
    if (this.pages.has(page)) return
    this.pages.add(page)
    page.once('destroyed', () => this.pages.delete(page))
  }

  bendsFor(ask: BendAsk): { bends?: PageBends; watchPaths: boolean } {
    const { page, url } = ask
    this.watch(page)
    if (ask.newPage) this.startPage(page)
    const candidates = this.candidatesFor(url)
    const context = this.contextOf(page)
    const asMade = this.original.has(page) || this.unbent.has(page)
    const ambientCss =
      !asMade && !context.incognito && bendable(url) && context.colors && matchesAmbientSite(this.browser.state.settings.ambientWebSites, url)
        ? ambientPackCss(context.colors, context.dark)
        : ''
    if (!candidates.length && !ambientCss) {
      if (this.shown.delete(page)) this.browser.emitAll()
      return { watchPaths: false }
    }
    const applied = asMade ? [] : inOrder(candidates.filter((bend) => appliesTo(bend, { url, topFrame: true, ...context })))
    const ids = applied.map((bend) => bend.id)
    if (ids.join() !== (this.shown.get(page) ?? []).join()) this.browser.emitAll()
    this.shown.set(page, ids)
    const watchPaths = candidates.some((bend) => bend.sites.some((site) => site.includes('/')))
    if (!applied.length && !ambientCss) return { watchPaths }
    const look = mergedLook(applied)
    const scripts = applied.flatMap((bend) => (bend.script && this.scriptState(bend) === 'on' ? [{ id: bend.id, code: bend.script.code, runAt: bend.script.runAt }] : []))
    return { watchPaths, bends: { css: pageCss(applied, context.colors, ambientCss), scripts, zoom: look.zoom, scheme: look.appearance } }
  }

  private startPage(page: WebContents): void {
    const reload = this.unbent.get(page)
    if (reload === 'next') this.unbent.set(page, 'this')
    else if (reload) this.unbent.delete(page)
  }

  // Scripts run and log as often as pages load and loop, so a screen hears of it at most once a second.
  private scriptsChanged(pausedBefore: boolean, id: string): void {
    const paused = this.scriptState(this.library.get(id)) === 'paused'
    if (paused !== pausedBefore) this.browser.emitAll()
    else if (this.browser.showsAny(['bend-editor', 'bends'])) this.browser.emitAllSlowly()
  }

  scriptRan(_page: WebContents, report: ScriptReport): void {
    const pausedBefore = this.scriptState(this.library.get(report.id)) === 'paused'
    this.lastRuns.set(report.id, { ok: report.ok, ms: report.ms, error: report.error })
    const failures = report.ok ? 0 : (this.local.failures[report.id] ?? 0) + 1
    if (failures !== (this.local.failures[report.id] ?? 0)) {
      if (failures) this.local.failures[report.id] = failures
      else delete this.local.failures[report.id]
      this.store.saveLocal(this.local)
    }
    if (report.error) this.keepLine(report.id, { level: 'error', text: report.error })
    this.scriptsChanged(pausedBefore, report.id)
  }

  scriptSaid(_page: WebContents, bendId: string, line: ConsoleLine): void {
    this.keepLine(bendId, line)
    if (this.browser.showsAny(['bend-editor'])) this.browser.emitAllSlowly()
  }

  private keepLine(bendId: string, line: ConsoleLine): void {
    this.consoles.set(bendId, [...this.consoleOf(bendId), line].slice(-CONSOLE_LINES))
  }

  private approvalOf(bend: Bend): string {
    const known = this.approvals.get(bend) ?? scriptApproval(bend)
    this.approvals.set(bend, known)
    return known
  }

  // A change made anywhere else to the script, or to where it may run, needs a new yes here.
  private runScriptHere(given: Bend, on: boolean): void {
    if (on && given.script && !given.script.on) this.put({ ...given, script: { ...given.script, on: true } })
    const bend = this.library.get(given.id) ?? given
    if (on && bend.script) this.local.approvals[bend.id] = this.approvalOf(bend)
    else delete this.local.approvals[bend.id]
    delete this.local.failures[bend.id]
    this.store.saveLocal(this.local)
    this.changed()
  }

  private takeBackApproval(bend: Bend): void {
    if (!(bend.id in this.local.approvals) || this.local.approvals[bend.id] === this.approvalOf(bend)) return
    delete this.local.approvals[bend.id]
    this.store.saveLocal(this.local)
  }

  scriptState(bend: Bend | undefined): ScriptState {
    if (!bend?.script) return 'none'
    if ((this.local.failures[bend.id] ?? 0) >= MAX_FAILURES) return 'paused'
    return bend.script.on && this.local.approvals[bend.id] === this.approvalOf(bend) ? 'on' : 'off'
  }

  summaryOf(page: WebContents): { bends: number; bendsAttention: boolean } {
    const ids = this.shown.get(page) ?? []
    return { bends: ids.length, bendsAttention: ids.some((id) => this.lostZaps(id) > 0 || this.scriptState(this.library.get(id)) === 'paused') }
  }

  lostZaps(id: string): number {
    const lost = this.local.lostSince[id]
    return lost ? (this.library.get(id)?.zaps.filter((zap) => zap.selector in lost).length ?? 0) : 0
  }

  noteLost(bends: Bend[], counts: Record<string, number>): void {
    const before = JSON.stringify(this.local.lostSince)
    for (const bend of bends) {
      const lost = { ...this.local.lostSince[bend.id] }
      for (const zap of bend.zaps) {
        if (counts[zap.selector] === 0) lost[zap.selector] ??= Date.now()
        else delete lost[zap.selector]
      }
      for (const selector of Object.keys(lost)) if (!bend.zaps.some((zap) => zap.selector === selector)) delete lost[selector]
      if (Object.keys(lost).length) this.local.lostSince[bend.id] = lost
      else delete this.local.lostSince[bend.id]
    }
    if (JSON.stringify(this.local.lostSince) !== before) this.store.saveLocal(this.local)
  }

  refresh(...changed: (Bend | undefined)[]): void {
    for (const page of this.pages) {
      if (page.isDestroyed() || !page.mainFrame) continue
      const url = page.mainFrame.url
      const touched = !changed.length || changed.some((bend) => bend && (this.shown.get(page)?.includes(bend.id) || matchesSite(bend.sites, url)))
      if (touched) refreshBends(page)
    }
  }

  private saveSoon(id: string): void {
    clearTimeout(this.unsaved.get(id))
    this.unsaved.set(id, setTimeout(() => this.saveNow(id), SAVE_DELAY_MS))
  }

  saveNow(id: string): void {
    clearTimeout(this.unsaved.get(id))
    this.unsaved.delete(id)
    const bend = this.library.get(id)
    if (bend) this.store.save(bend)
  }

  flush(): void {
    for (const id of [...this.unsaved.keys()]) this.saveNow(id)
  }

  private changed(): void {
    this.browser.changed()
    this.browser.emitAll()
  }

  put(changed: Bend): void {
    const bend = validBend(changed)
    if (!bend) return
    const before = this.library.get(bend.id)
    this.library.set(bend.id, bend)
    this.saveSoon(bend.id)
    this.index()
    this.refresh(before, bend)
    this.changed()
  }

  replace(bend: Bend): void {
    const mine = this.library.get(bend.id)
    if (mine) this.store.keepVersion(mine)
    this.put(bend)
    this.takeBackApproval(bend)
  }

  private remove(id: string): void {
    const bend = this.library.get(id)
    if (!bend) return
    clearTimeout(this.unsaved.get(id))
    this.unsaved.delete(id)
    this.files.stopWatching(id)
    this.library.delete(id)
    this.store.remove(id)
    releaseWorld(id)
    for (const part of [this.local.approvals, this.local.lostSince, this.local.failures]) delete part[id]
    this.store.saveLocal(this.local)
    this.index()
    this.refresh(bend)
    this.changed()
  }

  nextOrder(): number {
    return Math.max(0, ...this.all().map((bend) => bend.order)) + 1
  }

  private edit(browser: Browser, id: string, tab: BendEditorTab = 'look', picking = false): void {
    if (this.library.has(id)) browser.setOverlay({ kind: 'bend-editor', bendId: id, tab, picking })
  }

  private create(browser: Browser, site?: string): Bend {
    const url = browser.activeTab()?.wc.getURL() ?? ''
    const first = site ? cleanSite(site) : bendable(url) ? pageHost(url) : ''
    const bend = newBend(newId(), first, this.nextOrder())
    bend.when.spaces = [browser.space.id]
    this.fresh.add(bend.id)
    this.put(bend)
    return bend
  }

  screenLeft(browser: Browser, left: OverlayMode, next: OverlayMode): void {
    if (left.kind === 'bend-editor' && !(next.kind === 'bend-editor' && next.bendId === left.bendId)) this.editorClosed(left.bendId)
    if (left.kind === 'bend-review' && next.kind !== 'bend-review') this.files.sheetClosed()
    if ((left.kind === 'bend-editor' || left.kind === 'bends') && next.kind !== left.kind) this.showOriginal(browser, false)
  }

  private editorClosed(id: string): void {
    const bend = this.library.get(id)
    const abandoned = this.fresh.delete(id) && bend && bendParts(bend) === NOTHING_YET
    if (abandoned) return this.remove(id)
    this.saveNow(id)
    if (bend) this.store.keepVersion(bend)
  }

  // Only the parts that changed are taken, so what a sync brought a moment ago isn't written over by an older copy.
  save(raw: unknown, browser?: Browser): void {
    const given = raw as { id?: unknown; css?: unknown; script?: { code?: unknown } | null } | null
    if ([given?.css, given?.script?.code].some((code) => typeof code === 'string' && code.length > LARGEST_CODE)) {
      browser?.toast(`That is more than a Bend holds (${LARGEST_CODE.toLocaleString('en-US')} characters), so it wasn’t saved`)
      return this.browser.emitAll()
    }
    const before = this.library.get(String(given?.id))
    const edited = before && validBend({ ...before, ...given })
    if (!edited || !before) return
    const ranHere = !!before.script?.on && this.local.approvals[before.id] === this.approvalOf(before)
    this.put({ ...edited, from: before.from, order: before.order })
    const kept = this.library.get(edited.id)!
    // The edit is the user's own, so the yes moves with it.
    if (ranHere && this.approvalOf(kept) !== this.local.approvals[kept.id]) this.runScriptHere(kept, !!kept.script)
  }

  private reorder(ids: string[]): void {
    const moved = ids.flatMap((id) => this.library.get(id) ?? [])
    const places = moved.map((bend) => bend.order).sort((one, other) => one - other)
    const rising: number[] = []
    for (const place of places) rising.push(rising.length && place <= rising[rising.length - 1] ? rising[rising.length - 1] + 0.001 : place)
    moved.forEach((bend, index) => bend.order !== rising[index] && this.put({ ...bend, order: rising[index] }))
  }

  takeSynced(map: SidebarMap, links: Record<string, string>): void {
    const { bends, deleted } = syncedBends(map)
    for (const id of deleted) this.remove(id)
    for (const bend of bends) {
      const mine = this.library.get(bend.id)
      if (!mine || JSON.stringify(mine) !== JSON.stringify(bend)) this.replace(bend)
    }
    for (const bend of this.all()) {
      const spaces = [...new Set(bend.when.spaces.map((id) => links[id] ?? id))]
      if (spaces.join() !== bend.when.spaces.join()) this.put({ ...bend, when: { ...bend.when, spaces } })
    }
  }

  private zap(op: Extract<BendOp, { op: 'zap' }>): void {
    const bend = this.library.get(String(op.id))
    const mode = ZAP_MODES.find((known) => known === op.mode) ?? 'hide'
    if (!bend) return
    const zap = { selector: op.selector, mode, label: op.label, anchors: op.anchors }
    const others = bend.zaps.filter((other) => other.selector !== op.selector && other.selector !== op.replaces)
    const edited = validBend({ ...bend, zaps: [...others, zap] })
    if (edited && edited.zaps.length > others.length) this.put(edited)
  }

  private showOriginal(browser: Browser, show: boolean): void {
    const page = browser.activeTab()?.wc
    if (!page || this.original.has(page) === show) return
    if (show) this.original.add(page)
    else this.original.delete(page)
    refreshBends(page)
    browser.emitSoon()
  }

  private reloadWithout(browser: Browser): void {
    const page = browser.activeTab()?.wc
    if (!page) return
    browser.setOverlay({ kind: 'none' }, false)
    this.unbent.set(page, 'next')
    page.reload()
    browser.toast('Reloaded without Bends, until this tab loads another page')
  }

  private zapSomething(browser: Browser): void {
    const here = this.forPage(browser).filter((bend) => bend.on && !bend.sites.includes(EVERY_SITE) && (!bend.when.spaces.length || bend.when.spaces.includes(browser.space.id)))
    const url = browser.activeTab()?.wc.getURL() ?? ''
    if (!bendable(url)) return browser.toast('Open a web page to zap part of it')
    this.edit(browser, (here[here.length - 1] ?? this.create(browser)).id, 'zap', true)
  }

  run(browser: Browser, op: BendOp): void {
    if (browser.incognito && !READS.includes(op.op)) return browser.toast('Bends can’t be changed in an incognito window')
    const bend = 'id' in op ? this.library.get(String(op.id)) : undefined
    switch (op.op) {
      case 'new': {
        const made = this.create(browser, typeof op.site === 'string' ? op.site : undefined)
        return this.edit(browser, made.id, made.sites.length ? 'look' : 'when')
      }
      case 'zapSomething':
        return this.zapSomething(browser)
      case 'edit':
        return this.edit(browser, String(op.id), op.tab)
      case 'editorSize': {
        const mode = browser.window.overlayMode
        const height = Math.round(Number(op.height))
        const settled = mode.kind === 'bend-editor' && Math.abs(height - (mode.height ?? 0)) <= 1
        if (mode.kind === 'bend-editor' && height > 0 && !settled) browser.setOverlay({ ...mode, height }, false)
        return
      }
      case 'save':
        return this.save(op.bend, browser)
      case 'toggle':
        if (bend) this.put({ ...bend, on: op.on === true })
        return
      case 'spaces':
        if (bend) this.put({ ...bend, when: { ...bend.when, spaces: op.choice === 'all' ? [] : [browser.space.id] } })
        return
      case 'zap':
        return this.zap(op)
      case 'scriptHere':
        return bend ? this.runScriptHere(bend, op.on === true) : undefined
      case 'order':
        return this.reorder(Array.isArray(op.ids) ? op.ids.map(String) : [])
      case 'delete':
        if (browser.window.overlayMode.kind === 'bend-editor') browser.setOverlay({ kind: 'none' })
        return this.remove(String(op.id))
      case 'menu':
        return bend ? this.screens.menu(browser, bend) : undefined
      case 'popover': {
        // Any other overlay closes Peek, which would take the popover's page with it.
        if (browser.cur.peek) return
        const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
        const { x, y, width, height } = op.anchor
        return browser.setOverlay({ kind: 'bends', anchor: { x: Number(x) + origin.x, y: Number(y) + origin.y, width: Number(width), height: Number(height) } })
      }
      case 'original':
        return this.showOriginal(browser, op.show === true)
      case 'reloadWithout':
        return this.reloadWithout(browser)
      case 'importMenu':
        return Menu.buildFromTemplate([
          { label: 'Boosts from Arc…', click: () => this.run(browser, { op: 'scanBoosts' }) },
          { label: 'A Bend, User Style, Userscript or Hiding Rules File…', click: () => void this.files.choose(browser) }
        ]).popup({ window: browser.window.win })
      case 'importFile':
        return void this.files.choose(browser)
      case 'answerReview':
        return this.files.answer(browser, String(op.id), op.add === true, op.spaces === 'all' ? 'all' : 'this')
      case 'export':
        return bend && Object.hasOwn(FILE_KINDS, op.format) ? void this.files.export(browser, bend, op.format) : undefined
      case 'openOutside':
        return bend ? this.files.openOutside(browser, bend, op.file === 'script' ? 'script' : 'style') : undefined
      case 'restore':
        return this.files.restore(String(op.id), Number(op.version))
      case 'scanBoosts':
        browser.setOverlay({ kind: 'bend-import' })
        return void this.boosts.scan()
      case 'importBoosts': {
        const summary = this.boosts.bring(browser, Array.isArray(op.ids) ? op.ids.map(String) : [], op.spaces === 'this' ? 'this' : 'all', op.keepOnOff !== false)
        browser.setOverlay({ kind: 'library', tab: 'bends' })
        if (summary) browser.toast(summary)
        return
      }
    }
  }
}
