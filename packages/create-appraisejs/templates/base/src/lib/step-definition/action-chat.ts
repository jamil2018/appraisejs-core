import { z } from 'zod'

import { chatReplySelectionSchema } from '@/lib/conversation/reply-selection'
import type { ActionChecks } from '@/types/action-try'
import type { DraftDefinition } from './action-draft-definition'

const text = z.string().min(1).max(8_000)

/** One item of the chat that makes an action. */
export const actionChatEntrySchema = z.discriminatedUnion('who', [
  z.object({ who: z.literal('you'), text }),
  z.object({
    who: z.literal('agent'),
    text,
    choices: z.array(z.string().min(1).max(200)).max(4).optional(),
    /** Set when a try stopped because the action has to change something on the site. */
    asksToChange: z.boolean().optional(),
  }),
  z.object({ who: z.literal('work'), steps: z.array(z.object({ text, ok: z.boolean() })).max(60) }),
])
export type ActionChatEntry = z.infer<typeof actionChatEntrySchema>
export type ActionChatStep = Extract<ActionChatEntry, { who: 'work' }>['steps'][number]

export const MAX_CHAT_ENTRIES = 80

export const actionChatRequestSchema = z.object({
  /** Names this reply, so the Stop button can end it. */
  replyId: z.guid(),
  projectId: z.string().min(1).max(200),
  draftId: z.guid().nullable(),
  // Empty means no page is available. Only non-browser functions can run in that case.
  environmentId: z.string().max(200),
  path: z.string().max(2_000),
  selection: chatReplySelectionSchema,
  entries: z.array(actionChatEntrySchema).min(1).max(MAX_CHAT_ENTRIES),
  /** The person pressed the button that lets this reply's tries change the site. */
  allowChanges: z.boolean(),
  /** An incomplete function definition that can't be saved yet. */
  unsaved: z
    .object({
      title: z.string().max(200),
      description: z.string().max(2_000),
      inputs: z
        .array(
          z.object({
            name: z.string().max(200),
            type: z.string().max(40),
            required: z.boolean(),
            description: z.string().max(1000),
          }),
        )
        .max(30),
      outputs: z.array(z.object({ name: z.string().max(200), type: z.string().max(40) })).max(20),
      code: z.string().max(65_536),
    })
    .nullable(),
})
export type ActionChatRequest = z.infer<typeof actionChatRequestSchema>

/** What the agent saved, for the page to show in place of what it had. */
export type ActionChatDraft = {
  draft: { id: string; revision: number; definition: DraftDefinition }
  handlerSource: string
  path: string
  checks: ActionChecks
}

export type ActionChatEvent =
  | { kind: 'doing'; text: string }
  | { kind: 'step'; step: ActionChatStep }
  | { kind: 'entry'; entry: Extract<ActionChatEntry, { who: 'agent' }> }
  | ({ kind: 'draft' } & ActionChatDraft)
  | { kind: 'done' }

export const stoppedChatText = 'Stopped. The draft keeps the last version I saved.'

export function withStep(entries: readonly ActionChatEntry[], step: ActionChatStep): ActionChatEntry[] {
  const last = entries.at(-1)
  return last?.who === 'work'
    ? [...entries.slice(0, -1), { ...last, steps: [...last.steps, step] }]
    : [...entries, { who: 'work', steps: [step] }]
}
