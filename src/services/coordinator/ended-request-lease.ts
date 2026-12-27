import type { Prisma, QualityJourneyWorkAttempt } from '@prisma/client'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'

export const endedRequestRetryEventType = 'ENDED_REQUEST_RETRY_REQUESTED'
export const retainedReportRecoveryEventType = 'RETAINED_REPORT_RECOVERY_REQUESTED'

/**
 * An assignment is immutable and names the lease it was claimed with. Only a recorded retry of an ended request,
 * or recovery of a saved report, can renew the attempt's lease. Then the immutable claim receipt still proves the original one.
 */
export async function readAssignedLeaseExpiry(
  attempt: Pick<QualityJourneyWorkAttempt, 'id' | 'leaseId' | 'leaseExpiresAt'>,
  assignedExpiry: string,
  journeyId: string,
  tx: Prisma.TransactionClient,
) {
  if (attempt.leaseExpiresAt.toISOString() === assignedExpiry) return attempt.leaseExpiresAt
  const renewals = await tx.qualityJourneyEvent.findMany({
    where: { journeyId, eventType: { in: [endedRequestRetryEventType, retainedReportRecoveryEventType] } },
    select: { payloadJson: true },
  })
  if (!renewals.some(event => JSON.parse(event.payloadJson).attemptId === attempt.id)) return attempt.leaseExpiresAt
  const claim = await tx.qualityJourneyExternalWorkClaimReceipt.findUnique({ where: { attemptId: attempt.id } })
  const receipt = claim && JSON.parse(claim.receiptJson)
  return receipt && claim.receiptHash === hashCanonical(receipt) && receipt.leaseId === attempt.leaseId
    ? new Date(receipt.leaseExpiresAt)
    : attempt.leaseExpiresAt
}
