import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { cx } from '../../api'

interface WorkInlineTextProps {
  value: string
  placeholder: string
  ariaLabel: string
  className: string
  maxLength: number
  allowEmpty?: boolean
  editable?: boolean
  selected?: boolean
  onCommit: (next: string) => Promise<boolean> | boolean | void
}

export const WorkInlineText = memo(function WorkInlineText({
  value,
  placeholder,
  ariaLabel,
  className,
  maxLength,
  allowEmpty = true,
  editable = true,
  selected,
  onCommit
}: WorkInlineTextProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const skipBlurCommitRef = useRef(false)
  const committingRef = useRef(false)
  const blurTimerRef = useRef<number | undefined>(undefined)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const clearBlurTimer = useCallback(() => {
    if (blurTimerRef.current !== undefined) {
      window.clearTimeout(blurTimerRef.current)
      blurTimerRef.current = undefined
    }
  }, [])

  useEffect(() => clearBlurTimer, [clearBlurTimer])

  useEffect(() => {
    if (!editable && editing) {
      clearBlurTimer()
      setEditing(false)
      setDraft(value)
    }
  }, [clearBlurTimer, editable, editing, value])

  useEffect(() => {
    if (!editing) setDraft(value)
  }, [editing, value])

  useEffect(() => {
    if (!editing) return
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.focus()
    const len = textarea.value.length
    textarea.setSelectionRange(len, len)
  }, [editing])

  const startEdit = () => {
    if (!editable) return
    clearBlurTimer()
    skipBlurCommitRef.current = false
    setDraft(value)
    setEditing(true)
  }

  const commitEdit = async () => {
    clearBlurTimer()
    const trimmed = draft.trim()
    if (!allowEmpty && !trimmed) {
      setDraft(value)
      setEditing(false)
      return
    }
    if (trimmed === value) {
      setEditing(false)
      return
    }
    if (committingRef.current) return
    committingRef.current = true
    try {
      const result = await onCommit(trimmed)
      if (result !== false) {
        setEditing(false)
      } else {
        skipBlurCommitRef.current = false
      }
    } catch {
      skipBlurCommitRef.current = false
    } finally {
      committingRef.current = false
    }
  }

  if (editable && editing) {
    return (
      <textarea
        ref={textareaRef}
        className="work-inline-textarea nodrag nowheel"
        rows={3}
        maxLength={maxLength}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={() => clearBlurTimer()}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') {
            event.preventDefault()
            clearBlurTimer()
            skipBlurCommitRef.current = true
            setDraft(value)
            setEditing(false)
          } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault()
            clearBlurTimer()
            skipBlurCommitRef.current = true
            void commitEdit()
          }
        }}
        onBlur={(event) => {
          clearBlurTimer()
          if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.work-node-delete')) {
            skipBlurCommitRef.current = false
            setDraft(value)
            setEditing(false)
            return
          }
          if (skipBlurCommitRef.current) {
            skipBlurCommitRef.current = false
            return
          }
          blurTimerRef.current = window.setTimeout(() => {
            blurTimerRef.current = undefined
            void commitEdit()
          }, 0)
        }}
      />
    )
  }

  if (value) {
    if (!editable) {
      return <p className={cx(className, 'nodrag', 'nowheel')}>{value}</p>
    }
    return (
      <p
        className={cx(className, 'work-inline-editable', 'nodrag', 'nowheel')}
        title="Double-click to edit"
        onDoubleClick={(event) => {
          event.stopPropagation()
          startEdit()
        }}
      >
        {value}
      </p>
    )
  }

  if (editable && allowEmpty) {
    return (
      <button
        type="button"
        className={cx('work-inline-placeholder', 'nodrag', selected && 'is-visible')}
        onClick={(event) => {
          event.stopPropagation()
          startEdit()
        }}
      >
        {placeholder}
      </button>
    )
  }

  return null
})
