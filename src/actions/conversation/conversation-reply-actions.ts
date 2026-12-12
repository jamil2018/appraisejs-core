import { controlledNativeReply } from '@/services/conversation/native-chat-control'
import { revalidatePath } from 'next/cache'

import prisma from '@/config/db-config'
import { chatReplyProviderNames, type ChatReplySelection } from '@/lib/conversation/reply-selection'
import {
  chatReplyCancellation,
  chatReplyProgress,
  timeChat,
  markChat as mark,
} from '@/services/conversation/chat-reply-progress'
import { bindChatGptPlainReply } from '@/services/conversation/chatgpt-reply-provider'
import {
  appendConversationTurn,
  type AppendConversationTurnInput,
  type ConversationTurn,
} from '@/services/conversation/conversation-service'
import {
  chatGptConnection,
  isChatGptConnectionSupported,
  isChatGptReviewMode,
} from '@/services/provider-connection/chatgpt-connection-service'
import { ServiceError } from '@/services/shared/errors'
import { bindProjectChatTools } from '@/services/conversation/project-chat-tools'
import { bindNativeChatReply } from '@/services/conversation/native-chat-reply-provider'

const connect = 'Connect ChatGPT in Integrations → AI providers, then return and send your draft.'
const rejectedReplies = {
  interrupted: 'Appraise stopped this reply before it could be confirmed. Your message is saved.',
  invalid_tool: 'Appraise could not verify the requested project tool or arguments. No tool was run.',
  scope_unavailable: 'The project is unavailable. Select a project and send again.',
  rejected: 'ChatGPT rejected this request. This message is saved. Check the selected model and try a new message.',
  restricted:
    'ChatGPT plan usage is restricted for this request. This message is saved. Check the account’s permissions in Integrations → AI providers.',
  rate_limit:
    'ChatGPT is temporarily limiting requests. This message is saved. Check ChatGPT Settings → Usage or try a new message later.',
}
const disconnected = (name: string) =>
  `${name} disconnected while sending. This message is saved. Reconnect in Integrations → AI providers and retry.`

function disconnectedMessages(provider: ChatReplySelection['provider']) {
  const current = disconnected(chatReplyProviderNames[provider])
  return provider === 'CURSOR' ? [current, disconnected('Cursor')] : [current]
}

export function isRetryableConversationReply(turn: ConversationTurn, selection: ChatReplySelection) {
  return turn.messages.some(
    message => message.role === 'APPRAISE' && disconnectedMessages(selection.provider).includes(message.content),
  )
}

/** Called only after the ordinary Send action has checked the project and handled local intents. */
export async function replyToPlainConversationMessage(
  input: Pick<AppendConversationTurnInput, 'targetProjectId' | 'conversationId' | 'content' | 'idempotencyKey'>,
  replySelection: ChatReplySelection,
  retry?: ConversationTurn,
) {
  const name = chatReplyProviderNames[replySelection.provider]
  if (isChatGptReviewMode()) {
    throw new ServiceError(`${name} replies are unavailable in this review. Your draft is still here.`, 'CONFLICT')
  }
  return timeChat(replySelection.provider, () => sendPlainReply(input, replySelection, retry, name))
}

async function sendPlainReply(
  input: Pick<AppendConversationTurnInput, 'targetProjectId' | 'conversationId' | 'content' | 'idempotencyKey'>,
  replySelection: ChatReplySelection,
  retry: ConversationTurn | undefined,
  name: string,
) {
  const binding = await prepareReply(replySelection, input.targetProjectId)
  const generation =
    !retry && binding.native && process.env.APPRAISE_CHAT_CONTROL === '1' ? crypto.randomUUID() : undefined
  const pending = `${name} reply pending. If the app closed during the request, the reply could not be confirmed.`

  const turn =
    retry ??
    (await appendConversationTurn({
      ...input,
      replySelection,
      plainProviderReply: true,
      chatGeneration: generation,
      reply: { content: pending },
    }))
  const reply = turn.messages.find(message => message.role === 'APPRAISE')
  if (!reply) throw new ServiceError('The saved reply slot could not be confirmed.', 'CONFLICT')
  const replySlot = { id: reply.id, conversationId: turn.conversation.id, role: 'APPRAISE' as const }
  if (generation && binding.native) {
    if (!turn.replayed) {
      mark('reserved')
      await controlledNativeReply(
        binding.ask,
        replySelection,
        { project: input.targetProjectId, conversation: turn.conversation.id, messageId: reply.id, generation },
        input.content,
        name,
      )
    }
  } else {
    await deliverReply({
      retry,
      turn,
      replySlot,
      replySelection,
      ask: binding.ask,
      pending,
      name,
      content: input.content,
    })
  }
  revalidatePath('/conversations')
  revalidatePath(`/conversations/${turn.conversation.id}`)
  return turn
}

