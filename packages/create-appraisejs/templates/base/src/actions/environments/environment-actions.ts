'use server'

import { environmentSchema } from '@/constants/form-opts/environment-form-opts'
import {
  createEnvironment,
  deleteEnvironments,
  getEnvironmentByIdOrThrow,
  listEnvironments,
  updateEnvironment,
} from '@/services/environment/environment-service'
import { runProjectAction } from '@/actions/project-action-response'
import { ServiceError } from '@/services/shared/errors'
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllEnvironmentsAction(targetProjectId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(targetProjectId)
    const environments = await listEnvironments(project.id)
    return { data: environments }
  })
}

export async function deleteEnvironmentAction(ids: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteEnvironments(ids, project.id)
    revalidatePath('/environments')
    return { message: 'Environments deleted successfully' }
  })
}

export async function createEnvironmentAction(
  _prev: unknown,
  value: z.infer<typeof environmentSchema>,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    if (!environmentSchema.safeParse(value).success) {
      throw new ServiceError('Invalid environment input.', 'VALIDATION', 400)
    }
    const project = await requireActiveProjectForMutation()
    const newEnvironment = await createEnvironment(value, project.id)
    revalidatePath('/environments')
    return {
      data: newEnvironment,
      message: 'Environment created successfully',
    }
  })
}

export async function getEnvironmentByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const environmentData = await getEnvironmentByIdOrThrow(id, project.id)
    return { data: environmentData }
  })
}

export async function updateEnvironmentAction(
  _prev: unknown,
  value: z.infer<typeof environmentSchema>,
  id?: string,
  expectedScopeVersion?: number,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    if (!environmentSchema.safeParse(value).success) {
      throw new ServiceError('Invalid environment input.', 'VALIDATION', 400)
    }
    const project = await requireActiveProjectForMutation()
    const updatedEnvironment = await updateEnvironment(id, value, project.id, expectedScopeVersion)
    revalidatePath('/environments')
    return {
      data: updatedEnvironment,
      message: 'Environment updated successfully',
    }
  })
}
