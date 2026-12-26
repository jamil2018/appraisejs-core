'use server'

import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import { answerRunPermission } from '@/services/test-run/run-permission-service'

const answerSchema = z
  .object({ runId: z.string().min(1).max(256), requestId: z.uuid(), answer: z.enum(['ALLOWED', 'REFUSED']) })
  .strict()

export async function answerRunPermissionAction(input: unknown) {
  const parsed = answerSchema.safeParse(input)
  if (!parsed.success) return { success: false as const, error: 'Invalid answer.' }
  try {
    const project = await requireActiveProjectForMutation()
    await answerRunPermission({ ...parsed.data, targetProjectId: project.id })
    return { success: true as const }
  } catch (error) {
    const response =
      error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
    return { success: false as const, error: response.error ?? 'Couldn’t send your answer.' }
  }
}
