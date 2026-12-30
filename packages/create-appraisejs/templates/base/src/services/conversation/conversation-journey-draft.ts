import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import type { Prisma } from '@prisma/client'
import { createQualityJourneyDraft, getQualityJourneyDraft } from '@/services/coordinator/quality-journey-draft-service'
import { ServiceError } from '@/services/shared/errors'

/** Allocate at most one canonical brief in the transaction that saves its offer. */
export async function prepareConversationJourneyDraft(
  input: {
    targetProjectId: string
    conversationId: string
    idempotencyKey: string
    objective: string
    selection?: ChatReplySelection
  },
  tx: Prisma.TransactionClient,
) {
  const { targetProjectId, conversationId } = input
  const chat = await tx.projectConversation.findFirst({
    where: { id: conversationId, targetProjectId },
    select: { journeyDraftId: true },
  })
  if (!chat) throw new ServiceError('Conversation not found in this project.', 'NOT_FOUND', 404)
  if (chat.journeyDraftId)
    return {
      replayed: true,
      draft: await getQualityJourneyDraft({ draftId: chat.journeyDraftId, targetProjectId }, tx),
    }

  const result = await createQualityJourneyDraft(
    {
      targetProjectId,
      idempotencyKey: `chat-brief:${conversationId}:${input.idempotencyKey}`,
      requirement: { objective: input.objective },
      managedWorkerProvider: input.selection?.provider ?? 'CHATGPT',
      managedWorkerModel: input.selection?.model,
      managedWorkerEffort: input.selection?.effort,
    },
    tx,
  )
  const linked = await tx.projectConversation.updateMany({
    where: { id: conversationId, targetProjectId, journeyDraftId: null },
    data: { journeyDraftId: result.draft.id },
  })
  if (linked.count !== 1) throw new ServiceError('The brief changed. Reopen this chat to continue.', 'CONFLICT')
  return result
}
