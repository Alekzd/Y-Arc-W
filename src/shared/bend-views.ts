import type { Bend, BendZap, ZapMode } from './bends.ts'
import type { Rect } from './types'

export type BendEditorTab = 'look' | 'zap' | 'code' | 'when'
export type BendFile = 'style' | 'script'
export type BendExport = 'bend' | 'user.css' | 'user.js' | 'rules'
export type SpaceChoice = 'this' | 'all'

export type ScriptState = 'none' | 'on' | 'off' | 'paused'

export interface BendRow {
  id: string
  name: string
  by: string
  on: boolean
  sites: string
  parts: string
  spaces: string[]
  inThisSpace: boolean
  everySite: boolean
  fromArc: boolean
  script: ScriptState
  lostZaps: number
}

export interface ConsoleLine {
  level: 'log' | 'warning' | 'error'
  text: string
}

export interface BendEditing {
  bend: Bend
  fresh: boolean
  script: ScriptState
  zapCounts: Record<string, number>
  lostSince: Record<string, number>
  lostFoundAt: Record<string, { x: number; y: number }>
  console: ConsoleLine[]
  lastRun?: { ok: boolean; ms: number; error?: string }
  order: { id: string; name: string; sites: string }[]
  versions: number[]
  blockedHosts: string[]
  editedOutside: boolean
}

export interface BoostRow {
  id: string
  name: string
  site: string
  by: string
  parts: string
  onInArc: boolean
  hasScript: boolean
  empty: boolean
}

export interface BendReview {
  id: string
  name: string
  by: string
  site: string
  sites: string[]
  file: string
  does: string[]
  zaps: BendZap[]
  css: string
  script: string
  blockedHosts: string[]
  lastVisit?: number
  moreInFile: number
}

export interface PickCandidate {
  selector: string
  count: number
}

export interface ZapPick {
  box: Rect
  candidates: PickCandidate[]
  alike?: PickCandidate
  label: string
  anchors: { role?: string; tag?: string; text?: string }
}

export interface BendsPanel {
  rows?: BendRow[]
  page?: { site: string; rows: BendRow[] }
  editing?: BendEditing
  boosts?: { found: BoostRow[]; scanning: boolean; missing: boolean }
  review?: BendReview
}

export type BendOp =
  | { op: 'new'; site?: string }
  | { op: 'zapSomething' }
  | { op: 'editorSize'; height: number }
  | { op: 'edit'; id: string; tab?: BendEditorTab }
  | { op: 'save'; bend: unknown }
  | { op: 'toggle'; id: string; on: boolean }
  | { op: 'delete'; id: string }
  | { op: 'spaces'; id: string; choice: SpaceChoice }
  | { op: 'scriptHere'; id: string; on: boolean }
  | { op: 'order'; ids: string[] }
  | { op: 'popover'; anchor: Rect }
  | { op: 'original'; show: boolean }
  | { op: 'reloadWithout' }
  | { op: 'zap'; id: string; selector: string; mode: ZapMode; label: string; anchors: unknown; replaces?: string }
  | { op: 'scanBoosts' }
  | { op: 'importBoosts'; ids: string[]; spaces: SpaceChoice; keepOnOff: boolean }
  | { op: 'importMenu' }
  | { op: 'answerReview'; id: string; add: boolean; spaces: SpaceChoice }
  | { op: 'openOutside'; id: string; file: BendFile }
  | { op: 'restore'; id: string; version: number }
  | { op: 'menu'; id: string }
