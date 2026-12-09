import { useRef, useState } from 'react'
import type { BendEditing } from '../../../shared/bend-views'
import { ANY_HOST, lineCount, RUN_AT, type BendScript, type RunAt } from '../../../shared/bends'
import { cx, isMac } from '../api'
import { Icon } from '../icons'
import type { BendEdit } from './BendEditor'
import { ScriptScan, Switch } from './bend-controls'
import { PICK_FOR_STYLES } from './BendZap'
import './bend-code.css'

type Part = 'styles' | 'script'

const RUNS: Record<RunAt, string> = { start: 'Before the page’s own scripts', ready: 'When the page is ready', idle: 'When the page has finished loading' }
const HERE = isMac ? 'this Mac' : 'this computer'

function CodeField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const gutter = useRef<HTMLDivElement>(null)
  const lines = Math.max(lineCount(value), value.split('\n').length, 8)
  return (
    <div className="bend-code">
      <div className="bend-code-lines" ref={gutter} aria-hidden="true">
        {Array.from({ length: lines }, (_line, index) => index + 1).join('\n')}
      </div>
      <textarea
        aria-label={label}
        value={value}
        spellCheck={false}
        wrap="off"
        onChange={(event) => onChange(event.target.value)}
        onScroll={(event) => {
          if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Tab' || event.shiftKey) return
          event.preventDefault()
          const field = event.currentTarget
          field.setRangeText('  ', field.selectionStart, field.selectionEnd, 'end')
          onChange(field.value)
        }}
      />
    </div>
  )
}

function ScriptConsole({ editing }: { editing: BendEditing }) {
  const run = editing.lastRun
  const status =
    editing.script === 'paused'
      ? { icon: 'warning' as const, tone: 'warn', text: 'Paused: it failed three loads in a row. Turn it on again once it’s fixed.' }
      : editing.script !== 'on'
        ? { icon: 'info' as const, tone: 'quiet', text: `Off on ${HERE}. Read it, then turn it on above.` }
        : !run
          ? { icon: 'info' as const, tone: 'quiet', text: 'It runs the next time the page loads.' }
          : run.ok
            ? { icon: 'check' as const, tone: 'good', text: `Ran on this page in ${run.ms} ms` }
            : { icon: 'warning' as const, tone: 'warn', text: 'It stopped with an error on this page' }
  return (
    <div className="bend-console" role="log" aria-label="Script console">
      <div className={cx('bend-console-status', status.tone)}>
        <Icon name={status.icon} />
        <span>{status.text}</span>
      </div>
      {editing.console.slice(-8).map((line, index) => (
        <code key={index} className={line.level}>
          {line.text}
        </code>
      ))}
      <span className="bend-sub">A script that fails three loads in a row pauses itself and says so here.</span>
    </div>
  )
}

function Script({ edit }: { edit: BendEdit }) {
  const { bend, editing, change, tell } = edit
  const [draft, setDraft] = useState<BendScript>(bend.script ?? { code: '', runAt: 'ready', on: true })
  const script = bend.script ?? draft
  const set = (changes: Partial<BendScript>) => {
    const next = { ...script, ...changes }
    setDraft(next)
    change({ script: next.code.trim() ? next : undefined })
  }
  return (
    <>
      <CodeField label="Script" value={script.code} onChange={(code) => set({ code })} />
      <div className="bend-line bend-fact">
        <span>Runs</span>
        <span className="bend-select">
          <select aria-label="When the script runs" value={script.runAt} onChange={(event) => set({ runAt: event.target.value as RunAt })}>
            {RUN_AT.map((when) => (
              <option key={when} value={when}>
                {RUNS[when]}
              </option>
            ))}
          </select>
          <Icon name="down" size={13} stroke={2.2} />
        </span>
      </div>
      <div className="bend-line bend-fact top">
        <span>Lives in</span>
        <div>
          <strong>Its own sandbox, always</strong>
          <span className="bend-sub">It can read and change this page. It can’t reach YARC, your files, your extensions or the site’s own scripts.</span>
        </div>
      </div>
      {bend.script && <ScriptScan code={bend.script.code} />}
      {bend.script && <Switch label={`Run this script on ${HERE}`} on={editing.script === 'on'} onChange={(on) => tell({ op: 'scriptHere', id: bend.id, on })} />}
      {bend.script && <ScriptConsole editing={editing} />}
    </>
  )
}

function AllowedHosts({ edit }: { edit: BendEdit }) {
  const { bend, editing, change } = edit
  const allowed = bend.network.filter((host) => host !== ANY_HOST)
  if (bend.network.includes(ANY_HOST) || (!editing.blockedHosts.length && !allowed.length)) return null
  return (
    <div className="bend-network">
      {editing.blockedHosts.length > 0 && <span className="bend-sub">This Bend was shared with you, so its styles load nothing from other sites. They ask for:</span>}
      {editing.blockedHosts.map((host) => (
        <div key={host} className="bend-site">
          <code>{host}</code>
          <button className="btn small" onClick={() => change({ network: [...bend.network, host] })}>
            Allow
          </button>
        </div>
      ))}
      {allowed.map((host) => (
        <div key={host} className="bend-site">
          <code>{host}</code>
          <span className="bend-sub">allowed</span>
          <button className="icon-btn" title={`Stop allowing ${host}`} onClick={() => change({ network: bend.network.filter((other) => other !== host) })}>
            <Icon name="x" />
          </button>
        </div>
      ))}
    </div>
  )
}

export function BendCode({ edit }: { edit: BendEdit }) {
  const { bend, editing, change, tell, mode, show } = edit
  const [part, setPart] = useState<Part>(!bend.css.trim() && bend.script ? 'script' : 'styles')
  return (
    <>
      <div className="bend-line bend-code-tools">
        <div className="bend-seg small" role="tablist" aria-label="Code">
          {(['styles', 'script'] as const).map((name) => (
            <button key={name} role="tab" aria-selected={part === name} className={cx(part === name && 'on')} onClick={() => setPart(name)}>
              {name === 'styles' ? 'Styles' : 'Script'}
            </button>
          ))}
        </div>
        <span />
        {part === 'styles' && (
          <button className="btn" aria-pressed={!!mode.picking} onClick={() => show({ picking: !mode.picking, repick: PICK_FOR_STYLES })}>
            <Icon name="target" />
            Pick a selector
          </button>
        )}
        <button className="btn" onClick={() => tell({ op: 'openOutside', id: bend.id, file: part === 'styles' ? 'style' : 'script' })}>
          <Icon name="external" />
          Open in your editor
        </button>
      </div>
      {editing.editedOutside && <span className="bend-sub">Its files are open for another editor. YARC applies each save.</span>}
      {part === 'styles' ? <CodeField label="Styles" value={bend.css} onChange={(css) => change({ css })} /> : <Script edit={edit} />}
      {part === 'styles' && <AllowedHosts edit={edit} />}
    </>
  )
}
