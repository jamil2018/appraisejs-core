'use server'

import { revalidatePath } from 'next/cache'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { getQualityJourney } from '@/services/coordinator/quality-journey-service'
import {
  qualityJourneyExecutionStartSchema,
  qualityJourneyExecutionCancelSchema,
  qualityJourneyExecutionReconcileSchema,
  qualityJourneyRerunProposalSchema,
  qualityJourneyRerunStartSchema,
  qualityJourneyExecutionConsentGrantSchema,
  qualityJourneyExecutionConsentRevokeSchema,
  qualityJourneyRerunApprovalSchema,
} from '@/lib/quality-journey'
import {
  startQualityJourneyExecution,
  cancelQualityJourneyExecution,
  reconcileQualityJourneyExecution,
  proposeQualityJourneyRerun,
  startQualityJourneyRerun,
  rediscoverApprovedRerun,
  grantQualityJourneyExecutionConsent,
  revokeQualityJourneyExecutionConsent,
  approveQualityJourneyRerun,
} from '@/services/coordinator/quality-journey-execution-service'
import { serviceErrorToActionResponse, unknownErrorToActionResponse, ServiceError } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

const actions = {
  start: { schema: qualityJourneyExecutionStartSchema, run: startQualityJourneyExecution },
  cancel: { schema: qualityJourneyExecutionCancelSchema, run: cancelQualityJourneyExecution },
  reconcile: { schema: qualityJourneyExecutionReconcileSchema, run: reconcileQualityJourneyExecution },
  propose: { schema: qualityJourneyRerunProposalSchema, run: proposeQualityJourneyRerun },
  rediscover: {
    schema: qualityJourneyExecutionReconcileSchema.extend({ expectedStateHash: z.string().min(1) }),
    run: rediscoverApprovedRerun,
  },
  rerun: { schema: qualityJourneyRerunStartSchema, run: startQualityJourneyRerun },
  consent: { schema: qualityJourneyExecutionConsentGrantSchema, run: grantQualityJourneyExecutionConsent },
  revokeConsent: { schema: qualityJourneyExecutionConsentRevokeSchema, run: revokeQualityJourneyExecutionConsent },
  approve: { schema: qualityJourneyRerunApprovalSchema, run: approveQualityJourneyRerun },
} as const

/** Ownership comes from the active project; browser input cannot select it. */
export async function qualityJourneyExecutionAction(
  action: keyof typeof actions,
  input: unknown,
): Promise<ActionResponse> {
  try {
    const operation =
      actions[
        z
          .enum([
            'start',
            'rediscover',
            'cancel',
            'reconcile',
            'propose',
            'rerun',
            'consent',
            'revokeConsent',
            'approve',
          ])
          .parse(action)
      ]
    const values = z.record(z.string(), z.unknown()).parse(input)
    if ('targetProjectId' in values || 'grantSource' in values || 'actor' in values)
      throw new ServiceError('Execution ownership is resolved by Appraise.', 'UNAUTHORIZED')
    const project = await requireActiveProjectForMutation()
    const request = operation.schema.parse({ ...values, targetProjectId: project.id })
    const data = await operation.run(request, undefined, trustedHumanCoordinatorSession)
    if (action === 'reconcile') {
      try {
        const current = await getQualityJourney({ journeyId: request.journeyId, targetProjectId: project.id })
        scheduleAppManagedJourneyContinuation({
          journeyId: request.journeyId,
          targetProjectId: project.id,
          expectedStateHash: current.journey.stateHash,
        })
      } catch {
        // Preserve the canonical reconciliation outcome; reconnect can wake any remaining eligible work.
        console.error('Managed Journey reconciliation continuation could not be scheduled')
      }
    }
    revalidatePath(`/quality-journeys/${request.journeyId}`)
    return { success: true, status: 200, data }
  } catch (error) {
    if (error instanceof z.ZodError)
      return { success: false, status: 400, error: error.issues[0]?.message ?? 'Invalid execution request.' }
    return error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
  }
}
