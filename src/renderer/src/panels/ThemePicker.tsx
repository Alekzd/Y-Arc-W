import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import type { ChromeStyle } from '../../../shared/bookmarks'
import {
  resolveSpaceChromeTheme,
  type ChromeGradientKind,
  type SeaPhase
} from '../../../shared/chrome-theme'
import {
  applyHarmony,
  chromeThemeToDraft,
  colorFromCanvasPoint,
  draftToChromeTheme,
  HARMONY_MODES,
  pointFromHexColor,
  type HarmonyMode,
  type ThemeDot,
  type ThemePickerDraft
} from '../../../shared/theme-picker'
import type { AppState, ID, Space } from '../../../shared/types'
import { activeSpace, cx, dispatch } from '../api'
import { Icon } from '../icons'
import './theme-picker.css'

type AppearanceOption = { value: '' | 'light' | 'dark'; label: string; icon: 'sparkle' | 'sun' | 'moon' }

const APPEARANCE_OPTIONS: readonly AppearanceOption[] = [
  { value: '', label: 'Auto', icon: 'sparkle' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' }
]

const SWATCH_PAGES: readonly (readonly string[])[] = [
  ['#000000', '#0b0b0e', '#141418', '#332b54', '#1d3b38', '#1a364d', '#4f2c3c', '#573222', '#263345'],
  ['#b85d6c', '#c47d4e', '#b59a4a', '#3e8f6b', '#357d8a', '#4f70b8', '#6c63b8', '#9460a8', '#b05d88'],
  ['#e8b4bc', '#ecc3a4', '#ebe0a8', '#a8d9be', '#9fd4d0', '#aac8eb', '#b9bef0', '#d1bbf0', '#e8bad4'],
  ['#000000', '#09090b', '#121216', '#1c1c22', '#282830', '#3d3d47', '#686875', '#a6a6b2', '#e8e8ee']
]

const MAX_DOTS = 3
const MIN_DOTS = 0
const SAVE_DEBOUNCE_MS = 200

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function buildSineWavePath(minX: number, maxX: number, centerY: number, amplitude: number, omega: number, originX: number): string {
  const step = 2
  const parts: string[] = []
  for (let x = minX; x <= maxX; x += step) {
    const y = centerY + Math.sin((x - originX) * omega) * amplitude
    parts.push(`${x === minX ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
  }
  if (maxX > minX && (maxX - minX) % step !== 0) {
    const y = centerY + Math.sin((maxX - originX) * omega) * amplitude
    parts.push(`L${maxX.toFixed(1)} ${y.toFixed(1)}`)
  }
  return parts.join(' ')
}

function nextDotId(): string {
  return `dot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function systemPrefersDark(): boolean {
  return typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : false
}

function buildInitialDraft(targetSpace: Space, chromeStyle: ChromeStyle, darkMode: boolean): ThemePickerDraft {
  if (chromeStyle === 'charcoal') {
    const base = chromeThemeToDraft(targetSpace, 'charcoal', darkMode)
    return {
      ...base,
      chromeStyle: 'charcoal',
      gradientKind: 'solid',
      dots: [],
      packId: undefined
    }
  }
  const base = chromeThemeToDraft(targetSpace, 'space', darkMode)
  return {
    ...base,
    chromeStyle: 'space',
    gradientKind: base.dots.length <= 1 ? 'solid' : 'linear',
    packId: undefined
  }
}

export function ThemePicker({ state, spaceId, close }: { state: AppState; spaceId?: ID; close: () => void }) {
  const targetSpace = useMemo(
    () => (spaceId ? state.spaces.find((s) => s.id === spaceId) : undefined) ?? activeSpace(state),
    [state, spaceId]
  )

  const initialRef = useRef<{
    spaceId: ID
    color: string
    seaPhase: SeaPhase | ''
    background: string
  }>({
    spaceId: targetSpace.id,
    color: targetSpace.color,
    seaPhase: targetSpace.seaPhase ?? '',
    background: targetSpace.background ?? ''
  })

  const [isSystemDark, setIsSystemDark] = useState(systemPrefersDark)
  const [draft, setDraft] = useState<ThemePickerDraft>(() => {
    const settingsDark =
      state.settings.theme === 'dark' ? true : state.settings.theme === 'light' ? false : systemPrefersDark()
    const initialDark = targetSpace.appearance ? targetSpace.appearance === 'dark' : settingsDark
    return buildInitialDraft(targetSpace, (state.settings.chromeStyle ?? 'charcoal') as ChromeStyle, initialDark)
  })
  const [selectedDotId, setSelectedDotId] = useState<string>(() => draft.dots[0]?.id ?? '')
  const [harmonyMode, setHarmonyMode] = useState<HarmonyMode>('complementary')
  const [carouselPage, setCarouselPage] = useState(0)

  const [isDragging, setIsDragging] = useState(false)
  const pickerRef = useRef<HTMLElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const firstControlRef = useRef<HTMLButtonElement>(null)
  const draggingDotRef = useRef<string | undefined>(undefined)
  const movedRef = useRef(false)
  const previewRafRef = useRef<number | undefined>(undefined)
  const saveTimerRef = useRef<number | undefined>(undefined)
  const dirtyRef = useRef(false)
  const latestDraftRef = useRef(draft)
  latestDraftRef.current = draft

  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setIsSystemDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const cancelPreviewRaf = useCallback(() => {
    if (previewRafRef.current !== undefined) {
      cancelAnimationFrame(previewRafRef.current)
      previewRafRef.current = undefined
    }
  }, [])

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== undefined) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = undefined
    }
  }, [])

  const sendPreview = useCallback((nextDraft: ThemePickerDraft) => {
    if (nextDraft.dots.length === 0) {
      dispatch({
        type: 'previewSpaceColors',
        spaceId: initialRef.current.spaceId,
        color: initialRef.current.color,
        color2: undefined,
        chromeTheme: null,
        seaPhase: initialRef.current.seaPhase,
        ...(initialRef.current.background === 'sea' ? { background: '' } : {}),
        appearance: nextDraft.appearance ?? '',
        chromeStyle: 'charcoal'
      })
      return
    }
    const normalized: ThemePickerDraft = {
      ...nextDraft,
      chromeStyle: 'space',
      gradientKind: nextDraft.dots.length === 1 ? 'solid' : 'linear',
      packId: undefined
    }
    const chromeTheme = draftToChromeTheme(normalized)
    dispatch({
      type: 'previewSpaceColors',
      spaceId: initialRef.current.spaceId,
      color: normalized.dots[0].color,
      color2: normalized.dots[1]?.color,
      chromeTheme,
      seaPhase: initialRef.current.seaPhase,
      ...(initialRef.current.background === 'sea' ? { background: '' } : {}),
      appearance: normalized.appearance ?? '',
      chromeStyle: 'space'
    })
  }, [])

  const dispatchUpdateSpace = useCallback((nextDraft: ThemePickerDraft) => {
    if (nextDraft.dots.length === 0) {
      dispatch({
        type: 'updateSpace',
        id: initialRef.current.spaceId,
        color: initialRef.current.color,
        color2: '',
        appearance: nextDraft.appearance ?? '',
        ...(initialRef.current.background === 'sea' ? { background: '' } : {}),
        chromeTheme: null,
        chromeStyle: 'charcoal'
      })
      return
    }
    const normalized: ThemePickerDraft = {
      ...nextDraft,
      chromeStyle: 'space',
      gradientKind: nextDraft.dots.length === 1 ? 'solid' : 'linear',
      packId: undefined
    }
    const chromeTheme = draftToChromeTheme(normalized)
    dispatch({
      type: 'updateSpace',
      id: initialRef.current.spaceId,
      color: normalized.dots[0].color,
      color2: normalized.dots[1]?.color ?? '',
      appearance: normalized.appearance ?? '',
      ...(initialRef.current.background === 'sea' ? { background: '' } : {}),
      chromeTheme,
      chromeStyle: 'space'
    })
  }, [])

  const flushSave = useCallback(() => {
    cancelPreviewRaf()
    clearSaveTimer()
    if (!dirtyRef.current) return
    dirtyRef.current = false
    dispatchUpdateSpace(latestDraftRef.current)
  }, [cancelPreviewRaf, clearSaveTimer, dispatchUpdateSpace])

  const schedulePreview = useCallback(
    (nextDraft: ThemePickerDraft) => {
      latestDraftRef.current = nextDraft
      if (previewRafRef.current !== undefined) return
      previewRafRef.current = requestAnimationFrame(() => {
        previewRafRef.current = undefined
        sendPreview(latestDraftRef.current)
      })
    },
    [sendPreview]
  )

  const scheduleSave = useCallback(
    (nextDraft: ThemePickerDraft) => {
      latestDraftRef.current = nextDraft
      dirtyRef.current = true
      clearSaveTimer()
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = undefined
        if (!dirtyRef.current) return
        dirtyRef.current = false
        dispatchUpdateSpace(latestDraftRef.current)
      }, SAVE_DEBOUNCE_MS)
    },
    [clearSaveTimer, dispatchUpdateSpace]
  )

  const commitDraftImmediate = useCallback(
    (nextDraft: ThemePickerDraft, persistNow = true) => {
      cancelPreviewRaf()
      latestDraftRef.current = nextDraft
      setDraft(nextDraft)
      if (persistNow) {
        clearSaveTimer()
        dirtyRef.current = false
        dispatchUpdateSpace(nextDraft)
      } else {
        sendPreview(nextDraft)
        scheduleSave(nextDraft)
      }
    },
    [cancelPreviewRaf, clearSaveTimer, dispatchUpdateSpace, scheduleSave, sendPreview]
  )

  const commitDraftRaf = useCallback(
    (nextDraft: ThemePickerDraft) => {
      setDraft(nextDraft)
      schedulePreview(nextDraft)
      scheduleSave(nextDraft)
    },
    [schedulePreview, scheduleSave]
  )

  useEffect(() => {
    firstControlRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      flushSave()
      close()
    }
    const onPointerDownOutside = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null
      if (pickerRef.current && target && !pickerRef.current.contains(target)) {
        flushSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDownOutside, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDownOutside, true)
      flushSave()
    }
  }, [close, flushSave])

  const totalPages = SWATCH_PAGES.length
  const activePage = Math.min(carouselPage, totalPages - 1)
  const settingsDark = state.settings.theme === 'dark' ? true : state.settings.theme === 'light' ? false : isSystemDark
  const darkMode = draft.appearance ? draft.appearance === 'dark' : settingsDark
  const selectedDot = draft.dots.find((d: ThemeDot) => d.id === selectedDotId) ?? draft.dots[0]

  const { canvasStyle, canvasDark } = useMemo<{ canvasStyle: CSSProperties; canvasDark: boolean }>(() => {
    if (draft.dots.length === 0) {
      const base = darkMode ? '#09090b' : '#ebecf0'
      return {
        canvasDark: darkMode,
        canvasStyle: {
          '--tp-angle': '160deg',
          '--tp-c0': base,
          '--tp-c1': base,
          '--tp-c2': base,
          '--tp-p0': '0%',
          '--tp-p1': '50%',
          '--tp-p2': '100%',
          '--tp-canvas-ink': darkMode ? '#f1eff6' : '#1d1b22'
        } as CSSProperties
      }
    }
    const normalized: ThemePickerDraft = {
      ...draft,
      chromeStyle: 'space',
      gradientKind: draft.dots.length === 1 ? 'solid' : 'linear',
      packId: undefined
    }
    const chromeTheme = draftToChromeTheme(normalized)
    const resolved = resolveSpaceChromeTheme(
      {
        color: normalized.dots[0].color,
        color2: normalized.dots[1]?.color,
        appearance: normalized.appearance || undefined,
        chromeTheme
      },
      'space',
      darkMode
    )
    const isCanvasDark = resolved.appearance === 'dark'
    return {
      canvasDark: isCanvasDark,
      canvasStyle: {
        '--tp-angle': resolved.cssVars['--sg-angle'],
        '--tp-c0': resolved.cssVars['--sg-c0'],
        '--tp-c1': resolved.cssVars['--sg-c1'],
        '--tp-c2': resolved.cssVars['--sg-c2'],
        '--tp-p0': resolved.cssVars['--sg-p0'],
        '--tp-p1': resolved.cssVars['--sg-p1'],
        '--tp-p2': resolved.cssVars['--sg-p2'],
        '--tp-canvas-ink': isCanvasDark ? '#f1eff6' : '#1d1b22'
      } as CSSProperties
    }
  }, [draft, darkMode])

  const pointFromPointer = (clientX: number, clientY: number): { x: number; y: number } | undefined => {
    const el = canvasRef.current
    if (!el) return undefined
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return undefined
    return {
      x: clamp((clientX - rect.left) / rect.width, 0, 1),
      y: clamp((clientY - rect.top) / rect.height, 0, 1)
    }
  }

  const updateDotAtPoint = (dotId: string, x: number, y: number, immediate = false) => {
    const cur = latestDraftRef.current
    const color = colorFromCanvasPoint(x, y, cur.appearance ? cur.appearance === 'dark' : settingsDark)
    const dots = cur.dots.map((dot: ThemeDot) => (dot.id === dotId ? { ...dot, x, y, color } : dot))
    const nextDraft: ThemePickerDraft = {
      ...cur,
      chromeStyle: 'space',
      gradientKind: dots.length <= 1 ? 'solid' : 'linear',
      packId: undefined,
      dots
    }
    if (immediate) commitDraftImmediate(nextDraft, true)
    else commitDraftRaf(nextDraft)
  }

  const handleCanvasPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const pt = pointFromPointer(event.clientX, event.clientY)
    if (!pt) return
    event.currentTarget.setPointerCapture(event.pointerId)

    const cur = latestDraftRef.current
    const color = colorFromCanvasPoint(pt.x, pt.y, darkMode)
    if (cur.dots.length < MAX_DOTS) {
      const id = nextDotId()
      const nextDots: ThemeDot[] = [...cur.dots, { id, color, x: pt.x, y: pt.y }]
      const nextKind: ChromeGradientKind = nextDots.length <= 1 ? 'solid' : 'linear'
      draggingDotRef.current = id
      movedRef.current = true
      setIsDragging(true)
      setSelectedDotId(id)
      commitDraftImmediate(
        {
          ...cur,
          chromeStyle: 'space',
          packId: undefined,
          gradientKind: nextKind,
          dots: nextDots
        },
        false
      )
    } else if (selectedDot) {
      draggingDotRef.current = selectedDot.id
      movedRef.current = true
      setIsDragging(true)
      const dots = cur.dots.map((dot: ThemeDot) => (dot.id === selectedDot.id ? { ...dot, x: pt.x, y: pt.y, color } : dot))
      commitDraftImmediate(
        {
          ...cur,
          chromeStyle: 'space',
          gradientKind: dots.length <= 1 ? 'solid' : 'linear',
          packId: undefined,
          dots
        },
        false
      )
    }
  }

  const handleCanvasPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const activeId = draggingDotRef.current
    if (!activeId) return
    const pt = pointFromPointer(event.clientX, event.clientY)
    if (!pt) return
    movedRef.current = true
    updateDotAtPoint(activeId, pt.x, pt.y, false)
  }

  const endCanvasDrag = () => {
    if (!draggingDotRef.current) return
    draggingDotRef.current = undefined
    setIsDragging(false)
    if (!movedRef.current) return
    movedRef.current = false
    flushSave()
  }

  const handleDotPointerDown = (dotId: string, event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    draggingDotRef.current = dotId
    movedRef.current = false
    setIsDragging(true)
    setSelectedDotId(dotId)
  }

  const handleDotPointerMove = (dotId: string, event: PointerEvent<HTMLButtonElement>) => {
    if (draggingDotRef.current !== dotId) return
    const pt = pointFromPointer(event.clientX, event.clientY)
    if (!pt) return
    movedRef.current = true
    updateDotAtPoint(dotId, pt.x, pt.y, false)
  }

  const handleDotKeyDown = (dot: ThemeDot, event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? 0.08 : 0.03
    let dx = 0
    let dy = 0
    if (event.key === 'ArrowLeft') dx = -step
    else if (event.key === 'ArrowRight') dx = step
    else if (event.key === 'ArrowUp') dy = -step
    else if (event.key === 'ArrowDown') dy = step
    else return
    event.preventDefault()
    updateDotAtPoint(dot.id, clamp(dot.x + dx, 0, 1), clamp(dot.y + dy, 0, 1), true)
  }

  const addColorDot = () => {
    const cur = latestDraftRef.current
    if (cur.dots.length >= MAX_DOTS) return
    const anchor = cur.dots.find((d: ThemeDot) => d.id === selectedDotId) ?? cur.dots[0]
    const x = anchor ? clamp(((anchor.x + 0.28) % 0.86) + 0.07, 0.08, 0.92) : 0.5
    const y = anchor ? clamp(1 - anchor.y * 0.7 - 0.15, 0.12, 0.88) : 0.45
    const color = colorFromCanvasPoint(x, y, darkMode)
    const id = nextDotId()
    const dots = [...cur.dots, { id, color, x, y }]
    const gradientKind: ChromeGradientKind = dots.length <= 1 ? 'solid' : 'linear'
    setSelectedDotId(id)
    commitDraftImmediate(
      {
        ...cur,
        chromeStyle: 'space',
        packId: undefined,
        gradientKind,
        dots
      },
      true
    )
  }

  const removeColorDot = () => {
    const cur = latestDraftRef.current
    if (cur.dots.length <= MIN_DOTS) return
    const removeId = cur.dots.find((d: ThemeDot) => d.id === selectedDotId)?.id ?? cur.dots[cur.dots.length - 1].id
    const dots = cur.dots.filter((d: ThemeDot) => d.id !== removeId)
    setSelectedDotId(dots[0]?.id ?? '')
    if (dots.length === 0) {
      commitDraftImmediate(
        {
          ...cur,
          chromeStyle: 'charcoal',
          gradientKind: 'solid',
          packId: undefined,
          dots: []
        },
        true
      )
      return
    }
    commitDraftImmediate(
      {
        ...cur,
        chromeStyle: 'space',
        gradientKind: dots.length <= 1 ? 'solid' : 'linear',
        packId: undefined,
        dots
      },
      true
    )
  }

  const cycleHarmony = () => {
    const cur = latestDraftRef.current
    const idx = HARMONY_MODES.indexOf(harmonyMode)
    const nextMode = HARMONY_MODES[(idx + 1) % HARMONY_MODES.length]
    setHarmonyMode(nextMode)
    const seedDots =
      cur.dots.length > 0
        ? cur.dots
        : [{ id: nextDotId(), x: 0.35, y: 0.45, color: colorFromCanvasPoint(0.35, 0.45, darkMode) }]
    const nextDots = applyHarmony(seedDots, nextMode, darkMode)
    const nextKind: ChromeGradientKind = nextDots.length <= 1 ? 'solid' : 'linear'
    if (!nextDots.some((d: ThemeDot) => d.id === selectedDotId)) setSelectedDotId(nextDots[0]?.id ?? '')
    commitDraftImmediate(
      {
        ...cur,
        chromeStyle: 'space',
        packId: undefined,
        gradientKind: nextKind,
        dots: nextDots
      },
      true
    )
  }

  const selectQuickSwatch = (hex: string) => {
    const cur = latestDraftRef.current
    const pt = pointFromHexColor(hex, darkMode)
    const targetId = cur.dots.find((d: ThemeDot) => d.id === selectedDotId)?.id ?? cur.dots[0]?.id
    const dots = targetId
      ? cur.dots.map((d: ThemeDot) => (d.id === targetId ? { ...d, color: hex, x: pt.x, y: pt.y } : d))
      : [{ id: nextDotId(), color: hex, x: pt.x, y: pt.y }]
    if (!targetId) setSelectedDotId(dots[0].id)
    commitDraftImmediate(
      {
        ...cur,
        chromeStyle: 'space',
        gradientKind: dots.length <= 1 ? 'solid' : 'linear',
        packId: undefined,
        dots
      },
      true
    )
  }

  const s = state.settings
  const sidebarOpen = s.sidebarVisible || state.sidebarReveal
  const sideOffset = sidebarOpen ? s.sidebarWidth + 12 : 16
  const clampedOffset = `max(12px, min(${sideOffset}px, calc(100vw - 332px)))`
  const anchorStyle: CSSProperties = s.sidebarRight ? { right: clampedOffset } : { left: clampedOffset }

  return (
    <section
      ref={pickerRef}
      className="theme-picker"
      style={anchorStyle}
      role="dialog"
      aria-modal="true"
      aria-label="Theme Colors"
      data-testid="theme-picker"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="tp-top-bar">
        <div className="tp-mode-group" role="group" aria-label="Appearance mode">
          {APPEARANCE_OPTIONS.map((opt, index) => {
            const active = (draft.appearance ?? '') === opt.value
            return (
              <button
                key={opt.label}
                ref={index === 0 ? firstControlRef : undefined}
                type="button"
                className="tp-mode-btn"
                title={opt.label}
                aria-label={opt.label}
                aria-pressed={active}
                onClick={() => {
                  const nextDraft: ThemePickerDraft = { ...draft, appearance: opt.value }
                  if (nextDraft.dots.length === 0) {
                    cancelPreviewRaf()
                    clearSaveTimer()
                    dirtyRef.current = false
                    latestDraftRef.current = nextDraft
                    setDraft(nextDraft)
                    dispatch({ type: 'settings', patch: { theme: opt.value || 'system' } })
                    dispatch({ type: 'updateSpace', id: targetSpace.id, appearance: opt.value })
                    return
                  }
                  commitDraftImmediate(nextDraft, true)
                }}
              >
                <Icon name={opt.icon} size={14} />
              </button>
            )
          })}
        </div>
      </div>

      <div
        ref={canvasRef}
        className={cx('tp-canvas', isDragging && 'is-dragging')}
        data-testid="theme-canvas"
        data-canvas-dark={canvasDark ? 'true' : 'false'}
        style={canvasStyle}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={endCanvasDrag}
        onPointerCancel={endCanvasDrag}
      >
        <div className="tp-canvas-dots" aria-hidden="true" />

        {draft.dots.length === 0 ? (
          <div className="tp-canvas-hint">Click to add a color</div>
        ) : null}

        {draft.dots.map((dot: ThemeDot, index: number) => (
          <button
            key={dot.id}
            type="button"
            className={cx('tp-dot', selectedDot?.id === dot.id && 'selected')}
            data-testid="theme-dot"
            aria-label={`Color stop ${index + 1}`}
            style={{ left: `${dot.x * 100}%`, top: `${dot.y * 100}%`, background: dot.color }}
            onPointerDown={(event) => handleDotPointerDown(dot.id, event)}
            onPointerMove={(event) => handleDotPointerMove(dot.id, event)}
            onPointerUp={endCanvasDrag}
            onPointerCancel={endCanvasDrag}
            onKeyDown={(event) => handleDotKeyDown(dot, event)}
          />
        ))}

        <div className="tp-canvas-controls" onPointerDown={(event) => event.stopPropagation()}>
          <div className="tp-canvas-pill">
            <button
              type="button"
              className="tp-canvas-btn"
              aria-label="Remove color"
              title="Remove color"
              disabled={draft.dots.length <= MIN_DOTS}
              onClick={removeColorDot}
            >
              <Icon name="minus" size={14} />
            </button>
            <button
              type="button"
              className="tp-canvas-btn"
              aria-label="Add color"
              title="Add color"
              disabled={draft.dots.length >= MAX_DOTS}
              onClick={addColorDot}
            >
              <Icon name="plus" size={14} />
            </button>
          </div>

          <div className="tp-canvas-pill">
            <button
              type="button"
              className="tp-canvas-btn"
              aria-label="Cycle color harmony"
              title={`Harmony: ${harmonyMode}`}
              onClick={cycleHarmony}
            >
              <HarmonyGlyph />
            </button>
          </div>
        </div>
      </div>

      <div className="tp-carousel">
        <button
          type="button"
          className="tp-carousel-nav prev"
          aria-label="Previous swatches"
          title="Previous swatches"
          disabled={activePage === 0}
          onClick={() => setCarouselPage((p) => Math.max(0, p - 1))}
        >
          <Icon name="chevron" size={14} />
        </button>

        <div className="tp-swatch-track" role="group" aria-label="Theme swatches">
          {SWATCH_PAGES[activePage].map((hex: string) => {
            const active = selectedDot?.color.toLowerCase() === hex.toLowerCase()
            return (
              <button
                key={hex}
                type="button"
                className="tp-swatch"
                style={{ background: hex }}
                aria-label={`Swatch ${hex}`}
                aria-pressed={active}
                onClick={() => selectQuickSwatch(hex)}
              />
            )
          })}
        </div>

        <button
          type="button"
          className="tp-carousel-nav next"
          aria-label="Next swatches"
          title="Next swatches"
          disabled={activePage >= totalPages - 1}
          onClick={() => setCarouselPage((p) => Math.min(totalPages - 1, p + 1))}
        >
          <Icon name="chevron" size={14} />
        </button>
      </div>

      <div className="tp-controls-row">
        <WavyIntensitySlider
          value={draft.intensity}
          onChange={(intensity, immediate) => {
            const cur = latestDraftRef.current
            const next: ThemePickerDraft = {
              ...cur,
              chromeStyle: cur.dots.length > 0 ? 'space' : 'charcoal',
              packId: undefined,
              intensity
            }
            if (immediate) commitDraftImmediate(next, false)
            else commitDraftRaf(next)
          }}
          onCommit={() => {
            flushSave()
          }}
        />

        <AngleDial
          angle={draft.angle}
          onChange={(angle, immediate) => {
            const cur = latestDraftRef.current
            const next: ThemePickerDraft = {
              ...cur,
              chromeStyle: cur.dots.length > 0 ? 'space' : 'charcoal',
              packId: undefined,
              gradientKind: cur.dots.length <= 1 ? 'solid' : 'linear',
              angle
            }
            if (immediate) commitDraftImmediate(next, false)
            else commitDraftRaf(next)
          }}
          onCommit={() => {
            flushSave()
          }}
        />
      </div>
    </section>
  )
}

