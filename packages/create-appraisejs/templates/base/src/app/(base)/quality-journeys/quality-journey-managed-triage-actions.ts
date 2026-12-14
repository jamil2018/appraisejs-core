'use server'

import { startAppManagedTriage } from '@/services/coordinator/app-managed-triage-service'
import { recoverAppManagedTriage } from '@/services/coordinator/app-managed-triage-recovery'
import type { ActionResponse } from '@/types/form/actionHandler'
import {
  managedJourneyIdSchema,
  managedJourneyStateHashSchema,
  managedJourneyStateRequest,
  runManagedJourneyAction,
} from './quality-journey-managed-action'

const recoveryRequest = managedJourneyStateRequest.extend({
  attemptId: managedJourneyIdSchema,
  candidateHash: managedJourneyStateHashSchema,
})

export async function startQualityJourneyManagedTriageAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: managedJourneyStateRequest,
    execute: startAppManagedTriage,
    revalidate: 'both',
    invalid: 'Invalid triage request.',
    failed: 'Unable to start triage. Reload to check its current state.',
    logLabel: 'Local triage request failed',
  })
}

export async function recoverQualityJourneyManagedTriageAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: recoveryRequest,
    execute: recoverAppManagedTriage,
    revalidate: 'detail',
    invalid: 'Invalid retained report recovery request.',
    failed: 'Unable to recover the retained report. Reload to inspect its state.',
  })
}
