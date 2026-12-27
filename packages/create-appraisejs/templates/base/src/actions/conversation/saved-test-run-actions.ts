'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { startReviewedTestRun } from '@/services/conversation/saved-test-run'
import { ServiceError } from '@/services/shared/errors'

const order = z
  .object({
    projectId: qualityJourneyIdentifierSchema,
    conversationId: z.guid(),
    messageId: z.string().min(1).max(200),
    reviewHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

export async function startSavedTestRunAction(input: unknown) {
  const parsed = order.safeParse(input)
  if (!parsed.success) return { success: false as const, error: 'Reload this chat and try again.' }
  const { projectId, reviewHash, ...message } = parsed.data
  try {
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) throw new ServiceError('This chat belongs to a different project.', 'CONFLICT')
    await startReviewedTestRun({ targetProjectId: projectId, ...message }, reviewHash)
    revalidatePath(`/conversations/${message.conversationId}`)
    revalidatePath('/test-runs')
    return { success: true as const }
  } catch (error) {
    return {
      success: false as const,
      error: error instanceof ServiceError ? error.message : 'The tests could not start. Reload this chat to check.',
    }
  }
}
