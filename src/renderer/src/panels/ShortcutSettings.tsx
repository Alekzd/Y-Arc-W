import { useEffect, useState } from 'react'
import { accelLabel, assign, BINDINGS, bindingLabel, canRemap, commandTitle, pressed, RESERVED, usedBy, whyNot, type CommandId, type Shortcuts } from '../../../shared/keymap'
import { cx, dispatch, isMac } from '../api'
import { Icon } from '../icons'
import { Group, patch } from './settings-controls'

function keyCapsOf(shortcutLabel: string): string[] {
  if (!isMac) return shortcutLabel.split(/\+(?=.)/)
  const modifierSymbols = /^[⌘⌃⌥⇧]*/.exec(shortcutLabel)![0]
  return [...Array.from(modifierSymbols), shortcutLabel.slice(modifierSymbols.length)].filter(Boolean)
}

const Keys = ({ label }: { label: string }) => (
  <span className="set-keys">
    {keyCapsOf(label).map((keyCap, position) => (
      <kbd key={position}>{keyCap}</kbd>
    ))}
  </span>
)

type Problem = { text: string; replace?: string }

export function ShortcutSettings({ shortcuts }: { shortcuts: Shortcuts }) {
  const [recording, setRecording] = useState<CommandId>()
  const [held, setHeld] = useState({ accel: '', done: false })
  const [problem, setProblem] = useState<Problem>()
  const [query, setQuery] = useState('')
  const record = (id?: CommandId) => {
    setRecording(id)
    setHeld({ accel: '', done: false })
    setProblem(undefined)
    dispatch({ type: 'recordShortcut', on: id !== undefined })
  }
  const save = (next: Shortcuts) => {
    patch({ shortcuts: next })
    record(undefined)
  }
  useEffect(() => () => dispatch({ type: 'recordShortcut', on: false }), [])
  useEffect(() => {
    if (!recording) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return
      event.preventDefault()
      event.stopPropagation()
      const keys = pressed({ code: event.code, control: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey })
      if (event.type === 'keyup') return setHeld((previous) => (previous.done ? previous : keys))
      if (event.key === 'Escape') return record(undefined)
      setHeld(keys)
      if (!keys.done) return
      const other = usedBy(keys.accel, recording, isMac, shortcuts)
      const why = whyNot(keys.accel, isMac)
      if (why) setProblem({ text: why })
      else if (other && !canRemap(other)) setProblem({ text: `${commandTitle(other)} uses it, and that can't be changed.` })
      else if (other) setProblem({ text: `${commandTitle(other)} already uses it.`, replace: keys.accel })
      else save(assign(shortcuts, recording, keys.accel, isMac))
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  }, [recording, shortcuts])

  const reset = (id: CommandId) => {
    if (recording === id) record(undefined)
    patch({ shortcuts: Object.fromEntries(Object.entries(shortcuts).filter(([commandId]) => commandId !== id)) })
  }
  const clear = (id: CommandId) => {
    if (recording === id) record(undefined)
    patch({ shortcuts: { ...shortcuts, [id]: [] } })
  }
  const needle = query.trim().toLowerCase()
  const matchesFilter = (title: string, alias: string | undefined, keys: string): boolean =>
    !needle ||
    title.toLowerCase().includes(needle) ||
    (alias?.toLowerCase().includes(needle) ?? false) ||
    keys.toLowerCase().includes(needle)

  const fixed: { title: string; keys: string }[] = []
  const bound: CommandId[] = []
  const unbound: CommandId[] = []
  for (const binding of BINDINGS) {
    const keys = bindingLabel(binding.id, isMac, shortcuts)
    const numbered = /^(space|tab)(\d)$/.exec(binding.id)
    if (canRemap(binding.id)) {
      if (matchesFilter(binding.title, binding.alias, keys)) {
        ;(keys || shortcuts[binding.id] ? bound : unbound).push(binding.id)
      }
    } else if (numbered?.[2] === '1') {
      const title = numbered[1] === 'space' ? 'Switch to Space 1–9' : 'Go to Tab 1–9'
      const rangeKeys = `${keys}–9`
      if (matchesFilter(title, binding.alias, rangeKeys)) fixed.push({ title, keys: rangeKeys })
    } else if (keys && !numbered) {
      if (matchesFilter(binding.title, binding.alias, keys)) fixed.push({ title: binding.title, keys })
    }
  }
  for (const [accel, title] of Object.entries(RESERVED[isMac ? 'mac' : 'other'])) {
    const keys = accelLabel(accel, isMac)
    if (matchesFilter(title, undefined, keys)) fixed.push({ title, keys })
  }

  const row = (id: CommandId) => {
    const label = bindingLabel(id, isMac, shortcuts)
    return (
      <div key={id} className={cx('set-row set-shortcut', recording === id && 'recording')}>
        <span className="set-row-title">{commandTitle(id)}</span>
        {shortcuts[id] && (
          <button type="button" className="icon-btn set-shortcut-reset" title="Reset to default" onClick={() => reset(id)}>
            <Icon name="reset" />
          </button>
        )}
        {label && (
          <button type="button" className="icon-btn set-shortcut-clear" title="Remove shortcut" onClick={() => clear(id)}>
            <Icon name="x" />
          </button>
        )}
        <button type="button" className="set-shortcut-keys" title="Change shortcut" onClick={() => record(recording === id ? undefined : id)}>
          {recording === id ? (
            held.accel ? <Keys label={accelLabel(held.accel, isMac)} /> : <span className="set-shortcut-hint">Press keys…</span>
          ) : label ? (
            <Keys label={label} />
          ) : (
            <span className="set-shortcut-hint">None</span>
          )}
        </button>
        {recording === id && problem && (
          <div className="set-shortcut-problem">
            {problem.text}
            {problem.replace && (
              <>
                <button type="button" className="btn" onClick={() => save(assign(shortcuts, id, problem.replace!, isMac))}>
                  Replace
                </button>
                <button type="button" className="btn" onClick={() => record(undefined)}>
                  Cancel
                </button>
              </>
            )}
          </div>
        )}
      </div>
    )
  }
  return (
    <>
      <div className="set-shortcut-toolbar">
        <label className="set-shortcut-search">
          <Icon name="search" size={14} />
          <input
            className="set-input"
            type="text"
            aria-label="Search shortcuts"
            placeholder="Search shortcuts..."
            value={query}
            onFocus={() => {
              if (recording) record(undefined)
            }}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button type="button" className="icon-btn set-shortcut-search-clear" title="Clear search" onClick={() => setQuery('')}>
              <Icon name="x" size={13} />
            </button>
          )}
        </label>
        {Object.keys(shortcuts).length > 0 && (
          <button type="button" className="btn set-shortcut-reset-all" onClick={() => save({})}>
            Reset All
          </button>
        )}
      </div>
      <p className="set-note">Click a shortcut, then press the keys you want. Esc cancels.</p>
      {bound.length === 0 && unbound.length === 0 && fixed.length === 0 ? (
        <div className="set-empty">No matching shortcuts.</div>
      ) : (
        <>
          {bound.length > 0 && <Group>{bound.map(row)}</Group>}
          {unbound.length > 0 && <Group title="Without a shortcut">{unbound.map(row)}</Group>}
          {fixed.length > 0 && (
            <Group title="Fixed">
              {fixed.map((entry) => (
                <div key={entry.title} className="set-row set-shortcut fixed" title="Can't be changed">
                  <span className="set-row-title">{entry.title}</span>
                  <Icon name="lock" size={13} />
                  <Keys label={entry.keys} />
                </div>
              ))}
            </Group>
          )}
        </>
      )}
    </>
  )
}
