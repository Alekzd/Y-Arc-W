import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { cx, dispatch, isMac } from '../api'
import { Icon, type IconName } from '../icons'
import './panels.css'
import './canvas-create.css'

type CreateMode = 'board' | 'work'

const MODES: { id: CreateMode; title: string; description: string; icon: IconName; placeholder: string }[] = [
  {
    id: 'board',
    title: 'Interactive Board',
    description: 'Visual canvas with notes, captures, live cards, and interactive AI chat.',
    icon: 'boardChat',
    placeholder: 'Untitled Board'
  },
  {
    id: 'work',
    title: 'Agent Workspace',
    description: 'Realtime multi-worker agent progress, live browser tasks, and structured outputs.',
    icon: 'agentFlow',
    placeholder: 'Untitled Agent Workspace'
  }
]

export function CanvasCreateModal({ close, incognito = false }: { close: () => void; incognito?: boolean }) {
  const [mode, setMode] = useState<CreateMode>(incognito ? 'work' : 'board')
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close])

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    const cleanTitle = title.trim() || undefined
    const cleanPrompt = prompt.trim() || undefined
    const effectiveMode: CreateMode = incognito ? 'work' : mode
    if (effectiveMode === 'board') {
      dispatch({ type: 'createCanvas', name: cleanTitle, initialPrompt: cleanPrompt })
    } else {
      dispatch({ type: 'workCreate', title: cleanTitle, initialPrompt: cleanPrompt })
    }
  }

  const onPromptKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      submit()
    }
  }

  const selectedMode = MODES.find((item) => item.id === mode) ?? MODES[0]

  return (
    <section
      className="panel sheet canvas-create-modal"
      role="dialog"
      aria-modal="true"
      aria-label="New Workspace"
      data-testid="canvas-create-modal"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <form className="contents" onSubmit={submit}>
        <header>
          <Icon name={selectedMode.icon} size={18} />
          <span>New Workspace</span>
          <span className="spacer" />
          <button type="button" className="icon-btn" title="Cancel" aria-label="Cancel" onClick={close}>
            <Icon name="x" />
          </button>
        </header>

        <div className="body">
          <div className="canvas-create-modes" role="radiogroup" aria-label="Workspace mode">
            {MODES.map((option) => {
              const disabled = incognito && option.id === 'board'
              const selected = !disabled && mode === option.id
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={disabled}
                  title={disabled ? 'Interactive Boards are not available in incognito windows' : undefined}
                  style={disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
                  className={cx('canvas-create-card', selected && 'selected', disabled && 'disabled')}
                  data-testid={`canvas-create-mode-${option.id}`}
                  onClick={() => {
                    if (!disabled) setMode(option.id)
                  }}
                >
                  <div className="canvas-create-card-top">
                    <span className="canvas-create-card-icon">
                      <Icon name={option.icon} size={16} />
                    </span>
                    <span className="canvas-create-card-title">{option.title}</span>
                  </div>
                  <p className="canvas-create-card-desc">{option.description}</p>
                  {disabled ? <span className="canvas-create-hint">Not available in incognito windows</span> : null}
                </button>
              )
            })}
          </div>

          <label className="canvas-create-field">
            <span className="canvas-create-field-label">Title</span>
            <input
              className="text-input"
              autoFocus
              placeholder={selectedMode.placeholder}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          <label className="canvas-create-field">
            <span className="canvas-create-field-label">
              <span>Initial Prompt</span>
              <span className="canvas-create-hint">{isMac ? 'Cmd+Enter' : 'Ctrl+Enter'} to create</span>
            </span>
            <textarea
              className="text-input canvas-create-textarea"
              placeholder="Describe what you want to explore or run (optional)..."
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={onPromptKeyDown}
            />
          </label>

          <div className="actions canvas-create-actions">
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn primary" data-testid="canvas-create-submit">
              Create
            </button>
          </div>
        </div>
      </form>
    </section>
  )
}