function HarmonyGlyph() {
  return (
    <svg className="icon" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
      <circle cx="12" cy="8.5" r="4" />
      <circle cx="8.5" cy="14.5" r="4" />
      <circle cx="15.5" cy="14.5" r="4" />
    </svg>
  )
}

function WavyIntensitySlider({
  value,
  onChange,
  onCommit
}: {
  value: number
  onChange: (next: number, immediate: boolean) => void
  onCommit: () => void
}) {
  const draggingRef = useRef(false)
  const clamped = clamp(value, 0, 1)
  const minX = 10
  const maxX = 190
  const centerY = 18
  const omega = (Math.PI * 2 * 4.5) / (maxX - minX)
  const amplitude = 1.2 + clamped * 7.8
  const thumbX = minX + clamped * (maxX - minX)
  const thumbY = centerY + Math.sin((thumbX - minX) * omega) * amplitude
  const thumbPct = (thumbX / 200) * 100

  const trackPath = useMemo(
    () => buildSineWavePath(minX, maxX, centerY, amplitude, omega, minX),
    [amplitude, omega]
  )
  const activePath = useMemo(
    () => buildSineWavePath(minX, thumbX, centerY, amplitude, omega, minX),
    [thumbX, amplitude, omega]
  )

  const readRatio = (clientX: number, target: HTMLElement): number => {
    const rect = target.getBoundingClientRect()
    return rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : clamped
  }

  return (
    <div
      className="tp-wavy-slider"
      data-testid="theme-wavy-slider"
      role="slider"
      tabIndex={0}
      aria-label="Texture and contrast"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        draggingRef.current = true
        onChange(readRatio(event.clientX, event.currentTarget), true)
      }}
      onPointerMove={(event) => {
        if (!draggingRef.current) return
        onChange(readRatio(event.clientX, event.currentTarget), false)
      }}
      onPointerUp={() => {
        if (!draggingRef.current) return
        draggingRef.current = false
        onCommit()
      }}
      onPointerCancel={() => {
        if (!draggingRef.current) return
        draggingRef.current = false
        onCommit()
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 0.1 : 0.05
        if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          event.preventDefault()
          onChange(clamp(clamped - step, 0, 1), true)
          onCommit()
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault()
          onChange(clamp(clamped + step, 0, 1), true)
          onCommit()
        } else if (event.key === 'Home') {
          event.preventDefault()
          onChange(0, true)
          onCommit()
        } else if (event.key === 'End') {
          event.preventDefault()
          onChange(1, true)
          onCommit()
        }
      }}
    >
      <div className="tp-wavy-inner">
        <svg className="tp-wavy-svg" viewBox="0 0 200 36" preserveAspectRatio="none" aria-hidden="true">
          <path className="tp-wavy-track" d={trackPath} />
          <path className="tp-wavy-active" d={activePath} />
        </svg>
        <span
          className="tp-wavy-thumb"
          style={{ left: `${thumbPct}%`, top: `${thumbY}px` }}
          aria-hidden="true"
        />
      </div>
    </div>
  )
}

