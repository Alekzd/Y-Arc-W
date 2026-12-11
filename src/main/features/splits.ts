import { MAX_PANES, appendPaneIn, buildSplitPreset, flipSplit, gatherSplit, movePane, paneIds, placePaneIn, removeFromSplits, splitOf, swapPanes, type Side, type SplitPreset } from '../../shared/split.ts'
import { findItem, spaceItems } from '../../shared/tree.ts'
import type { ID, Space, Split, SplitAt } from '../../shared/types'
import type { Browser } from '../browser'
import { newId } from '../core/store.ts'

export class Splits {
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  splitWith(id: ID, at?: SplitAt): void {
    const space = this.browser.space
    const active = space.activeItemId
    const found = findItem(this.browser.state, id)
    if (!found) return
    if (found.loc.kind === 'favorite' && found.loc.profileId !== space.profileId) return
    const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id))
    if (at && findItem(this.browser.state, at.target) && at.target !== id) {
      if (!visible.has(at.target)) return
      const targetSplit = splitOf(space.splits, at.target)
      if (targetSplit && !paneIds(targetSplit.root).includes(id) && paneIds(targetSplit.root).length >= MAX_PANES) {
        this.browser.toast(`Split View holds up to ${MAX_PANES} tabs`)
        return
      }
      if (found.loc.kind !== 'favorite' && found.loc.spaceId !== space.id) this.browser.tabs.moveToSpace(id, space.id)
      return this.placeInSplit(id, at.target, at.side)
    }
    if (active && active !== id && findItem(this.browser.state, active)) {
      const activeSplit = splitOf(space.splits, active)
      if (activeSplit && !paneIds(activeSplit.root).includes(id) && paneIds(activeSplit.root).length >= MAX_PANES) {
        this.browser.toast(`Split View holds up to ${MAX_PANES} tabs`)
        return
      }
    }
    if (found.loc.kind !== 'favorite' && found.loc.spaceId !== space.id) this.browser.tabs.moveToSpace(id, space.id)
    if (!active || active === id || !findItem(this.browser.state, active)) return this.browser.activate(id)
    this.showSplit(space, appendPaneIn(space.splits, active, id, newId()), id)
  }

  /** Shows `id` on `side` of `target`, joining or moving within target's split; does nothing when that split is full. */
  placeInSplit(id: ID, target: ID, side: Side): void {
    const space = this.browser.space
    const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id))
    if (id === target || !visible.has(id) || !visible.has(target)) return
    const targetSplit = splitOf(space.splits, target)
    if (targetSplit && !paneIds(targetSplit.root).includes(id) && paneIds(targetSplit.root).length >= MAX_PANES) {
      this.browser.toast(`Split View holds up to ${MAX_PANES} tabs`)
      return
    }
    const splits = placePaneIn(space.splits, target, id, side, newId())
    if (splits) this.showSplit(space, splits, id)
  }

  /** Atomically arranges 2-4 tabs from the active Space/Profile into a split preset. */
  applySplitPreset(itemIds: ID[], preset: SplitPreset): void {
    const root = buildSplitPreset(itemIds, preset)
    if (!root) return
    const space = this.browser.space
    const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id))
    const ids = paneIds(root)
    if (ids.some((id) => !visible.has(id))) return
    let nextSplits = space.splits
    for (const id of ids) nextSplits = removeFromSplits(nextSplits, id)
    nextSplits = [...nextSplits, { id: newId(), root }]
    this.showSplit(space, nextSplits, ids[0])
  }

  showSplit(space: Space, splits: Split[], id: ID): void {
    space.splits = splits
    const split = splitOf(space.splits, id)
    if (split) {
      for (const paneId of paneIds(split.root)) this.browser.workPages.clearSplitForTab(paneId)
    }
    Object.assign(space, gatherSplit(space, id))
    this.browser.activate(id)
    this.browser.tourEvent('split')
  }

  moveInSplit(id: ID, delta: -1 | 1): void {
    const split = splitOf(this.browser.space.splits, id)
    const root = split && movePane(split.root, id, delta)
    if (!split || !root) return
    split.root = root
    this.browser.relayout()
  }

  swapInSplit(a: ID, b: ID): void {
    const split = splitOf(this.browser.space.splits, a)
    const root = split && swapPanes(split.root, a, b)
    if (!split || !root) return
    split.root = root
    this.browser.relayout()
  }

  flipSplit(id: ID): void {
    const split = splitOf(this.browser.space.splits, id)
    if (!split) return
    split.root = flipSplit(split.root)
    this.browser.relayout()
  }

  separateFromSplit(id: ID): void {
    const space = this.browser.space
    if (!splitOf(space.splits, id)) return
    space.splits = removeFromSplits(space.splits, id)
    this.browser.activate(id)
  }

  unsplit(id?: ID): void {
    const space = this.browser.space
    const target = id ?? space.activeItemId
    if (!target) return
    this.browser.workPages.clearSplit(target)
    this.browser.workPages.clearSplitForTab(target)
    space.splits = space.splits.filter((split) => !paneIds(split.root).includes(target))
    this.browser.relayout()
  }
}
