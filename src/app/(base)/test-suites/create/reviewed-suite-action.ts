'use server'

import { revalidatePath } from 'next/cache'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import type { TestSuite } from '@/constants/form-opts/test-suite-form-opts'
import { confirmSuiteOffer, type SuiteOfferScope } from '@/services/conversation/suite-creation'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

export async function createReviewedSuiteAction(
  scope: SuiteOfferScope,
  _prev: unknown,
  value: TestSuite,
): Promise<ActionResponse> {
  try {
    const project = await requireActiveProjectForMutation()
    if (scope.targetProjectId !== project.id)
      throw new ServiceError('The suite offer belongs to a different project.', 'CONFLICT')
    await confirmSuiteOffer(scope, value)
    revalidatePath('/test-suites')
    revalidatePath(`/conversations/${encodeURIComponent(scope.conversationId)}`)
    return { status: 200, success: true, message: 'Suite created' }
  } catch (error) {
    return error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
  }
}
