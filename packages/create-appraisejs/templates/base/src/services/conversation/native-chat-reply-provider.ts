import { z } from 'zod'

import {
  chatReplyProviderNames,
  type ChatReplyCatalog,
  type NativeChatReplyProvider,
} from '@/lib/conversation/reply-selection'
import { parseManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import { managedJourneyProviderEnabled } from '@/services/coordinator/app-managed-provider-sender'
import { getManagedJourneyModelOptions } from '@/services/coordinator/app-managed-journey-models'
import { ClaudeCodeJourneyFailure } from '@/services/provider-connection/claude-code-cli'
import { bindClaudeCodeJourneySender } from '@/services/provider-connection/claude-code-journey-sender'
import { bindCursorJourney } from '@/services/provider-connection/cursor-connection-service'
import { ServiceError } from '@/services/shared/errors'

export async function readNativeChatReplyModels(
  provider: NativeChatReplyProvider,
): Promise<ChatReplyCatalog[NativeChatReplyProvider]> {
  if (!managedJourneyProviderEnabled(provider)) return { models: [], state: 'unsupported' }
  const models = (await getManagedJourneyModelOptions(provider)) ?? []
  return { models, state: models.length ? 'available' : 'unavailable' }
}

/** Bind the same verified account, executable and isolated tool-free transport that Journey uses. */
export async function bindNativeChatReply(provider: NativeChatReplyProvider, model: string, onAccount?: () => void) {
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
  onAccount?.()
  const models = await sender.modelOptions().catch(() => undefined)
  if (!models?.length) throw unavailable()
  if (!models.some(option => option.value === model))
    throw new ServiceError(
      `The selected ${name} model is unavailable. Choose an available model and send again.`,
      'CONFLICT',
    )
  const preferences = parseManagedWorkerPreferences(provider, { managedWorkerModel: model })
  const ask = async (content: string, signal: AbortSignal, onDelta?: (text: string) => void) => {
    signal.throwIfAborted()
    let raw: string
    try {
      raw = await sender.run(content, undefined, preferences, signal, undefined, text => {
        if (!signal.aborted) onDelta?.(text)
      })
    } catch (error) {
      if (error instanceof ClaudeCodeJourneyFailure && error.reason === 'TERMINAL_AUTHORIZATION')
        return { status: 'connect' } as const
      throw error
    }
    signal.throwIfAborted()
    const answer = z.string().trim().min(1).parse(raw)
    return { status: 'completed', text: answer.slice(0, 7900) } as const
  }
  return Object.assign(ask, { identity: sender.identity })
}
