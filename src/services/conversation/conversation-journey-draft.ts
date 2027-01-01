import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import type { Prisma } from '@prisma/client'
import { journeyModelForChat, preferredEnvironment } from '@/lib/workspace-defaults/defaults'
import { listJourneyEnvironments } from '@/services/environment/environment-service'
import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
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

  // Resolve only on first allocation, in the same transaction. Persist the suggested ID, never a browser grant.
  const defaults = await readEffectiveDefaults(targetProjectId, tx)
  const model = journeyModelForChat(input.selection, defaults.journey)
  const environmentId = preferredEnvironment(
    (await listJourneyEnvironments(targetProjectId, tx)).filter(env => env.browserScope),
    defaults,
    'journeyExplorationEnvironmentId',
  )
  const result = await createQualityJourneyDraft(
    {
      targetProjectId,
      idempotencyKey: `chat-brief:${conversationId}:${input.idempotencyKey}`,
      requirement: { objective: input.objective, ...(environmentId && { environmentIds: [environmentId] }) },
      managedWorkerProvider: model?.provider ?? 'CHATGPT',
      managedWorkerModel: model?.model,
      managedWorkerEffort: model?.effort,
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
