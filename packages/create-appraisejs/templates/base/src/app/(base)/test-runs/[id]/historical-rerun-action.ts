'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { verifySavedChatRerun } from '@/services/conversation/chat-historical-rerun'
import { submitHistoricalRerun } from '@/services/test-run/historical-rerun-service'
import { ServiceError } from '@/services/shared/errors'

const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const request = z
  .object({
    testRunId: qualityJourneyIdentifierSchema,
    scenarioRevisionId: qualityJourneyIdentifierSchema.optional(),
    projectId: qualityJourneyIdentifierSchema,
    reviewHash: hash,
    chat: z.object({ conversationId: z.string().uuid(), messageId: z.string().uuid() }).strict().optional(),
    permission: z.object({ executionConsentId: qualityJourneyIdentifierSchema, scopeHash: hash }).strict().optional(),
  })
  .strict()

export async function historicalRerunAction(input: unknown) {
  try {
    const { projectId, chat, ...value } = request.parse(input)
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) throw new ServiceError('Reopen the run in its original project.', 'CONFLICT', 409)
    if (chat) await verifySavedChatRerun({ ...chat, ...value, targetProjectId: project.id })
    const result = await submitHistoricalRerun({ ...value, targetProjectId: project.id })
    revalidatePath('/test-runs')
    revalidatePath(`/test-runs/${value.testRunId}`)
    if (chat && result.status === 'started') revalidatePath(`/conversations/${chat.conversationId}`)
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
