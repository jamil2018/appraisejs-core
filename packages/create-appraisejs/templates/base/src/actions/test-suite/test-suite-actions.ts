'use server'

import { testSuiteSchema } from '@/constants/form-opts/test-suite-form-opts'
import { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import {
  createTestSuiteFromInput,
  deleteTestSuitesByIds,
  getTestSuiteByIdOrThrow,
  listTestSuites,
  updateTestSuiteFromInput,
} from '@/services/test-suite/test-suite-service'
import { runProjectAction } from '@/actions/project-action-response'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllTestSuitesAction(): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await listTestSuites(project.id) }
  })
}

export async function createTestSuiteAction(
  _prev: unknown,
  value: z.infer<typeof testSuiteSchema>,
): Promise<ActionResponse> {
  if (!testSuiteSchema.safeParse(value).success)
    return { status: 400, success: false, error: 'Invalid test suite input.' }
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const createdTestSuite = await createTestSuiteFromInput(value, project.id)
    revalidatePath('/test-suites')
    return { data: createdTestSuite, message: 'Test suite created successfully' }
  })
}

export async function deleteTestSuiteAction(id: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteTestSuitesByIds(id, project.id, true)
    revalidatePath('/test-suites')
    return { message: 'Test suite(s) deleted successfully' }
  })
}

export async function getTestSuiteByIdAction(id: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    return { data: await getTestSuiteByIdOrThrow(id, project.id) }
  })
}

export async function updateTestSuiteAction(
  _prev: unknown,
  value: z.infer<typeof testSuiteSchema>,
  id?: string,
  expectedUpdatedAt?: string,
): Promise<ActionResponse> {
  if (!testSuiteSchema.safeParse(value).success)
    return { status: 400, success: false, error: 'Invalid test suite input.' }
  if (!id) return { status: 400, success: false, error: 'Test suite id is required' }
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await updateTestSuiteFromInput(value, id, project.id, expectedUpdatedAt)
    revalidatePath('/test-suites')
    return { message: 'Test suite updated successfully' }
  })
}
