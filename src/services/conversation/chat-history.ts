import { createHash } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { chatReplyProviderNames, type ChatReplySelection } from '@/lib/conversation/reply-selection'

export type ChatHistory = Array<{ role: 'user' | 'assistant'; content: string }>

export function historyScope(provider: ChatReplySelection['provider'], account: string) {
  return createHash('sha256')
    .update(JSON.stringify([provider, account]))
    .digest('hex')
}

/** The provider session holds only the lookup request, so the next message must carry this answer again. */
export const lookupHistoryScope = (scope: string) => scope + ':lookup'

export async function recentChatHistory(
  client: PrismaClient,
  owner: { project: string; conversation: string; messageId: string; generation: string },
  provider: ChatReplySelection['provider'],
  scope: string,
): Promise<ChatHistory> {
  return (await recentChatContext(client, owner, provider, scope)).history
}

/** The predecessor is usable only when the immediately preceding exchange is eligible. */
export async function recentChatContext(
  client: PrismaClient,
  owner: { project: string; conversation: string; messageId: string; generation: string },
  provider: ChatReplySelection['provider'],
  scope: string,
  journeyId?: string,
): Promise<{ history: ChatHistory; previousTurn?: string }> {
  const current = await client.chatTurn.findFirst({
    where: {
      messageId: owner.messageId,
      conversationId: owner.conversation,
      generation: owner.generation,
      message: { conversation: { targetProjectId: owner.project } },
    },
    select: { message: { select: { ordinal: true } } },
  })
  if (!current || current.message.ordinal <= 2) return { history: [] }
  const rows = await client.projectConversationMessage.findMany({
    where: {
      conversationId: owner.conversation,
      conversation: { targetProjectId: owner.project },
      ordinal: { lt: current.message.ordinal - 1 },
    },
    select: {
      id: true,
      role: true,
      content: true,
      turnId: true,
      contextJson: true,
      recordsJson: true,
      caseDeletionReviewJson: true,
      chatTurn: { select: { state: true, historyScope: true } },
    },
    orderBy: { ordinal: 'desc' },
    take: 24,
  })
  const history: ChatHistory = []
  let previousTurn: string | undefined
  let remaining = 24000
  const prefix = chatReplyProviderNames[provider] + ' reply · '
  for (let i = 0; i < rows.length - 1; i++) {
    const answer = rows[i],
      question = rows[i + 1],
      lookup = answer.chatTurn?.historyScope === lookupHistoryScope(scope)
    if (
      answer.role !== 'APPRAISE' ||
      question.role !== 'USER' ||
      answer.turnId !== question.turnId ||
      answer.chatTurn?.state !== 'completed' ||
      !answer.content.startsWith(prefix) ||
      answer.contextJson ||
      (journeyId ? !matchesJourney(question.contextJson, journeyId) : question.contextJson) ||
      (answer.recordsJson && !lookup) ||
      question.recordsJson ||
      [answer, question].some(row => row.caseDeletionReviewJson) ||
      question.content.trimStart().startsWith('/')
    )
      continue
    // A legacy exchange cannot be attributed to the current provider account.
    if (answer.chatTurn.historyScope !== scope && !lookup) continue
    const split = answer.content.indexOf('\n\n')
    if (split <= 0) continue
    const text = answer.content.slice(split + 2)
    remaining -= question.content.length + text.length
    if (remaining < 0) break
    if (i === 0 && !lookup) previousTurn = answer.id
    if (text) history.unshift({ role: 'assistant', content: text })
    history.unshift({ role: 'user', content: question.content })
  }
  return { history, ...(previousTurn ? { previousTurn } : {}) }
}

function matchesJourney(raw: string | null, id: string) {
  try {
    const context = raw && JSON.parse(raw)
    return context?.kind === 'QUALITY_JOURNEY' && context.id === id && !context.file
  } catch {
    return false
  }
}
