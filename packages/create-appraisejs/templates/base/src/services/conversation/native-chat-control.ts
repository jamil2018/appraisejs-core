import prisma from '@/config/db-config'
import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { runChatTurn } from '../provider-connection/chat-control'
import { ChatLeases, type TextAgent } from '../provider-connection/chat-leases'
import { chatJournal } from './chat-journal'
import { chatReplyCancellation, chatReplyProgress, markChat } from './chat-reply-progress'
import type { bindNativeChatReply } from './native-chat-reply-provider'

const leases = new ChatLeases()
type Bound = Awaited<ReturnType<typeof bindNativeChatReply>>
function oneShot(ask: Bound): TextAgent {
  const stop = new AbortController()
  let pending: Promise<unknown> | undefined
  return {
    async send(prompt, delta) {
      const result = await (pending = ask(prompt, stop.signal, delta))
      if (result.status !== 'completed') throw new Error('Unconfirmed native reply')
      return result.text
    },
    async cancel() {
      stop.abort()
      return 'unknown'
    },
    async close() {
      stop.abort()
      await pending?.catch(() => undefined)
    },
  }
}

export async function controlledNativeReply(
  ask: Bound,
  selection: ChatReplySelection,
  owner: { project: string; conversation: string; messageId: string; generation: string },
  prompt: string,
  name: string,
) {
  const observe = chatReplyProgress.getStore()
  const cancellation = chatReplyCancellation.getStore()
  const timeout = AbortSignal.timeout(180000)
  const identity = ask.identity
  let remaining = 7900
  observe?.({ kind: 'waiting', conversationId: owner.conversation, messageId: owner.messageId })
  const text = await runChatTurn(leases, {
    scope: {
      project: owner.project,
      conversation: owner.conversation,
      workspace: owner.project,
      provider: selection.provider,
      model: selection.model,
      account: identity.accountFingerprint,
      revision: owner.generation,
      runtime: 'bundleSha256' in identity ? identity.bundleSha256 : identity.executableSha256,
      policy: 'ordinary-text-only-v1',
    },
    generation: owner.generation,
    journal: chatJournal(prisma, owner),
    prompt,
    prefix: name + ' reply\n\n',
    signal: cancellation ? AbortSignal.any([timeout, cancellation]) : timeout,
    // The one-shot sender also verifies its account, auth revision and executable before writing.
    verify: async () =>
      Boolean(
        await prisma.projectConversation.findFirst({
          where: { id: owner.conversation, targetProjectId: owner.project },
          select: { id: true },
        }),
      ),
    open: async () => oneShot(ask),
    delta: chunk => {
      const text = chunk.slice(0, remaining)
      if (!text) return
      remaining -= text.length
      markChat('firstText')
      observe?.({ kind: 'delta', text })
    },
  })
  observe?.(text ? { kind: 'settled', text } : { kind: 'settled', failed: true })
}
