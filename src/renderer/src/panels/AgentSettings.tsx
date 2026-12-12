import { lazy, Suspense } from 'react'
import { AGENT_LEVELS } from '../../../shared/agent'
import type { AppState, Space } from '../../../shared/types'
import { dispatch } from '../api'
import { Icon } from '../icons'
import { Group, patch, Row, ToggleRow } from './settings-controls'

const ProviderSetupContent = lazy(() => import('../work/ProviderSetupModal').then((m) => ({ default: m.ProviderSetupContent })))

const AGENT_RISKS = [
  'What a page says reaches the AI app, and a page can try to steer it (prompt injection). Only share spaces whose pages you’d show the app.',
  'An app that may act in a space can use every site that space’s profile is signed in to: your mail, your bank. Use a separate profile for AI work.',
  'YARC asks before the app goes to a new site after reading your pages, types a password, or sends most forms. Not every one: a page can submit later than YARC watches, or pass on what the app typed, so only let it go to sites you trust.',
  'Anything running as you on this computer can read the token, as it can read the rest of YARC’s files. Stop or turn this off when you’re not using it.'
]

export function AgentSettings({ state }: { state: AppState }) {
  const settings = state.settings
  const connect = state.agentConnect
  return (
    <>
      <p className="set-note">
        AI apps on this computer, like Claude Code, Cursor or Codex, can read and use the tabs of the spaces you choose, and your Bends. They connect
        over MCP to YARC itself, on this computer only.
      </p>
      <div className="set-risks" role="note">
        <strong>
          <Icon name="warning" size={15} stroke={2} /> Know the risks before you turn this on
        </strong>
        <ul>
          {AGENT_RISKS.map((risk) => (
            <li key={risk}>{risk}</li>
          ))}
        </ul>
      </div>
      <Group>
        <ToggleRow title="Let AI apps use YARC" hint="Stays enabled across restarts until you turn it off or click Stop. Listens on 127.0.0.1 only." checked={settings.agentControl} onChange={(on) => patch({ agentControl: on })} />
        {settings.agentControl && (
          <>
            <Row title="Connect" hint={connect?.error ?? `Copies the command that adds YARC to Claude Code. Other apps take ${connect?.address ?? 'the same address'} with the same Authorization header.`}>
              {connect?.listening && (
                <button className="btn primary" onClick={() => dispatch({ type: 'agentCopyCommand' })}>
                  Copy Command
                </button>
              )}
              <button className="btn" title="Apps using the old token are cut off" onClick={() => dispatch({ type: 'agentNewToken' })}>
                New Token
              </button>
            </Row>
            {connect?.listening && <code className="set-command">claude mcp add --transport http yarc {connect.address} --header "Authorization: Bearer ••••••••"</code>}
            <Row title="Port" hint="On 127.0.0.1. Change it if another app uses it.">
              <input
                className="text-input set-port"
                aria-label="Port"
                inputMode="numeric"
                defaultValue={settings.agentPort}
                onBlur={(event) => patch({ agentPort: Number(event.target.value) })}
              />
            </Row>
          </>
        )}
      </Group>
      <Group title="What AI apps can do">
        {state.spaces.map((space) => (
          <SpaceAccessRow key={space.id} space={space} />
        ))}
      </Group>
      <p className="set-note">
        Read: list tabs, read pages, take screenshots. Act: also open tabs, go to pages, click and type. YARC asks you first when an app would send data to
        a site, go to a new site after reading your pages, or type into a password or card field. An app that may act can use every site this space’s
        profile is signed in to. Favorites are never shared; history only for a profile whose every space is shared.
      </p>
      <Group title="Work Canvas AI Providers">
        <div className="set-provider-setup" data-testid="settings-work-providers">
          <Suspense fallback={null}>
            <ProviderSetupContent variant="embedded" />
          </Suspense>
        </div>
      </Group>
    </>
  )
}

function SpaceAccessRow({ space }: { space: Space }) {
  const level = space.agentAccess ?? ''
  return (
    <Row title={`${space.emoji ? `${space.emoji} ` : ''}${space.name}`}>
      <div className="set-seg" role="radiogroup" aria-label={`AI apps in ${space.name}`}>
        {AGENT_LEVELS.map(({ value, label }) => (
          <button key={label} role="radio" aria-checked={level === value} className={level === value ? 'on' : ''} onClick={() => dispatch({ type: 'updateSpace', id: space.id, agentAccess: value })}>
            {label}
          </button>
        ))}
      </div>
    </Row>
  )
}
