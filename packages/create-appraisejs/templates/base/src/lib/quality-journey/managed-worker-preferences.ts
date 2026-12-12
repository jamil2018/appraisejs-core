import { z } from 'zod'

import { chatReplyModels } from '../conversation/reply-selection-models'

export const managedWorkerEfforts = ['low', 'medium', 'high'] as const
export type ManagedWorkerEffort = (typeof managedWorkerEfforts)[number]
export const managedWorkerEffortSchema = z.enum(managedWorkerEfforts)

export const managedWorkerProviders = ['CHATGPT', 'CODEX', 'CLAUDE_CODE', 'CURSOR'] as const
export const managedWorkerProviderSchema = z.enum(managedWorkerProviders)
export type ManagedWorkerProvider = (typeof managedWorkerProviders)[number]
export const managedWorkerProviderLabels: Record<ManagedWorkerProvider, string> = {
  CHATGPT: 'ChatGPT',
  CODEX: 'Codex',
  CLAUDE_CODE: 'Claude Code',
  CURSOR: 'Cursor',
}

export type ManagedWorkerModelOption = { value: ManagedWorkerModel; label: string }
export const managedWorkerOptions: Record<ManagedWorkerProvider, readonly ManagedWorkerModelOption[]> = {
  CHATGPT: chatReplyModels,
  CODEX: [{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }],
  CLAUDE_CODE: [
    { value: 'haiku', label: 'Claude Haiku' },
    { value: 'sonnet', label: 'Claude Sonnet' },
    { value: 'opus', label: 'Claude Opus' },
  ],
  CURSOR: [],
}
export const managedWorkerModelSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x1f\x7f]+$/)
  .refine(value => value === value.trim())
export type ManagedWorkerModel = z.infer<typeof managedWorkerModelSchema>
export const defaultManagedWorkerModel = {
  CHATGPT: 'gpt-6.1-sol',
  CODEX: 'gpt-6.1-sol',
  CLAUDE_CODE: undefined,
  CURSOR: undefined,
} as const

function supportsManagedWorkerModel(provider: ManagedWorkerProvider, model: string) {
  if (!managedWorkerModelSchema.safeParse(model).success || model === 'default') return false
  if (provider === 'CURSOR') return true
  if (provider === 'CHATGPT') return chatReplyModels.some(option => option.value === model)
  // Codex and Claude use CLI/config arguments. Cursor model variants are JSON-RPC string values.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:[\]-]{0,127}$/.test(model)) return false
  if (provider === 'CODEX') return /^(gpt-|codex-|o[1-9])/.test(model)
  return /^(claude-|(?:haiku|sonnet|opus|fable|opusplan)(?:\[1m\])?$)/.test(model)
}

export function managedWorkerModelOptions(
  provider: ManagedWorkerProvider,
  candidates: readonly { value: unknown; label: unknown }[],
): ManagedWorkerModelOption[] {
  const options = new Map<string, ManagedWorkerModelOption>()
  for (const { value, label } of candidates.slice(0, 200)) {
    if (typeof value !== 'string' || !supportsManagedWorkerModel(provider, value) || options.has(value)) continue
    const display = typeof label === 'string' ? label.trim() : ''
    options.set(value, {
      value,
      label: display && display.length <= 100 && !/[\x00-\x1f\x7f]/.test(display) ? display : value,
    })
  }
  return [...options.values()]
}

export type ManagedWorkerPreferences = {
  managedWorkerModel?: ManagedWorkerModel | null
  managedWorkerEffort?: ManagedWorkerEffort | null
}

/** Validate choices before a draft, Journey, or provider dispatch can commit them. */
export function parseManagedWorkerPreferences(
  provider: ManagedWorkerProvider,
  input: { managedWorkerModel?: unknown; managedWorkerEffort?: unknown },
) {
  const model = input.managedWorkerModel == null ? undefined : managedWorkerModelSchema.parse(input.managedWorkerModel)
  const effort =
    input.managedWorkerEffort == null ? undefined : managedWorkerEffortSchema.parse(input.managedWorkerEffort)
  if (model && !supportsManagedWorkerModel(provider, model))
    throw new Error('The selected model is unavailable for this provider.')
  if (provider === 'CHATGPT' && effort) throw new Error('ChatGPT Journeys use the selected model’s default effort.')
  if (provider === 'CURSOR' && effort) throw new Error('Cursor chooses reasoning effort with its model.')
  return { managedWorkerModel: model, managedWorkerEffort: effort }
}
