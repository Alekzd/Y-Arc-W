import { BEND_CASES, FONTS, fontWithFallbacks, ZOOM, type BendCase, type BendLook as Look, type BendWash } from '../../../shared/bends'
import { cx, isMac } from '../api'
import { Icon } from '../icons'
import { Switch } from './bend-controls'
import type { BendEdit } from './BendEditor'

const CASE_LABELS: Record<BendCase, string> = { none: 'As written', lowercase: 'lower', uppercase: 'UPPER', capitalize: 'Title' }
const APPEARANCES: { value: Look['appearance']; label: string }[] = [
  { value: undefined, label: 'Site’s own' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]
const NEW_WASH: BendWash = { main: '#2f6b52', second: '#d9a441', amount: 0, flip: false, sparePhotos: true }

function Slider({ label, min, max, value, onChange }: { label: string; min: number; max: number; value: number; onChange: (value: number) => void }) {
  return (
    <label className="bend-line bend-slider">
      <span>{label}</span>
      <input type="range" aria-label={label} min={min} max={max} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  )
}

export function BendLook({ edit }: { edit: BendEdit }) {
  const { look } = edit.bend
  const set = (changes: Partial<Look>) => edit.change({ look: { ...look, ...changes } })
  const wash = look.wash ?? NEW_WASH
  const setWash = (changes: Partial<BendWash>) => set({ wash: { ...wash, ...changes } })
  const pickColour = (changes: Partial<BendWash>) => setWash({ amount: wash.amount || 0.5, follow: undefined, ...changes })
  const zoom = look.zoom ?? 100
  const setZoom = (percent: number) => set({ zoom: Math.min(ZOOM.max, Math.max(ZOOM.min, percent)) })
  const letterCase = look.case ?? 'none'
  const nearest = look.font?.fallbacks[0]
  return (
    <>
      <section className="bend-group">
        <span className="bend-label">Appearance</span>
        <div className="bend-seg small" role="radiogroup" aria-label="Appearance">
          {APPEARANCES.map((option) => (
            <button key={option.label} role="radio" aria-checked={look.appearance === option.value} className={cx(look.appearance === option.value && 'on')} onClick={() => set({ appearance: option.value })}>
              {option.label}
            </button>
          ))}
        </div>
      </section>
      <section className="bend-group">
        <span className="bend-label">Colour</span>
        <div className="bend-line">
          <input type="color" className="bend-swatch" aria-label="Main colour" value={wash.main} onChange={(event) => pickColour({ main: event.target.value })} />
          <input type="color" className="bend-swatch" aria-label="Second colour" value={wash.second} onChange={(event) => pickColour({ second: event.target.value })} />
          <label className="bend-amount">
            <span>Amount</span>
            <input type="range" aria-label="Amount" min={0} max={100} value={Math.round(wash.amount * 100)} onChange={(event) => setWash({ amount: Number(event.target.value) / 100 })} />
          </label>
        </div>
        <Switch label="Leave photos and video alone" on={wash.sparePhotos} onChange={(sparePhotos) => setWash({ sparePhotos })} />
        <Switch label="Flip light and dark" on={wash.flip} onChange={(flip) => setWash({ flip })} />
        <Switch
          label="Use the Space’s colours"
          on={!!wash.follow}
          onChange={(follow) => setWash(follow ? { follow: true, amount: wash.amount || 0.5 } : { follow: undefined })}
        />
        <Slider label="Brightness" min={50} max={150} value={Math.round((look.brightness ?? 1) * 100)} onChange={(percent) => set({ brightness: percent / 100 })} />
        <Slider label="Contrast" min={50} max={150} value={Math.round((look.contrast ?? 1) * 100)} onChange={(percent) => set({ contrast: percent / 100 })} />
      </section>
      <section className="bend-group">
        <span className="bend-label">Text</span>
        <div className="bend-line">
          <span className="bend-select">
            <select aria-label="Font" value={look.font?.family ?? ''} style={{ fontFamily: look.font?.family }} onChange={(event) => set({ font: fontWithFallbacks(event.target.value) })}>
              <option value="">Site’s own font</option>
              {look.font && !FONTS.some((font) => font.family === look.font?.family) && <option value={look.font.family}>{look.font.family}</option>}
              {FONTS.map((font) => (
                <option key={font.family} value={font.family}>
                  {font.family}
                </option>
              ))}
            </select>
            <Icon name="down" size={13} stroke={2.2} />
          </span>
          <div className="bend-stepper">
            <button className="icon-btn" title="Smaller text" disabled={zoom <= ZOOM.min} onClick={() => setZoom(zoom - ZOOM.step)}>
              <Icon name="minus" />
            </button>
            <output aria-label="Text size">{zoom}%</output>
            <button className="icon-btn" title="Larger text" disabled={zoom >= ZOOM.max} onClick={() => setZoom(zoom + ZOOM.step)}>
              <Icon name="plus" />
            </button>
          </div>
        </div>
        {look.font && nearest && (
          <span className="bend-sub">{isMac ? `On Windows this Bend uses ${nearest}, the nearest font there.` : `Where ${look.font.family} isn’t installed, this Bend uses ${nearest}.`}</span>
        )}
        <div className="bend-seg small" role="radiogroup" aria-label="Letter case">
          {BEND_CASES.map((option) => (
            <button key={option} role="radio" aria-checked={letterCase === option} className={cx(letterCase === option && 'on')} onClick={() => set({ case: option })}>
              {CASE_LABELS[option]}
            </button>
          ))}
        </div>
      </section>
    </>
  )
}
