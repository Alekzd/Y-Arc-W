import type { CSSProperties } from 'react'
import type { AgyActivityState } from '../../shared/cli-presets'
import { cx } from './api'

export type AgentProviderKind = 'agy' | 'codex' | 'claude' | 'cli'

export interface AgentBrand {
  provider: AgentProviderKind
  alias: string
  shortLabel: string
  color: string
  slot?: number
}

const AGY_SLOT_COLORS: Record<number, string> = {
  1: '#e800ff',
  2: 'light-dark(#0d946f, #25ebab)',
  3: 'light-dark(#0e7490, #25ddeb)',
  4: '#3a77ff',
  5: '#4d9100'
}

export function resolveAgentBrand(alias: string, hint?: string, accentColor?: string): AgentBrand {
  const raw = (alias || '').trim()
  const lower = `${raw} ${hint ?? ''}`.toLowerCase()
  const color = accentColor?.trim() || undefined

  const agyMatch = /\bagy[-_ ]?(\d+)\b/.exec(raw.toLowerCase()) ?? /\bantigravity[-_ ]?(\d+)\b/.exec(lower)
  if (agyMatch) {
    const slot = Number(agyMatch[1])
    return {
      provider: 'agy',
      alias: `agy${slot}`,
      shortLabel: `A${slot}`,
      color: color ?? AGY_SLOT_COLORS[slot] ?? AGY_SLOT_COLORS[1],
      slot
    }
  }
  if (lower.includes('antigravity') || raw.toLowerCase() === 'agy') {
    return {
      provider: 'agy',
      alias: raw || 'agy1',
      shortLabel: 'AG',
      color: color ?? AGY_SLOT_COLORS[1],
      slot: 1
    }
  }
  if (lower.includes('codex') || /\bgpt[-_ ]?\d/.test(lower) || lower.includes('openai')) {
    return {
      provider: 'codex',
      alias: raw || 'codex',
      shortLabel: 'CX',
      color: color ?? '#10b981'
    }
  }
  if (lower.includes('claude') || lower.includes('anthropic')) {
    return {
      provider: 'claude',
      alias: raw || 'claude',
      shortLabel: 'CL',
      color: color ?? '#e07a5f'
    }
  }
  const cleanAlias = raw || 'cli'
  return {
    provider: 'cli',
    alias: cleanAlias,
    shortLabel: cleanAlias.slice(0, 2).toUpperCase(),
    color: color ?? '#94a3b8'
  }
}

export function AgentBrandIcon({
  provider,
  size = 12,
  className
}: {
  provider: AgentProviderKind
  size?: number
  className?: string
}) {
  if (provider === 'agy') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        className={cx('agent-brand-svg', className)}
        aria-hidden="true"
      >
        <path
          d="M8 1.75L13.75 13.5H11.1L9.95 10.95H6.05L4.9 13.5H2.25L8 1.75ZM8 5.55L6.85 8.85H9.15L8 5.55Z"
          fill="currentColor"
        />
        <circle cx="8" cy="13.2" r="1.2" fill="currentColor" />
      </svg>
    )
  }

  if (provider === 'codex') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        className={cx('agent-brand-svg', className)}
        aria-hidden="true"
      >
        <path
          d="M8 1.6L13.4 4.7V11.3L8 14.4L2.6 11.3V4.7L8 1.6Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        <path
          d="M8 4.4L10.9 6.1V9.9L8 11.6L5.1 9.9V6.1L8 4.4Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="8" r="1.35" fill="currentColor" />
      </svg>
    )
  }

  if (provider === 'claude') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        className={cx('agent-brand-svg', className)}
        aria-hidden="true"
      >
        <path
          d="M8 1.5V14.5M1.5 8H14.5M3.4 3.4L12.6 12.6M12.6 3.4L3.4 12.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
        />
      </svg>
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={cx('agent-brand-svg', className)}
      aria-hidden="true"
    >
      <path
        d="M3 4.5L6.8 8L3 11.5M8.2 11.5H13"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function AgentMiniChip({
  alias,
  hint,
  accentColor,
  status,
  compact = false,
  title,
  testId,
  className,
  onClick
}: {
  alias: string
  hint?: string
  accentColor?: string
  status?: AgyActivityState
  compact?: boolean
  title?: string
  testId?: string
  className?: string
  onClick?: (event: React.MouseEvent<HTMLElement>) => void
}) {
  const brand = resolveAgentBrand(alias, hint, accentColor)
  const style = { '--agent-color': brand.color } as CSSProperties
  const active = status === 'working' || status === 'review' || status === 'blocked'
  const cls = cx(
    'agent-mini-chip',
    compact && 'is-compact',
    status && `status-${status}`,
    active && 'is-active',
    onClick && 'is-clickable',
    className
  )

  if (onClick) {
    return (
      <button
        type="button"
        className={cls}
        style={style}
        title={title ?? brand.alias}
        data-testid={testId}
        data-agent-alias={brand.alias}
        data-agent-provider={brand.provider}
        data-agent-status={status}
        onClick={onClick}
      >
        <span className="agent-mini-icon">
          <AgentBrandIcon provider={brand.provider} size={compact ? 10 : 12} />
        </span>
        {!compact ? <span className="agent-mini-label">{brand.alias}</span> : null}
        {status === 'working' ? <span className="agent-mini-pulse" aria-hidden="true" /> : null}
      </button>
    )
  }

  return (
    <span
      className={cls}
      style={style}
      title={title ?? brand.alias}
      data-testid={testId}
      data-agent-alias={brand.alias}
      data-agent-provider={brand.provider}
      data-agent-status={status}
    >
      <span className="agent-mini-icon">
        <AgentBrandIcon provider={brand.provider} size={compact ? 10 : 12} />
      </span>
      {!compact ? <span className="agent-mini-label">{brand.alias}</span> : null}
      {status === 'working' ? <span className="agent-mini-pulse" aria-hidden="true" /> : null}
    </span>
  )
}
