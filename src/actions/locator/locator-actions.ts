'use server'

import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { deleteLocators, getLocatorByIdOrThrow, listLocators } from '@/services/locator/locator-service'
import { runProjectAction } from '@/actions/project-action-response'
import { unknownErrorToActionResponse } from '@/services/shared/errors'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllLocatorsAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listLocators(project.id) }
  }, unknownErrorToActionResponse)
}

export async function deleteLocatorAction(ids: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const locator = await deleteLocators(ids, project.id)
    revalidatePath('/locators')
    return { data: locator }
  }, unknownErrorToActionResponse)
}

export async function getLocatorByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await getLocatorByIdOrThrow(id, project.id) }
  })
}
