'use server'

import { moduleSchema } from '@/constants/form-opts/module-form-opts'
import {
  createModule,
  deleteModules,
  getModuleByIdOrThrow,
  listModules,
  updateModule,
} from '@/services/module/module-service'
import { runProjectAction } from '@/actions/project-action-response'
import { unknownErrorToActionResponse } from '@/services/shared/errors'
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllModulesAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const modules = await listModules(project.id)
    return { data: modules }
  }, unknownErrorToActionResponse)
}

export async function deleteModuleAction(ids: string[], projectId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(projectId)
    await deleteModules(ids, project.id)
    revalidatePath('/modules')
    return { message: 'Modules deleted successfully' }
  }, unknownErrorToActionResponse)
}

export async function createModuleAction(_prev: unknown, value: z.infer<typeof moduleSchema>): Promise<ActionResponse> {
  return runProjectAction(async () => {
    moduleSchema.parse(value)
    const project = await requireActiveProjectForMutation()
    const newModule = await createModule(value, project.id)
    revalidatePath('/modules')
    return {
      data: newModule,
      message: 'Module created successfully',
    }
  })
}

export async function getModuleByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const moduleData = await getModuleByIdOrThrow(id, project.id)
    return { data: moduleData }
  })
}

export async function updateModuleAction(
  _prev: unknown,
  value: z.infer<typeof moduleSchema>,
  id?: string,
  expectedUpdatedAt?: string,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    moduleSchema.parse(value)
    const project = await requireActiveProjectForMutation()
    const updatedModule = await updateModule(id, value, project.id, expectedUpdatedAt)
    revalidatePath('/modules')
    return {
      data: updatedModule,
      message: 'Module updated successfully',
    }
  })
}
