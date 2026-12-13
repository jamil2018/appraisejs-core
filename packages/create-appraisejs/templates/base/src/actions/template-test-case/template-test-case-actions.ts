'use server'

import { templateTestCaseSchema } from '@/constants/form-opts/template-test-case-form-opts'
import {
  createTemplateTestCase,
  deleteTemplateTestCases,
  getTemplateTestCaseByIdOrThrow,
  listTemplateTestCases,
  updateTemplateTestCase,
} from '@/services/template-test-case/template-test-case-service'
import { runProjectAction } from '@/actions/project-action-response'
import { unknownErrorToActionResponse } from '@/services/shared/errors'
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllTemplateTestCasesAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listTemplateTestCases(project.id) }
  }, unknownErrorToActionResponse)
}

export async function deleteTemplateTestCaseAction(id: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteTemplateTestCases(id, project.id)
    revalidatePath('/template-test-cases')
    return { message: 'Template test case(s) deleted successfully' }
  }, unknownErrorToActionResponse)
}

export async function createTemplateTestCaseAction(
  value: z.infer<typeof templateTestCaseSchema>,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    templateTestCaseSchema.parse(value)
    const project = await requireActiveProjectForMutation()
    const newTemplateTestCase = await createTemplateTestCase(value, project.id)
    revalidatePath('/template-test-cases')
    return { message: 'Template test case created successfully', data: newTemplateTestCase }
  })
}

export async function getTemplateTestCaseByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await getTemplateTestCaseByIdOrThrow(id, project.id) }
  })
}

export async function updateTemplateTestCaseAction(
  value: z.infer<typeof templateTestCaseSchema>,
  id?: string,
  expectedUpdatedAt?: string,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    templateTestCaseSchema.parse(value)
    const project = await requireActiveProjectForMutation()
    const templateTestCase = await updateTemplateTestCase(id, value, project.id, expectedUpdatedAt)
    revalidatePath('/template-test-cases')
    return { message: 'Template test case updated successfully', data: templateTestCase }
  })
}
