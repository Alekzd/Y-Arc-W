import { useMemo, type CSSProperties } from 'react'
import type { SeaPhase } from '../../../shared/chrome-theme'
import { DISCS, SEA_DRAWN_HEIGHT, STAR_STAGGER_SECONDS, STARS, WAVES, wavePath, wavePhase, type SeaTime } from '../../../shared/sea'
import './sea.css'

const percent = (value: number) => `${value}%`
const WAVE_PATHS = WAVES.map(wavePath)

/** `water` and `sky` tint a space's own sea; without them it keeps the time of day's colours. */
export function Sea({ time, phase, moving, water, sky }: { time?: SeaTime; phase?: SeaPhase; moving: boolean; water?: string; sky?: string }) {
  const activeTime: SeaTime = phase ?? time ?? 'sunrise'
  const phases = useMemo(() => WAVES.map((wave) => wavePhase(wave.periodSeconds)), [])
  const disc = DISCS[activeTime]
  const tints = { '--water-tint': water, '--sky-tint': sky } as CSSProperties
  return (
    <div className="sea" data-time={activeTime} data-moving={moving || undefined} data-water={water ? '' : undefined} data-sky={sky ? '' : undefined} style={tints} aria-hidden="true">
      {activeTime !== 'sunrise'
        ? STARS.map(([left, top], index) => (
            <span key={index} className="sea-star" style={{ left: percent(left), top: percent(top), animationDelay: `${(index % 5) * STAR_STAGGER_SECONDS}s` }} />
          ))
        : null}
      <span className="sea-disc" style={{ left: percent(disc.centerX), top: percent(disc.centerY), width: disc.size, height: disc.size }} />
      {WAVES.map((wave, index) => (
        <svg
          key={index}
          className="sea-wave"
          style={{ top: percent(wave.top), height: percent((wave.depth / SEA_DRAWN_HEIGHT) * 100), animationDuration: `${wave.periodSeconds}s`, animationDelay: phases[index] }}
          viewBox={`0 0 2560 ${wave.depth}`}
          preserveAspectRatio="none"
        >
          <path d={WAVE_PATHS[index]} />
        </svg>
      ))}
    </div>
  )
}
