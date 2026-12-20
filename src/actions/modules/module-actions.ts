'use server'

import { moduleSchema } from '@/constants/form-opts/module-form-opts'
import {
  createModule,
  deleteModules,
  previewModuleDeletion,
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

export async function previewModuleDeletionAction(projectId: string, ids: string[]) {
  try {
    const project = await requireActiveProjectForMutation(z.string().min(1).parse(projectId))
    const counts = await previewModuleDeletion(ids, project.id)
    return `Modules: ${counts.modules} · Suites: ${counts.suites} · Locator groups: ${counts.groups} · Locators: ${counts.locators}. Linked cases kept: ${counts.retainedCases}. Counts include descendants. Deletion is subject to history and ownership checks.`
  } catch {
    return null
  }
}

export async function deleteModuleAction(ids: string[], projectId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(projectId)
    await deleteModules(ids, project.id)
    revalidatePath('/modules')
    return { message: 'Modules deleted successfully' }
  })
}

export async function createModuleAction(projectId: string, value: z.infer<typeof moduleSchema>) {
  return runProjectAction(async () => {
    const input = moduleSchema.extend({ name: z.string().trim().min(1), parentId: z.string().min(1) }).parse(value)
    const project = await requireActiveProjectForMutation(z.string().min(1).parse(projectId))
    const newModule = await createModule(input, project.id)
    revalidatePath('/modules')
    revalidatePath('/authoring')
    return {
      data: newModule,
      message: 'Module created successfully',
    }
  })
}

export async function updateModuleAction(
  projectId: string,
  value: z.infer<typeof moduleSchema>,
  id?: string,
  expectedUpdatedAt?: string,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const input = moduleSchema.extend({ name: z.string().trim().min(1) }).parse(value)
    const project = await requireActiveProjectForMutation(z.string().min(1).parse(projectId))
    const updatedModule = await updateModule(id, input, project.id, expectedUpdatedAt)
    revalidatePath('/authoring')
    revalidatePath('/modules')
    return {
      data: updatedModule,
      message: 'Module updated successfully',
    }
  })
}
