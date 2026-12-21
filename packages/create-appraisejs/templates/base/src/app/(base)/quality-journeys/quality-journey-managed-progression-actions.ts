'use server'

import { z } from 'zod'
import { getAppManagedAnonymousDiscoveryCaptureStatus } from '@/services/coordinator/app-managed-discovery-capture'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import {
  readAppManagedJourneyContinuation,
  runChatGptJourneyStep,
  scheduleAppManagedJourneyContinuation,
} from '@/services/coordinator/app-managed-progression-service'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

const request = z.strictObject({
  journeyId: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._:-]+$/),
  expectedStateHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
})
const manualRequest = request.extend({ step: z.string().min(1).max(80) })

export async function continueQualityJourneyManagedAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = request.parse(input)
    const project = await requireActiveProjectForMutation()
    const scoped = { ...value, targetProjectId: project.id }
    const next = await readAppManagedJourneyContinuation(scoped)
    const chatGptStep = next && 'chatGptStep' in next ? next.chatGptStep : undefined
    if (next && !chatGptStep) scheduleAppManagedJourneyContinuation(scoped)
    const discoveryCaptureStatus = await getAppManagedAnonymousDiscoveryCaptureStatus(scoped)
    return {
      success: true,
      status: 200,
      data: { scheduled: Boolean(next && !chatGptStep), discoveryCaptureStatus, chatGptStep },
    }
  } catch (error) {
    if (error instanceof z.ZodError)
      return { success: false, status: 400, error: 'Invalid Journey continuation request.' }
    if (error instanceof ServiceError && error.details?.staleDiscoveryRegistry)
      return { success: true, status: 200, data: { scheduled: false, refreshDesign: true } }
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return {
      success: false,
      status: 500,
      error: 'Unable to continue Journey work. Reload to inspect its current state.',
    }
  }
}

export async function runChatGptJourneyStepAction(input: unknown): Promise<ActionResponse> {
  try {
    const { step, ...value } = manualRequest.parse(input)
    const project = await requireActiveProjectForMutation()
    await runChatGptJourneyStep({ ...value, targetProjectId: project.id }, step)
    return { success: true, status: 200 }
  } catch (error) {
    if (error instanceof z.ZodError) return { success: false, status: 400, error: 'Invalid ChatGPT step.' }
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return { success: false, status: 500, error: 'Reload the Journey to check whether the step finished.' }
  }
}
