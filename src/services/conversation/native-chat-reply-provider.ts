import { z } from 'zod'

import {
  chatReplyProviderNames,
  type ChatReplyCatalog,
  type NativeChatReplyProvider,
} from '@/lib/conversation/reply-selection'
import { parseManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import { managedJourneyProviderEnabled } from '@/services/coordinator/app-managed-provider-sender'
import { getManagedJourneyModelOptions } from '@/services/coordinator/app-managed-journey-models'
import { bindClaudeCodeJourneySender } from '@/services/provider-connection/claude-code-journey-sender'
import { bindCursorJourney } from '@/services/provider-connection/cursor-connection-service'
import { ServiceError } from '@/services/shared/errors'

const replySchema = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
} as const
const resultSchema = z.object({ answer: z.string().trim().min(1) }).strict()

export async function readNativeChatReplyModels(
  provider: NativeChatReplyProvider,
): Promise<ChatReplyCatalog[NativeChatReplyProvider]> {
  if (!managedJourneyProviderEnabled(provider)) return { models: [], state: 'unsupported' }
  const models = (await getManagedJourneyModelOptions(provider)) ?? []
  return { models, state: models.length ? 'available' : 'unavailable' }
}

/** Bind the same verified account, executable and isolated tool-free transport that Journey uses. */
export async function bindNativeChatReply(provider: NativeChatReplyProvider, model: string) {
  const name = chatReplyProviderNames[provider]
  const unavailable = () =>
    new ServiceError(`Check ${name} in Integrations → AI providers, then return and send your draft.`, 'CONFLICT')
  if (!managedJourneyProviderEnabled(provider))
    throw new ServiceError(
      `${name} replies require a supported runtime on this computer. Your draft is still here.`,
      'CONFLICT',
    )
  const bind = provider === 'CLAUDE_CODE' ? bindClaudeCodeJourneySender : bindCursorJourney
  const sender = await bind().catch(() => {
    throw unavailable()
  })
  const catalog = await readNativeChatReplyModels(provider)
  if (catalog.state !== 'available') throw unavailable()
  if (!catalog.models.some(option => option.value === model))
    throw new ServiceError(
      `The selected ${name} model is unavailable. Choose an available model and send again.`,
      'CONFLICT',
    )
  const preferences = parseManagedWorkerPreferences(provider, { managedWorkerModel: model })
  return async (content: string, signal: AbortSignal) => {
    const prompt =
      'Answer the following user message for Appraise Chat. Do not access tools, files or workspace data. Reply as a JSON object with the answer field.\n\n' +
      JSON.stringify({ message: content })
    const raw = await sender.run(prompt, replySchema, preferences, signal)
    const parsed = resultSchema.parse(JSON.parse(raw))
    return { status: 'completed', text: parsed.answer.slice(0, 7900) } as const
  }
}
