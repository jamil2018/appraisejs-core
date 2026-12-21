'use server'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { readTestRunStatus, readTestRunStatuses } from '@/services/test-run/test-run-status-service'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'

export async function getTestRunStatusAction(id: string, targetProjectId: string) {
  try {
    const project = await requireActiveProjectForMutation(targetProjectId)
    return { status: 200, success: true as const, data: await readTestRunStatus(id, project.id) }
  } catch (error) {
    const { status, error: message } =
      error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
    return { status, success: false as const, error: message }
  }
}

export async function getTestRunStatusesAction(ids: string[], targetProjectId: string) {
  try {
    const project = await requireActiveProjectForMutation(targetProjectId)
    return { status: 200, success: true as const, data: await readTestRunStatuses(ids, project.id) }
  } catch (error) {
    const { status, error: message } =
      error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
    return { status, success: false as const, error: message }
  }
}