async function bindChatGptReply(model: string, targetProjectId: string, onAccount: () => void) {
  const profile = isChatGptConnectionSupported() ? await chatGptConnection.readLookupProfile() : undefined
  if (!profile) throw new ServiceError(connect, 'CONFLICT')
  onAccount()
  const bound = await bindChatGptPlainReply(
    () => chatGptConnection.readLookupAccessToken(profile.key),
    AbortSignal.timeout(10_000),
    model,
  ).catch(() => {
    throw new ServiceError(
      'ChatGPT model availability could not be checked. Try Send again. Your draft is still here.',
      'CONFLICT',
    )
  })
  if (bound.status === 'connect') throw new ServiceError(connect, 'CONFLICT')
  if (bound.status === 'model_unavailable')
    throw new ServiceError(
      'The selected model is unavailable for this ChatGPT account. Choose an available model and send again.',
      'CONFLICT',
    )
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
  return (content: string, signal: AbortSignal, onDelta?: (delta: string) => void) =>
    bound.send(content, signal, onDelta, projectTools, text =>
      chatReplyProgress.getStore()?.({ kind: 'tool_result', text }),
    )
}

type Ask = Awaited<ReturnType<typeof bindChatGptReply>> | Awaited<ReturnType<typeof bindNativeChatReply>>
type Result = Awaited<ReturnType<typeof requestReply>>
async function requestReply(ask: Ask, content: string, provider: ChatReplySelection['provider']) {
  const observe = chatReplyProgress.getStore()
  const cancellation = chatReplyCancellation.getStore()
  mark('dispatch')
  observe?.({ kind: 'waiting' })
  const timeout = AbortSignal.timeout(provider === 'CHATGPT' ? 45_000 : 180_000)
  const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout
  let remaining = 7900
  const request = observe
    ? ask(content, signal, delta => {
        if (signal.aborted || !remaining || !delta) return
        mark('firstText')
        const text = delta.slice(0, remaining)
        remaining -= text.length
        if (text) observe({ kind: 'delta', text })
      })
    : ask(content, signal)
  const received = await request.catch(() => ({
    status: signal.aborted ? ('interrupted' as const) : ('unconfirmed' as const),
  }))
  const result = signal.aborted ? { status: 'interrupted' as const } : received
  mark(
    result.status === 'completed' || result.status === 'grounded'
      ? 'completed'
      : result.status === 'interrupted'
        ? 'interrupted'
        : 'failed',
  )

  return result
}
function replyContent(result: Result, name: string) {
  return result.status === 'grounded'
    ? result.text
    : result.status === 'completed'
      ? `${name} reply\n\n${result.text}`
      : result.status === 'connect'
        ? disconnected(name)
        : result.status === 'unconfirmed'
          ? `${name} did not confirm a reply. This message is saved. You can send a follow-up to try again.`
          : rejectedReplies[result.status]
}
function notifyReply(result: Result) {
  const observe = chatReplyProgress.getStore()
  observe?.(
    result.status === 'grounded'
      ? { kind: 'settled', text: result.text, source: 'appraise' }
      : result.status === 'completed'
        ? { kind: 'settled', text: result.text }
        : { kind: 'settled', failed: true },
  )
}

async function prepareReply(replySelection: ChatReplySelection, targetProjectId: string) {
  const observe = chatReplyProgress.getStore()
  const cancellation = chatReplyCancellation.getStore()
  cancellation?.throwIfAborted()
  observe?.({ kind: 'preparing', stage: 'account' })
  const onAccount = () => {
    cancellation?.throwIfAborted()
    mark('account')
    observe?.({ kind: 'preparing', stage: 'models' })
  }
  const ask =
    replySelection.provider === 'CHATGPT'
      ? { native: false as const, ask: await bindChatGptReply(replySelection.model, targetProjectId, onAccount) }
      : {
          native: true as const,
          ask: await bindNativeChatReply(replySelection.provider, replySelection.model, onAccount),
        }
  cancellation?.throwIfAborted()
  mark('models')
  return ask
}

async function deliverReply({
  retry,
  turn,
  replySlot,
  replySelection,
  ask,
  pending,
  name,
  content,
}: {
  retry?: ConversationTurn
  turn: ConversationTurn
  replySlot: { id: string; conversationId: string; role: 'APPRAISE' }
  replySelection: ChatReplySelection
  ask: Ask
  pending: string
  name: string
  content: string
}) {
  const ownsReply = retry
    ? (
        await prisma.projectConversationMessage.updateMany({
          where: { ...replySlot, content: { in: disconnectedMessages(replySelection.provider) } },
          data: { content: pending },
        })
      ).count === 1
    : !turn.replayed
  if (ownsReply) {
    mark('reserved')
    const result = await requestReply(ask, content, replySelection.provider)
    const answer = replyContent(result, name)
    await prisma.projectConversationMessage.updateMany({
      where: { ...replySlot, content: pending },
      data: {
        content: answer,
        ...(result.status === 'grounded' && result.records.length
          ? { recordsJson: JSON.stringify(result.records) }
          : {}),
      },
    })
    mark('persisted')
    notifyReply(result)
    if (result.status === 'connect') {
      revalidatePath(`/conversations/${turn.conversation.id}`)
      throw new ServiceError(
        `Check ${name} in Integrations → AI providers and send again to retry this saved message.`,
        'CONFLICT',
      )
    }
  }
}
