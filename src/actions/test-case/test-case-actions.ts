'use server'

import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { testCaseSchema } from '@/constants/form-opts/test-case-form-opts'
import { z } from 'zod'
import {
  createTestCaseFromInput,
  deleteTestCasesByIds,
  getTestCaseByIdOrThrow,
  listTestCases,
  updateTestCaseFromInput,
} from '@/services/test-case/test-case-service'
import { runProjectAction } from '@/actions/project-action-response'
import { ServiceError } from '@/services/shared/errors'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllTestCasesAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listTestCases(project.id) }
  })
}

export async function deleteTestCaseAction(ids: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteTestCasesByIds(ids, project.id, true)
    revalidatePath('/test-cases')
    return { message: 'Test case(s) deleted successfully' }
  })
}

export async function createTestCaseAction(value: z.infer<typeof testCaseSchema>): Promise<ActionResponse> {
  return runProjectAction(async () => {
    if (!testCaseSchema.safeParse(value).success) {
      throw new ServiceError('Invalid test case input.', 'VALIDATION', 400)
    }
    const project = await requireActiveProjectForMutation()
    const newTestCase = await createTestCaseFromInput(value, project.id)
    revalidatePath('/test-cases')
    return { message: 'Test case created successfully', data: newTestCase }
  })
}

export async function getTestCaseByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await getTestCaseByIdOrThrow(id, project.id) }
  })
}

export async function updateTestCaseAction(
  value: z.infer<typeof testCaseSchema>,
  id?: string,
  expectedUpdatedAt?: string,
  expectedSuiteIds?: string[],
): Promise<ActionResponse> {
  if (!id) {
    return {
      status: 400,
      success: false,
      error: "updateTestCaseAction: 'id' parameter is required for updating a test case.",
    }
  }
  return runProjectAction(async () => {
    if (!testCaseSchema.safeParse(value).success) {
      throw new ServiceError('Invalid test case input.', 'VALIDATION', 400)
    }
    const project = await requireActiveProjectForMutation()
    const testCase =
      expectedSuiteIds === undefined
        ? await updateTestCaseFromInput(value, id, project.id, expectedUpdatedAt)
        : await updateTestCaseFromInput(value, id, project.id, expectedUpdatedAt, expectedSuiteIds)
    if (expectedSuiteIds !== undefined) revalidatePath('/test-suites')
    revalidatePath('/test-cases')
    return { message: 'Test case updated successfully', data: testCase }
  })
}
