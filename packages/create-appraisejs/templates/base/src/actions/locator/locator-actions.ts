'use server'

import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { deleteLocators, getLocatorByIdOrThrow, listLocators } from '@/services/locator/locator-service'
import { runProjectAction } from '@/actions/project-action-response'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllLocatorsAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listLocators(project.id) }
  })
}

export async function deleteLocatorAction(ids: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const locator = await deleteLocators(ids, project.id, true)
    revalidatePath('/locators')
    return { data: locator }
  })
}

export async function getLocatorByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await getLocatorByIdOrThrow(id, project.id) }
  })
}
