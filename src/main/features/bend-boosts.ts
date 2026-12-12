import type { BoostRow, SpaceChoice } from '../../shared/bend-views'
import type { Browser } from '../browser'
import { newId } from '../core/store'
import type { ArcBoost } from '../importers/arc-boosts'
import type * as BoostToBend from '../importers/boost-to-bend'
import type { Bends } from './bends'

const plural = (amount: number, one: string): string => `${amount} ${one}${amount === 1 ? '' : 's'}`
const boostsDir = (): string | undefined => (process.env.YARC_TEST ? (process.env.YARC_ARC_BOOSTS ?? '') : undefined)

export class BoostImport {
  private found: ArcBoost[] = []
  private scanning = false
  private boostMod?: typeof BoostToBend

  constructor(private readonly bends: Bends) {}

  panel(): { found: BoostRow[]; scanning: boolean; missing: boolean } {
    const parts = this.boostMod?.boostParts
    return { found: parts ? this.found.map((boost) => row(boost, parts)) : [], scanning: this.scanning, missing: !this.scanning && !this.found.length }
  }

  async scan(): Promise<ArcBoost[]> {
    this.scanning = true
    this.bends.browser.emitAll()
    const [{ readArcBoosts }, boostMod] = await Promise.all([import('../importers/arc-boosts'), import('../importers/boost-to-bend')])
    this.boostMod = boostMod
    this.found = (await readArcBoosts(boostsDir())).sort((one, other) => one.hostPattern.localeCompare(other.hostPattern))
    this.scanning = false
    this.bends.browser.emitAll()
    return this.found
  }

  async offer(browser: Browser): Promise<void> {
    const found = await this.scan()
    if (this.boostMod && found.some((boost) => this.boostMod!.boostParts(boost)) && !browser.tour) browser.setOverlay({ kind: 'bend-import' })
  }

  async bringAll(browser: Browser): Promise<string | undefined> {
    const found = await this.scan()
    return this.bring(browser, found.map((boost) => boost.id), 'all', true)
  }

  bring(browser: Browser, ids: string[], spaces: SpaceChoice, keepOnOff: boolean): string | undefined {
    const mod = this.boostMod
    if (!mod) return undefined
    const chosen = this.found.filter((boost) => ids.includes(boost.id) && mod.boostParts(boost))
    let order = this.bends.nextOrder()
    let brought = 0
    for (const boost of chosen) {
      const kept = this.bends.all().find((bend) => bend.from?.arc === boost.id)
      const bend = mod.boostToBend(boost, kept?.id ?? newId(), order++, kept)
      if (!bend) continue
      const inSpaces = spaces === 'this' ? [(browser.main ?? browser).space.id] : []
      this.bends.replace({ ...bend, on: kept?.on ?? (keepOnOff ? boost.isActive : true), when: { ...bend.when, spaces: inSpaces } })
      brought++
    }
    return brought ? `Brought ${plural(brought, 'Boost')} over from Arc` : undefined
  }
}

function row(boost: ArcBoost, boostParts: typeof BoostToBend.boostParts): BoostRow {
  const parts = boostParts(boost)
  const data = boost.data as { js?: unknown } | null
  return { id: boost.id, name: boost.title || boost.hostPattern, site: boost.hostPattern, by: boost.author, parts, onInArc: boost.isActive, hasScript: typeof data?.js === 'string' && !!data.js.trim(), empty: !parts }
}
