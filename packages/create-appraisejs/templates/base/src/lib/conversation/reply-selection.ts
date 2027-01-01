import { z } from 'zod'

import { journeyAutonomySchema } from '@/lib/quality-journey/autonomy'
import {
  managedWorkerEffortSchema,
  managedWorkerModelOptions,
  managedWorkerModelSchema,
} from '@/lib/quality-journey/managed-worker-preferences'

import { isChatGptReplyModel } from './reply-selection-models'

export const chatReplyProviderNames = { CHATGPT: 'ChatGPT', CLAUDE_CODE: 'Claude Code', CURSOR: 'Grok Build' } as const
export const chatReplyProviderRoutes = { CHATGPT: 'chatgpt', CLAUDE_CODE: 'claude-code', CURSOR: 'cursor' } as const
export const nativeChatReplyProvider = z.enum(['CLAUDE_CODE', 'CURSOR'])

const routingSchema = z
  .object({
    secondaryModel: managedWorkerModelSchema,
    autoRoute: z.boolean(),
    delegate: z.boolean(),
    maxWorkers: z.union([z.literal(1), z.literal(2)]),
    primaryOnly: z.boolean().optional(),
  })
  .strict()

/** The autonomy of Journeys started from this chat. Absent means asking at each step. */
const shared = {
  effort: managedWorkerEffortSchema.optional(),
  routing: routingSchema.optional(),
  autonomy: journeyAutonomySchema.optional(),
  // Only new, untouched Chat selections defer to a separately configured Journey model.
  // Older saved chats lack provenance, so preserve their exact selection.
  useJourneyDefaults: z.literal(true).optional(),
}

const openAiSelection = z
  .object({
    ...shared,
    provider: z.literal('CHATGPT'),
    model: managedWorkerModelSchema.refine(isChatGptReplyModel),
  })
  .strict()

export const chatReplySelectionSchema = z
  .union([
    openAiSelection,
    z
      .object({ ...shared, provider: nativeChatReplyProvider, model: managedWorkerModelSchema })
      .strict()
      .refine(
        ({ provider, model }) => managedWorkerModelOptions(provider, [{ value: model, label: model }]).length > 0,
      ),
  ])
  .refine(({ provider, model, routing, effort }) => {
    if (provider === 'CURSOR' && effort) return false
    if (!routing) return true
    const value = routing.secondaryModel
    return (
      value !== model &&
      (provider === 'CHATGPT'
        ? isChatGptReplyModel(value)
        : managedWorkerModelOptions(provider, [{ value, label: value }]).length > 0)
    )
  })

export type NativeChatReplyProvider = z.infer<typeof nativeChatReplyProvider>
export type ChatReplyCatalog = Record<
  NativeChatReplyProvider | 'CHATGPT',
  {
    models: { value: string; label: string }[]
    state: 'available' | 'unsupported' | 'unavailable' | 'sign_in' | 'install'
  }
>

export type ChatReplySelection = z.infer<typeof chatReplySelectionSchema>

// Routing uses an exact operation. Prose following a command can still be complex.
export function resolveChatSelection(selection: ChatReplySelection, content: string): ChatReplySelection {
  const routing = selection.routing
  if (!routing || routing.primaryOnly)
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.effort && { effort: selection.effort }),
    }
  if (routing.autoRoute && /^\/(?:report|runs|inventory|scenarios)\s+summarize$/i.test(content.trim()))
    return { provider: selection.provider, model: routing.secondaryModel }
  return selection
}

export function savedChatSelection(selection: ChatReplySelection) {
  if (!selection.routing?.primaryOnly) return selection
  const routing = { ...selection.routing }
  delete routing.primaryOnly
  return { ...selection, routing }
}

export function readChatReplySelection(value: string | null | undefined) {
  if (!value) return undefined
  try {
    const saved = chatReplySelectionSchema.safeParse(JSON.parse(value)).data
    return saved && savedChatSelection(saved)
  } catch {
    return undefined
  }
}
