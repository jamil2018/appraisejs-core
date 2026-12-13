'use server'

import { getAppManagedAnonymousDiscoveryCaptureStatus } from '@/services/coordinator/app-managed-discovery-capture'
import {
  readAppManagedJourneyContinuation,
  scheduleAppManagedJourneyContinuation,
} from '@/services/coordinator/app-managed-progression-service'
import type { ActionResponse } from '@/types/form/actionHandler'
import { managedJourneyStateRequest, runManagedJourneyAction } from './quality-journey-managed-action'

export async function continueQualityJourneyManagedAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: managedJourneyStateRequest,
    execute: async scoped => {
      const next = await readAppManagedJourneyContinuation(scoped)
      if (next) scheduleAppManagedJourneyContinuation(scoped)
      const discoveryCaptureStatus = await getAppManagedAnonymousDiscoveryCaptureStatus(scoped)
      return { scheduled: Boolean(next), discoveryCaptureStatus }
    },
    invalid: 'Invalid Journey continuation request.',
    failed: 'Unable to continue Journey work. Reload to inspect its current state.',
  })
}
