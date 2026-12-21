'use server'

import type { ActionResponse } from '@/types/form/actionHandler'
import type { SavePickedLocatorRequest, StartLocatorPickerSessionRequest } from '@/types/locator-picker'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { locatorPickerSessionManager } from '@/lib/locator-picker/session-manager'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'
import { savePickedLocatorFromRequest } from '@/services/locator/locator-service'

const startLocatorPickerSessionSchema = z
  .object({
    environmentId: z.string().trim().optional(),
    url: z.string().trim().optional(),
  })
  .refine(value => Boolean(value.environmentId || value.url), {
    message: 'Choose an environment or provide a URL.',
  })

export async function startLocatorPickerSessionAction(
  request: StartLocatorPickerSessionRequest,
): Promise<ActionResponse> {
  try {
    const parsed = startLocatorPickerSessionSchema.safeParse(request)
    if (!parsed.success) return { status: 400, success: false, error: 'Choose an environment or provide a URL.' }
    const parsedRequest = parsed.data
    const project = await requireActiveProjectForMutation()
    const session = await locatorPickerSessionManager.startSession(parsedRequest, project.id)

    return {
      status: session.status === 'error' ? 500 : 200,
      success: session.status !== 'error',
      data: session,
      error: session.error,
    }
  } catch (error) {
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return {
      status: 500,
      success: false,
      error: error instanceof Error ? error.message : 'Failed to start the locator picker session.',
    }
  }
}

export async function getLocatorPickerSessionAction(sessionId: string): Promise<ActionResponse> {
  try {
    const project = await requireActiveProjectForMutation()
    const session = await locatorPickerSessionManager.getSession(sessionId, project.id)
    if (!session) {
      return {
        status: 404,
        success: false,
        error: 'Locator picker session not found.',
      }
    }

    return {
      status: 200,
      success: true,
      data: session,
    }
  } catch (error) {
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return {
      status: 500,
      success: false,
      error: error instanceof Error ? error.message : 'Failed to load the locator picker session.',
    }
  }
}

export async function closeLocatorPickerSessionAction(sessionId: string): Promise<ActionResponse> {
  try {
    const project = await requireActiveProjectForMutation()
    const session = await locatorPickerSessionManager.closeSession(sessionId, project.id)
    return session
      ? { status: 200, success: true, data: session }
      : { status: 404, success: false, error: 'Locator picker session not found in this project.' }
  } catch (error) {
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return {
      status: 500,
      success: false,
      error: error instanceof Error ? error.message : 'Failed to close the locator picker session.',
    }
  }
}

export async function savePickedLocatorAction(request: SavePickedLocatorRequest): Promise<ActionResponse> {
  let targetProjectId: string | undefined
  try {
    const project = await requireActiveProjectForMutation()
    targetProjectId = project.id
    const outcome = await savePickedLocatorFromRequest(request, project.id)

    if (outcome.kind === 'error') {
      return {
        status: outcome.status,
        success: false,
        error: outcome.message,
      }
    }

    revalidatePath('/locators')
    revalidatePath('/locator-groups')
    revalidatePath('/locators/create')
    if (outcome.wasUpdate) {
      revalidatePath(`/locators/modify/${outcome.locatorId}`)
    }

    return {
      status: 200,
      success: true,
      data: {
        locatorId: outcome.locatorId,
        locatorName: outcome.locatorName,
        locatorGroupId: outcome.locatorGroupId,
        locatorGroupName: outcome.locatorGroupName,
        selector: outcome.selector,
        route: outcome.route,
        moduleId: outcome.moduleId,
      },
      message: outcome.message,
    }
  } catch (error) {
    if (targetProjectId)
      await locatorPickerSessionManager.markReadyAfterSave(request.sessionId, targetProjectId).catch(() => undefined)
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return {
      status: 500,
      success: false,
      error: error instanceof Error ? error.message : 'Failed to save the picked locator.',
    }
  }
}
