'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { saveReportFailureExplanation } from '@/services/report/failure-explanation'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

const inputSchema = z
  .object({
    projectId: qualityJourneyIdentifierSchema,
    reportId: qualityJourneyIdentifierSchema,
    reportStepId: qualityJourneyIdentifierSchema,
    expectedEvidenceKey: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict()

export async function explainReportFailureAction(input: unknown): Promise<ActionResponse> {
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success) return { status: 400, success: false, error: 'Reopen the failed report step to explain it.' }
  try {
    const project = await requireActiveProjectForMutation()
    const { projectId, ...request } = parsed.data
    if (project.id !== projectId) throw new ServiceError('Open the report in its original project.', 'CONFLICT')
    const view = await saveReportFailureExplanation({ ...request, targetProjectId: project.id })
    revalidatePath(`/reports/${request.reportId}`)
    if (view.status !== 'saved')
      return { status: 409, success: false, error: 'The evidence changed. Reopen the step to see its current sources.' }
    return { status: 200, success: true }
  } catch (error) {
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return unknownErrorToActionResponse(error)
  }
}
