import { z } from 'zod'

import { managedWorkerModelOptions, managedWorkerModelSchema } from '@/lib/quality-journey/managed-worker-preferences'

import { chatReplyModels } from './reply-selection-models'

export { chatReplyModels } from './reply-selection-models'

export const chatReplyProviderNames = { CHATGPT: 'ChatGPT', CLAUDE_CODE: 'Claude Code', CURSOR: 'Cursor' } as const
export const chatReplyProviderRoutes = { CHATGPT: 'chatgpt', CLAUDE_CODE: 'claude-code', CURSOR: 'cursor' } as const
export const nativeChatReplyProvider = z.enum(['CLAUDE_CODE', 'CURSOR'])

const openAiSelection = z
  .object({
    provider: z.literal('CHATGPT'),
    model: z.enum([chatReplyModels[0].value, chatReplyModels[1].value]),
  })
  .strict()

export const chatReplySelectionSchema = z.union([
  openAiSelection,
  z
    .object({ provider: nativeChatReplyProvider, model: managedWorkerModelSchema })
    .strict()
    .refine(({ provider, model }) => managedWorkerModelOptions(provider, [{ value: model, label: model }]).length > 0),
])

export type NativeChatReplyProvider = z.infer<typeof nativeChatReplyProvider>
export type ChatReplyCatalog = Record<
  NativeChatReplyProvider,
  {
    models: { value: string; label: string }[]
    state: 'available' | 'unsupported' | 'unavailable'
  }
>

export type ChatReplySelection = z.infer<typeof chatReplySelectionSchema>

export function readChatReplySelection(value: string | null | undefined) {
  if (!value) return undefined
  try {
    return chatReplySelectionSchema.safeParse(JSON.parse(value)).data
  } catch {
    return undefined
  }
}
