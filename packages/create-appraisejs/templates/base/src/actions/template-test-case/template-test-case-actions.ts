'use server'

import { templateTestCaseSchema } from '@/constants/form-opts/template-test-case-form-opts'
import {
  createTemplateTestCase,
  deleteTemplateTestCases,
  getTemplateTestCaseByIdOrThrow,
  listTemplateTestCases,
  updateTemplateTestCase,
} from '@/services/template-test-case/template-test-case-service'
import { AuthoredInputError } from '@/services/shared/authored-step-persistence'
import { runProjectAction } from '@/actions/project-action-response'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'

function parseTemplate(value: unknown) {
  const result = templateTestCaseSchema.safeParse(value)
  if (!result.success) throw new ServiceError('Check the case template title and step details.', 'VALIDATION', 400)
  return result.data
}

function templateError(error: unknown): ActionResponse {
  if (error instanceof AuthoredInputError) {
    return { status: 400, success: false, error: 'Check the required inputs and value types for each template step.' }
  }
  if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
  return { status: 500, success: false, error: 'The case template request could not be completed.' }
}

export async function getAllTemplateTestCasesAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listTemplateTestCases(project.id) }
  }, templateError)
}

export async function deleteTemplateTestCaseAction(id: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteTemplateTestCases(id, project.id)
    revalidatePath('/template-test-cases')
    return { message: 'Template test case(s) deleted successfully' }
  }, templateError)
}

export async function createTemplateTestCaseAction(
  value: z.infer<typeof templateTestCaseSchema>,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const template = parseTemplate(value)
    const project = await requireActiveProjectForMutation()
    const newTemplateTestCase = await createTemplateTestCase(template, project.id)
    revalidatePath('/template-test-cases')
    return { message: 'Template test case created successfully', data: newTemplateTestCase }
  }, templateError)
}

export async function getTemplateTestCaseByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    if (typeof id !== 'string' || !id.trim())
      throw new ServiceError('A case template ID is required.', 'VALIDATION', 400)
    return { data: await getTemplateTestCaseByIdOrThrow(id, project.id) }
  }, templateError)
}

export async function updateTemplateTestCaseAction(
  value: z.infer<typeof templateTestCaseSchema>,
  id?: string,
  expectedUpdatedAt?: string,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const template = parseTemplate(value)
    const project = await requireActiveProjectForMutation()
    const templateTestCase = await updateTemplateTestCase(id, template, project.id, expectedUpdatedAt)
    revalidatePath('/template-test-cases')
    return { message: 'Template test case updated successfully', data: templateTestCase }
  }, templateError)
}
