'use server'

import { managedDiscoveryRoleSchema } from '@/services/coordinator/app-managed-discovery-contract'
import { startAppManagedDiscovery } from '@/services/coordinator/app-managed-discovery-service'
import {
  requestAppManagedExplorerCorrection,
  requestAppManagedScoutCorrection,
  createAppManagedDiscoveryCorrection,
} from '@/services/coordinator/app-managed-discovery-correction'
import type { ActionResponse } from '@/types/form/actionHandler'
import { managedJourneyStateRequest, runManagedJourneyAction } from './quality-journey-managed-action'

const request = managedJourneyStateRequest.extend({ role: managedDiscoveryRoleSchema }).strict()
const correctionRequest = managedJourneyStateRequest

export async function startQualityJourneyManagedDiscoveryAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: request,
    execute: startAppManagedDiscovery,
    revalidate: 'both',
    invalid: 'Invalid Discovery request.',
    failed: 'Unable to start Discovery. Reload to check its current state.',
  })
}

export async function requestQualityJourneyExplorerCorrectionAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: correctionRequest,
    execute: requestAppManagedExplorerCorrection,
    revalidate: 'both',
    invalid: 'Invalid Explorer correction request.',
    failed: 'Explorer correction did not finish. Reload to inspect its state.',
  })
}

export async function createQualityJourneyDiscoveryCorrectionAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: correctionRequest,
    execute: async scoped => {
      const result = await createAppManagedDiscoveryCorrection(scoped)
      return { discoveryRevisionId: result.discoveryRevision.id }
    },
    revalidate: 'both',
    invalid: 'Invalid Discovery correction request.',
    failed: 'Fresh Discovery preparation did not finish. Reload to inspect its state.',
  })
}

export async function requestQualityJourneyScoutCorrectionAction(input: unknown): Promise<ActionResponse> {
  return runManagedJourneyAction({
    input,
    schema: correctionRequest,
    execute: requestAppManagedScoutCorrection,
    revalidate: 'both',
    invalid: 'Invalid Scout correction request.',
    failed: 'Scout reconciliation did not finish. Reload to inspect its state.',
  })
}
