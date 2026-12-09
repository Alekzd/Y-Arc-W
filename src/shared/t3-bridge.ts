import type { ID } from './types.ts'

export interface T3OptionChoice {
  id: string
  label: string
  description?: string
  isDefault?: boolean
}

export interface T3OptionDescriptor {
  id: string
  label: string
  type: 'select' | 'boolean'
  options?: T3OptionChoice[]
  currentValue?: string | boolean
  role?: string
}

export interface T3ModelInfo {
  slug: string
  name: string
  isDefault?: boolean
  options: T3OptionDescriptor[]
}

export interface T3ProviderInstance {
  id: string
  driver: string
  displayName: string
  accentColor?: string
  enabled: boolean
  status?: string
  planLabel?: string
  authStatus?: string
  checkedAt?: string
  models: T3ModelInfo[]
}

export interface T3FavoriteModel {
  provider: string
  model: string
}

export interface T3ProjectInfo {
  id: string
  title: string
  workspaceRoot: string
  defaultProvider?: string
  defaultModel?: string
  defaultOptions?: Record<string, string>
}

export interface T3Catalog {
  available: boolean
  cliPath?: string
  error?: string
  providers: T3ProviderInstance[]
  favorites: T3FavoriteModel[]
  projects: T3ProjectInfo[]
  defaultProjectId?: string
  scannedAt?: number
}

export interface WorkCanvasT3Binding {
  canvasId: ID
  projectId?: string
  threadId?: string
  providerInstanceId?: string
  model?: string
  options?: Record<string, string>
  updatedAt: number
}

export interface WorkCanvasT3BindingPatch {
  projectId?: string | null
  threadId?: string | null
  providerInstanceId?: string | null
  model?: string | null
  options?: Record<string, string> | null
}

export interface T3RunRequest {
  prompt: string
  providerInstanceId: string
  model: string
  options?: Record<string, string>
  projectId?: string
  newThread?: boolean
  attachedTabIds?: ID[]
  nodeId?: ID
}

export function resolveT3Options(model: T3ModelInfo, overrides?: Record<string, string>): Record<string, string> {
  const entries: [string, string][] = []
  for (const descriptor of model.options) {
    const override = overrides && Object.hasOwn(overrides, descriptor.id) ? overrides[descriptor.id] : undefined
    if (descriptor.type === 'select') {
      const choices = descriptor.options ?? []
      const choice =
        (override !== undefined ? choices.find((c) => c.id === override) : undefined) ??
        choices.find((c) => c.id === descriptor.currentValue) ??
        choices.find((c) => c.isDefault) ??
        choices[0]
      if (choice) entries.push([descriptor.id, choice.id])
    } else if (override === 'true' || override === 'false') {
      entries.push([descriptor.id, override])
    } else if (typeof descriptor.currentValue === 'boolean') {
      entries.push([descriptor.id, String(descriptor.currentValue)])
    }
  }
  return Object.fromEntries(entries)
}
