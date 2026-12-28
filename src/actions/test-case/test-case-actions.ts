'use server'
import prisma from '@/config/db-config'
import { indexSavedEvidence } from '@/services/project-memory/ledger'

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
import { unknownErrorToActionResponse } from '@/services/shared/errors'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllTestCasesAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listTestCases(project.id) }
  }, unknownErrorToActionResponse)
}

export async function deleteTestCaseAction(ids: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteTestCasesByIds(ids, project.id)
    revalidatePath('/test-cases')
    return { message: 'Test case(s) deleted successfully' }
  }, unknownErrorToActionResponse)
}

export async function createTestCaseAction(value: z.infer<typeof testCaseSchema>): Promise<ActionResponse> {
  return runProjectAction(async () => {
    testCaseSchema.parse(value)
    const project = await requireActiveProjectForMutation()
    const newTestCase = await createTestCaseFromInput(value, project.id)
    await indexSavedEvidence(prisma, project.id, { caseId: newTestCase.id })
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
): Promise<ActionResponse> {
  if (!id) {
    return {
      status: 400,
      success: false,
      error: "updateTestCaseAction: 'id' parameter is required for updating a test case.",
    }
  }
  return runProjectAction(async () => {
    testCaseSchema.parse(value)
    const project = await requireActiveProjectForMutation()
    const testCase = await updateTestCaseFromInput(value, id, project.id, expectedUpdatedAt)
    await indexSavedEvidence(prisma, project.id, { caseId: id })
    revalidatePath('/test-cases')
    return { message: 'Test case updated successfully', data: testCase }
  })
}
