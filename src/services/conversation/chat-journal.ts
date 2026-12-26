import type { PrismaClient, Prisma } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'

type Owner = { project: string; conversation: string; messageId: string; generation: string }
type Pending = 'reserved' | 'dispatched' | 'stopping'
type Terminal = 'completed' | 'cancelled' | 'unknown' | 'unsent'
const messages = {
  cancelled: 'The provider confirmed cancellation. Your message is saved.',
  unknown: 'Delivery could not be confirmed. Your message is saved and will not be resent.',
  unsent: 'This reply stopped before dispatch. Your message is saved.',
}
function where(owner: Owner) {
  return {
    messageId: owner.messageId,
    conversationId: owner.conversation,
    generation: owner.generation,
    message: { role: 'APPRAISE' as const, conversation: { targetProjectId: owner.project } },
  }
}

// The winning transition and visible answer commit together, including during recovery.
async function finish(
  tx: Prisma.TransactionClient,
  owner: Owner,
  from: Pending,
  state: Terminal,
  content: string,
  expiredAt?: Date,
  stopRequested?: boolean,
  records?: readonly ConversationRecord[],
  historyScope?: string,
) {
  const updated = await tx.chatTurn.updateMany({
    where: { ...where(owner), state: from, expiresAt: expiredAt ? { lte: expiredAt } : { gt: new Date() } },
    data: { state, active: null, stopRequested, historyScope },
  })
  if (!updated.count) return false
  await tx.projectConversationMessage.update({
    where: { id: owner.messageId },
    data: { content, ...(records?.length ? { recordsJson: JSON.stringify(records.slice(0, 8)) } : {}) },
  })
  return true
}

export type CaptureCommit = (tx: Prisma.TransactionClient, replyId: string) => Promise<void>
export function chatJournal(
  client: PrismaClient,
  owner: Owner,
  scope?: () => string,
  capture?: () => CaptureCommit | undefined,
) {
  const transition = async (from: Pending, state: Pending, stop = false) => {
    const updated = await client.chatTurn.updateMany({
      where: { ...where(owner), state: from, expiresAt: { gt: new Date() } },
      data: { state, ...(stop ? { stopRequested: true } : {}) },
    })
    return updated.count === 1
  }
  return {
    dispatch: () => transition('reserved', 'dispatched'),
    requestStop: () => transition('dispatched', 'stopping', true),
    unsent: (stopRequested: boolean) =>
      client.$transaction(tx => finish(tx, owner, 'reserved', 'unsent', messages.unsent, undefined, stopRequested)),
    complete: (content: string, records?: readonly ConversationRecord[]) =>
      client.$transaction(async tx => {
        const won = await finish(
          tx,
          owner,
          'dispatched',
          'completed',
          content,
          undefined,
          undefined,
          records,
          scope?.(),
        )
        const commit = won && capture?.()
        if (commit) await commit(tx, owner.messageId)
        return won
      }),
    lost: (reason?: string) =>
      client.$transaction(tx => finish(tx, owner, 'dispatched', 'unknown', reason ?? messages.unknown)),
    stopped: (ack: 'confirmed' | 'unknown', reason?: string) =>
      client.$transaction(tx =>
        ack === 'confirmed'
          ? finish(tx, owner, 'stopping', 'cancelled', messages.cancelled)
          : finish(tx, owner, 'stopping', 'unknown', reason ?? messages.unknown),
      ),
  }
}

export async function reconcileChat(
  tx: Prisma.TransactionClient,
  project: string,
  conversation: string,
  now = new Date(),
) {
  const row = await tx.chatTurn.findUnique({ where: { active: conversation } })
  if (!row || row.expiresAt > now) return
  const owner = { project, conversation, messageId: row.messageId, generation: row.generation }
  const state = row.state === 'reserved' ? 'unsent' : 'unknown'
  await finish(tx, owner, row.state as Pending, state, messages[state], now)
}

export async function recoverChat(client: PrismaClient, project: string, conversation: string, messageId: string) {
  return client.$transaction(async tx => {
    await reconcileChat(tx, project, conversation)
    return tx.chatTurn.findFirst({
      where: { conversationId: conversation, messageId, message: { conversation: { targetProjectId: project } } },
      select: { state: true, stopRequested: true, message: { select: { content: true } } },
    })
  })
}

export async function reserveChat(
  tx: Prisma.TransactionClient,
  project: string,
  conversation: string,
  messageId: string,
  generation: string,
) {
  await reconcileChat(tx, project, conversation)
  if (await tx.chatTurn.findUnique({ where: { active: conversation } }))
    throw new ServiceError('Stop the current reply before sending another message.', 'CONFLICT')
  await tx.chatTurn.create({
    data: {
      messageId,
      conversationId: conversation,
      generation,
      active: conversation,
      state: 'reserved',
      expiresAt: new Date(Date.now() + 185000),
    },
  })
}
