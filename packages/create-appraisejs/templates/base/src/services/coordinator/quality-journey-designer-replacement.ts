import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import type { CoordinatorSessionBinding } from './quality-journey-coordinator-session'
import { discoveryRegistryState } from './quality-journey-discovery-service'
import { refreshRejectedSearchDesign } from './journey-design-service'
import { requestQualityJourneyRejectedDesignerReplacementWithRecovery } from './quality-journey-service'

// Compose the existing reviewed recovery operations with the kernel's exact
// transaction. No module-level registration, dynamic import cycle, or extra dispatch.
export function requestQualityJourneyRejectedDesignerReplacement(
  input: CoordinatorSessionBinding & { attemptId: string; expectedStateHash: string; expectedFailureHash: string },
  client: PrismaClient = prisma,
  requestedBy: 'AUTOMATIC_VALIDATION' | 'LOCAL_UI' = 'AUTOMATIC_VALIDATION',
) {
  return requestQualityJourneyRejectedDesignerReplacementWithRecovery(
    input,
    client,
    { discoveryRegistryState, refreshRejectedSearchDesign },
    requestedBy,
  )
}