const DIAL_TICKS = Array.from({ length: 16 }, (_, index) => {
  const rad = (index * Math.PI * 2) / 16
  return {
    x: 27 + Math.sin(rad) * 22.5,
    y: 27 - Math.cos(rad) * 22.5
  }
})

function AngleDial({
  angle,
  onChange,
  onCommit
}: {
  angle: number
  onChange: (nextAngle: number, immediate: boolean) => void
  onCommit: () => void
}) {
  const draggingRef = useRef(false)
  const normalized = Math.round(((angle % 360) + 360) % 360)

  const readAngle = (clientX: number, clientY: number, target: HTMLElement): number => {
    const rect = target.getBoundingClientRect()
    const dx = clientX - (rect.left + rect.width / 2)
    const dy = clientY - (rect.top + rect.height / 2)
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90
    return Math.round(((deg % 360) + 360) % 360)
  }

  return (
    <div
      className="tp-angle-dial"
      data-testid="theme-angle-dial"
      role="slider"
      tabIndex={0}
      title={`Gradient angle: ${normalized} deg`}
      aria-label="Gradient angle"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={normalized}
      aria-valuetext={`${normalized} degrees`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        draggingRef.current = true
        onChange(readAngle(event.clientX, event.clientY, event.currentTarget), true)
      }}
      onPointerMove={(event) => {
        if (!draggingRef.current) return
        onChange(readAngle(event.clientX, event.clientY, event.currentTarget), false)
      }}
      onPointerUp={() => {
        if (!draggingRef.current) return
        draggingRef.current = false
        onCommit()
      }}
      onPointerCancel={() => {
        if (!draggingRef.current) return
        draggingRef.current = false
        onCommit()
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 15 : 5
        if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          event.preventDefault()
          onChange((normalized - step + 360) % 360, true)
          onCommit()
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault()
          onChange((normalized + step) % 360, true)
          onCommit()
        }
      }}
    >
      <svg className="tp-angle-ticks" viewBox="0 0 54 54" aria-hidden="true">
        {DIAL_TICKS.map((tick, index) => (
          <circle key={index} cx={tick.x} cy={tick.y} r={1.15} fill="currentColor" opacity={0.48} />
        ))}
      </svg>
      <div className="tp-angle-rotor" style={{ transform: `rotate(${normalized}deg)` }} aria-hidden="true">
        <span className="tp-angle-pill" />
      </div>
    </div>
  )
}
