'use server'

import { locatorGroupSchema } from '@/constants/form-opts/locator-group-form-opts'
import {
  checkLocatorGroupNameUnique,
  createLocatorGroup,
  deleteLocatorGroups,
  getLocatorGroupByIdOrThrow,
  listLocatorGroups,
  updateLocatorGroup,
} from '@/services/locator-group/locator-group-service'
import { runProjectAction } from '@/actions/project-action-response'
import { ServiceError } from '@/services/shared/errors'
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllLocatorGroupsAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listLocatorGroups(project.id) }
  })
}

export async function getLocatorGroupByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await getLocatorGroupByIdOrThrow(id, project.id) }
  })
}

export async function createLocatorGroupAction(
  _prev: unknown,
  value: z.infer<typeof locatorGroupSchema>,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const parsed = locatorGroupSchema.safeParse(value)
    if (!parsed.success) throw new ServiceError('Enter a locator group name, module and route.', 'VALIDATION', 400)
    const locatorGroup = await createLocatorGroup(parsed.data, project.id)
    revalidatePath('/locator-groups')
    return { data: locatorGroup, message: 'Locator group created successfully' }
  })
}

export async function updateLocatorGroupAction(
  _prev: unknown,
  value: z.infer<typeof locatorGroupSchema>,
  id?: string,
  expectedUpdatedAt?: string,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const parsed = locatorGroupSchema.safeParse(value)
    if (!parsed.success) throw new ServiceError('Enter a locator group name, module and route.', 'VALIDATION', 400)
    const updatedLocatorGroup = await updateLocatorGroup(id, parsed.data, project.id, expectedUpdatedAt)
    revalidatePath('/locator-groups')
    return { data: updatedLocatorGroup, message: 'Locator group updated successfully' }
  })
}

export async function deleteLocatorGroupAction(ids: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteLocatorGroups(ids, project.id, true)
    revalidatePath('/locator-groups')
    return { data: ids, message: `${ids.length} locator group(s) deleted successfully` }
  })
}

export async function checkLocatorGroupNameUniqueAction(name: string, excludeId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: { isUnique: await checkLocatorGroupNameUnique(name, project.id, excludeId) } }
  })
}
