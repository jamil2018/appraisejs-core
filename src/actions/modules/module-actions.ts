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
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllModulesAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const modules = await listModules(project.id)
    return { data: modules }
  })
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
    await deleteModules(ids, project.id, true)
    revalidatePath('/modules')
    return { message: 'Modules deleted successfully' }
  })
}

export async function createModuleAction(projectId: string, value: z.infer<typeof moduleSchema>) {
  const input = moduleSchema.extend({ name: z.string().trim().min(1), parentId: z.string().min(1) }).safeParse(value)
  if (!input.success) return { status: 400, success: false, error: 'Invalid module input.' }
  const scope = z.string().min(1).safeParse(projectId)
  if (!scope.success) return { status: 400, success: false, error: 'Invalid project scope.' }
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(scope.data)
    const newModule = await createModule(input.data, project.id)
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
  const input = moduleSchema.extend({ name: z.string().trim().min(1) }).safeParse(value)
  if (!input.success) return { status: 400, success: false, error: 'Invalid module input.' }
  const scope = z.string().min(1).safeParse(projectId)
  if (!scope.success) return { status: 400, success: false, error: 'Invalid project scope.' }
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(scope.data)
    const updatedModule = await updateModule(id, input.data, project.id, expectedUpdatedAt)
    revalidatePath('/authoring')
    revalidatePath('/modules')
    return {
      data: updatedModule,
      message: 'Module updated successfully',
    }
  })
}
