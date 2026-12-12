// Draw with the panel's colors (--space, --panel, --text, --accent, --line) so pictures suit light and dark spaces.
import type { ReactNode } from 'react'
import logo from '../../../../build/icon.svg'
import { arc } from '../api'
import { Icon, type IconName } from '../icons'
import { SeaPicture, SeaStartPage, SeaStill, SeaTurnItOn } from './spotlight-sea'
import { AI_APPS_FACTS, AiApps } from './spotlight-agent'
import './spotlights.css'

export function MiniWindow({ tabs = 4, active = 0, children }: { tabs?: number; active?: number; children?: ReactNode }) {
  return (
    <div className="mini-window">
      <div className="mini-sidebar">
        {Array.from({ length: tabs }, (_, i) => (
          <i key={i} className={i === active ? 'on' : undefined} />
        ))}
      </div>
      <div className="mini-page">{children}</div>
    </div>
  )
}

function FloatingPlayer() {
  return (
    <div className="fp-scene">
      <MiniWindow active={-1}>
        <div className="fp-other">
          <i />
          <i />
          <i />
          <i />
        </div>
      </MiniWindow>
      <span className="fp-tab" />
      <div className="fp-video">
        <span className="fp-play" />
      </div>
    </div>
  )
}

function Canvases() {
  return (
    <div className="cv-scene">
      <MiniWindow active={1}>
        <div className="cv-page">
          <i />
          <span className="cv-photo" />
          <i />
          <i />
        </div>
      </MiniWindow>
      <span className="cv-pick" />
      <div className="cv-board">
        <i />
        <span className="cv-pin" />
        <span className="cv-pin" />
      </div>
      <span className="cv-card" />
    </div>
  )
}

function CanvasNotes() {
  return (
    <div className="cn-scene">
      <div className="cn-note">
        <b />
        <span className="cn-line cn-ticked" />
        <span className="cn-line cn-ticking" />
        <span className="cn-line" />
      </div>
      <div className="cn-note cn-list">
        <b />
        <span className="cn-line" />
        <span className="cn-line" />
        <span className="cn-line cn-link" />
      </div>
    </div>
  )
}

function TrafficControl() {
  return (
    <div className="tc-scene">
      <div className="tc-app">
        <i />
        <i />
        <span className="tc-chip" />
        <i />
      </div>
      <div className="mini-window tc-window">
        <div className="mini-sidebar">
          <span className="tc-tab" />
          <i />
          <i />
          <i />
          <span className="tc-spaces">
            <b />
            <b />
            <b />
          </span>
        </div>
        <div className="mini-page">
          <div className="tc-page">
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
      <span className="tc-link" />
    </div>
  )
}

function LiveFolders() {
  return (
    <div className="lf-scene">
      <div className="lf-source">
        <b />
        <i />
        <i />
        <i />
      </div>
      <div className="mini-window lf-window">
        <div className="mini-sidebar">
          <i />
          <span className="lf-folder" />
          <span className="lf-item" />
          <span className="lf-item second" />
          <span className="lf-item third" />
          <i />
        </div>
        <div className="mini-page">
          <div className="lf-page">
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
    </div>
  )
}

const SYNCED_PAGES = ['github.com/yenebeb/yarc', 'en.wikipedia.org/wiki/WebDAV', 'news.ycombinator.com']
const SEALED_FILES = ['9f2c41d07ab35e88c1f6', '04be7719e3c2a6f05d2b', 'c7a0153b9e48d2f61a70']

function HistoryList({ rows }: { rows: string[] }) {
  return (
    <ul>
      {rows.map((row) => (
        <li key={row}>
          <span>{row}</span>
        </li>
      ))}
    </ul>
  )
}

function PasswordGate({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="hs-gate">
      <header>
        <b>
          <Icon name={icon} size={18} stroke={2.2} />
        </b>
        {children}
      </header>
      <ul>
        {SYNCED_PAGES.map((page) => (
          <li key={page}>
            <span className="hs-then" />
          </li>
        ))}
      </ul>
    </div>
  )
}

function HistoryStage({ icon, title, subtitle, rows, sealed }: { icon: IconName; title: string; subtitle: string; rows: string[]; sealed?: boolean }) {
  return (
    <section className={sealed ? 'hs-stage hs-sealed' : 'hs-stage'}>
      <header>
        <Icon name={icon} size={28} />
        <h4>{title}</h4>
        <p>{subtitle}</p>
      </header>
      <HistoryList rows={rows} />
    </section>
  )
}

