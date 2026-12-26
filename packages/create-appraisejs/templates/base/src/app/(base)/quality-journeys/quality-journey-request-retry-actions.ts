'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { retryEndedRequest } from '@/services/coordinator/app-managed-ended-request'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { ServiceError } from '@/services/shared/errors'

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const request = z
  .object({
    journeyId: z.string().min(1).max(200),
    expectedStateHash: digest,
    attemptId: z.string().min(1).max(200),
    failureHash: digest,
  })
  .strict()

/** Send the same assignment to ChatGPT again. Only a request that is confirmed to be over can be repeated. */
export async function retryJourneyRequest(input: unknown): Promise<{ success: boolean; error?: string }> {
  try {
    const value = request.parse(input)
    const project = await requireActiveProjectForMutation()
    const scope = { journeyId: value.journeyId, targetProjectId: project.id }
    const { expectedStateHash } = await retryEndedRequest({ ...value, ...scope })
    scheduleAppManagedJourneyContinuation({ ...scope, expectedStateHash })
    revalidatePath('/quality-journeys/' + value.journeyId)
    return { success: true }
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof ServiceError
          ? error.message
          : 'Couldn’t send the request again. Refresh to check the current status.',
    }
  }
}
