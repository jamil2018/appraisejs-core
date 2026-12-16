'use server'
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { designerCommandSchema } from '@/lib/quality-journey/designer'
import { saveJourneyDesigner } from '@/services/coordinator/journey-design-service'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

const request = z
  .object({
    journeyId: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/),
    projectId: z.string().min(1).max(200),
    expectedStateHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    version: z.number().int().nonnegative(),
    command: designerCommandSchema,
  })
  .strict()
export async function saveJourneyDesignerAction(input: unknown): Promise<ActionResponse> {
  try {
    const { projectId, journeyId, expectedStateHash, version, command } = request.parse(input)
    if (command.type === 'authorize' || command.type === 'automatic')
      throw new ServiceError('Reload to use the approved design checks.', 'CONFLICT')
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) throw new ServiceError('Reload the current project.', 'CONFLICT')
    const scope = { journeyId, targetProjectId: project.id, expectedStateHash }
    const successorHash = await saveJourneyDesigner({ ...scope, version, command })
    revalidatePath('/quality-journeys/' + journeyId)
    scheduleAppManagedJourneyContinuation({ ...scope, expectedStateHash: successorHash ?? expectedStateHash })
    return { success: true, status: 200 }
  } catch (error) {
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    if (error instanceof z.ZodError)
      return { success: false, status: 400, error: 'Check the selected requirements and public examples.' }
    return { success: false, status: 500, error: 'Reload to inspect the last saved design checkpoint.' }
  }
}