function HistorySyncFlow() {
  return (
    <div className="hs-flow">
      <HistoryStage icon="screen" title="This computer" subtitle="Your history, as you browsed it" rows={SYNCED_PAGES} />
      <PasswordGate icon="lock">
        Sealed with
        <br />
        your password
      </PasswordGate>
      <HistoryStage icon="folder" title="A place you own" subtitle="It only ever sees this" rows={SEALED_FILES} sealed />
      <PasswordGate icon="unlock">
        Opened with
        <br />
        the same one
      </PasswordGate>
      <HistoryStage icon="screen" title="Your other computer" subtitle="Same password, same history" rows={SYNCED_PAGES} />
    </div>
  )
}

export type FactSpec = {
  title: string
  steps?: readonly string[]
  places?: readonly { icon: IconName; name: string }[]
  readers?: readonly { who: string; canRead: boolean }[]
  note?: string
  action?: { label: string; command: string }
}

function FactCard({ spec }: { spec: FactSpec }) {
  return (
    <section className="hs-fact">
      <h4>{spec.title}</h4>
      {spec.steps && (
        <ol className="hs-numbered">
          {spec.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {spec.places && (
        <ul className="hs-places">
          {spec.places.map(({ icon, name }) => (
            <li key={name}>
              <Icon name={icon} size={18} stroke={2} />
              {name}
            </li>
          ))}
        </ul>
      )}
      {spec.readers && (
        <ul className="hs-readers">
          {spec.readers.map(({ who, canRead }) => (
            <li key={who} className={canRead ? 'hs-can-read' : undefined}>
              <b>
                <Icon name={canRead ? 'lock' : 'x'} size={canRead ? 17 : 14} stroke={2.2} />
              </b>
              {who}
            </li>
          ))}
        </ul>
      )}
      {spec.note && <p>{spec.note}</p>}
      {spec.action && (
        <button className="hs-try" onPointerDown={(event) => event.stopPropagation()} onClick={() => void arc.canvasSpotlightAction(spec.action!.command)}>
          {spec.action.label}
        </button>
      )}
    </section>
  )
}

function HistorySync() {
  return (
    <>
      <HistorySyncFlow />
      <HistorySyncSmall />
    </>
  )
}

function HistorySyncSmall() {
  return (
    <div className="hs-scene">
      <div className="hs-computer">
        <b />
        <i />
        <i />
        <i />
      </div>
      <span className="hs-wire" />
      <div className="hs-place">
        <span className="hs-lock" />
        <i />
        <i />
      </div>
      <span className="hs-wire second" />
      <div className="hs-computer second">
        <b />
        <i />
        <i />
        <i />
      </div>
    </div>
  )
}

function SyncedSidebar({ arriving }: { arriving?: boolean }) {
  return (
    <div className={arriving ? 'ss-sidebar arriving' : 'ss-sidebar'}>
      <div className="ss-favorites">
        <i />
        <i />
        <i />
        <i />
      </div>
      <b />
      <b />
      <b className="ss-new" />
      <div className="ss-spaces">
        <i />
        <i />
        <i />
      </div>
    </div>
  )
}

function SpacesSync() {
  return (
    <div className="ss-scene">
      <SyncedSidebar />
      <span className="ss-link">
        <b>
          <Icon name="lock" size={17} stroke={2.2} />
        </b>
      </span>
      <SyncedSidebar arriving />
    </div>
  )
}

const BENT_STEP_BY_STEP: { icon: IconName; change: string; result: string }[] = [
  { icon: 'bolt', change: 'Zap', result: 'The sign-up box is gone' },
  { icon: 'text', change: 'Text', result: 'Charter, a size larger' },
  { icon: 'sun', change: 'Colour', result: 'Washed in your Space’s colours' }
]
const ZAP_CHOICES = ['Zap', 'Zap all 3 like this', 'Blur', 'Restyle…']

function BendsPlay() {
  return (
    <div className="bn-play">
      <article className="bn-site">
        <nav>
          <b>Trailhead</b>
          <span>Stories</span>
          <span>Photos</span>
          <span>Gear</span>
        </nav>
        <small>STORY · 6 MIN</small>
        <h4>Golden hour on the Tagus</h4>
        <p>Take the last ferry before sunset and stand at the stern. For ten minutes the whole city turns the colour of toast.</p>
        <aside className="bn-nag">
          <b>Get Trailhead in your inbox</b>
          <span>Sign up</span>
          <div className="bn-pick">
            <ul>
              {ZAP_CHOICES.map((choice) => (
                <li key={choice}>{choice}</li>
              ))}
            </ul>
            <Icon name="pointer" size={22} />
          </div>
        </aside>
        <p>On the south bank the cranes go quiet first, then the bridge lights come on.</p>
        <i className="bn-photo" />
      </article>
      <section className="bn-editor">
        <header>
          <b>
            <Icon name="bend" size={24} stroke={2.2} />
          </b>
          <strong>Calm Trailhead</strong>
          <span>A Bend for trailhead.test</span>
        </header>
        <ol>
          {BENT_STEP_BY_STEP.map(({ icon, change, result }) => (
            <li key={change}>
              <b>
                <Icon name={icon} size={18} stroke={2.2} />
              </b>
              <strong>{change}</strong>
              <span>{result}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

function BendsSmall() {
  return (
    <div className="bn-scene">
      <MiniWindow active={1}>
        <div className="bn-mini">
          <b />
          <i />
          <i />
          <div className="bn-nag">
            <div className="bn-pick" />
          </div>
          <i />
          <i />
        </div>
      </MiniWindow>
    </div>
  )
}

function Bends() {
  return (
    <>
      <BendsPlay />
      <BendsSmall />
    </>
  )
}

const FACTS: Record<string, FactSpec> = {
  ...AI_APPS_FACTS,
  'bends-make-one': {
    title: 'Make one',
    steps: ['Open the site to change', 'Click Bend in its address field', 'Change its look, zap clutter', 'It’s saved as you go'],
    action: { label: 'Bend This Site', command: 'bendSite' }
  },
  'bends-what-changes': {
    title: 'What a Bend can change',
    places: [
      { icon: 'bolt', name: 'Hide or blur' },
      { icon: 'sun', name: 'Colours' },
      { icon: 'text', name: 'Font and size' },
      { icon: 'code', name: 'Your own styles' }
    ],
    note: 'Also light or dark and letter case, each for the sites and Spaces you pick.'
  },
  'bends-from-arc': {
    title: 'Coming from Arc?',
    steps: ['Open Settings', 'Choose Import & Export', 'Bring Boosts from Arc…', 'Pick the ones to keep'],
    note: 'Zaps, fonts and styles come over as they were; colours come close.'
  },
  'history-sync-turn-it-on': {
    title: 'Turn it on',
    steps: ['Open Settings and choose Sync', 'Pick where the files live', 'Choose a sync password', 'Repeat on your other computer'],
    action: { label: 'Set Up Sync', command: 'historySync' }
  },
  'history-sync-places': {
    title: 'Where it can live',
    places: [
      { icon: 'cloud', name: 'iCloud Drive' },
      { icon: 'folder', name: 'A synced folder' },
      { icon: 'server', name: 'Your own server' },
      { icon: 'nearby', name: 'Nearby computers' }
    ],
    note: 'Your own server is any WebDAV address. Nearby is experimental.'
  },
  'history-sync-who-can-read-it': {
    title: 'Who can read it',
    readers: [
      { who: 'Not YARC: no account, no server', canRead: false },
      { who: 'Not the place you store it', canRead: false },
      { who: 'Only you, with your password', canRead: true }
    ]
  }
}

const PICTURES: Record<string, () => ReactNode> = {
  sea: SeaPicture,
  'sea-turn-it-on': SeaTurnItOn,
  'sea-start-page': SeaStartPage,
  'sea-still': SeaStill,
  'ai-apps': AiApps,
  bends: Bends,
  'spaces-sync': SpacesSync,
  'history-sync': HistorySync,
  'canvas-notes': CanvasNotes,
  'live-folders': LiveFolders,
  'traffic-control': TrafficControl,
  canvases: Canvases,
  'floating-player': FloatingPlayer
}

export function SpotlightPicture({ id }: { id: string }) {
  const fact = FACTS[id]
  const draw = PICTURES[id]
  const hasButton = id === 'sea-turn-it-on' || Boolean(fact?.action)
  return (
    <div className="spotlight-picture" aria-hidden={!hasButton}>
      {fact ? <FactCard spec={fact} /> : draw ? draw() : <img className="logo" src={logo} alt="" />}
    </div>
  )
}
