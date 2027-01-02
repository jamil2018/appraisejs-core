import { agentMemory } from '../coordinator/agent-memory'
import { historyScope, lookupHistoryScope, recentChatContext } from './chat-history'
import { projectChatDeadlineMs } from './chatgpt-project-continuation'
import { chatTurnPolicy, replyPrefix } from './chat-turn-policy'
import { createHash } from 'node:crypto'
import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { runChatTurn } from '../provider-connection/chat-control'
import { asChatGptRequestError, chatGptRequestError } from '../provider-connection/chatgpt-request-error'
import { ChatLeases, type TextAgent } from '../provider-connection/chat-leases'
import { chatJournal } from './chat-journal'
import { chatReplyCancellation, chatReplyProgress, markChat } from './chat-reply-progress'

const leases = new ChatLeases()
const rejectedReplies = {
  interrupted: 'Appraise stopped this reply before it could be confirmed. Your message is saved.',
  invalid_tool: 'Appraise could not verify the requested project tool or arguments. No tool was run.',
  scope_unavailable: 'The project is unavailable. Select a project and send again.',
}
const saved = ' Your message is saved and will not be resent.'

type Reply =
  | {
      status: 'completed' | 'grounded'
      text: string
      records?: readonly ConversationRecord[]
      analysis?: boolean
      localOutput?: boolean
      /** The provider wrote the text from project lookups, so it can inform the next message. */
      lookup?: boolean
    }
  | { status: keyof typeof rejectedReplies | 'connect' | 'unconfirmed' }
type Bound = ((content: string, signal: AbortSignal, onDelta: (text: string) => void) => Promise<Reply>) & {
  identity: { accountFingerprint: string } & (
    { bundleSha256: string } | { executableSha256: string } | { protocol: 'chatgpt-plan-responses/v1' }
  )
}

function oneShot(ask: Bound, receive: (result: Reply) => void, refuse: (error: unknown) => void): TextAgent {
  const stop = new AbortController()
  let pending: Promise<unknown> | undefined
  return {
    async send(prompt, delta) {
      const request = ask(prompt, stop.signal, delta)
      pending = request
      const result = await request.catch((error: unknown) => {
        refuse(error)
        throw error
      })
      receive(result)
      if (result.status !== 'completed' && result.status !== 'grounded') throw new Error('Unconfirmed agent reply')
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

function informsNextMessage(result: Extract<Reply, { text: string }>, prompt: string) {
  const ownWords = result.status === 'completed' && !result.localOutput
  return ownWords && (result.lookup === true || !result.records?.length) && !prompt.trimStart().startsWith('/')
}

export async function controlledChatReply(
  ask: Bound,
  selection: ChatReplySelection,
  owner: { project: string; conversation: string; messageId: string; generation: string },
  prompt: string,
  name: string,
) {
  const observe = chatReplyProgress.getStore()
  const cancellation = chatReplyCancellation.getStore()
  const timeout = AbortSignal.timeout(selection.provider === 'CHATGPT' ? projectChatDeadlineMs : 180_000)
  const identity = ask.identity
  const runtime =
    'bundleSha256' in identity
      ? identity.bundleSha256
      : 'executableSha256' in identity
        ? identity.executableSha256
        : identity.protocol
  const journeyId = chatTurnPolicy.getStore()?.journeyId
  const scope = historyScope(
    selection.provider,
    journeyId ? JSON.stringify([identity.accountFingerprint, journeyId]) : identity.accountFingerprint,
  )
  let reusable = false
  let lookup = false
  let records: readonly ConversationRecord[] = []
  let grounded = false
  let local = false
  let failure: string | undefined
  const chatGpt = selection.provider === 'CHATGPT'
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
      runtime,
      policy: 'project-catalogue-v1',
    },
    generation: owner.generation,
    journal: chatJournal(prisma, owner, () => (reusable ? (lookup ? lookupHistoryScope(scope) : scope) : 'excluded')),
    prompt,
    get prefix() {
      return local ? '' : replyPrefix(name)
    },
    signal: cancellation ? AbortSignal.any([timeout, cancellation]) : timeout,
    // The one-shot sender also verifies its account, auth revision and executable before writing.
    verify: async () =>
      Boolean(
        await prisma.projectConversation.findFirst({
          where: { id: owner.conversation, targetProjectId: owner.project },
          select: { id: true },
        }),
      ),
    open: async () => {
      const policy = chatTurnPolicy.getStore()
      if (policy && !prompt.trimStart().startsWith('/')) {
        const context = await recentChatContext(prisma, owner, selection.provider, scope, journeyId)
        policy.history = context.history
        if (policy.project === owner.project && policy.conversation === owner.conversation) {
          policy.memory = await agentMemory(
            prisma,
            owner.project,
            [
              ...context.history
                .slice(-2)
                .filter(t => t.role === 'user')
                .map(t => t.content),
              prompt,
            ].join(' '),
            'CHAT',
          )
        }
        // This is an opaque identity for one project conversation and verified provider.
        // A fresh provider session reconstructs its bounded context from saved turns.
        if (!selection.routing?.primaryOnly) {
          policy.session = {
            key: createHash('sha256')
              .update(
                JSON.stringify([
                  journeyId ? 'journey-discussion:' + journeyId : 'appraise.chat-session/v1',
                  owner.project,
                  owner.conversation,
                  selection.provider,
                  selection.model,
                  ...(selection.effort ? [selection.effort] : []),
                  selection.routing ?? null,
                  identity.accountFingerprint,
                  runtime,
                  'project-catalogue-v1',
                ]),
              )
              .digest('hex'),
            ...(context.previousTurn ? { previousTurn: context.previousTurn } : {}),
            turn: owner.messageId,
          }
        }
      }
      const receive = (result: Reply) => {
        if ('text' in result) {
          records = result.records ?? []
          lookup = result.lookup === true
          reusable = informsNextMessage(result, prompt)
          grounded = result.status === 'grounded'
          local = grounded && !result.analysis
        } else if (result.status === 'connect') {
          failure = name + ' disconnected. Reconnect in Settings → AI providers and send a new message.'
        } else if (result.status !== 'unconfirmed') failure = rejectedReplies[result.status]
      }
      return oneShot(ask, receive, error => {
        const reason = chatGpt && asChatGptRequestError(error)
        if (reason) failure = reason.message + saved
      })
    },
    failure: () => {
      if (cancellation?.aborted) return
      return chatGpt && timeout.aborted ? chatGptRequestError('timeout').message + saved : failure
    },
    records: () => records,
    delta: chunk => {
      const text = chunk.slice(0, remaining)
      if (!text) return
      remaining -= text.length
      markChat('firstText')
      observe?.({ kind: 'delta', text })
    },
  })
  observe?.(
    text
      ? { kind: 'settled', text, ...(grounded ? { source: 'appraise' as const } : {}) }
      : { kind: 'settled', failed: true },
  )
  return Boolean(text) && !local
}
