import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

export async function runProjectAction(
  action: () => Promise<Pick<ActionResponse, 'data' | 'message'>>,
  mapError: (error: unknown) => ActionResponse = error =>
    error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error),
): Promise<ActionResponse> {
  try {
    return { status: 200, success: true, ...(await action()) }
  } catch (error) {
    return mapError(error)
  }
}
