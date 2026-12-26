'use server'
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { designerCommandSchema } from '@/lib/quality-journey/designer'
import { changeApprovedCriteria } from '@/services/coordinator/journey-criteria-change'
import { saveJourneyDesigner } from '@/services/coordinator/journey-design-service'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

const designScope = z
  .object({
    journeyId: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/),
    projectId: z.string().min(1).max(200),
    expectedStateHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    version: z.number().int().nonnegative(),
  })
  .strict()
const request = designScope.extend({ command: designerCommandSchema })
const criteriaChange = designScope.extend({ feedback: z.string().trim().min(1).max(8_000) })

async function activeScope({ projectId, journeyId, expectedStateHash }: z.infer<typeof designScope>) {
  const project = await requireActiveProjectForMutation()
  if (project.id !== projectId) throw new ServiceError('Reload the current project.', 'CONFLICT')
  return { journeyId, targetProjectId: project.id, expectedStateHash }
}

function failure(error: unknown, invalid: string): ActionResponse {
  if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
  if (error instanceof z.ZodError) return { success: false, status: 400, error: invalid }
  return { success: false, status: 500, error: 'Reload to inspect the last saved design checkpoint.' }
}

export async function changeApprovedCriteriaAction(input: unknown): Promise<ActionResponse> {
  try {
    const parsed = criteriaChange.parse(input)
    const scope = await activeScope(parsed)
    const successorHash = await changeApprovedCriteria({
      ...scope,
      version: parsed.version,
      feedback: parsed.feedback,
    })
    revalidatePath('/quality-journeys/' + scope.journeyId)
    scheduleAppManagedJourneyContinuation({ ...scope, expectedStateHash: successorHash })
    return { success: true, status: 200 }
  } catch (error) {
    return failure(error, 'Describe what should change in the criteria.')
  }
}

export async function saveJourneyDesignerAction(input: unknown): Promise<ActionResponse> {
  try {
    const parsed = request.parse(input)
    const { journeyId, expectedStateHash, version, command } = parsed
    if (command.type === 'authorize' || command.type === 'automatic')
      throw new ServiceError('Reload to use the approved design checks.', 'CONFLICT')
    const scope = await activeScope(parsed)
    const successorHash = await saveJourneyDesigner({ ...scope, version, command })
    revalidatePath('/quality-journeys/' + journeyId)
    scheduleAppManagedJourneyContinuation({ ...scope, expectedStateHash: successorHash ?? expectedStateHash })
    return { success: true, status: 200 }
  } catch (error) {
    return failure(error, 'Check the selected requirements and public examples.')
  }
}
