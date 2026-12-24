import type { ID } from './types'

export type DownloadToastItemState = 'progressing' | 'completed' | 'cancelled' | 'interrupted' | 'blocked' | 'error'

export interface DownloadToastItem {
  id: ID
  filename: string
  state: DownloadToastItemState
  message: string
  received: number
  total: number
  paused?: boolean
  canResume?: boolean
  canOpen?: boolean
  canReveal?: boolean
  canRetry?: boolean
  updatedAt: number
}

export interface DownloadToastState {
  items: DownloadToastItem[]
  appearance: 'dark' | 'light'
}

export type DownloadToastOp =
  | { kind: 'sync' }
  | { kind: 'size'; width: number; height: number }
  | { kind: 'hover'; hovered: boolean }
  | { kind: 'dismiss'; id: ID }
  | { kind: 'dismissAll' }
  | { kind: 'open'; id: ID; reveal?: boolean }
  | { kind: 'op'; id: ID; op: 'pause' | 'resume' | 'cancel' }
  | { kind: 'retry'; id: ID }
  | { kind: 'openDownloads' }
