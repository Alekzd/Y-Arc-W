export type ExternalPromptSide = 'left' | 'right'

export interface ExternalPromptRequest {
  id: string
  app: string
  scheme: string
  site: string
  displayUrl: string
  allowRemember: boolean
  side: ExternalPromptSide
  appearance: 'dark' | 'light'
  userActivated: boolean
}

export type ExternalPromptOp =
  | { kind: 'sync' }
  | { kind: 'size'; id: string; height: number }
  | { kind: 'answer'; id: string; open: boolean; remember: boolean }

export interface ExternalPromptRect {
  x: number
  y: number
  width: number
  height: number
}

export const EXTERNAL_PROMPT_CARD_WIDTH = 432
export const EXTERNAL_PROMPT_SHADOW_MARGIN = 20
export const EXTERNAL_PROMPT_EDGE_GAP = 12

export function computeExternalPromptBounds(
  content: ExternalPromptRect,
  side: ExternalPromptSide,
  measuredHeight: number
): ExternalPromptRect {
  const maxViewWidth = Math.max(280, content.width - EXTERNAL_PROMPT_EDGE_GAP * 2)
  const wantedWidth = EXTERNAL_PROMPT_CARD_WIDTH + EXTERNAL_PROMPT_SHADOW_MARGIN * 2
  const width = Math.round(Math.min(wantedWidth, maxViewWidth))
  const minHeight = 160
  const maxViewHeight = Math.max(minHeight, content.height - 24)
  const height = Math.round(Math.max(minHeight, Math.min(Math.ceil(measuredHeight), maxViewHeight)))
  const rawX =
    side === 'right'
      ? content.x + content.width - width - EXTERNAL_PROMPT_EDGE_GAP
      : content.x + EXTERNAL_PROMPT_EDGE_GAP
  const minX = content.x + 4
  const maxX = Math.max(minX, content.x + content.width - width - 4)
  const x = Math.round(Math.max(minX, Math.min(rawX, maxX)))
  const verticalSlack = Math.max(0, content.height - height)
  const yOffset = Math.min(120, Math.max(12, Math.round(verticalSlack * 0.28)))
  const y = Math.round(content.y + Math.min(yOffset, verticalSlack))
  return { x, y, width, height }
}
