import { createHash } from 'node:crypto'
import { chatTurnPolicy } from '@/services/conversation/chat-turn-policy'
import { resolveChatSelection } from '@/lib/conversation/reply-selection'
import { withCommandEvidence, prepareCommandEvidence } from '@/services/conversation/chat-command-evidence'
import { controlledChatReply } from '@/services/conversation/controlled-chat-reply'
import { revalidatePath } from 'next/cache'

import { chatReplyProviderNames, type ChatReplySelection } from '@/lib/conversation/reply-selection'
import {
  chatReplyCancellation,
  chatReplyProgress,
  timeChat,
  markChat as mark,
} from '@/services/conversation/chat-reply-progress'
import { bindChatGptPlainReply } from '@/services/conversation/chatgpt-reply-provider'
import { appendConversationTurn, type AppendConversationTurnInput } from '@/services/conversation/conversation-service'
import {
  chatGptConnection,
  isChatGptConnectionSupported,
  isChatGptReviewMode,
} from '@/services/provider-connection/chatgpt-connection-service'
import { ServiceError } from '@/services/shared/errors'
import { bindProjectChatTools } from '@/services/conversation/project-chat-tools'
import { bindNativeChatReply } from '@/services/conversation/native-chat-reply-provider'

const connect = 'Connect ChatGPT in Integrations → AI providers, then return and send your draft.'
/** Called only after the ordinary Send action has checked the project and handled local intents. */
export async function replyToPlainConversationMessage(
  input: Pick<AppendConversationTurnInput, 'targetProjectId' | 'conversationId' | 'content' | 'idempotencyKey'>,
  replySelection: ChatReplySelection,
) {
  const name = chatReplyProviderNames[replySelection.provider]
  if (isChatGptReviewMode()) {
    throw new ServiceError(`${name} replies are unavailable in this review. Your draft is still here.`, 'CONFLICT')
  }
  return timeChat(replySelection.provider, () => sendPlainReply(input, replySelection, name))
}

async function sendPlainReply(
  input: Pick<AppendConversationTurnInput, 'targetProjectId' | 'conversationId' | 'content' | 'idempotencyKey'>,
  replySelection: ChatReplySelection,

  name: string,
) {
  const selected = resolveChatSelection(replySelection, input.content)
  if (selected.model !== replySelection.model) mark('secondary')
  const routing = replySelection.routing
  const partner =
    routing && !routing.primaryOnly && (routing.autoRoute || routing.delegate)
      ? selected.model === replySelection.model
        ? routing.secondaryModel
        : replySelection.model
      : undefined
  mark('preparationStart')
  const preparation = prepareReply(selected, input.targetProjectId, partner).finally(() => mark('preparationEnd'))
  try {
    return await withCommandEvidence(
      input.content,
      input.targetProjectId,
      () => preparation,
      async binding => {
        const generation = crypto.randomUUID()
        const pending = `${name} reply pending. If the app closed during the request, the reply could not be confirmed.`

        mark('queueStart')
        const turn = await appendConversationTurn({
          ...input,
          replySelection,
          plainProviderReply: true,
          chatGeneration: generation,
          reply: { content: pending },
        })
        mark('queueEnd')
        const reply = turn.messages.find(message => message.role === 'APPRAISE')
        if (!reply) throw new ServiceError('The saved reply slot could not be confirmed.', 'CONFLICT')

        return chatTurnPolicy.run(
          { project: input.targetProjectId, conversation: turn.conversation.id, selection: selected },
          async () => {
            if (!turn.replayed) {
              mark('reserved')
              await controlledChatReply(
                binding.ask,
                selected,
                {
                  project: input.targetProjectId,
                  conversation: turn.conversation.id,
                  messageId: reply.id,
                  generation,
                },
                input.content,
                name,
              )
            }
            revalidatePath('/conversations')
            revalidatePath(`/conversations/${turn.conversation.id}`)
            return turn
          },
        )
      },
    )
  } finally {
    const binding = await preparation.catch(() => undefined)
    if (binding?.native) await binding.ask.dispose?.()
  }
}

async function bindChatGptReply(model: string, targetProjectId: string, onAccount: () => void) {
  const profile = isChatGptConnectionSupported() ? await chatGptConnection.readLookupProfile() : undefined
  if (!profile) throw new ServiceError(connect, 'CONFLICT')
  onAccount()
  const binding = bindChatGptPlainReply(
    () => chatGptConnection.readLookupAccessToken(profile.key),
    AbortSignal.timeout(10_000),
    model,
  ).catch(() => {
    throw new ServiceError(
      'ChatGPT model availability could not be checked. Try Send again. Your draft is still here.',
      'CONFLICT',
    )
  })
  const projectTools = bindProjectChatTools(targetProjectId, {
    approvedMinimalTools: [
      'saved_scenario_inventory',
      'open_workspace_collection',
      'find_saved_workspace_records',
      'read_saved_scenario_outline',
      'read_saved_report_summary',
      'find_published_stage_versions',
      'find_saved_changes_reviews',
      'find_editable_workspace_records',
      'find_current_journey_templates',
      'read_saved_run_evidence',
      'find_saved_report_steps',
      'read_saved_report_assertion',
    ],
  })
  const bound = await binding
  if (bound.status === 'connect') throw new ServiceError(connect, 'CONFLICT')
  if (bound.status === 'model_unavailable')
    throw new ServiceError(
      'The selected model is unavailable for this ChatGPT account. Choose an available model and send again.',
      'CONFLICT',
    )
  const ask = async (content: string, signal: AbortSignal, onDelta?: (delta: string) => void) => {
    const evidence = await prepareCommandEvidence(content, targetProjectId, signal)
    if (evidence) {
      const result = await bound.send(evidence.prompt, signal, onDelta, undefined, undefined, true)
      if (result.status !== 'completed') return result
      return {
        status: 'grounded' as const,
        text: (evidence.text + '\n\n' + result.text).slice(0, 7900),
        analysis: true as const,
        records: [...evidence.records],
      }
    }
    return bound.send(content, signal, onDelta, projectTools, text =>
      chatReplyProgress.getStore()?.({ kind: 'tool_result', text }),
    )
  }
  return Object.assign(ask, {
    identity: {
      accountFingerprint: createHash('sha256').update(profile.key).digest('hex'),
      protocol: 'chatgpt-plan-responses/v1' as const,
    },
  })
}

async function prepareReply(replySelection: ChatReplySelection, targetProjectId: string, partner?: string) {
  const observe = chatReplyProgress.getStore()
  const cancellation = chatReplyCancellation.getStore()
  cancellation?.throwIfAborted()
  // Avoid flashing connection checks when a warm binding resolves immediately.

  let stage: 'account' | 'models' = 'account'
  const show = () => {
    if (!cancellation?.aborted) observe?.({ kind: 'preparing', stage })
  }
  let shown = false
  const timer = setTimeout(() => {
    shown = true
    show()
  }, 350)

  try {
    const onAccount = () => {
      cancellation?.throwIfAborted()
      mark('account')
      stage = 'models'
      if (shown) show()
    }
    const ask =
      replySelection.provider === 'CHATGPT'
        ? { native: false as const, ask: await bindChatGptReply(replySelection.model, targetProjectId, onAccount) }
        : {
            native: true as const,
            ask: await bindNativeChatReply(
              replySelection.provider,
              replySelection.model,
              onAccount,
              targetProjectId,
              partner,
            ),
          }
    if (cancellation?.aborted && ask.native) await ask.ask.dispose?.()
    cancellation?.throwIfAborted()
    mark('models')
    return ask
  } finally {
    clearTimeout(timer)
  }
}
