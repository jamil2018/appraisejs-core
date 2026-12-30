import { chatReplyProviderNames, type ChatReplySelection } from '@/lib/conversation/reply-selection'
import {
  bindManagedJourneySender,
  managedJourneyProviderEnabled,
} from '@/services/coordinator/app-managed-provider-sender'
import { readChatGptJourneyConnection } from '@/services/coordinator/chatgpt-journey-sender'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'
import { asChatGptRequestError } from '@/services/provider-connection/chatgpt-request-error'
import { ClaudeCodeJourneyFailure } from '@/services/provider-connection/claude-code-cli'
import { ServiceError } from '@/services/shared/errors'

const REQUEST_TIMEOUT_MS = 180_000

export type AskActionAgent = (prompt: string, schema: object, signal: AbortSignal) => Promise<string>

/** The senders word their errors for Journeys, and other errors can hold provider text. Neither is shown here. */
function providerError(name: string, error: unknown) {
  const refused = asChatGptRequestError(error)
  if (refused) return refused
  const reason = error instanceof ClaudeCodeJourneyFailure ? error.reason : null
  if (reason === 'TERMINAL_AUTHORIZATION')
    return new ServiceError(`${name} is signed out. Reconnect it in Integrations → AI providers.`, 'CONFLICT')
  if (reason === 'TERMINAL_RATE_LIMIT')
    return new ServiceError(`${name} is limiting requests right now. Wait a little, then send again.`, 'CONFLICT')
  return new ServiceError(`${name} didn’t finish its reply. Send your message again.`, 'CONFLICT')
}

/** Sends each request to the chosen provider and model. It never falls back to another one. */
export function bindActionAgent({ effort, model, provider }: ChatReplySelection): AskActionAgent {
  const name = chatReplyProviderNames[provider]
  if (isChatGptReviewMode() || !managedJourneyProviderEnabled(provider))
    throw new ServiceError(`${name} can’t be used on this computer. Choose another provider.`, 'CONFLICT')
  const bind = async () => {
    const account = provider === 'CHATGPT' ? (await readChatGptJourneyConnection())?.key : null
    return bindManagedJourneySender(
      provider,
      { managedWorkerModel: model, ...(effort ? { managedWorkerEffort: effort } : {}) },
      account,
    )
  }
  return async (prompt, schema, signal) => {
    // A binding serves one request, and checks the account again for each.
    const sender = await bind().catch(error => {
      throw (
        asChatGptRequestError(error) ??
        new ServiceError(`Check ${name} in Integrations → AI providers, then send again.`, 'CONFLICT')
      )
    })
    signal.throwIfAborted()
    const limit = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    try {
      return await sender.run(prompt, schema as Record<string, unknown>, {
        attemptId: crypto.randomUUID(),
        signal: limit,
      })
    } catch (error) {
      signal.throwIfAborted()
      throw providerError(name, error)
    }
  }
}
