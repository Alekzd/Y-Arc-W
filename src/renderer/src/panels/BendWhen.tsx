import { useState } from 'react'
import { cleanSite, EVERY_SITE, type BendWhen as When } from '../../../shared/bends'
import { cx } from '../api'
import { Icon } from '../icons'
import type { BendEdit } from './BendEditor'
import './bend-when.css'
import { Switch } from './bend-controls'

const APPEARANCES: { value: When['appearance']; label: string }[] = [
  { value: 'any', label: 'Light or dark' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]

const covers = (site: string): string => (site === EVERY_SITE ? 'every web page' : site.includes('/') ? 'this path' : 'and subdomains')

function Sites({ edit }: { edit: BendEdit }) {
  const { bend, change } = edit
  const [adding, setAdding] = useState<string>()
  const add = () => {
    const site = cleanSite(adding ?? '')
    if (site && !bend.sites.includes(site)) change({ sites: [...bend.sites.filter((other) => other !== EVERY_SITE), site] })
    setAdding(undefined)
  }
  return (
    <section className="bend-group tight">
      <span className="bend-label">On these sites</span>
      {bend.sites.map((site) => (
        <div key={site} className="bend-site">
          <code>{site === EVERY_SITE ? 'Every site' : site}</code>
          <span className="bend-sub">{covers(site)}</span>
          <button className="icon-btn" title={`Remove ${site === EVERY_SITE ? 'every site' : site}`} onClick={() => change({ sites: bend.sites.filter((other) => other !== site) })}>
            <Icon name="x" />
          </button>
        </div>
      ))}
      {adding !== undefined && (
        <input
          className="text-input bend-site-input"
          aria-label="Site to add"
          placeholder="example.com or example.com/path"
          autoFocus
          spellCheck={false}
          value={adding}
          onChange={(event) => setAdding(event.target.value)}
          onBlur={add}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter') add()
          }}
        />
      )}
      <div className="bend-line">
        <button className="btn grow" onClick={() => setAdding('')}>
          <Icon name="plus" />
          Add a site
        </button>
        <button className="btn" disabled={bend.sites.includes(EVERY_SITE)} onClick={() => change({ sites: [EVERY_SITE] })}>
          Every site
        </button>
      </div>
    </section>
  )
}

function Order({ edit }: { edit: BendEdit }) {
  const { bend, editing, tell } = edit
  const [dragged, setDragged] = useState<string>()
  if (editing.order.length < 2) return null
  const ids = editing.order.map((other) => other.id)
  const dropOn = (target: string) => {
    if (!dragged || dragged === target) return
    const takesItsPlace = ids.indexOf(target)
    const others = ids.filter((id) => id !== dragged)
    others.splice(takesItsPlace, 0, dragged)
    tell({ op: 'order', ids: others })
  }
  const moveBy = (id: string, steps: -1 | 1) => {
    const from = ids.indexOf(id)
    const to = from + steps
    if (to < 0 || to >= ids.length) return
    const moved = [...ids]
    moved.splice(to, 0, ...moved.splice(from, 1))
    tell({ op: 'order', ids: moved })
  }
  return (
    <section className="bend-group tight">
      <span className="bend-label">Order on this page</span>
      <div className="bend-group tight" role="list">
        {editing.order.map((other, index) => (
          <div
            key={other.id}
            className={cx('bend-site bend-order', other.id === bend.id && 'chosen')}
            data-bend={other.id}
            tabIndex={0}
            role="listitem"
            aria-label={`${other.name}, ${index + 1} of ${ids.length}. Alt and the arrow keys move it.`}
            onKeyDown={(event) => {
              if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
              event.preventDefault()
              moveBy(other.id, event.key === 'ArrowUp' ? -1 : 1)
            }}
            draggable
            onDragStart={() => setDragged(other.id)}
            onDragEnd={() => setDragged(undefined)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => dropOn(other.id)}
          >
            <span className="bend-order-place">{index + 1}</span>
            <span className="bend-order-name">{other.name}</span>
            <span className="bend-sub">{other.id === bend.id ? 'This Bend' : other.sites}</span>
          </div>
        ))}
      </div>
      <span className="bend-sub">Where two Bends disagree, the lower one wins. Drag to reorder, or press Alt with ↑ or ↓.</span>
    </section>
  )
}

export function BendWhen({ edit }: { edit: BendEdit }) {
  const { bend, change, state } = edit
  const { when } = bend
  const set = (changes: Partial<When>) => change({ when: { ...when, ...changes } })
  const toggleSpace = (id: string) => set({ spaces: when.spaces.includes(id) ? when.spaces.filter((other) => other !== id) : [...when.spaces, id] })
  return (
    <>
      <Sites edit={edit} />
      <section className="bend-group tight">
        <span className="bend-label">In these Spaces</span>
        <div className="bend-pills">
          <button aria-pressed={!when.spaces.length} onClick={() => set({ spaces: [] })}>
            All
          </button>
          {state.spaces.map((space) => (
            <button key={space.id} aria-pressed={when.spaces.includes(space.id)} onClick={() => toggleSpace(space.id)}>
              {space.name}
            </button>
          ))}
        </div>
      </section>
      <section className="bend-group tight">
        <span className="bend-label">While YARC is</span>
        <div className="bend-seg small" role="radiogroup" aria-label="While YARC is">
          {APPEARANCES.map((option) => (
            <button key={option.value} role="radio" aria-checked={when.appearance === option.value} className={cx(when.appearance === option.value && 'on')} onClick={() => set({ appearance: option.value })}>
              {option.label}
            </button>
          ))}
        </div>
      </section>
      <section className="bend-group">
        <Switch label="In Incognito windows" on={when.incognito} onChange={(incognito) => set({ incognito })} />
      </section>
      <Order edit={edit} />
    </>
  )
}
