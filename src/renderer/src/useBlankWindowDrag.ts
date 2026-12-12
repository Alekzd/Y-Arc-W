import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { dispatch } from './api'

const BLANK_DRAG_SLOP = 4

export const INTERACTIVE_DRAG_IGNORE =
  'button, a, input, select, textarea, [role="button"], [draggable="true"], [contenteditable="true"]'

export interface BlankWindowDragOptions {
  disabled?: boolean
  right?: boolean
  ignoreSelector?: string
}

function isOnScrollbar(root: HTMLElement, target: EventTarget | null, clientX: number, clientY: number): boolean {
  let node = target instanceof HTMLElement ? target : null
  while (node) {
    const hasVerticalBar = node.scrollHeight > node.clientHeight && node.offsetWidth > node.clientWidth
    const hasHorizontalBar = node.scrollWidth > node.clientWidth && node.offsetHeight > node.clientHeight
    if (hasVerticalBar || hasHorizontalBar) {
      const rect = node.getBoundingClientRect()
      if (hasVerticalBar && clientX >= rect.left + node.clientLeft + node.clientWidth) return true
      if (hasHorizontalBar && clientY >= rect.top + node.clientTop + node.clientHeight) return true
    }
    if (node === root) break
    node = node.parentElement
  }
  return false
}

function isBlankDragTarget(
  root: HTMLElement,
  event: { target: EventTarget | null; clientX: number; clientY: number },
  ignoreSelector: string
): boolean {
  const target = event.target as Element | null
  if (target?.closest(ignoreSelector)) return false
  if (isOnScrollbar(root, event.target, event.clientX, event.clientY)) return false
  return true
}

export function useBlankWindowDrag(options: BlankWindowDragOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const dragRef = useRef<
    | {
        pointerId: number
        startClientX: number
        startClientY: number
        active: boolean
        rafId?: number
        pendingClient?: { x: number; y: number }
        cleanupListeners: () => void
      }
    | undefined
  >(undefined)

  const endDrag = useCallback((flushPending = false) => {
    const activeDrag = dragRef.current
    if (!activeDrag) return
    dragRef.current = undefined
    if (activeDrag.rafId !== undefined) cancelAnimationFrame(activeDrag.rafId)
    activeDrag.cleanupListeners()
    if (activeDrag.active) {
      if (flushPending && activeDrag.pendingClient) {
        dispatch({
          type: 'windowDrag',
          phase: 'move',
          clientX: activeDrag.pendingClient.x,
          clientY: activeDrag.pendingClient.y
        })
      }
      dispatch({ type: 'windowDrag', phase: 'end' })
    }
  }, [])

  useEffect(() => () => endDrag(false), [endDrag])

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'mouse') return
      const { disabled, ignoreSelector } = optsRef.current
      const fullIgnoreSelector = ignoreSelector ? `${INTERACTIVE_DRAG_IGNORE}, ${ignoreSelector}` : INTERACTIVE_DRAG_IGNORE
      if (
        disabled ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        !isBlankDragTarget(event.currentTarget, event, fullIgnoreSelector)
      ) {
        return
      }
      endDrag(false)
      const pointerId = event.pointerId

      const onMove = (moveEvent: globalThis.PointerEvent) => {
        const d = dragRef.current
        if (!d || d.pointerId !== moveEvent.pointerId) return
        if ((moveEvent.buttons & 1) === 0) {
          endDrag(true)
          return
        }
        if (!d.active) {
          if (Math.hypot(moveEvent.clientX - d.startClientX, moveEvent.clientY - d.startClientY) < BLANK_DRAG_SLOP) return
          d.active = true
          try {
            window.getSelection()?.removeAllRanges()
          } catch {}
          dispatch({
            type: 'windowDrag',
            phase: 'start',
            clientX: d.startClientX,
            clientY: d.startClientY,
            right: optsRef.current.right
          })
          dispatch({
            type: 'windowDrag',
            phase: 'move',
            clientX: moveEvent.clientX,
            clientY: moveEvent.clientY
          })
          return
        }
        d.pendingClient = { x: moveEvent.clientX, y: moveEvent.clientY }
        if (d.rafId === undefined) {
          d.rafId = requestAnimationFrame(() => {
            const cur = dragRef.current
            if (!cur || !cur.active) return
            cur.rafId = undefined
            if (!cur.pendingClient) return
            const { x, y } = cur.pendingClient
            cur.pendingClient = undefined
            dispatch({ type: 'windowDrag', phase: 'move', clientX: x, clientY: y })
          })
        }
      }

      const onUp = (upEvent: globalThis.PointerEvent) => {
        if (dragRef.current?.pointerId === upEvent.pointerId) endDrag(true)
      }
      const onMouseUp = (upEvent: globalThis.MouseEvent) => {
        if (upEvent.button === 0 && dragRef.current) endDrag(true)
      }
      const onCancel = (cancelEvent: globalThis.PointerEvent) => {
        if (dragRef.current?.pointerId === cancelEvent.pointerId) endDrag(false)
      }
      const onBlur = () => endDrag(false)
      const onDragStart = () => endDrag(false)

      window.addEventListener('pointermove', onMove, { passive: true })
      window.addEventListener('pointerup', onUp)
      window.addEventListener('mouseup', onMouseUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('blur', onBlur)
      window.addEventListener('dragstart', onDragStart, true)

      dragRef.current = {
        pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        active: false,
        cleanupListeners: () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('mouseup', onMouseUp)
          window.removeEventListener('pointercancel', onCancel)
          window.removeEventListener('blur', onBlur)
          window.removeEventListener('dragstart', onDragStart, true)
        }
      }
    },
    [endDrag]
  )

  const onDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const { disabled, ignoreSelector } = optsRef.current
    const fullIgnoreSelector = ignoreSelector ? `${INTERACTIVE_DRAG_IGNORE}, ${ignoreSelector}` : INTERACTIVE_DRAG_IGNORE
    if (disabled || !isBlankDragTarget(event.currentTarget, event, fullIgnoreSelector)) return
    dispatch({ type: 'windowDrag', phase: 'toggleMaximize' })
  }, [])

  return {
    onPointerDown,
    onDoubleClick,
    cancel: () => endDrag(false)
  }
}
