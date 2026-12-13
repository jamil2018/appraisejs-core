'use server'

import { startAppManagedAnalysis } from '@/services/coordinator/app-managed-analysis-service'
import type { ActionResponse } from '@/types/form/actionHandler'
import { managedJourneyStateRequest, runManagedJourneyAction } from './quality-journey-managed-action'

export async function startQualityJourneyManagedAnalysisAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: managedJourneyStateRequest,
    execute: startAppManagedAnalysis,
    revalidate: 'both',
    invalid: 'Invalid Analysis request.',
    failed: 'Unable to start Analysis. Reload to check its current state.',
    logLabel: 'Local Analysis request failed',
  })
}
