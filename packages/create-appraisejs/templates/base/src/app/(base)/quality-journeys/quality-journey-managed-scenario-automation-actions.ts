'use server'

import { startAppManagedScenarioAutomation } from '@/services/coordinator/app-managed-scenario-automation-service'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { getQualityJourney } from '@/services/coordinator/quality-journey-service'
import { appManagedScenarioAutomationRoleSchema } from '@/services/coordinator/app-managed-scenario-automation-contract'
import {
  recoverAppManagedScenarioAutomation,
  requestAppManagedScenarioDesignCorrection,
} from '@/services/coordinator/app-managed-scenario-automation-recovery'
import type { ActionResponse } from '@/types/form/actionHandler'
import {
  managedJourneyIdSchema,
  managedJourneyStateHashSchema,
  managedJourneyStateRequest,
  runManagedJourneyAction,
} from './quality-journey-managed-action'

const request = managedJourneyStateRequest.extend({ role: appManagedScenarioAutomationRoleSchema }).strict()
const recoveryRequest = request
  .extend({
    attemptId: managedJourneyIdSchema,
    candidateHash: managedJourneyStateHashSchema,
  })
  .strict()
const correctionRequest = managedJourneyStateRequest
  .extend({
    attemptId: managedJourneyIdSchema,
    expectedFailureHash: managedJourneyStateHashSchema,
  })
  .strict()

export async function requestQualityJourneyManagedScenarioCorrectionAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: correctionRequest,
    execute: async scoped => {
      const result = await requestAppManagedScenarioDesignCorrection(scoped)
      try {
        const { journey } = await getQualityJourney({
          journeyId: scoped.journeyId,
          targetProjectId: scoped.targetProjectId,
        })
        scheduleAppManagedJourneyContinuation({
          journeyId: scoped.journeyId,
          targetProjectId: scoped.targetProjectId,
          expectedStateHash: journey.stateHash,
        })
      } catch {
        // The issued successor is durable; reconnect may wake it if this request cannot register a callback.
      }
      return result
    },
    revalidate: 'detail',
    invalid: 'Invalid design correction request.',
    failed: 'A distinct design assignment could not be issued. Reload to inspect the original evidence.',
  })
}

export async function recoverQualityJourneyManagedScenarioAutomationAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: recoveryRequest,
    execute: recoverAppManagedScenarioAutomation,
    revalidate: 'both',
    invalid: 'Invalid proposal recovery request.',
    failed: 'Proposal recovery did not complete. Reload to inspect retained state.',
  })
}

export async function startQualityJourneyManagedScenarioAutomationAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: request,
    execute: startAppManagedScenarioAutomation,
    revalidate: 'both',
    invalid: 'Invalid preparation request.',
    failed: 'Unable to start preparation. Reload to check its current state.',
    logLabel: 'Local preparation request failed',
  })
}
