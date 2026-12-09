import { useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { BendRow } from '../../../shared/bend-views'
import type { AppState } from '../../../shared/types'
import { cx, dispatch } from '../api'
import { Icon } from '../icons'
import { Empty, ListHead, Pane, Rows, SearchField } from './library-controls'
import './bends.css'

type Filter = 'all' | 'space' | 'code' | 'attention'

export const needsAttention = (row: BendRow): boolean => row.lostZaps > 0 || row.script === 'paused'

const FILTERS: { id: Filter; label: string; keeps: (row: BendRow) => boolean }[] = [
  { id: 'all', label: 'All', keeps: () => true },
  { id: 'space', label: 'This Space', keeps: (row) => row.inThisSpace },
  { id: 'code', label: 'Runs code', keeps: (row) => row.script !== 'none' },
  { id: 'attention', label: 'Needs attention', keeps: needsAttention }
]

const SCRIPT_CHIP: Partial<Record<BendRow['script'], string>> = { on: 'Runs code', off: 'Script off', paused: 'Script paused' }

const bendSubtitle = (row: BendRow): string => [row.sites, row.spaces.join(', '), row.parts, row.by && `by ${row.by}`].filter(Boolean).join(' · ')

function BendTile({ row }: { row: Pick<BendRow, 'everySite' | 'sites'> }) {
  return <span className="lib-tile bend-tile">{row.everySite ? <Icon name="globe" size={15} stroke={2} /> : (row.sites.replace(/^[^a-z0-9]+/i, '')[0] ?? '•').toUpperCase()}</span>
}

function BendSwitch({ row, disabled }: { row: Pick<BendRow, 'id' | 'name' | 'on'>; disabled?: boolean }) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="switch"
      aria-label={row.name}
      checked={row.on}
      disabled={disabled}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => dispatch({ type: 'bend', op: 'toggle', id: row.id, on: event.target.checked })}
    />
  )
}

const opens = (id: string) => ({
  role: 'link',
  tabIndex: 0,
  onClick: () => dispatch({ type: 'bend', op: 'edit', id }),
  onKeyDown: (event: KeyboardEvent) => event.key === 'Enter' && event.target === event.currentTarget && dispatch({ type: 'bend', op: 'edit', id }),
  onContextMenu: (event: MouseEvent) => {
    event.preventDefault()
    dispatch({ type: 'bend', op: 'menu', id })
  }
})

export function Bends({ state, close }: { state: AppState; close: () => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const rows = state.bends?.rows ?? []
  const shown = useMemo(() => {
    const wanted = query.trim().toLowerCase()
    const keeps = FILTERS.find((entry) => entry.id === filter)!.keeps
    return rows.filter((row) => keeps(row) && (!wanted || row.name.toLowerCase().includes(wanted) || row.sites.toLowerCase().includes(wanted)))
  }, [rows, query, filter])
  const on = rows.filter((row) => row.on).length
  return (
    <Pane
      title="Bends"
      summary={rows.length ? `${on} on` : undefined}
      close={close}
      actions={
        <>
          <button className="btn" disabled={state.incognito} onClick={() => dispatch({ type: 'bend', op: 'importMenu' })}>
            Import…
          </button>
          <button className="btn primary" disabled={state.incognito} onClick={() => dispatch({ type: 'bend', op: 'new' })}>
            New Bend
          </button>
        </>
      }
      head={
        <ListHead>
          <SearchField placeholder="Search by name or site" value={query} onChange={setQuery} />
          <div className="lib-pills" role="radiogroup" aria-label="Show">
            {FILTERS.map((entry) => (
              <button key={entry.id} role="radio" aria-checked={filter === entry.id} onClick={() => setFilter(entry.id)}>
                {entry.label}
              </button>
            ))}
          </div>
        </ListHead>
      }
    >
      {shown.length === 0 &&
        (rows.length ? (
          <Empty icon="search" title="No Bends match" />
        ) : (
          <Empty icon="bend" title="No Bends yet">
            A Bend changes how one site looks and behaves: hide what you don’t want, pick a font, add your own styles. Every Arc Boost can become one.
          </Empty>
        ))}
      {shown.length > 0 && (
        <Rows>
          {shown.map((row) => (
            <div key={row.id} className={cx('lib-row tall bend-row', !state.incognito && 'click')} data-bend={row.id} {...(state.incognito ? {} : opens(row.id))}>
              <BendTile row={row} />
              <span className="lib-text">
                <span className="lib-title">{row.name}</span>
                <small>{bendSubtitle(row)}</small>
              </span>
              {row.lostZaps > 0 && (
                <span className="lib-chip bend-warn">
                  <Icon name="warning" size={11} stroke={2.4} />
                  <span>{row.lostZaps === 1 ? '1 zap lost' : `${row.lostZaps} zaps lost`}</span>
                </span>
              )}
              {SCRIPT_CHIP[row.script] && <span className="lib-chip">{SCRIPT_CHIP[row.script]}</span>}
              <BendSwitch row={row} disabled={state.incognito} />
            </div>
          ))}
        </Rows>
      )}
    </Pane>
  )
}
