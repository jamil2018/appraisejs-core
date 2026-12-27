'use server'

import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { startChatRerun } from '@/services/conversation/chat-historical-rerun'
import { finishRerun, startReviewedRerun } from '@/services/test-run/historical-rerun-service'
import { ServiceError } from '@/services/shared/errors'

const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const request = z
  .object({
    testRunId: qualityJourneyIdentifierSchema,
    scenarioRevisionId: qualityJourneyIdentifierSchema.optional(),
    projectId: qualityJourneyIdentifierSchema,
    reviewHash: hash,
    chat: z.object({ conversationId: z.guid(), messageId: z.guid() }).strict().optional(),
  })
  .strict()

export async function historicalRerunAction(input: unknown) {
  try {
    const { projectId, chat, ...value } = request.parse(input)
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) throw new ServiceError('Reopen the run in its original project.', 'CONFLICT', 409)
    const scope = { ...value, targetProjectId: project.id }
    const { work, ...result } = await (chat ? startChatRerun({ ...chat, ...scope }) : startReviewedRerun(scope))
    if (work) after(() => finishRerun(work))
    revalidatePath('/test-runs')
    revalidatePath(`/test-runs/${value.testRunId}`)
    if (chat) revalidatePath(`/conversations/${chat.conversationId}`)
    return result
  } catch (error) {
    return {
      status: 'error' as const,
      message:
        error instanceof ServiceError
          ? error.message
          : 'Appraise could not confirm this request. Reopen the run to check its activity.',
    }
  }
}
